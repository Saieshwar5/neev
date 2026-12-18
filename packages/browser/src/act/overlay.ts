/**
 * Blocking overlay / cookie banner / chat widget / modal detector & safe dismisser.
 *
 * Adapted from `ocean-v1`: detects fixed/sticky/top-layer elements that actually
 * intercept clicks (via `elementFromPoint`), scores close controls in testable
 * TypeScript, refuses to click destructive/transactional controls or task modals,
 * and dismisses safely via Escape first, then a human-like click on the best
 * close/dismiss control.
 */
import type { PipeConnection } from "../pipe.ts";
import { moveAndClick, pressKey, type Box, type Pace, type Point } from "./input.ts";

/** Words that unambiguously mean "close or dismiss this overlay". */
export const CLOSE_WORDS = [
  "close",
  "dismiss",
  "not now",
  "no thanks",
  "no, thanks",
  "maybe later",
  "later",
  "skip",
  "cancel",
  "hide",
  "got it",
  "reject all",
  "reject",
  "decline",
  "×",
  "✕",
  "✖",
  "╳",
  "⨯",
  "x",
];

/**
 * Low-priority cookie/notice acknowledgement words.
 * Only eligible on non-task cookie/consent/notice banners when no explicit
 * close/reject/dismiss button exists — never pressed on task modals.
 */
export const BANNER_ACCEPT_WORDS = [
  "accept all",
  "accept cookies",
  "accept",
  "allow all",
  "allow cookies",
  "i agree",
  "agree",
  "ok",
  "okay",
  "understand",
];

/**
 * Destructive, transactional, or form-submission words.
 * NEVER clicked by `dismissBlockingOverlay`, regardless of class names or size.
 */
export const RISKY_WORDS = [
  "apply",
  "submit",
  "send",
  "pay",
  "buy",
  "order",
  "checkout",
  "purchase",
  "subscribe",
  "sign up",
  "signup",
  "register",
  "delete",
  "remove",
  "confirm",
  "continue",
  "next",
  "save",
  "share",
  "connect",
  "follow",
  "download",
  "install",
  "upgrade",
];

/** Single-character close glyphs. */
export const GLYPHS = new Set(["×", "✕", "✖", "╳", "⨯", "x", "X", "✗", "✘"]);

/** Words indicating an overlay is part of the user's actual task, not an obstacle. */
export const TASK_WORDS = [
  "apply",
  "application",
  "submit",
  "question",
  "answer",
  "pay",
  "payment",
  "checkout",
  "sign in",
  "log in",
  "login",
  "password",
  "otp",
  "verify",
  "verification",
  "confirm",
  "upload",
  "resume",
  "cv",
];

const COOKIE_BANNER_RE = /\b(cookie|cookies|privacy|consent|gdpr|tracking|preferences|notice)\b/i;

/** One candidate close control inside a blocking overlay. */
export interface OverlayCandidate {
  i: number;
  label: string;
  text: string;
  attrs: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BlockingOverlayResult {
  found: boolean;
  name: string | null;
  closePoint?: Point;
  closeBox?: Box;
  closeLabel?: string;
  isTask?: boolean;
  box?: Box;
}

export interface DismissOverlayOptions {
  pace?: Pace;
  /** Wait time after Escape or click before re-checking (ms). */
  settleAfterMs?: number;
}

export interface DismissOverlayResult {
  dismissed: boolean;
  overlayName: string | null;
  method: "escape" | "click" | "none";
  reason: string;
  pointer: Point;
}

const has = (haystack: string, needle: string): boolean => haystack.includes(needle);

/** Tokenizes class/id/test-id strings on separators and camelCase boundaries. */
export const WORDS_IN = (attrs: string): string[] =>
  attrs
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const CLOSE_TOKENS = new Set(["close", "closebtn", "dismiss", "cancel", "cross", "exit", "hide"]);

const sleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Returns true if the candidate's label or text sounds destructive,
 * transactional, or submits a form.
 */
export function tooRisky(c: Pick<OverlayCandidate, "label" | "text">): boolean {
  const said = `${c.label} ${c.text}`.toLowerCase().replace(/\s+/g, " ").trim();
  if (!said) return false;
  if (GLYPHS.has(said)) return false;
  return RISKY_WORDS.some((w) => new RegExp(`\\b${w.replace(/[+]/g, "\\+")}\\b`).test(said));
}

/**
 * Returns true if the overlay text reads like an active task (application,
 * payment, sign-in, OTP, upload) rather than a dismissible popup/banner.
 */
export function readsAsTask(text: string): boolean {
  const said = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (!said) return false;
  // Pure cookie/consent banners are not task modals even if they mention "consent".
  if (COOKIE_BANNER_RE.test(said) && !/\b(password|otp|payment|checkout|apply|resume|cv)\b/i.test(said)) {
    return false;
  }
  return TASK_WORDS.some((w) => new RegExp(`\\b${w}\\b`).test(said));
}

/**
 * Scores a candidate control on how strongly it represents a safe close/dismiss
 * control (0 = ignore / refused).
 *
 * Pure close/dismiss controls (`×`, `Close`, `No thanks`, `Dismiss`, `Got it`)
 * always outrank cookie-banner `Accept` fallbacks.
 */
export function scoreClose(c: OverlayCandidate, overlayText = ""): number {
  if (c.w <= 0 || c.h <= 0) return 0;
  if (tooRisky(c)) return 0;

  const label = c.label.toLowerCase().trim();
  const text = c.text.toLowerCase().trim();
  const attrs = c.attrs;
  let score = 0;

  for (const w of CLOSE_WORDS) {
    if (label && has(label, w)) {
      score += w.length > 1 ? 7 : 6;
      break;
    }
  }

  if (GLYPHS.has(c.text.trim())) {
    score += 6;
  } else {
    for (const w of CLOSE_WORDS) {
      if (text && w.length > 1 && has(text, w)) {
        score += 5;
        break;
      }
    }
  }

  if (WORDS_IN(attrs).some((w) => CLOSE_TOKENS.has(w))) {
    score += 3;
  }

  // Fallback for cookie/privacy banners that only provide "Accept" / "OK".
  if (score === 0 && COOKIE_BANNER_RE.test(overlayText) && !readsAsTask(overlayText)) {
    const combined = `${label} ${text}`.trim();
    if (BANNER_ACCEPT_WORDS.some((w) => new RegExp(`\\b${w}\\b`).test(combined))) {
      score += 5;
    }
  }

  if (!score) return 0;

  // Close icons are small; huge containers are the overlay itself, not its button.
  const side = Math.max(c.w, c.h);
  if (side > 0 && side <= 48) score += 2;
  else if (side > 220) score -= 4;

  return Math.max(0, score);
}

/** Picks the highest-scoring safe close control, or null if none reaches threshold. */
export function bestClose(candidates: OverlayCandidate[], overlayText = ""): OverlayCandidate | null {
  let best: OverlayCandidate | null = null;
  let top = 0;
  for (const c of candidates) {
    const score = scoreClose(c, overlayText);
    if (score > top) {
      top = score;
      best = c;
    }
  }
  return top >= 5 ? best : null;
}

export function nameOfCandidate(c: OverlayCandidate): string {
  const said = c.label.trim() || c.text.trim();
  return said ? JSON.stringify(said.slice(0, 40)) : "an unlabelled control";
}

export const sameCandidate = (
  chose: OverlayCandidate,
  now: { label: string; text: string },
): boolean => chose.label.trim() === now.label.trim() && chose.text.trim() === now.text.trim();

export function stillThereMessage(what: string, tried: string[]): string {
  const list = tried.length ? tried.join(", then ") : "nothing";
  return (
    `${JSON.stringify(what)} is still in front of the page. Tried ${list}. ` +
    "No safe close control was found, so nothing consequential was clicked."
  );
}

export function partOfTheTaskMessage(what: string): string {
  return (
    `${JSON.stringify(what)} is in front of the page and reads as part of the task ` +
    "(e.g. sign-in, application, or payment), not a dismissible obstacle. " +
    "Nothing inside it was clicked — inspect and fill it directly."
  );
}

/**
 * Finds the frontmost blocking overlay element in the page.
 *
 * Ignores invisible/pointer-events-none layers and normal top navigation bars
 * (`<header>`/`<nav>` pinned to the top that do not block the viewport center).
 */
export const OVERLAY_FIND = `(() => {
  const vw = innerWidth, vh = innerHeight;
  const cxView = vw / 2, cyView = vh / 2;
  const seen = [];
  const visible = (s) => s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  const all = document.querySelectorAll("*");
  for (const el of all) {
    if (seen.length > 400) break;
    if (el === document.documentElement || el === document.body) continue;
    const s = getComputedStyle(el);
    const isTopLayer = Boolean(el.matches && (el.matches("dialog[open]") || el.matches(":modal") || el.matches(":popover-open")));
    const role = (el.getAttribute && el.getAttribute("role")) || "";
    const isDialogRole = role === "dialog" || role === "alertdialog";
    const layered = s.position === "fixed" || s.position === "sticky" || isTopLayer || isDialogRole;
    if (!layered || !visible(s)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24) continue;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;

    // Skip standard sticky/fixed top navbars that do not cover the action center.
    const tag = (el.tagName || "").toLowerCase();
    const coversCenter = r.left <= cxView && r.right >= cxView && r.top <= cyView && r.bottom >= cyView;
    const isNavChrome = (tag === "header" || tag === "nav" || role === "navigation" || role === "banner")
      && !isTopLayer && !isDialogRole && !coversCenter && r.top <= 16 && r.height <= 120;
    if (isNavChrome) continue;

    // Must actually receive pointer events at its middle.
    const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
    const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || !(el === hit || el.contains(hit))) continue;

    const z = Number(s.zIndex);
    const zVal = Number.isFinite(z) ? z : 0;
    const area = r.width * r.height;
    const viewportRatio = area / Math.max(1, vw * vh);
    const isBottomBanner = s.position === "fixed" && r.bottom >= vh - 24 && r.height >= 40 && r.width >= vw * 0.4;
    const isFloatingWidget = s.position === "fixed" && zVal >= 10 && area >= 6000;

    if (!isTopLayer && !isDialogRole && !coversCenter && !isBottomBanner && !isFloatingWidget && viewportRatio < 0.2) {
      continue;
    }

    seen.push({ el, z: isTopLayer ? 2147483647 : zVal, area });
  }
  if (!seen.length) return null;
  seen.sort((a, b) => (b.z - a.z) || (a.area - b.area));
  return seen[0].el;
})()`;

/** Finds the positioned layer covering a specific point `(x, y)`. */
export const layerAt = (x: number, y: number): string => `(() => {
  const hit = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
  if (!hit) return null;
  let layer = hit.nodeType === 1 ? hit : hit.parentElement;
  if (!layer) return null;
  for (let n = layer; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    const p = getComputedStyle(n).position;
    if (p === "fixed" || p === "sticky" || p === "absolute") { layer = n; break; }
  }
  return layer === document.body || layer === document.documentElement ? null : layer;
})()`;

/** Computes a concise human-readable name for an overlay element. Run ON the element. */
export const OVERLAY_NAME = `function () {
  const say = (v) => (v || "").replace(/\\s+/g, " ").trim().slice(0, 60);
  const attr = (n) => say(this.getAttribute && this.getAttribute(n));
  const cls = say(typeof this.className === "string" ? this.className : "");
  const text = say(this.innerText || this.textContent);
  const tag = (this.tagName || "").toLowerCase();
  if (tag === "iframe") {
    const src = attr("src") || attr("name") || "";
    let host = "";
    try { host = src ? new URL(src, location.href).host : ""; } catch { host = ""; }
    return say(attr("title") || attr("aria-label") || host || "an embedded panel");
  }
  const heading = this.querySelector
    ? this.querySelector("h1, h2, h3, h4, [role=heading], legend, [class*=title i]") : null;
  const first = (text || "").split(/[.;·|]|\\s{2,}/)[0];
  return say(
    attr("aria-label") || attr("title") || (heading && say(heading.innerText))
    || first || text || attr("alt") || cls || tag || "overlay"
  );
}`;

/** Collects candidate close controls inside an element or document. */
export const CLOSE_CANDIDATES = `function () {
  const root = this.querySelectorAll ? this : document;
  const out = [];
  const say = (v) => (v || "").replace(/\\s+/g, " ").trim().slice(0, 60);
  const els = root.querySelectorAll(
    'button, a, [role="button"], [onclick], [aria-label], [title], svg, i, span, div, img, use'
  );
  let i = -1;
  for (const el of els) {
    i++;
    if (out.length >= 60) break;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) < 0.05) continue;
    if (s.pointerEvents === "none") continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const label = say(el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt")));
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
    const text = say(own || (el.children && el.children.length === 0 ? el.textContent : ""));
    const attrs = say([
      typeof el.className === "string" ? el.className : "",
      el.id || "",
      (el.getAttribute && (el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-action"))) || "",
    ].join(" "));
    if (!label && !text && !attrs) continue;
    out.push({ i, label, text, attrs, x: r.left, y: r.top, w: r.width, h: r.height });
  }
  return out;
}`;

export const CLOSE_AT = `function (i) {
  const root = this.querySelectorAll ? this : document;
  const els = root.querySelectorAll(
    'button, a, [role="button"], [onclick], [aria-label], [title], svg, i, span, div, img, use'
  );
  const el = els[i];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const say = (v) => (v || "").replace(/\\s+/g, " ").trim().slice(0, 60);
  const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
  return {
    x: r.left, y: r.top, w: r.width, h: r.height,
    label: say(el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt"))),
    text: say(own),
  };
}`;

export const LAYER_TEXT = `function () {
  const root = this.body || this;
  let text = "";
  try { text = root.innerText || root.textContent || ""; } catch { text = ""; }
  return String(text).replace(/\\s+/g, " ").trim().slice(0, 3000);
}`;

export const FRAME_ELEMENT = `function () {
  const doc = this.ownerDocument || this;
  const win = doc.defaultView;
  if (!win || win === win.parent) return null;
  try { return win.frameElement || null; } catch { return null; }
}`;

export const INNER_DOC = `function () { try { return this.contentDocument || null; } catch { return null; } }`;

export const OWN_RECT = `function () { const r = this.getBoundingClientRect(); return { x: r.left, y: r.top }; }`;

const DETECT_OVERLAY_EXPR = `(() => {
  const layer = ${OVERLAY_FIND};
  if (!layer) return { found: false, name: null, text: "", candidates: [], box: null };
  const name = (${OVERLAY_NAME}).call(layer);
  const rect = layer.getBoundingClientRect();
  const box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  let targetRoot = layer;
  let offsetX = 0;
  let offsetY = 0;
  if ((layer.tagName || "").toLowerCase() === "iframe") {
    const inner = (${INNER_DOC}).call(layer);
    if (inner) {
      targetRoot = inner;
      offsetX = rect.left;
      offsetY = rect.top;
    }
  }
  const text = (${LAYER_TEXT}).call(targetRoot);
  const raw = (${CLOSE_CANDIDATES}).call(targetRoot) || [];
  const candidates = raw.map((c) => ({
    ...c,
    x: c.x + offsetX,
    y: c.y + offsetY,
  }));
  return { found: true, name: name || "overlay", text, candidates, box };
})()`;

interface RawOverlayEval {
  found: boolean;
  name: string | null;
  text: string;
  candidates: OverlayCandidate[];
  box: Box | null;
}

/**
 * Fast 2–4ms `Runtime.evaluate` check for a blocking overlay, cookie banner,
 * chat widget, or modal dialog covering the viewport / action zone.
 */
export async function detectBlockingOverlay(
  cdp: PipeConnection,
  sessionId: string,
): Promise<BlockingOverlayResult> {
  try {
    const res = await cdp.send<{ result?: { value?: RawOverlayEval } }>(
      "Runtime.evaluate",
      { expression: DETECT_OVERLAY_EXPR, returnByValue: true },
      sessionId,
    );
    const val = res.result?.value;
    if (!val || !val.found) {
      return { found: false, name: null };
    }

    const isTask = readsAsTask(val.text || val.name || "");
    const chosen = isTask ? null : bestClose(val.candidates ?? [], val.text || val.name || "");
    const closeBox: Box | undefined = chosen
      ? { x: chosen.x, y: chosen.y, width: chosen.w, height: chosen.h }
      : undefined;
    const closePoint: Point | undefined = closeBox
      ? { x: closeBox.x + closeBox.width / 2, y: closeBox.y + closeBox.height / 2 }
      : undefined;

    return {
      found: true,
      name: val.name,
      isTask,
      ...(val.box ? { box: val.box } : {}),
      ...(closePoint ? { closePoint } : {}),
      ...(closeBox ? { closeBox } : {}),
      ...(chosen ? { closeLabel: nameOfCandidate(chosen) } : {}),
    };
  } catch {
    return { found: false, name: null };
  }
}

/**
 * Safely dismisses the frontmost blocking overlay:
 * 1. Tries pressing Escape first and checks if the overlay cleared.
 * 2. If still present and NOT a task modal, moves the pointer and clicks the
 *    highest-scoring safe close/dismiss control (never destructive/submit).
 * 3. Re-checks and reports whether the overlay cleared, along with updated pointer.
 */
export async function dismissBlockingOverlay(
  cdp: PipeConnection,
  sessionId: string,
  pointer: Point,
  opts: DismissOverlayOptions = {},
): Promise<DismissOverlayResult> {
  const pace = opts.pace ?? "natural";
  const settleAfterMs = opts.settleAfterMs ?? 200;
  let currentPointer = pointer;

  const initial = await detectBlockingOverlay(cdp, sessionId);
  if (!initial.found) {
    return {
      dismissed: true,
      overlayName: null,
      method: "none",
      reason: "No blocking overlay detected.",
      pointer: currentPointer,
    };
  }

  const name = initial.name ?? "overlay";
  const tried: string[] = [];

  // Step 1: Escape key first — completely non-destructive and works on most modals.
  tried.push("Escape");
  await pressKey(cdp, sessionId, "Escape");
  await sleep(settleAfterMs);

  const afterEsc = await detectBlockingOverlay(cdp, sessionId);
  if (!afterEsc.found || afterEsc.name !== initial.name) {
    return {
      dismissed: true,
      overlayName: name,
      method: "escape",
      reason: `Dismissed ${JSON.stringify(name)} with Escape.`,
      pointer: currentPointer,
    };
  }

  // Step 2: Refuse to click inside task modals (login, apply, payment, OTP).
  if (afterEsc.isTask) {
    return {
      dismissed: false,
      overlayName: name,
      method: "none",
      reason: partOfTheTaskMessage(name),
      pointer: currentPointer,
    };
  }

  // Step 3: Click the safest close/dismiss control found inside the overlay.
  const closeBox = afterEsc.closeBox ?? initial.closeBox;
  const closeLabel = afterEsc.closeLabel ?? initial.closeLabel ?? "close control";
  if (!closeBox) {
    return {
      dismissed: false,
      overlayName: name,
      method: "none",
      reason: stillThereMessage(name, tried),
      pointer: currentPointer,
    };
  }

  tried.push(`clicking ${closeLabel}`);
  currentPointer = await moveAndClick(cdp, sessionId, currentPointer, closeBox, { pace });
  await sleep(settleAfterMs);

  const afterClick = await detectBlockingOverlay(cdp, sessionId);
  const cleared = !afterClick.found || afterClick.name !== initial.name;
  return {
    dismissed: cleared,
    overlayName: name,
    method: "click",
    reason: cleared
      ? `Dismissed ${JSON.stringify(name)} by clicking ${closeLabel}.`
      : stillThereMessage(name, tried),
    pointer: currentPointer,
  };
}
