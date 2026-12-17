/**
 * Thin Event-Invalidation & Live Stream Broker (`perpetual` Go internal/webapp/events.go).
 *
 * SQLite stays the single source of truth; clients subscribe to one SSE stream
 * for live token deltas and lightweight invalidation notices.
 */
import type { ServerResponse } from "node:http";
import type { ServerNotice } from "@neev/core";

export class EventBroker {
  private clients = new Set<ServerResponse>();
  private listeners = new Set<(notice: ServerNotice) => void>();
  private heartbeat: ReturnType<typeof setInterval>;

  constructor() {
    this.heartbeat = setInterval(() => {
      for (const res of this.clients) {
        try {
          res.write(": ping\n\n");
        } catch {
          this.clients.delete(res);
        }
      }
    }, 20_000);
    this.heartbeat.unref();
  }

  subscribe(res: ServerResponse, hello: ServerNotice): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    this.clients.add(res);
    this.sendTo(res, hello);
    res.on("close", () => {
      this.clients.delete(res);
    });
  }

  private sendTo(res: ServerResponse, notice: ServerNotice): void {
    try {
      res.write(`data: ${JSON.stringify(notice)}\n\n`);
    } catch {
      this.clients.delete(res);
    }
  }

  onNotice(listener: (notice: ServerNotice) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(notice: ServerNotice): void {
    const payload = `data: ${JSON.stringify(notice)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
    for (const fn of this.listeners) {
      try {
        fn(notice);
      } catch {
        // isolate listener errors
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.listeners.clear();
  }
}
