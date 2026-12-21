import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  inferViewportKindFromUrl,
  type BrowserAgentAction,
  type LockedUiElement,
  type UiFeedbackChip,
  type ViewportKind,
} from "@neev/core";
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
import { ViewportDiffOverlay } from "./ViewportDiffOverlay.tsx";

export interface ViewportAsset {
  id: string;
  url: string;
  tabId?: string;
  kind: ViewportKind;
  title: string;
  reason?: string;
  handoffToUser?: boolean;
  beforeUrl?: string;
  undoId?: string;
  version: number;
  updatedAt: number;
}

const STUDIO_BADGE: Record<ViewportKind, { icon: string; label: string }> = {
  product: { icon: "🧊", label: "3D Viewer" },
  image: { icon: "🖼️", label: "Visual Studio" },
  document: { icon: "📄", label: "Document Studio" },
  preview: { icon: "✨", label: "Preview Studio" },
  handoff: { icon: "🔐", label: "Needs You" },
  peek: { icon: "👁", label: "Live Peek" },
};

function rawDownloadUrlFromView(url?: string): string | null {
  if (!url) return null;
  const match = /\/view\/([^/]+)\/(.+?)(?:[?#].*)?$/.exec(url);
  if (!match) return null;
  const root = decodeURIComponent(match[1]!);
  const path = match[2]!
    .split("/")
    .map((seg) => decodeURIComponent(seg))
    .join("/");
  return `/api/files/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&download=1`;
}

export interface UnifiedBrowserStageProps {
  visible: boolean;
  agentName?: string;
  browser: BrowserStatusPayload;
  customApps: CustomAppManifestPayload[];
  pendingUrl: { id: number; url: string; tabId?: string; handoffToUser?: boolean; reason?: string; viewportKind?: ViewportKind; title?: string; authMethod?: string } | null;
  sessionAssets?: ViewportAsset[];
  activeAssetId?: string | null;
  refreshingAssetId?: string | null;
  onSelectAsset?: (asset: ViewportAsset) => void;
  onHandBackComplete?: () => void;
  onUndoAsset?: (undoId: string, asset: ViewportAsset) => Promise<void>;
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
  onTabCountChange?: (count: number) => void;
  onDocumentContextChange?: (ctx: {
    rootId?: string;
    path?: string;
    page?: number;
    selectionSnippet?: string;
    selectedRows?: number[];
  } | null) => void;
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

function isLocalIframeEligible(url: string): boolean {
  return isLocalFileViewerUrl(url) || isLocalCustomAppUrl(url);
}

function tabIconForUrl(url: string): string {
  if (isLocalCustomAppUrl(url)) return "⚡";
  if (isLocalFileViewerUrl(url)) return "📄";
  return "🌐";
}

function friendlyTitleForUrl(url: string, customApps: CustomAppManifestPayload[]): string {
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
  const agentName = props.agentName || "Kiran";
  const [navPopoverOpen, setNavPopoverOpen] = useState(false);
  const [assetMenuOpen, setAssetMenuOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [previewWidthMode, setPreviewWidthMode] = useState<"desktop" | "mobile">("desktop");
  const lastAssetVersionRef = useRef<string>("");

  // Electron Native tab state (used strictly for local /view/ and /app/ interactive surfaces)
  const [nativeTabs, setNativeTabs] = useState<StageTabInfo[]>([]);
  const [nativeActiveTabId, setNativeActiveTabId] = useState<string | null>(null);
  const [nativeDriver, setNativeDriver] = useState<"agent" | "user">("user");
  const [activeSurface, setActiveSurface] = useState<"native" | "cdp">("cdp");
  const [frozenNativeFrame, setFrozenNativeFrame] = useState<{
    dataUrl: string;
    width: number;
    height: number;
  } | null>(null);

  // Web mode local direct-iframe tabs (instant 60 FPS for /view/ documents and /app/ apps)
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
  const [handoffBanner, setHandoffBanner] = useState<{ reason?: string; tabId?: string; authMethod?: string } | null>(null);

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

  // Build unified tab list across local GPU views + shared daemon Chromium (zero split-brain in Desktop!)
  const unifiedTabs: UnifiedTabView[] = useMemo(() => {
    if (isNative) {
      const preferNative =
        (activeSurface === "native" && nativeTabs.length > 0) ||
        (props.browser.tabs.length === 0 && nativeTabs.length > 0);
      const nativeMapped: UnifiedTabView[] = nativeTabs.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title || friendlyTitleForUrl(t.url, props.customApps),
        active: preferNative && (t.id === nativeActiveTabId || t.active),
        source: "native" as const,
        driver: nativeDriver,
        private: false,
        loading: t.loading,
        canGoBack: t.canGoBack,
        canGoForward: t.canGoForward,
      }));
      const cdpMapped: UnifiedTabView[] = props.browser.tabs.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title || friendlyTitleForUrl(t.url, props.customApps),
        active: !preferNative && (t.id === props.browser.activeTabId || t.active),
        source: "cdp" as const,
        driver: t.driver,
        private: t.private,
      }));
      return [...nativeMapped, ...cdpMapped];
    }

    const cdpTabs: UnifiedTabView[] = props.browser.tabs.map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title || friendlyTitleForUrl(t.url, props.customApps),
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
    activeSurface,
    nativeTabs,
    nativeActiveTabId,
    nativeDriver,
    props.browser.tabs,
    props.browser.activeTabId,
    props.customApps,
    localTabs,
    activeLocalTabId,
  ]);

  const activeTab: UnifiedTabView | null = useMemo(() => {
    return unifiedTabs.find((t) => t.active) ?? unifiedTabs[0] ?? null;
  }, [unifiedTabs]);

  // True ONLY when Electron's native WebContentsView owns the currently active tab (local viewers / 3D)
  const isActiveNative = Boolean(isNative && activeTab?.source === "native");

  useEffect(() => {
    props.onTabCountChange?.(unifiedTabs.length);
  }, [unifiedTabs.length, props.onTabCountChange]);

  const activeLocalTabRecord = useMemo(
    () => (activeTab?.source === "local" ? localTabs.find((t) => t.id === activeTab.id) ?? null : null),
    [activeTab, localTabs],
  );

  // Decide whether Web mode renders a crisp 60 FPS direct iframe vs Chromium CDP stream
  const renderDirectIframe = useMemo(() => {
    if (isActiveNative || !activeTab) return false;
    if (activeTab.source === "local") return true;
    return isLocalIframeEligible(activeTab.url) && !forceCdpTabs[activeTab.id];
  }, [isActiveNative, activeTab, forceCdpTabs]);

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
      const source = raw.source === "document" ? "document" : "browser";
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
      isActiveNative &&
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

    if (!props.visible || !isActiveNative) {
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
    isActiveNative,
    nativeTabs.length,
    nativeActiveTabId,
    props.isMaximized,
    handoffBanner,
    errorMsg,
    coDesignEnabled,
    frozenNativeFrame,
    refreshFrozenNativeFrame,
  ]);

  // Measure viewport container size (for iframe Co-Design + CDP ResizeObserver across Web & Desktop!)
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

      if (!isActiveNative && props.visible && props.browser.running && !renderDirectIframe) {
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
  }, [isActiveNative, props.visible, props.browser.running, renderDirectIframe]);

  // ─── Web/CDP Live SSE Frame Subscription (Active for all external web tabs in both Web & Desktop!) ──
  useEffect(() => {
    if (isActiveNative || !props.visible || !props.browser.running || renderDirectIframe) {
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
  }, [isActiveNative, props.visible, props.browser.running, renderDirectIframe, activeTab?.id, activeTab?.source, props.browser.activeTabId]);

  // ─── Host postMessage bridge for direct iframe custom apps (/app/) & file viewers (/view/) ───
  useEffect(() => {
    if (isActiveNative || !renderDirectIframe) return;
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

      if (msg.source === "neev-viewer" && msg.method === "contextChanged") {
        const p = (msg.params ?? msg) as Record<string, unknown>;
        const rawRows = Array.isArray(p.selectedRows)
          ? p.selectedRows.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
          : undefined;
        props.onDocumentContextChange?.({
          rootId: typeof p.rootId === "string" ? p.rootId : undefined,
          path: typeof p.path === "string" ? p.path : undefined,
          page: typeof p.page === "number" ? p.page : undefined,
          selectionSnippet: typeof p.selectionSnippet === "string" ? p.selectionSnippet : undefined,
          selectedRows: rawRows && rawRows.length > 0 ? rawRows : undefined,
        });
        return;
      }

      if (msg.source === "neev-viewer" && msg.method === "askKiran") {
        const p = (msg.params ?? msg) as Record<string, unknown>;
        const prompt = typeof p.prompt === "string" ? p.prompt : typeof msg.prompt === "string" ? msg.prompt : "";
        const filePath = typeof p.filePath === "string" ? p.filePath : undefined;
        const rangeLabel = typeof p.rangeLabel === "string" ? p.rangeLabel : undefined;
        const selectionText = typeof p.selectionText === "string" ? p.selectionText : undefined;
        const label =
          typeof p.label === "string" && p.label.trim()
            ? p.label.trim()
            : rangeLabel
              ? `${activeTab?.title || "Doc"} · ${rangeLabel}`
              : `Doc note (${activeTab?.title || "Viewer"})`;
        if (prompt || selectionText) {
          props.onAddFeedbackChip({
            kind: selectionText || rangeLabel ? "doc_selection" : "pick",
            source: "document",
            tabId: activeTab?.id,
            url: activeTab?.url,
            label,
            ...(filePath ? { filePath } : {}),
            ...(rangeLabel ? { rangeLabel } : {}),
            ...(selectionText ? { selectionText } : {}),
            ...(prompt ? { note: prompt } : {}),
          });
        }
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
  }, [isActiveNative, renderDirectIframe, activeTab?.id, activeTab?.url, activeTab?.title, props.onAddFeedbackChip, props.onDocumentContextChange, props.onRefresh]);

  // Report active local document path to Eye Sync whenever Viewport switches tabs/files
  useEffect(() => {
    if (!props.visible || !activeTab?.url) {
      props.onDocumentContextChange?.(null);
      return;
    }
    const m = /\/view\/([^/]+)\/(.+?)(?:[?#].*)?$/.exec(activeTab.url);
    if (m) {
      const rootId = decodeURIComponent(m[1]!);
      const relPath = m[2]!
        .split("/")
        .map((seg) => decodeURIComponent(seg))
        .join("/");
      props.onDocumentContextChange?.({ rootId, path: `${rootId}/${relPath}` });
    } else {
      props.onDocumentContextChange?.(null);
    }
  }, [props.visible, activeTab?.url, props.onDocumentContextChange]);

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

    // Live Follow-Kiran: auto-switch onto Kiran's active shared Chrome tab & refresh frame (works in Web AND Desktop!)
    if (followKiran) {
      setActiveLocalTabId(null);
      setActiveSurface("cdp");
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
  }, [props.lastAgentAction?.id, followKiran]);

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
        title: opts?.title || friendlyTitleForUrl(normalized, props.customApps),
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
    [localTabs, props.customApps],
  );

  const openOrNavigate = useCallback(
    async (rawTarget: string, opts?: { newTab?: boolean; driver?: "agent" | "user" }) => {
      const normalized = normalizeAddressInput(rawTarget);
      setErrorMsg(null);

      // Local Neev viewers (/view/, /app/): use Electron native GPU view in Desktop, or direct iframe in Web
      if (isLocalIframeEligible(normalized)) {
        if (nativeStage) {
          const absUrl = resolveAbsoluteUrl(normalized);
          setLaunching(true);
          try {
            setActiveSurface("native");
            if (!opts?.newTab && nativeActiveTabId && nativeTabs.length > 0 && activeTab?.source === "native") {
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
        if (!opts?.newTab && activeLocalTabRecord) {
          setLocalTabs((prev) =>
            prev.map((t) => {
              if (t.id !== activeLocalTabRecord.id) return t;
              const nextHistory = [...t.history.slice(0, t.historyIndex + 1), normalized];
              return {
                ...t,
                url: normalized,
                title: friendlyTitleForUrl(normalized, props.customApps),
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

      // ALL external web URLs (in BOTH Desktop & Web) go through Neev's single shared Real Chromium profile!
      setLaunching(true);
      try {
        setActiveLocalTabId(null);
        setActiveSurface("cdp");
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
      setHandoffBanner({ reason: p.reason, tabId: p.tabId, authMethod: p.authMethod });
      if (isActiveNative) setNativeDriver("user");
    }

    // If a specific shared Chromium tabId is targeted (e.g. Kiran ran neev-browser click/open/type or handoff),
    // immediately follow it in BOTH Web & Desktop!
    if (p.tabId) {
      const matchedTab = props.browser.tabs.find((t) => t.id === p.tabId);
      if (matchedTab || !p.url) {
        if (followKiran || p.handoffToUser) {
          setActiveLocalTabId(null);
          setActiveSurface("cdp");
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
    const normalized = normalizeAddressInput(p.url);

    // Local viewers/apps in Electron Native mode use native GPU stage
    if (nativeStage && isLocalIframeEligible(normalized)) {
      const absUrl = resolveAbsoluteUrl(normalized);
      setActiveSurface("native");
      const existing = nativeTabs.find((t) => t.url === absUrl);
      if (existing) {
        setNativeActiveTabId(existing.id);
        void nativeStage.selectTab(existing.id);
      } else {
        void openOrNavigate(p.url, { newTab: true, driver: p.handoffToUser ? "user" : "agent" });
      }
      return;
    }

    // Reuse matching shared Chromium tab or open in appropriate engine
    const existingCdp = props.browser.tabs.find((t) => t.url === normalized);
    if (existingCdp) {
      setActiveLocalTabId(null);
      setActiveSurface("cdp");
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
  }, [props.pendingUrl, isActiveNative, nativeStage, nativeTabs, props.browser.tabs, props.onRefresh, openOrNavigate, followKiran]);

  // ─── Tab Strip Actions ────────────────────────────────────────────────────────────────────────
  const handleSelectTab = (tab: UnifiedTabView) => {
    setCompareOverlay(null);
    if (tab.source === "native" && nativeStage) {
      setActiveSurface("native");
      setNativeActiveTabId(tab.id);
      void nativeStage.selectTab(tab.id);
      return;
    }
    if (tab.source === "local") {
      setActiveLocalTabId(tab.id);
      return;
    }
    setActiveLocalTabId(null);
    setActiveSurface("cdp");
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
    void api
      .browserCloseTab(tab.id)
      .then(() => props.onRefresh())
      .catch(() => {
        props.onRefresh();
      });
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
            return { ...t, historyIndex: idx, url, title: friendlyTitleForUrl(url, props.customApps) };
          }
          if (action === "forward" && t.historyIndex < t.history.length - 1) {
            const idx = t.historyIndex + 1;
            const url = t.history[idx] ?? t.url;
            return { ...t, historyIndex: idx, url, title: friendlyTitleForUrl(url, props.customApps) };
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
    if (nextDriver === "agent") {
      // Unified Hand-Back path: always resolves active handoffs & resumes waiting tasks
      await handleHandBackToKiran();
      return;
    }
    if (activeTab.source === "native") {
      setNativeDriver(nextDriver);
      showNotice("You are now driving");
      return;
    }
    if (activeTab.source === "local") {
      setLocalTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, driver: nextDriver } : t)));
      return;
    }
    try {
      await api.browserSetDriver(activeTab.id, nextDriver);
      props.onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const effectiveHandoff = handoffBanner || (props.browser.activeHandoff
    ? {
        reason: props.browser.activeHandoff.reason,
        tabId: props.browser.activeHandoff.tabId || undefined,
        needsMeId: props.browser.activeHandoff.needsMeId,
        handoffMode: props.browser.activeHandoff.handoffMode,
        authMethod: props.browser.activeHandoff.authMethod || undefined,
      }
    : null);

  const wasGuidedOpenRef = useRef(false);
  useEffect(() => {
    const active = props.browser.activeHandoff;
    if (active?.handoffMode === "guided") {
      wasGuidedOpenRef.current = true;
    } else if (!active && wasGuidedOpenRef.current) {
      wasGuidedOpenRef.current = false;
      setHandoffBanner(null);
      if (props.visible) {
        props.onHide();
      }
    }
  }, [props.browser.activeHandoff, props.visible]);

  const handleHandBackToKiran = async () => {
    const handoffTabId = effectiveHandoff?.tabId || (activeTab?.source === "cdp" ? activeTab.id : undefined);
    setHandoffBanner(null);
    if (activeTab?.source === "native") {
      setNativeDriver("agent");
    } else if (activeTab?.source === "local") {
      setLocalTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, driver: "agent" } : t)));
    }
    try {
      const res = await api.browserHandoffComplete(handoffTabId);
      props.onRefresh();
      showNotice(
        res.resumedTaskIds.length > 0
          ? `✓ Handed back to ${agentName} — resumed ${res.resumedTaskIds.length} waiting task`
          : `✓ Handed control back to ${agentName}`,
        "ok",
      );
    } catch {
      if (activeTab?.source === "cdp") {
        await api.browserSetDriver(activeTab.id, "agent").catch(() => {});
        props.onRefresh();
      }
      showNotice(`✓ Handed control back to ${agentName}`, "ok");
    }
    props.onHandBackComplete?.();
    if (activeKind === "handoff" || effectiveHandoff) {
      props.onHide();
    }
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
      setHandoffBanner(null);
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
      const res = await api.vaultBlindFill({
        approvedByHuman: true,
        ...(activeTab?.source === "cdp" ? { tabId: activeTab.id } : {}),
      });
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
    if (isActiveNative) {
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
  }, [isActiveNative, frozenNativeFrame, viewportBoxSize, renderDirectIframe, frame, props.browser.viewport]);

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
  const dockNativeBarBelowViewport = isActiveNative && coDesignEnabled && activeTool === "off" && !compareOverlay;
  const sessionAssets = props.sessionAssets ?? [];
  const activeAsset = useMemo(
    () =>
      sessionAssets.find((a) => a.id === props.activeAssetId) ??
      (activeTab ? sessionAssets.find((a) => a.url === activeTab.url || (a.tabId && a.tabId === activeTab.id)) : undefined) ??
      null,
    [sessionAssets, props.activeAssetId, activeTab],
  );
  const activeKind: ViewportKind = useMemo(() => {
    if (handoffBanner) return "handoff";
    if (activeAsset?.kind) return activeAsset.kind;
    if (activeTab?.url) return inferViewportKindFromUrl(activeTab.url, { handoffToUser: activeTab.driver === "user" && !isLocalIframeEligible(activeTab.url) });
    return "peek";
  }, [handoffBanner, activeAsset, activeTab]);
  const studioMeta = STUDIO_BADGE[activeKind];
  const isRefreshing = Boolean(activeAsset && props.refreshingAssetId && props.refreshingAssetId === activeAsset.id);
  const isWebViewport = activeKind === "handoff" || activeKind === "peek";
  const activeAssetIndex = activeAsset ? sessionAssets.findIndex((a) => a.id === activeAsset.id) : -1;
  const displayTitle =
    activeAsset?.title ||
    (activeTab ? activeTab.title || friendlyTitleForUrl(activeTab.url, props.customApps) : "Viewport");
  const downloadHref = rawDownloadUrlFromView(activeAsset?.url ?? activeTab?.url);

  // Seamless in-place reload when the same asset receives an update (v1 -> v2)
  useEffect(() => {
    if (!activeAsset) return;
    const sig = `${activeAsset.id}:v${activeAsset.version}`;
    if (lastAssetVersionRef.current && lastAssetVersionRef.current !== sig && lastAssetVersionRef.current.startsWith(`${activeAsset.id}:`)) {
      if (activeTab?.source === "local") {
        setLocalTabs((prev) =>
          prev.map((t) => (t.id === activeTab.id ? { ...t, reloadKey: t.reloadKey + 1 } : t)),
        );
      } else if (activeTab) {
        handleNavAction("reload");
      }
    }
    lastAssetVersionRef.current = sig;
  }, [activeAsset?.id, activeAsset?.version, activeTab]);

  // Close diff overlay if switching away from a document
  useEffect(() => {
    setDiffOpen(false);
    setAssetMenuOpen(false);
    if (activeKind !== "preview") setPreviewWidthMode("desktop");
  }, [activeAsset?.id, activeKind]);

  const activateDockTool = async (tool: CoDesignToolId) => {
    if (!coDesignEnabled) {
      setCoDesignEnabled(true);
    }
    await handleSelectCoDesignTool(activeTool === tool ? "off" : tool);
  };

  return (
    <div
      className="stage-glass-frame studio-vp-frame"
      style={{
        display: props.visible ? "flex" : "none",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        minHeight: 0,
        minWidth: 0,
        position: "relative",
        overflow: "hidden",
      }}
    >
      {/* ─── AGENT-FIRST ADAPTIVE STUDIO HEADER (Hidden during Guided Action Sheet for zero browser clutter!) ─── */}
      {!(effectiveHandoff && (activeKind === "handoff" || (effectiveHandoff as { handoffMode?: string }).handoffMode === "guided")) && (
      <div className="stage-semantic-bar studio-vp-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
          <span className={`vp-studio-badge is-${activeKind}`}>
            <span>{studioMeta.icon}</span>
            <span>{studioMeta.label}</span>
          </span>

          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="vp-studio-title" title={displayTitle}>
              {displayTitle}
              {activeAsset && activeAsset.version > 1 && (
                <span className="vp-version-pill tabular">v{activeAsset.version}</span>
              )}
            </div>
          </div>

          {/* Zero-Tab Asset Switcher Pill — ONLY shown when 2+ assets exist in session */}
          {sessionAssets.length >= 2 && (
            <button
              type="button"
              className={`stage-pill-action tabular ${assetMenuOpen ? "is-accent-soft" : ""}`}
              onClick={() => {
                setAssetMenuOpen((v) => !v);
                setNavPopoverOpen(false);
              }}
              title="Switch between assets created or opened in this session"
            >
              <span>{activeAssetIndex >= 0 ? `${activeAssetIndex + 1} of ${sessionAssets.length}` : `${sessionAssets.length} items`}</span>
              <span style={{ fontSize: 10, opacity: 0.7 }}>▾</span>
            </button>
          )}
        </div>

        {/* Serene Universal Actions */}
        <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
          <button
            type="button"
            className={`stage-pill-action ${props.eyeSync ? "is-accent-soft" : ""}`}
            onClick={props.onToggleEyeSync}
            title={
              props.eyeSync
                ? `Eye Sync ON — ${agentName} can see your active document/selection & webpage`
                : `Eye Sync OFF — ${agentName} will not see your Viewport context`
            }
          >
            {props.eyeSync ? "👁 Sync" : "🙈 Off"}
          </button>

          {activeKind === "product" && hasAnyTabs && (
            <button
              type="button"
              className="stage-pill-action"
              onClick={() => handleNavAction("reload")}
              title="Reload 3D Viewer"
              style={{ padding: "0 9px" }}
            >
              ↻
            </button>
          )}

          {isWebViewport && (
            <button
              type="button"
              className={`stage-pill-action ${navPopoverOpen ? "is-accent-soft" : ""}`}
              onClick={() => {
                setNavPopoverOpen((v) => !v);
                setAssetMenuOpen(false);
              }}
              title="Optional URL & browser controls"
              style={{ padding: "0 9px" }}
            >
              🌐
            </button>
          )}

          <button
            type="button"
            className={`stage-pill-action ${props.isMaximized ? "is-accent" : ""}`}
            onClick={props.onToggleMaximize}
            title={props.isMaximized ? "Return to 40/60 Split (Alt+M)" : "Expand to 100% Deep Focus (Alt+M)"}
          >
            {props.isMaximized ? "◧ Split" : "⤢ Expand"}
          </button>

          <button
            type="button"
            className="stage-pill-action"
            onClick={props.onHide}
            title="Hide Viewport — stays ready in background (Alt+B)"
            style={{ padding: "0 9px" }}
          >
            ✕
          </button>
        </div>
      </div>
      )}

      {/* ─── ZERO-TAB SESSION ASSET SWITCHER POPOVER ─── */}
      {assetMenuOpen && sessionAssets.length >= 2 && (
        <div className="vp-asset-menu" role="menu" aria-label="Session assets">
          <div className="vp-asset-menu-head">
            <span>Session assets</span>
            <button type="button" className="micro-action-btn" onClick={() => setAssetMenuOpen(false)}>
              ✕
            </button>
          </div>
          {sessionAssets.map((asset) => {
            const meta = STUDIO_BADGE[asset.kind];
            const isCur = asset.id === activeAsset?.id;
            return (
              <button
                key={asset.id}
                type="button"
                className={`vp-asset-menu-row ${isCur ? "is-active" : ""}`}
                onClick={() => {
                  props.onSelectAsset?.(asset);
                  setAssetMenuOpen(false);
                }}
              >
                <span style={{ fontSize: 15, flexShrink: 0 }}>{meta.icon}</span>
                <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 660, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {asset.title}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {meta.label}{asset.version > 1 ? ` · v${asset.version}` : ""}
                  </div>
                </div>
                {isCur && <span style={{ color: "var(--agent-accent)", fontWeight: 700, fontSize: 12 }}>●</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* ─── OPTIONAL MANUAL URL / BROWSER ESCAPE-HATCH POPOVER (Hidden unless user clicks 🌐) ─── */}
      {navPopoverOpen && (
        <div className="stage-nav-popover" role="dialog" aria-label="Manual webpage navigation">
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="stage-pill-action"
              disabled={!activeTab || activeTab.canGoBack === false}
              onClick={() => handleNavAction("back")}
              title="Back"
            >
              ◀
            </button>
            <button
              type="button"
              className="stage-pill-action"
              disabled={!activeTab || activeTab.canGoForward === false}
              onClick={() => handleNavAction("forward")}
              title="Forward"
            >
              ▶
            </button>
            <button
              type="button"
              className="stage-pill-action"
              disabled={!activeTab}
              onClick={() => handleNavAction("reload")}
              title="Reload"
            >
              ↻
            </button>

            <form
              style={{ flex: "1 1 220px", display: "flex", gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (urlInput.trim()) {
                  void openOrNavigate(urlInput.trim());
                  setNavPopoverOpen(false);
                }
              }}
            >
              <input
                autoFocus
                data-neev-urlbar="1"
                className="neev-input"
                style={{ height: 30, padding: "2px 11px", fontSize: 12, fontFamily: "var(--font-mono)" }}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Open a webpage (https://…)"
              />
              <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "4px 12px" }}>
                Go
              </button>
            </form>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
              {activeTab && (
                <button
                  type="button"
                  className={`stage-pill-action ${activeTab.driver === "user" ? "is-accent-soft" : ""}`}
                  onClick={() => void handleToggleDriver()}
                >
                  {activeTab.driver === "user" ? "🧑‍💻 You Driving" : `🤖 ${agentName} Driving`}
                </button>
              )}
              {!isActiveNative && activeTab?.source === "cdp" && !renderDirectIframe && (
                <>
                  <button
                    type="button"
                    className="stage-pill-action"
                    disabled={activeTab.private || cmdBusy !== null}
                    onClick={() => void handleDismissPopup()}
                  >
                    {cmdBusy === "dismiss" ? "Dismissing…" : "Dismiss Popup"}
                  </button>
                  <button
                    type="button"
                    className="stage-pill-action"
                    disabled={activeTab.private}
                    onClick={() => void handleToggleNetLog()}
                  >
                    Net Log
                  </button>
                </>
              )}
            </div>
            <button type="button" className="micro-action-btn" onClick={() => setNavPopoverOpen(false)}>
              Close ✕
            </button>
          </div>
        </div>
      )}

      {/* ─── INLINE ERROR / STATUS STRIP ─── */}
      {errorMsg && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "5px 12px",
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

      {/* ─── SINGLE CONTEXTUAL TOP BANNER (Handoff OR You Driving OR OAuth Clean Chrome OR Live Peek) ─── */}
      {effectiveHandoff ? (
        <div className="vp-context-banner is-handoff">
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
            <span style={{ fontSize: 12.5, fontWeight: 720, color: "var(--ink-primary)" }}>
              🔐 {agentName} is paused &amp; waiting for you here
            </span>
            <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
              {effectiveHandoff.reason || "Complete this step below — click Done when ready and your agent resumes automatically."}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap" }}>
            {!signInActive &&
              (isOAuthOrSignInPage ||
                effectiveHandoff.authMethod === "google_oauth" ||
                effectiveHandoff.authMethod === "oauth" ||
                /google|oauth|sign.?in|log.?in|sso/i.test(effectiveHandoff.reason || "")) && (
                <button
                  type="button"
                  className="neev-btn"
                  disabled={signInBusy}
                  style={{ padding: "5px 11px", fontSize: 11.5 }}
                  onClick={() => void handleOpenCleanSignIn()}
                >
                  {signInBusy ? "Opening Chrome…" : "🔑 Sign In in Chrome"}
                </button>
              )}
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "5px 13px", fontSize: 12 }}
              onClick={() => void handleHandBackToKiran()}
            >
              ✓ Done — Hand Back to {agentName}
            </button>
          </div>
        </div>
      ) : !signInActive && activeTab?.driver === "user" && isWebViewport ? (
        <div className="vp-context-banner is-handoff">
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
            <span style={{ fontSize: 12.5, fontWeight: 720, color: "var(--ink-primary)" }}>
              🧑‍💻 You&apos;re driving this tab · {agentName} is paused
            </span>
            <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
              {isOAuthOrSignInPage
                ? "Sign in below (or open Chrome), then hand control back so your agent can continue."
                : "Finish your step here, then click Hand Back whenever you want your agent to continue."}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap" }}>
            {isOAuthOrSignInPage && (
              <button
                type="button"
                className="neev-btn"
                disabled={signInBusy}
                style={{ padding: "5px 11px", fontSize: 11.5 }}
                onClick={() => void handleOpenCleanSignIn()}
              >
                {signInBusy ? "Opening Chrome…" : "🔑 Sign In in Chrome"}
              </button>
            )}
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "5px 13px", fontSize: 12 }}
              onClick={() => void handleHandBackToKiran()}
            >
              ✓ Done — Hand Back to {agentName}
            </button>
          </div>
        </div>
      ) : !signInActive && isWebViewport && isOAuthOrSignInPage ? (
        <div className="vp-context-banner is-amber">
          <span style={{ fontSize: 12, fontWeight: 620, color: "var(--ink-primary)", flex: 1, minWidth: 200 }}>
            🔑 Signing in with <b>Google</b>, Apple, or Passkeys? Open a genuine Chrome window once — {agentName} resumes automatically.
          </span>
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            disabled={signInBusy}
            style={{ padding: "4px 11px", fontSize: 11.5 }}
            onClick={() => void handleOpenCleanSignIn()}
          >
            {signInBusy ? "Opening Chrome…" : "🔑 Sign In in Chrome"}
          </button>
        </div>
      ) : activeKind === "peek" && hasAnyTabs ? (
        <div className="vp-context-banner is-peek">
          <span style={{ fontSize: 12, color: "var(--ink-secondary)", flex: 1, minWidth: 160 }}>
            👁 <strong>Live Peek</strong> · {visibleAction?.label || `${agentName} is working quietly here`}
          </span>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {activeTab && (
              <button
                type="button"
                className="neev-btn"
                style={{ padding: "4px 10px", fontSize: 11.5 }}
                onClick={() => void handleToggleDriver()}
              >
                {activeTab.driver === "user" ? `Hand to ${agentName}` : "Take Over"}
              </button>
            )}
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 10px", fontSize: 11.5 }}
              onClick={props.onHide}
            >
              Hide to background
            </button>
          </div>
        </div>
      ) : null}

      {/* ─── MAIN ADAPTIVE VIEWPORT CANVAS ─── */}
      <div
        ref={viewportRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onContextMenu={(e) => {
          if (!isActiveNative && !renderDirectIframe) e.preventDefault();
        }}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          background:
            activeKind === "image" || activeKind === "product" || activeKind === "document"
              ? "var(--bg-ground)"
              : hasAnyTabs
                ? "#12100E"
                : "var(--bg-ground)",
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
              Web, Live Editable Documents &amp; Custom Apps
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55, maxWidth: 430 }}>
              Open any website, co-edit Markdown, Word, Excel, PowerPoint, or PDF documents, preview 3D files, or run custom apps right beside chat. Toggle{" "}
              <b>✦ Co-Design</b> anytime to visually point, sketch, tweak, or lock elements.
            </p>

            {/* Primary 1-Click Launch Pill */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <button
                type="button"
                className="neev-btn neev-btn-accent"
                disabled={launching || (!isNative && !props.browser.available)}
                onClick={() => void openOrNavigate("https://www.google.com", { newTab: true, driver: "user" })}
              >
                {launching ? "Opening…" : "🌐 Open Google"}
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
        ) : isActiveNative ? (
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
          /* WEB MODE: INSTANT 60 FPS DIRECT IFRAME (Local /view/ documents and /app/ apps) */
          <iframe
            key={`${activeTab.id}:${activeLocalTabRecord?.reloadKey ?? 0}`}
            ref={iframeRef}
            src={resolveAbsoluteUrl(activeTab.url)}
            title={activeTab.title}
            style={{
              width: activeKind === "preview" && previewWidthMode === "mobile" ? "390px" : "100%",
              maxWidth: "100%",
              height: activeKind === "preview" && previewWidthMode === "mobile" ? "calc(100% - 28px)" : "100%",
              border: activeKind === "preview" && previewWidthMode === "mobile" ? "1px solid var(--border-strong)" : "none",
              borderRadius: activeKind === "preview" && previewWidthMode === "mobile" ? 22 : 0,
              boxShadow: activeKind === "preview" && previewWidthMode === "mobile" ? "var(--glass-modal-shadow)" : undefined,
              background: "var(--bg-ground)",
              display: "block",
              transition: "width 240ms cubic-bezier(0.22, 0.72, 0.22, 1), border-radius 240ms ease",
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

        {/* ─── REAL DOCUMENT STUDIO CHANGE HIGHLIGHTS (DIFF) OVERLAY ─── */}
        {diffOpen && activeAsset?.undoId && (
          <ViewportDiffOverlay
            undoId={activeAsset.undoId}
            fileTitle={activeAsset.title}
            onAddFeedbackChip={props.onAddFeedbackChip}
            onUndo={async () => {
              if (props.onUndoAsset) {
                await props.onUndoAsset(activeAsset.undoId!, activeAsset);
              } else {
                await api.undo(activeAsset.undoId!);
                props.onRefresh();
              }
            }}
            onClose={() => setDiffOpen(false)}
          />
        )}

        {/* ─── SILKY IN-PLACE UPDATING SHIMMER (v1 -> v2 cross-fade without closing Viewport!) ─── */}
        {isRefreshing && (
          <div className="vp-updating-shimmer" role="status" aria-live="polite">
            <div className="vp-updating-pill">
              <span className="stage-live-dot" style={{ background: "var(--agent-accent)" }} />
              <span>{agentName} updated {displayTitle}…</span>
            </div>
          </div>
        )}

        {/* ─── ASSET-ADAPTIVE FLOATING COLLABORATION DOCK (Morphs tools per Viewport mode — zero browser tabs!) ─── */}
        {!isActiveNative && hasAnyTabs && activeKind !== "product" && !coDesignEnabled && !compareOverlay && !diffOpen && (
          <div className="studio-vp-dock" role="toolbar" aria-label={`${studioMeta.label} tools`}>
            {activeKind === "image" && (
              <>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("compare")}>
                  ⇄ Before / After
                </button>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("pin")}>
                  📍 Pin
                </button>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("region")}>
                  ⬜ Region
                </button>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("sketch")}>
                  ✏️ Sketch
                </button>
                {downloadHref && (
                  <>
                    <span className="vp-dock-sep" />
                    <a href={downloadHref} download className="vp-dock-btn is-accent" style={{ textDecoration: "none" }}>
                      ⬇ Save
                    </a>
                  </>
                )}
              </>
            )}

            {activeKind === "document" && (
              <>
                {activeAsset?.undoId && (
                  <button type="button" className="vp-dock-btn is-accent" onClick={() => setDiffOpen(true)}>
                    ✦ Show Changes
                  </button>
                )}
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("pin")}>
                  💬 Pin Comment
                </button>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("region")}>
                  ⬜ Clip Region
                </button>
                {activeAsset?.undoId && (
                  <button
                    type="button"
                    className="vp-dock-btn"
                    onClick={async () => {
                      if (props.onUndoAsset) {
                        await props.onUndoAsset(activeAsset.undoId!, activeAsset);
                      } else {
                        await api.undo(activeAsset.undoId!);
                        props.onRefresh();
                      }
                    }}
                  >
                    ↩ Undo Edit
                  </button>
                )}
                {downloadHref && (
                  <>
                    <span className="vp-dock-sep" />
                    <a href={downloadHref} download className="vp-dock-btn" style={{ textDecoration: "none" }}>
                      ⬇ Download
                    </a>
                  </>
                )}
              </>
            )}

            {activeKind === "preview" && (
              <>
                <button
                  type="button"
                  className={`vp-dock-btn ${previewWidthMode === "desktop" ? "is-on" : ""}`}
                  onClick={() => setPreviewWidthMode("desktop")}
                >
                  🖥 Desktop
                </button>
                <button
                  type="button"
                  className={`vp-dock-btn ${previewWidthMode === "mobile" ? "is-on" : ""}`}
                  onClick={() => setPreviewWidthMode("mobile")}
                >
                  📱 Mobile
                </button>
                <span className="vp-dock-sep" />
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("pin")}>
                  📍 Pin UI
                </button>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("lock")}>
                  🔒 Lock{props.lockedElements.length > 0 ? ` (${props.lockedElements.length})` : ""}
                </button>
                <button type="button" className="vp-dock-btn" onClick={() => handleNavAction("reload")}>
                  ↻
                </button>
              </>
            )}

            {isWebViewport && (
              <>
                <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("pin")}>
                  📍 Pin Element
                </button>
                <button
                  type="button"
                  className="vp-dock-btn"
                  disabled={vaultBusy}
                  onClick={() => void handleVaultBlindFill()}
                >
                  {vaultBusy ? "🔐 …" : "🔐 Autofill"}
                </button>
                <span className="vp-dock-sep" />
                <button type="button" className="vp-dock-btn" onClick={props.onHide}>
                  Hide to background
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* DOCKED COLLABORATION BAR FOR ELECTRON NATIVE MODE (Below WebContentsView so GPU surface never overlaps it) */}
      {isActiveNative && hasAnyTabs && !coDesignEnabled && (
        <div className="stage-native-dock">
          <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("pin")}>
            📍 Pin
          </button>
          <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("region")}>
            ⬜ Region
          </button>
          {activeKind === "preview" && (
            <button type="button" className="vp-dock-btn" onClick={() => void activateDockTool("lock")}>
              🔒 Lock{props.lockedElements.length > 0 ? ` (${props.lockedElements.length})` : ""}
            </button>
          )}
          {isWebViewport && (
            <button type="button" className="vp-dock-btn" disabled={vaultBusy} onClick={() => void handleVaultBlindFill()}>
              🔐 Autofill
            </button>
          )}
          <button type="button" className="vp-dock-btn" onClick={props.onHide}>
            Hide
          </button>
        </div>
      )}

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

      {statusNotice && (
        <div className={`vp-status-toast is-${statusNotice.tone ?? "ok"}`} role="status">
          {statusNotice.text}
        </div>
      )}
    </div>
  );
}
