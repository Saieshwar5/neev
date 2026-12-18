import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LockedUiElement, UiFeedbackChip } from "@neev/core";
import { api, type BeforeAfterPairPayload, type InspectedHierarchyPayload } from "../api.ts";

export type CoDesignToolId =
  | "off"
  | "pick"
  | "pin"
  | "sketch"
  | "region"
  | "move_ghost"
  | "tweak"
  | "lock"
  | "compare";

export interface CoDesignRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CoDesignRegionResult {
  relPath?: string;
  fileName?: string;
  elements: { tag: string; role?: string; text?: string; label?: string; selector: string }[];
}

export interface CoDesignAdapter {
  inspect: (x: number, y: number, parentSteps?: number) => Promise<InspectedHierarchyPayload>;
  captureRegion: (rect: CoDesignRect) => Promise<CoDesignRegionResult>;
  stylePreview: (
    selector: string,
    styles: Record<string, string>,
  ) => Promise<{ found: boolean; styleDiff: Record<string, { before: string; after: string }> }>;
  styleReset: (selector: string) => Promise<{ found: boolean }>;
  captureBaseImage: () => Promise<string | null>;
  captureBefore: (label?: string) => Promise<void>;
  commitAfter: (label?: string) => Promise<BeforeAfterPairPayload | null>;
  listBeforeAfter: () => Promise<BeforeAfterPairPayload[]>;
  clearHighlight?: () => Promise<void>;
}

export interface CoDesignToolbarProps {
  enabled: boolean;
  activeTool: CoDesignToolId;
  onSelectTool: (tool: CoDesignToolId) => void;
  onClose: () => void;
  tabId?: string;
  tabUrl?: string;
  viewport: { width: number; height: number };
  /** True when the rendered media uses object-fit: contain (CDP img / frozen native PNG); false for full-bleed iframe */
  usesContainMedia: boolean;
  /** Optional base HTMLImageElement for instant synchronous sketch compositing */
  getBaseImageElement?: () => HTMLImageElement | null;
  adapter: CoDesignAdapter;
  lockedElements: LockedUiElement[];
  onLocksChanged: (locks: LockedUiElement[]) => void;
  onAddFeedbackChip: (chip: Omit<UiFeedbackChip, "id" | "badge" | "createdAt">) => void;
  onOpenCompare: (pair: BeforeAfterPairPayload, allPairs?: BeforeAfterPairPayload[]) => void;
  /** When true, omits the floating bottom pill bar (used when UnifiedBrowserStage docks the pill bar outside a native WebContentsView) */
  hideFloatingBar?: boolean;
}

interface DroppedPin {
  number: number;
  vx: number;
  vy: number;
  note: string;
  committed: boolean;
  inspecting: boolean;
  element: InspectedHierarchyPayload | null;
}

type SketchMode = "pen" | "arrow" | "box";

interface SketchStroke {
  mode: SketchMode;
  /** Normalized 0..1 coordinates relative to rendered media content box */
  points: { x: number; y: number }[];
}

interface TweakState {
  selector: string;
  tag: string;
  label: string;
  rect?: CoDesignRect;
  fontSize: number;
  padding: number;
  borderRadius: number;
  gap: number;
  colorTarget: "color" | "backgroundColor";
  accentColor: string | null;
  hidden: boolean;
  initial: {
    fontSize: number;
    padding: number;
    borderRadius: number;
    gap: number;
    display: string;
  };
  styleDiff: Record<string, { before: string; after: string }>;
}

const ACCENT_SWATCHES = [
  { hex: "#D95D24", name: "Terracotta" },
  { hex: "#157347", name: "Emerald" },
  { hex: "#B45309", name: "Turmeric" },
  { hex: "#1D4ED8", name: "Cobalt" },
  { hex: "#1C1917", name: "Basalt Ink" },
  { hex: "#FFFFFF", name: "Pure White" },
] as const;

const SKETCH_COLOR = "#D95D24";

export const CODESIGN_TOOLS: { id: Exclude<CoDesignToolId, "off">; icon: string; label: string; hint: string }[] = [
  { id: "pick", icon: "🎯", label: "Pick", hint: "Inspect DOM element & step ↑ Parent / ↓ Child" },
  { id: "pin", icon: "📌", label: "Pin", hint: "Drop numbered markers #1, #2, #3 with notes" },
  { id: "sketch", icon: "✏️", label: "Sketch", hint: "Freehand redline pen, arrow, or box overlay" },
  { id: "region", icon: "⬜", label: "Region", hint: "Drag marquee to crop hi-res PNG & list controls" },
  { id: "move_ghost", icon: "👻", label: "Move Ghost", hint: "Pick an element and drag/resize its target ghost" },
  { id: "tweak", icon: "🎛️", label: "Tweak", hint: "Live CSS preview sliders (font, padding, radius, color)" },
  { id: "lock", icon: "🔒", label: "Lock", hint: "Hard-lock UI elements so Kiran never breaks them" },
  { id: "compare", icon: "⚖️", label: "Compare", hint: "Capture Before / After and scrub split divider" },
];

interface RenderedBox {
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  containerWidth: number;
  containerHeight: number;
}

function computeRenderedBox(
  containerW: number,
  containerH: number,
  contentW: number,
  contentH: number,
  contain: boolean,
): RenderedBox {
  const cw = Math.max(1, containerW);
  const ch = Math.max(1, containerH);
  if (!contain || contentW <= 0 || contentH <= 0) {
    return { offsetX: 0, offsetY: 0, width: cw, height: ch, containerWidth: cw, containerHeight: ch };
  }
  const boxAspect = cw / ch;
  const contentAspect = contentW / contentH;
  if (Math.abs(boxAspect - contentAspect) < 0.004) {
    return { offsetX: 0, offsetY: 0, width: cw, height: ch, containerWidth: cw, containerHeight: ch };
  }
  if (boxAspect > contentAspect) {
    const renderH = ch;
    const renderW = renderH * contentAspect;
    return {
      offsetX: (cw - renderW) / 2,
      offsetY: 0,
      width: renderW,
      height: renderH,
      containerWidth: cw,
      containerHeight: ch,
    };
  }
  const renderW = cw;
  const renderH = renderW / contentAspect;
  return {
    offsetX: 0,
    offsetY: (ch - renderH) / 2,
    width: renderW,
    height: renderH,
    containerWidth: cw,
    containerHeight: ch,
  };
}

function parsePx(val: string | undefined, fallback: number, min: number, max: number): number {
  if (!val) return fallback;
  const match = /-?\d+(?:\.\d+)?/.exec(val);
  if (!match) return fallback;
  const n = Math.round(Number(match[0]));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function deriveUrlPattern(url?: string): string {
  if (!url) return "*";
  try {
    const u = new URL(url, window.location.origin);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url || "*";
  }
}

function elementShortLabel(el: InspectedHierarchyPayload): string {
  const txt = (el.text || "").trim();
  if (txt) return `<${el.tag || "el"}> "${txt.slice(0, 32)}"`;
  if (el.selector) return el.selector.slice(0, 42);
  return `<${el.tag || "element"}>`;
}

function drawStrokeOnContext(
  ctx: CanvasRenderingContext2D,
  stroke: SketchStroke,
  w: number,
  h: number,
  lineWidth: number,
) {
  if (stroke.points.length === 0) return;
  const first = stroke.points[0]!;
  const last = stroke.points[stroke.points.length - 1]!;
  ctx.save();
  ctx.strokeStyle = SKETCH_COLOR;
  ctx.fillStyle = "rgba(217, 93, 36, 0.14)";
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.mode === "pen") {
    ctx.beginPath();
    ctx.moveTo(first.x * w, first.y * h);
    for (let i = 1; i < stroke.points.length; i++) {
      const pt = stroke.points[i]!;
      ctx.lineTo(pt.x * w, pt.y * h);
    }
    if (stroke.points.length === 1) {
      ctx.lineTo(first.x * w + 0.5, first.y * h + 0.5);
    }
    ctx.stroke();
  } else if (stroke.mode === "arrow") {
    const x0 = first.x * w;
    const y0 = first.y * h;
    const x1 = last.x * w;
    const y1 = last.y * h;
    const angle = Math.atan2(y1 - y0, x1 - x0);
    const headLen = Math.max(12, lineWidth * 4.5);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - headLen * Math.cos(angle - Math.PI / 6), y1 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - headLen * Math.cos(angle + Math.PI / 6), y1 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
  } else if (stroke.mode === "box") {
    const rx = Math.min(first.x, last.x) * w;
    const ry = Math.min(first.y, last.y) * h;
    const rw = Math.abs(last.x - first.x) * w;
    const rh = Math.abs(last.y - first.y) * h;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);
  }
  ctx.restore();
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load base image"));
    img.src = src;
  });
}

export interface CoDesignPillBarProps {
  activeTool: CoDesignToolId;
  onSelectTool: (tool: CoDesignToolId) => void;
  onClose: () => void;
  lockedCount: number;
  pinCount?: number;
  docked?: boolean;
}

export function CoDesignPillBar({
  activeTool,
  onSelectTool,
  onClose,
  lockedCount,
  pinCount = 0,
  docked = false,
}: CoDesignPillBarProps) {
  return (
    <div
      data-codesign-ui="1"
      style={
        docked
          ? {
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              padding: "5px 8px",
              background: "var(--bg-surface)",
              borderTop: "1.5px solid var(--border-strong)",
              flexWrap: "wrap",
              flexShrink: 0,
            }
          : {
              position: "absolute",
              bottom: 12,
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 36,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexWrap: "wrap",
              gap: 3,
              padding: "5px 8px",
              width: "max-content",
              maxWidth: "calc(100% - 16px)",
              background: "var(--bg-elevated)",
              border: "1.5px solid var(--border-strong)",
              borderRadius: 14,
              boxShadow: "3px 3px 0 var(--border-strong), 0 8px 20px rgba(0, 0, 0, 0.22)",
              pointerEvents: "auto",
            }
      }
    >
      <span
        style={{
          fontSize: 10.5,
          fontWeight: 900,
          color: "var(--agent-accent)",
          padding: "0 5px 0 4px",
          letterSpacing: "0.03em",
          whiteSpace: "nowrap",
          userSelect: "none",
        }}
      >
        ✦ CO-DESIGN
      </span>

      {CODESIGN_TOOLS.map((tool) => {
        const isActive = activeTool === tool.id;
        const badgeCount =
          tool.id === "lock" && lockedCount > 0
            ? lockedCount
            : tool.id === "pin" && pinCount > 0
              ? pinCount
              : 0;
        return (
          <button
            key={tool.id}
            type="button"
            title={tool.hint}
            onClick={() => onSelectTool(isActive ? "off" : tool.id)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "4px 9px",
              borderRadius: 999,
              border: isActive ? "1.5px solid var(--border-strong)" : "1px solid transparent",
              background: isActive ? "var(--agent-accent)" : "transparent",
              color: isActive ? "#FAF7F1" : "var(--ink-primary)",
              fontFamily: "var(--font-sans)",
              fontSize: 11.5,
              fontWeight: isActive ? 800 : 700,
              cursor: "pointer",
              whiteSpace: "nowrap",
              boxShadow: isActive ? "1.5px 1.5px 0 var(--border-strong)" : "none",
              transition: "background 100ms ease, color 100ms ease",
            }}
          >
            <span>{tool.icon}</span>
            <span>{tool.label}</span>
            {badgeCount > 0 && (
              <span
                className="tabular"
                style={{
                  fontSize: 9.5,
                  fontWeight: 800,
                  padding: "0 5px",
                  borderRadius: 999,
                  background: isActive ? "#FAF7F1" : "var(--agent-accent)",
                  color: isActive ? "var(--agent-accent)" : "#FAF7F1",
                }}
              >
                {badgeCount}
              </span>
            )}
          </button>
        );
      })}

      <span
        style={{
          width: 1,
          height: 18,
          background: "var(--border-subtle)",
          margin: "0 2px",
          flexShrink: 0,
        }}
      />

      <button
        type="button"
        title="Exit Co-Design mode (Esc)"
        onClick={onClose}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 3,
          padding: "4px 9px",
          borderRadius: 999,
          border: "1px solid var(--border-subtle)",
          background: "var(--bg-surface)",
          color: "var(--ink-secondary)",
          fontFamily: "var(--font-sans)",
          fontSize: 11,
          fontWeight: 700,
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        Done ✕
      </button>
    </div>
  );
}

export function CoDesignToolbar(props: CoDesignToolbarProps) {
  const {
    enabled,
    activeTool,
    onSelectTool,
    onClose,
    tabId,
    tabUrl,
    viewport,
    usesContainMedia,
    getBaseImageElement,
    adapter,
    lockedElements,
    onLocksChanged,
    onAddFeedbackChip,
    onOpenCompare,
    hideFloatingBar = false,
  } = props;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const [hostSize, setHostSize] = useState<{ width: number; height: number }>({ width: 1, height: 1 });
  const [toast, setToast] = useState<{ text: string; tone?: "ok" | "err" } | null>(null);
  const [busy, setBusy] = useState(false);

  // Tool 1: Pick state
  const [pickPoint, setPickPoint] = useState<{ x: number; y: number } | null>(null);
  const [parentSteps, setParentSteps] = useState(0);
  const [picked, setPicked] = useState<InspectedHierarchyPayload | null>(null);
  const [pickNote, setPickNote] = useState("");
  const lastWheelStepRef = useRef(0);

  // Tool 2: Pin #N state
  const [pins, setPins] = useState<DroppedPin[]>([]);
  const [editingPinNumber, setEditingPinNumber] = useState<number | null>(null);
  const [pinDraftNote, setPinDraftNote] = useState("");
  const pinInspectPromisesRef = useRef<Map<number, Promise<InspectedHierarchyPayload | null>>>(new Map());

  // Tool 3: Sketch state
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sketchMode, setSketchMode] = useState<SketchMode>("pen");
  const [strokes, setStrokes] = useState<SketchStroke[]>([]);
  const [activeStroke, setActiveStroke] = useState<SketchStroke | null>(null);
  const [sketchNote, setSketchNote] = useState("");
  const [sketchSaving, setSketchSaving] = useState(false);

  // Tool 4: Region Marquee state
  const [regionDrag, setRegionDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [lastCapturedRegion, setLastCapturedRegion] = useState<{ rect: CoDesignRect; count: number } | null>(null);

  // Tool 5: Move Ghost state
  const [ghostOrigin, setGhostOrigin] = useState<{
    selector: string;
    label: string;
    tag: string;
    rect: CoDesignRect;
  } | null>(null);
  const [ghostTarget, setGhostTarget] = useState<CoDesignRect | null>(null);
  const [ghostNote, setGhostNote] = useState("");
  const [ghostAction, setGhostAction] = useState<{
    kind: "move" | "resize";
    startClientX: number;
    startClientY: number;
    startRect: CoDesignRect;
  } | null>(null);

  // Tool 6: Tweak state
  const [tweak, setTweak] = useState<TweakState | null>(null);
  const tweakThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Tool 8: Compare state
  const [compareLabel, setCompareLabel] = useState("");
  const [beforeCapturedAt, setBeforeCapturedAt] = useState<number | null>(null);
  const [comparePairs, setComparePairs] = useState<BeforeAfterPairPayload[]>([]);

  const showToast = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ text, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // Measure host container for pixel-perfect coordinate mapping
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setHostSize({ width: r.width, height: r.height });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled, activeTool]);

  // Reset transient per-tab states when active tab changes
  useEffect(() => {
    setPicked(null);
    setPickPoint(null);
    setParentSteps(0);
    setPins([]);
    setEditingPinNumber(null);
    setStrokes([]);
    setActiveStroke(null);
    setRegionDrag(null);
    setLastCapturedRegion(null);
    setGhostOrigin(null);
    setGhostTarget(null);
    setTweak(null);
    setBeforeCapturedAt(null);
  }, [tabId]);

  // Fetch existing Before/After pairs when entering Compare tool
  useEffect(() => {
    if (!enabled || activeTool !== "compare") return;
    let cancelled = false;
    void adapter
      .listBeforeAfter()
      .then((list) => {
        if (!cancelled) setComparePairs(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, activeTool, adapter, tabId]);

  // Escape key exits active tool or Co-Design cleanly
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (activeTool !== "off") {
        onSelectTool("off");
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, activeTool, onSelectTool, onClose]);

  const renderedBox = useMemo(
    () =>
      computeRenderedBox(
        hostSize.width,
        hostSize.height,
        Math.max(1, viewport.width),
        Math.max(1, viewport.height),
        usesContainMedia,
      ),
    [hostSize.width, hostSize.height, viewport.width, viewport.height, usesContainMedia],
  );

  // Convert pointer client coords -> browser viewport pixels + normalized 0..1 coords
  const clientToViewport = useCallback(
    (clientX: number, clientY: number) => {
      const el = hostRef.current;
      if (!el) return null;
      const hostRect = el.getBoundingClientRect();
      const localX = clientX - hostRect.left - renderedBox.offsetX;
      const localY = clientY - hostRect.top - renderedBox.offsetY;
      const nx = Math.max(0, Math.min(1, localX / Math.max(1, renderedBox.width)));
      const ny = Math.max(0, Math.min(1, localY / Math.max(1, renderedBox.height)));
      return {
        nx,
        ny,
        vx: Math.round(nx * Math.max(1, viewport.width)),
        vy: Math.round(ny * Math.max(1, viewport.height)),
      };
    },
    [renderedBox, viewport.width, viewport.height],
  );

  // Convert browser viewport rect -> CSS pixel rect inside hostRef
  const viewportRectToCss = useCallback(
    (r: CoDesignRect) => {
      const vw = Math.max(1, viewport.width);
      const vh = Math.max(1, viewport.height);
      return {
        left: renderedBox.offsetX + (r.x / vw) * renderedBox.width,
        top: renderedBox.offsetY + (r.y / vh) * renderedBox.height,
        width: Math.max(4, (r.width / vw) * renderedBox.width),
        height: Math.max(4, (r.height / vh) * renderedBox.height),
      };
    },
    [renderedBox, viewport.width, viewport.height],
  );

  const viewportPointToCss = useCallback(
    (vx: number, vy: number) => {
      const vw = Math.max(1, viewport.width);
      const vh = Math.max(1, viewport.height);
      return {
        left: renderedBox.offsetX + (vx / vw) * renderedBox.width,
        top: renderedBox.offsetY + (vy / vh) * renderedBox.height,
      };
    },
    [renderedBox, viewport.width, viewport.height],
  );

  // ─── Tool 1: Pick & Hierarchy Stepper ─────────────────────────────────────────
  const runPickInspect = useCallback(
    async (x: number, y: number, steps: number) => {
      setBusy(true);
      try {
        const el = await adapter.inspect(x, y, steps);
        setPickPoint({ x, y });
        setParentSteps(el.depth ?? steps);
        if (el.found) {
          setPicked(el);
        } else {
          setPicked(null);
          showToast("No inspectable DOM element at that spot", "err");
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : "Inspect failed", "err");
      } finally {
        setBusy(false);
      }
    },
    [adapter, showToast],
  );

  const stepPickHierarchy = useCallback(
    (delta: number) => {
      if (!pickPoint || !picked) return;
      const maxSteps = picked.maxParentSteps ?? Math.max(0, (picked.ancestors?.length ?? 1) - 1);
      const next = Math.max(0, Math.min(maxSteps, parentSteps + delta));
      if (next === parentSteps) return;
      void runPickInspect(pickPoint.x, pickPoint.y, next);
    },
    [pickPoint, picked, parentSteps, runPickInspect],
  );

  const handlePickWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (activeTool !== "pick" || !pickPoint || !picked) return;
      if ((e.target as HTMLElement).closest("[data-codesign-ui='1']")) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelStepRef.current < 120) return;
      lastWheelStepRef.current = now;
      // Wheel up -> walk up to Parent (+1); Wheel down -> step down to Child (-1)
      stepPickHierarchy(e.deltaY < 0 ? 1 : -1);
    },
    [activeTool, pickPoint, picked, stepPickHierarchy],
  );

  const handleEmitPickChip = useCallback(() => {
    if (!picked || !picked.found) return;
    onAddFeedbackChip({
      kind: "pick",
      source: "browser",
      tabId,
      url: tabUrl,
      label: elementShortLabel(picked),
      selector: picked.selector,
      tag: picked.tag,
      rect: picked.rect,
      note: pickNote.trim() || undefined,
    });
    setPickNote("");
    showToast("Element added to Kiran's chat");
  }, [picked, tabId, tabUrl, pickNote, onAddFeedbackChip, showToast]);

  // ─── Tool 2: Pin #N Multi-Pin Queue ───────────────────────────────────────────
  const commitPin = useCallback(
    async (pinNumber: number, noteText: string) => {
      const target = pins.find((p) => p.number === pinNumber);
      if (!target || target.committed) return;

      let resolvedEl = target.element;
      if (!resolvedEl) {
        const pendingPromise = pinInspectPromisesRef.current.get(pinNumber);
        if (pendingPromise) {
          resolvedEl = await Promise.race([
            pendingPromise,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
          ]);
        }
      }

      const trimmedNote = noteText.trim();
      setPins((prev) =>
        prev.map((p) =>
          p.number === pinNumber
            ? { ...p, note: trimmedNote, committed: true, inspecting: false, element: resolvedEl ?? p.element }
            : p,
        ),
      );
      setEditingPinNumber((cur) => (cur === pinNumber ? null : cur));
      setPinDraftNote("");

      const fallbackRect: CoDesignRect = { x: target.vx, y: target.vy, width: 1, height: 1 };
      const labelCore = resolvedEl?.found
        ? elementShortLabel(resolvedEl)
        : `Pin (${target.vx}, ${target.vy})`;

      onAddFeedbackChip({
        kind: "pin",
        source: "browser",
        tabId,
        url: tabUrl,
        label: `#${pinNumber} · ${trimmedNote ? trimmedNote.slice(0, 36) : labelCore}`,
        selector: resolvedEl?.selector,
        tag: resolvedEl?.tag,
        rect: resolvedEl?.rect ?? fallbackRect,
        note: trimmedNote || (resolvedEl?.text ? `Pinned "${resolvedEl.text.slice(0, 80)}"` : undefined),
      });
      showToast(`Pin #${pinNumber} queued to chat`);
    },
    [pins, tabId, tabUrl, onAddFeedbackChip, showToast],
  );

  const dropPinAt = useCallback(
    async (vx: number, vy: number) => {
      // Auto-commit any currently open pin before dropping the next one
      if (editingPinNumber !== null) {
        void commitPin(editingPinNumber, pinDraftNote);
      }

      const nextNum = pins.length > 0 ? Math.max(...pins.map((p) => p.number)) + 1 : 1;
      const newPin: DroppedPin = {
        number: nextNum,
        vx,
        vy,
        note: "",
        committed: false,
        inspecting: true,
        element: null,
      };
      setPins((prev) => [...prev, newPin]);
      setEditingPinNumber(nextNum);
      setPinDraftNote("");

      const inspectPromise = adapter
        .inspect(vx, vy, 0)
        .then((el) => (el.found ? el : null))
        .catch(() => null);
      pinInspectPromisesRef.current.set(nextNum, inspectPromise);

      const inspected = await inspectPromise;
      setPins((prev) =>
        prev.map((p) => (p.number === nextNum ? { ...p, inspecting: false, element: inspected } : p)),
      );
    },
    [editingPinNumber, pinDraftNote, commitPin, pins, adapter],
  );

  // ─── Tool 3: Sketch Canvas Redraw & Export ────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || activeTool !== "sketch") return;
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const w = Math.max(1, Math.round(renderedBox.width));
    const h = Math.max(1, Math.round(renderedBox.height));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const s of strokes) {
      drawStrokeOnContext(ctx, s, w, h, 3);
    }
    if (activeStroke) {
      drawStrokeOnContext(ctx, activeStroke, w, h, 3);
    }
  }, [activeTool, strokes, activeStroke, renderedBox.width, renderedBox.height]);

  const handleAttachSketch = useCallback(async () => {
    if (strokes.length === 0) {
      showToast("Draw at least one stroke first", "err");
      return;
    }
    setSketchSaving(true);
    try {
      let baseImg: HTMLImageElement | null = getBaseImageElement?.() ?? null;
      if (!baseImg || !baseImg.complete || baseImg.naturalWidth === 0) {
        const captured = await adapter.captureBaseImage().catch(() => null);
        if (captured) {
          const dataSrc = captured.startsWith("data:")
            ? captured
            : captured.startsWith("iVBOR")
              ? `data:image/png;base64,${captured}`
              : `data:image/jpeg;base64,${captured}`;
          baseImg = await loadImageElement(dataSrc).catch(() => null);
        }
      }

      const srcW = baseImg?.naturalWidth || Math.max(640, viewport.width || 1280);
      const srcH = baseImg?.naturalHeight || Math.max(400, viewport.height || 800);
      const outW = Math.min(1600, srcW);
      const outH = Math.max(1, Math.round((outW / srcW) * srcH));

      const offscreen = document.createElement("canvas");
      offscreen.width = outW;
      offscreen.height = outH;
      const ctx = offscreen.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D unavailable");

      if (baseImg && baseImg.naturalWidth > 0) {
        ctx.drawImage(baseImg, 0, 0, outW, outH);
      } else {
        ctx.fillStyle = "#FAF7F1";
        ctx.fillRect(0, 0, outW, outH);
      }

      const strokeWidth = Math.max(3, Math.round((outW / Math.max(320, renderedBox.width)) * 3));
      for (const s of strokes) {
        drawStrokeOnContext(ctx, s, outW, outH, strokeWidth);
      }

      const dataUrl = offscreen.toDataURL("image/png");
      const saved = await api.saveAnnotationImage(dataUrl);
      if (!saved.ok) throw new Error("Failed to save sketch image");

      const note = sketchNote.trim();
      onAddFeedbackChip({
        kind: "sketch",
        source: "browser",
        tabId,
        url: tabUrl,
        label: note ? `Sketch: ${note.slice(0, 34)}` : `Redline Sketch (${strokes.length} stroke${strokes.length === 1 ? "" : "s"})`,
        note: note || `Freehand terracotta sketch (${strokes.length} stroke${strokes.length === 1 ? "" : "s"})`,
        imageRelPath: saved.relPath,
      });
      setStrokes([]);
      setSketchNote("");
      showToast("Sketch attached to chat");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to export sketch", "err");
    } finally {
      setSketchSaving(false);
    }
  }, [
    strokes,
    getBaseImageElement,
    adapter,
    viewport.width,
    viewport.height,
    renderedBox.width,
    sketchNote,
    tabId,
    tabUrl,
    onAddFeedbackChip,
    showToast,
  ]);

  // ─── Tool 5: Move Ghost Pointer Drag / Resize ─────────────────────────────────
  const handleGhostPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!ghostAction || !ghostTarget) return;
      e.preventDefault();
      const scaleX = Math.max(1, viewport.width) / Math.max(1, renderedBox.width);
      const scaleY = Math.max(1, viewport.height) / Math.max(1, renderedBox.height);
      const dx = Math.round((e.clientX - ghostAction.startClientX) * scaleX);
      const dy = Math.round((e.clientY - ghostAction.startClientY) * scaleY);
      const s = ghostAction.startRect;

      if (ghostAction.kind === "move") {
        setGhostTarget({
          x: Math.max(0, Math.min(Math.max(0, viewport.width - s.width), s.x + dx)),
          y: Math.max(0, Math.min(Math.max(0, viewport.height - s.height), s.y + dy)),
          width: s.width,
          height: s.height,
        });
      } else {
        setGhostTarget({
          x: s.x,
          y: s.y,
          width: Math.max(24, Math.min(viewport.width - s.x, s.width + dx)),
          height: Math.max(20, Math.min(viewport.height - s.y, s.height + dy)),
        });
      }
    },
    [ghostAction, ghostTarget, viewport.width, viewport.height, renderedBox.width, renderedBox.height],
  );

  const handleSendMoveGhost = useCallback(async () => {
    if (!ghostOrigin || !ghostTarget) return;
    setBusy(true);
    try {
      const res = await api.codesignMoveGhost({
        selector: ghostOrigin.selector,
        label: ghostOrigin.label,
        originRect: ghostOrigin.rect,
        targetRect: ghostTarget,
        viewport,
      });
      const summary = res.descriptor?.summary || `Move ${ghostOrigin.label}`;
      const toZone = res.descriptor?.toZone || "target";
      const fromZone = res.descriptor?.fromZone || "origin";
      onAddFeedbackChip({
        kind: "move_ghost",
        source: "browser",
        tabId,
        url: tabUrl,
        label: `Move ${ghostOrigin.label.slice(0, 26)} (${fromZone} → ${toZone})`,
        selector: ghostOrigin.selector,
        tag: ghostOrigin.tag,
        rect: ghostOrigin.rect,
        targetRect: ghostTarget,
        note: [summary, ghostNote.trim()].filter(Boolean).join(" — "),
      });
      setGhostNote("");
      showToast("Move intent sent to chat");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to build move intent", "err");
    } finally {
      setBusy(false);
    }
  }, [ghostOrigin, ghostTarget, viewport, tabId, tabUrl, ghostNote, onAddFeedbackChip, showToast]);

  // ─── Tool 6: Live Style Tweak ─────────────────────────────────────────────────
  const applyLiveTweakStyles = useCallback(
    (selector: string, patch: Record<string, string>) => {
      if (tweakThrottleRef.current) clearTimeout(tweakThrottleRef.current);
      tweakThrottleRef.current = setTimeout(() => {
        void adapter
          .stylePreview(selector, patch)
          .then((res) => {
            if (res.found) {
              setTweak((cur) =>
                cur && cur.selector === selector
                  ? { ...cur, styleDiff: { ...cur.styleDiff, ...res.styleDiff } }
                  : cur,
              );
            }
          })
          .catch(() => {});
      }, 45);
    },
    [adapter],
  );

  const handleTweakReset = useCallback(async () => {
    if (!tweak) return;
    setBusy(true);
    try {
      await adapter.styleReset(tweak.selector);
      setTweak((cur) =>
        cur
          ? {
              ...cur,
              fontSize: cur.initial.fontSize,
              padding: cur.initial.padding,
              borderRadius: cur.initial.borderRadius,
              gap: cur.initial.gap,
              accentColor: null,
              hidden: false,
              styleDiff: {},
            }
          : null,
      );
      showToast("Styles reset to original");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Reset failed", "err");
    } finally {
      setBusy(false);
    }
  }, [tweak, adapter, showToast]);

  const handleTweakApplyToChat = useCallback(() => {
    if (!tweak) return;
    const entries = Object.entries(tweak.styleDiff);
    if (entries.length === 0) {
      showToast("Adjust at least one slider or swatch first", "err");
      return;
    }
    onAddFeedbackChip({
      kind: "style_tweak",
      source: "browser",
      tabId,
      url: tabUrl,
      label: `Style <${tweak.tag}> (${entries.length} tweak${entries.length === 1 ? "" : "s"})`,
      selector: tweak.selector,
      tag: tweak.tag,
      rect: tweak.rect,
      styleDiff: tweak.styleDiff,
      note: entries.map(([k, v]) => `${k}: ${v.before} → ${v.after}`).join("; "),
    });
    showToast("Style delta added to chat");
  }, [tweak, tabId, tabUrl, onAddFeedbackChip, showToast]);

  // ─── Tool 7: Lock Element ─────────────────────────────────────────────────────
  const handleLockElementAt = useCallback(
    async (vx: number, vy: number) => {
      setBusy(true);
      try {
        const el = await adapter.inspect(vx, vy, 0);
        if (!el.found || !el.selector) {
          showToast("No element found to lock at that spot", "err");
          return;
        }
        const label = elementShortLabel(el);
        const urlPattern = deriveUrlPattern(tabUrl);
        const res = await api.codesignAddLock({ selector: el.selector, label, urlPattern });
        if (res.ok) {
          onLocksChanged(res.locks);
          onAddFeedbackChip({
            kind: "lock",
            source: "browser",
            tabId,
            url: tabUrl,
            label: `🔒 Locked: ${label}`,
            selector: el.selector,
            tag: el.tag,
            rect: el.rect,
            note: `Hard UI Lock on ${urlPattern} — DO NOT modify ${el.selector}`,
          });
          showToast(`Locked ${label}`);
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : "Failed to lock element", "err");
      } finally {
        setBusy(false);
      }
    },
    [adapter, tabUrl, tabId, onLocksChanged, onAddFeedbackChip, showToast],
  );

  const handleUnlock = useCallback(
    async (lockId: string) => {
      try {
        const res = await api.codesignDeleteLock(lockId);
        if (res.ok) {
          onLocksChanged(res.locks);
          showToast("Element unlocked");
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : "Failed to unlock", "err");
      }
    },
    [onLocksChanged, showToast],
  );

  // ─── Tool 8: Before / After Compare ───────────────────────────────────────────
  const handleCaptureBefore = useCallback(async () => {
    setBusy(true);
    try {
      await adapter.captureBefore(compareLabel.trim() || "Visual change");
      setBeforeCapturedAt(Date.now());
      showToast("Before snapshot captured!");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to capture Before", "err");
    } finally {
      setBusy(false);
    }
  }, [adapter, compareLabel, showToast]);

  const handleCaptureAfterAndCompare = useCallback(async () => {
    setBusy(true);
    try {
      const pair = await adapter.commitAfter(compareLabel.trim() || "Visual change");
      if (!pair) {
        showToast("Capture a Before snapshot first!", "err");
        return;
      }
      const list = await adapter.listBeforeAfter().catch(() => [pair]);
      setComparePairs(list);
      setBeforeCapturedAt(null);
      onOpenCompare(pair, list);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to capture After", "err");
    } finally {
      setBusy(false);
    }
  }, [adapter, compareLabel, onOpenCompare, showToast]);

  // ─── Main Interactive Surface Pointer Dispatch ────────────────────────────────
  const handleSurfacePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activeTool === "off" || activeTool === "compare") return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement).closest("[data-codesign-ui='1']")) return;

    const pt = clientToViewport(e.clientX, e.clientY);
    if (!pt) return;

    e.preventDefault();
    e.stopPropagation();

    if (activeTool === "pick") {
      void runPickInspect(pt.vx, pt.vy, 0);
      return;
    }

    if (activeTool === "pin") {
      void dropPinAt(pt.vx, pt.vy);
      return;
    }

    if (activeTool === "sketch") {
      e.currentTarget.setPointerCapture(e.pointerId);
      setActiveStroke({ mode: sketchMode, points: [{ x: pt.nx, y: pt.ny }] });
      return;
    }

    if (activeTool === "region") {
      e.currentTarget.setPointerCapture(e.pointerId);
      setRegionDrag({ x0: pt.vx, y0: pt.vy, x1: pt.vx, y1: pt.vy });
      return;
    }

    if (activeTool === "move_ghost") {
      setBusy(true);
      void adapter
        .inspect(pt.vx, pt.vy, 0)
        .then((el) => {
          if (!el.found || !el.rect) {
            showToast("Click directly on a UI element to pick it", "err");
            return;
          }
          const rect: CoDesignRect = {
            x: Math.max(0, Math.round(el.rect.x)),
            y: Math.max(0, Math.round(el.rect.y)),
            width: Math.max(24, Math.round(el.rect.width)),
            height: Math.max(20, Math.round(el.rect.height)),
          };
          setGhostOrigin({
            selector: el.selector || el.tag || "element",
            label: elementShortLabel(el),
            tag: el.tag || "div",
            rect,
          });
          setGhostTarget({ ...rect });
        })
        .catch((err) => showToast(err instanceof Error ? err.message : "Inspect failed", "err"))
        .finally(() => setBusy(false));
      return;
    }

    if (activeTool === "tweak") {
      setBusy(true);
      void adapter
        .inspect(pt.vx, pt.vy, 0)
        .then((el) => {
          if (!el.found || !el.selector) {
            showToast("No inspectable element at that spot", "err");
            return;
          }
          const cs = el.computedStyles ?? {};
          const fontSize = parsePx(cs.fontSize, 14, 10, 40);
          const padding = parsePx(cs.padding, 8, 0, 48);
          const borderRadius = parsePx(cs.borderRadius, 4, 0, 32);
          const gap = parsePx(cs.gap, 8, 0, 32);
          setTweak({
            selector: el.selector,
            tag: el.tag || "div",
            label: elementShortLabel(el),
            rect: el.rect,
            fontSize,
            padding,
            borderRadius,
            gap,
            colorTarget: "color",
            accentColor: null,
            hidden: cs.display === "none",
            initial: {
              fontSize,
              padding,
              borderRadius,
              gap,
              display: cs.display || "block",
            },
            styleDiff: {},
          });
        })
        .catch((err) => showToast(err instanceof Error ? err.message : "Inspect failed", "err"))
        .finally(() => setBusy(false));
      return;
    }

    if (activeTool === "lock") {
      void handleLockElementAt(pt.vx, pt.vy);
    }
  };

  const handleSurfacePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (ghostAction) {
      handleGhostPointerMove(e);
      return;
    }
    if (activeTool === "sketch" && activeStroke) {
      const pt = clientToViewport(e.clientX, e.clientY);
      if (!pt) return;
      setActiveStroke((prev) => {
        if (!prev) return null;
        if (prev.mode === "pen") {
          return { ...prev, points: [...prev.points, { x: pt.nx, y: pt.ny }] };
        }
        return { ...prev, points: [prev.points[0]!, { x: pt.nx, y: pt.ny }] };
      });
      return;
    }
    if (activeTool === "region" && regionDrag) {
      const pt = clientToViewport(e.clientX, e.clientY);
      if (!pt) return;
      setRegionDrag((prev) => (prev ? { ...prev, x1: pt.vx, y1: pt.vy } : null));
    }
  };

  const handleSurfacePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (ghostAction) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setGhostAction(null);
      return;
    }

    if (activeTool === "sketch" && activeStroke) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const completed = activeStroke;
      setActiveStroke(null);
      setStrokes((prev) => [...prev, completed]);
      return;
    }

    if (activeTool === "region" && regionDrag) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const d = regionDrag;
      setRegionDrag(null);
      const rect: CoDesignRect = {
        x: Math.min(d.x0, d.x1),
        y: Math.min(d.y0, d.y1),
        width: Math.abs(d.x1 - d.x0),
        height: Math.abs(d.y1 - d.y0),
      };
      if (rect.width < 12 || rect.height < 12) {
        showToast("Drag a larger rectangle to select a region", "err");
        return;
      }
      setBusy(true);
      try {
        const res = await adapter.captureRegion(rect);
        const count = res.elements.length;
        setLastCapturedRegion({ rect, count });
        const summaryNames = res.elements
          .slice(0, 8)
          .map((item) => {
            const label = (item.text || item.label || "").trim();
            return label ? `${item.tag} "${label.slice(0, 22)}"` : item.tag;
          })
          .join(", ");
        onAddFeedbackChip({
          kind: "region",
          source: "browser",
          tabId,
          url: tabUrl,
          label: `Region ${Math.round(rect.width)}×${Math.round(rect.height)} (${count} el)`,
          rect,
          imageRelPath: res.relPath,
          note: summaryNames ? `Controls inside bounds: ${summaryNames}` : "Selected UI region",
        });
        showToast(`Captured region (${count} interactive element${count === 1 ? "" : "s"})`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Region capture failed", "err");
      } finally {
        setBusy(false);
      }
    }
  };

  if (!enabled) return null;

  const isCapturingOverlay = activeTool !== "off" && activeTool !== "compare";
  const pickCssRect = picked?.found && picked.rect ? viewportRectToCss(picked.rect) : null;
  const ghostOriginCss = ghostOrigin ? viewportRectToCss(ghostOrigin.rect) : null;
  const ghostTargetCss = ghostTarget ? viewportRectToCss(ghostTarget) : null;
  const regionPreviewRect: CoDesignRect | null = regionDrag
    ? {
        x: Math.min(regionDrag.x0, regionDrag.x1),
        y: Math.min(regionDrag.y0, regionDrag.y1),
        width: Math.abs(regionDrag.x1 - regionDrag.x0),
        height: Math.abs(regionDrag.y1 - regionDrag.y0),
      }
    : null;
  const regionPreviewCss = regionPreviewRect ? viewportRectToCss(regionPreviewRect) : null;
  const lastRegionCss = lastCapturedRegion ? viewportRectToCss(lastCapturedRegion.rect) : null;

  const toolBannerText: Record<Exclude<CoDesignToolId, "off">, string> = {
    pick: "Click any element to inspect · Scroll wheel or ↑/↓ to walk Parent / Child",
    pin: "Click anywhere to drop numbered markers #1, #2, #3",
    sketch: "Draw directly on the canvas · Switch Pen / Arrow / Box below",
    region: "Click & drag a dashed marquee to capture region PNG + controls",
    move_ghost: ghostOrigin
      ? "Drag the terracotta ghost box or corner handle, then Send Move Intent"
      : "Step 1: Click any UI element to create a draggable layout ghost",
    tweak: tweak
      ? `Live previewing <${tweak.tag}> — sliders mutate Chromium in real time`
      : "Click any element to open live CSS preview sliders",
    lock: "Click any element to hard-lock it from agent edits",
    compare: "Capture Before & After snapshots to scrub a visual split compare",
  };

  return (
    <div
      ref={hostRef}
      onPointerDown={handleSurfacePointerDown}
      onPointerMove={handleSurfacePointerMove}
      onPointerUp={(e) => void handleSurfacePointerUp(e)}
      onWheel={handlePickWheel}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 30,
        pointerEvents: isCapturingOverlay ? "auto" : "none",
        cursor:
          activeTool === "sketch" || activeTool === "region" || activeTool === "pin"
            ? "crosshair"
            : activeTool === "pick" || activeTool === "tweak" || activeTool === "lock" || activeTool === "move_ghost"
              ? "pointer"
              : "default",
        userSelect: "none",
        touchAction: isCapturingOverlay ? "none" : "auto",
      }}
    >
      {/* SUBTLE TERRACOTTA FRAME BORDER WHEN AN INTERACTIVE TOOL IS ACTIVE */}
      {isCapturingOverlay && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            border: "2px dashed var(--agent-accent)",
            background: "rgba(217, 93, 36, 0.03)",
            pointerEvents: "none",
          }}
        />
      )}

      {/* TOP INSTRUCTION & QUICK ACTION HEADER FOR ACTIVE TOOL */}
      {activeTool !== "off" && (
        <div
          data-codesign-ui="1"
          style={{
            position: "absolute",
            top: 10,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 35,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "5px 11px",
            maxWidth: "calc(100% - 24px)",
            borderRadius: 999,
            background: "var(--bg-elevated)",
            border: "1.5px solid var(--border-strong)",
            boxShadow: "2px 2px 0 var(--border-strong)",
            fontSize: 11.5,
            fontWeight: 700,
            color: "var(--ink-primary)",
            pointerEvents: "auto",
            whiteSpace: "nowrap",
            overflowX: "auto",
          }}
        >
          <span style={{ color: "var(--agent-accent)", fontWeight: 900 }}>
            {CODESIGN_TOOLS.find((t) => t.id === activeTool)?.icon}{" "}
            {CODESIGN_TOOLS.find((t) => t.id === activeTool)?.label}
          </span>
          <span style={{ color: "var(--ink-secondary)", fontWeight: 600 }}>{toolBannerText[activeTool]}</span>
          {busy && (
            <span className="tabular" style={{ color: "var(--pigment-turmeric)", fontWeight: 800 }}>
              Working…
            </span>
          )}
          {activeTool === "pin" && pins.length > 0 && (
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "1px 7px", fontSize: 10.5 }}
              onClick={() => {
                setPins([]);
                setEditingPinNumber(null);
                setPinDraftNote("");
              }}
            >
              Clear Pins ({pins.length})
            </button>
          )}
        </div>
      )}

      {/* TRANSIENT TOAST FEEDBACK */}
      {toast && (
        <div
          data-codesign-ui="1"
          style={{
            position: "absolute",
            top: activeTool !== "off" ? 48 : 12,
            right: 12,
            zIndex: 42,
            padding: "5px 11px",
            borderRadius: 4,
            background: toast.tone === "err" ? "var(--pigment-vermilion)" : "var(--pigment-emerald)",
            color: "#FAF7F1",
            border: "1.5px solid #1A1715",
            boxShadow: "2px 2px 0 #1A1715",
            fontSize: 11.5,
            fontWeight: 800,
            pointerEvents: "none",
          }}
        >
          {toast.text}
        </div>
      )}

      {/* ─── TOOL 1: PICK BOUNDING BOX + HIERARCHY STEPPER CARD ─── */}
      {activeTool === "pick" && pickCssRect && picked && (
        <>
          <div
            style={{
              position: "absolute",
              left: pickCssRect.left,
              top: pickCssRect.top,
              width: pickCssRect.width,
              height: pickCssRect.height,
              border: "2px solid var(--agent-accent)",
              background: "rgba(217, 93, 36, 0.15)",
              borderRadius: 3,
              pointerEvents: "none",
              zIndex: 31,
            }}
          >
            <div
              className="tabular"
              style={{
                position: "absolute",
                top: -21,
                left: -2,
                padding: "1px 6px",
                borderRadius: "3px 3px 0 0",
                background: "var(--agent-accent)",
                color: "#FAF7F1",
                fontSize: 10,
                fontWeight: 800,
                whiteSpace: "nowrap",
              }}
            >
              &lt;{picked.tag}&gt; {picked.rect ? `${Math.round(picked.rect.width)}×${Math.round(picked.rect.height)}` : ""}
            </div>
          </div>

          <div
            data-codesign-ui="1"
            style={{
              position: "absolute",
              right: 14,
              bottom: hideFloatingBar ? 14 : 66,
              width: 320,
              maxWidth: "calc(100% - 28px)",
              zIndex: 38,
              background: "var(--bg-elevated)",
              border: "1.5px solid var(--border-strong)",
              borderRadius: 5,
              boxShadow: "3px 3px 0 var(--border-strong)",
              padding: 10,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              pointerEvents: "auto",
              fontSize: 11.5,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span
                  className="tabular"
                  style={{
                    padding: "1px 6px",
                    borderRadius: 3,
                    background: "var(--agent-accent)",
                    color: "#FAF7F1",
                    fontWeight: 800,
                    fontSize: 10.5,
                  }}
                >
                  &lt;{picked.tag || "el"}&gt;
                </span>
                <span
                  className="tabular"
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 10.5,
                    color: "var(--ink-secondary)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={picked.selector}
                >
                  {picked.selector}
                </span>
              </div>
              <button
                type="button"
                className="micro-action-btn"
                onClick={() => setPicked(null)}
                title="Clear selection"
              >
                ✕
              </button>
            </div>

            {picked.text && (
              <div
                style={{
                  fontSize: 11,
                  color: "var(--ink-secondary)",
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 3,
                  padding: "4px 7px",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={picked.text}
              >
                “{picked.text}”
              </div>
            )}

            {/* COMPUTED STYLES */}
            {picked.computedStyles && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {(["fontSize", "padding", "borderRadius", "color"] as const).map((key) => {
                  const val = picked.computedStyles?.[key];
                  if (!val) return null;
                  return (
                    <span
                      key={key}
                      className="tabular"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "2px 6px",
                        borderRadius: 3,
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {key === "color" && (
                        <span
                          style={{
                            width: 9,
                            height: 9,
                            borderRadius: 2,
                            background: val,
                            border: "1px solid var(--border-strong)",
                            display: "inline-block",
                          }}
                        />
                      )}
                      <span style={{ color: "var(--ink-muted)" }}>{key}:</span>
                      <span style={{ color: "var(--ink-primary)", fontWeight: 700 }}>{val}</span>
                    </span>
                  );
                })}
              </div>
            )}

            {/* HIERARCHY STEPPER (↑ Parent / ↓ Child + wheel hint) */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <button
                  type="button"
                  className="neev-btn"
                  style={{ padding: "3px 8px", fontSize: 11 }}
                  disabled={busy || parentSteps >= (picked.maxParentSteps ?? Math.max(0, (picked.ancestors?.length ?? 1) - 1))}
                  onClick={() => stepPickHierarchy(1)}
                  title="Walk up to parent element (or scroll wheel up)"
                >
                  ↑ Parent
                </button>
                <button
                  type="button"
                  className="neev-btn"
                  style={{ padding: "3px 8px", fontSize: 11 }}
                  disabled={busy || parentSteps <= 0}
                  onClick={() => stepPickHierarchy(-1)}
                  title="Walk down to child element (or scroll wheel down)"
                >
                  ↓ Child
                </button>
              </div>
              <span className="tabular" style={{ fontSize: 10, fontFamily: "var(--font-mono)", color: "var(--ink-muted)" }}>
                Level {parentSteps}/{picked.maxParentSteps ?? Math.max(0, (picked.ancestors?.length ?? 1) - 1)} · Wheel ⇅
              </span>
            </div>

            <div style={{ display: "flex", gap: 5 }}>
              <input
                type="text"
                className="neev-input"
                style={{ padding: "4px 7px", fontSize: 11.5 }}
                placeholder="Optional note for Kiran…"
                value={pickNote}
                onChange={(e) => setPickNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleEmitPickChip();
                  }
                }}
              />
              <button
                type="button"
                className="neev-btn neev-btn-accent"
                style={{ padding: "4px 10px", fontSize: 11 }}
                onClick={handleEmitPickChip}
              >
                + Add to Chat
              </button>
            </div>
          </div>
        </>
      )}

      {/* ─── TOOL 2: NUMBERED MULTI-PIN QUEUE (#1, #2, #3) ─── */}
      {pins.length > 0 && (activeTool === "pin" || activeTool === "off") && (
        <>
          {pins.map((pin) => {
            const pos = viewportPointToCss(pin.vx, pin.vy);
            const isEditing = editingPinNumber === pin.number;
            const flipLeft = pos.left > hostSize.width * 0.6;
            const flipUp = pos.top > hostSize.height * 0.72;
            return (
              <div
                key={pin.number}
                data-codesign-ui="1"
                style={{
                  position: "absolute",
                  left: pos.left,
                  top: pos.top,
                  transform: "translate(-50%, -50%)",
                  zIndex: isEditing ? 40 : 34,
                  pointerEvents: "auto",
                }}
              >
                <div
                  title={
                    [
                      `Pin #${pin.number}`,
                      pin.element?.selector,
                      pin.note,
                    ]
                      .filter(Boolean)
                      .join(" — ")
                  }
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: pin.committed ? "var(--agent-accent)" : "var(--pigment-turmeric)",
                    color: "#FAF7F1",
                    border: "1.5px solid #1A1715",
                    boxShadow: "2px 2px 0 #1A1715",
                    fontSize: 11,
                    fontWeight: 900,
                    whiteSpace: "nowrap",
                  }}
                >
                  <span>#{pin.number}</span>
                  {pin.note && (
                    <span style={{ fontWeight: 700, maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {pin.note}
                    </span>
                  )}
                  {pin.committed && <span style={{ fontSize: 9.5, opacity: 0.9 }}>✓</span>}
                </div>

                {isEditing && (
                  <div
                    style={{
                      position: "absolute",
                      [flipLeft ? "right" : "left"]: 0,
                      [flipUp ? "bottom" : "top"]: "calc(100% + 8px)",
                      width: 268,
                      padding: 8,
                      background: "var(--bg-elevated)",
                      border: "1.5px solid var(--border-strong)",
                      borderRadius: 5,
                      boxShadow: "3px 3px 0 var(--border-strong)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div
                      className="tabular"
                      style={{
                        fontSize: 10,
                        fontFamily: "var(--font-mono)",
                        color: "var(--ink-muted)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {pin.inspecting
                        ? "Inspecting element…"
                        : pin.element?.found
                          ? `${pin.element.tag} · ${pin.element.selector}`
                          : `Point (${pin.vx}, ${pin.vy})`}
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <input
                        autoFocus
                        type="text"
                        className="neev-input"
                        style={{ padding: "4px 7px", fontSize: 11.5 }}
                        placeholder="Micro-note (optional) · Enter"
                        value={pinDraftNote}
                        onChange={(e) => setPinDraftNote(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitPin(pin.number, pinDraftNote);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setPins((prev) => prev.filter((x) => x.number !== pin.number));
                            setEditingPinNumber(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        style={{ padding: "4px 8px", fontSize: 11 }}
                        onClick={() => void commitPin(pin.number, pinDraftNote)}
                      >
                        + Queue
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}

      {/* ─── TOOL 3: FREEHAND SKETCH CANVAS + CONTROLS ─── */}
      {activeTool === "sketch" && (
        <>
          <canvas
            ref={canvasRef}
            style={{
              position: "absolute",
              left: renderedBox.offsetX,
              top: renderedBox.offsetY,
              width: renderedBox.width,
              height: renderedBox.height,
              pointerEvents: "none",
              zIndex: 31,
            }}
          />

          <div
            data-codesign-ui="1"
            style={{
              position: "absolute",
              left: "50%",
              transform: "translateX(-50%)",
              bottom: hideFloatingBar ? 14 : 66,
              zIndex: 38,
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 10px",
              maxWidth: "calc(100% - 24px)",
              overflowX: "auto",
              background: "var(--bg-elevated)",
              border: "1.5px solid var(--border-strong)",
              borderRadius: 6,
              boxShadow: "3px 3px 0 var(--border-strong)",
              pointerEvents: "auto",
            }}
          >
            <div className="segmented" style={{ flexShrink: 0 }}>
              {(
                [
                  { id: "pen", label: "✏️ Pen" },
                  { id: "arrow", label: "↗ Arrow" },
                  { id: "box", label: "▭ Box" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={sketchMode === m.id ? "active" : ""}
                  onClick={() => setSketchMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 8px", fontSize: 11 }}
              disabled={strokes.length === 0 || sketchSaving}
              onClick={() => setStrokes((prev) => prev.slice(0, -1))}
            >
              ↶ Undo Stroke
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 8px", fontSize: 11 }}
              disabled={strokes.length === 0 || sketchSaving}
              onClick={() => setStrokes([])}
            >
              Clear
            </button>

            <input
              type="text"
              className="neev-input"
              style={{ width: 150, padding: "4px 7px", fontSize: 11.5 }}
              placeholder="Optional sketch note…"
              value={sketchNote}
              onChange={(e) => setSketchNote(e.target.value)}
            />

            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "4px 10px", fontSize: 11 }}
              disabled={strokes.length === 0 || sketchSaving}
              onClick={() => void handleAttachSketch()}
            >
              {sketchSaving ? "Saving…" : `Attach Sketch to Chat (${strokes.length})`}
            </button>
          </div>
        </>
      )}

      {/* ─── TOOL 4: REGION MARQUEE PREVIEW ─── */}
      {activeTool === "region" && regionPreviewCss && regionPreviewRect && (
        <div
          style={{
            position: "absolute",
            left: regionPreviewCss.left,
            top: regionPreviewCss.top,
            width: regionPreviewCss.width,
            height: regionPreviewCss.height,
            border: "2px dashed var(--agent-accent)",
            background: "rgba(217, 93, 36, 0.16)",
            borderRadius: 3,
            pointerEvents: "none",
            zIndex: 32,
          }}
        >
          <span
            className="tabular"
            style={{
              position: "absolute",
              bottom: -22,
              right: 0,
              padding: "1px 6px",
              borderRadius: 3,
              background: "var(--agent-accent)",
              color: "#FAF7F1",
              fontSize: 10,
              fontWeight: 800,
              whiteSpace: "nowrap",
            }}
          >
            {Math.round(regionPreviewRect.width)} × {Math.round(regionPreviewRect.height)} px
          </span>
        </div>
      )}

      {activeTool === "region" && !regionPreviewCss && lastRegionCss && lastCapturedRegion && (
        <div
          style={{
            position: "absolute",
            left: lastRegionCss.left,
            top: lastRegionCss.top,
            width: lastRegionCss.width,
            height: lastRegionCss.height,
            border: "2px solid var(--pigment-emerald)",
            background: "rgba(30, 122, 86, 0.1)",
            borderRadius: 3,
            pointerEvents: "none",
            zIndex: 31,
          }}
        >
          <span
            className="tabular"
            style={{
              position: "absolute",
              top: -21,
              left: 0,
              padding: "1px 7px",
              borderRadius: 3,
              background: "var(--pigment-emerald)",
              color: "#FAF7F1",
              fontSize: 10,
              fontWeight: 800,
              whiteSpace: "nowrap",
            }}
          >
            ✓ Region queued · {lastCapturedRegion.count} control{lastCapturedRegion.count === 1 ? "" : "s"}
          </span>
        </div>
      )}

      {/* ─── TOOL 5: MOVE GHOST BOX + ORIGIN + VECTOR ARROW ─── */}
      {activeTool === "move_ghost" && ghostOrigin && ghostOriginCss && ghostTarget && ghostTargetCss && (
        <>
          {/* Origin outline */}
          <div
            style={{
              position: "absolute",
              left: ghostOriginCss.left,
              top: ghostOriginCss.top,
              width: ghostOriginCss.width,
              height: ghostOriginCss.height,
              border: "1.5px dashed var(--ink-muted)",
              background: "rgba(26, 23, 21, 0.08)",
              borderRadius: 3,
              pointerEvents: "none",
              zIndex: 31,
            }}
          >
            <span
              className="tabular"
              style={{
                position: "absolute",
                top: -18,
                left: 0,
                padding: "0 5px",
                borderRadius: 2,
                background: "rgba(26, 23, 21, 0.8)",
                color: "#FAF7F1",
                fontSize: 9.5,
                fontWeight: 800,
              }}
            >
              ORIGIN
            </span>
          </div>

          {/* Vector displacement arrow */}
          <svg
            width={hostSize.width}
            height={hostSize.height}
            style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 32 }}
          >
            <defs>
              <marker
                id="neev-ghost-arrow"
                markerWidth="8"
                markerHeight="8"
                refX="6"
                refY="4"
                orient="auto"
              >
                <path d="M0,1 L7,4 L0,7 Z" fill="#D95D24" />
              </marker>
            </defs>
            <line
              x1={ghostOriginCss.left + ghostOriginCss.width / 2}
              y1={ghostOriginCss.top + ghostOriginCss.height / 2}
              x2={ghostTargetCss.left + ghostTargetCss.width / 2}
              y2={ghostTargetCss.top + ghostTargetCss.height / 2}
              stroke="#D95D24"
              strokeWidth="2"
              strokeDasharray="5 4"
              markerEnd="url(#neev-ghost-arrow)"
            />
          </svg>

          {/* Draggable & Resizable Terracotta Ghost Box */}
          <div
            data-codesign-ui="1"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).dataset.resizeHandle === "1") return;
              e.preventDefault();
              e.stopPropagation();
              hostRef.current?.setPointerCapture(e.pointerId);
              setGhostAction({
                kind: "move",
                startClientX: e.clientX,
                startClientY: e.clientY,
                startRect: { ...ghostTarget },
              });
            }}
            style={{
              position: "absolute",
              left: ghostTargetCss.left,
              top: ghostTargetCss.top,
              width: ghostTargetCss.width,
              height: ghostTargetCss.height,
              border: "2px solid #D95D24",
              background: "rgba(217, 93, 36, 0.24)",
              borderRadius: 4,
              boxShadow: "0 4px 16px rgba(217, 93, 36, 0.28)",
              cursor: ghostAction?.kind === "move" ? "grabbing" : "grab",
              zIndex: 35,
              pointerEvents: "auto",
            }}
          >
            <div
              className="tabular"
              style={{
                position: "absolute",
                top: -22,
                left: 0,
                padding: "1px 7px",
                borderRadius: 3,
                background: "#D95D24",
                color: "#FAF7F1",
                border: "1px solid #1A1715",
                fontSize: 10,
                fontWeight: 800,
                whiteSpace: "nowrap",
                pointerEvents: "none",
              }}
            >
              👻 {ghostOrigin.label.slice(0, 22)} · Δ({ghostTarget.x - ghostOrigin.rect.x >= 0 ? "+" : ""}
              {Math.round(ghostTarget.x - ghostOrigin.rect.x)},{" "}
              {ghostTarget.y - ghostOrigin.rect.y >= 0 ? "+" : ""}
              {Math.round(ghostTarget.y - ghostOrigin.rect.y)}) · {Math.round(ghostTarget.width)}×
              {Math.round(ghostTarget.height)}
            </div>

            {/* Bottom-right Resize Handle */}
            <div
              data-resize-handle="1"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                hostRef.current?.setPointerCapture(e.pointerId);
                setGhostAction({
                  kind: "resize",
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  startRect: { ...ghostTarget },
                });
              }}
              title="Drag to resize ghost box"
              style={{
                position: "absolute",
                right: -6,
                bottom: -6,
                width: 14,
                height: 14,
                borderRadius: 3,
                background: "#D95D24",
                border: "1.5px solid #1A1715",
                cursor: "nwse-resize",
              }}
            />
          </div>

          {/* Floating Send Move Intent bar */}
          <div
            data-codesign-ui="1"
            style={{
              position: "absolute",
              left: "50%",
              transform: "translateX(-50%)",
              bottom: hideFloatingBar ? 14 : 66,
              zIndex: 38,
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 10px",
              background: "var(--bg-elevated)",
              border: "1.5px solid var(--border-strong)",
              borderRadius: 6,
              boxShadow: "3px 3px 0 var(--border-strong)",
              pointerEvents: "auto",
            }}
          >
            <input
              type="text"
              className="neev-input"
              style={{ width: 170, padding: "4px 7px", fontSize: 11.5 }}
              placeholder="Optional layout note…"
              value={ghostNote}
              onChange={(e) => setGhostNote(e.target.value)}
            />
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 8px", fontSize: 11 }}
              onClick={() => setGhostTarget({ ...ghostOrigin.rect })}
            >
              Reset
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 8px", fontSize: 11 }}
              onClick={() => {
                setGhostOrigin(null);
                setGhostTarget(null);
              }}
            >
              Pick Other
            </button>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "4px 10px", fontSize: 11 }}
              disabled={busy}
              onClick={() => void handleSendMoveGhost()}
            >
              Send Move Intent
            </button>
          </div>
        </>
      )}

      {/* ─── TOOL 6: LIVE STYLE TWEAK SLIDER POPOVER ─── */}
      {activeTool === "tweak" && tweak && (
        <div
          data-codesign-ui="1"
          style={{
            position: "absolute",
            right: 14,
            bottom: hideFloatingBar ? 14 : 66,
            width: 296,
            maxWidth: "calc(100% - 28px)",
            zIndex: 39,
            background: "var(--bg-elevated)",
            border: "1.5px solid var(--border-strong)",
            borderRadius: 6,
            boxShadow: "3px 3px 0 var(--border-strong)",
            padding: 11,
            display: "flex",
            flexDirection: "column",
            gap: 9,
            pointerEvents: "auto",
            fontSize: 11.5,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
              <span style={{ fontWeight: 900, color: "var(--agent-accent)" }}>🎛️ Tweak</span>
              <span
                className="tabular"
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 10.5,
                  color: "var(--ink-secondary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={tweak.selector}
              >
                {tweak.label}
              </span>
            </div>
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => setTweak(null)}
              title="Pick another element"
            >
              ✕
            </button>
          </div>

          {/* SLIDERS */}
          {(
            [
              { key: "fontSize", label: "Font Size", min: 10, max: 40, val: tweak.fontSize },
              { key: "padding", label: "Padding", min: 0, max: 48, val: tweak.padding },
              { key: "borderRadius", label: "Radius", min: 0, max: 32, val: tweak.borderRadius },
              { key: "gap", label: "Gap", min: 0, max: 32, val: tweak.gap },
            ] as const
          ).map((row) => (
            <label key={row.key} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11 }}>
                <span style={{ fontWeight: 700, color: "var(--ink-secondary)" }}>{row.label}</span>
                <span className="tabular" style={{ fontFamily: "var(--font-mono)", fontWeight: 800 }}>
                  {row.val}px
                </span>
              </div>
              <input
                type="range"
                min={row.min}
                max={row.max}
                value={row.val}
                style={{ accentColor: "var(--agent-accent)", cursor: "pointer" }}
                onChange={(e) => {
                  const nextVal = Number(e.target.value);
                  setTweak((cur) => (cur ? { ...cur, [row.key]: nextVal } : null));
                  applyLiveTweakStyles(tweak.selector, { [row.key]: `${nextVal}px` });
                }}
              />
            </label>
          ))}

          {/* ACCENT COLOR SWATCHES */}
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-secondary)" }}>Accent Swatches</span>
              <div className="segmented">
                <button
                  type="button"
                  style={{ padding: "1px 6px", fontSize: 9.5 }}
                  className={tweak.colorTarget === "color" ? "active" : ""}
                  onClick={() => setTweak((cur) => (cur ? { ...cur, colorTarget: "color" } : null))}
                >
                  Text
                </button>
                <button
                  type="button"
                  style={{ padding: "1px 6px", fontSize: 9.5 }}
                  className={tweak.colorTarget === "backgroundColor" ? "active" : ""}
                  onClick={() => setTweak((cur) => (cur ? { ...cur, colorTarget: "backgroundColor" } : null))}
                >
                  Fill
                </button>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {ACCENT_SWATCHES.map((sw) => {
                const selected = tweak.accentColor === sw.hex;
                return (
                  <button
                    key={sw.hex}
                    type="button"
                    title={`${sw.name} (${sw.hex})`}
                    onClick={() => {
                      setTweak((cur) => (cur ? { ...cur, accentColor: sw.hex } : null));
                      applyLiveTweakStyles(tweak.selector, { [tweak.colorTarget]: sw.hex });
                    }}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 4,
                      background: sw.hex,
                      border: selected ? "2.5px solid var(--agent-accent)" : "1.5px solid var(--border-strong)",
                      boxShadow: selected ? "0 0 0 2px var(--bg-elevated)" : "none",
                      cursor: "pointer",
                      padding: 0,
                    }}
                  />
                );
              })}
            </div>
          </div>

          {/* HIDE ELEMENT TOGGLE */}
          <label
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "5px 8px",
              borderRadius: 4,
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              cursor: "pointer",
            }}
          >
            <span style={{ fontWeight: 700, fontSize: 11.5 }}>Hide Element</span>
            <input
              type="checkbox"
              checked={tweak.hidden}
              style={{ accentColor: "var(--agent-accent)", width: 15, height: 15 }}
              onChange={(e) => {
                const hide = e.target.checked;
                setTweak((cur) => (cur ? { ...cur, hidden: hide } : null));
                applyLiveTweakStyles(tweak.selector, {
                  display: hide ? "none" : tweak.initial.display || "block",
                });
              }}
            />
          </label>

          {/* LIVE DIFF PREVIEW */}
          {Object.keys(tweak.styleDiff).length > 0 && (
            <div
              className="tabular"
              style={{
                padding: "5px 7px",
                borderRadius: 4,
                background: "var(--bg-inset)",
                border: "1px solid var(--border-subtle)",
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                maxHeight: 68,
                overflowY: "auto",
                color: "var(--ink-secondary)",
              }}
            >
              {Object.entries(tweak.styleDiff).map(([prop, diff]) => (
                <div key={prop}>
                  <strong style={{ color: "var(--ink-primary)" }}>{prop}</strong>: {diff.before || "auto"} →{" "}
                  <span style={{ color: "var(--agent-accent)", fontWeight: 700 }}>{diff.after}</span>
                </div>
              ))}
            </div>
          )}

          {/* ACTIONS */}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 10px", fontSize: 11 }}
              disabled={busy}
              onClick={() => void handleTweakReset()}
            >
              Reset
            </button>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ flex: 1, padding: "4px 10px", fontSize: 11 }}
              disabled={Object.keys(tweak.styleDiff).length === 0}
              onClick={handleTweakApplyToChat}
            >
              Apply Delta to Chat
            </button>
          </div>
        </div>
      )}

      {/* ─── TOOL 7: LOCKED ELEMENTS POPOVER ─── */}
      {activeTool === "lock" && (
        <div
          data-codesign-ui="1"
          style={{
            position: "absolute",
            right: 14,
            bottom: hideFloatingBar ? 14 : 66,
            width: 310,
            maxWidth: "calc(100% - 28px)",
            maxHeight: 240,
            zIndex: 38,
            background: "var(--bg-elevated)",
            border: "1.5px solid var(--border-strong)",
            borderRadius: 6,
            boxShadow: "3px 3px 0 var(--border-strong)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            pointerEvents: "auto",
          }}
        >
          <div
            style={{
              padding: "7px 10px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "var(--bg-surface)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 11.5,
              fontWeight: 800,
            }}
          >
            <span>🔒 Hard UI Locks ({lockedElements.length})</span>
            <span style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 600 }}>Click page to lock</span>
          </div>
          <div style={{ overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {lockedElements.length === 0 ? (
              <div style={{ fontSize: 11, color: "var(--ink-muted)", padding: "6px 2px" }}>
                No elements locked yet. Click any section or control on the page to protect it from Kiran’s edits.
              </div>
            ) : (
              lockedElements.map((lock) => (
                <div
                  key={lock.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "5px 8px",
                    borderRadius: 4,
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: "var(--ink-primary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={lock.label}
                    >
                      🔒 {lock.label}
                    </div>
                    <div
                      className="tabular"
                      style={{
                        fontSize: 10,
                        fontFamily: "var(--font-mono)",
                        color: "var(--ink-muted)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={`${lock.selector} · ${lock.urlPattern}`}
                    >
                      {lock.selector}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{
                      border: "1px solid var(--border-subtle)",
                      padding: "2px 7px",
                      fontSize: 10.5,
                      color: "var(--pigment-vermilion)",
                    }}
                    onClick={() => void handleUnlock(lock.id)}
                  >
                    Unlock
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ─── TOOL 8: BEFORE / AFTER COMPARE POPOVER ─── */}
      {activeTool === "compare" && (
        <div
          data-codesign-ui="1"
          style={{
            position: "absolute",
            left: "50%",
            transform: "translateX(-50%)",
            bottom: hideFloatingBar ? 14 : 66,
            width: 340,
            maxWidth: "calc(100% - 24px)",
            zIndex: 39,
            background: "var(--bg-elevated)",
            border: "1.5px solid var(--border-strong)",
            borderRadius: 6,
            boxShadow: "3px 3px 0 var(--border-strong)",
            padding: 11,
            display: "flex",
            flexDirection: "column",
            gap: 8,
            pointerEvents: "auto",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12, fontWeight: 800 }}>⚖️ Before / After Visual Compare</span>
            <button type="button" className="micro-action-btn" onClick={() => onSelectTool("off")}>
              ✕
            </button>
          </div>

          <input
            type="text"
            className="neev-input"
            style={{ padding: "5px 8px", fontSize: 11.5 }}
            placeholder="Label this visual change (optional)…"
            value={compareLabel}
            onChange={(e) => setCompareLabel(e.target.value)}
          />

          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="neev-btn"
              style={{ flex: 1, padding: "5px 8px", fontSize: 11 }}
              disabled={busy}
              onClick={() => void handleCaptureBefore()}
            >
              📸 Capture Before
            </button>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ flex: 1, padding: "5px 8px", fontSize: 11 }}
              disabled={busy}
              onClick={() => void handleCaptureAfterAndCompare()}
            >
              ✨ Capture After &amp; Compare
            </button>
          </div>

          {beforeCapturedAt && (
            <div
              className="tabular"
              style={{
                fontSize: 10.5,
                fontFamily: "var(--font-mono)",
                color: "var(--pigment-emerald)",
                fontWeight: 700,
              }}
            >
              ✓ Before snapshot staged at {new Date(beforeCapturedAt).toLocaleTimeString()} — make edits, then click Capture After!
            </div>
          )}

          {comparePairs.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, borderTop: "1px solid var(--border-subtle)", paddingTop: 6 }}>
              <span style={{ fontSize: 10, fontWeight: 800, color: "var(--ink-muted)", letterSpacing: "0.05em" }}>
                SAVED COMPARISONS ({comparePairs.length})
              </span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {comparePairs.slice(-4).reverse().map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="micro-action-btn"
                    style={{
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-surface)",
                      padding: "2px 7px",
                      fontSize: 10.5,
                    }}
                    onClick={() => onOpenCompare(p, comparePairs)}
                  >
                    ⚖️ {p.label || "Snapshot"}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── FLOATING BOTTOM 8-TOOL PILL BAR ─── */}
      {!hideFloatingBar && (
        <CoDesignPillBar
          activeTool={activeTool}
          onSelectTool={onSelectTool}
          onClose={onClose}
          lockedCount={lockedElements.length}
          pinCount={pins.length}
        />
      )}
    </div>
  );
}
