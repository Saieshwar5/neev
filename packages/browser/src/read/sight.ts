/**
 * Set-of-Marks visual overlay and screenshot coordinate arithmetic.
 *
 * Draws crisp terracotta numbered badges (`e1`, `e2`, ...) over interactive
 * elements right before `Page.captureScreenshot`, then removes the overlay
 * cleanly without disturbing page DOM or layout.
 */
import type { Box, CdpClient, Mark, Point, ShotMeta, SnapshotMemory } from "./types.ts";

export const MARKS_OVERLAY_ID = "__neev_sight_marks__";

/** Terracotta-led high-contrast palette for Set-of-Marks badges. */
const BADGE_COLORS = [
  "#c2410c", // terracotta primary
  "#9a3412", // deep terracotta
  "#b45309", // warm amber-terracotta
  "#be123c", // crimson clay
  "#0f766e", // contrast teal
  "#1d4ed8", // contrast cobalt
];

/** Screenshot pixel dimensions as seen by a vision model. */
export function shotSize(shot: ShotMeta): { width: number; height: number } {
  return {
    width: Math.round(shot.clip.width * shot.scale),
    height: Math.round(shot.clip.height * shot.scale),
  };
}

/**
 * Convert a point `(x, y)` in screenshot pixels into top-page document
 * coordinates. Returns `null` if out of bounds.
 */
export function pagePoint(shot: ShotMeta, x: number, y: number): Point | null {
  const size = shotSize(shot);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0 ||
    x > size.width ||
    y > size.height
  ) {
    return null;
  }
  return {
    x: shot.clip.x + x / shot.scale,
    y: shot.clip.y + y / shot.scale,
  };
}

/**
 * Convert a top-page document point into current viewport (screen) coordinates.
 * Returns `null` if the point has scrolled outside the viewport.
 */
export function screenPoint(
  page: Point,
  scroll: Point,
  viewport: { width: number; height: number },
): Point | null {
  const x = page.x - scroll.x;
  const y = page.y - scroll.y;
  if (x < 0 || y < 0 || x > viewport.width || y > viewport.height) return null;
  return { x, y };
}

/**
 * Convert a crop rectangle drawn in screenshot pixels into a top-page document
 * clip box for the next zoomed-in capture.
 */
export function zoomClip(shot: ShotMeta, rect: Box): Box | null {
  const size = shotSize(shot);
  const a = pagePoint(shot, rect.x, rect.y);
  const b = pagePoint(
    shot,
    Math.min(size.width, rect.x + rect.width),
    Math.min(size.height, rect.y + rect.height),
  );
  if (!a || !b || b.x - a.x < 4 || b.y - a.y < 4) return null;
  return {
    x: a.x,
    y: a.y,
    width: b.x - a.x,
    height: b.y - a.y,
  };
}

/** Parse `"x,y"` or `"x,y,w,h"` into numbers, or `null` if invalid. */
export function parseCoords(text: unknown, count: 2 | 4): number[] | null {
  if (typeof text !== "string") return null;
  const parts = text.split(",").map((p) => Number(p.trim()));
  return parts.length === count && parts.every((n) => Number.isFinite(n)) ? parts : null;
}

/**
 * Select on-screen marks from `SnapshotMemory`, converting page-document boxes
 * to viewport coordinates. Prioritizes smaller interactive controls when dense.
 */
export function marksFromMemory(
  memory: SnapshotMemory,
  scroll: Point,
  viewport: { width: number; height: number },
  clip?: Box,
  maxMarks = 140,
): Mark[] {
  const viewportArea = Math.max(1, viewport.width * viewport.height);
  const out: Mark[] = [];

  for (const [ref, pageBox] of memory.boxes) {
    const box: Box = {
      x: pageBox.x - scroll.x,
      y: pageBox.y - scroll.y,
      width: pageBox.width,
      height: pageBox.height,
    };
    if (box.width < 4 || box.height < 4) continue;
    if (box.width * box.height > viewportArea * 0.5) continue;
    if (
      box.x + box.width < 0 ||
      box.y + box.height < 0 ||
      box.x > viewport.width ||
      box.y > viewport.height
    ) {
      continue;
    }
    if (clip) {
      const cx = clip.x - scroll.x;
      const cy = clip.y - scroll.y;
      if (
        box.x + box.width < cx ||
        box.y + box.height < cy ||
        box.x > cx + clip.width ||
        box.y > cy + clip.height
      ) {
        continue;
      }
    }
    const target = memory.refs.get(ref);
    out.push({
      ref,
      box,
      role: target?.role,
      name: target?.name,
    });
  }

  return out
    .sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)
    .slice(0, maxMarks);
}

/**
 * Build the isolated page script that draws terracotta Set-of-Marks badges and
 * optional coordinate grid, resolving after two animation frames so paint lands.
 */
export function buildMarksOverlayScript(opts: {
  marks: Mark[];
  scale?: number;
  grid?: { area: Box; step: number };
}): string {
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const font = Math.max(10, Math.round(11 / Math.max(0.35, scale)));
  const payload = JSON.stringify({
    id: MARKS_OVERLAY_ID,
    marks: opts.marks.map((m) => ({ ref: m.ref, box: m.box })),
    font,
    scale,
    colors: BADGE_COLORS,
    grid: opts.grid ?? null,
  });

  return `(() => {
    const d = ${payload};
    document.getElementById(d.id)?.remove();
    const layer = document.createElement("div");
    layer.id = d.id;
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;contain:strict;";

    const add = (css, text) => {
      const el = document.createElement("div");
      el.style.cssText = "position:absolute;box-sizing:border-box;pointer-events:none;" + css;
      if (text) el.textContent = text;
      layer.appendChild(el);
    };

    if (d.grid) {
      const g = d.grid;
      const cssStep = g.step / d.scale;
      if (cssStep > 2) {
        for (let i = 0; i * cssStep <= g.area.width; i++) {
          const lx = g.area.x + i * cssStep;
          add("top:" + g.area.y + "px;height:" + g.area.height + "px;left:" + lx + "px;border-left:1px solid rgba(194,65,12,0.5);");
          add("top:" + g.area.y + "px;left:" + (lx + 2) + "px;font:700 " + d.font + "px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;background:rgba(194,65,12,0.88);padding:1px 3px;border-radius:2px;", String(i * g.step));
        }
        for (let j = 1; j * cssStep <= g.area.height; j++) {
          const ty = g.area.y + j * cssStep;
          add("left:" + g.area.x + "px;width:" + g.area.width + "px;top:" + ty + "px;border-top:1px solid rgba(194,65,12,0.5);");
          add("left:" + g.area.x + "px;top:" + (ty + 2) + "px;font:700 " + d.font + "px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;background:rgba(194,65,12,0.88);padding:1px 3px;border-radius:2px;", String(j * g.step));
        }
      }
    }

    const borderPx = Math.max(1, Math.round(1.5 / d.scale));
    d.marks.forEach((m, i) => {
      const color = d.colors[i % d.colors.length];
      const b = m.box;
      add(
        "left:" + b.x + "px;top:" + b.y + "px;width:" + b.width + "px;height:" + b.height + "px;" +
        "border:" + borderPx + "px solid " + color + ";border-radius:3px;background:rgba(194,65,12,0.06);"
      );
      const above = b.y >= d.font + 5;
      const top = above ? b.y - d.font - 5 : Math.max(0, b.y);
      const left = Math.max(0, b.x);
      add(
        "left:" + left + "px;top:" + top + "px;" +
        "font:700 " + d.font + "px/1.1 ui-monospace,SFMono-Regular,Menlo,monospace;" +
        "color:#fff;background:" + color + ";padding:2px 4px;border-radius:3px;" +
        "box-shadow:0 1px 2px rgba(0,0,0,0.45);white-space:nowrap;",
        m.ref
      );
    });

    (document.documentElement || document.body)?.appendChild(layer);
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(d.marks.length)))
    );
  })()`;
}

/**
 * Draw crisp terracotta numbered badges (`e1`, `e2`, ...) over interactive
 * elements right before capturing a screenshot.
 */
export async function injectMarksOverlay(
  cdp: CdpClient,
  sessionId: string,
  marks: Mark[],
  opts: { scale?: number; grid?: { area: Box; step: number } } = {},
): Promise<number> {
  if (marks.length === 0 && !opts.grid) return 0;
  const res = await cdp.send<{ result?: { value?: number } }>(
    "Runtime.evaluate",
    {
      expression: buildMarksOverlayScript({ marks, scale: opts.scale, grid: opts.grid }),
      awaitPromise: true,
      returnByValue: true,
    },
    sessionId,
  );
  return typeof res.result?.value === "number" ? res.result.value : marks.length;
}

/** Remove the Set-of-Marks overlay cleanly after screenshot capture. */
export async function removeMarksOverlay(cdp: CdpClient, sessionId: string): Promise<void> {
  try {
    await cdp.send(
      "Runtime.evaluate",
      {
        expression: `document.getElementById(${JSON.stringify(MARKS_OVERLAY_ID)})?.remove()`,
        returnByValue: true,
      },
      sessionId,
    );
  } catch {
    // Page may have navigated or closed.
  }
}
