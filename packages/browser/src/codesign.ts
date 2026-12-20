/**
 * @neev/browser — Universal 8-Tool Human-to-Agent UI Co-Design Feedback Engine.
 *
 * Works over raw CDP (`PipeConnection` + `sessionId`) to power:
 * 1. Smart Hierarchy Element Inspection (`inspectElementHierarchy`)
 * 2. Cropped Hi-Res Region Capture + Interactive DOM Discovery (`captureRegionWithElements`)
 * 3. Live CSS Style Preview + Instant Reset (`applyLiveStylePreview`, `resetLiveStylePreview`)
 * 4. Spatial Move/Resize Ghost Descriptor (`buildMoveGhostDescriptor`)
 * 5. Stacked Multi-Chip & Hard-Lock Prompt Formatter (`formatFeedbackChipsForPrompt`)
 * 6. Per-Tab Before/After Visual Scrubbing Store (`BeforeAfterStore`)
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipeConnection } from "./pipe.ts";

export type UiFeedbackKind =
  | "pick"
  | "pin"
  | "sketch"
  | "region"
  | "move_ghost"
  | "style_tweak"
  | "lock"
  | "doc_selection";

export interface CoDesignRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiFeedbackChip {
  id: string;
  badge: number;
  kind: UiFeedbackKind;
  label: string;
  source: "browser" | "document";
  tabId?: string;
  url?: string;
  note?: string;
  selector?: string;
  axRef?: string;
  tag?: string;
  rect?: CoDesignRect;
  targetRect?: CoDesignRect;
  styleDiff?: Record<string, { before: string; after: string }>;
  imageRelPath?: string;
  filePath?: string;
  rangeLabel?: string;
  selectionText?: string;
  createdAt: number;
}

export interface LockedUiElement {
  id: string;
  urlPattern: string;
  selector: string;
  label: string;
  createdAt: number;
}

export interface CoDesignComputedStyles {
  fontSize: string;
  padding: string;
  margin: string;
  borderRadius: string;
  color: string;
  backgroundColor: string;
  gap: string;
  display: string;
  fontWeight: string;
  width: string;
  height: string;
}

export interface CoDesignAncestor {
  tag: string;
  selector: string;
  label: string;
}

export interface InspectedElementHierarchy {
  found: boolean;
  tag?: string;
  role?: string;
  text?: string;
  selector?: string;
  rect?: CoDesignRect;
  depth: number;
  maxParentSteps: number;
  ancestors: CoDesignAncestor[];
  computedStyles?: CoDesignComputedStyles;
}

export interface RegionElementSummary {
  tag: string;
  role: string;
  label: string;
  selector: string;
  rect: CoDesignRect;
}

export interface CapturedRegionResult {
  filePath: string;
  fileName: string;
  pngBase64: string;
  rect: CoDesignRect;
  elements: RegionElementSummary[];
}

export interface StyleDiffEntry {
  before: string;
  after: string;
}

export type StyleDiffMap = Record<string, StyleDiffEntry>;

export interface StylePreviewResult {
  found: boolean;
  selector: string;
  styleDiff: StyleDiffMap;
}

export interface MoveGhostDescriptor {
  selector: string;
  label: string;
  summary: string;
  fromZone: string;
  toZone: string;
  originRect: CoDesignRect;
  targetRect: CoDesignRect;
  delta: {
    dx: number;
    dy: number;
    dw: number;
    dh: number;
    dxPct: number;
    dyPct: number;
  };
}

export interface BeforeAfterPair {
  id: string;
  tabId: string;
  label: string;
  beforeBase64: string;
  afterBase64: string;
  timestamp: number;
}

/** Shared in-page JS helper for unique CSS selector generation & label extraction. */
const PAGE_SELECTOR_HELPERS = `
  const cleanText = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const cssEsc = (s) => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(s);
    return String(s).replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
  };
  const attrEsc = (s) => String(s).replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');
  const isUnique = (sel) => {
    try { return document.querySelectorAll(sel).length === 1; } catch { return false; }
  };
  const nodeLabel = (el) => {
    const tag = el.tagName.toLowerCase();
    const txt = cleanText(
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("alt") ||
      (el.innerText || el.textContent || "").slice(0, 60)
    ).slice(0, 48);
    if (txt) return txt;
    if (el.id) return "#" + el.id;
    return tag;
  };
  const segmentFor = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id) {
      const byId = "#" + cssEsc(el.id);
      if (isUnique(byId)) return byId;
    }
    const tid = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
    if (tid) {
      const byTid = tag + '[data-testid="' + attrEsc(tid) + '"]';
      if (isUnique(byTid)) return byTid;
    }
    const nameAttr = el.getAttribute("name");
    if (nameAttr && /^(input|textarea|select|button|form)$/.test(tag)) {
      const byName = tag + '[name="' + attrEsc(nameAttr) + '"]';
      if (isUnique(byName)) return byName;
    }
    let seg = tag;
    if (typeof el.className === "string" && el.className.trim()) {
      const classes = el.className
        .trim()
        .split(/\\s+/)
        .filter((c) => c && !c.includes(":") && c.length <= 40)
        .slice(0, 2);
      if (classes.length > 0) seg += "." + classes.map(cssEsc).join(".");
    }
    const parent = el.parentElement;
    if (parent) {
      let sameTag = 0;
      let idx = 0;
      for (const child of parent.children) {
        if (child.tagName === el.tagName) {
          sameTag++;
          if (child === el) idx = sameTag;
        }
      }
      if (sameTag > 1 && idx > 0) seg += ":nth-of-type(" + idx + ")";
    }
    return seg;
  };
  const uniqueSelector = (el) => {
    if (!el || el.nodeType !== 1) return "";
    const tag = el.tagName.toLowerCase();
    if (tag === "html" || tag === "body") return tag;
    if (el.id) {
      const byId = "#" + cssEsc(el.id);
      if (isUnique(byId)) return byId;
    }
    const tid = el.getAttribute("data-testid");
    if (tid) {
      const byTid = tag + '[data-testid="' + attrEsc(tid) + '"]';
      if (isUnique(byTid)) return byTid;
    }
    const parts = [];
    let cur = el;
    let steps = 0;
    while (cur && cur.nodeType === 1 && cur.tagName.toLowerCase() !== "html" && steps < 6) {
      const seg = segmentFor(cur);
      parts.unshift(seg);
      const joined = parts.join(" > ");
      if (seg.startsWith("#") || isUnique(joined)) return joined;
      cur = cur.parentElement;
      steps++;
    }
    return parts.join(" > ");
  };
`;

/** Builds the Runtime.evaluate expression for `inspectElementHierarchy`. */
export function buildInspectHierarchyExpression(x: number, y: number, parentSteps = 0): string {
  const px = Math.round(x);
  const py = Math.round(y);
  const steps = Math.max(0, Math.floor(parentSteps || 0));
  return `((px, py, requestedSteps) => {
    ${PAGE_SELECTOR_HELPERS}
    const rawList = typeof document.elementsFromPoint === "function"
      ? Array.from(document.elementsFromPoint(px, py))
      : (document.elementFromPoint(px, py) ? [document.elementFromPoint(px, py)] : []);
    const base = rawList.find((n) => n && n.nodeType === 1 && !n.hasAttribute("data-neev-overlay")) || rawList[0];
    if (!base) {
      return { found: false, depth: 0, maxParentSteps: 0, ancestors: [] };
    }
    const chain = [];
    let cur = base;
    while (cur && cur.nodeType === 1 && chain.length < 24) {
      chain.push(cur);
      const t = cur.tagName.toLowerCase();
      if (t === "body" || t === "html") break;
      cur = cur.parentElement;
    }
    const maxParentSteps = Math.max(0, chain.length - 1);
    const depth = Math.max(0, Math.min(requestedSteps, maxParentSteps));
    const target = chain[depth] || base;
    const tag = target.tagName.toLowerCase();
    const rect = target.getBoundingClientRect();
    const cs = window.getComputedStyle(target);
    const text = cleanText(
      target.innerText ||
      target.getAttribute("aria-label") ||
      target.getAttribute("placeholder") ||
      target.getAttribute("alt") ||
      target.getAttribute("title") ||
      ""
    ).slice(0, 140);
    const ancestors = chain.map((node) => ({
      tag: node.tagName.toLowerCase(),
      selector: uniqueSelector(node),
      label: nodeLabel(node),
    }));
    return {
      found: true,
      tag,
      role: target.getAttribute("role") || tag,
      text,
      selector: uniqueSelector(target),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      depth,
      maxParentSteps,
      ancestors,
      computedStyles: {
        fontSize: cs.fontSize || "",
        padding: cs.padding || "",
        margin: cs.margin || "",
        borderRadius: cs.borderRadius || "",
        color: cs.color || "",
        backgroundColor: cs.backgroundColor || "",
        gap: cs.gap || "",
        display: cs.display || "",
        fontWeight: cs.fontWeight || "",
        width: cs.width || "",
        height: cs.height || "",
      },
    };
  })(${px}, ${py}, ${steps})`;
}

/**
 * Inspects the DOM element at `(x, y)` using `document.elementsFromPoint`,
 * walking up `parentSteps` ancestors cleanly and returning unique CSS selector,
 * ancestor breadcrumb, bounding rect, and key computed styles.
 */
export async function inspectElementHierarchy(
  cdp: PipeConnection,
  sessionId: string,
  x: number,
  y: number,
  parentSteps = 0,
): Promise<InspectedElementHierarchy> {
  const expression = buildInspectHierarchyExpression(x, y, parentSteps);
  const res = await cdp.send<{ result?: { value?: InspectedElementHierarchy } }>(
    "Runtime.evaluate",
    { expression, returnByValue: true },
    sessionId,
  );
  return (
    res.result?.value ?? {
      found: false,
      depth: 0,
      maxParentSteps: 0,
      ancestors: [],
    }
  );
}

/** Builds the Runtime.evaluate expression to query interactive elements intersecting `rect`. */
export function buildQueryRegionElementsExpression(rect: CoDesignRect): string {
  const rx = Math.round(rect.x);
  const ry = Math.round(rect.y);
  const rw = Math.max(1, Math.round(rect.width));
  const rh = Math.max(1, Math.round(rect.height));
  return `((rx, ry, rw, rh) => {
    ${PAGE_SELECTOR_HELPERS}
    const out = [];
    const nodes = document.querySelectorAll(
      'a, button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"], [contenteditable="true"], [tabindex]'
    );
    const rx2 = rx + rw;
    const ry2 = ry + rh;
    for (const el of nodes) {
      if (el.hasAttribute("data-neev-overlay")) continue;
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") continue;
      const b = el.getBoundingClientRect();
      if (b.width < 2 || b.height < 2) continue;
      if (b.right < rx || b.left > rx2 || b.bottom < ry || b.top > ry2) continue;
      const tag = el.tagName.toLowerCase();
      out.push({
        tag,
        role: el.getAttribute("role") || tag,
        label: nodeLabel(el),
        selector: uniqueSelector(el),
        rect: {
          x: Math.round(b.left),
          y: Math.round(b.top),
          width: Math.round(b.width),
          height: Math.round(b.height),
        },
      });
      if (out.length >= 80) break;
    }
    return out;
  })(${rx}, ${ry}, ${rw}, ${rh})`;
}

/**
 * Captures a hi-res cropped PNG (`Page.captureScreenshot` with `clip`), saves it
 * into `outDir`, and queries all interactive DOM elements whose bounding box
 * intersects `rect`.
 */
export async function captureRegionWithElements(
  cdp: PipeConnection,
  sessionId: string,
  rect: CoDesignRect,
  outDir: string,
): Promise<CapturedRegionResult> {
  const cleanRect: CoDesignRect = {
    x: Math.max(0, Math.round(rect.x)),
    y: Math.max(0, Math.round(rect.y)),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };

  mkdirSync(outDir, { recursive: true });

  const [shot, domRes] = await Promise.all([
    cdp.send<{ data: string }>(
      "Page.captureScreenshot",
      {
        format: "png",
        clip: {
          x: cleanRect.x,
          y: cleanRect.y,
          width: cleanRect.width,
          height: cleanRect.height,
          scale: 1,
        },
      },
      sessionId,
    ),
    cdp.send<{ result?: { value?: RegionElementSummary[] } }>(
      "Runtime.evaluate",
      {
        expression: buildQueryRegionElementsExpression(cleanRect),
        returnByValue: true,
      },
      sessionId,
    ),
  ]);

  const pngBase64 = String(shot.data ?? "");
  const fileName = `region-${Date.now()}-${randomBytes(3).toString("hex")}.png`;
  const filePath = join(outDir, fileName);
  writeFileSync(filePath, Buffer.from(pngBase64, "base64"));

  return {
    filePath,
    fileName,
    pngBase64,
    rect: cleanRect,
    elements: Array.isArray(domRes.result?.value) ? domRes.result.value : [],
  };
}

/** Builds the Runtime.evaluate expression for `applyLiveStylePreview`. */
export function buildApplyStylePreviewExpression(
  selector: string,
  patch: Record<string, string>,
): string {
  const selJson = JSON.stringify(selector);
  const patchJson = JSON.stringify(patch);
  return `((sel, patch) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false, selector: sel, styleDiff: {} };
    const toKebab = (k) => k.includes("-") ? k.toLowerCase() : k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
    let orig = {};
    try {
      if (el.dataset && el.dataset.neevOrigStyles) {
        orig = JSON.parse(el.dataset.neevOrigStyles) || {};
      }
    } catch {
      orig = {};
    }
    const csBefore = window.getComputedStyle(el);
    const styleDiff = {};
    for (const [rawKey, rawVal] of Object.entries(patch || {})) {
      if (typeof rawVal !== "string") continue;
      const cssProp = toKebab(rawKey);
      if (!(cssProp in orig)) {
        const inlineValue = el.style.getPropertyValue(cssProp);
        const inlinePriority = el.style.getPropertyPriority(cssProp);
        const computedBefore = csBefore.getPropertyValue(cssProp).trim();
        orig[cssProp] = {
          inlineValue,
          inlinePriority,
          initialValue: inlineValue ? inlineValue.trim() : computedBefore,
        };
      }
      el.style.setProperty(cssProp, rawVal);
      const afterInline = el.style.getPropertyValue(cssProp).trim();
      const afterComputed = window.getComputedStyle(el).getPropertyValue(cssProp).trim();
      styleDiff[rawKey] = {
        before: orig[cssProp].initialValue || "",
        after: afterInline || rawVal || afterComputed,
      };
    }
    if (el.dataset) {
      el.dataset.neevOrigStyles = JSON.stringify(orig);
    }
    return { found: true, selector: sel, styleDiff };
  })(${selJson}, ${patchJson})`;
}

/**
 * Applies live real-time CSS overrides to the target element in Chromium,
 * storing the original inline & baseline computed values in
 * `el.dataset.neevOrigStyles` so reset is instant and repeated slider drags
 * preserve the true `before` baseline.
 */
export async function applyLiveStylePreview(
  cdp: PipeConnection,
  sessionId: string,
  selector: string,
  patch: Record<string, string>,
): Promise<StylePreviewResult> {
  const expression = buildApplyStylePreviewExpression(selector, patch);
  const res = await cdp.send<{ result?: { value?: StylePreviewResult } }>(
    "Runtime.evaluate",
    { expression, returnByValue: true },
    sessionId,
  );
  return res.result?.value ?? { found: false, selector, styleDiff: {} };
}

/** Builds the Runtime.evaluate expression for `resetLiveStylePreview`. */
export function buildResetStylePreviewExpression(selector: string): string {
  const selJson = JSON.stringify(selector);
  return `((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false, restored: 0 };
    if (!el.dataset || !el.dataset.neevOrigStyles) {
      return { found: true, restored: 0 };
    }
    let orig = {};
    try {
      orig = JSON.parse(el.dataset.neevOrigStyles) || {};
    } catch {
      orig = {};
    }
    let restored = 0;
    for (const [cssProp, saved] of Object.entries(orig)) {
      if (saved && typeof saved === "object" && saved.inlineValue) {
        el.style.setProperty(cssProp, saved.inlineValue, saved.inlinePriority || "");
      } else {
        el.style.removeProperty(cssProp);
      }
      restored++;
    }
    delete el.dataset.neevOrigStyles;
    return { found: true, restored };
  })(${selJson})`;
}

/**
 * Restores all inline styles modified by `applyLiveStylePreview` back to their
 * pre-preview state and clears `dataset.neevOrigStyles`.
 */
export async function resetLiveStylePreview(
  cdp: PipeConnection,
  sessionId: string,
  selector: string,
): Promise<{ found: boolean; restored: number }> {
  const expression = buildResetStylePreviewExpression(selector);
  const res = await cdp.send<{ result?: { value?: { found: boolean; restored: number } } }>(
    "Runtime.evaluate",
    { expression, returnByValue: true },
    sessionId,
  );
  return res.result?.value ?? { found: false, restored: 0 };
}

function classifyZone(rect: CoDesignRect, viewport: { width: number; height: number }): string {
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;

  const h = cx < vw / 3 ? "left" : cx > (vw * 2) / 3 ? "right" : "center";
  const v = cy < vh / 3 ? "top" : cy > (vh * 2) / 3 ? "bottom" : "middle";

  if (v === "middle" && h === "center") return "center";
  return `${v}-${h}`;
}

function formatMoveSubject(selector: string, label: string): string {
  const cleanLabel = label.trim();
  const cleanSel = selector.trim();
  const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(cleanSel);
  if (tagMatch && cleanLabel) {
    return `<${tagMatch[1]!.toLowerCase()} '${cleanLabel}'>`;
  }
  if (cleanLabel && cleanSel) {
    return `<${cleanSel} '${cleanLabel}'>`;
  }
  return cleanLabel || cleanSel || "element";
}

/**
 * Pure deterministic spatial helper translating an element's origin and target
 * rects into human-readable layout intent + exact pixel/percentage deltas.
 */
export function buildMoveGhostDescriptor(
  selector: string,
  label: string,
  originRect: CoDesignRect,
  targetRect: CoDesignRect,
  viewport: { width: number; height: number },
): MoveGhostDescriptor {
  const orig: CoDesignRect = {
    x: Math.round(originRect.x),
    y: Math.round(originRect.y),
    width: Math.round(originRect.width),
    height: Math.round(originRect.height),
  };
  const dest: CoDesignRect = {
    x: Math.round(targetRect.x),
    y: Math.round(targetRect.y),
    width: Math.round(targetRect.width),
    height: Math.round(targetRect.height),
  };

  const fromZone = classifyZone(orig, viewport);
  const toZone = classifyZone(dest, viewport);

  const dx = dest.x - orig.x;
  const dy = dest.y - orig.y;
  const dw = dest.width - orig.width;
  const dh = dest.height - orig.height;
  const dxPct = viewport.width > 0 ? Number(((dx / viewport.width) * 100).toFixed(1)) : 0;
  const dyPct = viewport.height > 0 ? Number(((dy / viewport.height) * 100).toFixed(1)) : 0;

  const subject = formatMoveSubject(selector, label);
  const moved = dx !== 0 || dy !== 0;
  const sizeParts: string[] = [];
  if (dw !== 0) sizeParts.push(`width ${orig.width}px -> ${dest.width}px`);
  if (dh !== 0) sizeParts.push(`height ${orig.height}px -> ${dest.height}px`);

  let summary: string;
  if (moved) {
    summary = `Moved ${subject} from ${fromZone} (${orig.x}, ${orig.y}) -> ${toZone} (${dest.x}, ${dest.y})`;
    if (sizeParts.length > 0) summary += `; ${sizeParts.join(", ")}`;
  } else if (sizeParts.length > 0) {
    summary = `Resized ${subject} at ${fromZone} (${orig.x}, ${orig.y}); ${sizeParts.join(", ")}`;
  } else {
    summary = `Kept ${subject} at ${fromZone} (${orig.x}, ${orig.y})`;
  }

  return {
    selector,
    label,
    summary,
    fromZone,
    toZone,
    originRect: orig,
    targetRect: dest,
    delta: { dx, dy, dw, dh, dxPct, dyPct },
  };
}

function formatRectShort(r: CoDesignRect): string {
  return `(${Math.round(r.x)}, ${Math.round(r.y)}, ${Math.round(r.width)}x${Math.round(r.height)})`;
}

const KIND_LABELS: Record<UiFeedbackKind, string> = {
  pick: "PICK",
  pin: "PIN",
  sketch: "SKETCH",
  region: "REGION",
  move_ghost: "MOVE/RESIZE",
  style_tweak: "STYLE TWEAK",
  lock: "LOCK",
  doc_selection: "DOC SELECTION",
};

/**
 * Formats stacked `#1/#2/#3` Co-Design feedback chips across all 8 tool kinds
 * AND hard `[LOCKED UI ELEMENTS]` constraints into a structured, zero-ambiguity
 * prompt block for Kiran.
 */
export function formatFeedbackChipsForPrompt(
  chips: UiFeedbackChip[],
  locks: LockedUiElement[] = [],
): string {
  if (chips.length === 0 && locks.length === 0) return "";

  const sections: string[] = [];

  if (chips.length > 0) {
    const ordered = [...chips].sort((a, b) => a.badge - b.badge);
    const lines: string[] = ["[UI CO-DESIGN FEEDBACK]"];
    for (const chip of ordered) {
      const tagLabel = KIND_LABELS[chip.kind] ?? chip.kind.toUpperCase();
      const headParts = [`#${chip.badge} [${tagLabel}]`, chip.label];
      if (chip.tag && !chip.label.toLowerCase().includes(`<${chip.tag.toLowerCase()}`)) {
        headParts.push(`<${chip.tag}>`);
      }
      if (chip.source === "document") {
        headParts.push("(source: document)");
      }
      lines.push(`- ${headParts.join(" ")}`);

      if (chip.url) {
        lines.push(`  URL: ${chip.url}`);
      }
      if (chip.selector) {
        lines.push(`  Selector: \`${chip.selector}\`${chip.axRef ? ` (AX ref: ${chip.axRef})` : ""}`);
      } else if (chip.axRef) {
        lines.push(`  AX ref: ${chip.axRef}`);
      }

      if (chip.kind === "move_ghost" && chip.rect && chip.targetRect) {
        const dx = Math.round(chip.targetRect.x - chip.rect.x);
        const dy = Math.round(chip.targetRect.y - chip.rect.y);
        const dw = Math.round(chip.targetRect.width - chip.rect.width);
        const dh = Math.round(chip.targetRect.height - chip.rect.height);
        lines.push(
          `  Move: ${formatRectShort(chip.rect)} -> ${formatRectShort(chip.targetRect)} (dx=${dx}, dy=${dy}, dw=${dw}, dh=${dh})`,
        );
      } else if (chip.rect) {
        lines.push(`  Rect: ${formatRectShort(chip.rect)}`);
      }

      if (chip.styleDiff && Object.keys(chip.styleDiff).length > 0) {
        const diffs = Object.entries(chip.styleDiff)
          .map(([prop, entry]) => `${prop}: ${entry.before || "(unset)"} -> ${entry.after}`)
          .join("; ");
        lines.push(`  Style diff: ${diffs}`);
      }

      if (chip.imageRelPath) {
        lines.push(`  Image: ${chip.imageRelPath}`);
      }

      if (chip.kind === "doc_selection" || chip.filePath || chip.rangeLabel || chip.selectionText) {
        const docParts: string[] = [];
        if (chip.filePath) docParts.push(`file=${chip.filePath}`);
        if (chip.rangeLabel) docParts.push(`range=${chip.rangeLabel}`);
        if (docParts.length > 0) {
          lines.push(`  Document: ${docParts.join(", ")}`);
        }
        if (chip.selectionText) {
          lines.push(`  Selected text: "${chip.selectionText.slice(0, 400).replace(/\s+/g, " ")}"`);
        }
      }

      if (chip.kind === "lock") {
        lines.push("  Constraint: LOCKED by founder — do not modify this element.");
      }

      if (chip.note) {
        lines.push(`  Note: ${chip.note}`);
      }
    }
    sections.push(lines.join("\n"));
  }

  if (locks.length > 0) {
    const lockLines: string[] = [
      "[LOCKED UI ELEMENTS]",
      "Hard constraint: DO NOT alter layout, styling, copy, or structure of these locked elements unless explicitly unlocked by the founder:",
    ];
    for (const lock of locks) {
      lockLines.push(`- ${lock.label} | selector: \`${lock.selector}\` | url: ${lock.urlPattern}`);
    }
    sections.push(lockLines.join("\n"));
  }

  return sections.join("\n\n");
}

/**
 * In-memory per-tab ring buffer storing `beforeBase64` + `afterBase64` visual
 * snapshots so founders can scrub the Before/After divider smoothly.
 */
export class BeforeAfterStore {
  private maxPerTab: number;
  private pairsByTab = new Map<string, BeforeAfterPair[]>();
  private pendingBefore = new Map<string, { beforeBase64: string; label?: string; timestamp: number }>();

  constructor(maxPerTab = 20) {
    this.maxPerTab = Math.max(1, Math.floor(maxPerTab));
  }

  /** Stages a `before` frame for `tabId` prior to an edit. */
  captureBefore(tabId: string, beforeBase64: string, label?: string): void {
    this.pendingBefore.set(tabId, { beforeBase64, label, timestamp: Date.now() });
  }

  /** Pairs the staged `before` frame with `afterBase64` and pushes it into the ring buffer. */
  commitAfter(tabId: string, afterBase64: string, label?: string): BeforeAfterPair | null {
    const staged = this.pendingBefore.get(tabId);
    if (!staged) return null;
    this.pendingBefore.delete(tabId);
    return this.record(tabId, {
      beforeBase64: staged.beforeBase64,
      afterBase64,
      label: label ?? staged.label ?? "Edit",
    });
  }

  /** Directly records a complete Before/After pair into `tabId`'s ring buffer. */
  record(
    tabId: string,
    entry: { beforeBase64: string; afterBase64: string; label?: string; timestamp?: number },
  ): BeforeAfterPair {
    const pair: BeforeAfterPair = {
      id: `ba-${Date.now()}-${randomBytes(3).toString("hex")}`,
      tabId,
      label: entry.label ?? "Edit",
      beforeBase64: entry.beforeBase64,
      afterBase64: entry.afterBase64,
      timestamp: entry.timestamp ?? Date.now(),
    };
    const list = this.pairsByTab.get(tabId) ?? [];
    list.push(pair);
    while (list.length > this.maxPerTab) {
      list.shift();
    }
    this.pairsByTab.set(tabId, list);
    return { ...pair };
  }

  /** Returns chronological copies (oldest -> newest) for `tabId`. */
  list(tabId: string): BeforeAfterPair[] {
    return (this.pairsByTab.get(tabId) ?? []).map((p) => ({ ...p }));
  }

  /** Returns the most recent pair for `tabId`, if any. */
  latest(tabId: string): BeforeAfterPair | undefined {
    const list = this.pairsByTab.get(tabId);
    if (!list || list.length === 0) return undefined;
    return { ...list[list.length - 1]! };
  }

  /** Looks up a specific pair by `id` for `tabId`. */
  get(tabId: string, id: string): BeforeAfterPair | undefined {
    const found = (this.pairsByTab.get(tabId) ?? []).find((p) => p.id === id);
    return found ? { ...found } : undefined;
  }

  /** Returns the count of stored pairs for `tabId`. */
  size(tabId: string): number {
    return this.pairsByTab.get(tabId)?.length ?? 0;
  }

  /** Clears stored pairs and staged before frames for one tab or all tabs. */
  clear(tabId?: string): void {
    if (tabId !== undefined) {
      this.pairsByTab.delete(tabId);
      this.pendingBefore.delete(tabId);
    } else {
      this.pairsByTab.clear();
      this.pendingBefore.clear();
    }
  }
}
