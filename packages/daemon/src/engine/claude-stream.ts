/**
 * Claude Code Persistent Bidirectional `stream-json` Session.
 *
 * Keeps a long-lived `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`
 * process warm across turns so follow-up messages skip cold CLI startup entirely:
 *   - Front Desk (`noTools: true`): `--restricted --tools "" --strict-mcp-config --disable-slash-commands --effort low --no-session-persistence`
 *   - Worker (`noTools: false`): native Neev HTTP MCP server injection (`--mcp-config ... --strict-mcp-config`) + `--resume <sessionId>`
 *   - Streams real-time token deltas (`stream_event` / `content_block_delta`), tool progress, and exact token usage
 *   - Supports native multimodal image blocks for dropped screenshots
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import type { RunnerId } from "@neev/core";
import { looksAuthExpired, looksRateLimited } from "../runners/types.ts";
import { killProcessGroup } from "../sandbox.ts";
import type { AgentSession, TurnCallbacks, TurnInput, TurnResult } from "./sessions.ts";

const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function buildClaudeUserContent(text: string, cwd: string, neevHome: string): string | Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[Attached Files:\s*([^\]]+)\]/gi)) {
    for (const rawRef of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const mime = MIME_BY_EXT[extname(rawRef).toLowerCase()];
      if (!mime) continue;
      const candidates = isAbsolute(rawRef)
        ? [rawRef]
        : [resolve(cwd, rawRef), resolve(neevHome, rawRef), resolve(neevHome, "workspace", rawRef)];
      const found = candidates.find((p) => existsSync(p));
      if (!found || seen.has(found)) continue;
      try {
        const st = statSync(found);
        if (st.size > MAX_INLINE_IMAGE_BYTES) continue;
        const b64 = readFileSync(found).toString("base64");
        seen.add(found);
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: mime, data: b64 },
        });
      } catch {
        // skip unreadable image
      }
    }
  }
  if (blocks.length === 0) return text;
  blocks.push({ type: "text", text });
  return blocks;
}

export class ClaudeStreamSession implements AgentSession {
  readonly providerId: RunnerId = "claude";
  readonly transport = "stream-json" as const;
  private binPath: string;
  private cwd: string;
  private neevHome: string;
  private env: Record<string, string>;
  private model: string;
  private noTools: boolean;
  private mcpUrl: string | null;
  private systemPromptAppend?: string;
  private _sessionId: string | null;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private stderrTail = "";
  private dead = false;
  private onLine: ((line: string) => void) | null = null;
  private onCloseCb?: () => void;
  turns = 0;
  busy = false;

  constructor(opts: {
    binPath: string;
    cwd: string;
    neevHome?: string;
    env: Record<string, string>;
    model: string;
    noTools?: boolean;
    mcpUrl?: string | null;
    systemPromptAppend?: string;
    resumeSessionId?: string | null;
  }) {
    this.binPath = opts.binPath;
    this.cwd = opts.cwd;
    this.neevHome = opts.neevHome ?? process.env.NEEV_HOME ?? join(homedir(), "neev");
    this.env = opts.env;
    this.model = opts.model;
    this.noTools = Boolean(opts.noTools);
    this.mcpUrl = opts.mcpUrl ?? null;
    this.systemPromptAppend = opts.systemPromptAppend;
    this._sessionId = opts.resumeSessionId ?? null;
  }

  get sessionId(): string | null {
    return this._sessionId;
  }

  setOnClose(cb: () => void): void {
    this.onCloseCb = cb;
  }

  isAlive(): boolean {
    return !this.dead;
  }

  private ensureChild(systemPrompt: string): void {
    if (this.child && !this.dead) return;
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
    ];
    if (this.model) args.push("--model", this.model);
    if (systemPrompt) args.push("--append-system-prompt", systemPrompt);

    if (this.noTools) {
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
      if (this.mcpUrl) {
        args.push(
          "--mcp-config",
          JSON.stringify({ mcpServers: { neev: { type: "http", url: this.mcpUrl } } }),
          "--strict-mcp-config",
        );
      }
      if (this.cwd) args.push("--add-dir", this.cwd);
      if (this._sessionId) args.push("--resume", this._sessionId);
    }

    const child = spawn(this.binPath, args, {
      cwd: this.cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.env },
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      this.buf += d;
      let idx: number;
      while ((idx = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (line) this.onLine?.(line);
      }
    });
    child.stderr.on("data", (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-3000);
    });
    child.stdin.on("error", () => {});
    child.on("exit", (code) => {
      this.dead = true;
      this.onLine?.(JSON.stringify({ type: "__neev_exit__", code }));
    });
    child.on("error", (err) => {
      this.dead = true;
      this.stderrTail += `\n${err.message}`;
      this.onLine?.(JSON.stringify({ type: "__neev_exit__", error: err.message }));
    });
  }

  async send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult> {
    if (this.dead) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: 0,
        rawCli: "",
        error: "Claude stream-json session closed",
      };
    }

    const started = Date.now();
    this.busy = true;
    let promptText = input.text;
    let systemPrompt = this.systemPromptAppend ?? "";

    if (this.turns === 0) {
      const full = input.buildFullPrompt();
      systemPrompt = [full.systemPrefix, this.systemPromptAppend].filter(Boolean).join("\n\n");
      const hist = full.messages
        .slice(0, -1)
        .map((m) => `${m.role === "user" ? "Founder" : "Assistant"}: ${m.content}`)
        .join("\n\n");
      const last = full.messages[full.messages.length - 1]?.content ?? input.text;
      promptText = [
        full.dynamicContext?.trim() ?? "",
        hist ? `Conversation so far:\n${hist}` : "",
        `Founder: ${last}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    }

    try {
      this.ensureChild(systemPrompt);
    } catch (err) {
      this.busy = false;
      this.dead = true;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: msg,
        error: msg,
      };
    }

    const rawLines: string[] = [];
    let text = "";
    let streamedPartials = false;
    let firstTokenSeen = false;
    let inputTokens = 0;
    let outputTokens = 0;

    return new Promise<TurnResult>((resolveResult) => {
      let settled = false;
      const finish = (extra: Partial<TurnResult> = {}) => {
        if (settled) return;
        settled = true;
        this.onLine = null;
        input.signal.removeEventListener("abort", onAbort);
        this.busy = false;
        if (!extra.error && !extra.cancelled) this.turns += 1;
        resolveResult({
          text: text.trim(),
          inputTokens,
          outputTokens,
          costUsd: 0,
          durationMs: Date.now() - started,
          rawCli: rawLines.join("\n") + (this.stderrTail ? `\n--- STDERR ---\n${this.stderrTail.trim()}` : ""),
          ...extra,
        });
      };

      const onAbort = () => {
        // Kill current process on cancel; next task turn can resume via saved _sessionId
        if (this.child) killProcessGroup(this.child, 300);
        this.dead = true;
        finish({ cancelled: true });
      };
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });

      this.onLine = (line) => {
        if (rawLines.length < 250) rawLines.push(line);
        cb.onRaw?.(line);
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }

        if (typeof obj.session_id === "string" && obj.session_id) {
          this._sessionId = obj.session_id;
        }

        if (obj.type === "__neev_exit__") {
          const msg = String(obj.error ?? this.stderrTail.trim() ?? `claude stream-json exited (code ${obj.code ?? "?"})`);
          finish({
            error: msg,
            ...(looksRateLimited(msg) ? { rateLimited: true } : {}),
            ...(looksAuthExpired(msg) ? { authExpired: true } : {}),
          });
          return;
        }

        if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
          const ev = obj.event as Record<string, unknown>;
          const delta = ev.delta as Record<string, unknown> | undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            if (!firstTokenSeen) {
              firstTokenSeen = true;
              cb.onFirstToken?.(Date.now() - started);
            }
            streamedPartials = true;
            text += delta.text;
            cb.onDelta(delta.text);
          }
          return;
        }

        if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
          const m = obj.message as { content?: { type?: string; text?: string; name?: string }[] };
          for (const block of m.content ?? []) {
            if (block.type === "tool_use" && block.name) {
              cb.onProgress?.(`Using ${block.name.replace(/^mcp__neev__/, "")}`);
            } else if (block.type === "text" && typeof block.text === "string" && !streamedPartials) {
              if (!firstTokenSeen) {
                firstTokenSeen = true;
                cb.onFirstToken?.(Date.now() - started);
              }
              text += block.text;
              cb.onDelta(block.text);
            }
          }
          return;
        }

        if (obj.type === "result") {
          const usage = (obj.usage ?? {}) as Record<string, number>;
          if (typeof usage.input_tokens === "number") inputTokens = usage.input_tokens;
          if (typeof usage.output_tokens === "number") outputTokens = usage.output_tokens;
          if (!text && typeof obj.result === "string") {
            text = obj.result;
            cb.onDelta(obj.result);
          }
          const err = obj.is_error ? String(obj.result ?? "Claude Code returned an error") : undefined;
          finish({
            stopReason: String(obj.subtype ?? "end_turn"),
            ...(err
              ? {
                  error: err,
                  ...(looksRateLimited(err) ? { rateLimited: true } : {}),
                  ...(looksAuthExpired(err) ? { authExpired: true } : {}),
                }
              : {}),
          });
        }
      };

      const content = buildClaudeUserContent(promptText, this.cwd, this.neevHome);
      const wire = JSON.stringify({
        type: "user",
        message: { role: "user", content },
      });
      try {
        this.child!.stdin.write(`${wire}\n`);
      } catch (err) {
        this.dead = true;
        finish({ error: err instanceof Error ? err.message : "claude stream-json stdin write failed" });
      }
    });
  }

  close(): void {
    if (this.dead) return;
    this.dead = true;
    this.onLine = null;
    if (this.child) {
      killProcessGroup(this.child, 500);
      this.child = null;
    }
    this.onCloseCb?.();
  }
}
