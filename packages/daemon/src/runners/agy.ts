import { execFileSync, spawn } from "node:child_process";
import type { RunnerHealth } from "@neev/core";
import { killProcessGroup } from "../sandbox.ts";
import { resolveWorkingBinary } from "./resolve-bin.ts";
import { looksAuthExpired, looksRateLimited, type RunnerAdapter, type RunnerCallbacks, type RunnerRunRequest, type RunnerRunResult } from "./types.ts";

const FALLBACK_AGY_MODELS = [
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
  { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low · Fast)" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
  { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
];

export class AgyRunner implements RunnerAdapter {
  readonly id = "agy" as const;
  readonly label = "Antigravity CLI (agy)";
  readonly billingKind = "subscription" as const;
  private cachedModels: { id: string; label: string }[] | null = null;

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    const started = Date.now();
    const bin = resolveWorkingBinary("agy");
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
        models: FALLBACK_AGY_MODELS,
        cooldownUntil,
        error: "agy CLI not found on PATH",
      };
    }

    let models = this.cachedModels ?? FALLBACK_AGY_MODELS;
    let authenticated = true;
    let accountLabel: string | null = null;
    let error: string | undefined;

    // 1) Fast native auth check: `agy login --status` exits 0 if signed in, 1 otherwise
    try {
      const statusOut = execFileSync(bin.path, ["login", "--status"], {
        encoding: "utf8",
        timeout: 12_000,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      const cleaned = statusOut
        .replace(/^Signed in as\s+/i, "")
        .replace(/\.$/, "")
        .trim();
      if (cleaned) accountLabel = cleaned;
      if (/not (logged|signed) in|please login|unauthorized/i.test(statusOut)) {
        authenticated = false;
        error = "Run `agy login` to authenticate";
      }
    } catch (e) {
      const errObj = e as { status?: number; code?: string; killed?: boolean; stdout?: unknown; stderr?: unknown; message?: string };
      const combined = `${String(errObj.stdout ?? "")} ${String(errObj.stderr ?? "")} ${errObj.message ?? ""}`;
      const timedOut = errObj.code === "ETIMEDOUT" || errObj.killed === true;
      if (!timedOut && (errObj.status === 1 || /not (logged|signed) in|please login|unauthorized|expired/i.test(combined))) {
        authenticated = false;
        error = "Run `agy login` to authenticate";
      }
    }

    // 2) Live model catalog when authenticated (or cached)
    if (authenticated) {
      try {
        const out = execFileSync(bin.path, ["models"], {
          encoding: "utf8",
          timeout: 12_000,
          stdio: ["ignore", "pipe", "pipe"],
        });
        const parsed: { id: string; label: string }[] = [];
        for (const line of out.split("\n")) {
          const m = /^([a-z0-9][a-z0-9._-]+)\t+(.+)$/i.exec(line.trim());
          if (m) parsed.push({ id: m[1]!, label: m[2]!.trim() });
        }
        if (parsed.length > 0) {
          models = parsed;
          this.cachedModels = parsed;
        }
        if (/not logged in|please login|unauthorized/i.test(out)) {
          authenticated = false;
          error = "Run `agy login` to authenticate";
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/login|auth|unauthorized/i.test(msg)) {
          authenticated = false;
          error = "Run `agy login` to authenticate";
        }
      }
    }

    return {
      id: this.id,
      label: this.label,
      billingKind: this.billingKind,
      installed: true,
      authenticated,
      accountLabel,
      binaryPath: bin.path,
      version: bin.version,
      latencyMs: Date.now() - started,
      models,
      cooldownUntil,
      ...(error ? { error } : {}),
    };
  }

  async run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult> {
    const started = Date.now();
    const bin = resolveWorkingBinary("agy");
    if (!bin) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "",
        error: "agy CLI is not installed on this machine.",
      };
    }

    const neevSettings = JSON.stringify({
      permissions: {
        allow: [
          "command(neev-browser*)",
          "command(neev-view*)",
          "command(neev-tool*)",
        ],
      },
    });
    // Pass large prompts over stdin stream-json to avoid Linux MAX_ARG_STRLEN (128 KB) E2BIG failures.
    const useStdinStream = Buffer.byteLength(req.prompt.cliPrompt, "utf8") > 48_000;
    const args = useStdinStream
      ? [
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--print=",
          "--disable-slash-commands",
          "--settings",
          neevSettings,
        ]
      : [
          "-p",
          req.prompt.cliPrompt,
          "--output-format",
          "stream-json",
          "--disable-slash-commands",
          "--settings",
          neevSettings,
        ];
    if (req.cwd) args.push("--add-dir", req.cwd);
    if (req.env?.NEEV_HOME && req.env.NEEV_HOME !== req.cwd) args.push("--add-dir", req.env.NEEV_HOME);
    if (req.env?.NEEV_BIN_DIR) args.push("--add-dir", req.env.NEEV_BIN_DIR);
    if (req.model) {
      args.push("--model", req.model);
    }

    return new Promise((resolve) => {
      const child = spawn(bin.path, args, {
        cwd: req.cwd,
        detached: true,
        stdio: [useStdinStream ? "pipe" : "ignore", "pipe", "pipe"],
        env: { ...process.env, ...(req.env ?? {}) },
      });

      if (useStdinStream && child.stdin) {
        child.stdin.on("error", () => {});
        child.stdin.write(`${JSON.stringify({ event: "user", message: { role: "user", content: req.prompt.cliPrompt } })}\n`);
        child.stdin.end();
      }

      const onAbort = () => killProcessGroup(child, 500);
      if (req.signal.aborted) {
        onAbort();
      } else {
        req.signal.addEventListener("abort", onAbort, { once: true });
      }

      let stdoutBuf = "";
      let stderrText = "";
      let rawLines: string[] = [];
      let fullText = "";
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
          if (obj.event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
            const su = obj.step_update as Record<string, unknown>;
            if (su.step_type === "agent_response" && typeof su.text_delta === "string") {
              fullText += su.text_delta;
              cb.onDelta(su.text_delta);
            }
            if (su.usage && typeof su.usage === "object") {
              const u = su.usage as Record<string, unknown>;
              if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
              if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
            }
          } else if (obj.event === "result" && obj.result && typeof obj.result === "object") {
            const r = obj.result as Record<string, unknown>;
            if (!fullText && typeof r.response === "string") {
              fullText = r.response;
              cb.onDelta(r.response);
            }
            if (r.usage && typeof r.usage === "object") {
              const u = r.usage as Record<string, unknown>;
              if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
              if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
            }
            if (r.status && r.status !== "SUCCESS" && typeof r.error === "string") {
              resultError = r.error;
            }
            if (!fullText && Array.isArray(r.denied_actions) && r.denied_actions.length > 0) {
              const names = r.denied_actions
                .map((d) => (d && typeof d === "object" ? String((d as Record<string, unknown>).display_name ?? (d as Record<string, unknown>).action ?? "tool") : String(d)))
                .join(", ");
              resultError = `Antigravity CLI denied headless permission for: ${names}.`;
            }
          }
        } catch {
          // Graceful non-JSON fallback (e.g. if CLI prints plain text)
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
        const trimmedText = fullText.trim();
        const combinedErr =
          resultError ??
          (code !== 0 && !req.signal.aborted
            ? stderrText.trim() || `agy exited with code ${code}`
            : !trimmedText && stderrText.trim() && !req.signal.aborted
              ? stderrText.trim()
              : undefined);
        const rateLimited = Boolean(combinedErr && looksRateLimited(combinedErr));
        const authExpired = Boolean(combinedErr && looksAuthExpired(combinedErr));
        resolve({
          text: trimmedText,
          inputTokens,
          outputTokens,
          costUsd: 0, // BYOS subscription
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
