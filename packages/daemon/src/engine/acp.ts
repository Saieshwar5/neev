/**
 * Agent Client Protocol (ACP) client — JSON-RPC 2.0 over stdio (newline-delimited).
 *
 * Drives a long-lived provider CLI agent server (e.g. `agy acp`, `claude-code-acp`, `codex-acp`)
 * so that Neev keeps warm, persistent sessions instead of spawning a new CLI for every turn.
 *
 * Verified against `agy acp` 1.6.0:
 *   initialize → { protocolVersion: 1, agentCapabilities: { loadSession, sessionCapabilities{resume,close,load,list,fork}, _meta.antigravity.systemPrompt.append } }
 *   session/new { cwd, mcpServers, _meta.antigravity.systemPrompt.append } → { sessionId, models, modes, configOptions }
 *   session/set_model { sessionId, modelId } → {}
 *   session/prompt { sessionId, prompt: [{type:"text", text}] } → { stopReason: "end_turn" | "cancelled" | ..., usage }
 *   session/update notifications: agent_message_chunk, agent_thought_chunk, tool_call, tool_call_update,
 *     usage_update, session_info_update, available_commands_update, config_option_update
 *   session/request_permission (agent → client request) { toolCall, options:[{optionId, kind: allow_once|reject_once...}] }
 *   session/cancel (notification) → in-flight prompt resolves with stopReason "cancelled"
 * One process can host many concurrent sessions.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { killProcessGroup } from "../sandbox.ts";

export interface AcpToolCall {
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  name?: string;
  rawInput?: Record<string, unknown>;
}

export interface AcpPermissionRequest {
  sessionId: string;
  toolCall: AcpToolCall;
  options: { optionId: string; name?: string; kind?: string }[];
}

export type AcpSessionUpdate = Record<string, unknown> & { sessionUpdate: string };

export interface AcpPromptResult {
  stopReason: string;
  usage?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; totalTokens?: number };
}

export interface AcpNewSessionResult {
  sessionId: string;
  models?: { currentModelId?: string; availableModels?: { modelId: string; name: string }[] };
  [k: string]: unknown;
}

export interface AcpConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Decide which permission option to select; return null to reject/cancel. */
  onPermission?: (req: AcpPermissionRequest) => string | null;
  /** Raw protocol log (direction, line). */
  onLog?: (dir: "in" | "out" | "err", line: string) => void;
  onExit?: (code: number | null) => void;
  requestTimeoutMs?: number;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  method: string;
}

export class AcpError extends Error {
  code: number | undefined;
  data: unknown;
  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export class AcpConnection {
  private opts: AcpConnectionOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private sessionHandlers = new Map<string, (u: AcpSessionUpdate) => void>();
  private exited = false;
  private stderrTail = "";
  initializeResult: Record<string, unknown> | null = null;
  readonly startedAt = Date.now();
  lastActivityAt = Date.now();

  constructor(opts: AcpConnectionOptions) {
    this.opts = opts;
  }

  get alive(): boolean {
    return Boolean(this.child) && !this.exited;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get recentStderr(): string {
    return this.stderrTail;
  }

  async start(): Promise<Record<string, unknown>> {
    if (this.child) throw new Error("ACP connection already started");
    const child = spawn(this.opts.command, this.opts.args, {
      cwd: this.opts.cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(this.opts.env ?? {}) },
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => this.onData(d));
    child.stderr.on("data", (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-4000);
      this.opts.onLog?.("err", d);
    });
    child.stdin.on("error", () => {
      // EPIPE when the agent dies — handled via exit.
    });
    const onGone = (code: number | null) => {
      if (this.exited) return;
      this.exited = true;
      const err = new AcpError(`ACP agent exited (code ${code ?? "signal"}). ${this.stderrTail.slice(-300)}`.trim());
      for (const [, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.opts.onExit?.(code);
    };
    child.on("exit", onGone);
    child.on("error", (e) => {
      this.stderrTail += `\n${e.message}`;
      onGone(null);
    });

    const init = (await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "neev-daemon", version: "0.2.0" },
      },
      30_000,
    )) as Record<string, unknown>;
    this.initializeResult = init;
    return init;
  }

  private onData(chunk: string): void {
    this.lastActivityAt = Date.now();
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      this.opts.onLog?.("in", line);
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: Record<string, unknown>): void {
    const id = msg.id;
    const method = typeof msg.method === "string" ? msg.method : null;
    if (method === null && (typeof id === "number" || typeof id === "string")) {
      const p = this.pending.get(Number(id));
      if (!p) return;
      this.pending.delete(Number(id));
      if (p.timer) clearTimeout(p.timer);
      if (msg.error && typeof msg.error === "object") {
        const e = msg.error as { message?: string; code?: number; data?: unknown };
        p.reject(new AcpError(`${p.method}: ${e.message ?? "ACP error"}`, e.code, e.data));
      } else {
        p.resolve(msg.result);
      }
      return;
    }
    if (!method) return;
    const params = (msg.params ?? {}) as Record<string, unknown>;
    if (method === "session/update") {
      const sid = String(params.sessionId ?? "");
      const update = params.update as AcpSessionUpdate | undefined;
      if (update) this.sessionHandlers.get(sid)?.(update);
      return;
    }
    if (id === undefined) return; // other notifications
    if (method === "session/request_permission") {
      const req = params as unknown as AcpPermissionRequest;
      let allowedOptionId: string | null = null;
      try {
        allowedOptionId = this.opts.onPermission ? this.opts.onPermission(req) : null;
      } catch {
        allowedOptionId = null;
      }
      let wireOptionId = allowedOptionId;
      if (wireOptionId === null) {
        const reject = req.options?.find((o) => String(o.kind ?? "").startsWith("reject"));
        wireOptionId = reject?.optionId ?? null;
      }
      const outcome = wireOptionId ? { outcome: "selected", optionId: wireOptionId } : { outcome: "cancelled" };
      // Surface the decision to the session listener (`optionId: null` when denied so UI shows blocked).
      this.sessionHandlers.get(String(req.sessionId))?.({
        sessionUpdate: "neev_permission_decision",
        toolCall: req.toolCall,
        optionId: allowedOptionId,
      });
      try {
        this.write({ jsonrpc: "2.0", id, result: { outcome } });
      } catch {
        // child already closed
      }
      return;
    }
    // We advertise no fs/terminal capabilities.
    try {
      this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not supported by Neev client: ${method}` } });
    } catch {
      // child already closed
    }
  }

  private write(obj: unknown): void {
    if (!this.child || this.exited) throw new AcpError("ACP agent is not running");
    const line = JSON.stringify(obj);
    this.opts.onLog?.("out", line);
    this.child.stdin.write(`${line}\n`);
  }

  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const ms = timeoutMs ?? this.opts.requestTimeoutMs ?? 0;
      const timer =
        ms > 0
          ? setTimeout(() => {
            this.pending.delete(id);
            reject(new AcpError(`${method} timed out after ${ms}ms`));
          }, ms)
          : null;
      timer?.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  notify(method: string, params: unknown): void {
    try {
      this.write({ jsonrpc: "2.0", method, params });
    } catch {
      // ignore when dead
    }
  }

  async newSession(input: {
    cwd: string;
    mcpServers?: unknown[];
    systemPromptAppend?: string;
    additionalDirectories?: string[];
  }): Promise<AcpNewSessionResult> {
    const params: Record<string, unknown> = { cwd: input.cwd, mcpServers: input.mcpServers ?? [] };
    if (input.systemPromptAppend) {
      params._meta = { antigravity: { systemPrompt: { append: input.systemPromptAppend } } };
    }
    if (input.additionalDirectories?.length) params.additionalDirectories = input.additionalDirectories;
    return (await this.request("session/new", params, 60_000)) as AcpNewSessionResult;
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.request("session/set_model", { sessionId, modelId }, 15_000);
  }

  /** Run one prompt turn. Updates for this session stream to `onUpdate` until the turn resolves. */
  async prompt(
    sessionId: string,
    text: string,
    onUpdate: (u: AcpSessionUpdate) => void,
    timeoutMs = 15 * 60_000,
  ): Promise<AcpPromptResult> {
    this.sessionHandlers.set(sessionId, onUpdate);
    try {
      return (await this.request(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text }],
        },
        timeoutMs,
      )) as AcpPromptResult;
    } finally {
      if (this.sessionHandlers.get(sessionId) === onUpdate) this.sessionHandlers.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  async closeSession(sessionId: string): Promise<void> {
    this.sessionHandlers.delete(sessionId);
    const caps = (this.initializeResult?.agentCapabilities ?? {}) as { sessionCapabilities?: { close?: unknown } };
    if (!caps.sessionCapabilities?.close) return;
    try {
      await this.request("session/close", { sessionId }, 5_000);
    } catch {
      // best effort
    }
  }

  dispose(): void {
    const wasAlive = !this.exited;
    this.exited = true;
    const err = new AcpError("ACP connection disposed");
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.sessionHandlers.clear();
    if (this.child && wasAlive) {
      try {
        this.child.stdin.end();
      } catch {
        // ignore
      }
      killProcessGroup(this.child, 800);
    }
  }
}

/** Extract streamed assistant text from an ACP update (agent_message_chunk). */
export function acpTextFromUpdate(u: AcpSessionUpdate): string {
  if (u.sessionUpdate !== "agent_message_chunk") return "";
  const content = u.content as { type?: string; text?: string } | undefined;
  return content?.type === "text" && typeof content.text === "string" ? content.text : "";
}

/** Human-friendly one-line progress label for tool calls. */
export function acpProgressFromUpdate(u: AcpSessionUpdate): string | null {
  if (u.sessionUpdate === "tool_call") {
    const t = u as unknown as AcpToolCall;
    return `${t.kind === "execute" ? "Running" : "Using"} ${t.title || t.name || "tool"}`.slice(0, 160);
  }
  if (u.sessionUpdate === "tool_call_update") {
    const t = u as unknown as AcpToolCall;
    if (t.status === "failed") return `Tool failed: ${t.title || t.name || "tool"}`.slice(0, 160);
    return null;
  }
  if (u.sessionUpdate === "plan") {
    const entries = (u.entries as { content?: string; status?: string }[] | undefined) ?? [];
    const active = entries.find((e) => e.status === "in_progress") ?? entries.find((e) => e.status === "pending");
    return active?.content ? `Plan: ${active.content}`.slice(0, 160) : null;
  }
  return null;
}
