import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { RunnerHealth } from "@neev/core";
import { killProcessGroup } from "../sandbox.ts";
import { resolveWorkingBinary } from "./resolve-bin.ts";
import { looksRateLimited, type RunnerAdapter, type RunnerCallbacks, type RunnerRunRequest, type RunnerRunResult } from "./types.ts";

const CODEX_MODELS = [
  { id: "gpt-5.4", label: "GPT-5.4 (Codex Default)" },
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
  { id: "o4-mini", label: "o4-mini (Fast)" },
];

export class CodexRunner implements RunnerAdapter {
  readonly id = "codex" as const;
  readonly label = "Codex CLI (OpenAI)";
  readonly billingKind = "subscription" as const;

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    const started = Date.now();
    const bin = resolveWorkingBinary("codex");
    if (!bin) {
      return {
        id: this.id,
        label: this.label,
        billingKind: this.billingKind,
        installed: false,
        authenticated: false,
        binaryPath: null,
        version: null,
        latencyMs: Date.now() - started,
        models: CODEX_MODELS,
        cooldownUntil,
        error: "codex CLI not found",
      };
    }

    const hasAuth =
      Boolean(process.env.OPENAI_API_KEY) ||
      existsSync(join(homedir(), ".codex", "auth.json")) ||
      existsSync(join(homedir(), ".config", "codex", "auth.json"));

    return {
      id: this.id,
      label: this.label,
      billingKind: this.billingKind,
      installed: true,
      authenticated: hasAuth,
      binaryPath: bin.path,
      version: bin.version,
      latencyMs: Date.now() - started,
      models: CODEX_MODELS,
      cooldownUntil,
      ...(hasAuth ? {} : { error: "Sign in with `codex login` or set OPENAI_API_KEY" }),
    };
  }

  async run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult> {
    const started = Date.now();
    const bin = resolveWorkingBinary("codex");
    if (!bin) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "",
        error: "codex CLI is not installed on this machine.",
      };
    }

    const args = ["exec", "--json", "--skip-git-repo-check"];
    if (req.model) args.push("--model", req.model);
    args.push("-");

    return new Promise((resolve) => {
      const child = spawn(bin.path, args, {
        cwd: req.cwd,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...(req.env ?? {}) },
      });

      const onAbort = () => killProcessGroup(child, 500);
      if (req.signal.aborted) onAbort();
      else req.signal.addEventListener("abort", onAbort, { once: true });

      child.stdin?.on("error", () => {});
      child.stdin?.write(req.prompt.cliPrompt);
      child.stdin?.end();

      let stdoutBuf = "";
      let stderrText = "";
      const rawLines: string[] = [];
      let fullText = "";
      let streamedPartials = false;
      let inputTokens = 0;
      let outputTokens = 0;
      let resultError: string | undefined;

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        rawLines.push(trimmed);
        cb.onRaw?.(trimmed);
        try {
          const obj = JSON.parse(trimmed) as Record<string, unknown>;
          const evType = typeof obj.type === "string" ? obj.type : "";
          if (evType === "item.completed" && obj.item && typeof obj.item === "object") {
            const item = obj.item as Record<string, unknown>;
            if ((item.type === "agent_message" || item.type === "message") && typeof item.text === "string" && !streamedPartials) {
              fullText += (fullText ? "\n" : "") + item.text;
              cb.onDelta(item.text);
            }
          } else if (
            typeof obj.delta === "string" &&
            (evType.includes("agent_message") || evType.includes("output_text") || evType === "message.delta")
          ) {
            streamedPartials = true;
            fullText += obj.delta;
            cb.onDelta(obj.delta);
          } else if (evType === "turn.completed" && obj.usage && typeof obj.usage === "object") {
            const u = obj.usage as Record<string, unknown>;
            if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
            if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
          } else if (obj.type === "error" && typeof obj.message === "string") {
            resultError = obj.message;
          }
        } catch {
          // Graceful plain-text fallback
          if (!trimmed.startsWith("OpenAI Codex")) {
            fullText += trimmed + "\n";
            cb.onDelta(trimmed + "\n");
          }
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const parts = stdoutBuf.split("\n");
        stdoutBuf = parts.pop() ?? "";
        for (const p of parts) handleLine(p);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stderrText += text;
        cb.onRaw?.(`[stderr] ${text.trim()}`);
      });

      child.once("close", (code) => {
        req.signal.removeEventListener("abort", onAbort);
        if (stdoutBuf.trim()) handleLine(stdoutBuf);
        const combinedErr = resultError ?? (code !== 0 && !req.signal.aborted ? stderrText.trim() || `codex exited with code ${code}` : undefined);
        const rateLimited = Boolean(combinedErr && looksRateLimited(combinedErr));
        resolve({
          text: fullText.trim(),
          inputTokens,
          outputTokens,
          costUsd: 0,
          durationMs: Date.now() - started,
          rawCli: rawLines.join("\n") + (stderrText ? `\n--- STDERR ---\n${stderrText.trim()}` : ""),
          ...(rateLimited ? { rateLimited: true } : {}),
          ...(combinedErr ? { error: combinedErr } : {}),
        });
      });

      child.once("error", (err) => {
        req.signal.removeEventListener("abort", onAbort);
        resolve({
          text: fullText.trim(),
          inputTokens,
          outputTokens,
          costUsd: 0,
          durationMs: Date.now() - started,
          rawCli: rawLines.join("\n"),
          error: err.message,
        });
      });
    });
  }
}
