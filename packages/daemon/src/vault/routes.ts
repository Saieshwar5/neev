/**
 * REST Route Handler for Neev Encrypted Password Vault & Zero-Leak Blind Autofill.
 *
 * Security invariants:
 * - Zero plaintext secrets (`password`, `totpSecret`, `totpCode`) are EVER returned in any HTTP response.
 * - All responses carry `Cache-Control: no-store`.
 * - Broadcasts `{ type: "vault_changed" }` over EventBroker on state mutations.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ServerNotice, VaultTrustTier } from "@neev/core";
import {
  blindFillActiveTab,
  type BlindFillDeps,
  type BlindFillOptions,
  type BlindFillResult,
} from "./blind-fill.ts";
import {
  VaultAlreadyInitializedError,
  VaultAuthError,
  VaultLockedError,
  VaultNotFoundError,
  type NeevPasswordVault,
  type UpdateVaultCredentialPatch,
} from "./vault.ts";

export interface VaultRoutesContext {
  vault: NeevPasswordVault;
  broker?: { publish: (notice: ServerNotice) => void };
  blindFillDeps?: Omit<BlindFillDeps, "vault"> | (() => Omit<BlindFillDeps, "vault">);
  blindFill?: (opts?: BlindFillOptions) => Promise<BlindFillResult>;
  sendJson?: (res: ServerResponse, status: number, body: unknown) => void;
  readJsonBody?: (req: IncomingMessage) => Promise<Record<string, unknown>>;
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
    if (size > 2 * 1024 * 1024) {
      throw new Error("Request body too large.");
    }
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

function statusForVaultError(err: unknown): number {
  if (err instanceof VaultLockedError) return 423;
  if (err instanceof VaultAuthError) return 401;
  if (err instanceof VaultAlreadyInitializedError) return 409;
  if (err instanceof VaultNotFoundError) return 404;
  return 400;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function handleVaultRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: VaultRoutesContext,
): Promise<boolean> {
  const p = url.pathname;
  if (p !== "/api/vault" && !p.startsWith("/api/vault/")) {
    return false;
  }

  const method = req.method ?? "GET";
  const sendJson = ctx.sendJson ?? defaultSendJson;
  const readJson = ctx.readJsonBody ?? defaultReadJsonBody;

  const publishVaultChanged = (): void => {
    try {
      ctx.broker?.publish({ type: "vault_changed" });
    } catch {
      // ignore broker errors
    }
  };

  try {
    if (p === "/api/vault/status" && method === "GET") {
      sendJson(res, 200, { ok: true, status: ctx.vault.status() });
      return true;
    }

    if (p === "/api/vault/init" && method === "POST") {
      const body = await readJson(req);
      const masterPassword = typeof body.masterPassword === "string" ? body.masterPassword : "";
      if (!masterPassword) {
        sendJson(res, 400, { ok: false, error: "masterPassword is required." });
        return true;
      }
      const status = ctx.vault.init(masterPassword, {
        ...(typeof body.autoLockMinutes === "number" ? { autoLockMinutes: body.autoLockMinutes } : {}),
        ...(typeof body.saveToKeyring === "boolean" ? { saveToKeyring: body.saveToKeyring } : {}),
      });
      publishVaultChanged();
      sendJson(res, 201, { ok: true, status });
      return true;
    }

    if (p === "/api/vault/unlock" && method === "POST") {
      const body = await readJson(req);
      const masterPassword = typeof body.masterPassword === "string" ? body.masterPassword : "";
      if (!masterPassword) {
        sendJson(res, 400, { ok: false, error: "masterPassword is required." });
        return true;
      }
      const status = ctx.vault.unlock(masterPassword);
      publishVaultChanged();
      sendJson(res, 200, { ok: true, status, credentials: ctx.vault.list() });
      return true;
    }

    if (p === "/api/vault/lock" && method === "POST") {
      const status = ctx.vault.lock();
      publishVaultChanged();
      sendJson(res, 200, { ok: true, status });
      return true;
    }

    if (p === "/api/vault/credentials" && method === "GET") {
      const filterUrl = url.searchParams.get("url");
      const credentials = filterUrl ? ctx.vault.findMatchesForUrl(filterUrl) : ctx.vault.list();
      sendJson(res, 200, { ok: true, credentials, status: ctx.vault.status() });
      return true;
    }

    if (p === "/api/vault/credentials" && method === "POST") {
      const body = await readJson(req);
      const domain = typeof body.domain === "string" ? body.domain : "";
      const username = typeof body.username === "string" ? body.username : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!domain.trim() || !username.trim() || !password) {
        sendJson(res, 400, { ok: false, error: "domain, username, and password are required." });
        return true;
      }

      const credential = ctx.vault.addCredential({
        domain,
        ...(typeof body.label === "string" ? { label: body.label } : {}),
        username,
        password,
        ...(typeof body.totpSecret === "string" ? { totpSecret: body.totpSecret } : {}),
        ...(body.trustTier !== undefined ? { trustTier: body.trustTier as VaultTrustTier } : {}),
        ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
      });
      publishVaultChanged();
      sendJson(res, 201, {
        ok: true,
        credential,
        credentials: ctx.vault.list(),
        status: ctx.vault.status(),
      });
      return true;
    }

    const credMatch = /^\/api\/vault\/credentials\/([^/]+)$/.exec(p);
    if (credMatch) {
      const id = decodeURIComponent(credMatch[1]!);

      if (method === "PATCH") {
        const body = await readJson(req);
        const patch: UpdateVaultCredentialPatch = {
          ...(typeof body.domain === "string" ? { domain: body.domain } : {}),
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          ...(typeof body.username === "string" ? { username: body.username } : {}),
          ...(typeof body.password === "string" ? { password: body.password } : {}),
          ...(typeof body.totpSecret === "string" ? { totpSecret: body.totpSecret } : {}),
          ...(body.trustTier !== undefined ? { trustTier: body.trustTier as VaultTrustTier } : {}),
          ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
        };
        const credential = ctx.vault.updateCredential(id, patch);
        publishVaultChanged();
        sendJson(res, 200, {
          ok: true,
          credential,
          credentials: ctx.vault.list(),
          status: ctx.vault.status(),
        });
        return true;
      }

      if (method === "DELETE") {
        const deleted = ctx.vault.deleteCredential(id);
        if (!deleted) {
          sendJson(res, 404, { ok: false, error: "Vault credential not found." });
          return true;
        }
        publishVaultChanged();
        sendJson(res, 200, {
          ok: true,
          deleted: true,
          credentials: ctx.vault.list(),
          status: ctx.vault.status(),
        });
        return true;
      }
    }

    if (p === "/api/vault/blind-fill" && method === "POST") {
      const body = await readJson(req);
      const opts: BlindFillOptions = {
        ...(typeof body.credentialId === "string" && body.credentialId.trim()
          ? { credentialId: body.credentialId.trim() }
          : {}),
        ...(typeof body.submit === "boolean" ? { submit: body.submit } : {}),
        ...(typeof body.approvedByHuman === "boolean" ? { approvedByHuman: body.approvedByHuman } : {}),
        ...(typeof body.pageSnippet === "string" ? { pageSnippet: body.pageSnippet } : {}),
      };

      let result: BlindFillResult;
      if (ctx.blindFill) {
        result = await ctx.blindFill(opts);
      } else if (ctx.blindFillDeps) {
        const deps = typeof ctx.blindFillDeps === "function" ? ctx.blindFillDeps() : ctx.blindFillDeps;
        result = await blindFillActiveTab({ vault: ctx.vault, ...deps }, opts);
      } else {
        sendJson(res, 501, {
          ok: false,
          action: "error",
          message: "Blind autofill browser integration is not configured.",
        });
        return true;
      }

      if (result.action === "filled") {
        publishVaultChanged();
      }

      const httpStatus =
        result.action === "vault_locked" ? 423 : result.action === "error" ? 400 : 200;
      sendJson(res, httpStatus, result);
      return true;
    }

    return false;
  } catch (err) {
    const code = statusForVaultError(err);
    sendJson(res, code, {
      ok: false,
      error: errorMessage(err),
      ...(err instanceof VaultLockedError ? { status: ctx.vault.status(), credentials: [] } : {}),
    });
    return true;
  }
}
