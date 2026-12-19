import { existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname } from "node:path";
import { inferViewportKindFromUrl } from "@neev/core";
import type { CustomAppPlatform } from "../apps/runtime.ts";
import { assertNotSecretFile, DriveError, type NeevDrive } from "./drive.ts";
import { extractFileQuickMeta, isOfficeExt, readOfficeDocument } from "./office.ts";
import {
  isTextViewerExt,
  renderCustomAppTabHtml,
  renderFileViewerHtml,
  renderViewerErrorHtml,
} from "./viewer.ts";

export interface DriveRouteContext {
  drive: NeevDrive;
  apps?: CustomAppPlatform;
  theme?: string;
  listenUrl?: string;
  searchContent?: (query: string, opts?: { rootId?: string; limit?: number }) => Promise<{
    rootId: string;
    relPath: string;
    name: string;
    ext: string;
    snippet: string;
    sizeBytes: number;
    mtimeMs: number;
  }[]>;
  readJson: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, data: unknown) => void;
  notifyChanged: (rootId?: string) => void;
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(html);
}

function sanitizeHeaderFilename(name: string): string {
  return name.replace(/["\\\r\n]/g, "_");
}

function handleApiError(res: ServerResponse, ctx: DriveRouteContext, err: unknown): void {
  if (err instanceof DriveError) {
    ctx.sendJson(res, err.statusCode, { ok: false, error: err.message, code: err.code });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  ctx.sendJson(res, 500, { ok: false, error: msg });
}

export async function handleDriveRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: DriveRouteContext,
): Promise<boolean> {
  const method = (req.method ?? "GET").toUpperCase();
  const p = url.pathname;
  const rawPathname = (req.url ?? p).split("?")[0] ?? p;
  const effectiveTheme = (url.searchParams.get("theme") || ctx.theme) === "basalt" ? "basalt" : "limestone";

  // Guard raw un-normalized path traversal attempts on /view/ before WHATWG URL collapses ".." or "%2e%2e"
  if (method === "GET" && rawPathname.startsWith("/view/")) {
    let decodedRaw = rawPathname;
    try {
      decodedRaw = decodeURIComponent(rawPathname);
    } catch {
      // malformed URI will be handled below
    }
    const hasDotDotSegment = /(^|[\\/])\.\.([\\/]|$)/.test(rawPathname) || /(^|[\\/])\.\.([\\/]|$)/.test(decodedRaw);
    if (hasDotDotSegment) {
      sendHtml(
        res,
        403,
        renderViewerErrorHtml(403, "Access Denied", "Path traversal outside the drive root is forbidden.", effectiveTheme),
      );
      return true;
    }
  }

  // ─── Drive Roots & Mounts API ──────────────────────────────────────────────
  if (p === "/api/files/roots" && method === "GET") {
    try {
      ctx.sendJson(res, 200, { ok: true, roots: ctx.drive.listRoots() });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/mounts" && method === "GET") {
    try {
      ctx.sendJson(res, 200, { ok: true, mounts: ctx.drive.listMounts() });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/mounts" && method === "POST") {
    try {
      const body = await ctx.readJson(req);
      const hostPath = String(body.hostPath ?? body.path ?? "").trim();
      const rawAccess = body.access === undefined ? "ro" : body.access;
      if (rawAccess !== "ro" && rawAccess !== "rw") {
        ctx.sendJson(res, 400, { ok: false, error: 'access must be "ro" or "rw"' });
        return true;
      }
      const label = typeof body.label === "string" ? body.label : undefined;
      const mount = ctx.drive.addMount(hostPath, rawAccess, label);
      ctx.notifyChanged(mount.id);
      ctx.sendJson(res, 201, {
        ok: true,
        mount,
        mounts: ctx.drive.listMounts(),
        roots: ctx.drive.listRoots(),
      });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  const mountMatch = /^\/api\/files\/mounts\/([^/]+)$/.exec(p);
  if (mountMatch && (method === "PATCH" || method === "DELETE")) {
    let mountId: string;
    try {
      mountId = decodeURIComponent(mountMatch[1]!);
    } catch {
      ctx.sendJson(res, 400, { ok: false, error: "Invalid mount id encoding" });
      return true;
    }

    if (method === "PATCH") {
      try {
        const body = await ctx.readJson(req);
        if (body.access !== "ro" && body.access !== "rw") {
          ctx.sendJson(res, 400, { ok: false, error: 'access must be "ro" or "rw"' });
          return true;
        }
        const mount = ctx.drive.updateMountAccess(mountId, body.access);
        ctx.notifyChanged(mount.id);
        ctx.sendJson(res, 200, {
          ok: true,
          mount,
          mounts: ctx.drive.listMounts(),
          roots: ctx.drive.listRoots(),
        });
      } catch (err) {
        handleApiError(res, ctx, err);
      }
      return true;
    }

    if (method === "DELETE") {
      try {
        const removed = ctx.drive.removeMount(mountId);
        if (removed) ctx.notifyChanged(mountId);
        ctx.sendJson(res, removed ? 200 : 404, {
          ok: removed,
          mounts: ctx.drive.listMounts(),
          roots: ctx.drive.listRoots(),
        });
      } catch (err) {
        handleApiError(res, ctx, err);
      }
      return true;
    }
  }

  // ─── Smart Path Resolver (`GET /api/files/resolve?path=...` & `/api/drive/resolve`) ──
  if ((p === "/api/files/resolve" || p === "/api/drive/resolve") && method === "GET") {
    try {
      const rawPath = (url.searchParams.get("path") ?? "").trim();
      if (!rawPath) {
        ctx.sendJson(res, 400, { ok: false, exists: false, error: "path query parameter is required" });
        return true;
      }
      const resolved = ctx.drive.resolveLocalReference(rawPath);
      if (resolved.kind === "article") {
        ctx.sendJson(res, 200, {
          ok: true,
          exists: true,
          kind: "article",
          articleId: resolved.articleId,
          name: resolved.name,
        });
        return true;
      }
      const encodedRel = resolved.relPath
        .split("/")
        .filter(Boolean)
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const viewPath = `/view/${encodeURIComponent(resolved.rootId)}/${encodedRel}`;
      const viewUrl = ctx.listenUrl ? `${ctx.listenUrl}${viewPath}` : viewPath;
      const viewportKind = inferViewportKindFromUrl(viewUrl, { interactive: true });
      ctx.sendJson(res, 200, {
        ok: true,
        exists: true,
        kind: "file",
        rootId: resolved.rootId,
        rootLabel: resolved.rootLabel,
        relPath: resolved.relPath,
        name: resolved.name,
        ext: resolved.ext,
        sizeBytes: resolved.sizeBytes,
        access: resolved.access,
        viewPath,
        viewUrl,
        viewportKind,
      });
    } catch (err) {
      if (err instanceof DriveError) {
        ctx.sendJson(res, err.statusCode, { ok: false, exists: false, code: err.code, error: err.message });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.sendJson(res, 500, { ok: false, exists: false, error: msg });
      }
    }
    return true;
  }

  // ─── Directory Listing & File CRUD API ─────────────────────────────────────
  if (p === "/api/files/list" && method === "GET") {
    try {
      const rawRoot = url.searchParams.get("root");
      const relPath = url.searchParams.get("path") ?? "";
      const q = url.searchParams.get("q") ?? "";
      const rootId = rawRoot && rawRoot.trim() ? rawRoot.trim() : q.trim() ? undefined : "workspace";
      const entries = ctx.drive.listDir(rootId, relPath, q || undefined);
      ctx.sendJson(res, 200, {
        ok: true,
        rootId: rootId ?? "all",
        path: relPath,
        query: q,
        entries,
      });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/content" && method === "GET") {
    try {
      const rootId = url.searchParams.get("root") || "workspace";
      const relPath = url.searchParams.get("path") ?? "";
      const rawMax = url.searchParams.get("maxBytes");
      const parsedMax = rawMax ? Number(rawMax) : undefined;
      const maxBytes = parsedMax !== undefined && Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : undefined;
      const data = ctx.drive.readFileText(rootId, relPath, maxBytes);
      ctx.sendJson(res, 200, { ok: true, ...data });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/content" && method === "PUT") {
    try {
      const body = await ctx.readJson(req);
      const rootId = String(body.rootId ?? body.root ?? "workspace");
      const relPath = String(body.relPath ?? body.path ?? "");
      const content = String(body.content ?? "");
      if (!relPath.trim()) {
        ctx.sendJson(res, 400, { ok: false, error: "relPath is required" });
        return true;
      }
      const entry = ctx.drive.writeFileText(rootId, relPath, content);
      ctx.notifyChanged(rootId);
      ctx.sendJson(res, 200, { ok: true, entry });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/upload" && method === "POST") {
    try {
      const body = await ctx.readJson(req);
      const rootId = String(body.rootId ?? body.root ?? "workspace");
      const relPath = String(body.relPath ?? body.path ?? "");
      if (!relPath.trim()) {
        ctx.sendJson(res, 400, { ok: false, error: "relPath is required" });
        return true;
      }
      if (typeof body.dataBase64 !== "string") {
        ctx.sendJson(res, 400, { ok: false, error: "dataBase64 string is required" });
        return true;
      }
      const entry = ctx.drive.uploadBase64(rootId, relPath, body.dataBase64);
      const quickMeta = await extractFileQuickMeta(entry.path).catch(() => null);
      ctx.notifyChanged(rootId);
      ctx.sendJson(res, 201, { ok: true, entry, ...(quickMeta ? { meta: quickMeta } : {}) });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/search-content" && method === "GET") {
    try {
      const q = (url.searchParams.get("q") ?? "").trim();
      const rootId = url.searchParams.get("root") || undefined;
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 20), 1), 60);
      const hits = q && ctx.searchContent ? await ctx.searchContent(q, { rootId, limit }) : [];
      ctx.sendJson(res, 200, { ok: true, query: q, results: hits });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/mkdir" && method === "POST") {
    try {
      const body = await ctx.readJson(req);
      const rootId = String(body.rootId ?? body.root ?? "workspace");
      const relPath = String(body.relPath ?? body.path ?? "");
      if (!relPath.trim()) {
        ctx.sendJson(res, 400, { ok: false, error: "relPath is required" });
        return true;
      }
      const entry = ctx.drive.createFolder(rootId, relPath);
      ctx.notifyChanged(rootId);
      ctx.sendJson(res, 201, { ok: true, entry });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/move" && method === "POST") {
    try {
      const body = await ctx.readJson(req);
      const rootId = String(body.rootId ?? body.root ?? "workspace");
      const fromRel = String(body.fromRel ?? body.from ?? "");
      const toRel = String(body.toRel ?? body.to ?? "");
      if (!fromRel.trim() || !toRel.trim()) {
        ctx.sendJson(res, 400, { ok: false, error: "fromRel and toRel are required" });
        return true;
      }
      const entry = ctx.drive.moveEntry(rootId, fromRel, toRel);
      ctx.notifyChanged(rootId);
      ctx.sendJson(res, 200, { ok: true, entry });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/entry" && method === "DELETE") {
    try {
      const rootId = url.searchParams.get("root") || "workspace";
      const relPath = url.searchParams.get("path") ?? "";
      ctx.drive.deleteEntry(rootId, relPath);
      ctx.notifyChanged(rootId);
      ctx.sendJson(res, 200, { ok: true });
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  if (p === "/api/files/raw" && method === "GET") {
    try {
      const rootId = url.searchParams.get("root") || "workspace";
      const relPath = url.searchParams.get("path") ?? "";
      const { buffer, mime, name } = ctx.drive.readFileBuffer(rootId, relPath);
      const headers: Record<string, string> = {
        "Content-Type": mime,
        "Content-Length": String(buffer.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      if (url.searchParams.get("download") === "1") {
        headers["Content-Disposition"] = `attachment; filename="${sanitizeHeaderFilename(name)}"`;
      }
      res.writeHead(200, headers);
      res.end(buffer);
    } catch (err) {
      handleApiError(res, ctx, err);
    }
    return true;
  }

  // ─── Standalone Interactive File Viewer Tab (`GET /view/:rootId/*`) ────────
  const viewMatch = /^\/view\/([^/]+)\/(.+)$/.exec(p);
  if (viewMatch && method === "GET") {
    let rootId: string;
    let relPath: string;
    try {
      rootId = decodeURIComponent(viewMatch[1]!);
      relPath = viewMatch[2]!
        .split("/")
        .map((seg) => decodeURIComponent(seg))
        .join("/");
    } catch {
      sendHtml(res, 400, renderViewerErrorHtml(400, "Invalid URL", "Malformed URI encoding in file path.", effectiveTheme));
      return true;
    }

    try {
      const resolved = ctx.drive.resolvePath(rootId, relPath, false);
      assertNotSecretFile(resolved.rel);
      if (!existsSync(resolved.abs)) {
        sendHtml(
          res,
          404,
          renderViewerErrorHtml(404, "File Not Found", `No file exists at ${resolved.rootId}/${resolved.rel}.`, effectiveTheme),
        );
        return true;
      }
      const st = statSync(resolved.abs);
      if (!st.isFile()) {
        sendHtml(
          res,
          400,
          renderViewerErrorHtml(400, "Cannot Preview Folder", `${resolved.rootId}/${resolved.rel} is a directory.`, effectiveTheme),
        );
        return true;
      }

      const name = basename(resolved.abs);
      const ext = extname(resolved.abs).toLowerCase();
      const rawUrl = `/api/files/raw?root=${encodeURIComponent(resolved.rootId)}&path=${encodeURIComponent(resolved.rel)}`;
      const textContent = isTextViewerExt(ext)
        ? ctx.drive.readFileText(resolved.rootId, resolved.rel).content
        : undefined;
      const officeData = isOfficeExt(ext)
        ? await readOfficeDocument(resolved.abs, { maxRows: 500, maxChars: 120_000 }).catch(() => undefined)
        : undefined;

      const html = renderFileViewerHtml({
        rootId: resolved.rootId,
        relPath: resolved.rel,
        name,
        ext,
        access: resolved.access,
        rawUrl,
        saveApiUrl: "/api/files/content",
        textContent,
        officeData,
        theme: effectiveTheme,
      });
      sendHtml(res, 200, html);
    } catch (err) {
      if (err instanceof DriveError) {
        sendHtml(res, err.statusCode, renderViewerErrorHtml(err.statusCode, err.code, err.message, effectiveTheme));
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        sendHtml(res, 500, renderViewerErrorHtml(500, "Viewer Error", msg, effectiveTheme));
      }
    }
    return true;
  }

  // ─── Standalone Custom App Tab (`GET /app/:appId`) ─────────────────────────
  const appMatch = /^\/app\/([^/]+)\/?$/.exec(p);
  if (appMatch && method === "GET") {
    if (!ctx.apps) {
      sendHtml(
        res,
        503,
        renderViewerErrorHtml(503, "Apps Platform Unavailable", "CustomAppPlatform is not attached to this server.", effectiveTheme),
      );
      return true;
    }

    let appId: string;
    try {
      appId = decodeURIComponent(appMatch[1]!);
    } catch {
      sendHtml(res, 400, renderViewerErrorHtml(400, "Invalid App ID", "Malformed URI encoding in app id.", effectiveTheme));
      return true;
    }

    try {
      const manifest = ctx.apps.listApps().find((a) => a.id === appId);
      if (!manifest) {
        sendHtml(
          res,
          404,
          renderViewerErrorHtml(404, "App Not Found", `No custom app found with id "${appId}".`, effectiveTheme),
        );
        return true;
      }
      const compiledHtml = await ctx.apps.compileAppHtml(appId, effectiveTheme);
      const html = renderCustomAppTabHtml(appId, manifest.name, compiledHtml, effectiveTheme);
      sendHtml(res, 200, html);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendHtml(res, 500, renderViewerErrorHtml(500, "App Render Error", msg, effectiveTheme));
    }
    return true;
  }

  return false;
}
