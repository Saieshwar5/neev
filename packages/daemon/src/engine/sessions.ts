/**
 * Persistent session layer for provider CLIs (subscription-only).
 *
 * Transport preference per provider (auto-detected, cached):
 *   1. ACP     — long-lived JSON-RPC agent server (`agy acp`, `claude-code-acp`, `codex-acp`).
 *                One process per (provider, origin) hosts many concurrent sessions.
 *   2. stream-json — long-lived `agy --print= --input-format stream-json --output-format stream-json`
 *                process, one turn per stdin line (one process per session).
 *   3. spawn   — legacy spawn-per-turn RunnerAdapter (always works; also used by the replay runner).
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { RunnerId, SessionTransport } from "@neev/core";
import type { AssembledPrompt } from "../context.ts";
import type { RunnerRegistry } from "../runners/registry.ts";
import { resolveWorkingBinary } from "../runners/resolve-bin.ts";
import { looksAuthExpired, looksRateLimited, type RunnerRunResult } from "../runners/types.ts";
import { killProcessGroup } from "../sandbox.ts";
import {
  AcpConnection,
  acpProgressFromUpdate,
  acpTextFromUpdate,
  type AcpPermissionRequest,
  type AcpSessionUpdate,
} from "./acp.ts";
import { ClaudeStreamSession } from "./claude-stream.ts";
import { CodexAppServerConnection, CodexAppServerSession } from "./codex-app-server.ts";

export interface TurnInput {
  /** Incremental text for persistent sessions (after the first turn). */
  text: string;
  /** Full self-contained prompt (identity + memory + tools + history + text). Used on the first turn and by spawn sessions. */
  buildFullPrompt: () => AssembledPrompt;
  model: string;
  signal: AbortSignal;
}

export interface TurnCallbacks {
  onDelta: (text: string) => void;
  onProgress?: (label: string) => void;
  onRaw?: (line: string) => void;
  /** Fires once with ms from send() to first streamed token. */
  onFirstToken?: (ms: number) => void;
}

export interface TurnResult extends RunnerRunResult {
  stopReason?: string;
  cancelled?: boolean;
}

export interface AgentSession {
  readonly providerId: RunnerId;
  readonly transport: SessionTransport;
  readonly sessionId: string | null;
  readonly turns: number;
  readonly busy: boolean;
  send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult>;
  isAlive(): boolean;
  close(): void;
}

const emptyResult = (started: number, extra: Partial<TurnResult> = {}): TurnResult => ({
  text: "",
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  durationMs: Date.now() - started,
  rawCli: "",
  ...extra,
});

// ─── Spawn (legacy, last resort) ─────────────────────────────────────────────

export class SpawnSession implements AgentSession {
  readonly transport = "spawn" as const;
  readonly sessionId: string | null = null;
  turns = 0;
  busy = false;
  private closed = false;
  readonly providerId: RunnerId;
  private runners: RunnerRegistry;
  private cwd: string;
  private env: Record<string, string>;

  constructor(providerId: RunnerId, runners: RunnerRegistry, cwd: string, env: Record<string, string>) {
    this.providerId = providerId;
    this.runners = runners;
    this.cwd = cwd;
    this.env = env;
  }

  async send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult> {
    this.busy = true;
    const started = Date.now();
    let first = false;
    try {
      const adapter = this.runners.get(this.providerId);
      const res = await adapter.run(
        { prompt: input.buildFullPrompt(), model: input.model, cwd: this.cwd, signal: input.signal, env: this.env },
        {
          onDelta: (d) => {
            if (!first && d) {
              first = true;
              cb.onFirstToken?.(Date.now() - started);
            }
            cb.onDelta(d);
          },
          onRaw: cb.onRaw,
        },
      );
      this.turns += 1;
      return { ...res, cancelled: input.signal.aborted };
    } finally {
      this.busy = false;
    }
  }

  isAlive(): boolean {
    return !this.closed;
  }

  close(): void {
    this.closed = true;
  }
}

// ─── ACP ─────────────────────────────────────────────────────────────────────

const NEEV_CMD_ALLOW = /^\s*(?:[\w./-]*\/)?neev-(?:browser|view|tool)\b/;
const SAFE_READ_CMD = /^\s*(ls|cat|head|tail|wc|pwd|date|echo|grep|rg|find|stat|file|which|tree|du|df|jq|sort|uniq|cut|diff)\b[^;&|`$<>]*$/;
const CATASTROPHIC_CMD = /\b(rm\s+-rf\s+\/(?:\s|$)|mkfs\.|dd\s+if=|shutdown|reboot|poweroff)\b/;

/** Permission policy for background worker ACP sessions (Front Desk is always blocked separately via noToolsSessions). */
export function neevPermissionPolicy(mode: "allowlist" | "auto") {
  return (req: AcpPermissionRequest): string | null => {
    const allow = req.options?.find((o) => String(o.kind ?? "").startsWith("allow_once")) ??
      req.options?.find((o) => String(o.kind ?? "").startsWith("allow"));
    if (!allow) return null;
    const raw = req.toolCall?.rawInput ?? (req.toolCall as { args?: Record<string, unknown> } | undefined)?.args ?? {};
    const cmd = String(raw.CommandLine ?? raw.command ?? raw.cmd ?? req.toolCall?.title ?? "");
    if (cmd && CATASTROPHIC_CMD.test(cmd)) return null;
    if (mode === "auto") return allow.optionId;
    const kind = String(req.toolCall?.kind ?? "");
    if (["read", "search", "fetch", "think"].includes(kind)) return allow.optionId;
    if (kind === "execute") {
      if (NEEV_CMD_ALLOW.test(cmd) || SAFE_READ_CMD.test(cmd)) return allow.optionId;
      return null;
    }
    if (kind === "edit") return allow.optionId; // workspace-scoped by the agent (cwd / add-dir)
    return null;
  };
}

export class AcpAgentSession implements AgentSession {
  readonly transport = "acp" as const;
  readonly providerId: RunnerId;
  readonly sessionId: string;
  turns = 0;
  busy = false;
  private conn: AcpConnection;
  private currentModel: string | null = null;
  private closed = false;
  readonly createdAt = Date.now();

  constructor(providerId: RunnerId, conn: AcpConnection, sessionId: string, initialModel: string | null) {
    this.providerId = providerId;
    this.conn = conn;
    this.sessionId = sessionId;
    this.currentModel = initialModel;
  }

  async send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult> {
    const started = Date.now();
    if (!this.isAlive()) return emptyResult(started, { error: "ACP session is not alive" });
    this.busy = true;
    let text = "";
    let first = false;
    const raw: string[] = [];
    const onAbort = () => this.conn.cancel(this.sessionId);
    try {
      if (input.model && input.model !== this.currentModel) {
        try {
          await this.conn.setModel(this.sessionId, input.model);
          this.currentModel = input.model;
        } catch (e) {
          cb.onRaw?.(`[acp] set_model ${input.model} failed: ${(e as Error).message}`);
        }
      }
      const promptText = this.turns === 0 ? input.buildFullPrompt().cliPrompt : input.text;
      if (input.signal.aborted) return emptyResult(started, { cancelled: true, stopReason: "cancelled" });
      input.signal.addEventListener("abort", onAbort, { once: true });
      let inputTokens = 0;
      let outputTokens = 0;
      const res = await this.conn.prompt(this.sessionId, promptText, (u: AcpSessionUpdate) => {
        const line = JSON.stringify(u);
        if (raw.length < 400) raw.push(line.slice(0, 2000));
        cb.onRaw?.(line.length > 600 ? `${line.slice(0, 600)}…` : line);
        const d = acpTextFromUpdate(u);
        if (d) {
          if (!first) {
            first = true;
            cb.onFirstToken?.(Date.now() - started);
          }
          text += d;
          cb.onDelta(d);
          return;
        }
        if (u.sessionUpdate === "neev_permission_decision") {
          const tc = u.toolCall as { title?: string; name?: string } | undefined;
          if (!u.optionId) cb.onProgress?.(`Blocked (needs permission): ${tc?.title || tc?.name || "tool"}`.slice(0, 160));
          return;
        }
        if (u.sessionUpdate === "usage_update") {
          const tu = (u._meta as { antigravity?: { turnUsage?: { inputTokens?: number; outputTokens?: number } } } | undefined)
            ?.antigravity?.turnUsage;
          if (tu) {
            inputTokens += tu.inputTokens ?? 0;
            outputTokens += tu.outputTokens ?? 0;
          }
          return;
        }
        const progress = acpProgressFromUpdate(u);
        if (progress) cb.onProgress?.(progress);
      });
      this.turns += 1;
      const usage = res.usage ?? {};
      const cancelled = res.stopReason === "cancelled";
      const refusal = res.stopReason === "refusal" ? "Agent refused the request" : undefined;
      return {
        text: text.trim(),
        inputTokens: usage.inputTokens || inputTokens,
        outputTokens: usage.outputTokens || outputTokens,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: raw.join("\n"),
        stopReason: res.stopReason,
        cancelled,
        ...(refusal ? { error: refusal } : {}),
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        ...emptyResult(started, { text: text.trim(), rawCli: raw.join("\n") }),
        error: msg,
        ...(looksRateLimited(msg) ? { rateLimited: true } : {}),
        ...(looksAuthExpired(msg) ? { authExpired: true } : {}),
        cancelled: input.signal.aborted,
      };
    } finally {
      input.signal.removeEventListener("abort", onAbort);
      this.busy = false;
    }
  }

  isAlive(): boolean {
    return !this.closed && this.conn.alive;
  }

  markModel(model: string): void {
    this.currentModel = model;
  }

  private onClose?: () => void;

  setOnClose(fn: () => void): void {
    this.onClose = fn;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
    void this.conn.closeSession(this.sessionId);
  }
}

// ─── stream-json (agy long-lived print mode) ─────────────────────────────────

export class StreamJsonSession implements AgentSession {
  readonly transport = "stream-json" as const;
  readonly providerId: RunnerId = "agy";
  sessionId: string | null = null;
  turns = 0;
  busy = false;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private dead = false;
  private lineHandler: ((obj: Record<string, unknown>, line: string) => void) | null = null;
  private model: string;
  private bin: string;
  private cwd: string;
  private env: Record<string, string>;
  private extraArgs: string[];
  private readonly resumed: boolean;

  constructor(
    bin: string,
    cwd: string,
    env: Record<string, string>,
    model: string,
    extraArgs: string[] = [],
    resumeId: string | null = null,
  ) {
    this.bin = bin;
    this.cwd = cwd;
    this.env = env;
    this.extraArgs = extraArgs;
    this.model = model;
    this.sessionId = resumeId;
    this.resumed = Boolean(resumeId);
  }

  start(): void {
    const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--print=", "--disable-slash-commands", ...this.extraArgs];
    if (this.model) args.push("--model", this.model);
    if (this.sessionId) args.push("--conversation", this.sessionId);
    const child = spawn(this.bin, args, {
      cwd: this.cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.env },
    });
    this.child = child;
    // Drain stderr continuously so verbose CLI output never fills the 64 KB pipe buffer and deadlocks.
    child.stderr.resume();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (obj.event === "init" && typeof obj.conversation_id === "string") this.sessionId = obj.conversation_id;
          this.lineHandler?.(obj, line);
        } catch {
          // non-JSON noise
        }
      }
    });
    child.stdin.on("error", () => {});
    child.on("error", (err) => {
      this.dead = true;
      this.lineHandler?.({ event: "__error__", error: err.message }, "");
    });
    child.on("exit", () => {
      this.dead = true;
      this.lineHandler?.({ event: "__exit__" }, "");
    });
  }

  async send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult> {
    const started = Date.now();
    if (!this.child) this.start();
    if (this.dead || !this.child) return emptyResult(started, { error: "stream-json session is not alive" });
    if (input.model && input.model !== this.model && this.turns > 0) {
      cb.onRaw?.(`[stream-json] model switch to ${input.model} requires a new session; continuing on ${this.model}`);
    }
    this.busy = true;
    const promptText = this.turns === 0 && !this.resumed ? input.buildFullPrompt().cliPrompt : input.text;
    const raw: string[] = [];
    let text = "";
    let first = false;
    return new Promise<TurnResult>((resolve) => {
      const finish = (extra: Partial<TurnResult>) => {
        this.lineHandler = null;
        input.signal.removeEventListener("abort", onAbort);
        this.busy = false;
        this.turns += 1;
        resolve({ ...emptyResult(started), text: text.trim(), rawCli: raw.join("\n"), ...extra });
      };
      const onAbort = () => {
        // No protocol-level cancel in stream-json: kill the process; next turn resumes via --conversation.
        if (this.child) killProcessGroup(this.child, 300);
        this.dead = true;
        finish({ cancelled: true, stopReason: "cancelled" });
      };
      input.signal.addEventListener("abort", onAbort, { once: true });
      this.lineHandler = (obj, line) => {
        if (obj.event === "__error__") {
          finish({ error: String(obj.error ?? "stream-json spawn failed") });
          return;
        }
        if (obj.event === "__exit__") {
          finish({ error: "stream-json agent exited" });
          return;
        }
        if (raw.length < 400) raw.push(line.slice(0, 2000));
        cb.onRaw?.(line.length > 600 ? `${line.slice(0, 600)}…` : line);
        if (obj.event === "step_update") {
          const su = obj.step_update as Record<string, unknown>;
          if (su.step_type === "agent_response" && typeof su.text_delta === "string" && su.text_delta) {
            if (!first) {
              first = true;
              cb.onFirstToken?.(Date.now() - started);
            }
            text += su.text_delta;
            cb.onDelta(su.text_delta);
          } else if (typeof su.step_type === "string" && su.step_type !== "user_input" && su.state === "ACTIVE") {
            cb.onProgress?.(`Working: ${String(su.step_type).replace(/_/g, " ")}`);
          }
        } else if (obj.event === "result") {
          const r = obj.result as Record<string, unknown>;
          const usage = (r.usage ?? {}) as Record<string, number>;
          const err = r.status && r.status !== "SUCCESS" ? String(r.error ?? r.status) : undefined;
          if (!text && typeof r.response === "string") text = r.response;
          finish({
            inputTokens: usage.input_tokens ?? 0,
            outputTokens: usage.output_tokens ?? 0,
            stopReason: String(r.finished_reason ?? "end_turn"),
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
      try {
        this.child!.stdin.write(`${JSON.stringify({ event: "user", message: { role: "user", content: promptText } })}\n`);
      } catch (err) {
        this.dead = true;
        finish({ error: err instanceof Error ? err.message : "stream-json stdin write failed" });
      }
    });
  }

  isAlive(): boolean {
    return !this.dead;
  }

  close(): void {
    this.dead = true;
    if (this.child) {
      try {
        this.child.stdin.end();
      } catch {
        // ignore
      }
      killProcessGroup(this.child, 500);
    }
  }
}

// ─── Session manager / warm pool ─────────────────────────────────────────────

function onPath(name: string): string | null {
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), join(homedir(), ".local", "bin"), "/usr/local/bin", "/usr/bin"];
  for (const d of dirs) {
    const p = join(d, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // continue
    }
  }
  return null;
}

/** Known ACP entry points (only used when the binary is actually installed). */
const ACP_COMMANDS: Partial<Record<RunnerId, { bin: string; args: string[] }[]>> = {
  agy: [{ bin: "agy", args: ["acp"] }],
  claude: [{ bin: "claude-code-acp", args: [] }, { bin: "claude-agent-acp", args: [] }],
  codex: [{ bin: "codex-acp", args: [] }],
};

export interface SessionManagerDeps {
  runners: RunnerRegistry;
  cwd: string;
  addDirs: () => string[];
  env: (origin: "interactive" | "autonomous") => Record<string, string>;
  warmEnabled: () => boolean;
  permissionMode?: "allowlist" | "auto";
  /** Local Neev HTTP API origin (e.g. http://127.0.0.1:4747) used to inject native Neev MCP into workers. */
  getApiBaseUrl?: () => string | null;
  /** Path to packages/daemon/src/mcp/neev-mcp-stdio.ts for ACP stdio MCP bridge injection. */
  mcpStdioScript?: string | null;
  piSessionFactory?: (opts: { origin: "interactive" | "autonomous"; model: string; noTools?: boolean }) => AgentSession;
  log?: (line: string) => void;
}

interface AcpHost {
  conn: AcpConnection | null;
  starting: Promise<AcpConnection> | null;
  restarts: number;
  lastFailureAt: number;
  lastUsedAt: number;
  activeSessions: Set<AcpAgentSession>;
  idle: AcpAgentSession[];
}

interface CodexHost {
  conn: CodexAppServerConnection | null;
  starting: Promise<CodexAppServerConnection> | null;
  restarts: number;
  lastFailureAt: number;
  lastUsedAt: number;
  activeSessions: Set<CodexAppServerSession>;
}

/** Sleep idle ACP/Codex hosts after 8 minutes of inactivity to keep laptop RAM lean. */
const IDLE_ACP_SLEEP_MS = 8 * 60_000;

export interface SessionStatus {
  providerId: RunnerId;
  origin: string;
  transport: SessionTransport;
  alive: boolean;
  pid?: number;
  idleWarm: number;
  restarts: number;
}

export class SessionManager {
  private deps: SessionManagerDeps;
  private transportCache = new Map<RunnerId, { transport: SessionTransport; bin?: string; args?: string[] }>();
  private hosts = new Map<string, AcpHost>();
  private codexHosts = new Map<string, CodexHost>();
  private noToolsSessions = new Set<string>();
  private prewarming = new Set<string>();
  private stopped = false;

  constructor(deps: SessionManagerDeps) {
    this.deps = deps;
  }

  /** Detect best transport for a provider (cached). */
  detectTransport(providerId: RunnerId): { transport: SessionTransport; bin?: string; args?: string[] } {
    const cached = this.transportCache.get(providerId);
    if (cached) return cached;
    if (providerId === "pi" && this.deps.piSessionFactory) {
      const found = { transport: "pi-api" as const };
      this.transportCache.set(providerId, found);
      return found;
    }
    let found: { transport: SessionTransport; bin?: string; args?: string[] } = { transport: "spawn" };
    if (this.deps.warmEnabled() && providerId !== "replay" && providerId !== "pi") {
      // 1) Codex official persistent JSON-RPC app-server (`codex app-server --listen stdio://`)
      if (providerId === "codex") {
        const bin = resolveWorkingBinary("codex")?.path;
        if (bin) {
          const probe = spawnSync(bin, ["app-server", "--help"], {
            encoding: "utf8",
            timeout: 4_000,
            stdio: ["ignore", "pipe", "pipe"],
          });
          if (probe.status === 0 && /app server/i.test(`${probe.stdout ?? ""}\n${probe.stderr ?? ""}`)) {
            found = { transport: "codex-app-server", bin };
          }
        }
      }
      // 2) Claude Code official bidirectional stream-json transport
      if (found.transport === "spawn" && providerId === "claude") {
        const bin = resolveWorkingBinary("claude")?.path;
        if (bin) {
          found = { transport: "stream-json", bin };
        }
      }
      // 3) ACP servers (`agy acp`, or optional community `codex-acp` / `claude-code-acp`)
      if (found.transport === "spawn") {
        for (const cand of ACP_COMMANDS[providerId] ?? []) {
          const bin = cand.bin === "agy" ? resolveWorkingBinary("agy")?.path ?? null : onPath(cand.bin);
          if (!bin) continue;
          if (cand.bin === "agy") {
            const probe = spawnSync(bin, ["acp", "--help"], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] });
            const combined = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
            if (!/Agent Client Protocol/i.test(combined)) continue;
          }
          found = { transport: "acp", bin, args: cand.args };
          break;
        }
      }
      if (found.transport === "spawn" && providerId === "agy") {
        const bin = resolveWorkingBinary("agy")?.path;
        if (bin) found = { transport: "stream-json", bin };
      }
    }
    this.transportCache.set(providerId, found);
    return found;
  }

  invalidateDetection(): void {
    this.transportCache.clear();
  }

  /**
   * Flush warm ACP hosts & transport cache for a provider (called after auth expires or finishes re-authenticating).
   */
  resetProvider(providerId: RunnerId): void {
    this.transportCache.delete(providerId);
    for (const [key, host] of this.hosts) {
      if (!key.startsWith(`${providerId}:`)) continue;
      host.idle = [];
      host.activeSessions.clear();
      try {
        host.conn?.dispose();
      } catch {
        // ignore
      }
      host.conn = null;
      host.starting = null;
      host.lastFailureAt = 0;
    }
    if (providerId === "codex") {
      for (const [, ch] of this.codexHosts) {
        ch.activeSessions.clear();
        try {
          ch.conn?.dispose();
        } catch {
          // ignore
        }
        ch.conn = null;
        ch.starting = null;
        ch.lastFailureAt = 0;
      }
    }
  }

  private hostKey(providerId: RunnerId, origin: string): string {
    return `${providerId}:${origin}`;
  }

  private async ensureHost(providerId: RunnerId, origin: "interactive" | "autonomous"): Promise<AcpConnection> {
    const key = this.hostKey(providerId, origin);
    let host = this.hosts.get(key);
    if (!host) {
      host = { conn: null, starting: null, restarts: 0, lastFailureAt: 0, lastUsedAt: Date.now(), activeSessions: new Set(), idle: [] };
      this.hosts.set(key, host);
    }
    host.lastUsedAt = Date.now();
    if (host.conn?.alive) return host.conn;
    if (host.starting) return host.starting;
    const det = this.detectTransport(providerId);
    if (det.transport !== "acp" || !det.bin) throw new Error(`${providerId} has no ACP transport`);
    if (host.conn && !host.conn.alive) {
      host.restarts += 1;
      host.idle = [];
    }
    const h = host;
    const startPromise = (async (): Promise<AcpConnection> => {
      const sinceFail = Date.now() - h.lastFailureAt;
      if (h.lastFailureAt && sinceFail < 2_000) {
        await new Promise((r) => setTimeout(r, 2_000 - sinceFail));
      }
      if (this.stopped) throw new Error("SessionManager stopped");
      const args = [...(det.args ?? [])];
      if (providerId === "agy") {
        for (const d of this.deps.addDirs()) args.push("--add-dir", d);
      }
      const basePolicy = neevPermissionPolicy(this.deps.permissionMode ?? "allowlist");
      const conn = new AcpConnection({
        command: det.bin!,
        args,
        cwd: this.deps.cwd,
        env: this.deps.env(origin),
        onPermission: (req) => {
          if (this.noToolsSessions.has(String(req.sessionId))) return null;
          return basePolicy(req);
        },
        onExit: (code) => {
          this.deps.log?.(`[acp] ${key} exited code=${code}`);
          h.lastFailureAt = Date.now();
          h.idle = [];
        },
      });
      try {
        await conn.start();
        if (this.stopped) {
          conn.dispose();
          throw new Error("SessionManager stopped");
        }
        h.conn = conn;
        this.deps.log?.(`[acp] ${key} ready pid=${conn.pid}`);
        return conn;
      } catch (e) {
        h.lastFailureAt = Date.now();
        conn.dispose();
        throw e;
      }
    })().finally(() => {
      if (h.starting === startPromise) h.starting = null;
    });
    h.starting = startPromise;
    return startPromise;
  }

  private buildAcpMcpServers(noTools?: boolean): Record<string, unknown>[] {
    if (noTools) return [];
    const baseUrl = this.deps.getApiBaseUrl?.()?.replace(/\/+$/, "");
    const stdioScript = this.deps.mcpStdioScript;
    if (!baseUrl || !stdioScript) return [];
    return [
      {
        name: "neev",
        command: process.execPath,
        args: ["--experimental-strip-types", stdioScript],
        env: [{ name: "NEEV_API_URL", value: baseUrl }],
      },
    ];
  }

  private async ensureCodexHost(origin: "interactive" | "autonomous"): Promise<CodexAppServerConnection> {
    const key = this.hostKey("codex", origin);
    let host = this.codexHosts.get(key);
    if (!host) {
      host = { conn: null, starting: null, restarts: 0, lastFailureAt: 0, lastUsedAt: Date.now(), activeSessions: new Set() };
      this.codexHosts.set(key, host);
    }
    host.lastUsedAt = Date.now();
    if (host.conn?.alive) return host.conn;
    if (host.starting) return host.starting;
    const det = this.detectTransport("codex");
    if (det.transport !== "codex-app-server" || !det.bin) throw new Error("codex app-server transport unavailable");
    if (host.conn && !host.conn.alive) host.restarts += 1;

    const h = host;
    const startPromise = (async (): Promise<CodexAppServerConnection> => {
      const sinceFail = Date.now() - h.lastFailureAt;
      if (h.lastFailureAt && sinceFail < 2_000) {
        await new Promise((r) => setTimeout(r, 2_000 - sinceFail));
      }
      if (this.stopped) throw new Error("SessionManager stopped");
      const conn = new CodexAppServerConnection({
        binPath: det.bin!,
        cwd: this.deps.cwd,
        env: this.deps.env(origin),
        onExit: (code) => {
          this.deps.log?.(`[codex-app-server] ${key} exited code=${code}`);
          h.lastFailureAt = Date.now();
        },
      });
      try {
        await conn.start();
        if (this.stopped) {
          conn.dispose();
          throw new Error("SessionManager stopped");
        }
        h.conn = conn;
        this.deps.log?.(`[codex-app-server] ${key} ready pid=${conn.pid}`);
        return conn;
      } catch (e) {
        h.lastFailureAt = Date.now();
        conn.dispose();
        throw e;
      }
    })().finally(() => {
      if (h.starting === startPromise) h.starting = null;
    });
    h.starting = startPromise;
    return startPromise;
  }

  private async newAcpSession(
    providerId: RunnerId,
    origin: "interactive" | "autonomous",
    systemPromptAppend?: string,
    model?: string,
    noTools?: boolean,
  ): Promise<AcpAgentSession> {
    const conn = await this.ensureHost(providerId, origin);
    const additionalDirectories = this.deps.addDirs();
    const mcpServers = this.buildAcpMcpServers(noTools);
    const res = await conn.newSession({
      cwd: this.deps.cwd,
      mcpServers,
      ...(systemPromptAppend ? { systemPromptAppend } : {}),
      ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    });
    const s = new AcpAgentSession(providerId, conn, res.sessionId, res.models?.currentModelId ?? null);
    const hostRef = this.hosts.get(this.hostKey(providerId, origin));
    hostRef?.activeSessions.add(s);
    if (hostRef) hostRef.lastUsedAt = Date.now();
    s.setOnClose(() => {
      this.noToolsSessions.delete(s.sessionId);
      hostRef?.activeSessions.delete(s);
    });
    if (model) {
      try {
        await conn.setModel(res.sessionId, model);
        s.markModel(model);
      } catch {
        // keep default model
      }
    }
    return s;
  }

  /**
   * Get a worker session for a task. Uses a pre-warmed idle ACP session when available.
   * Falls back ACP → stream-json → spawn.
   */
  async acquire(providerId: RunnerId, opts: { origin: "interactive" | "autonomous"; model: string; resumeSessionId?: string | null; systemPromptAppend?: string; noTools?: boolean }): Promise<AgentSession> {
    if (providerId === "pi" && this.deps.piSessionFactory) {
      return this.deps.piSessionFactory({ origin: opts.origin, model: opts.model, noTools: opts.noTools });
    }
    const det = this.detectTransport(providerId);
    const env = this.deps.env(opts.origin);
    if (det.transport === "codex-app-server" && providerId === "codex") {
      try {
        const conn = await this.ensureCodexHost(opts.origin);
        const baseUrl = this.deps.getApiBaseUrl?.()?.replace(/\/+$/, "");
        const s = new CodexAppServerSession({
          conn,
          cwd: this.deps.cwd,
          model: opts.model,
          noTools: opts.noTools,
          mcpUrl: !opts.noTools && baseUrl ? `${baseUrl}/mcp` : null,
          systemPromptAppend: opts.systemPromptAppend,
          resumeThreadId: opts.resumeSessionId ?? null,
        });
        const hostRef = this.codexHosts.get(this.hostKey("codex", opts.origin));
        hostRef?.activeSessions.add(s);
        if (hostRef) hostRef.lastUsedAt = Date.now();
        s.setOnClose(() => {
          hostRef?.activeSessions.delete(s);
        });
        return s;
      } catch (e) {
        this.deps.log?.(`[codex-app-server] unavailable, falling back: ${(e as Error).message}`);
      }
    }
    if (det.transport === "stream-json" && providerId === "claude" && det.bin) {
      const baseUrl = this.deps.getApiBaseUrl?.()?.replace(/\/+$/, "");
      return new ClaudeStreamSession({
        binPath: det.bin,
        cwd: this.deps.cwd,
        env,
        model: opts.model,
        noTools: opts.noTools,
        mcpUrl: !opts.noTools && baseUrl ? `${baseUrl}/mcp` : null,
        systemPromptAppend: opts.systemPromptAppend,
        resumeSessionId: opts.resumeSessionId ?? null,
      });
    }
    if (det.transport === "acp") {
      try {
        const host = this.hosts.get(this.hostKey(providerId, opts.origin));
        if (!opts.systemPromptAppend && !opts.noTools && host?.conn?.alive) {
          while (host.idle.length > 0) {
            const s = host.idle.shift()!;
            if (s.isAlive()) {
              void this.prewarm(providerId, opts.origin, 1);
              return s;
            }
          }
        }
        const s = await this.newAcpSession(providerId, opts.origin, opts.systemPromptAppend, opts.model, opts.noTools);
        if (opts.noTools) this.noToolsSessions.add(s.sessionId);
        void this.prewarm(providerId, opts.origin, 1);
        return s;
      } catch (e) {
        this.deps.log?.(`[acp] ${providerId} unavailable, falling back: ${(e as Error).message}`);
      }
    }
    if ((det.transport === "stream-json" || det.transport === "acp") && providerId === "agy") {
      const bin = resolveWorkingBinary("agy")?.path;
      if (bin) {
        const extra: string[] = [];
        if (!opts.noTools) {
          for (const d of this.deps.addDirs()) extra.push("--add-dir", d);
        }
        const s = new StreamJsonSession(bin, this.deps.cwd, env, opts.model, extra, opts.resumeSessionId ?? null);
        s.start();
        return s;
      }
    }
    const spawnEnv: Record<string, string> = {
      ...env,
      ...(opts.noTools ? { NEEV_NO_TOOLS: "1" } : {}),
      ...(providerId === "codex" && opts.resumeSessionId ? { NEEV_CODEX_RESUME_ID: opts.resumeSessionId } : {}),
    };
    return new SpawnSession(providerId, this.deps.runners, this.deps.cwd, spawnEnv);
  }

  /** Keep `count` idle pre-created ACP sessions ready (instant task start). */
  async prewarm(providerId: RunnerId, origin: "interactive" | "autonomous", count: number): Promise<void> {
    if (this.stopped) return;
    if (this.detectTransport(providerId).transport !== "acp") return;
    const key = this.hostKey(providerId, origin);
    if (this.prewarming.has(key)) return;
    this.prewarming.add(key);
    try {
      await this.ensureHost(providerId, origin);
      const host = this.hosts.get(key);
      if (!host || this.stopped) return;
      host.idle = host.idle.filter((s) => s.isAlive());
      while (host.idle.length < count && !this.stopped) {
        const s = await this.newAcpSession(providerId, origin);
        if (this.stopped) {
          s.close();
          break;
        }
        host.idle.push(s);
      }
    } catch (e) {
      this.deps.log?.(`[acp] prewarm ${key} failed: ${(e as Error).message}`);
    } finally {
      this.prewarming.delete(key);
    }
  }

  /** Dedicated Front Desk session (with system prompt baked in when the transport supports it). */
  async createFrontDeskSession(providerId: RunnerId, model: string, systemPromptAppend: string): Promise<AgentSession> {
    return this.acquire(providerId, { origin: "interactive", model, systemPromptAppend });
  }

  /** Health check: sleep idle ACP hosts after 30 min of inactivity, or restart dead hosts that had recent demand. */
  async healthCheck(): Promise<void> {
    const now = Date.now();
    for (const [key, host] of this.hosts) {
      if (host.conn?.alive) {
        const hasBusy = [...host.activeSessions].some((s) => s.busy);
        if (hasBusy) {
          host.lastUsedAt = now;
        } else if (now - host.lastUsedAt >= IDLE_ACP_SLEEP_MS) {
          this.deps.log?.(`[acp] sleeping idle ${key} host after 8m inactivity to save RAM/battery`);
          host.idle = [];
          host.activeSessions.clear();
          host.conn.dispose();
          host.conn = null;
        }
        continue;
      }
      if (host.conn && !host.conn.alive && !host.starting && now - host.lastUsedAt < IDLE_ACP_SLEEP_MS) {
        const [providerId, origin] = key.split(":") as [RunnerId, "interactive" | "autonomous"];
        this.deps.log?.(`[acp] health: restarting ${key}`);
        await this.prewarm(providerId, origin, 1);
      }
    }
    for (const [key, ch] of this.codexHosts) {
      if (ch.conn?.alive) {
        const hasBusy = [...ch.activeSessions].some((s) => s.busy);
        if (hasBusy) {
          ch.lastUsedAt = now;
        } else if (now - ch.lastUsedAt >= IDLE_ACP_SLEEP_MS) {
          this.deps.log?.(`[codex-app-server] sleeping idle ${key} host after 8m inactivity`);
          ch.activeSessions.clear();
          ch.conn.dispose();
          ch.conn = null;
        }
      }
    }
  }

  /** Immediately sleeps all idle (non-busy) ACP and Codex hosts under high RAM pressure. */
  sleepIdleNow(): number {
    let slept = 0;
    for (const [key, host] of this.hosts) {
      if (!host.conn?.alive) continue;
      const hasBusy = [...host.activeSessions].some((s) => s.busy);
      if (hasBusy) continue;
      this.deps.log?.(`[acp] high RAM pressure — sleeping idle ${key} host immediately`);
      host.idle = [];
      host.activeSessions.clear();
      host.conn.dispose();
      host.conn = null;
      slept++;
    }
    for (const [key, ch] of this.codexHosts) {
      if (!ch.conn?.alive) continue;
      const hasBusy = [...ch.activeSessions].some((s) => s.busy);
      if (hasBusy) continue;
      this.deps.log?.(`[codex-app-server] high RAM pressure — sleeping idle ${key} host immediately`);
      ch.activeSessions.clear();
      ch.conn.dispose();
      ch.conn = null;
      slept++;
    }
    return slept;
  }

  status(): SessionStatus[] {
    const out: SessionStatus[] = [];
    for (const [key, host] of this.hosts) {
      const [providerId, origin] = key.split(":") as [RunnerId, string];
      out.push({
        providerId,
        origin,
        transport: "acp",
        alive: Boolean(host.conn?.alive),
        ...(host.conn?.pid ? { pid: host.conn.pid } : {}),
        idleWarm: host.idle.filter((s) => s.isAlive()).length,
        restarts: host.restarts,
      });
    }
    for (const [key, ch] of this.codexHosts) {
      const [providerId, origin] = key.split(":") as [RunnerId, string];
      out.push({
        providerId,
        origin,
        transport: "codex-app-server",
        alive: Boolean(ch.conn?.alive),
        ...(ch.conn?.pid ? { pid: ch.conn.pid } : {}),
        idleWarm: ch.activeSessions.size,
        restarts: ch.restarts,
      });
    }
    return out;
  }

  stop(): void {
    this.stopped = true;
    for (const host of this.hosts.values()) {
      host.idle = [];
      host.conn?.dispose();
    }
    this.hosts.clear();
    for (const ch of this.codexHosts.values()) {
      ch.activeSessions.clear();
      ch.conn?.dispose();
    }
    this.codexHosts.clear();
    this.noToolsSessions.clear();
    this.prewarming.clear();
  }
}
