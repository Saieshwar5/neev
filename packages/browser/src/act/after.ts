/**
 * Post-action scene & submission guard.
 *
 * Adapted from `ocean-v1`: captures the two things an accessibility-tree diff
 * misses by construction — blocking overlays popping up or clearing, and
 * unintended form/order/application submissions — via one 2–4ms evaluation.
 */
import type { PipeConnection } from "../pipe.ts";
import { OVERLAY_FIND, OVERLAY_NAME } from "./overlay.ts";

/** Minimal page scene captured before and after an action. */
export interface Scene {
  /** Human-readable name of the blocking overlay in front, or null when clear. */
  overlay: string | null;
  url: string;
  title: string;
}

export interface SceneChangeExtra {
  /** Optional list of mutating network requests caused by the action. */
  requests?: string[];
}

/** Fallback scene when a tab is mid-navigation or unresponsive. */
export const NO_SCENE: Scene = { overlay: null, url: "", title: "" };

/** Single-shot page expression returning `{ overlay, url, title }`. */
export const SCENE_EXPRESSION = `(() => {
  const layer = ${OVERLAY_FIND};
  const name = layer ? (${OVERLAY_NAME}).call(layer) : null;
  return { overlay: name || null, url: location.href, title: document.title || "" };
})()`;

const SUBMISSION_RE =
  /saveapply|\/applied\b|apply.?confirm|application (sent|submitted|received|complete)|thank.?you|order.?(placed|confirm|complete)|payment.?(success|confirm|complete|received)|checkout\/(success|complete|thank)|successfully (applied|submitted|sent|ordered|paid)|submission.?(received|complete|successful)/;

/**
 * Heuristic check for whether a URL or title looks like an order, payment,
 * application, or form submission confirmation page.
 */
export function looksLikeSubmission(url: string, title: string): boolean {
  const said = `${url} ${title}`.toLowerCase();
  return SUBMISSION_RE.test(said);
}

/**
 * Captures the current page scene (`{ overlay, url, title }`) in a single fast
 * `Runtime.evaluate` call. Returns `NO_SCENE` if evaluation fails (e.g. during
 * navigation).
 */
export async function captureScene(cdp: PipeConnection, sessionId: string): Promise<Scene> {
  try {
    const res = await cdp.send<{ result?: { value?: Partial<Scene> } }>(
      "Runtime.evaluate",
      { expression: SCENE_EXPRESSION, returnByValue: true },
      sessionId,
    );
    const val = res.result?.value;
    if (!val) return { ...NO_SCENE };
    return {
      overlay: typeof val.overlay === "string" && val.overlay ? val.overlay : null,
      url: typeof val.url === "string" ? val.url : "",
      title: typeof val.title === "string" ? val.title : "",
    };
  } catch {
    return { ...NO_SCENE };
  }
}

const quoteClip = (s: string): string =>
  JSON.stringify(s.length > 60 ? `${s.slice(0, 59)}…` : s);

/**
 * Compares `before` and `after` scenes and returns crisp warning lines ONLY
 * when something an AXTree diff would miss occurred:
 * - An overlay appeared, cleared, or changed
 * - Optional mutating requests fired
 * - A submission confirmation page was newly reached
 */
export function describeSceneChanges(
  before: Scene,
  after: Scene,
  extra: SceneChangeExtra = {},
): string[] {
  const lines: string[] = [];

  if (!before.overlay && after.overlay) {
    lines.push(
      `An overlay appeared over the page: ${quoteClip(after.overlay)} — it will intercept clicks underneath it. Call dismissBlockingOverlay to clear it.`,
    );
  } else if (before.overlay && !after.overlay) {
    lines.push(`The overlay ${quoteClip(before.overlay)} cleared.`);
  } else if (before.overlay && after.overlay && before.overlay !== after.overlay) {
    lines.push(`The front overlay changed to ${quoteClip(after.overlay)}.`);
  }

  for (const r of (extra.requests ?? []).slice(0, 2)) {
    lines.push(`Triggered request: ${r}`);
  }

  if (
    after.url &&
    looksLikeSubmission(after.url, after.title) &&
    !looksLikeSubmission(before.url, before.title)
  ) {
    lines.push(
      `WARNING — POSSIBLE SUBMISSION: tab is now at ${after.url.slice(0, 120)}` +
        `${after.title ? ` (${quoteClip(after.title)})` : ""}. Verify this submission was intended before taking further actions.`,
    );
  }

  return lines;
}

/**
 * Formats a mutating HTTP request (`POST`, `PUT`, `PATCH`, `DELETE`) without
 * its query string, or returns null for read-only methods (`GET`, `HEAD`, `OPTIONS`).
 */
export function saysRequest(method: string, url: string): string | null {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return null;
  try {
    const u = new URL(url);
    return `${verb} ${u.host}${u.pathname}`;
  } catch {
    return `${verb} ${url.slice(0, 60)}`;
  }
}
