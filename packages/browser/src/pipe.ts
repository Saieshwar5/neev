/**
 * Raw CDP connection over Chromium's `--remote-debugging-pipe` (FD 3 / FD 4).
 *
 * Adapted from `ocean-v1`: zero open localhost debug ports, NUL-delimited JSON
 * framing with UTF-8 chunk safety, write backpressure, and per-command timeouts.
 */
import type { Readable, Writable } from "node:stream";

export type CdpEventHandler = (params: Record<string, unknown>, sessionId: string) => void;

export class CdpError extends Error {
  readonly method: string;
  readonly code?: number;
  constructor(method: string, message: string, code?: number) {
    super(`${method}: ${message}`);
    this.name = "CdpError";
    this.method = method;
    this.code = code;
  }
}

interface PendingCmd {
  method: string;
  resolve: (val: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PipeConnection {
  private nextId = 1;
  private waiting = new Map<number, PendingCmd>();
  private handlers = new Map<string, Set<CdpEventHandler>>();
  private partial: Buffer[] = [];
  private backlog: Buffer[] = [];
  private blocked = false;
  private ended: string | null = null;
  private toBrowser: Writable;
  private timeoutMs: number;

  constructor(toBrowser: Writable, fromBrowser: Readable, timeoutMs = 25_000) {
    this.toBrowser = toBrowser;
    this.timeoutMs = timeoutMs;
    fromBrowser.on("data", (chunk: Buffer) => this.receive(chunk));
    fromBrowser.on("end", () => this.end("Chromium closed pipe"));
    fromBrowser.on("close", () => this.end("Chromium closed pipe"));
    fromBrowser.on("error", (e: Error) => this.end(`Pipe read error: ${e.message}`));
    toBrowser.on("error", (e: Error) => this.end(`Pipe write error: ${e.message}`));
    toBrowser.on("drain", () => this.drain());
  }

  get closed(): string | null {
    return this.ended;
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId = "",
  ): Promise<T> {
    if (this.ended) return Promise.reject(new CdpError(method, `disconnected (${this.ended})`));
    const id = this.nextId++;
    const payload = { id, method, params, ...(sessionId ? { sessionId } : {}) };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new CdpError(method, `timeout after ${Math.round(this.timeoutMs / 1000)}s`));
      }, this.timeoutMs);
      timer.unref?.();
      this.waiting.set(id, { method, resolve: resolve as PendingCmd["resolve"], reject, timer });
      this.writeFrame(Buffer.from(`${JSON.stringify(payload)}\0`, "utf8"));
    });
  }

  on(method: string, handler: CdpEventHandler): () => void {
    const set = this.handlers.get(method) ?? new Set<CdpEventHandler>();
    set.add(handler);
    this.handlers.set(method, set);
    return () => {
      set.delete(handler);
    };
  }

  private writeFrame(buf: Buffer): void {
    if (this.ended) return;
    if (this.blocked) {
      this.backlog.push(buf);
      return;
    }
    try {
      if (!this.toBrowser.write(buf)) {
        this.blocked = true;
      }
    } catch (e) {
      this.end(e instanceof Error ? e.message : String(e));
    }
  }

  private drain(): void {
    this.blocked = false;
    while (!this.ended && !this.blocked && this.backlog.length > 0) {
      const next = this.backlog.shift()!;
      try {
        if (!this.toBrowser.write(next)) this.blocked = true;
      } catch (e) {
        this.end(e instanceof Error ? e.message : String(e));
        return;
      }
    }
  }

  private receive(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      const nul = chunk.indexOf(0, offset);
      if (nul === -1) {
        this.partial.push(chunk.subarray(offset));
        return;
      }
      this.partial.push(chunk.subarray(offset, nul));
      const frame = Buffer.concat(this.partial).toString("utf8");
      this.partial = [];
      offset = nul + 1;
      if (frame.trim()) this.dispatch(frame);
    }
  }

  private dispatch(raw: string): void {
    let msg: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
      result?: Record<string, unknown>;
      error?: { message?: string; code?: number };
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const pending = this.waiting.get(msg.id);
      if (!pending) return;
      this.waiting.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new CdpError(pending.method, msg.error.message ?? "CDP error", msg.error.code));
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }

    if (msg.method) {
      const listeners = this.handlers.get(msg.method);
      if (!listeners) return;
      for (const fn of listeners) {
        try {
          fn(msg.params ?? {}, msg.sessionId ?? "");
        } catch {
          // isolate listener errors
        }
      }
    }
  }

  end(reason: string): void {
    if (this.ended) return;
    this.ended = reason;
    this.backlog = [];
    for (const [, p] of this.waiting) {
      clearTimeout(p.timer);
      p.reject(new CdpError(p.method, reason));
    }
    this.waiting.clear();
  }
}
