/**
 * Universal Inbound Webhook Verifier, JSON Field Mapper & Trigger Condition Evaluator.
 *
 * Powers `POST /api/webhooks/in/:hookId` for Shopify, Stripe, GitHub, and any custom
 * company system/script — zero external dependencies, constant-time HMAC verification.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { LiveConnectorEvent, TriggerCondition, WebhookEndpointRule } from "@neev/core";

export function extractJsonPath(obj: unknown, path: string | null | undefined): unknown {
  if (!path || !path.trim() || obj == null || typeof obj !== "object") return undefined;
  const parts = path.trim().split(".").filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return cur;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
    }
  }
  return "";
}

export interface WebhookVerifyResult {
  ok: boolean;
  reason?: string;
}

export function verifyWebhookAuth(
  hook: WebhookEndpointRule,
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
): WebhookVerifyResult {
  if (hook.authMode === "none") return { ok: true };
  const secret = hook.secret;
  if (!secret) return { ok: false, reason: "Webhook endpoint has no secret configured." };

  if (hook.authMode === "bearer") {
    const auth = getHeader(headers, "authorization").trim();
    const alt = getHeader(headers, "x-neev-secret").trim() || getHeader(headers, "x-webhook-secret").trim();
    const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : alt;
    if (!token) return { ok: false, reason: "Missing Authorization: Bearer <secret> or X-Neev-Secret header." };
    return safeEqual(token, secret) ? { ok: true } : { ok: false, reason: "Invalid webhook secret." };
  }

  if (hook.authMode === "shopify_hmac") {
    const sig = getHeader(headers, "x-shopify-hmac-sha256").trim();
    if (!sig) return { ok: false, reason: "Missing X-Shopify-Hmac-Sha256 header." };
    const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
    return safeEqual(sig, expected) ? { ok: true } : { ok: false, reason: "Invalid Shopify HMAC signature." };
  }

  if (hook.authMode === "github_hmac") {
    const sig = getHeader(headers, "x-hub-signature-256").trim();
    if (!sig) return { ok: false, reason: "Missing X-Hub-Signature-256 header." };
    const expected = `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
    return safeEqual(sig, expected) ? { ok: true } : { ok: false, reason: "Invalid GitHub HMAC signature." };
  }

  if (hook.authMode === "stripe_hmac") {
    const sigHdr = getHeader(headers, "stripe-signature").trim();
    if (!sigHdr) return { ok: false, reason: "Missing Stripe-Signature header." };
    const parts = Object.fromEntries(
      sigHdr.split(",").map((kv) => {
        const idx = kv.indexOf("=");
        return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : [kv.trim(), ""];
      }),
    );
    const t = parts.t ?? "";
    const v1 = parts.v1 ?? "";
    if (!t || !v1) return { ok: false, reason: "Malformed Stripe-Signature header." };
    const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
    return safeEqual(v1, expected) ? { ok: true } : { ok: false, reason: "Invalid Stripe signature." };
  }

  return { ok: false, reason: `Unsupported auth mode: ${hook.authMode}` };
}

function asCleanString(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

export function normalizeWebhookPayload(
  hook: WebhookEndpointRule,
  body: Record<string, unknown>,
  headers: Record<string, string | string[] | undefined>,
): Omit<LiveConnectorEvent, "id" | "createdAt"> & { dedupeKey?: string } {
  const shopifyTopic = getHeader(headers, "x-shopify-topic").trim();
  const githubEvent = getHeader(headers, "x-github-event").trim();

  const mappedKind = asCleanString(extractJsonPath(body, hook.eventKindPath));
  const eventKind =
    mappedKind ||
    shopifyTopic ||
    githubEvent ||
    asCleanString(body.event) ||
    asCleanString(body.type) ||
    asCleanString(body.topic) ||
    asCleanString(body.kind) ||
    `${hook.source}.webhook`;

  const mappedTitle = asCleanString(extractJsonPath(body, hook.titlePath));
  const autoTitle =
    asCleanString(body.title) ||
    asCleanString(body.subject) ||
    asCleanString(body.name) ||
    (asCleanString(body.order_number) ? `Order #${body.order_number}` : "") ||
    (asCleanString(extractJsonPath(body, "customer.email"))
      ? `${eventKind} (${asCleanString(extractJsonPath(body, "customer.email"))})`
      : "");
  const title = (mappedTitle || autoTitle || `${hook.name}: ${eventKind}`).slice(0, 180);

  const mappedSummary = asCleanString(extractJsonPath(body, hook.summaryPath));
  const autoSummary =
    asCleanString(body.summary) ||
    asCleanString(body.message) ||
    asCleanString(body.text) ||
    asCleanString(body.body) ||
    asCleanString(body.note) ||
    asCleanString(body.description) ||
    JSON.stringify(body).slice(0, 260);
  const summary = (mappedSummary || autoSummary).slice(0, 420);

  const dedupeKey = asCleanString(extractJsonPath(body, hook.dedupeKeyPath)) || asCleanString(body.id) || undefined;

  return {
    source: hook.source,
    kind: eventKind,
    resourceUri: `neev://webhook/${hook.id}`,
    title,
    summary,
    payload: {
      ...body,
      _webhookId: hook.id,
      _webhookName: hook.name,
    },
    ...(dedupeKey ? { dedupeKey } : {}),
  };
}

/**
 * Evaluates optional structured JSON predicates at $0 before firing an EventTriggerRule.
 * Checks `ev.payload` first, falling back to top-level `ev` fields (`title`, `summary`, `source`, `kind`).
 */
export function evaluateTriggerConditions(
  conditions: TriggerCondition[] | undefined,
  ev: Pick<LiveConnectorEvent, "source" | "kind" | "title" | "summary" | "payload">,
): boolean {
  if (!conditions || conditions.length === 0) return true;
  const top: Record<string, unknown> = {
    source: ev.source,
    kind: ev.kind,
    title: ev.title,
    summary: ev.summary,
    ...(ev.payload ?? {}),
  };

  for (const cond of conditions) {
    const raw =
      extractJsonPath(ev.payload, cond.field) !== undefined
        ? extractJsonPath(ev.payload, cond.field)
        : extractJsonPath(top, cond.field);

    switch (cond.op) {
      case "exists":
        if (raw === undefined || raw === null || raw === "") return false;
        break;
      case "eq":
        if (String(raw ?? "").toLowerCase() !== String(cond.value ?? "").toLowerCase()) return false;
        break;
      case "neq":
        if (String(raw ?? "").toLowerCase() === String(cond.value ?? "").toLowerCase()) return false;
        break;
      case "contains":
        if (!String(raw ?? "").toLowerCase().includes(String(cond.value ?? "").toLowerCase())) return false;
        break;
      case "not_contains":
        if (String(raw ?? "").toLowerCase().includes(String(cond.value ?? "").toLowerCase())) return false;
        break;
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        const a = Number(raw);
        const b = Number(cond.value);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
        if (cond.op === "gt" && !(a > b)) return false;
        if (cond.op === "gte" && !(a >= b)) return false;
        if (cond.op === "lt" && !(a < b)) return false;
        if (cond.op === "lte" && !(a <= b)) return false;
        break;
      }
      default:
        break;
    }
  }
  return true;
}
