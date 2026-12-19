import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import type { RunnerHealth } from "@neev/core";
import { killProcessGroup } from "../sandbox.ts";
import { resolveWorkingBinary } from "./resolve-bin.ts";
import { looksAuthExpired, looksRateLimited, type RunnerAdapter, type RunnerCallbacks, type RunnerRunRequest, type RunnerRunResult } from "./types.ts";

const CLAUDE_MODELS = [
  { id: "sonnet", label: "Claude Sonnet (Default)" },
  { id: "opus", label: "Claude Opus (Deep)" },
  { id: "haiku", label: "Claude Haiku (Fast)" },
];

export class ClaudeRunner implements RunnerAdapter {
  readonly id = "claude" as const;
  readonly label = "Claude Code CLI";
  readonly billingKind = "subscription" as const;

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    const started = Date.now();
    const bin = resolveWorkingBinary("claude");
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
        models: CLAUDE_MODELS,
        cooldownUntil,
        error: "claude CLI not found",
      };
    }

    let hasAuth = Boolean(process.env.ANTHROPIC_API_KEY);
    let accountLabel: string | null = hasAuth ? "Anthropic API Key" : null;
    let authExpiresAt: string | null = null;
    let authError: string | undefined;

    if (!hasAuth) {
      // Query real CLI auth status first (avoids false positives when ~/.claude.json exists with an expired session)
      try {
        const raw = execFileSync(bin.path, ["auth", "status"], {
          encoding: "utf8",
          timeout: 4_000,
          stdio: ["ignore", "pipe", "pipe"],
        });
        const firstBrace = raw.indexOf("{");
        const lastBrace = raw.lastIndexOf("}");
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          const parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1)) as {
            loggedIn?: boolean;
            authMethod?: string;
            email?: string;
            loginExpiresAt?: string | null;
          };
          hasAuth = Boolean(parsed.loggedIn);
          if (hasAuth) {
            accountLabel = parsed.email || (parsed.authMethod && parsed.authMethod !== "none" ? parsed.authMethod : "Claude account");
            authExpiresAt = parsed.loginExpiresAt ?? null;
          } else {
            authError = "Sign in with `claude auth login` (or set ANTHROPIC_API_KEY)";
          }
        }
      } catch (err) {
        // Some older claude builds print JSON to stdout even on non-zero exit
        const stdout = (err as { stdout?: unknown })?.stdout;
        const text = typeof stdout === "string" ? stdout : Buffer.isBuffer(stdout) ? stdout.toString("utf8") : "";
        const firstBrace = text.indexOf("{");
        const lastBrace = text.lastIndexOf("}");
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          try {
            const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1)) as {
              loggedIn?: boolean;
              authMethod?: string;
              email?: string;
              loginExpiresAt?: string | null;
            };
            hasAuth = Boolean(parsed.loggedIn);
            if (hasAuth) {
              accountLabel = parsed.email || parsed.authMethod || "Claude account";
              authExpiresAt = parsed.loginExpiresAt ?? null;
            } else {
              authError = "Sign in with `claude auth login` (or set ANTHROPIC_API_KEY)";
            }
          } catch {
            hasAuth = existsSync(join(homedir(), ".claude", ".credentials.json"));
          }
        } else {
          hasAuth = existsSync(join(homedir(), ".claude", ".credentials.json"));
          if (!hasAuth) authError = "Sign in with `claude auth login` (or set ANTHROPIC_API_KEY)";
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
      authExpiresAt,
      binaryPath: bin.path,
      version: bin.version,
      latencyMs: Date.now() - started,
      models: CLAUDE_MODELS,
      cooldownUntil,
      ...(hasAuth ? {} : { error: authError ?? "Sign in with `claude auth login` or set ANTHROPIC_API_KEY" }),
    };
  }

  async run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult> {
    const started = Date.now();
    const bin = resolveWorkingBinary("claude");
    if (!bin) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "",
        error: "claude CLI is not installed on this machine.",
      };
    }

    const noTools = req.env?.NEEV_NO_TOOLS === "1";
    const apiBase = (req.env?.NEEV_API_URL ?? "").replace(/\/+$/, "");
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--append-system-prompt",
      req.prompt.systemPrefix,
    ];
    if (noTools) {
      args.push(
        "--restricted",
        "--tools",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--effort",
        "low",
        "--no-session-persistence",
      );
    } else {
      args.push(
        "--allowedTools",
        "mcp__neev__*",
        "Bash(neev-browser:*)",
        "Bash(neev-view:*)",
        "Bash(neev-studio:*)",
        "Bash(neev-tool:*)",
        "Bash(tvashter:*)",
      );
      if (apiBase) {
        args.push(
          "--mcp-config",
          JSON.stringify({ mcpServers: { neev: { type: "http", url: `${apiBase}/mcp` } } }),
          "--strict-mcp-config",
        );
      }
      if (req.cwd) args.push("--add-dir", req.cwd);
    }
    if (req.model) args.push("--model", req.model);

    const lastUser = req.prompt.messages[req.prompt.messages.length - 1]?.content ?? req.prompt.cliPrompt;
    const historySnippet = req.prompt.messages
      .slice(0, -1)
      .map((m) => `${m.role === "user" ? "Founder" : "Assistant"}: ${m.content}`)
      .join("\n\n");
    const dyn = req.prompt.dynamicContext?.trim() ?? "";
    const stdinPayload = [
      dyn,
      historySnippet ? `Conversation so far:\n${historySnippet}` : "",
      `Founder: ${lastUser}`,
    ]
      .filter(Boolean)
      .join("\n\n");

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
      child.stdin?.write(stdinPayload);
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
          if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
            const ev = obj.event as Record<string, unknown>;
            if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
              const d = ev.delta as Record<string, unknown>;
              if (d.type === "text_delta" && typeof d.text === "string") {
                streamedPartials = true;
                fullText += d.text;
                cb.onDelta(d.text);
              }
            }
          } else if (obj.type === "assistant" && !streamedPartials && obj.message && typeof obj.message === "object") {
            const msg = obj.message as { content?: { type?: string; text?: string }[] };
            const text = (msg.content ?? [])
              .filter((b) => b.type === "text" && typeof b.text === "string")
              .map((b) => b.text!)
              .join("");
            if (text) {
              fullText += text;
              cb.onDelta(text);
            }
          } else if (obj.type === "result") {
            if (obj.is_error && typeof obj.result === "string") {
              resultError = obj.result;
            } else if (!fullText && typeof obj.result === "string") {
              fullText = obj.result;
              cb.onDelta(obj.result);
            }
            if (obj.usage && typeof obj.usage === "object") {
              const u = obj.usage as Record<string, unknown>;
              if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
              if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
            }
          }
        } catch {
          fullText += trimmed + "\n";
          cb.onDelta(trimmed + "\n");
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
        const combinedErr = resultError ?? (code !== 0 && !req.signal.aborted ? stderrText.trim() || `claude exited with code ${code}` : undefined);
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
