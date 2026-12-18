import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BrowserAgentAction, LockedUiElement, TvashterStatus, UiFeedbackChip } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import {
  api,
  type BeforeAfterPairPayload,
  type BrowserFramePayload,
  type BrowserStatusPayload,
  type CustomAppManifestPayload,
  type InspectedHierarchyPayload,
} from "../api.ts";
import { BeforeAfterCompare } from "./BeforeAfterCompare.tsx";
import {
  CoDesignPillBar,
  CoDesignToolbar,
  type CoDesignAdapter,
  type CoDesignRect,
  type CoDesignToolId,
} from "./CoDesignToolbar.tsx";

export interface UnifiedBrowserStageProps {
  visible: boolean;
  browser: BrowserStatusPayload;
  tvashter?: TvashterStatus;
  customApps: CustomAppManifestPayload[];
  pendingUrl: { id: number; url: string; tabId?: string; handoffToUser?: boolean; reason?: string } | null;
  lastAgentAction: BrowserAgentAction | null;
  lockedElements: LockedUiElement[];
  suspendedForOverlay: boolean;
  eyeSync: boolean;
  onToggleEyeSync: () => void;
  onHide: () => void;
  onToggleMaximize: () => void;
  isMaximized: boolean;
  onAddFeedbackChip: (chip: Omit<UiFeedbackChip, "id" | "badge" | "createdAt">) => void;
  onLocksChanged: (locks: LockedUiElement[]) => void;
  onRefresh: () => void;
  onOpenTvashter: () => void;
  onTabCountChange?: (count: number) => void;
}

// ─── Electron Native WebContentsView Bridge Types (mirrors packages/desktop/src/preload.ts) ───
interface StageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface StageTabInfo {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  active: boolean;
  webContentsId: number;
}

interface StageStatePayload {
  tabs: StageTabInfo[];
  activeTabId: string | null;
  visible: boolean;
  suspended: boolean;
}

interface StageCaptureResult {
  tabId: string;
  pngBase64: string;
  dataUrl: string;
  width: number;
  height: number;
}

interface NeevBrowserStageBridge {
  openTab(url?: string): Promise<StageTabInfo>;
  selectTab(id: string): Promise<StageTabInfo | null>;
  closeTab(id: string): Promise<StageTabInfo[]>;
  navigate(id: string, url: string): Promise<StageTabInfo | null>;
  back(id?: string): Promise<boolean>;
  forward(id?: string): Promise<boolean>;
  reload(id?: string): Promise<boolean>;
  listTabs(): Promise<StageTabInfo[]>;
  show(bounds: StageBounds): Promise<{ ok: boolean }>;
  hide(): Promise<{ ok: boolean }>;
  setBounds(bounds: StageBounds): Promise<{ ok: boolean }>;
  setSuspended(suspended: boolean): Promise<{ ok: boolean }>;
  capturePage(rect?: StageBounds, tabId?: string): Promise<StageCaptureResult | null>;
  evalCoDesign<T = unknown>(action: string, payload?: Record<string, unknown>): Promise<T>;
  onTabsChanged(listener: (state: StageStatePayload) => void): () => void;
  onChip(listener: (chip: Record<string, unknown>) => void): () => void;
}

function getNativeBrowserStage(): NeevBrowserStageBridge | null {
  if (typeof window === "undefined") return null;
  const desktop = (window as unknown as { neevDesktop?: { browserStage?: NeevBrowserStageBridge } }).neevDesktop;
  return desktop?.browserStage ?? null;
}

// ─── Unified Tab & Browser CLI Helper Types ───────────────────────────────────────────────────
interface LocalIframeTab {
  id: string;
  url: string;
  title: string;
  driver: "agent" | "user";
  private: boolean;
  history: string[];
  historyIndex: number;
  reloadKey: number;
}

interface UnifiedTabView {
  id: string;
  url: string;
  title: string;
  active: boolean;
  source: "native" | "cdp" | "local";
  driver: "agent" | "user";
  private: boolean;
  loading?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
}

interface BrowserNetEntry {
  method?: string;
  status?: number | string;
  url?: string;
  type?: string;
  durationMs?: number;
}

interface BrowserCmdResponse {
  ok?: boolean;
  text?: string;
  error?: string;
  path?: string;
  imagePath?: string;
  filePath?: string;
  entries?: BrowserNetEntry[];
  requests?: BrowserNetEntry[];
  data?: {
    path?: string;
    imagePath?: string;
    filePath?: string;
    entries?: BrowserNetEntry[];
    requests?: BrowserNetEntry[];
  };
}

const SPECIAL_KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

const QUICK_LAUNCH_SITES: { label: string; url: string; icon: string }[] = [
  { label: "GitHub", url: "https://github.com", icon: "🐙" },
  { label: "Gmail", url: "https://mail.google.com", icon: "✉️" },
  { label: "Calendar", url: "https://calendar.google.com", icon: "📅" },
  { label: "Linear", url: "https://linear.app", icon: "📐" },
];

async function postBrowserCmd(
  verb: string,
  args: Record<string, unknown> = {},
  tabId?: string,
): Promise<BrowserCmdResponse> {
  const res = await fetch("/api/browser/cmd", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verb, args, ...(tabId ? { tabId } : {}) }),
  });
  const data = (await res.json().catch(() => ({}))) as BrowserCmdResponse;
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || data.text || `Browser command "${verb}" failed (${res.status})`);
  }
  return data;
}

function extractScreenshotPath(res: BrowserCmdResponse): string | null {
  const direct =
    res.path ||
    res.imagePath ||
    res.filePath ||
    res.data?.path ||
    res.data?.imagePath ||
    res.data?.filePath;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  if (typeof res.text === "string") {
    const match = res.text.match(/(\/[^\s"'`<>]+\.(?:png|jpe?g|webp))/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

function statusCodeColor(code: number | string | undefined): string {
  const n = typeof code === "number" ? code : Number(code);
  if (!Number.isFinite(n)) return "var(--ink-muted)";
  if (n >= 500) return "var(--pigment-vermilion)";
  if (n >= 400) return "var(--pigment-turmeric)";
  if (n >= 300) return "var(--ink-secondary)";
  if (n >= 200) return "var(--pigment-emerald)";
  return "var(--ink-muted)";
}

function normalizeAddressInput(raw: string): string {
  const s = raw.trim();
  if (!s) return "https://www.google.com";
  if (s.startsWith("/view/") || s.startsWith("/app/")) return s;
  if (/^(https?|about|file):\/\//i.test(s) || s === "about:blank") return s;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$|\?|#)/i.test(s) && !s.includes(" ")) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

function resolveAbsoluteUrl(url: string): string {
  if (url.startsWith("/")) {
    return `${window.location.origin}${url}`;
  }
  return url;
}

function isTvashterUrl(url: string, tvashter?: TvashterStatus): boolean {
  const trimmed = (url || "").trim();
  if (!trimmed) return false;
  if (tvashter?.url && trimmed.startsWith(tvashter.url)) return true;
  if (tvashter?.embedUrl && trimmed.startsWith(tvashter.embedUrl)) return true;
  const port = tvashter?.port || 7421;
  return new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${port}(\\/|$|\\?)`, "i").test(trimmed);
}

function isLocalFileViewerUrl(url: string): boolean {
  const trimmed = (url || "").trim();
  if (trimmed.startsWith("/view/")) return true;
  try {
    const u = new URL(trimmed);
    return (
      (u.origin === window.location.origin || /^https?:\/\/(127\.0\.0\.1|localhost):4747$/i.test(u.origin)) &&
      u.pathname.startsWith("/view/")
    );
  } catch {
    return false;
  }
}

function isLocalCustomAppUrl(url: string): boolean {
  const trimmed = (url || "").trim();
  if (trimmed.startsWith("/app/")) return true;
  try {
    const u = new URL(trimmed);
    return (
      (u.origin === window.location.origin || /^https?:\/\/(127\.0\.0\.1|localhost):4747$/i.test(u.origin)) &&
      u.pathname.startsWith("/app/")
    );
  } catch {
    return false;
  }
}

function isLocalIframeEligible(url: string, tvashter?: TvashterStatus): boolean {
  return isLocalFileViewerUrl(url) || isLocalCustomAppUrl(url) || isTvashterUrl(url, tvashter);
}

function tabIconForUrl(url: string, tvashter?: TvashterStatus): string {
  if (isTvashterUrl(url, tvashter)) return "🧊";
  if (isLocalCustomAppUrl(url)) return "⚡";
  if (isLocalFileViewerUrl(url)) return "📄";
  return "🌐";
}

function friendlyTitleForUrl(url: string, customApps: CustomAppManifestPayload[], tvashter?: TvashterStatus): string {
  if (isTvashterUrl(url, tvashter)) {
    return tvashter?.activeProject ? `Tvashter · ${tvashter.activeProject}` : "Tvashter 3D Studio";
  }
  const appMatch = /\/app\/([^/?#]+)/.exec(url);
  if (appMatch?.[1]) {
    const id = decodeURIComponent(appMatch[1]);
    const found = customApps.find((a) => a.id === id);
    return found ? found.name : id;
  }
  const viewMatch = /\/view\/(.+)$/.exec(url.split("?")[0] ?? url);
  if (viewMatch?.[1]) {
    const parts = decodeURIComponent(viewMatch[1]).split("/").filter(Boolean);
    return parts[parts.length - 1] ?? "File Viewer";
  }
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") || url;
  } catch {
    return url || "New Tab";
  }
}

// ─── Same-Origin Iframe Direct DOM Co-Design Helpers ──────────────────────────────────────────
function buildUniqueSelectorInDoc(doc: Document, el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (tag === "html" || tag === "body") return tag;
  const cssEsc = (s: string) =>
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(s)
      : s.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
  const isUnique = (sel: string) => {
    try {
      return doc.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  if (el.id) {
    const byId = `#${cssEsc(el.id)}`;
    if (isUnique(byId)) return byId;
  }
  const parts: string[] = [];
  let cur: Element | null = el;
  let steps = 0;
  while (cur && cur.tagName.toLowerCase() !== "html" && steps < 6) {
    const t = cur.tagName.toLowerCase();
    let seg = t;
    if (cur.id) {
      const byId = `#${cssEsc(cur.id)}`;
      if (isUnique(byId)) {
        parts.unshift(byId);
        return parts.join(" > ");
      }
    }
    if (typeof cur.className === "string" && cur.className.trim()) {
      const cls = cur.className
        .trim()
        .split(/\s+/)
        .filter((c) => c && !c.includes(":") && c.length <= 36)
        .slice(0, 2);
      if (cls.length > 0) seg += `.${cls.map(cssEsc).join(".")}`;
    }
    const parent: HTMLElement | null = cur.parentElement;
    if (parent) {
      let same = 0;
      let idx = 0;
      for (const ch of Array.from(parent.children)) {
        if (ch.tagName === cur.tagName) {
          same++;
          if (ch === cur) idx = same;
        }
      }
      if (same > 1 && idx > 0) seg += `:nth-of-type(${idx})`;
    }
    parts.unshift(seg);
    const joined = parts.join(" > ");
    if (isUnique(joined)) return joined;
    cur = cur.parentElement;
    steps++;
  }
  return parts.join(" > ");
}

function inspectSameOriginDocument(
  doc: Document,
  x: number,
  y: number,
  parentSteps = 0,
): InspectedHierarchyPayload {
  const win = doc.defaultView;
  const list =
    typeof doc.elementsFromPoint === "function"
      ? Array.from(doc.elementsFromPoint(x, y))
      : doc.elementFromPoint(x, y)
        ? [doc.elementFromPoint(x, y)!]
        : [];
  const base = list[0];
  if (!base) return { found: false, depth: 0, maxParentSteps: 0, ancestors: [] };

  const chain: Element[] = [];
  let cur: Element | null = base;
  while (cur && chain.length < 24) {
    chain.push(cur);
    const t = cur.tagName.toLowerCase();
    if (t === "body" || t === "html") break;
    cur = cur.parentElement;
  }
  const maxParentSteps = Math.max(0, chain.length - 1);
  const depth = Math.max(0, Math.min(parentSteps, maxParentSteps));
  const target = chain[depth] ?? base;
  const tag = target.tagName.toLowerCase();
  const rect = target.getBoundingClientRect();
  const cs = win?.getComputedStyle(target);
  const text = (
    (target as HTMLElement).innerText ||
    target.getAttribute("aria-label") ||
    target.getAttribute("placeholder") ||
    target.getAttribute("title") ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

  return {
    found: true,
    tag,
    role: target.getAttribute("role") || tag,
    text,
    selector: buildUniqueSelectorInDoc(doc, target),
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    depth,
    maxParentSteps,
    ancestors: chain.map((node) => ({
      tag: node.tagName.toLowerCase(),
      selector: buildUniqueSelectorInDoc(doc, node),
      label: ((node as HTMLElement).innerText || node.tagName.toLowerCase()).replace(/\s+/g, " ").trim().slice(0, 40),
    })),
    computedStyles: cs
      ? {
          fontSize: cs.fontSize || "",
          padding: cs.padding || "",
          borderRadius: cs.borderRadius || "",
          color: cs.color || "",
          backgroundColor: cs.backgroundColor || "",
          gap: cs.gap || "",
          display: cs.display || "",
        }
      : {},
  };
}

function querySameOriginRegion(
  doc: Document,
  rect: CoDesignRect,
): { tag: string; role: string; text: string; selector: string }[] {
  const win = doc.defaultView;
  const nodes = doc.querySelectorAll(
    'a, button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [contenteditable="true"]',
  );
  const rx2 = rect.x + rect.width;
  const ry2 = rect.y + rect.height;
  const out: { tag: string; role: string; text: string; selector: string }[] = [];
  for (const el of Array.from(nodes)) {
    const cs = win?.getComputedStyle(el);
    if (cs && (cs.display === "none" || cs.visibility === "hidden")) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) continue;
    if (b.right < rect.x || b.left > rx2 || b.bottom < rect.y || b.top > ry2) continue;
    const tag = el.tagName.toLowerCase();
    out.push({
      tag,
      role: el.getAttribute("role") || tag,
      text: ((el as HTMLElement).innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 48),
      selector: buildUniqueSelectorInDoc(doc, el),
    });
    if (out.length >= 60) break;
  }
  return out;
}

function applySameOriginStylePreview(
  doc: Document,
  selector: string,
  styles: Record<string, string>,
): { found: boolean; styleDiff: Record<string, { before: string; after: string }> } {
  const el = doc.querySelector(selector) as HTMLElement | null;
  if (!el) return { found: false, styleDiff: {} };
  const win = doc.defaultView;
  const toKebab = (k: string) => (k.includes("-") ? k.toLowerCase() : k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`));
  let orig: Record<string, { inlineValue: string; initialValue: string }> = {};
  try {
    if (el.dataset.neevOrigStyles) orig = JSON.parse(el.dataset.neevOrigStyles) as typeof orig;
  } catch {
    orig = {};
  }
  const csBefore = win?.getComputedStyle(el);
  const styleDiff: Record<string, { before: string; after: string }> = {};
  for (const [k, v] of Object.entries(styles)) {
    const prop = toKebab(k);
    if (!orig[prop]) {
      const inlineValue = el.style.getPropertyValue(prop);
      const computedBefore = csBefore?.getPropertyValue(prop).trim() ?? "";
      orig[prop] = { inlineValue, initialValue: inlineValue.trim() || computedBefore };
    }
    el.style.setProperty(prop, v);
    styleDiff[k] = {
      before: orig[prop]!.initialValue,
      after: el.style.getPropertyValue(prop).trim() || v,
    };
  }
  el.dataset.neevOrigStyles = JSON.stringify(orig);
  return { found: true, styleDiff };
}

function resetSameOriginStylePreview(doc: Document, selector: string): { found: boolean } {
  const el = doc.querySelector(selector) as HTMLElement | null;
  if (!el) return { found: false };
  if (!el.dataset.neevOrigStyles) return { found: true };
  try {
    const orig = JSON.parse(el.dataset.neevOrigStyles) as Record<string, { inlineValue: string }>;
    for (const [prop, saved] of Object.entries(orig)) {
      if (saved.inlineValue) el.style.setProperty(prop, saved.inlineValue);
      else el.style.removeProperty(prop);
    }
  } catch {
    // ignore
  }
  delete el.dataset.neevOrigStyles;
  return { found: true };
}

// ─── Main Component ───────────────────────────────────────────────────────────────────────────
export function UnifiedBrowserStage(props: UnifiedBrowserStageProps) {
  const nativeStage = useMemo(() => getNativeBrowserStage(), []);
  const isNative = Boolean(nativeStage);

  // Electron Native tab state
  const [nativeTabs, setNativeTabs] = useState<StageTabInfo[]>([]);
  const [nativeActiveTabId, setNativeActiveTabId] = useState<string | null>(null);
  const [nativeDriver, setNativeDriver] = useState<"agent" | "user">("user");
  const [frozenNativeFrame, setFrozenNativeFrame] = useState<{
    dataUrl: string;
    width: number;
    height: number;
  } | null>(null);

  // Web mode local direct-iframe tabs (instant 60 FPS for /view/, /app/, Tvashter!)
  const [localTabs, setLocalTabs] = useState<LocalIframeTab[]>([]);
  const [activeLocalTabId, setActiveLocalTabId] = useState<string | null>(null);
  const [forceCdpTabs, setForceCdpTabs] = useState<Record<string, boolean>>({});

  // Web/CDP live frame & controls
  const [frame, setFrame] = useState<BrowserFramePayload | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [launching, setLaunching] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ text: string; tone?: "ok" | "warn" | "err" } | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [signInBusy, setSignInBusy] = useState(false);
  const [followKiran, setFollowKiran] = useState(true);

  // Handoff Banner state
  const [handoffBanner, setHandoffBanner] = useState<{ reason?: string; tabId?: string } | null>(null);

  // Co-Design & Before/After Compare state
  const [coDesignEnabled, setCoDesignEnabled] = useState(false);
  const [activeTool, setActiveTool] = useState<CoDesignToolId>("off");
  const [compareOverlay, setCompareOverlay] = useState<{
    pair: BeforeAfterPairPayload;
    pairs: BeforeAfterPairPayload[];
  } | null>(null);

  // In-memory Before/After store for Electron Native mode
  const nativeBeforePendingRef = useRef<Map<string, { base64: string; label: string }>>(new Map());
  const nativeBeforeAfterPairsRef = useRef<Map<string, BeforeAfterPairPayload[]>>(new Map());

  // Live Agent Cursor & neev-browser quick action state (preserved from WebBrowserApp.tsx)
  const [visibleAction, setVisibleAction] = useState<BrowserAgentAction | null>(null);
  const [clickCursor, setClickCursor] = useState<BrowserAgentAction | null>(null);
  const [clickCursorVisible, setClickCursorVisible] = useState(false);
  const [lastActionSummary, setLastActionSummary] = useState<string | null>(null);
  const [cmdBusy, setCmdBusy] = useState<"dismiss" | "marks" | "net" | null>(null);
  const [marksCapture, setMarksCapture] = useState<{ path: string | null; text: string } | null>(null);
  const [netOpen, setNetOpen] = useState(false);
  const [netEntries, setNetEntries] = useState<BrowserNetEntry[]>([]);
  const [netRawText, setNetRawText] = useState("");

  // DOM refs
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastMoveSentRef = useRef(0);
  const lastHandledPendingIdRef = useRef<number | null>(null);
  const [viewportBoxSize, setViewportBoxSize] = useState<{ width: number; height: number }>({ width: 1280, height: 800 });

  const showNotice = useCallback((text: string, tone: "ok" | "warn" | "err" = "ok") => {
    setStatusNotice({ text, tone });
  }, []);

  useEffect(() => {
    if (!statusNotice) return;
    const t = setTimeout(() => setStatusNotice(null), 4200);
    return () => clearTimeout(t);
  }, [statusNotice]);

  // Build unified tab list across whichever engine is active
  const unifiedTabs: UnifiedTabView[] = useMemo(() => {
    if (isNative) {
      return nativeTabs.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title || friendlyTitleForUrl(t.url, props.customApps, props.tvashter),
        active: t.id === nativeActiveTabId || t.active,
        source: "native" as const,
        driver: nativeDriver,
        private: false,
        loading: t.loading,
        canGoBack: t.canGoBack,
        canGoForward: t.canGoForward,
      }));
    }

    const cdpTabs: UnifiedTabView[] = props.browser.tabs.map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title || friendlyTitleForUrl(t.url, props.customApps, props.tvashter),
      active: !activeLocalTabId && (t.id === props.browser.activeTabId || t.active),
      source: "cdp" as const,
      driver: t.driver,
      private: t.private,
    }));

    const localMapped: UnifiedTabView[] = localTabs.map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title,
      active: t.id === activeLocalTabId,
      source: "local" as const,
      driver: t.driver,
      private: t.private,
      canGoBack: t.historyIndex > 0,
      canGoForward: t.historyIndex < t.history.length - 1,
    }));

    return [...localMapped, ...cdpTabs];
  }, [
    isNative,
    nativeTabs,
    nativeActiveTabId,
    nativeDriver,
    props.browser.tabs,
    props.browser.activeTabId,
    props.customApps,
    props.tvashter,
    localTabs,
    activeLocalTabId,
  ]);

  const activeTab: UnifiedTabView | null = useMemo(() => {
    return unifiedTabs.find((t) => t.active) ?? unifiedTabs[0] ?? null;
  }, [unifiedTabs]);

  useEffect(() => {
    props.onTabCountChange?.(unifiedTabs.length);
  }, [unifiedTabs.length, props.onTabCountChange]);

  const activeLocalTabRecord = useMemo(
    () => (activeTab?.source === "local" ? localTabs.find((t) => t.id === activeTab.id) ?? null : null),
    [activeTab, localTabs],
  );

  // Decide whether Web mode renders a crisp 60 FPS direct iframe vs Chromium CDP stream
  const renderDirectIframe = useMemo(() => {
    if (isNative || !activeTab) return false;
    if (activeTab.source === "local") return true;
    return isLocalIframeEligible(activeTab.url, props.tvashter) && !forceCdpTabs[activeTab.id];
  }, [isNative, activeTab, props.tvashter, forceCdpTabs]);

  const coDesignNeedsOverlay = (coDesignEnabled && activeTool !== "off") || Boolean(compareOverlay);

  // Sync URL input bar with active tab URL
  useEffect(() => {
    if (activeTab?.url && document.activeElement?.getAttribute("data-neev-urlbar") !== "1") {
      setUrlInput(activeTab.url);
    } else if (!activeTab) {
      setUrlInput("");
    }
  }, [activeTab?.id, activeTab?.url]);

  // ─── Electron Native WebContentsView Sync & ResizeObserver ────────────────────────────────────
  useEffect(() => {
    if (!nativeStage) return;
    let alive = true;
    void nativeStage
      .listTabs()
      .then((tabs) => {
        if (!alive) return;
        setNativeTabs(tabs);
        const cur = tabs.find((t) => t.active) ?? tabs[0] ?? null;
        setNativeActiveTabId(cur?.id ?? null);
      })
      .catch(() => {});

    const unsubTabs = nativeStage.onTabsChanged((state) => {
      setNativeTabs(state.tabs);
      setNativeActiveTabId(state.activeTabId);
    });
    const unsubChip = nativeStage.onChip((raw) => {
      if (!raw || typeof raw !== "object") return;
      const kind = typeof raw.kind === "string" ? (raw.kind as UiFeedbackChip["kind"]) : "pick";
      const label = typeof raw.label === "string" ? raw.label : "Visual feedback";
      const source = raw.source === "tvashter" ? "tvashter" : "browser";
      props.onAddFeedbackChip({
        kind,
        label,
        source,
        tabId: typeof raw.tabId === "string" ? raw.tabId : undefined,
        url: typeof raw.url === "string" ? raw.url : undefined,
        note: typeof raw.note === "string" ? raw.note : undefined,
        selector: typeof raw.selector === "string" ? raw.selector : undefined,
        tag: typeof raw.tag === "string" ? raw.tag : undefined,
        imageRelPath: typeof raw.imageRelPath === "string" ? raw.imageRelPath : undefined,
      });
    });

    return () => {
      alive = false;
      unsubTabs();
      unsubChip();
    };
  }, [nativeStage, props.onAddFeedbackChip]);

  // Capture crisp PNG snapshot in Electron Native mode right when entering Co-Design overlay
  const refreshFrozenNativeFrame = useCallback(async () => {
    if (!nativeStage || !nativeActiveTabId) return;
    try {
      const cap = await nativeStage.capturePage(undefined, nativeActiveTabId);
      if (cap?.dataUrl) {
        setFrozenNativeFrame({ dataUrl: cap.dataUrl, width: cap.width, height: cap.height });
      }
    } catch {
      // ignore capture failure
    }
  }, [nativeStage, nativeActiveTabId]);

  // Ensure native WebContentsView is hidden if component ever unmounts
  useEffect(() => {
    if (!nativeStage) return;
    return () => {
      void nativeStage.hide().catch(() => {});
    };
  }, [nativeStage]);

  useEffect(() => {
    if (!nativeStage) return;
    const shouldShowNative =
      props.visible &&
      !props.suspendedForOverlay &&
      !coDesignNeedsOverlay &&
      nativeTabs.length > 0;

    let cancelled = false;
    let shownOnce = false;

    const getBounds = (): StageBounds | null => {
      const el = viewportRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return null;
      return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };

    const syncBounds = () => {
      if (cancelled || !shouldShowNative) return;
      const b = getBounds();
      if (!b) return;
      setViewportBoxSize((prev) => (prev.width === b.width && prev.height === b.height ? prev : { width: b.width, height: b.height }));
      if (!shownOnce) {
        shownOnce = true;
        void nativeStage.setSuspended(false).then(() => nativeStage.show(b)).catch(() => {});
      } else {
        void nativeStage.setBounds(b).catch(() => {});
      }
    };

    if (!props.visible) {
      void nativeStage.hide().catch(() => {});
      return;
    }

    if (props.suspendedForOverlay || coDesignNeedsOverlay || nativeTabs.length === 0) {
      if (coDesignNeedsOverlay && nativeTabs.length > 0 && !frozenNativeFrame) {
        // Capture frame before suspending so Co-Design sits over a crisp live snapshot
        void refreshFrozenNativeFrame().finally(() => {
          if (!cancelled) void nativeStage.setSuspended(true).catch(() => {});
        });
      } else {
        void nativeStage.setSuspended(true).catch(() => {});
      }
      return;
    }

    // Clear frozen snapshot once live native view resumes
    setFrozenNativeFrame(null);
    const rafId = window.requestAnimationFrame(syncBounds);

    const el = viewportRef.current;
    const ro = el ? new ResizeObserver(syncBounds) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener("resize", syncBounds);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", syncBounds);
    };
  }, [
    nativeStage,
    props.visible,
    props.suspendedForOverlay,
    coDesignNeedsOverlay,
    nativeTabs.length,
    nativeActiveTabId,
    props.isMaximized,
    handoffBanner,
    errorMsg,
    coDesignEnabled,
    frozenNativeFrame,
    refreshFrozenNativeFrame,
  ]);

  // Measure viewport container size in Web mode (for iframe Co-Design + CDP ResizeObserver)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    let cdpTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 120 || rect.height < 120) return;
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setViewportBoxSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));

      if (!isNative && props.visible && props.browser.running && !renderDirectIframe) {
        if (cdpTimer) clearTimeout(cdpTimer);
        cdpTimer = setTimeout(() => {
          void api.browserResize(w, h).catch(() => {});
        }, 260);
      }
    });
    ro.observe(el);
    return () => {
      if (cdpTimer) clearTimeout(cdpTimer);
      ro.disconnect();
    };
  }, [isNative, props.visible, props.browser.running, renderDirectIframe]);

  // ─── Web/CDP Live SSE Frame Subscription ──────────────────────────────────────────────────────
  useEffect(() => {
    if (isNative || !props.visible || !props.browser.running || renderDirectIframe) {
      return;
    }
    const es = new EventSource("/api/browser/stream");
    es.onmessage = (ev) => {
      try {
        const f = JSON.parse(ev.data) as BrowserFramePayload;
        if (f?.dataBase64) setFrame(f);
      } catch {
        // ignore malformed frames
      }
    };
    const cdpTabId = activeTab?.source === "cdp" ? activeTab.id : props.browser.activeTabId ?? undefined;
    void api
      .browserScreenshot(cdpTabId)
      .then((r) => {
        if (r.frame?.dataBase64) setFrame(r.frame);
      })
      .catch(() => {});
    return () => es.close();
  }, [isNative, props.visible, props.browser.running, renderDirectIframe, activeTab?.id, activeTab?.source, props.browser.activeTabId]);

  // ─── Host postMessage bridge for direct iframe custom apps (/app/) & file viewers (/view/) ───
  useEffect(() => {
    if (isNative || !renderDirectIframe) return;
    const onMessage = async (ev: MessageEvent) => {
      const msg = ev.data as {
        source?: string;
        appId?: string;
        reqId?: string;
        method?: string;
        prompt?: string;
        params?: Record<string, unknown>;
      };
      if (!msg || typeof msg !== "object") return;

      if (msg.source === "neev-viewer" && msg.method === "askKiran" && typeof msg.prompt === "string") {
        props.onAddFeedbackChip({
          kind: "pick",
          source: "browser",
          tabId: activeTab?.id,
          url: activeTab?.url,
          label: `File note (${activeTab?.title || "Viewer"})`,
          note: msg.prompt,
        });
        return;
      }

      if (msg.source !== "neev-app" || !msg.reqId || !msg.appId) return;
      const win = iframeRef.current?.contentWindow;
      const reply = (payload: { result?: unknown; error?: string }) => {
        win?.postMessage({ source: "neev-host", reqId: msg.reqId, ...payload }, "*");
      };
      try {
        if (msg.method === "getState") {
          const out = await api.appsGetState(msg.appId);
          reply({ result: out.state });
        } else if (msg.method === "setState") {
          await api.appsSetState(msg.appId, (msg.params?.state ?? {}) as Record<string, unknown>);
          reply({ result: { ok: true } });
        } else if (msg.method === "sync") {
          const out = await api.appsSync(msg.appId);
          reply({ result: out.data });
        } else if (msg.method === "askKiran") {
          const prompt = String(msg.params?.prompt ?? "").trim();
          if (prompt) {
            props.onAddFeedbackChip({
              kind: "pick",
              source: "browser",
              tabId: activeTab?.id,
              url: activeTab?.url,
              label: `App: ${msg.appId}`,
              note: prompt,
            });
          }
          reply({ result: { ok: true } });
        } else if (msg.method === "createTask") {
          const title = String(msg.params?.title ?? "").trim();
          if (title) {
            await api.createTask(title, msg.params?.priority === "high" ? "high" : "medium");
            props.onRefresh();
          }
          reply({ result: { ok: true } });
        } else {
          reply({ error: `Unknown bridge method: ${msg.method}` });
        }
      } catch (err) {
        reply({ error: err instanceof Error ? err.message : String(err) });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [isNative, renderDirectIframe, activeTab?.id, activeTab?.url, activeTab?.title, props.onAddFeedbackChip, props.onRefresh]);

  // ─── Live Agent Cursor & Click Ripple Tracking ────────────────────────────────────────────────
  useEffect(() => {
    if (!props.lastAgentAction) return;
    const action = props.lastAgentAction;
    setVisibleAction(action);
    setLastActionSummary(action.label || action.kind);
    if (action.kind === "click" && typeof action.x === "number" && typeof action.y === "number") {
      setClickCursor(action);
      setClickCursorVisible(true);
    }

    // Live Follow-Kiran: auto-switch off any local iframe tab onto Kiran's active Chrome tab & refresh frame!
    if (followKiran && !isNative) {
      setActiveLocalTabId(null);
      if (action.tabId && action.tabId !== props.browser.activeTabId) {
        void api
          .browserSelectTab(action.tabId)
          .then(() => props.onRefresh())
          .catch(() => {});
      }
      void api
        .browserScreenshot(action.tabId ?? props.browser.activeTabId ?? undefined)
        .then((r) => {
          if (r.frame?.dataBase64) setFrame(r.frame);
        })
        .catch(() => {});
    }

    const t = setTimeout(() => {
      setVisibleAction(null);
      setClickCursorVisible(false);
    }, 5500);
    return () => clearTimeout(t);
  }, [props.lastAgentAction?.id, followKiran, isNative]);

  // Clear transient marks / net drawer when switching tabs
  useEffect(() => {
    setMarksCapture(null);
    if (activeTab?.private) setNetOpen(false);
  }, [activeTab?.id, activeTab?.private]);

  // ─── Tab Navigation & Open Helpers ────────────────────────────────────────────────────────────
  const openLocalIframeTab = useCallback(
    (rawUrl: string, opts?: { title?: string; driver?: "agent" | "user" }) => {
      const normalized = normalizeAddressInput(rawUrl);
      const existing = localTabs.find((t) => t.url === normalized);
      if (existing) {
        setActiveLocalTabId(existing.id);
        return existing.id;
      }
      const id = `local-tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const tab: LocalIframeTab = {
        id,
        url: normalized,
        title: opts?.title || friendlyTitleForUrl(normalized, props.customApps, props.tvashter),
        driver: opts?.driver ?? "user",
        private: false,
        history: [normalized],
        historyIndex: 0,
        reloadKey: 0,
      };
      setLocalTabs((prev) => [...prev, tab]);
      setActiveLocalTabId(id);
      return id;
    },
    [localTabs, props.customApps, props.tvashter],
  );

  const openOrNavigate = useCallback(
    async (rawTarget: string, opts?: { newTab?: boolean; driver?: "agent" | "user" }) => {
      const normalized = normalizeAddressInput(rawTarget);
      setErrorMsg(null);

      // Electron Native Mode
      if (nativeStage) {
        const absUrl = resolveAbsoluteUrl(normalized);
        setLaunching(true);
        try {
          if (!opts?.newTab && nativeActiveTabId && nativeTabs.length > 0) {
            await nativeStage.navigate(nativeActiveTabId, absUrl);
          } else {
            const created = await nativeStage.openTab(absUrl);
            setNativeActiveTabId(created.id);
          }
          if (opts?.driver) setNativeDriver(opts.driver);
        } catch (e) {
          setErrorMsg(e instanceof Error ? e.message : String(e));
        } finally {
          setLaunching(false);
        }
        return;
      }

      // Web Mode: Instant 60 FPS direct iframe for local Neev views / apps / Tvashter
      if (isLocalIframeEligible(normalized, props.tvashter)) {
        if (!opts?.newTab && activeLocalTabRecord) {
          setLocalTabs((prev) =>
            prev.map((t) => {
              if (t.id !== activeLocalTabRecord.id) return t;
              const nextHistory = [...t.history.slice(0, t.historyIndex + 1), normalized];
              return {
                ...t,
                url: normalized,
                title: friendlyTitleForUrl(normalized, props.customApps, props.tvashter),
                history: nextHistory,
                historyIndex: nextHistory.length - 1,
              };
            }),
          );
          return;
        }
        openLocalIframeTab(normalized, { driver: opts?.driver });
        return;
      }

      // Web Mode: External URLs go to Real Chromium CDP
      setLaunching(true);
      try {
        setActiveLocalTabId(null);
        if (!props.browser.running) {
          await api.browserStart(normalized);
        } else if (!opts?.newTab && activeTab?.source === "cdp") {
          await api.browserNavigate(activeTab.id, normalized);
        } else {
          await api.browserOpenTab(normalized, { driver: opts?.driver ?? "user" });
        }
        props.onRefresh();
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      } finally {
        setLaunching(false);
      }
    },
    [
      nativeStage,
      nativeActiveTabId,
      nativeTabs.length,
      props.tvashter,
      props.customApps,
      props.browser.running,
      props.onRefresh,
      activeLocalTabRecord,
      activeTab,
      openLocalIframeTab,
    ],
  );

  // Handle incoming pendingUrl / tabId requests (including handoffToUser & Follow-Kiran!)
  useEffect(() => {
    const p = props.pendingUrl;
    if (!p || (!p.url && !p.tabId && !p.handoffToUser)) return;
    if (lastHandledPendingIdRef.current === p.id) return;
    lastHandledPendingIdRef.current = p.id;

    if (p.handoffToUser) {
      setHandoffBanner({ reason: p.reason, tabId: p.tabId });
      if (isNative) setNativeDriver("user");
    }

    // If a specific real Chrome tabId is targeted (e.g. Kiran ran neev-browser click/open/type),
    // immediately follow it when Follow-Kiran is ON or a human handoff is required!
    if (!isNative && p.tabId) {
      const matchedTab = props.browser.tabs.find((t) => t.id === p.tabId);
      if (matchedTab || !p.url) {
        if (followKiran || p.handoffToUser) {
          setActiveLocalTabId(null);
          void api
            .browserSelectTab(p.tabId)
            .then(async () => {
              if (p.handoffToUser) {
                await api.browserSetDriver(p.tabId!, "user").catch(() => {});
              }
              const shot = await api.browserScreenshot(p.tabId!).catch(() => null);
              if (shot?.frame?.dataBase64) setFrame(shot.frame);
              props.onRefresh();
            })
            .catch(() => {});
        }
        return;
      }
    }

    if (!p.url) return;

    // In Electron Native mode, select matching tab if already open, else open new tab
    if (nativeStage) {
      const absUrl = resolveAbsoluteUrl(normalizeAddressInput(p.url));
      const existing = nativeTabs.find((t) => t.url === absUrl);
      if (existing) {
        void nativeStage.selectTab(existing.id);
      } else {
        void openOrNavigate(p.url, { newTab: true, driver: p.handoffToUser ? "user" : "agent" });
      }
      return;
    }

    // In Web mode, reuse matching tab or open in appropriate engine
    const normalized = normalizeAddressInput(p.url);
    const existingCdp = props.browser.tabs.find((t) => t.url === normalized);
    if (existingCdp) {
      setActiveLocalTabId(null);
      void api.browserSelectTab(existingCdp.id).then(async () => {
        if (p.handoffToUser) {
          await api.browserSetDriver(existingCdp.id, "user").catch(() => {});
        }
        const shot = await api.browserScreenshot(existingCdp.id).catch(() => null);
        if (shot?.frame?.dataBase64) setFrame(shot.frame);
        props.onRefresh();
      });
      return;
    }
    void openOrNavigate(p.url, { newTab: true, driver: p.handoffToUser ? "user" : "agent" });
  }, [props.pendingUrl, isNative, nativeStage, nativeTabs, props.browser.tabs, props.onRefresh, openOrNavigate, followKiran]);

  // ─── Tab Strip Actions ────────────────────────────────────────────────────────────────────────
  const handleSelectTab = (tab: UnifiedTabView) => {
    setCompareOverlay(null);
    if (tab.source === "native" && nativeStage) {
      setNativeActiveTabId(tab.id);
      void nativeStage.selectTab(tab.id);
      return;
    }
    if (tab.source === "local") {
      setActiveLocalTabId(tab.id);
      return;
    }
    setActiveLocalTabId(null);
    void api.browserSelectTab(tab.id).then(() => props.onRefresh());
  };

  const handleCloseTab = (tab: UnifiedTabView) => {
    if (tab.source === "native" && nativeStage) {
      void nativeStage.closeTab(tab.id);
      return;
    }
    if (tab.source === "local") {
      setLocalTabs((prev) => {
        const next = prev.filter((t) => t.id !== tab.id);
        if (activeLocalTabId === tab.id) {
          setActiveLocalTabId(next[next.length - 1]?.id ?? null);
        }
        return next;
      });
      return;
    }
    void api.browserCloseTab(tab.id).then(() => props.onRefresh());
  };

  const handleNewTab = () => {
    void openOrNavigate("https://www.google.com", { newTab: true, driver: "user" });
  };

  const handleNavAction = (action: "back" | "forward" | "reload") => {
    if (!activeTab) return;
    if (activeTab.source === "native" && nativeStage) {
      if (action === "back") void nativeStage.back(activeTab.id);
      else if (action === "forward") void nativeStage.forward(activeTab.id);
      else void nativeStage.reload(activeTab.id);
      return;
    }
    if (activeTab.source === "local") {
      setLocalTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeTab.id) return t;
          if (action === "back" && t.historyIndex > 0) {
            const idx = t.historyIndex - 1;
            const url = t.history[idx] ?? t.url;
            return { ...t, historyIndex: idx, url, title: friendlyTitleForUrl(url, props.customApps, props.tvashter) };
          }
          if (action === "forward" && t.historyIndex < t.history.length - 1) {
            const idx = t.historyIndex + 1;
            const url = t.history[idx] ?? t.url;
            return { ...t, historyIndex: idx, url, title: friendlyTitleForUrl(url, props.customApps, props.tvashter) };
          }
          if (action === "reload") {
            return { ...t, reloadKey: t.reloadKey + 1 };
          }
          return t;
        }),
      );
      return;
    }
    void api.browserNavAction(activeTab.id, action);
  };

  const handleToggleDriver = async () => {
    if (!activeTab) return;
    const nextDriver: "agent" | "user" = activeTab.driver === "user" ? "agent" : "user";
    if (activeTab.source === "native") {
      setNativeDriver(nextDriver);
      if (nextDriver === "agent") setHandoffBanner(null);
      showNotice(nextDriver === "user" ? "You are now driving" : "Handed control to Kiran");
      return;
    }
    if (activeTab.source === "local") {
      setLocalTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, driver: nextDriver } : t)));
      if (nextDriver === "agent") setHandoffBanner(null);
      return;
    }
    try {
      await api.browserSetDriver(activeTab.id, nextDriver);
      if (nextDriver === "agent") setHandoffBanner(null);
      props.onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const handleHandBackToKiran = async () => {
    setHandoffBanner(null);
    if (activeTab?.source === "native") {
      setNativeDriver("agent");
    } else if (activeTab?.source === "local") {
      setLocalTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, driver: "agent" } : t)));
    } else if (activeTab?.source === "cdp") {
      await api.browserSetDriver(activeTab.id, "agent").catch(() => {});
      props.onRefresh();
    }
    showNotice("✓ Handed control back to Kiran", "ok");
  };

  // ─── Clean Real Google Chrome Sign-In Handoff (Google / Apple / Passkeys / 2FA) ──────────────
  const signInActive = Boolean(props.browser.signInSession?.active);

  const isOAuthOrSignInPage = useMemo(() => {
    const raw = (activeTab?.url || "").toLowerCase();
    if (!raw || raw.startsWith("http://127.0.0.1:") || raw.startsWith("about:")) return false;
    return (
      raw.includes("accounts.google.com") ||
      raw.includes("appleid.apple.com") ||
      raw.includes("login.microsoftonline.com") ||
      raw.includes("/login") ||
      raw.includes("/signin") ||
      raw.includes("/oauth")
    );
  }, [activeTab?.url]);

  const handleOpenCleanSignIn = async (overrideUrl?: string) => {
    setSignInBusy(true);
    setErrorMsg(null);
    try {
      const target =
        overrideUrl ||
        (activeTab?.url && !activeTab.url.startsWith("http://127.0.0.1:") && activeTab.url !== "about:blank"
          ? activeTab.url
          : undefined);
      await api.browserSignInChrome(target);
      showNotice("🔑 Opened real Google Chrome — sign in and close Chrome to auto-resume!", "ok");
      props.onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Could not open real Chrome sign-in window");
    } finally {
      setSignInBusy(false);
    }
  };

  const handleResumeAfterSignIn = async () => {
    setSignInBusy(true);
    setErrorMsg(null);
    try {
      await api.browserSignInResume();
      showNotice("✓ Session synced — resumed inside Neev Browser!", "ok");
      props.onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Could not resume browser after sign-in");
    } finally {
      setSignInBusy(false);
    }
  };

  // ─── Zero-Leak Vault Blind Autofill (🔐 Fill) ─────────────────────────────────────────────────
  const handleVaultBlindFill = async () => {
    setVaultBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.vaultBlindFill({ approvedByHuman: true });
      if (res.action === "filled") {
        const fields = res.filledFields?.length ? ` (${res.filledFields.join(", ")})` : "";
        showNotice(`🔐 Filled securely${fields}`, "ok");
      } else if (res.action === "vault_locked") {
        showNotice("🔐 Vault is locked — unlock Vault Drawer first", "warn");
      } else {
        showNotice(res.message || `Vault: ${res.action}`, res.ok ? "ok" : "warn");
      }
    } catch (e) {
      showNotice(e instanceof Error ? e.message : "Vault blind-fill failed", "err");
    } finally {
      setVaultBusy(false);
    }
  };

  // ─── Toggle Co-Design Mode ────────────────────────────────────────────────────────────────────
  const handleToggleCoDesign = async () => {
    if (coDesignEnabled) {
      setCoDesignEnabled(false);
      setActiveTool("off");
      setCompareOverlay(null);
      if (nativeStage) {
        void nativeStage.evalCoDesign("clear_highlight").catch(() => {});
      }
      return;
    }
    if (nativeStage && nativeActiveTabId) {
      await refreshFrozenNativeFrame();
    }
    setCoDesignEnabled(true);
    setActiveTool("pick");
  };

  const handleSelectCoDesignTool = async (tool: CoDesignToolId) => {
    if (tool !== "off" && nativeStage && nativeActiveTabId && !frozenNativeFrame) {
      await refreshFrozenNativeFrame();
    }
    setActiveTool(tool);
  };

  // ─── CDP Input Forwarding (Mouse, Wheel, Keyboard, Paste — preserved from WebBrowserApp.tsx) ──
  const mapCdpCoords = (e: React.MouseEvent | React.WheelEvent): { x: number; y: number } | null => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const vw = frame?.width || props.browser.viewport.width || 1280;
    const vh = frame?.height || props.browser.viewport.height || 800;

    // Account for object-fit: contain letterboxing
    const boxAspect = rect.width / rect.height;
    const contentAspect = vw / vh;
    let renderW = rect.width;
    let renderH = rect.height;
    let offX = 0;
    let offY = 0;
    if (boxAspect > contentAspect) {
      renderH = rect.height;
      renderW = renderH * contentAspect;
      offX = (rect.width - renderW) / 2;
    } else if (boxAspect < contentAspect) {
      renderW = rect.width;
      renderH = renderW / contentAspect;
      offY = (rect.height - renderH) / 2;
    }
    const x = ((e.clientX - (rect.left + offX)) / Math.max(1, renderW)) * vw;
    const y = ((e.clientY - (rect.top + offY)) / Math.max(1, renderH)) * vh;
    return { x: Math.max(0, Math.min(vw, x)), y: Math.max(0, Math.min(vh, y)) };
  };

  const handleMouseDown = async (e: React.MouseEvent) => {
    if (!activeTab || activeTab.source !== "cdp" || coDesignNeedsOverlay) return;
    viewportRef.current?.focus();
    const pt = mapCdpCoords(e);
    if (!pt) return;
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    await api.browserMouse(activeTab.id, {
      type: "mousePressed",
      x: pt.x,
      y: pt.y,
      button,
      clickCount: e.detail || 1,
    });
  };

  const handleMouseUp = async (e: React.MouseEvent) => {
    if (!activeTab || activeTab.source !== "cdp" || coDesignNeedsOverlay) return;
    const pt = mapCdpCoords(e);
    if (!pt) return;
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    await api.browserMouse(activeTab.id, {
      type: "mouseReleased",
      x: pt.x,
      y: pt.y,
      button,
      clickCount: e.detail || 1,
    });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!activeTab || activeTab.source !== "cdp" || coDesignNeedsOverlay) return;
    const now = Date.now();
    if (now - lastMoveSentRef.current < 75) return;
    lastMoveSentRef.current = now;
    const pt = mapCdpCoords(e);
    if (!pt) return;
    void api.browserMouse(activeTab.id, { type: "mouseMoved", x: pt.x, y: pt.y }).catch(() => {});
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!activeTab || activeTab.source !== "cdp" || coDesignNeedsOverlay) return;
    const pt = mapCdpCoords(e);
    if (!pt) return;
    void api
      .browserMouse(activeTab.id, {
        type: "mouseWheel",
        x: pt.x,
        y: pt.y,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
      })
      .catch(() => {});
  };

  const handleKeyDown = async (e: React.KeyboardEvent) => {
    if (!activeTab || activeTab.source !== "cdp" || renderDirectIframe || coDesignNeedsOverlay) return;
    if (e.altKey) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") return;

    e.preventDefault();
    e.stopPropagation();

    const modifiers = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      await api.browserText(activeTab.id, e.key);
      return;
    }
    const vk = SPECIAL_KEY_CODES[e.key] ?? 0;
    await api.browserKey(activeTab.id, {
      type: "keyDown",
      key: e.key,
      code: e.code,
      modifiers,
      windowsVirtualKeyCode: vk || undefined,
    });
    await api.browserKey(activeTab.id, {
      type: "keyUp",
      key: e.key,
      code: e.code,
      modifiers,
      windowsVirtualKeyCode: vk || undefined,
    });
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    if (!activeTab || activeTab.source !== "cdp" || renderDirectIframe || coDesignNeedsOverlay) return;
    const txt = e.clipboardData.getData("text/plain");
    if (!txt) return;
    e.preventDefault();
    await api.browserText(activeTab.id, txt);
  };

  // ─── neev-browser Quick Actions (Dismiss Popup, Set-of-Marks, Net Log) ────────────────────────
  const handleDismissPopup = async () => {
    if (!activeTab || activeTab.source !== "cdp" || activeTab.private) return;
    setCmdBusy("dismiss");
    try {
      const res = await postBrowserCmd("dismiss", {}, activeTab.id);
      const summary = ((res.text || "Popup dismissed").split("\n")[0] ?? "Popup dismissed").slice(0, 80);
      showNotice(summary, "ok");
    } catch (e) {
      showNotice(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setCmdBusy(null);
    }
  };

  const handleCaptureMarks = async () => {
    if (!activeTab || activeTab.source !== "cdp" || activeTab.private) return;
    setCmdBusy("marks");
    try {
      const res = await postBrowserCmd("see", { marks: true }, activeTab.id);
      const imgPath = extractScreenshotPath(res);
      setMarksCapture({
        path: imgPath,
        text: res.text || (imgPath ? `Set-of-Marks saved: ${imgPath}` : "Captured Set-of-Marks"),
      });
      showNotice(imgPath ? "Captured Set-of-Marks screenshot" : "Marks ready", "ok");
    } catch (e) {
      showNotice(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setCmdBusy(null);
    }
  };

  const fetchNetLog = async () => {
    if (!activeTab || activeTab.source !== "cdp" || activeTab.private) return;
    setCmdBusy("net");
    try {
      const res = await postBrowserCmd("net", { limit: 20 }, activeTab.id);
      const entries = res.entries ?? res.requests ?? res.data?.entries ?? res.data?.requests ?? [];
      setNetEntries(Array.isArray(entries) ? entries : []);
      setNetRawText(res.text || "");
    } catch (e) {
      showNotice(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setCmdBusy(null);
    }
  };

  const handleToggleNetLog = async () => {
    if (!activeTab || activeTab.source !== "cdp" || activeTab.private) return;
    const next = !netOpen;
    setNetOpen(next);
    if (next) await fetchNetLog();
  };

  const handleSendMarksToChat = () => {
    if (!marksCapture) return;
    props.onAddFeedbackChip({
      kind: "region",
      source: "browser",
      tabId: activeTab?.id,
      url: activeTab?.url,
      label: `📸 Set-of-Marks (${activeTab?.title || "Page"})`,
      imageRelPath: marksCapture.path ?? undefined,
      note: marksCapture.text.slice(0, 600),
    });
    setMarksCapture(null);
    showNotice("Set-of-Marks attached to chat", "ok");
  };

  // ─── Co-Design Unified Adapter (bridges Electron Native, Direct Same-Origin Iframe, and CDP) ──
  const coDesignViewport = useMemo(() => {
    if (isNative) {
      return {
        width: frozenNativeFrame?.width || viewportBoxSize.width || 1280,
        height: frozenNativeFrame?.height || viewportBoxSize.height || 800,
      };
    }
    if (renderDirectIframe) {
      return {
        width: viewportBoxSize.width || 1280,
        height: viewportBoxSize.height || 800,
      };
    }
    return {
      width: frame?.width || props.browser.viewport.width || 1280,
      height: frame?.height || props.browser.viewport.height || 800,
    };
  }, [isNative, frozenNativeFrame, viewportBoxSize, renderDirectIframe, frame, props.browser.viewport]);

  const coDesignAdapter: CoDesignAdapter = useMemo(() => {
    const tabKey = activeTab?.id ?? "default";

    const getSameOriginDoc = (): Document | null => {
      if (!renderDirectIframe) return null;
      try {
        return iframeRef.current?.contentDocument ?? null;
      } catch {
        return null;
      }
    };

    return {
      inspect: async (x, y, parentSteps = 0) => {
        if (nativeStage && activeTab?.source === "native") {
          const res = await nativeStage.evalCoDesign<InspectedHierarchyPayload>("inspect", {
            tabId: activeTab.id,
            x,
            y,
            parentSteps,
          });
          return res ?? { found: false };
        }
        const doc = getSameOriginDoc();
        if (doc) {
          return inspectSameOriginDocument(doc, x, y, parentSteps);
        }
        if (activeTab?.source === "cdp" || props.browser.running) {
          const res = await api.codesignInspect({
            tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
            x,
            y,
            parentSteps,
          });
          return res.element;
        }
        return { found: false };
      },

      captureRegion: async (rect) => {
        if (nativeStage && activeTab?.source === "native") {
          const res = await nativeStage.evalCoDesign<{
            dataUrl?: string;
            elements?: { tag: string; role?: string; label?: string; text?: string; selector: string }[];
          }>("capture_region", { tabId: activeTab.id, rect });
          let relPath: string | undefined;
          let fileName: string | undefined;
          if (res?.dataUrl) {
            const saved = await api.saveAnnotationImage(res.dataUrl).catch(() => null);
            if (saved?.ok) {
              relPath = saved.relPath;
              fileName = saved.relPath.split("/").pop();
            }
          }
          return {
            relPath,
            fileName,
            elements: Array.isArray(res?.elements) ? res.elements : [],
          };
        }
        const doc = getSameOriginDoc();
        if (doc) {
          return { elements: querySameOriginRegion(doc, rect) };
        }
        const res = await api.codesignRegion({
          tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
          rect,
        });
        return {
          relPath: res.relPath,
          fileName: res.fileName,
          elements: res.elements ?? [],
        };
      },

      stylePreview: async (selector, styles) => {
        if (nativeStage && activeTab?.source === "native") {
          const res = await nativeStage.evalCoDesign<{
            found: boolean;
            styleDiff: Record<string, { before: string; after: string }>;
          }>("apply_style_preview", { tabId: activeTab.id, selector, styles });
          void refreshFrozenNativeFrame();
          return { found: Boolean(res?.found), styleDiff: res?.styleDiff ?? {} };
        }
        const doc = getSameOriginDoc();
        if (doc) {
          return applySameOriginStylePreview(doc, selector, styles);
        }
        const res = await api.codesignStylePreview({
          tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
          selector,
          styles,
        });
        return { found: res.found, styleDiff: res.styleDiff ?? {} };
      },

      styleReset: async (selector) => {
        if (nativeStage && activeTab?.source === "native") {
          const res = await nativeStage.evalCoDesign<{ found: boolean }>("reset_style_preview", {
            tabId: activeTab.id,
            selector,
          });
          void refreshFrozenNativeFrame();
          return { found: Boolean(res?.found) };
        }
        const doc = getSameOriginDoc();
        if (doc) {
          return resetSameOriginStylePreview(doc, selector);
        }
        const res = await api.codesignStyleReset({
          tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
          selector,
        });
        return { found: res.found };
      },

      captureBaseImage: async () => {
        if (nativeStage && activeTab?.source === "native") {
          const cap = await nativeStage.capturePage(undefined, activeTab.id);
          return cap?.dataUrl ?? frozenNativeFrame?.dataUrl ?? null;
        }
        if (frame?.dataBase64) return `data:image/jpeg;base64,${frame.dataBase64}`;
        if (props.browser.running) {
          const shot = await api.browserScreenshot(activeTab?.source === "cdp" ? activeTab.id : undefined).catch(() => null);
          if (shot?.frame?.dataBase64) return `data:image/jpeg;base64,${shot.frame.dataBase64}`;
        }
        return null;
      },

      captureBefore: async (label = "Visual change") => {
        if (nativeStage && activeTab?.source === "native") {
          const cap = await nativeStage.capturePage(undefined, activeTab.id);
          const b64 = cap?.pngBase64 || frozenNativeFrame?.dataUrl || "";
          if (!b64) throw new Error("Unable to capture native page frame");
          nativeBeforePendingRef.current.set(tabKey, { base64: b64, label });
          return;
        }
        await api.codesignBeforeAfter({
          action: "capture_before",
          tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
          label,
        });
      },

      commitAfter: async (label = "Visual change") => {
        if (nativeStage && activeTab?.source === "native") {
          const staged = nativeBeforePendingRef.current.get(tabKey);
          if (!staged) return null;
          const cap = await nativeStage.capturePage(undefined, activeTab.id);
          const afterBase64 = cap?.pngBase64 || frozenNativeFrame?.dataUrl || "";
          if (!afterBase64) return null;
          nativeBeforePendingRef.current.delete(tabKey);
          const pair: BeforeAfterPairPayload = {
            id: `native-ba-${Date.now().toString(36)}`,
            tabId: tabKey,
            label: label || staged.label || "Visual change",
            beforeBase64: staged.base64,
            afterBase64,
            createdAt: Date.now(),
          };
          const list = [...(nativeBeforeAfterPairsRef.current.get(tabKey) ?? []), pair].slice(-12);
          nativeBeforeAfterPairsRef.current.set(tabKey, list);
          return pair;
        }
        const res = await api.codesignBeforeAfter({
          action: "commit_after",
          tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
          label,
        });
        return res.pair ?? null;
      },

      listBeforeAfter: async () => {
        if (nativeStage && activeTab?.source === "native") {
          return nativeBeforeAfterPairsRef.current.get(tabKey) ?? [];
        }
        const res = await api.codesignBeforeAfter({
          action: "list",
          tabId: activeTab?.source === "cdp" ? activeTab.id : undefined,
        });
        return res.pairs ?? [];
      },

      clearHighlight: async () => {
        if (nativeStage) {
          await nativeStage.evalCoDesign("clear_highlight").catch(() => {});
        }
      },
    };
  }, [nativeStage, activeTab, renderDirectIframe, props.browser.running, frozenNativeFrame, frame, refreshFrozenNativeFrame]);

  // Switch active local-iframe-eligible CDP tab between 60 FPS iframe & Chromium CDP
  const handleToggleIframeCdp = async () => {
    if (!activeTab || isNative) return;
    if (activeTab.source === "local") {
      // Open same URL inside real Chromium CDP
      const absUrl = resolveAbsoluteUrl(activeTab.url);
      setActiveLocalTabId(null);
      setLaunching(true);
      try {
        if (!props.browser.running) {
          await api.browserStart(absUrl);
        } else {
          const opened = await api.browserOpenTab(absUrl, { driver: "user" });
          setForceCdpTabs((prev) => ({ ...prev, [opened.tab.id]: true }));
        }
        props.onRefresh();
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      } finally {
        setLaunching(false);
      }
      return;
    }
    setForceCdpTabs((prev) => ({ ...prev, [activeTab.id]: !prev[activeTab.id] }));
  };

  const hasAnyTabs = unifiedTabs.length > 0;
  const dockNativeBarBelowViewport = isNative && coDesignEnabled && activeTool === "off" && !compareOverlay;

  return (
    <div
      style={{
        display: props.visible ? "flex" : "none",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        minHeight: 0,
        minWidth: 0,
        background: "var(--bg-ground)",
        color: "var(--ink-primary)",
        overflow: "hidden",
      }}
    >
      {/* ─── ROW 1: UNIFIED TAB BAR ─── */}
      <div
        style={{
          height: 36,
          minHeight: 36,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "0 8px",
          background: "var(--bg-rail)",
          borderBottom: "1px solid var(--border-subtle)",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            minWidth: 0,
            flex: 1,
            overflowX: "auto",
            padding: "2px 0",
          }}
        >
          {unifiedTabs.map((tab) => (
            <div
              key={`${tab.source}:${tab.id}`}
              onClick={() => handleSelectTab(tab)}
              title={tab.url}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 27,
                padding: "0 8px",
                borderRadius: 4,
                border: tab.active ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                borderBottom: tab.active ? "2px solid var(--agent-accent)" : "1px solid var(--border-subtle)",
                background: tab.active ? "var(--bg-elevated)" : "var(--bg-surface)",
                color: tab.active ? "var(--ink-primary)" : "var(--ink-secondary)",
                fontSize: 11.5,
                fontWeight: tab.active ? 800 : 600,
                cursor: "pointer",
                maxWidth: 196,
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: 12, flexShrink: 0 }}>{tabIconForUrl(tab.url, props.tvashter)}</span>
              {tab.private && (
                <span title="Private tab (hidden from Kiran)" style={{ fontSize: 10 }}>
                  🔒
                </span>
              )}
              {tab.loading && (
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: "var(--pigment-turmeric)",
                    flexShrink: 0,
                  }}
                />
              )}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {tab.title || tab.url}
              </span>
              <button
                type="button"
                className="micro-action-btn"
                style={{ padding: "0 3px", fontSize: 10, lineHeight: 1 }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(tab);
                }}
                title="Close tab"
              >
                ✕
              </button>
            </div>
          ))}

          <button
            type="button"
            className="micro-action-btn"
            style={{
              height: 26,
              padding: "0 8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-surface)",
              fontSize: 13,
              fontWeight: 800,
              flexShrink: 0,
            }}
            onClick={handleNewTab}
            title="New browser tab"
          >
            +
          </button>
        </div>

        {/* Window & Studio Controls: 🧊 3D | ⤢ Maximize | ✕ Hide */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            className="micro-action-btn"
            onClick={props.onOpenTvashter}
            title={
              props.tvashter?.running
                ? `Open Tvashter 3D Studio (${props.tvashter.url})`
                : "Launch Tvashter 3D CAD Studio"
            }
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              height: 25,
              padding: "0 8px",
              borderRadius: 999,
              border: props.tvashter?.running ? "1px solid var(--pigment-emerald)" : "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              color: "var(--ink-primary)",
              fontSize: 11,
              fontWeight: 800,
            }}
          >
            <span>🧊 3D</span>
            {props.tvashter?.running && <StatusDot tone="emerald" />}
          </button>

          <button
            type="button"
            className="micro-action-btn"
            onClick={props.onToggleMaximize}
            title={props.isMaximized ? "Restore split view" : "Maximize browser stage"}
            style={{
              height: 25,
              padding: "0 7px",
              border: "1px solid var(--border-subtle)",
              background: props.isMaximized ? "var(--ink-primary)" : "var(--bg-elevated)",
              color: props.isMaximized ? "var(--ink-inverse)" : "var(--ink-primary)",
              fontSize: 12,
              fontWeight: 800,
            }}
          >
            {props.isMaximized ? "⤡" : "⤢"}
          </button>

          <button
            type="button"
            className="micro-action-btn"
            onClick={props.onHide}
            title="Hide browser (tabs stay alive in background)"
            style={{
              height: 25,
              padding: "0 7px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              color: "var(--ink-secondary)",
              fontSize: 11.5,
              fontWeight: 800,
            }}
          >
            ✕
          </button>
        </div>
      </div>

      {/* ─── ROW 2: COMPACT ADDRESS & ACTION BAR ─── */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 5,
          padding: "5px 8px",
          background: "var(--bg-surface)",
          borderBottom: "1px solid var(--border-subtle)",
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 6px", fontSize: 11 }}
            disabled={!activeTab || activeTab.canGoBack === false}
            onClick={() => handleNavAction("back")}
            title="Back"
          >
            ◀
          </button>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 6px", fontSize: 11 }}
            disabled={!activeTab || activeTab.canGoForward === false}
            onClick={() => handleNavAction("forward")}
            title="Forward"
          >
            ▶
          </button>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 6px", fontSize: 11 }}
            disabled={!activeTab}
            onClick={() => handleNavAction("reload")}
            title="Reload"
          >
            ↻
          </button>
        </div>

        <form
          style={{ flex: "1 1 170px", minWidth: 120, display: "flex" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (urlInput.trim()) void openOrNavigate(urlInput.trim());
          }}
        >
          <input
            data-neev-urlbar="1"
            className="neev-input"
            style={{
              height: 27,
              padding: "2px 9px",
              fontSize: 12,
              fontFamily: "var(--font-mono)",
              borderColor: "var(--border-subtle)",
            }}
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter URL, /app/..., /view/..., or search…"
          />
        </form>

        {/* Action Pills: 👁 Sync | 🔐 Fill | ✦ Co-Design | 🤖 Kiran / 🧑‍💻 You */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, flexWrap: "wrap" }}>
          <button
            type="button"
            className="micro-action-btn"
            onClick={props.onToggleEyeSync}
            title={
              props.eyeSync
                ? "Eye Sync ON — Kiran automatically sees what tab you are viewing"
                : "Eye Sync OFF — click to share active tab context with Kiran"
            }
            style={{
              height: 27,
              padding: "0 8px",
              borderRadius: 3,
              border: props.eyeSync ? "1px solid var(--pigment-emerald)" : "1px solid var(--border-subtle)",
              background: props.eyeSync
                ? "color-mix(in srgb, var(--pigment-emerald) 14%, var(--bg-elevated))"
                : "var(--bg-elevated)",
              color: props.eyeSync ? "var(--pigment-emerald)" : "var(--ink-secondary)",
              fontWeight: 800,
              fontSize: 11,
            }}
          >
            👁 Sync
          </button>

          <button
            type="button"
            className="micro-action-btn"
            onClick={() => setFollowKiran((v) => !v)}
            title={
              followKiran
                ? "Follow Kiran ON — automatically switches to Kiran's live Chrome tab so you watch clicks & typing in real time"
                : "Follow Kiran OFF — stay on your current tab while Kiran works in the background"
            }
            style={{
              height: 27,
              padding: "0 8px",
              borderRadius: 3,
              border: followKiran ? "1px solid var(--agent-accent)" : "1px solid var(--border-subtle)",
              background: followKiran
                ? "color-mix(in srgb, var(--agent-accent) 13%, var(--bg-elevated))"
                : "var(--bg-elevated)",
              color: followKiran ? "var(--agent-accent)" : "var(--ink-muted)",
              fontWeight: 800,
              fontSize: 11,
            }}
          >
            {followKiran ? "🎯 Follow" : "🎯 Unpinned"}
          </button>

          <button
            type="button"
            className="micro-action-btn"
            disabled={vaultBusy || !activeTab}
            onClick={() => void handleVaultBlindFill()}
            title="Zero-Leak Blind Autofill: fill credentials from Neev Vault without exposing secrets to the LLM"
            style={{
              height: 27,
              padding: "0 8px",
              borderRadius: 3,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              color: "var(--ink-primary)",
              fontWeight: 800,
              fontSize: 11,
            }}
          >
            {vaultBusy ? "🔐 Filling…" : "🔐 Fill"}
          </button>

          <button
            type="button"
            className="micro-action-btn"
            disabled={signInBusy}
            onClick={() => void (signInActive ? handleResumeAfterSignIn() : handleOpenCleanSignIn())}
            title="Sign in with Google, Apple, Passkeys, or 2FA in a genuine un-automated Chrome window on Neev's shared profile (auto-resumes on close)"
            style={{
              height: 27,
              padding: "0 8px",
              borderRadius: 3,
              border: signInActive || isOAuthOrSignInPage ? "1.5px solid var(--agent-accent)" : "1px solid var(--border-subtle)",
              background: signInActive
                ? "var(--pigment-emerald)"
                : isOAuthOrSignInPage
                  ? "color-mix(in srgb, var(--agent-accent) 14%, var(--bg-elevated))"
                  : "var(--bg-elevated)",
              color: signInActive ? "#FAF7F1" : isOAuthOrSignInPage ? "var(--agent-accent)" : "var(--ink-primary)",
              fontWeight: 800,
              fontSize: 11,
            }}
          >
            {signInBusy ? "🔑 …" : signInActive ? "✓ Resume" : "🔑 Sign In"}
          </button>

          <button
            type="button"
            className="micro-action-btn"
            disabled={!activeTab || activeTab.private}
            onClick={() => void handleToggleCoDesign()}
            title="Toggle 8-Tool Universal Co-Design Studio (Pick, Pin, Sketch, Region, Move Ghost, Tweak, Lock, Compare)"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              height: 27,
              padding: "0 9px",
              borderRadius: 999,
              border: coDesignEnabled ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
              background: coDesignEnabled ? "var(--agent-accent)" : "var(--bg-elevated)",
              color: coDesignEnabled ? "#FAF7F1" : "var(--ink-primary)",
              boxShadow: coDesignEnabled ? "1.5px 1.5px 0 var(--border-strong)" : "none",
              fontWeight: 800,
              fontSize: 11,
            }}
          >
            <span>✦ Co-Design</span>
            {props.lockedElements.length > 0 && (
              <span
                className="tabular"
                title={`${props.lockedElements.length} UI element(s) locked`}
                style={{
                  fontSize: 9.5,
                  padding: "0 5px",
                  borderRadius: 999,
                  background: coDesignEnabled ? "#FAF7F1" : "var(--agent-accent)",
                  color: coDesignEnabled ? "var(--agent-accent)" : "#FAF7F1",
                  fontWeight: 900,
                }}
              >
                🔒 {props.lockedElements.length}
              </span>
            )}
          </button>

          {activeTab && (
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => void handleToggleDriver()}
              title="Toggle whether Kiran or You currently drives this tab"
              style={{
                height: 27,
                padding: "0 8px",
                borderRadius: 3,
                border: "1.5px solid var(--border-strong)",
                background: activeTab.driver === "user" ? "var(--agent-accent)" : "var(--bg-elevated)",
                color: activeTab.driver === "user" ? "#FAF7F1" : "var(--ink-primary)",
                fontWeight: 800,
                fontSize: 11,
              }}
            >
              {activeTab.driver === "user" ? "🧑‍💻 You" : "🤖 Kiran"}
            </button>
          )}
        </div>
      </div>

      {/* ─── INLINE ERROR / VAULT TOAST STRIP ─── */}
      {errorMsg && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "5px 10px",
            background: "color-mix(in srgb, var(--pigment-vermilion) 12%, var(--bg-surface))",
            borderBottom: "1px solid var(--pigment-vermilion)",
            color: "var(--pigment-vermilion)",
            fontSize: 11.5,
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          <span>{errorMsg}</span>
          <button type="button" className="micro-action-btn" onClick={() => setErrorMsg(null)}>
            ✕
          </button>
        </div>
      )}

      {/* ─── 🤖 LIVE KIRAN ACTION TICKER STRIP ─── */}
      {visibleAction && !signInActive && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "4px 12px",
            background: "color-mix(in srgb, var(--agent-accent) 11%, var(--bg-elevated))",
            borderBottom: "1px solid var(--agent-accent)",
            fontSize: 11.5,
            fontWeight: 700,
            color: "var(--ink-primary)",
            flexShrink: 0,
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: "var(--agent-accent)",
                boxShadow: "0 0 0 3px color-mix(in srgb, var(--agent-accent) 28%, transparent)",
                flexShrink: 0,
              }}
            />
            <span style={{ color: "var(--agent-accent)", fontWeight: 900 }}>Kiran Live</span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {visibleAction.label || `${visibleAction.kind} action`}
            </span>
          </span>
          <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", flexShrink: 0 }}>
            {followKiran ? "Following live" : "Background"}
          </span>
        </div>
      )}

      {/* ─── 🔑 GOOGLE / OAUTH CLEAN CHROME SIGN-IN CALLOUT ─── */}
      {!signInActive && isOAuthOrSignInPage && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "6px 12px",
            background: "color-mix(in srgb, var(--pigment-turmeric) 12%, var(--bg-elevated))",
            borderBottom: "1px solid var(--border-subtle)",
            borderLeft: "4px solid var(--pigment-turmeric)",
            flexWrap: "wrap",
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--ink-primary)", flex: 1, minWidth: 200 }}>
            🔑 Using <b>Sign in with Google</b>, Apple, or Passkeys? Open a genuine Chrome window once on Neev&apos;s shared profile — Neev resumes automatically when you close it.
          </span>
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            disabled={signInBusy}
            style={{ padding: "4px 10px", fontSize: 11 }}
            onClick={() => void handleOpenCleanSignIn()}
          >
            {signInBusy ? "Opening Chrome…" : "🔑 Sign In in Real Chrome"}
          </button>
        </div>
      )}

      {/* ─── 🧑‍💻 YOU DRIVING HANDOFF BANNER (2FA / CAPTCHA / CHECKOUT) ─── */}
      {handoffBanner && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "7px 12px",
            background: "color-mix(in srgb, var(--agent-accent) 16%, var(--bg-elevated))",
            borderBottom: "1.5px solid var(--border-strong)",
            borderLeft: "4px solid var(--agent-accent)",
            flexWrap: "wrap",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0, flex: 1 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: "var(--ink-primary)" }}>
              ⏸ Kiran paused for your step (2FA / Sign-In / Checkout). Complete it below, then hand control back.
            </span>
            {handoffBanner.reason && (
              <span style={{ fontSize: 11, color: "var(--ink-secondary)", fontWeight: 600 }}>
                Note: {handoffBanner.reason}
              </span>
            )}
          </div>
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            style={{ padding: "4px 11px", fontSize: 11.5 }}
            onClick={() => void handleHandBackToKiran()}
          >
            ✓ Done — Hand Back to Kiran
          </button>
        </div>
      )}

      {/* ─── MAIN BROWSER VIEWPORT ─── */}
      <div
        ref={viewportRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onContextMenu={(e) => {
          if (!isNative && !renderDirectIframe) e.preventDefault();
        }}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          background: hasAnyTabs ? "#12100E" : "var(--bg-ground)",
          overflow: "hidden",
          outline: "none",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {/* ACTIVE REAL CHROME SIGN-IN HANDOFF STATE */}
        {signInActive ? (
          <div
            className="neev-card"
            style={{
              maxWidth: 500,
              width: "calc(100% - 32px)",
              padding: "26px 24px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 14,
              background: "var(--bg-elevated)",
            }}
          >
            <SectionLabel>Shared Profile Sign-In · Genuine Google Chrome</SectionLabel>
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800 }}>
              🔑 Real Google Chrome Is Open on Your Desktop
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
              Complete your <b>Google OAuth</b>, <b>Passkey</b>, or <b>2FA</b> sign-in in the Chrome window that just opened.
              The moment you close Chrome, Neev will automatically reconnect with your signed-in session — or click below to resume immediately.
            </p>
            {props.browser.signInSession?.url && (
              <div
                className="mono"
                style={{
                  fontSize: 11,
                  padding: "4px 10px",
                  borderRadius: 4,
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--ink-muted)",
                  maxWidth: "100%",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {props.browser.signInSession.url}
              </div>
            )}
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              disabled={signInBusy}
              onClick={() => void handleResumeAfterSignIn()}
              style={{ padding: "8px 16px", fontSize: 12.5 }}
            >
              {signInBusy ? "Resuming Neev Browser…" : "✓ I Signed In — Resume in Neev"}
            </button>
          </div>
        ) : !hasAnyTabs ? (
          <div
            className="neev-card"
            style={{
              maxWidth: 520,
              width: "calc(100% - 32px)",
              padding: "24px 22px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 14,
            }}
          >
            <SectionLabel>
              {isNative ? "Native GPU Chromium Stage · Persistent Profile" : "Unified Browser · 60 FPS Hybrid Stage"}
            </SectionLabel>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, letterSpacing: "-0.015em" }}>
              Web, Interactive Files, Kiran Apps &amp; 3D Studio
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55, maxWidth: 430 }}>
              Open any website, local viewer, Kiran-built custom app, or Tvashter 3D workspace right beside chat. Toggle{" "}
              <b>✦ Co-Design</b> anytime to visually point, sketch, tweak, or lock elements.
            </p>

            {/* Primary 1-Click Launch Pills */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <button
                type="button"
                className="neev-btn neev-btn-accent"
                disabled={launching || (!isNative && !props.browser.available)}
                onClick={() => void openOrNavigate("https://www.google.com", { newTab: true, driver: "user" })}
              >
                {launching ? "Opening…" : "🌐 Open Google"}
              </button>
              <button type="button" className="neev-btn" onClick={props.onOpenTvashter}>
                Launch 🧊 Tvashter 3D Studio
              </button>
            </div>

            {/* Quick Sites */}
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", justifyContent: "center" }}>
              {QUICK_LAUNCH_SITES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  className="micro-action-btn"
                  disabled={launching || (!isNative && !props.browser.available)}
                  onClick={() => void openOrNavigate(s.url, { newTab: true, driver: "user" })}
                  style={{
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-elevated)",
                    padding: "4px 9px",
                    fontSize: 11.5,
                  }}
                >
                  {s.icon} {s.label}
                </button>
              ))}
            </div>

            {/* Kiran-Built Custom Apps */}
            {props.customApps.length > 0 && (
              <div
                style={{
                  width: "100%",
                  borderTop: "1px solid var(--border-subtle)",
                  paddingTop: 12,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <span
                  className="tabular"
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    letterSpacing: "0.08em",
                    color: "var(--ink-muted)",
                    textTransform: "uppercase",
                  }}
                >
                  ⚡ Kiran Custom Apps
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                  {props.customApps.map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      className="neev-btn"
                      style={{ padding: "5px 10px", fontSize: 11.5 }}
                      onClick={() => void openOrNavigate(`/app/${encodeURIComponent(app.id)}`, { newTab: true })}
                      title={app.description}
                    >
                      <span>{app.icon || "⚡"}</span>
                      <span>{app.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : isNative ? (
          /* ELECTRON NATIVE WEBCONTENTSVIEW STAGE */
          <div style={{ position: "relative", width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
            {coDesignNeedsOverlay && frozenNativeFrame ? (
              <img
                ref={imgRef}
                src={frozenNativeFrame.dataUrl}
                alt={activeTab?.title ?? "Native Stage Frame"}
                draggable={false}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  display: "block",
                  userSelect: "none",
                }}
              />
            ) : props.suspendedForOverlay ? (
              <div className="tabular" style={{ color: "var(--ink-muted)", fontSize: 12 }}>
                Native browser paused while overlay is open…
              </div>
            ) : (
              /* Native WebContentsView paints directly over this exact ResizeObserver box */
              <div className="tabular" style={{ color: "rgba(250, 247, 241, 0.5)", fontSize: 11.5 }}>
                Native Chromium GPU surface active
              </div>
            )}
          </div>
        ) : renderDirectIframe && activeTab ? (
          /* WEB MODE: INSTANT 60 FPS DIRECT IFRAME (Local /view/, /app/, Tvashter 3D) */
          <iframe
            key={`${activeTab.id}:${activeLocalTabRecord?.reloadKey ?? 0}`}
            ref={iframeRef}
            src={resolveAbsoluteUrl(activeTab.url)}
            title={activeTab.title}
            style={{
              width: "100%",
              height: "100%",
              border: "none",
              background: "var(--bg-ground)",
              display: "block",
            }}
          />
        ) : (
          /* WEB MODE: REAL CHROMIUM CDP LIVE STREAM + AGENT CURSOR */
          <div style={{ position: "relative", width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
            {frame ? (
              <>
                <img
                  ref={imgRef}
                  src={`data:image/jpeg;base64,${frame.dataBase64}`}
                  alt={activeTab?.title ?? "Shared Browser"}
                  draggable={false}
                  onMouseDown={coDesignNeedsOverlay ? undefined : handleMouseDown}
                  onMouseUp={coDesignNeedsOverlay ? undefined : handleMouseUp}
                  onMouseMove={coDesignNeedsOverlay ? undefined : handleMouseMove}
                  onWheel={coDesignNeedsOverlay ? undefined : handleWheel}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                    cursor: coDesignNeedsOverlay ? "crosshair" : "pointer",
                    userSelect: "none",
                  }}
                />

                {/* Live Terracotta Agent Cursor & Click Ripple */}
                {clickCursor && typeof clickCursor.x === "number" && typeof clickCursor.y === "number" && (
                  <div
                    style={{
                      position: "absolute",
                      left: `${(clickCursor.x / (clickCursor.viewportWidth || frame.width || 1280)) * 100}%`,
                      top: `${(clickCursor.y / (clickCursor.viewportHeight || frame.height || 800)) * 100}%`,
                      pointerEvents: "none",
                      zIndex: 20,
                      transform: "translate(-50%, -50%)",
                      opacity: clickCursorVisible ? 1 : 0,
                      transition:
                        "left 240ms cubic-bezier(0.22, 1, 0.36, 1), top 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease",
                    }}
                  >
                    <div key={clickCursor.id} className="agent-click-ripple" />
                    <div
                      style={{
                        position: "relative",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "3px 8px",
                        borderRadius: 999,
                        background: "var(--agent-accent)",
                        color: "#FAF7F1",
                        border: "1.5px solid #1A1614",
                        boxShadow: "0 2px 0 #1A1614",
                        fontSize: 10.5,
                        fontWeight: 800,
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span>K · Kiran</span>
                      {clickCursor.label && <span style={{ fontWeight: 700, opacity: 0.92 }}>{clickCursor.label}</span>}
                    </div>
                  </div>
                )}

                {visibleAction && visibleAction.kind !== "click" && (
                  <div
                    style={{
                      position: "absolute",
                      top: 10,
                      right: 10,
                      zIndex: 20,
                      pointerEvents: "none",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 10px",
                      borderRadius: 4,
                      background: "var(--agent-accent)",
                      color: "#FAF7F1",
                      border: "1.5px solid #1A1614",
                      boxShadow: "0 2px 0 #1A1614",
                      fontSize: 11,
                      fontWeight: 800,
                    }}
                  >
                    <span>● Kiran:</span>
                    <span>{visibleAction.label}</span>
                  </div>
                )}
              </>
            ) : (
              <div className="tabular" style={{ color: "#FAF7F1", fontSize: 12.5, opacity: 0.8 }}>
                {launching ? "Booting Real Chromium…" : "Rendering live Chromium frame…"}
              </div>
            )}
          </div>
        )}

        {/* ─── 8-TOOL UNIVERSAL CO-DESIGN OVERLAY + FLOATING BAR ─── */}
        {hasAnyTabs && (
          <CoDesignToolbar
            enabled={coDesignEnabled}
            activeTool={activeTool}
            onSelectTool={(t) => void handleSelectCoDesignTool(t)}
            onClose={() => {
              setCoDesignEnabled(false);
              setActiveTool("off");
              setCompareOverlay(null);
            }}
            tabId={activeTab?.id}
            tabUrl={activeTab?.url}
            viewport={coDesignViewport}
            usesContainMedia={!renderDirectIframe}
            getBaseImageElement={() => imgRef.current}
            adapter={coDesignAdapter}
            lockedElements={props.lockedElements}
            onLocksChanged={props.onLocksChanged}
            onAddFeedbackChip={props.onAddFeedbackChip}
            onOpenCompare={(pair, allPairs) => {
              setCompareOverlay({ pair, pairs: allPairs ?? [pair] });
              setActiveTool("off");
            }}
            hideFloatingBar={dockNativeBarBelowViewport}
          />
        )}

        {/* ─── FULL-STAGE BEFORE / AFTER SPLIT COMPARE OVERLAY ─── */}
        {compareOverlay && (
          <BeforeAfterCompare
            pair={compareOverlay.pair}
            pairs={compareOverlay.pairs}
            onSelectPair={(next) => setCompareOverlay((cur) => (cur ? { ...cur, pair: next } : null))}
            onClose={() => setCompareOverlay(null)}
          />
        )}
      </div>

      {/* DOCKED CO-DESIGN BAR FOR ELECTRON NATIVE MODE WHEN BROWSING (activeTool === "off") */}
      {dockNativeBarBelowViewport && hasAnyTabs && (
        <CoDesignPillBar
          activeTool={activeTool}
          onSelectTool={(t) => void handleSelectCoDesignTool(t)}
          onClose={() => {
            setCoDesignEnabled(false);
            setActiveTool("off");
          }}
          lockedCount={props.lockedElements.length}
          docked
        />
      )}

      {/* SET-OF-MARKS CAPTURE BAR */}
      {marksCapture && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "4px 10px",
            background: "var(--bg-surface)",
            borderTop: "1px solid var(--border-subtle)",
            fontSize: 11,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
            <span style={{ fontWeight: 800, color: "var(--agent-accent)", flexShrink: 0 }}>📸 Marks</span>
            <span
              className="tabular"
              title={marksCapture.path || marksCapture.text}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 10.5,
                color: "var(--ink-secondary)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {marksCapture.path || marksCapture.text}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "2px 8px", fontSize: 10.5 }}
              onClick={handleSendMarksToChat}
            >
              Attach to Chat ↳
            </button>
            <button
              type="button"
              className="micro-action-btn"
              style={{ padding: "2px 5px", fontSize: 10 }}
              onClick={() => setMarksCapture(null)}
              title="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* COLLAPSIBLE XHR / FETCH NET LOG DRAWER */}
      {netOpen && (
        <div
          style={{
            flexShrink: 0,
            maxHeight: 138,
            display: "flex",
            flexDirection: "column",
            borderTop: "1px solid var(--border-strong)",
            background: "var(--bg-surface)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "3px 8px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "var(--bg-rail)",
              fontSize: 10.5,
              fontWeight: 800,
            }}
          >
            <span className="tabular" style={{ color: "var(--ink-secondary)" }}>
              XHR / FETCH NETWORK LOG
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="micro-action-btn"
                style={{ padding: "1px 6px", fontSize: 10 }}
                disabled={cmdBusy === "net"}
                onClick={() => void fetchNetLog()}
              >
                {cmdBusy === "net" ? "…" : "↻ Refresh"}
              </button>
              <button
                type="button"
                className="micro-action-btn"
                style={{ padding: "1px 5px", fontSize: 10 }}
                onClick={() => setNetOpen(false)}
              >
                ✕
              </button>
            </div>
          </div>
          <div
            style={{
              overflowY: "auto",
              padding: "4px 8px",
              fontFamily: "var(--font-mono)",
              fontSize: 10.5,
              lineHeight: 1.45,
              background: "var(--bg-inset)",
            }}
          >
            {netEntries.length > 0 ? (
              netEntries.map((entry, idx) => (
                <div
                  key={`${entry.url ?? idx}-${idx}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "1px 0",
                    borderBottom: idx < netEntries.length - 1 ? "1px solid var(--border-subtle)" : "none",
                  }}
                >
                  <span className="tabular" style={{ fontWeight: 800, minWidth: 30, color: statusCodeColor(entry.status) }}>
                    {entry.status ?? "—"}
                  </span>
                  <span style={{ fontWeight: 700, minWidth: 38, color: "var(--ink-primary)" }}>
                    {(entry.method || "GET").toUpperCase()}
                  </span>
                  <span
                    title={entry.url}
                    style={{
                      flex: 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {entry.url || "(unknown)"}
                  </span>
                  {typeof entry.durationMs === "number" && (
                    <span className="tabular" style={{ color: "var(--ink-muted)", flexShrink: 0 }}>
                      {Math.round(entry.durationMs)}ms
                    </span>
                  )}
                </div>
              ))
            ) : netRawText.trim() ? (
              <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", color: "var(--ink-secondary)" }}>
                {netRawText.trim()}
              </div>
            ) : (
              <div style={{ color: "var(--ink-muted)" }}>
                {cmdBusy === "net" ? "Loading recent XHR/fetch requests…" : "No recent XHR/fetch requests recorded yet."}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── COMPACT STATUS FOOTER STRIP (28px) ─── */}
      <div
        style={{
          height: 28,
          minHeight: 28,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "0 8px",
          background: "var(--bg-surface)",
          borderTop: "1px solid var(--border-subtle)",
          fontSize: 11,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
          {isNative ? (
            <span
              className="tabular"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "1px 7px",
                borderRadius: 999,
                background: "color-mix(in srgb, var(--pigment-emerald) 15%, var(--bg-elevated))",
                border: "1px solid var(--pigment-emerald)",
                color: "var(--pigment-emerald)",
                fontSize: 10,
                fontWeight: 800,
                flexShrink: 0,
              }}
            >
              ⚡ Native GPU
            </span>
          ) : renderDirectIframe ? (
            <span
              className="tabular"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "1px 7px",
                borderRadius: 999,
                background: "color-mix(in srgb, var(--pigment-emerald) 15%, var(--bg-elevated))",
                border: "1px solid var(--pigment-emerald)",
                color: "var(--pigment-emerald)",
                fontSize: 10,
                fontWeight: 800,
                flexShrink: 0,
              }}
            >
              ⚡ Direct 60 FPS
            </span>
          ) : (
            <StatusDot
              tone={
                visibleAction
                  ? "vermilion"
                  : activeTab?.private
                    ? "turmeric"
                    : props.browser.running
                      ? "emerald"
                      : "muted"
              }
            />
          )}

          <span
            className="tabular"
            style={{
              color:
                statusNotice?.tone === "err"
                  ? "var(--pigment-vermilion)"
                  : statusNotice?.tone === "warn"
                    ? "var(--pigment-turmeric)"
                    : statusNotice?.tone === "ok"
                      ? "var(--pigment-emerald)"
                      : visibleAction
                        ? "var(--ink-primary)"
                        : "var(--ink-secondary)",
              fontWeight: statusNotice || visibleAction ? 800 : 600,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {statusNotice
              ? statusNotice.text
              : lastActionSummary
                ? `Kiran: ${lastActionSummary}`
                : isNative
                  ? "WebContentsView ready"
                  : renderDirectIframe
                    ? "Local interactive surface · zero stream latency"
                    : props.browser.running
                      ? "Real Chromium (Pipe CDP) connected"
                      : "Ready"}
          </span>
        </div>

        {/* Right-side Engine Switch & neev-browser Quick Actions */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {!isNative && activeTab && isLocalIframeEligible(activeTab.url, props.tvashter) && (
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "1px 7px", fontSize: 10.5 }}
              onClick={() => void handleToggleIframeCdp()}
              title={
                renderDirectIframe
                  ? "Switch to Chromium CDP live stream (for full CDP automation)"
                  : "Switch back to zero-latency 60 FPS direct iframe"
              }
            >
              {renderDirectIframe ? "Use CDP Stream" : "⚡ 60 FPS Iframe"}
            </button>
          )}

          {!isNative && activeTab?.source === "cdp" && !renderDirectIframe && (
            <>
              <button
                type="button"
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)", padding: "1px 7px", fontSize: 10.5 }}
                disabled={activeTab.private || cmdBusy !== null}
                onClick={() => void handleDismissPopup()}
                title="Auto-dismiss cookie banners, modals, and popups"
              >
                {cmdBusy === "dismiss" ? "Dismissing…" : "Dismiss Popup"}
              </button>
              <button
                type="button"
                className="micro-action-btn"
                style={{
                  border: marksCapture ? "1px solid var(--agent-accent)" : "1px solid var(--border-subtle)",
                  padding: "1px 7px",
                  fontSize: 10.5,
                  color: marksCapture ? "var(--agent-accent)" : undefined,
                }}
                disabled={activeTab.private || cmdBusy !== null}
                onClick={() => void handleCaptureMarks()}
                title="Capture Set-of-Marks annotated screenshot"
              >
                {cmdBusy === "marks" ? "Capturing…" : "📸 Marks"}
              </button>
              <button
                type="button"
                className="micro-action-btn"
                style={{
                  border: netOpen ? "1px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                  background: netOpen ? "var(--bg-elevated)" : undefined,
                  fontWeight: netOpen ? 800 : undefined,
                  padding: "1px 7px",
                  fontSize: 10.5,
                }}
                disabled={activeTab.private}
                onClick={() => void handleToggleNetLog()}
                title="Toggle recent XHR/fetch network log drawer"
              >
                {netOpen ? "Net Log ▾" : "Net Log"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
