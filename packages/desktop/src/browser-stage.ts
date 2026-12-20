/**
 * @neev/desktop — Electron One-Engine Native `WebContentsView` Browser Stage.
 *
 * Manages GPU-accelerated Chromium `WebContentsView` tabs directly inside the
 * main Electron `BrowserWindow`:
 * - Shared persistent session partition `"persist:neev-browser"` so logins and
 *   cookies persist across restarts
 * - Authentic Chrome User-Agent (stripping `Electron/...` token)
 * - Automatic downloads into `~/neev/workspace/downloads/` with collision-free
 *   naming and best-effort notification to `neevd`
 * - Zero-reload background persistence on `hide()` and `setSuspended(true)` so
 *   React overlays (centered chat, Top Shutter, File Drawer, Vault Drawer)
 *   render completely unobstructed
 * - Native Co-Design DOM inspection, live CSS style preview/reset, highlight
 *   overlays, and crisp `capturePage(rect)` PNG capture
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, parse } from "node:path";
import { session, WebContentsView, type BrowserWindow, type DownloadItem, type Event } from "electron";

export const STAGE_PARTITION = "persist:neev-browser";
export const MAX_LIVE_STAGE_TABS = 6;

function isHeavyWebGlUrl(url: string): boolean {
  return /\.(?:stl|obj|glb|gltf)(?:[?#]|$)/i.test(url) || /:7421(?:\/|$)/.test(url);
}

function dedupeUrlKey(url: string): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed === "about:blank") return trimmed;
  try {
    const u = new URL(trimmed);
    const normalizedPath = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
    return `${u.origin}${normalizedPath}${u.search}${u.hash}`.toLowerCase();
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

export interface StageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageTabInfo {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  active: boolean;
  webContentsId: number;
}

export interface StageStatePayload {
  tabs: StageTabInfo[];
  activeTabId: string | null;
  visible: boolean;
  suspended: boolean;
}

export interface StageCaptureResult {
  tabId: string;
  pngBase64: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface ElectronBrowserStageOptions {
  daemonPort?: number;
  downloadsDir?: string;
}

interface StageTabRecord {
  id: string;
  view: WebContentsView;
  url: string;
  title: string;
  loading: boolean;
  lastAccessedAt: number;
}

function defaultDownloadsDir(): string {
  const neevHome = process.env.NEEV_HOME ?? join(homedir(), "neev");
  return join(neevHome, "workspace", "downloads");
}

function normalizeUrl(raw?: string): string {
  const s = (raw ?? "").trim();
  if (!s) return "about:blank";
  if (/^(https?|about|file):\/\//i.test(s) || s === "about:blank") return s;
  if (
    /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(s) ||
    /^localhost(:\d+)?(\/|$)/i.test(s) ||
    /^127\.0\.0\.1(:\d+)?(\/|$)/.test(s)
  ) {
    return s.startsWith("localhost") || s.startsWith("127.0.0.1") ? `http://${s}` : `https://${s}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

function buildAuthenticChromeUserAgent(rawUa: string): string {
  const cleaned = rawUa
    .replace(/\s*Electron\/[^\s]+/gi, "")
    .replace(/\s*(?:@neev\/desktop|neev(?:-desktop)?)\/[^\s]+/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return (
    cleaned ||
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36"
  );
}

function uniqueDownloadPath(dir: string, filename: string): string {
  const safeBase = basename(filename || "download").replace(/[\\/\0]/g, "_") || "download";
  const { name, ext } = parse(safeBase);
  let candidate = join(dir, `${name}${ext}`);
  for (let n = 2; existsSync(candidate) && n < 1000; n++) {
    candidate = join(dir, `${name} (${n})${ext}`);
  }
  return candidate;
}

function toIntegerBounds(b: StageBounds): StageBounds {
  return {
    x: Math.round(Number(b.x) || 0),
    y: Math.round(Number(b.y) || 0),
    width: Math.max(0, Math.round(Number(b.width) || 0)),
    height: Math.max(0, Math.round(Number(b.height) || 0)),
  };
}

/** Shared in-page JS selector & label helper injected during Co-Design queries. */
const STAGE_SELECTOR_HELPERS = `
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

function buildInspectScript(x: number, y: number, parentSteps = 0): string {
  const px = Math.round(x);
  const py = Math.round(y);
  const steps = Math.max(0, Math.floor(parentSteps || 0));
  return `((px, py, requestedSteps) => {
    ${STAGE_SELECTOR_HELPERS}
    const rawList = typeof document.elementsFromPoint === "function"
      ? Array.from(document.elementsFromPoint(px, py))
      : (document.elementFromPoint(px, py) ? [document.elementFromPoint(px, py)] : []);
    const base = rawList.find((n) => n && n.nodeType === 1 && !n.hasAttribute("data-neev-overlay")) || rawList[0];
    if (!base) return { found: false, depth: 0, maxParentSteps: 0, ancestors: [] };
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
      ancestors: chain.map((node) => ({
        tag: node.tagName.toLowerCase(),
        selector: uniqueSelector(node),
        label: nodeLabel(node),
      })),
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

function buildRegionQueryScript(rect: StageBounds): string {
  const rx = Math.round(rect.x);
  const ry = Math.round(rect.y);
  const rw = Math.max(1, Math.round(rect.width));
  const rh = Math.max(1, Math.round(rect.height));
  return `((rx, ry, rw, rh) => {
    ${STAGE_SELECTOR_HELPERS}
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

function buildStylePreviewScript(selector: string, patch: Record<string, string>): string {
  return `((sel, patch) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false, selector: sel, styleDiff: {} };
    const toKebab = (k) => k.includes("-") ? k.toLowerCase() : k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
    let orig = {};
    try {
      if (el.dataset && el.dataset.neevOrigStyles) orig = JSON.parse(el.dataset.neevOrigStyles) || {};
    } catch { orig = {}; }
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
    if (el.dataset) el.dataset.neevOrigStyles = JSON.stringify(orig);
    return { found: true, selector: sel, styleDiff };
  })(${JSON.stringify(selector)}, ${JSON.stringify(patch)})`;
}

function buildResetStyleScript(selector: string): string {
  return `((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false, restored: 0 };
    if (!el.dataset || !el.dataset.neevOrigStyles) return { found: true, restored: 0 };
    let orig = {};
    try { orig = JSON.parse(el.dataset.neevOrigStyles) || {}; } catch { orig = {}; }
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
  })(${JSON.stringify(selector)})`;
}

function buildHighlightScript(opts: { selector?: string; rect?: StageBounds; color?: string; label?: string }): string {
  return `((opts) => {
    let box = document.querySelector('[data-neev-overlay="highlight"]');
    let r = opts.rect || null;
    if (!r && opts.selector) {
      const el = document.querySelector(opts.selector);
      if (el) {
        const b = el.getBoundingClientRect();
        r = { x: b.left, y: b.top, width: b.width, height: b.height };
      }
    }
    if (!r || r.width <= 0 || r.height <= 0) {
      if (box) box.remove();
      return { shown: false };
    }
    if (!box) {
      box = document.createElement("div");
      box.setAttribute("data-neev-overlay", "highlight");
      document.documentElement.appendChild(box);
    }
    const accent = opts.color || "#C85A32";
    Object.assign(box.style, {
      position: "fixed",
      left: Math.round(r.x) + "px",
      top: Math.round(r.y) + "px",
      width: Math.round(r.width) + "px",
      height: Math.round(r.height) + "px",
      border: "2px solid " + accent,
      backgroundColor: "rgba(200, 90, 50, 0.12)",
      borderRadius: "4px",
      pointerEvents: "none",
      zIndex: "2147483646",
      boxSizing: "border-box",
    });
    box.textContent = "";
    if (opts.label) {
      const tag = document.createElement("div");
      tag.setAttribute("data-neev-overlay", "highlight-label");
      tag.textContent = String(opts.label);
      Object.assign(tag.style, {
        position: "absolute",
        top: "-22px",
        left: "0px",
        padding: "2px 6px",
        fontSize: "11px",
        fontFamily: "system-ui, sans-serif",
        fontWeight: "600",
        color: "#fff",
        backgroundColor: accent,
        borderRadius: "3px",
        whiteSpace: "nowrap",
        pointerEvents: "none",
      });
      box.appendChild(tag);
    }
    return { shown: true };
  })(${JSON.stringify(opts)})`;
}

export class ElectronBrowserStage {
  private win: BrowserWindow;
  private daemonPort: number;
  private downloadsDir: string;
  private stageSession: Electron.Session;
  private authenticUa: string;
  private tabs = new Map<string, StageTabRecord>();
  private activeTabId: string | null = null;
  private visible = false;
  private suspended = false;
  private bounds: StageBounds | null = null;
  private attachedView: WebContentsView | null = null;
  private downloadHandler: (event: Event, item: DownloadItem) => void;
  private destroyed = false;

  constructor(win: BrowserWindow, opts: ElectronBrowserStageOptions = {}) {
    this.win = win;
    this.daemonPort = opts.daemonPort ?? Number(process.env.NEEV_PORT ?? 4747);
    this.downloadsDir = opts.downloadsDir ?? defaultDownloadsDir();

    this.stageSession = session.fromPartition(STAGE_PARTITION);
    this.authenticUa = buildAuthenticChromeUserAgent(this.stageSession.getUserAgent());
    this.stageSession.setUserAgent(this.authenticUa);

    this.downloadHandler = (_event: Event, item: DownloadItem) => {
      try {
        mkdirSync(this.downloadsDir, { recursive: true });
        const savePath = uniqueDownloadPath(this.downloadsDir, item.getFilename());
        item.setSavePath(savePath);
        item.once("done", (_doneEvent, state) => {
          if (state === "completed") {
            void this.notifyDaemonDownload(savePath, item);
          }
        });
      } catch {
        // Fallback to Electron default download handling if directory cannot be prepared
      }
    };
    this.stageSession.on("will-download", this.downloadHandler);
  }

  private async notifyDaemonDownload(savePath: string, item: DownloadItem): Promise<void> {
    try {
      await fetch(`http://127.0.0.1:${this.daemonPort}/api/files/notify-download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: savePath,
          filename: basename(savePath),
          url: item.getURL(),
          totalBytes: item.getTotalBytes(),
          mimeType: item.getMimeType(),
        }),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // Best-effort notification — never disrupt user downloads
    }
  }

  private toTabInfo(rec: StageTabRecord): StageTabInfo {
    const wc = rec.view.webContents;
    const alive = !wc.isDestroyed();
    const canGoBack = alive ? wc.navigationHistory.canGoBack() : false;
    const canGoForward = alive ? wc.navigationHistory.canGoForward() : false;
    return {
      id: rec.id,
      url: rec.url,
      title: rec.title || rec.url || "New Tab",
      loading: rec.loading,
      canGoBack,
      canGoForward,
      active: rec.id === this.activeTabId,
      webContentsId: alive ? wc.id : -1,
    };
  }

  private resolveTab(id?: string): StageTabRecord | null {
    const key = id || this.activeTabId || this.tabs.keys().next().value;
    if (!key) return null;
    return this.tabs.get(key) ?? null;
  }

  private syncViewAttachment(): void {
    if (this.destroyed || this.win.isDestroyed()) return;

    const shouldDisplay =
      this.visible &&
      !this.suspended &&
      this.bounds !== null &&
      this.bounds.width > 0 &&
      this.bounds.height > 0;

    const activeTab = shouldDisplay && this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    const desiredView =
      activeTab && !activeTab.view.webContents.isDestroyed() ? activeTab.view : null;

    if (this.attachedView && this.attachedView !== desiredView) {
      try {
        this.win.contentView.removeChildView(this.attachedView);
      } catch {
        // ignore if already detached
      }
      this.attachedView = null;
    }

    if (desiredView && this.bounds) {
      const intBounds = toIntegerBounds(this.bounds);
      if (this.attachedView !== desiredView) {
        this.win.contentView.addChildView(desiredView);
        this.attachedView = desiredView;
      }
      desiredView.setBounds(intBounds);
    }
  }

  private emitTabs(): void {
    if (this.destroyed || this.win.isDestroyed() || this.win.webContents.isDestroyed()) return;
    const payload: StageStatePayload = {
      tabs: this.listTabs(),
      activeTabId: this.activeTabId,
      visible: this.visible,
      suspended: this.suspended,
    };
    this.win.webContents.send("stage:tabs", payload);
  }

  emitChip(chip: Record<string, unknown>): void {
    if (this.destroyed || this.win.isDestroyed() || this.win.webContents.isDestroyed()) return;
    this.win.webContents.send("stage:chip", chip);
  }

  private evictExcessTabs(maxTabs = MAX_LIVE_STAGE_TABS, incomingIsHeavy3d = false): void {
    // Never pile up multiple hidden WebGL 3D viewers on Wayland GPU memory
    if (incomingIsHeavy3d) {
      for (const [tabId, rec] of Array.from(this.tabs.entries())) {
        if (tabId === this.activeTabId) continue;
        if (isHeavyWebGlUrl(rec.url)) {
          this.closeTab(tabId);
        }
      }
    }
    while (this.tabs.size > maxTabs) {
      const candidates = Array.from(this.tabs.values()).filter((r) => r.id !== this.activeTabId);
      if (candidates.length === 0) break;
      candidates.sort((a, b) => {
        const aHeavy = isHeavyWebGlUrl(a.url) ? 0 : 1;
        const bHeavy = isHeavyWebGlUrl(b.url) ? 0 : 1;
        if (aHeavy !== bHeavy) return aHeavy - bHeavy;
        return a.lastAccessedAt - b.lastAccessedAt;
      });
      this.closeTab(candidates[0]!.id);
    }
  }

  openTab(url?: string): StageTabInfo {
    const targetUrl = normalizeUrl(url);
    const targetKey = dedupeUrlKey(targetUrl);

    // Deduplicate: reuse an existing live tab already pointing at this exact URL
    if (targetUrl !== "about:blank") {
      for (const existing of this.tabs.values()) {
        if (!existing.view.webContents.isDestroyed() && dedupeUrlKey(existing.url) === targetKey) {
          existing.lastAccessedAt = Date.now();
          this.activeTabId = existing.id;
          this.syncViewAttachment();
          this.emitTabs();
          return this.toTabInfo(existing);
        }
      }
    }

    const id = `stage-tab-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: STAGE_PARTITION,
      },
    });

    const wc = view.webContents;
    wc.setUserAgent(this.authenticUa);

    const rec: StageTabRecord = {
      id,
      view,
      url: targetUrl,
      title: targetUrl === "about:blank" ? "New Tab" : targetUrl,
      loading: targetUrl !== "about:blank",
      lastAccessedAt: Date.now(),
    };
    this.tabs.set(id, rec);
    this.activeTabId = id;
    this.evictExcessTabs(MAX_LIVE_STAGE_TABS, isHeavyWebGlUrl(targetUrl));

    wc.on("render-process-gone", (_ev, details) => {
      if (details.reason === "clean-exit") return;
      rec.loading = false;
      if (this.activeTabId === id && !wc.isDestroyed() && rec.url && rec.url !== "about:blank") {
        setTimeout(() => {
          if (!wc.isDestroyed()) void wc.loadURL(rec.url).catch(() => {});
        }, 600);
      } else {
        this.closeTab(id);
      }
    });

    wc.setWindowOpenHandler(({ url: popupUrl }) => {
      if (popupUrl.startsWith("http://") || popupUrl.startsWith("https://")) {
        this.openTab(popupUrl);
      }
      return { action: "deny" };
    });

    wc.on("did-navigate", (_ev, navUrl) => {
      rec.url = navUrl;
      this.emitTabs();
    });

    wc.on("did-navigate-in-page", (_ev, navUrl, isMainFrame) => {
      if (!isMainFrame) return;
      rec.url = navUrl;
      this.emitTabs();
    });

    wc.on("page-title-updated", (_ev, title) => {
      rec.title = title;
      this.emitTabs();
    });

    wc.on("did-start-loading", () => {
      rec.loading = true;
      this.emitTabs();
    });

    wc.on("did-stop-loading", () => {
      rec.loading = false;
      if (!wc.isDestroyed()) {
        const currentUrl = wc.getURL();
        const currentTitle = wc.getTitle();
        if (currentUrl) rec.url = currentUrl;
        if (currentTitle) rec.title = currentTitle;
      }
      this.emitTabs();
    });

    wc.on("did-fail-load", (_ev, _errCode, _errDesc, _validatedUrl, isMainFrame) => {
      if (!isMainFrame) return;
      rec.loading = false;
      this.emitTabs();
    });

    wc.once("destroyed", () => {
      if (this.attachedView === view) {
        this.attachedView = null;
      }
      if (this.tabs.delete(id)) {
        if (this.activeTabId === id) {
          this.activeTabId = this.tabs.keys().next().value ?? null;
        }
        this.syncViewAttachment();
        this.emitTabs();
      }
    });

    this.syncViewAttachment();
    void wc.loadURL(targetUrl).catch(() => {
      rec.loading = false;
      this.emitTabs();
    });
    this.emitTabs();
    return this.toTabInfo(rec);
  }

  selectTab(id: string): StageTabInfo | null {
    const rec = this.tabs.get(id);
    if (!rec) return null;
    rec.lastAccessedAt = Date.now();
    this.activeTabId = id;
    this.syncViewAttachment();
    this.emitTabs();
    return this.toTabInfo(rec);
  }

  closeTab(id: string): StageTabInfo[] {
    const rec = this.tabs.get(id);
    if (!rec) return this.listTabs();

    if (this.attachedView === rec.view) {
      try {
        if (!this.win.isDestroyed()) {
          this.win.contentView.removeChildView(rec.view);
        }
      } catch {
        // ignore
      }
      this.attachedView = null;
    }

    this.tabs.delete(id);
    if (this.activeTabId === id) {
      const remaining = Array.from(this.tabs.keys());
      this.activeTabId = remaining[remaining.length - 1] ?? null;
    }

    if (!rec.view.webContents.isDestroyed()) {
      rec.view.webContents.close();
    }

    this.syncViewAttachment();
    this.emitTabs();
    return this.listTabs();
  }

  navigate(id: string, url: string): StageTabInfo | null {
    const rec = this.resolveTab(id);
    if (!rec || rec.view.webContents.isDestroyed()) return null;
    const targetUrl = normalizeUrl(url);
    rec.url = targetUrl;
    rec.loading = true;
    rec.lastAccessedAt = Date.now();
    void rec.view.webContents.loadURL(targetUrl).catch(() => {
      rec.loading = false;
      this.emitTabs();
    });
    this.emitTabs();
    return this.toTabInfo(rec);
  }

  back(id?: string): boolean {
    const rec = this.resolveTab(id);
    if (!rec || rec.view.webContents.isDestroyed()) return false;
    const hist = rec.view.webContents.navigationHistory;
    if (!hist.canGoBack()) return false;
    hist.goBack();
    this.emitTabs();
    return true;
  }

  forward(id?: string): boolean {
    const rec = this.resolveTab(id);
    if (!rec || rec.view.webContents.isDestroyed()) return false;
    const hist = rec.view.webContents.navigationHistory;
    if (!hist.canGoForward()) return false;
    hist.goForward();
    this.emitTabs();
    return true;
  }

  reload(id?: string): boolean {
    const rec = this.resolveTab(id);
    if (!rec || rec.view.webContents.isDestroyed()) return false;
    rec.view.webContents.reload();
    this.emitTabs();
    return true;
  }

  listTabs(): StageTabInfo[] {
    return Array.from(this.tabs.values()).map((rec) => this.toTabInfo(rec));
  }

  show(bounds: StageBounds): void {
    this.bounds = toIntegerBounds(bounds);
    this.visible = true;
    this.syncViewAttachment();
    this.emitTabs();
  }

  setBounds(bounds: StageBounds): void {
    const intBounds = toIntegerBounds(bounds);
    this.bounds = intBounds;
    if (this.visible && !this.suspended && this.attachedView && intBounds.width > 0 && intBounds.height > 0) {
      this.attachedView.setBounds(intBounds);
    } else {
      this.syncViewAttachment();
    }
  }

  hide(): void {
    this.visible = false;
    this.syncViewAttachment();
    this.emitTabs();
  }

  setSuspended(suspended: boolean): void {
    this.suspended = Boolean(suspended);
    this.syncViewAttachment();
    this.emitTabs();
  }

  async capturePage(rect?: StageBounds, tabId?: string): Promise<StageCaptureResult | null> {
    const rec = this.resolveTab(tabId);
    if (!rec || rec.view.webContents.isDestroyed()) return null;

    const intRect =
      rect && rect.width > 0 && rect.height > 0
        ? {
            x: Math.max(0, Math.round(rect.x)),
            y: Math.max(0, Math.round(rect.y)),
            width: Math.max(1, Math.round(rect.width)),
            height: Math.max(1, Math.round(rect.height)),
          }
        : undefined;

    const image = await rec.view.webContents.capturePage(intRect);
    const pngBuffer = image.toPNG();
    const size = image.getSize();
    return {
      tabId: rec.id,
      pngBase64: pngBuffer.toString("base64"),
      dataUrl: image.toDataURL(),
      width: size.width,
      height: size.height,
    };
  }

  async executeCoDesign(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    const tabId = typeof payload.tabId === "string" ? payload.tabId : undefined;
    const rec = this.resolveTab(tabId);

    if (action === "emit_chip") {
      this.emitChip(payload);
      return { ok: true };
    }

    if (!rec || rec.view.webContents.isDestroyed()) {
      return { ok: false, error: "No active WebContentsView tab" };
    }

    const wc = rec.view.webContents;

    switch (action) {
      case "inspect":
      case "inspect_hierarchy": {
        const x = Number(payload.x ?? 0);
        const y = Number(payload.y ?? 0);
        const parentSteps = Number(payload.parentSteps ?? 0);
        return wc.executeJavaScript(buildInspectScript(x, y, parentSteps), true);
      }
      case "query_region": {
        const rect = payload.rect as StageBounds | undefined;
        if (!rect) return [];
        return wc.executeJavaScript(buildRegionQueryScript(rect), true);
      }
      case "capture_region": {
        const rect = payload.rect as StageBounds | undefined;
        if (!rect) return { ok: false, error: "rect is required for capture_region" };
        const cleanRect: StageBounds = {
          x: Math.max(0, Math.round(rect.x)),
          y: Math.max(0, Math.round(rect.y)),
          width: Math.max(1, Math.round(rect.width)),
          height: Math.max(1, Math.round(rect.height)),
        };
        const [capture, elements] = await Promise.all([
          this.capturePage(cleanRect, rec.id),
          wc.executeJavaScript(buildRegionQueryScript(cleanRect), true),
        ]);
        let filePath: string | undefined;
        let fileName: string | undefined;
        if (capture && typeof payload.outDir === "string" && payload.outDir.trim()) {
          const outDir = payload.outDir.trim();
          mkdirSync(outDir, { recursive: true });
          fileName = `region-${Date.now()}-${randomBytes(3).toString("hex")}.png`;
          filePath = join(outDir, fileName);
          writeFileSync(filePath, Buffer.from(capture.pngBase64, "base64"));
        }
        return {
          tabId: rec.id,
          rect: cleanRect,
          pngBase64: capture?.pngBase64 ?? "",
          dataUrl: capture?.dataUrl ?? "",
          filePath,
          fileName,
          elements: Array.isArray(elements) ? elements : [],
        };
      }
      case "apply_style":
      case "apply_style_preview": {
        const selector = String(payload.selector ?? "");
        const styles = (payload.styles ?? payload.patch ?? {}) as Record<string, string>;
        if (!selector) return { found: false, selector, styleDiff: {} };
        return wc.executeJavaScript(buildStylePreviewScript(selector, styles), true);
      }
      case "reset_style":
      case "reset_style_preview": {
        const selector = String(payload.selector ?? "");
        if (!selector) return { found: false, restored: 0 };
        return wc.executeJavaScript(buildResetStyleScript(selector), true);
      }
      case "highlight": {
        return wc.executeJavaScript(
          buildHighlightScript({
            selector: typeof payload.selector === "string" ? payload.selector : undefined,
            rect: payload.rect as StageBounds | undefined,
            color: typeof payload.color === "string" ? payload.color : undefined,
            label: typeof payload.label === "string" ? payload.label : undefined,
          }),
          true,
        );
      }
      case "clear_highlight": {
        return wc.executeJavaScript(
          `(() => {
            const nodes = document.querySelectorAll('[data-neev-overlay]');
            nodes.forEach((n) => n.remove());
            return { cleared: nodes.length };
          })()`,
          true,
        );
      }
      case "capture_page": {
        const rect = payload.rect as StageBounds | undefined;
        return this.capturePage(rect, rec.id);
      }
      case "eval": {
        const expression = String(payload.expression ?? "");
        if (!expression) return undefined;
        return wc.executeJavaScript(expression, true);
      }
      default:
        throw new Error(`Unsupported Co-Design action: ${action}`);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.stageSession.removeListener("will-download", this.downloadHandler);

    if (this.attachedView && !this.win.isDestroyed()) {
      try {
        this.win.contentView.removeChildView(this.attachedView);
      } catch {
        // ignore
      }
    }
    this.attachedView = null;

    for (const rec of this.tabs.values()) {
      if (!rec.view.webContents.isDestroyed()) {
        rec.view.webContents.close();
      }
    }
    this.tabs.clear();
    this.activeTabId = null;
  }
}
