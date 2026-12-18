import type { IncomingMessage, ServerResponse } from "node:http";
import type { TvashterStatus } from "@neev/core";
import type { EventBroker } from "../events-bus.ts";
import type { TvashterManager } from "./manager.ts";

export interface TvashterRoutesContext {
  tvashter: TvashterManager;
  broker?: Pick<EventBroker, "publish">;
  readJsonBody?: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson?: (res: ServerResponse, status: number, body: unknown) => void;
  /** Invoked when Tvashter Studio starts cleanly (e.g. register `/mcp` & emit `browser_open_requested`). */
  onStarted?: (status: TvashterStatus) => void | Promise<void>;
  onStopped?: (status: TvashterStatus) => void | Promise<void>;
}

function defaultSendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function defaultReadJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += b.length;
    if (size > 2 * 1024 * 1024) throw new Error("Request body too large");
    chunks.push(b);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export async function handleTvashterRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: TvashterRoutesContext,
): Promise<boolean> {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  const sendJson = ctx.sendJson ?? defaultSendJson;
  const readJsonBody = ctx.readJsonBody ?? defaultReadJsonBody;

  if (pathname === "/api/tvashter/status" && method === "GET") {
    const st = ctx.tvashter.status();
    sendJson(res, 200, { ok: true, tvashter: st, status: st });
    return true;
  }

  if (pathname === "/api/tvashter/start" && method === "POST") {
    const body = await readJsonBody(req);
    const project =
      typeof body.project === "string" && body.project.trim() ? body.project.trim() : undefined;
    const port =
      typeof body.port === "number" && Number.isFinite(body.port) ? Math.trunc(body.port) : undefined;

    const st = await ctx.tvashter.start(project, port);
    if (st.running) {
      let hookError: string | undefined;
      if (ctx.onStarted) {
        try {
          await ctx.onStarted(st);
        } catch (err) {
          hookError = err instanceof Error ? err.message : String(err);
        }
      }
      ctx.broker?.publish({ type: "tvashter_changed" });
      sendJson(res, 200, {
        ok: true,
        tvashter: st,
        status: st,
        ...(hookError ? { hookError } : {}),
      });
      return true;
    }

    ctx.broker?.publish({ type: "tvashter_changed" });
    sendJson(res, st.installed ? 500 : 503, {
      ok: false,
      error: st.error ?? "Failed to start Tvashter Studio.",
      tvashter: st,
      status: st,
    });
    return true;
  }

  if (pathname === "/api/tvashter/stop" && method === "POST") {
    await ctx.tvashter.stop();
    const st = ctx.tvashter.status();
    if (ctx.onStopped) {
      try {
        await ctx.onStopped(st);
      } catch {
        // isolate cleanup hook error
      }
    }
    ctx.broker?.publish({ type: "tvashter_changed" });
    sendJson(res, 200, { ok: true, tvashter: st, status: st });
    return true;
  }

  if (pathname === "/api/tvashter/projects" && method === "POST") {
    const body = await readJsonBody(req);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      sendJson(res, 400, { error: "Project name is required." });
      return true;
    }
    const template =
      typeof body.template === "string" && body.template.trim() ? body.template.trim() : undefined;
    const project = await ctx.tvashter.createProject(name, template);
    const st = ctx.tvashter.status();
    ctx.broker?.publish({ type: "tvashter_changed" });
    sendJson(res, 201, { ok: true, project, tvashter: st, status: st });
    return true;
  }

  if (pathname === "/api/tvashter/pins" && method === "GET") {
    const pins = await ctx.tvashter.fetchPins();
    sendJson(res, 200, { ok: true, pins });
    return true;
  }

  return false;
}
