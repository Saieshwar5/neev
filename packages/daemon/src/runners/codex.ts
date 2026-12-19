import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import type { RunnerHealth } from "@neev/core";
import { killProcessGroup } from "../sandbox.ts";
import { resolveWorkingBinary } from "./resolve-bin.ts";
import { looksAuthExpired, looksRateLimited, type RunnerAdapter, type RunnerCallbacks, type RunnerRunRequest, type RunnerRunResult } from "./types.ts";

const FALLBACK_CODEX_MODELS = [
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna (Codex)" },
  { id: "gpt-6-luna", label: "GPT-6 Luna (Codex)" },
  { id: "o4-mini", label: "o4-mini (Fast)" },
];

interface CodexCacheEntry {
  slug?: string;
  display_name?: string;
  visibility?: string;
  priority?: number;
}

export function discoverCodexModels(): { id: string; label: string }[] {
  const candidates = [
    join(homedir(), ".codex", "models_cache.json"),
    join(homedir(), ".config", "codex", "models_cache.json"),
  ];
  for (const cachePath of candidates) {
    if (!existsSync(cachePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as { models?: CodexCacheEntry[] } | CodexCacheEntry[];
      const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed.models) ? parsed.models : [];
      const listed = rawList
        .filter((m) => typeof m.slug === "string" && m.slug.length > 0 && m.visibility === "list")
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));
      const usable =
        listed.length > 0
          ? listed
          : rawList
              .filter(
                (m) =>
                  typeof m.slug === "string" &&
                  m.slug.length > 0 &&
                  !m.slug.includes("auto-review"),
              )
              .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));
      if (usable.length > 0) {
        return usable.map((m) => ({
          id: m.slug!,
          label: m.display_name ? `${m.display_name} (${m.slug})` : m.slug!,
        }));
      }
    } catch {
      // fall through to default models
    }
  }
  return FALLBACK_CODEX_MODELS;
}

let cachedApprovalFlag: "--approve-for-me" | "--full-auto" | null | undefined;
function detectCodexApprovalFlag(binPath: string): "--approve-for-me" | "--full-auto" | null {
  if (cachedApprovalFlag !== undefined) return cachedApprovalFlag;
  try {
    const out = execFileSync(binPath, ["exec", "--help"], {
      encoding: "utf8",
      timeout: 4_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (out.includes("--approve-for-me")) cachedApprovalFlag = "--approve-for-me";
    else if (out.includes("--full-auto")) cachedApprovalFlag = "--full-auto";
    else cachedApprovalFlag = null;
  } catch {
    cachedApprovalFlag = null;
  }
  return cachedApprovalFlag;
}

export class CodexRunner implements RunnerAdapter {
  readonly id = "codex" as const;
  readonly label = "Codex CLI (OpenAI)";
  readonly billingKind = "subscription" as const;

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    const started = Date.now();
    const bin = resolveWorkingBinary("codex");
    const models = discoverCodexModels();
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
        models,
        cooldownUntil,
        error: "codex CLI not found",
      };
    }

    let hasAuth = Boolean(process.env.OPENAI_API_KEY);
    let accountLabel: string | null = hasAuth ? "OpenAI API Key" : null;
    let authError: string | undefined;

    if (!hasAuth) {
      // Query real `codex login status` so expired ChatGPT sessions are never misreported as signed in
      try {
        const statusOut = execFileSync(bin.path, ["login", "status"], {
          encoding: "utf8",
          timeout: 4_000,
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
        if (/not logged in|logged out|expired|unauthorized/i.test(statusOut)) {
          hasAuth = false;
          authError = "Sign in with `codex login` (or set OPENAI_API_KEY)";
        } else {
          hasAuth = true;
          accountLabel = statusOut.replace(/^Logged in using\s+/i, "").trim() || "ChatGPT";
        }
      } catch (e) {
        const errObj = e as { status?: number; stdout?: unknown; stderr?: unknown; message?: string };
        const combined = `${String(errObj.stdout ?? "")} ${String(errObj.stderr ?? "")} ${errObj.message ?? ""}`;
        if (/unknown command|unrecognized/i.test(combined)) {
          hasAuth =
            existsSync(join(homedir(), ".codex", "auth.json")) ||
            existsSync(join(homedir(), ".config", "codex", "auth.json"));
          if (hasAuth) accountLabel = "Codex CLI";
        } else {
          hasAuth = false;
          authError = "Sign in with `codex login` (or set OPENAI_API_KEY)";
        }
      }
    }

    return {
      id: this.id,
      label: this.label,
      billingKind: this.billingKind,
      installed: true,
      authenticated: hasAuth,
      accountLabel,
      binaryPath: bin.path,
      version: bin.version,
      latencyMs: Date.now() - started,
      models,
      cooldownUntil,
      ...(hasAuth ? {} : { error: authError ?? "Sign in with `codex login` or set OPENAI_API_KEY" }),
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

    const noTools = req.env?.NEEV_NO_TOOLS === "1";
    const resumeId = req.env?.NEEV_CODEX_RESUME_ID?.trim();
    const apiBase = (req.env?.NEEV_API_URL ?? "").replace(/\/+$/, "");

    const args = resumeId
      ? ["exec", "resume", resumeId, "--json", "--skip-git-repo-check"]
      : ["exec", "--json", "--skip-git-repo-check"];

    if (noTools) {
      args.push("--sandbox", "read-only");
    } else {
      const approvalFlag = detectCodexApprovalFlag(bin.path);
      if (approvalFlag) args.push(approvalFlag);
      if (req.cwd && !resumeId) args.push("--add-dir", req.cwd);
      if (apiBase) {
        args.push("-c", `mcp_servers.neev.url="${apiBase}/mcp"`);
      }
    }

    // Attach dropped/referenced raster images natively via `-i <file>`
    const imgMatches = [...req.prompt.cliPrompt.matchAll(/\[Attached Files:\s*([^\]]+)\]/gi)];
    const attachedImgs = new Set<string>();
    const neevHome = req.env?.NEEV_HOME ?? join(homedir(), "neev");
    for (const m of imgMatches) {
      for (const rawRef of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!/\.(png|jpe?g|webp|gif)$/i.test(rawRef)) continue;
        const candidates = isAbsolute(rawRef)
          ? [rawRef]
          : [resolve(req.cwd, rawRef), resolve(neevHome, rawRef), resolve(neevHome, "workspace", rawRef)];
        const found = candidates.find((p) => existsSync(p));
        if (found && !attachedImgs.has(found)) {
          attachedImgs.add(found);
          args.push("-i", found);
        }
      }
    }

    const liveModels = discoverCodexModels();
    const chosenModel =
      req.model && (liveModels.some((m) => m.id === req.model) || !req.model.startsWith("gpt-5.4"))
        ? req.model
        : liveModels[0]?.id;
    if (chosenModel) args.push("--model", chosenModel);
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
        const authExpired = Boolean(combinedErr && looksAuthExpired(combinedErr));
        resolve({
          text: fullText.trim(),
          inputTokens,
          outputTokens,
          costUsd: 0,
          durationMs: Date.now() - started,
          rawCli: rawLines.join("\n") + (stderrText ? `\n--- STDERR ---\n${stderrText.trim()}` : ""),
          ...(rateLimited ? { rateLimited: true } : {}),
          ...(authExpired ? { authExpired: true } : {}),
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
