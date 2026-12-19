/**
 * OpenAI Codex App-Server Client — Official Bidirectional JSON-RPC 2.0 over stdio.
 *
 * Speaks the exact same `codex app-server --listen stdio://` v2 protocol used by
 * the Codex IDE extension and `@openai/codex-sdk`:
 *   - One warm background process hosts unlimited concurrent threads (zero cold spawn)
 *   - Multi-turn threads via `thread/start` & `thread/resume`
 *   - Streaming deltas (`item/agentMessage/delta`), live MCP tool progress, token telemetry
 *   - Native image attachments (`{ type: "localImage", path }`)
 *   - Native Neev MCP server injection for worker threads (`config.mcp_servers.neev.url`)
 *   - Protocol-native cancellation via `turn/interrupt`
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { RunnerId } from "@neev/core";
import { discoverCodexModels } from "../runners/codex.ts";
import { looksAuthExpired, looksRateLimited } from "../runners/types.ts";
import { killProcessGroup } from "../sandbox.ts";
import type { AgentSession, TurnCallbacks, TurnInput, TurnResult } from "./sessions.ts";

export interface CodexAppServerOptions {
  binPath: string;
  cwd: string;
  env?: Record<string, string>;
  onLog?: (dir: "in" | "out" | "err", line: string) => void;
  onExit?: (code: number | null) => void;
}

interface PendingReq {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  method: string;
}

export type CodexThreadNotificationHandler = (method: string, params: Record<string, unknown>) => void;

export class CodexAppServerConnection {
  private opts: CodexAppServerOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private threadHandlers = new Map<string, CodexThreadNotificationHandler>();
  private readOnlyThreads = new Set<string>();
  private exited = false;
  private stderrTail = "";
  readonly startedAt = Date.now();
  lastActivityAt = Date.now();

  constructor(opts: CodexAppServerOptions) {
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

  markReadOnlyThread(threadId: string): void {
    this.readOnlyThreads.add(threadId);
  }

  unmarkReadOnlyThread(threadId: string): void {
    this.readOnlyThreads.delete(threadId);
  }

  async start(): Promise<Record<string, unknown>> {
    if (this.child) throw new Error("Codex app-server already started");
    const child = spawn(this.opts.binPath, ["app-server", "--listen", "stdio://"], {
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
      // EPIPE handled via exit
    });

    const onGone = (code: number | null) => {
      if (this.exited) return;
      this.exited = true;
      const err = new Error(
        `codex app-server exited (code ${code ?? "signal"}). ${this.stderrTail.slice(-300)}`.trim(),
      );
      for (const [, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      for (const [, h] of this.threadHandlers) {
        h("__exit__", { error: err.message });
      }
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
        clientInfo: { name: "neev-daemon", title: "Neev", version: "0.2.0" },
      },
      25_000,
    )) as Record<string, unknown>;
    this.notify("initialized");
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

      // Response to one of our requests
      if (msg.id !== undefined && msg.method === undefined) {
        const key = Number(msg.id);
        const p = this.pending.get(key);
        if (p) {
          this.pending.delete(key);
          if (p.timer) clearTimeout(p.timer);
          if (msg.error && typeof msg.error === "object") {
            const e = msg.error as { message?: string; code?: number };
            p.reject(new Error(e.message ?? `codex app-server error (${e.code ?? "unknown"})`));
          } else {
            p.resolve(msg.result);
          }
        }
        continue;
      }

      // Server-initiated request (approval prompts)
      if (msg.id !== undefined && typeof msg.method === "string") {
        this.handleServerRequest(msg.id as number | string, msg.method, (msg.params ?? {}) as Record<string, unknown>);
        continue;
      }

      // Notification
      if (typeof msg.method === "string") {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const tid = typeof params.threadId === "string" ? params.threadId : null;
        if (tid) {
          this.threadHandlers.get(tid)?.(msg.method, params);
        } else if (msg.method === "error") {
          for (const [, h] of this.threadHandlers) h(msg.method, params);
        }
      }
    }
  }

  private handleServerRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    const tid = typeof params.threadId === "string" ? params.threadId : "";
    const isReadOnly = Boolean(tid && this.readOnlyThreads.has(tid));

    if (
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval" ||
      method === "item/permissions/requestApproval"
    ) {
      // Neev's own ActionGate guards all external/destructive MCP actions; inside workspace-write threads accept local ops.
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        result: { decision: isReadOnly ? "decline" : "accept" },
      });
      return;
    }

    if (method === "execCommandApproval" || method === "applyPatchApproval") {
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        result: { decision: isReadOnly ? "denied" : "approved" },
      });
      return;
    }

    // Unsupported server request → return clean JSON-RPC error so Codex never hangs waiting
    this.sendRaw({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Neev does not handle server request: ${method}` },
    });
  }

  private sendRaw(obj: Record<string, unknown>): void {
    if (!this.child || this.exited) return;
    const line = JSON.stringify(obj);
    this.opts.onLog?.("out", line);
    try {
      this.child.stdin.write(line + "\n");
    } catch {
      // handled on exit
    }
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.sendRaw({
      jsonrpc: "2.0",
      method,
      ...(params ? { params } : {}),
    });
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 45_000): Promise<unknown> {
    if (!this.alive) return Promise.reject(new Error("codex app-server is not running"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`codex app-server ${method} timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : null;
      this.pending.set(id, { resolve, reject, timer, method });
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  subscribeThread(threadId: string, handler: CodexThreadNotificationHandler): () => void {
    this.threadHandlers.set(threadId, handler);
    return () => {
      if (this.threadHandlers.get(threadId) === handler) {
        this.threadHandlers.delete(threadId);
      }
    };
  }

  async startThread(params: {
    cwd: string;
    model?: string;
    noTools?: boolean;
    developerInstructions?: string;
    mcpUrl?: string | null;
  }): Promise<string> {
    const config: Record<string, unknown> = {};
    if (!params.noTools && params.mcpUrl) {
      config.mcp_servers = { neev: { url: params.mcpUrl } };
    }
    const res = (await this.request(
      "thread/start",
      {
        cwd: params.cwd,
        ...(params.model ? { model: params.model } : {}),
        sandbox: params.noTools ? "read-only" : "workspace-write",
        approvalPolicy: params.noTools ? "never" : "on-request",
        ...(params.developerInstructions ? { developerInstructions: params.developerInstructions } : {}),
        ...(params.noTools ? { ephemeral: true } : {}),
        ...(Object.keys(config).length > 0 ? { config } : {}),
      },
      30_000,
    )) as { thread?: { id?: string }; threadId?: string };

    const threadId = res.thread?.id ?? res.threadId;
    if (!threadId) throw new Error("codex app-server thread/start did not return thread.id");
    if (params.noTools) this.markReadOnlyThread(threadId);
    return threadId;
  }

  async resumeThread(threadId: string, params: { cwd: string; model?: string; noTools?: boolean }): Promise<string> {
    const res = (await this.request(
      "thread/resume",
      {
        threadId,
        cwd: params.cwd,
        ...(params.model ? { model: params.model } : {}),
        sandbox: params.noTools ? "read-only" : "workspace-write",
        approvalPolicy: params.noTools ? "never" : "on-request",
      },
      30_000,
    )) as { thread?: { id?: string }; threadId?: string };
    return res.thread?.id ?? res.threadId ?? threadId;
  }

  async startTurn(params: {
    threadId: string;
    input: Record<string, unknown>[];
    model?: string;
    effort?: "low" | "medium" | "high";
  }): Promise<string> {
    const res = (await this.request(
      "turn/start",
      {
        threadId: params.threadId,
        input: params.input,
        ...(params.model ? { model: params.model } : {}),
        ...(params.effort ? { effort: params.effort } : {}),
      },
      30_000,
    )) as { turn?: { id?: string } };
    return res.turn?.id ?? "";
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    if (!turnId || !this.alive) return;
    try {
      await this.request("turn/interrupt", { threadId, turnId }, 5_000);
    } catch {
      // best-effort interrupt
    }
  }

  dispose(): void {
    this.exited = true;
    this.threadHandlers.clear();
    this.readOnlyThreads.clear();
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error("codex app-server disposed"));
    }
    this.pending.clear();
    if (this.child) {
      killProcessGroup(this.child, 500);
      this.child = null;
    }
  }
}

function extractAttachedImages(text: string, cwd: string, neevHome: string): { type: "localImage"; path: string }[] {
  const out: { type: "localImage"; path: string }[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[Attached Files:\s*([^\]]+)\]/gi)) {
    for (const rawRef of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      if (!/\.(png|jpe?g|webp|gif)$/i.test(rawRef)) continue;
      const candidates = isAbsolute(rawRef)
        ? [rawRef]
        : [resolve(cwd, rawRef), resolve(neevHome, rawRef), resolve(neevHome, "workspace", rawRef)];
      const found = candidates.find((p) => existsSync(p));
      if (found && !seen.has(found)) {
        seen.add(found);
        out.push({ type: "localImage", path: found });
      }
    }
  }
  return out;
}

export class CodexAppServerSession implements AgentSession {
  readonly providerId: RunnerId = "codex";
  readonly transport = "codex-app-server" as const;
  private conn: CodexAppServerConnection;
  private cwd: string;
  private neevHome: string;
  private noTools: boolean;
  private mcpUrl: string | null;
  private systemPromptAppend?: string;
  private model: string;
  private _threadId: string | null;
  private closed = false;
  private onCloseCb?: () => void;
  turns = 0;
  busy = false;

  constructor(opts: {
    conn: CodexAppServerConnection;
    cwd: string;
    neevHome?: string;
    model: string;
    noTools?: boolean;
    mcpUrl?: string | null;
    systemPromptAppend?: string;
    resumeThreadId?: string | null;
  }) {
    this.conn = opts.conn;
    this.cwd = opts.cwd;
    this.neevHome = opts.neevHome ?? process.env.NEEV_HOME ?? join(homedir(), "neev");
    this.noTools = Boolean(opts.noTools);
    this.mcpUrl = opts.mcpUrl ?? null;
    this.systemPromptAppend = opts.systemPromptAppend;
    this.model = this.resolveModel(opts.model);
    this._threadId = opts.resumeThreadId ?? null;
  }

  private resolveModel(requested: string): string {
    const live = discoverCodexModels();
    if (requested && (live.some((m) => m.id === requested) || !requested.startsWith("gpt-5.4"))) {
      return requested;
    }
    return live[0]?.id ?? "gpt-6-luna";
  }

  get sessionId(): string | null {
    return this._threadId;
  }

  setOnClose(cb: () => void): void {
    this.onCloseCb = cb;
  }

  isAlive(): boolean {
    return !this.closed && this.conn.alive;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this._threadId) this.conn.unmarkReadOnlyThread(this._threadId);
    this.onCloseCb?.();
  }

  async send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult> {
    if (!this.isAlive()) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: 0,
        rawCli: "",
        error: "Codex app-server session is not alive",
      };
    }

    const started = Date.now();
    this.busy = true;
    const model = this.resolveModel(input.model || this.model);
    this.model = model;

    let promptText = input.text;
    let systemInstructions = this.systemPromptAppend;
    if (this.turns === 0) {
      const full = input.buildFullPrompt();
      systemInstructions = [full.systemPrefix, this.systemPromptAppend].filter(Boolean).join("\n\n");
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

    let threadId = this._threadId;
    try {
      if (!threadId) {
        threadId = await this.conn.startThread({
          cwd: this.cwd,
          model,
          noTools: this.noTools,
          developerInstructions: systemInstructions,
          mcpUrl: this.mcpUrl,
        });
        this._threadId = threadId;
      } else if (this.turns === 0) {
        threadId = await this.conn.resumeThread(threadId, {
          cwd: this.cwd,
          model,
          noTools: this.noTools,
        });
        this._threadId = threadId;
      }
    } catch (e) {
      this.busy = false;
      const msg = e instanceof Error ? e.message : String(e);
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: msg,
        error: msg,
        ...(looksRateLimited(msg) ? { rateLimited: true } : {}),
        ...(looksAuthExpired(msg) ? { authExpired: true } : {}),
      };
    }

    const rawLines: string[] = [];
    let fullText = "";
    let streamedDelta = false;
    let firstTokenSeen = false;
    let inputTokens = 0;
    let outputTokens = 0;
    let turnError: string | undefined;
    let activeTurnId = "";

    const userInput: Record<string, unknown>[] = [
      { type: "text", text: promptText },
      ...extractAttachedImages(promptText, this.cwd, this.neevHome),
    ];

    return new Promise<TurnResult>((resolveResult) => {
      let settled = false;
      const finish = (stopReason?: string, cancelled = false) => {
        if (settled) return;
        settled = true;
        unsub();
        input.signal.removeEventListener("abort", onAbort);
        this.busy = false;
        if (!turnError && !cancelled) this.turns += 1;
        resolveResult({
          text: fullText.trim(),
          inputTokens,
          outputTokens,
          costUsd: 0,
          durationMs: Date.now() - started,
          rawCli: rawLines.join("\n"),
          ...(stopReason ? { stopReason } : {}),
          ...(cancelled ? { cancelled: true } : {}),
          ...(turnError ? { error: turnError } : {}),
          ...(turnError && looksRateLimited(turnError) ? { rateLimited: true } : {}),
          ...(turnError && looksAuthExpired(turnError) ? { authExpired: true } : {}),
        });
      };

      const unsub = this.conn.subscribeThread(threadId!, (method, params) => {
        if (rawLines.length < 250) rawLines.push(`${method}: ${JSON.stringify(params).slice(0, 300)}`);
        cb.onRaw?.(`[codex-app] ${method}`);

        if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
          if (!firstTokenSeen) {
            firstTokenSeen = true;
            cb.onFirstToken?.(Date.now() - started);
          }
          streamedDelta = true;
          fullText += params.delta;
          cb.onDelta(params.delta);
        } else if (method === "item/completed" && params.item && typeof params.item === "object") {
          const item = params.item as Record<string, unknown>;
          if ((item.type === "agentMessage" || item.type === "agent_message") && typeof item.text === "string" && !streamedDelta) {
            if (!firstTokenSeen) {
              firstTokenSeen = true;
              cb.onFirstToken?.(Date.now() - started);
            }
            fullText += (fullText ? "\n" : "") + item.text;
            cb.onDelta(item.text);
          }
        } else if (method === "item/mcpToolCall/progress") {
          const label = typeof params.message === "string" ? params.message : "Running Neev tool";
          cb.onProgress?.(label);
        } else if (method === "thread/tokenUsage/updated" && params.tokenUsage && typeof params.tokenUsage === "object") {
          const u = params.tokenUsage as Record<string, unknown>;
          const last = (u.last ?? u.total ?? u) as Record<string, unknown>;
          if (typeof last.inputTokens === "number") inputTokens = last.inputTokens;
          if (typeof last.outputTokens === "number") outputTokens = last.outputTokens;
        } else if (method === "turn/completed") {
          const t = (params.turn ?? {}) as { status?: string; error?: { message?: string } | string };
          if (t.status === "failed" || t.error) {
            turnError =
              typeof t.error === "string"
                ? t.error
                : t.error?.message ?? "Codex turn failed";
          }
          finish(t.status ?? "completed", t.status === "interrupted" || input.signal.aborted);
        } else if (method === "error" || method === "__exit__") {
          const err = params.error;
          turnError =
            typeof err === "string"
              ? err
              : (err as { message?: string } | undefined)?.message ?? "Codex app-server error";
          finish("error", input.signal.aborted);
        }
      });

      const onAbort = () => {
        if (activeTurnId) void this.conn.interruptTurn(threadId!, activeTurnId);
        // Give interrupt 600ms to deliver turn/completed cleanly before resolving cancelled
        setTimeout(() => finish("cancelled", true), 600).unref?.();
      };
      if (input.signal.aborted) {
        finish("cancelled", true);
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });

      void this.conn
        .startTurn({
          threadId: threadId!,
          input: userInput,
          model,
          effort: this.noTools ? "low" : "medium",
        })
        .then((tid) => {
          activeTurnId = tid;
          if (input.signal.aborted && tid) {
            void this.conn.interruptTurn(threadId!, tid);
          }
        })
        .catch((err) => {
          turnError = err instanceof Error ? err.message : String(err);
          finish("error", input.signal.aborted);
        });
    });
  }
}
