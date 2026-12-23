/**
 * @neev/browser — Shared Real Chromium Browser Device (Raw CDP Pipe).
 *
 * Powers Neev's Right-Wing Shared Browser (`WEB`):
 * - Persistent user profile (`~/neev/browser-profile`) so real Gmail, GitHub,
 *   Calendar, Notion, Figma, and Stripe sessions stay signed in
 * - Live JPEG screencast streaming (`Page.startScreencast`) + interactive mouse,
 *   scroll, and keyboard forwarding
 * - Co-working Handover (`driver: "user" | "agent"`) + Private Tab shield
 * - Structured DOM extraction & action primitives for Kiran
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  findChromium,
  launchCleanSignInChrome,
  launchChromium,
  resolveDesktopDisplayEnv,
  type LaunchedChromium,
  type LaunchedCleanChrome,
} from "./chromium.ts";
import {
  applyLiveStylePreview,
  captureRegionWithElements,
  inspectElementHierarchy,
  resetLiveStylePreview,
  type CapturedRegionResult,
  type CoDesignRect,
  type InspectedElementHierarchy,
  type StylePreviewResult,
} from "./codesign.ts";
import {
  classifyRiskyClick,
  executeBrowserCommand,
  type BrowserCommandActionEvent,
  type BrowserCommandRequest,
  type BrowserCommandResult,
  type DriverHost,
  type DriverTabRuntime,
  type RiskyBrowserAction,
} from "./driver.ts";
import {
  createSnapshotMemory,
  isSensitivePaymentUrl,
  isStrictOAuthUrl,
  NetLog,
  resetSnapshotMemory,
} from "./read/index.ts";
import { DialogTracker, DownloadTracker } from "./act/index.ts";

export { classifyRiskyClick, findChromium, launchCleanSignInChrome, resolveDesktopDisplayEnv };
export type { BrowserCommandActionEvent, BrowserCommandRequest, BrowserCommandResult, RiskyBrowserAction };
export * from "./codesign.ts";
export * from "./read/index.ts";
export {
  DialogTracker,
  DownloadTracker,
  PACE,
  Rhythm,
  captureScene,
  curvedPath,
  describeSceneChanges,
  detectBlockingOverlay,
  dismissBlockingOverlay,
  formatDialogNotes,
  formatFileSize,
  landingPoint,
  looksLikeSubmission,
  moveAndClick,
  moveHover,
  pressKey,
  pressKeyCombo,
  scrollSmooth,
  selectOption,
  typeHuman,
  uploadFilesToInput,
  type Pace,
} from "./act/index.ts";

export interface BrowserTabSummary {
  id: string;
  url: string;
  title: string;
  driver: "agent" | "user";
  private: boolean;
  active: boolean;
}

export interface BrowserFrame {
  tabId: string;
  dataBase64: string;
  width: number;
  height: number;
  timestamp: number;
}

export interface BrowserPageSnapshot {
  tabId: string;
  url: string;
  title: string;
  text: string;
  elements: {
    index: number;
    tag: string;
    role: string;
    label: string;
    href?: string;
    x: number;
    y: number;
  }[];
}

export interface SignInSessionInfo {
  active: boolean;
  url: string;
  startedAt: number;
  binaryPath: string;
}

export interface BrowserStatus {
  running: boolean;
  available: boolean;
  binaryPath: string | null;
  activeTabId: string | null;
  viewport: { width: number; height: number };
  tabs: BrowserTabSummary[];
  signInSession?: SignInSessionInfo | null;
  error?: string;
}

export interface BrowserInspectedElement {
  found: boolean;
  tag?: string;
  role?: string;
  text?: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface BrowserDevice {
  readonly engine: "chromium" | "electron";
  status(): BrowserStatus;
  ensureStarted(): Promise<BrowserStatus>;
  openTab(url?: string, opts?: { driver?: "user" | "agent"; private?: boolean; taskId?: string }): Promise<BrowserTabSummary>;
  selectTab(tabId: string): Promise<BrowserTabSummary>;
  closeTab(tabId: string): Promise<void>;
  setDriver(tabId: string, driver: "user" | "agent"): BrowserTabSummary;
  setPrivate(tabId: string, isPrivate: boolean): BrowserTabSummary;
  navigate(tabId: string, url: string, caller?: "user" | "agent"): Promise<BrowserTabSummary>;
  back(tabId: string): Promise<void>;
  forward(tabId: string): Promise<void>;
  reload(tabId: string): Promise<void>;
  resize(width: number, height: number): Promise<void>;
  mouseEvent(
    tabId: string,
    ev: { type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number; deltaX?: number; deltaY?: number },
    caller?: "user" | "agent",
  ): Promise<void>;
  keyEvent(
    tabId: string,
    ev: { type: "keyDown" | "keyUp" | "char"; key?: string; code?: string; text?: string; modifiers?: number; windowsVirtualKeyCode?: number },
    caller?: "user" | "agent",
  ): Promise<void>;
  insertText(tabId: string, text: string, caller?: "user" | "agent"): Promise<void>;
  captureScreenshot(tabId?: string): Promise<BrowserFrame>;
  subscribeFrames(listener: (frame: BrowserFrame) => void): () => void;
  readPage(tabId?: string, caller?: "user" | "agent"): Promise<BrowserPageSnapshot>;
  inspectPoint(tabId: string | undefined, x: number, y: number): Promise<BrowserInspectedElement>;
  evalInTab<T = unknown>(tabId: string | undefined, expression: string, caller?: "user" | "agent" | "vault"): Promise<T>;
  sendCdpToTab?<T = Record<string, unknown>>(
    tabId: string | undefined,
    method: string,
    params?: Record<string, unknown>,
    caller?: "user" | "agent" | "vault",
  ): Promise<T>;
  inspectHierarchy(
    tabId: string | undefined,
    x: number,
    y: number,
    parentSteps?: number,
  ): Promise<InspectedElementHierarchy>;
  captureRegion(tabId: string | undefined, rect: CoDesignRect, outDir: string): Promise<CapturedRegionResult>;
  applyStylePreview(
    tabId: string | undefined,
    selector: string,
    styles: Record<string, string>,
  ): Promise<StylePreviewResult>;
  resetStylePreview(tabId: string | undefined, selector: string): Promise<{ found: boolean; restored: number }>;
  setDownloadDir(dir: string): Promise<void>;
  clickByQuery(tabId: string, query: string, caller?: "user" | "agent"): Promise<{ clicked: string; x: number; y: number }>;
  execCommand(req: BrowserCommandRequest): Promise<BrowserCommandResult>;
  openCleanSignInWindow(url?: string): Promise<BrowserStatus>;
  resumeAfterCleanSignIn(): Promise<BrowserStatus>;
  /** Root PID of the managed Chromium process (null when sleeping). */
  getChromiumPid?(): number | null;
  /** Schedule automatic cleanup of an agent-leased tab when its task completes or cancels. */
  releaseTaskTab?(taskId: string, graceMs?: number): void;
  /** Proactively shed background tabs, caches, and trigger Chrome GC under memory pressure. */
  relieveMemoryPressure?(level: "moderate" | "critical"): Promise<{ evictedTabs: number }>;
  /** Silently hibernate/recycle Chromium when idle and not user-driven, preserving active URL & cookies. */
  recycleIfIdle?(): Promise<boolean>;
  closeAll(): Promise<void>;
}

interface TabRecord extends DriverTabRuntime {
  screencastActive: boolean;
  lastUsedAt: number;
  openerId?: string;
  detachNetLog?: () => void;
}

function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return "about:blank";
  if (/^(https?|about|file):\/\//i.test(s) || s === "about:blank") return s;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(s) || /^localhost(:\d+)?(\/|$)/i.test(s) || /^127\.0\.0\.1/.test(s)) {
    return s.startsWith("localhost") || s.startsWith("127.0.0.1") ? `http://${s}` : `https://${s}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

export class RealChromiumBrowserDevice implements BrowserDevice {
  readonly engine = "chromium" as const;
  private profileDir: string;
  private filesRootDir: string;
  private downloadDir: string | null = null;
  private launched: LaunchedChromium | null = null;
  private startPromise: Promise<void> | null = null;
  private tabs = new Map<string, TabRecord>();
  private taskTabs = new Map<string, string>();
  private pendingAttachTargets = new Set<string>();
  private activeTabId: string | null = null;
  private viewport = { width: 1280, height: 800 };
  private frameListeners = new Set<(frame: BrowserFrame) => void>();
  private lastFrameByTab = new Map<string, BrowserFrame>();
  private downloads: DownloadTracker | null = null;
  private lastError?: string;
  private signInChrome: LaunchedCleanChrome | null = null;
  private signInSession: SignInSessionInfo | null = null;
  private signInRestoreUrls: string[] = [];
  private resumingSignIn = false;
  private lastActivityAt = 0;
  private idleTimeoutMs: number;
  private maxTabs: number;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private sleepingIdle = false;
  private inFlightCommands = 0;
  private hibernatedUrl: string | null = null;
  private lastFrameEmitAt = 0;
  private pendingTaskReleases = new Map<string, ReturnType<typeof setTimeout>>();
  private onStateChange?: () => void;
  private onTabClosed?: (tabId: string) => void;
  private onAgentAction?: (ev: BrowserCommandActionEvent) => void;
  private onSignInResumed?: (info: { restoredUrl?: string; activeTabId: string | null }) => void;

  constructor(opts: {
    profileDir: string;
    filesRootDir?: string;
    downloadDir?: string;
    /** Auto-sleep headless Chromium after this many ms of zero real agent/user activity (default 3 min). */
    idleTimeoutMs?: number;
    /** Hard cap on simultaneous open Chromium tabs with LRU eviction (default 4). */
    maxTabs?: number;
    onStateChange?: () => void;
    onTabClosed?: (tabId: string) => void;
    onAgentAction?: (ev: BrowserCommandActionEvent) => void;
    onSignInResumed?: (info: { restoredUrl?: string; activeTabId: string | null }) => void;
  }) {
    this.profileDir = opts.profileDir;
    this.filesRootDir = opts.filesRootDir ?? join(opts.profileDir, "..", "files");
    this.downloadDir = opts.downloadDir ?? null;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 3 * 60_000;
    this.maxTabs = Math.max(2, opts.maxTabs ?? 4);
    this.onStateChange = opts.onStateChange;
    this.onTabClosed = opts.onTabClosed;
    this.onAgentAction = opts.onAgentAction;
    this.onSignInResumed = opts.onSignInResumed;
  }

  private touchActivity(): void {
    this.lastActivityAt = Date.now();
  }

  getChromiumPid(): number | null {
    if (!this.launched || this.launched.cdp.closed || this.launched.proc.killed || this.launched.proc.exitCode !== null) {
      return null;
    }
    return this.launched.proc.pid ?? null;
  }

  private startIdleWatcher(): void {
    if (this.idleTimer || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setInterval(() => {
      if (
        this.sleepingIdle ||
        !this.launched ||
        this.launched.cdp.closed ||
        this.signInSession?.active ||
        this.inFlightCommands > 0
      ) {
        return;
      }
      if (Date.now() - this.lastActivityAt >= this.idleTimeoutMs) {
        this.sleepingIdle = true;
        const active = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
        if (active?.url && /^https?:\/\//i.test(active.url)) {
          this.hibernatedUrl = active.url;
        }
        void this.closeAutomatedOnly()
          .then(() => this.emitChange())
          .catch(() => {})
          .finally(() => {
            this.sleepingIdle = false;
          });
      }
    }, 30_000);
    this.idleTimer.unref?.();
  }

  private stopIdleWatcher(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  status(): BrowserStatus {
    const bin = findChromium();
    const running = Boolean(this.launched && !this.launched.cdp.closed);
    return {
      running,
      available: Boolean(bin),
      binaryPath: bin,
      activeTabId: this.activeTabId,
      viewport: { ...this.viewport },
      tabs: [...this.tabs.values()].map((t) => ({
        id: t.targetId,
        url: t.url,
        title: t.title || t.url || "New Tab",
        driver: t.driver,
        private: t.private,
        active: t.targetId === this.activeTabId,
      })),
      signInSession: this.signInSession ? { ...this.signInSession } : null,
      error: this.lastError,
    };
  }

  private emitChange(): void {
    try {
      this.onStateChange?.();
    } catch {
      // ignore
    }
  }

  async ensureStarted(opts: { skipDefaultTab?: boolean } = {}): Promise<BrowserStatus> {
    this.touchActivity();
    if (this.signInSession?.active) {
      throw new Error(
        "Genuine Chrome sign-in window is currently open on Neev's shared profile. Finish signing in and close Chrome (or click Resume in Neev).",
      );
    }
    if (this.launched && !this.launched.cdp.closed) {
      if (this.tabs.size === 0 && !opts.skipDefaultTab) {
        await this.openTab("about:blank", { driver: "agent" });
      }
      return this.status();
    }
    if (!this.startPromise) {
      this.startPromise = this.boot().finally(() => {
        this.startPromise = null;
      });
    }
    await this.startPromise;
    return this.status();
  }

  private async boot(): Promise<void> {
    this.lastError = undefined;
    this.tabs.clear();
    this.activeTabId = null;

    const launched = launchChromium(this.profileDir, { headless: true });
    this.launched = launched;
    this.touchActivity();
    this.startIdleWatcher();
    this.downloads = new DownloadTracker(launched.cdp, this.downloadDir ?? join(this.filesRootDir, "downloads"));
    await this.downloads.enable().catch(() => {});

    // Listen to live screencast frames & target lifecycle across all attached tabs
    launched.cdp.on("Page.screencastFrame", (params, sessionId) => {
      const data = String(params.data ?? "");
      const sid = Number(params.sessionId ?? 0);
      const meta = (params.metadata as { deviceWidth?: number; deviceHeight?: number } | undefined) ?? {};
      const tab = [...this.tabs.values()].find((t) => t.sessionId === sessionId);
      if (tab && sid) {
        void launched.cdp.send("Page.screencastFrameAck", { sessionId: sid }, sessionId).catch(() => {});
      }
      if (!tab || !data) return;
      const frame: BrowserFrame = {
        tabId: tab.targetId,
        dataBase64: data,
        width: Number(meta.deviceWidth ?? this.viewport.width),
        height: Number(meta.deviceHeight ?? this.viewport.height),
        timestamp: Date.now(),
      };
      this.lastFrameByTab.set(tab.targetId, frame);
      // Throttle SSE fan-out to ~7 FPS (140ms) so Neev's UI and Node JSON serializer stay cool
      const now = Date.now();
      if (now - this.lastFrameEmitAt < 140) return;
      this.lastFrameEmitAt = now;
      for (const fn of this.frameListeners) {
        try {
          fn(frame);
        } catch {
          // ignore
        }
      }
    });

    launched.cdp.on("Page.frameNavigated", (params, sessionId) => {
      const frame = params.frame as { parentId?: string; url?: string } | undefined;
      if (frame?.parentId) return;
      const tab = [...this.tabs.values()].find((t) => t.sessionId === sessionId);
      if (tab && frame?.url) {
        if (tab.url !== frame.url) {
          resetSnapshotMemory(tab.memory);
          tab.netLog.clear();
          tab.lastShot = undefined;
        }
        tab.url = frame.url;
        this.emitChange();
      }
    });

    // Track OOPIF child iframes attached under a tab session
    launched.cdp.on("Target.attachedToTarget", (params, parentSessionId) => {
      const info = params.targetInfo as { targetId?: string; type?: string; url?: string } | undefined;
      const childSessionId = String(params.sessionId ?? "");
      if (!info || info.type !== "iframe" || !childSessionId || !parentSessionId) return;
      const tab = [...this.tabs.values()].find((t) => t.sessionId === parentSessionId);
      if (tab) {
        tab.attachedFrames = [
          ...tab.attachedFrames.filter((f) => f.sessionId !== childSessionId),
          {
            frameId: String(info.targetId ?? childSessionId),
            sessionId: childSessionId,
            parentSessionId,
            url: info.url ?? "",
          },
        ];
        void launched.cdp.send("DOM.enable", {}, childSessionId).catch(() => {});
        void launched.cdp.send("Accessibility.enable", {}, childSessionId).catch(() => {});
      }
    });

    launched.cdp.on("Target.detachedFromTarget", (params, parentSessionId) => {
      const childSessionId = String(params.sessionId ?? "");
      if (!childSessionId || !parentSessionId) return;
      const tab = [...this.tabs.values()].find((t) => t.sessionId === parentSessionId);
      if (tab) {
        tab.attachedFrames = tab.attachedFrames.filter((f) => f.sessionId !== childSessionId);
      }
    });

    launched.cdp.on("Page.loadEventFired", (_params, sessionId) => {
      const tab = [...this.tabs.values()].find((t) => t.sessionId === sessionId);
      if (tab) void this.refreshTabMeta(tab);
    });

    launched.cdp.on("Target.targetCreated", (params) => {
      const info = params.targetInfo as
        | { targetId?: string; type?: string; url?: string; title?: string; openerId?: string }
        | undefined;
      const tid = String(info?.targetId ?? "");
      if (!tid || info?.type !== "page") return;
      const rawUrl = String(info?.url ?? "");
      if (rawUrl.startsWith("devtools://") || rawUrl.startsWith("chrome-extension://")) return;
      if (this.tabs.has(tid) || this.pendingAttachTargets.has(tid)) return;
      // Only auto-attach popups / tabs spawned by an existing page (openerId present),
      // leaving explicit openTab() calls to attach directly without racing.
      if (!info?.openerId) return;
      const opener = this.tabs.get(info.openerId);
      const isAuthPopup =
        isStrictOAuthUrl(rawUrl) ||
        isSensitivePaymentUrl(rawUrl) ||
        /accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|\/oauth|\/signin|\/login/i.test(rawUrl);
      const inheritedDriver: "agent" | "user" = isAuthPopup ? "user" : (opener?.driver ?? "agent");
      const shouldFocusPopup = Boolean(opener && opener.targetId === this.activeTabId && (opener.driver === "user" || isAuthPopup));
      this.pendingAttachTargets.add(tid);
      void this.attachTarget(tid, rawUrl || "about:blank", info?.title || rawUrl || "New Tab", inheritedDriver, false, info.openerId)
        .then(async () => {
          if (shouldFocusPopup && this.tabs.has(tid) && this.launched && !this.launched.cdp.closed) {
            this.activeTabId = tid;
            await this.launched.cdp.send("Target.activateTarget", { targetId: tid }).catch(() => {});
            await this.syncScreencasts();
          }
          await this.evictExcessTabs(tid);
          this.emitChange();
        })
        .catch(() => {})
        .finally(() => {
          this.pendingAttachTargets.delete(tid);
        });
    });

    launched.cdp.on("Target.targetInfoChanged", (params) => {
      const info = params.targetInfo as { targetId?: string; url?: string; title?: string } | undefined;
      if (!info?.targetId) return;
      const tab = this.tabs.get(info.targetId);
      if (tab) {
        let shouldFocusPopup = false;
        if (info.url) {
          tab.url = info.url;
          const isAuthUrl = isStrictOAuthUrl(info.url) || isSensitivePaymentUrl(info.url);
          if (tab.driver === "agent" && isAuthUrl) {
            tab.driver = "user";
          }
          // Google GSI popups often start at `about:blank` and navigate to `accounts.google.com`
          // milliseconds later — bring the popup to the foreground so the user can actually see & click it!
          if (isAuthUrl && tab.openerId && tab.openerId === this.activeTabId && this.activeTabId !== tab.targetId) {
            shouldFocusPopup = true;
          }
        }
        if (info.title) tab.title = info.title;
        if (shouldFocusPopup && this.launched && !this.launched.cdp.closed) {
          this.activeTabId = tab.targetId;
          void this.launched.cdp.send("Target.activateTarget", { targetId: tab.targetId }).catch(() => {});
          void this.syncScreencasts();
        }
        this.emitChange();
      }
    });

    launched.cdp.on("Target.targetDestroyed", (params) => {
      const tid = String(params.targetId ?? "");
      const old = tid ? this.tabs.get(tid) : undefined;
      if (old) {
        old.detachNetLog?.();
        old.dialogs.detach();
        this.tabs.delete(tid);
        this.lastFrameByTab.delete(tid);
        try {
          this.onTabClosed?.(tid);
        } catch {
          // ignore
        }
        for (const [k, leasedId] of this.taskTabs.entries()) {
          if (leasedId === tid) this.taskTabs.delete(k);
        }
        if (this.activeTabId === tid) {
          const nextTabId =
            (old.openerId && this.tabs.has(old.openerId) ? old.openerId : null) ??
            this.tabs.keys().next().value ??
            null;
          this.activeTabId = nextTabId;
          if (nextTabId && this.launched && !this.launched.cdp.closed) {
            void this.launched.cdp.send("Target.activateTarget", { targetId: nextTabId }).catch(() => {});
            void this.syncScreencasts();
          }
        }
        this.emitChange();
      }
    });

    // Enable target discovery & attach to the initial page target
    await launched.cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetInfos } = await launched.cdp.send<{ targetInfos: { targetId: string; type: string; url: string; title: string }[] }>(
      "Target.getTargets",
    );
    const firstPage = (targetInfos ?? []).find((t) => t.type === "page");
    if (firstPage) {
      const initialDriver: "agent" | "user" =
        isStrictOAuthUrl(firstPage.url) || isSensitivePaymentUrl(firstPage.url) ? "user" : "agent";
      await this.attachTarget(firstPage.targetId, firstPage.url, firstPage.title, initialDriver, false);
      this.activeTabId = firstPage.targetId;
    } else {
      await this.openTab("about:blank", { driver: "agent" });
    }
    // Transparent wake: if Chromium hibernated silently, restore the last external URL seamlessly.
    const restoreUrl = this.hibernatedUrl;
    this.hibernatedUrl = null;
    if (restoreUrl && this.activeTabId) {
      const tab = this.tabs.get(this.activeTabId);
      if (tab && (!tab.url || tab.url === "about:blank")) {
        const wakeDriver: "agent" | "user" =
          isStrictOAuthUrl(restoreUrl) || isSensitivePaymentUrl(restoreUrl) ? "user" : "agent";
        tab.driver = wakeDriver;
        void this.navigate(this.activeTabId, restoreUrl, wakeDriver).catch(() => {});
      }
    }
    this.emitChange();
  }

  private async attachTarget(
    targetId: string,
    url: string,
    title: string,
    driver: "user" | "agent",
    isPrivate: boolean,
    openerId?: string,
  ): Promise<TabRecord> {
    const cdp = this.launched!.cdp;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const netLog = new NetLog();
    const detachNetLog = netLog.attach(cdp, sessionId);
    const dialogs = new DialogTracker(cdp, sessionId);

    const rec: TabRecord = {
      targetId,
      sessionId,
      url: url || "about:blank",
      title: title || "New Tab",
      driver,
      private: isPrivate,
      screencastActive: false,
      lastUsedAt: Date.now(),
      ...(openerId ? { openerId } : {}),
      memory: createSnapshotMemory(),
      pointer: { x: 140, y: 140 },
      netLog,
      detachNetLog,
      dialogs,
      attachedFrames: [],
    };
    this.tabs.set(targetId, rec);

    await Promise.all([
      cdp.send("Page.enable", {}, sessionId),
      cdp.send("Runtime.enable", {}, sessionId),
      cdp.send("DOM.enable", {}, sessionId).catch(() => {}),
      cdp.send("Accessibility.enable", {}, sessionId).catch(() => {}),
      // Bound CDP network response buffer to 1 MB total / 256 KB per resource to prevent C++ RAM spikes
      cdp
        .send("Network.enable", { maxTotalBufferSize: 1_048_576, maxResourceBufferSize: 262_144 }, sessionId)
        .catch(() => {}),
      cdp
        .send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId)
        .catch(() => {}),
      cdp.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: this.viewport.width,
          height: this.viewport.height,
          deviceScaleFactor: 1,
          mobile: false,
        },
        sessionId,
      ),
    ]);

    if (this.frameListeners.size > 0 && this.activeTabId === targetId) {
      await this.syncScreencasts();
    }
    return rec;
  }

  private async refreshTabMeta(tab: TabRecord): Promise<void> {
    if (!this.launched || this.launched.cdp.closed) return;
    try {
      const res = await this.launched.cdp.send<{ result?: { value?: { title?: string; url?: string } } }>(
        "Runtime.evaluate",
        { expression: "({ title: document.title, url: location.href })", returnByValue: true },
        tab.sessionId,
      );
      if (res.result?.value?.title) tab.title = res.result.value.title;
      if (res.result?.value?.url) tab.url = res.result.value.url;
      this.emitChange();
    } catch {
      // ignore during rapid nav
    }
  }

  private async syncScreencasts(): Promise<void> {
    this.touchActivity();
    if (!this.launched || this.launched.cdp.closed) return;
    const wantStream = this.frameListeners.size > 0;
    for (const tab of this.tabs.values()) {
      const shouldStream = wantStream && tab.targetId === this.activeTabId;
      if (shouldStream && !tab.screencastActive) {
        tab.screencastActive = true;
        try {
          await this.launched.cdp.send(
            "Page.startScreencast",
            {
              format: "jpeg",
              quality: 58,
              maxWidth: this.viewport.width,
              maxHeight: this.viewport.height,
              everyNthFrame: 3,
            },
            tab.sessionId,
          );
        } catch {
          tab.screencastActive = false;
        }
      } else if (!shouldStream && tab.screencastActive) {
        tab.screencastActive = false;
        void this.launched.cdp.send("Page.stopScreencast", {}, tab.sessionId).catch(() => {});
      }
    }
  }

  private getTabOrThrow(tabId?: string, taskId?: string): TabRecord {
    this.touchActivity();
    const leasedId = !tabId && taskId ? this.taskTabs.get(taskId) : undefined;
    const validLeased = leasedId && this.tabs.has(leasedId) ? leasedId : undefined;
    const id = tabId || validLeased || this.activeTabId || this.tabs.keys().next().value;
    if (!id) throw new Error("No open browser tab.");
    const tab = this.tabs.get(id);
    if (!tab) throw new Error(`Unknown browser tab: ${id}`);
    tab.lastUsedAt = Date.now();
    return tab;
  }

  /** LRU eviction: keep open tabs within `this.maxTabs`, preferring inactive agent tabs first. */
  private async evictExcessTabs(protectTabId?: string): Promise<number> {
    if (!this.launched || this.launched.cdp.closed) return 0;
    let evicted = 0;
    while (this.tabs.size > this.maxTabs) {
      const candidates = [...this.tabs.values()]
        .filter((t) => t.targetId !== this.activeTabId && t.targetId !== protectTabId && !t.private)
        .sort((a, b) => {
          // Prefer evicting agent-driven tabs before user-driven tabs, then oldest first
          if (a.driver !== b.driver) return a.driver === "agent" ? -1 : 1;
          return a.lastUsedAt - b.lastUsedAt;
        });
      const victim = candidates[0];
      if (!victim) break;
      await this.closeTab(victim.targetId).catch(() => {});
      evicted++;
    }
    return evicted;
  }

  private assertCallerAllowed(tab: TabRecord, caller: "user" | "agent" | "vault", action: string): void {
    if ((caller === "agent" || caller === "vault") && tab.private) {
      throw new Error(`Tab "${tab.title}" is marked Private — Kiran cannot access it.`);
    }
    if (caller === "agent" && action !== "read") {
      if (isStrictOAuthUrl(tab.url)) {
        tab.driver = "user";
        this.emitChange();
        throw new Error(
          `Strict OAuth / identity page (${tab.url}) requires human interaction. Tab switched to You Driving — use Clean Chrome Sign-In.`,
        );
      }
      if (isSensitivePaymentUrl(tab.url)) {
        tab.driver = "user";
        this.emitChange();
        throw new Error(
          `Sensitive banking / payment page (${tab.url}) requires human interaction. Tab switched to You Driving.`,
        );
      }
      if (tab.driver === "user") {
        throw new Error(
          `Founder currently has Take Over control on "${tab.title}". Ask the founder to click "Hand Back to Kiran" first.`,
        );
      }
    }
  }

  async openTab(
    url = "about:blank",
    opts: { driver?: "user" | "agent"; private?: boolean; taskId?: string } = {},
  ): Promise<BrowserTabSummary> {
    await this.ensureStarted({ skipDefaultTab: true });
    const targetUrl = normalizeUrl(url);
    const { targetId } = await this.launched!.cdp.send<{ targetId: string }>("Target.createTarget", {
      url: targetUrl,
    });
    const effectiveDriver: "user" | "agent" =
      isStrictOAuthUrl(targetUrl) || isSensitivePaymentUrl(targetUrl)
        ? "user"
        : (opts.driver ?? "agent");
    const rec = await this.attachTarget(targetId, targetUrl, targetUrl, effectiveDriver, Boolean(opts.private));
    if (opts.taskId) {
      this.taskTabs.set(opts.taskId, targetId);
    }
    this.activeTabId = targetId;
    await this.launched!.cdp.send("Target.activateTarget", { targetId });
    await this.evictExcessTabs(targetId);
    await this.syncScreencasts();
    this.emitChange();
    return {
      id: rec.targetId,
      url: rec.url,
      title: rec.title,
      driver: rec.driver,
      private: rec.private,
      active: true,
    };
  }

  async selectTab(tabId: string): Promise<BrowserTabSummary> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.activeTabId = tab.targetId;
    await this.launched!.cdp.send("Target.activateTarget", { targetId: tab.targetId });
    await this.syncScreencasts();
    this.emitChange();
    return {
      id: tab.targetId,
      url: tab.url,
      title: tab.title,
      driver: tab.driver,
      private: tab.private,
      active: true,
    };
  }

  async closeTab(tabId: string): Promise<void> {
    if (!this.launched || this.launched.cdp.closed) return;
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.detachNetLog?.();
    tab.dialogs.detach();
    this.tabs.delete(tabId);
    this.lastFrameByTab.delete(tabId);
    try {
      this.onTabClosed?.(tabId);
    } catch {
      // ignore
    }
    for (const [k, leasedId] of this.taskTabs.entries()) {
      if (leasedId === tabId) this.taskTabs.delete(k);
    }
    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabs.keys().next().value ?? null;
    }
    await this.launched.cdp.send("Target.closeTarget", { targetId: tabId }).catch(() => {});
    if (this.tabs.size === 0) {
      await this.openTab("about:blank", { driver: "agent" });
    } else {
      await this.syncScreencasts();
      this.emitChange();
    }
  }

  setDriver(tabId: string, driver: "user" | "agent"): BrowserTabSummary {
    const tab = this.getTabOrThrow(tabId);
    tab.driver = driver;
    this.emitChange();
    return {
      id: tab.targetId,
      url: tab.url,
      title: tab.title,
      driver: tab.driver,
      private: tab.private,
      active: tab.targetId === this.activeTabId,
    };
  }

  setPrivate(tabId: string, isPrivate: boolean): BrowserTabSummary {
    const tab = this.getTabOrThrow(tabId);
    tab.private = isPrivate;
    if (isPrivate) tab.driver = "user";
    this.emitChange();
    return {
      id: tab.targetId,
      url: tab.url,
      title: tab.title,
      driver: tab.driver,
      private: tab.private,
      active: tab.targetId === this.activeTabId,
    };
  }

  async navigate(tabId: string, rawUrl: string, caller: "user" | "agent" = "user"): Promise<BrowserTabSummary> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "navigate");
    const url = normalizeUrl(rawUrl);
    await this.launched!.cdp.send("Page.navigate", { url }, tab.sessionId);
    tab.url = url;
    this.emitChange();
    setTimeout(() => void this.refreshTabMeta(tab), 1200);
    return {
      id: tab.targetId,
      url: tab.url,
      title: tab.title,
      driver: tab.driver,
      private: tab.private,
      active: tab.targetId === this.activeTabId,
    };
  }

  async back(tabId: string): Promise<void> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    const hist = await this.launched!.cdp.send<{ currentIndex: number; entries: { id: number }[] }>(
      "Page.getNavigationHistory",
      {},
      tab.sessionId,
    );
    if (hist.currentIndex > 0) {
      const prev = hist.entries[hist.currentIndex - 1];
      if (prev) await this.launched!.cdp.send("Page.navigateToHistoryEntry", { entryId: prev.id }, tab.sessionId);
    }
  }

  async forward(tabId: string): Promise<void> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    const hist = await this.launched!.cdp.send<{ currentIndex: number; entries: { id: number }[] }>(
      "Page.getNavigationHistory",
      {},
      tab.sessionId,
    );
    if (hist.currentIndex + 1 < hist.entries.length) {
      const next = hist.entries[hist.currentIndex + 1];
      if (next) await this.launched!.cdp.send("Page.navigateToHistoryEntry", { entryId: next.id }, tab.sessionId);
    }
  }

  async reload(tabId: string): Promise<void> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    await this.launched!.cdp.send("Page.reload", {}, tab.sessionId);
  }

  async resize(width: number, height: number): Promise<void> {
    const w = Math.max(420, Math.min(1920, Math.round(width)));
    const h = Math.max(360, Math.min(1200, Math.round(height)));
    if (w === this.viewport.width && h === this.viewport.height) return;
    this.viewport = { width: w, height: h };
    if (!this.launched || this.launched.cdp.closed) return;
    for (const tab of this.tabs.values()) {
      await this.launched.cdp
        .send(
          "Emulation.setDeviceMetricsOverride",
          { width: w, height: h, deviceScaleFactor: 1, mobile: false },
          tab.sessionId,
        )
        .catch(() => {});
    }
    // Restart active screencast at new dimensions
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (active?.screencastActive) {
      active.screencastActive = false;
      await this.launched.cdp.send("Page.stopScreencast", {}, active.sessionId).catch(() => {});
      await this.syncScreencasts();
    }
  }

  async mouseEvent(
    tabId: string,
    ev: {
      type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      clickCount?: number;
      deltaX?: number;
      deltaY?: number;
    },
    caller: "user" | "agent" = "user",
  ): Promise<void> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "mouse");
    await this.launched!.cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: ev.type,
        x: Math.round(ev.x),
        y: Math.round(ev.y),
        button: ev.button ?? "left",
        clickCount: ev.clickCount ?? 1,
        ...(ev.type === "mouseWheel" ? { deltaX: ev.deltaX ?? 0, deltaY: ev.deltaY ?? 0 } : {}),
      },
      tab.sessionId,
    );
  }

  async keyEvent(
    tabId: string,
    ev: {
      type: "keyDown" | "keyUp" | "char";
      key?: string;
      code?: string;
      text?: string;
      modifiers?: number;
      windowsVirtualKeyCode?: number;
    },
    caller: "user" | "agent" = "user",
  ): Promise<void> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "key");
    await this.launched!.cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: ev.type,
        ...(ev.key ? { key: ev.key } : {}),
        ...(ev.code ? { code: ev.code } : {}),
        ...(ev.text ? { text: ev.text, unmodifiedText: ev.text } : {}),
        ...(ev.modifiers ? { modifiers: ev.modifiers } : {}),
        ...(ev.windowsVirtualKeyCode ? { windowsVirtualKeyCode: ev.windowsVirtualKeyCode } : {}),
      },
      tab.sessionId,
    );
  }

  async insertText(tabId: string, text: string, caller: "user" | "agent" = "user"): Promise<void> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "type");
    await this.launched!.cdp.send("Input.insertText", { text }, tab.sessionId);
  }

  async captureScreenshot(tabId?: string): Promise<BrowserFrame> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    const { data } = await this.launched!.cdp.send<{ data: string }>(
      "Page.captureScreenshot",
      { format: "jpeg", quality: 78 },
      tab.sessionId,
    );
    const frame: BrowserFrame = {
      tabId: tab.targetId,
      dataBase64: data,
      width: this.viewport.width,
      height: this.viewport.height,
      timestamp: Date.now(),
    };
    this.lastFrameByTab.set(tab.targetId, frame);
    return frame;
  }

  subscribeFrames(listener: (frame: BrowserFrame) => void): () => void {
    this.frameListeners.add(listener);
    if (this.activeTabId) {
      const cached = this.lastFrameByTab.get(this.activeTabId);
      if (cached) listener(cached);
    }
    void this.syncScreencasts();
    return () => {
      this.frameListeners.delete(listener);
      if (this.frameListeners.size === 0) {
        void this.syncScreencasts();
      }
    };
  }

  async readPage(tabId?: string, caller: "user" | "agent" = "agent"): Promise<BrowserPageSnapshot> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "read");
    const expr = `(() => {
      const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const text = clean(document.body ? document.body.innerText : '').slice(0, 12000);
      const els = [];
      const nodes = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"], [role="tab"]');
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4 || rect.bottom < 0 || rect.top > window.innerHeight * 2) continue;
        const label = clean(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.value || '');
        if (!label && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') continue;
        els.push({
          index: els.length + 1,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || el.tagName.toLowerCase(),
          label: label.slice(0, 90),
          href: el.tagName === 'A' ? (el.href || undefined) : undefined,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
        });
        if (els.length >= 60) break;
      }
      return { url: location.href, title: document.title, text, elements: els };
    })()`;
    const res = await this.launched!.cdp.send<{
      result?: { value?: { url: string; title: string; text: string; elements: BrowserPageSnapshot["elements"] } };
    }>("Runtime.evaluate", { expression: expr, returnByValue: true }, tab.sessionId);
    const val = res.result?.value ?? { url: tab.url, title: tab.title, text: "", elements: [] };
    tab.url = val.url || tab.url;
    tab.title = val.title || tab.title;
    return { tabId: tab.targetId, ...val };
  }

  async inspectPoint(tabId: string | undefined, x: number, y: number): Promise<BrowserInspectedElement> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    if (tab.private) return { found: false };
    const expr = `((px, py) => {
      const el = document.elementFromPoint(px, py);
      if (!el) return { found: false };
      const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const tag = el.tagName.toLowerCase();
      const id = el.id ? '#' + el.id : '';
      const cls = typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
        : '';
      const rect = el.getBoundingClientRect();
      const text = clean(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title') || '').slice(0, 120);
      return {
        found: true,
        tag,
        role: el.getAttribute('role') || tag,
        text,
        selector: tag + id + cls,
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
      };
    })(${Math.round(x)}, ${Math.round(y)})`;
    const res = await this.launched!.cdp.send<{ result?: { value?: BrowserInspectedElement } }>(
      "Runtime.evaluate",
      { expression: expr, returnByValue: true },
      tab.sessionId,
    );
    return res.result?.value ?? { found: false };
  }

  async evalInTab<T = unknown>(
    tabId: string | undefined,
    expression: string,
    caller: "user" | "agent" | "vault" = "user",
  ): Promise<T> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "eval");
    const res = await this.launched!.cdp.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true, userGesture: caller === "user" || caller === "vault" },
      tab.sessionId,
    );
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Runtime.evaluate exception";
      throw new Error(msg);
    }
    return res.result?.value as T;
  }

  async sendCdpToTab<T = Record<string, unknown>>(
    tabId: string | undefined,
    method: string,
    params: Record<string, unknown> = {},
    caller: "user" | "agent" | "vault" = "vault",
  ): Promise<T> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "cdp");
    return this.launched!.cdp.send<T>(method, params, tab.sessionId);
  }

  async inspectHierarchy(
    tabId: string | undefined,
    x: number,
    y: number,
    parentSteps = 0,
  ): Promise<InspectedElementHierarchy> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    if (tab.private) {
      return { found: false, depth: 0, maxParentSteps: 0, ancestors: [] };
    }
    return inspectElementHierarchy(this.launched!.cdp, tab.sessionId, x, y, parentSteps);
  }

  async captureRegion(
    tabId: string | undefined,
    rect: CoDesignRect,
    outDir: string,
  ): Promise<CapturedRegionResult> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    return captureRegionWithElements(this.launched!.cdp, tab.sessionId, rect, outDir);
  }

  async applyStylePreview(
    tabId: string | undefined,
    selector: string,
    styles: Record<string, string>,
  ): Promise<StylePreviewResult> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    return applyLiveStylePreview(this.launched!.cdp, tab.sessionId, selector, styles);
  }

  async resetStylePreview(
    tabId: string | undefined,
    selector: string,
  ): Promise<{ found: boolean; restored: number }> {
    await this.ensureStarted();
    const tab = this.getTabOrThrow(tabId);
    return resetLiveStylePreview(this.launched!.cdp, tab.sessionId, selector);
  }

  async setDownloadDir(dir: string): Promise<void> {
    this.downloadDir = dir;
    mkdirSync(dir, { recursive: true });
    if (!this.launched || this.launched.cdp.closed) return;
    this.downloads?.detach();
    this.downloads = new DownloadTracker(this.launched.cdp, dir);
    await this.downloads.enable();
  }

  async clickByQuery(
    tabId: string,
    query: string,
    caller: "user" | "agent" = "agent",
  ): Promise<{ clicked: string; x: number; y: number }> {
    const snap = await this.readPage(tabId, caller);
    const tab = this.getTabOrThrow(tabId);
    this.assertCallerAllowed(tab, caller, "click");
    const q = query.trim().toLowerCase();
    const match =
      snap.elements.find((e) => e.label.toLowerCase() === q) ??
      snap.elements.find((e) => e.label.toLowerCase().includes(q));
    if (!match) {
      throw new Error(`No visible interactive element matching "${query}" on "${snap.title}".`);
    }
    await this.mouseEvent(tab.targetId, { type: "mousePressed", x: match.x, y: match.y, button: "left", clickCount: 1 }, caller);
    await this.mouseEvent(tab.targetId, { type: "mouseReleased", x: match.x, y: match.y, button: "left", clickCount: 1 }, caller);
    return { clicked: match.label, x: match.x, y: match.y };
  }

  async execCommand(req: BrowserCommandRequest): Promise<BrowserCommandResult> {
    if (req.verb === "help") {
      return executeBrowserCommand({} as DriverHost, req);
    }
    await this.ensureStarted();
    const cdp = this.launched!.cdp;
    const downloads =
      this.downloads ?? new DownloadTracker(cdp, this.downloadDir ?? join(this.filesRootDir, "downloads"));
    const host: DriverHost = {
      cdp,
      viewport: this.viewport,
      filesRootDir: this.filesRootDir,
      downloads,
      listTabs: () => this.status().tabs,
      getTab: (tabId?: string, taskId?: string) => this.getTabOrThrow(tabId, taskId),
      openTab: async (url, opts) => {
        const summary = await this.openTab(url, opts);
        return this.getTabOrThrow(summary.id);
      },
      selectTab: async (tabId) => {
        await this.selectTab(tabId);
        return this.getTabOrThrow(tabId);
      },
      closeTab: (tabId) => this.closeTab(tabId),
      navigateTab: async (tabId, url, caller) => {
        await this.navigate(tabId, url, caller);
        return this.getTabOrThrow(tabId);
      },
      navBack: (tabId) => this.back(tabId),
      navForward: (tabId) => this.forward(tabId),
      navReload: (tabId) => this.reload(tabId),
      assertAllowed: (tab, caller, action) => this.assertCallerAllowed(tab as TabRecord, caller, action),
      setDriver: (tabId, driver) => {
        this.setDriver(tabId, driver);
      },
      emitAction: (ev) => {
        try {
          this.onAgentAction?.(ev);
        } catch {
          // ignore
        }
      },
    };
    this.inFlightCommands++;
    try {
      return await executeBrowserCommand(host, req);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, verb: req.verb, text: msg, error: msg };
    } finally {
      this.inFlightCommands = Math.max(0, this.inFlightCommands - 1);
      this.touchActivity();
    }
  }

  releaseTaskTab(taskId: string, graceMs = 15_000): void {
    const existingTimer = this.pendingTaskReleases.get(taskId);
    if (existingTimer) clearTimeout(existingTimer);
    const tabId = this.taskTabs.get(taskId);
    if (!tabId) return;
    const timer = setTimeout(() => {
      this.pendingTaskReleases.delete(taskId);
      const leasedId = this.taskTabs.get(taskId);
      if (!leasedId) return;
      this.taskTabs.delete(taskId);
      // Do not close if another active task is still leasing this exact tab
      const stillLeased = [...this.taskTabs.values()].includes(leasedId);
      if (stillLeased) return;
      const tab = this.tabs.get(leasedId);
      if (!tab || tab.private || tab.driver !== "agent") return;
      // Keep the last single tab alive (3-min idle hibernator will sleep Chromium cleanly)
      if (this.tabs.size <= 1) return;
      // Don't rip away a tab the user is actively watching in the live browser pane
      if (this.frameListeners.size > 0 && this.activeTabId === leasedId) return;
      void this.closeTab(leasedId).catch(() => {});
    }, Math.max(0, graceMs));
    timer.unref?.();
    this.pendingTaskReleases.set(taskId, timer);
  }

  async relieveMemoryPressure(level: "moderate" | "critical"): Promise<{ evictedTabs: number }> {
    if (!this.launched || this.launched.cdp.closed) return { evictedTabs: 0 };
    let evictedTabs = 0;
    const victims = [...this.tabs.values()]
      .filter((t) => t.targetId !== this.activeTabId && !t.private && (level === "critical" || t.driver === "agent" || t.url === "about:blank"))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    for (const v of victims) {
      await this.closeTab(v.targetId).catch(() => {});
      evictedTabs++;
    }
    // Trim cached frames & network logs on all non-active tabs
    for (const [tid] of this.lastFrameByTab) {
      if (tid !== this.activeTabId) this.lastFrameByTab.delete(tid);
    }
    for (const t of this.tabs.values()) {
      if (t.targetId !== this.activeTabId) t.netLog.clear();
    }
    // Ask Chromium to run immediate V8 + Blink GC under simulated memory pressure
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : this.tabs.values().next().value;
    if (active) {
      await this.launched.cdp
        .send("Memory.simulatePressureNotification", { level }, active.sessionId)
        .catch(() => {});
    }
    return { evictedTabs };
  }

  async recycleIfIdle(): Promise<boolean> {
    if (!this.launched || this.launched.cdp.closed) return false;
    if (this.inFlightCommands > 0 || this.signInSession?.active) return false;
    const hasUserDriving = [...this.tabs.values()].some((t) => t.driver === "user" || t.private);
    if (hasUserDriving && this.frameListeners.size > 0) return false;
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    if (active?.url && /^https?:\/\//i.test(active.url)) {
      this.hibernatedUrl = active.url;
    }
    await this.closeAutomatedOnly();
    this.emitChange();
    return true;
  }

  /**
   * Cleanly close automated CDP Chromium (releasing the profile lock), open a
   * genuine un-automated visible Google Chrome window on the exact same
   * `~/neev/browser-profile`, and automatically resume inside Neev the moment
   * the user closes that Chrome window.
   */
  async openCleanSignInWindow(overrideUrl?: string): Promise<BrowserStatus> {
    const isRealExternalUrl = (u?: string | null): u is string => {
      const s = (u ?? "").trim();
      return (s.startsWith("http://") || s.startsWith("https://")) && !s.startsWith("http://127.0.0.1:");
    };
    const activeTab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    const otherExternalUrls = [...this.tabs.values()]
      .map((t) => t.url)
      .filter((u): u is string => isRealExternalUrl(u));
    const primaryUrl =
      (isRealExternalUrl(overrideUrl) ? overrideUrl.trim() : null) ??
      (isRealExternalUrl(activeTab?.url) ? activeTab!.url.trim() : null) ??
      otherExternalUrls[0] ??
      "https://accounts.google.com/";

    // Preserve up to 3 open external URLs so Neev restores them after sign-in
    const otherUrls = otherExternalUrls.filter((u) => u !== primaryUrl);
    this.signInRestoreUrls = [primaryUrl, ...otherUrls].slice(0, 3);

    // If a clean Chrome window is already open, just return current status
    if (this.signInChrome && !this.signInChrome.proc.killed && this.signInChrome.proc.exitCode === null) {
      return this.status();
    }

    // Release CDP Chromium lock & flush cookies before opening real Chrome
    await this.closeAutomatedOnly();
    await new Promise((r) => setTimeout(r, 250));

    const startedAt = Date.now();
    let launched: LaunchedCleanChrome;
    try {
      launched = launchCleanSignInChrome(this.profileDir, [primaryUrl]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      await this.ensureStarted().catch(() => {});
      this.emitChange();
      throw new Error(msg);
    }

    // Startup health probe (600ms): if Chrome crashes immediately (e.g. Missing X server or $DISPLAY),
    // report the real failure instead of pretending the founder finished signing in!
    const earlyFailure = await new Promise<string | null>((resolveProbe) => {
      let settled = false;
      const done = (errText: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        launched.proc.off("exit", onEarlyExit);
        launched.proc.off("error", onEarlyError);
        resolveProbe(errText);
      };
      const onEarlyExit = (code: number | null, signal: NodeJS.Signals | null) => {
        const stderr = launched.getStderrTail();
        if (code !== 0) {
          const detail = stderr ? stderr.split(/\r?\n/).slice(-3).join(" | ") : `exit code=${code ?? signal ?? "unknown"}`;
          done(`Visible Chrome failed to launch (${detail}).`);
        } else {
          // Clean exit within 600ms usually means Chrome delegated to another instance unexpectedly or closed immediately
          done(
            stderr
              ? `Visible Chrome exited immediately (${stderr.split(/\r?\n/).slice(-2).join(" | ")}).`
              : "Visible Chrome closed immediately before sign-in could begin.",
          );
        }
      };
      const onEarlyError = (err: Error) => {
        done(`Visible Chrome failed to start: ${err.message}`);
      };
      launched.proc.once("exit", onEarlyExit);
      launched.proc.once("error", onEarlyError);
      const timer = setTimeout(() => done(null), 600);
      timer.unref?.();
    });

    if (earlyFailure) {
      this.signInChrome = null;
      this.signInSession = null;
      this.lastError = earlyFailure;
      await this.ensureStarted().catch(() => {});
      this.emitChange();
      throw new Error(earlyFailure);
    }

    this.signInChrome = launched;
    this.signInSession = {
      active: true,
      url: primaryUrl,
      startedAt,
      binaryPath: launched.exe,
    };
    this.lastError = undefined;
    this.emitChange();

    // Auto-resume in Neev as soon as the user closes the real Chrome window cleanly!
    launched.proc.once("exit", (code, signal) => {
      if (this.signInChrome !== launched) return;
      this.signInChrome = null;
      const elapsedMs = Date.now() - startedAt;
      // Never fake "[Browser Sign-In Complete]" if Chrome crashed abnormally right after startup!
      if (code !== 0 && code !== null && elapsedMs < 2_500) {
        const stderr = launched.getStderrTail();
        this.lastError = `Visible Chrome crashed (${stderr || `code=${code}, signal=${signal}`}).`;
        this.signInSession = null;
        void this.ensureStarted()
          .catch(() => {})
          .finally(() => this.emitChange());
        return;
      }
      if (!this.resumingSignIn && this.signInSession?.active) {
        void this.resumeAfterCleanSignIn().catch(() => {
          this.signInSession = null;
          this.emitChange();
        });
      }
    });

    return this.status();
  }

  async resumeAfterCleanSignIn(): Promise<BrowserStatus> {
    if (this.resumingSignIn) return this.status();
    this.resumingSignIn = true;
    try {
      const cleanProc = this.signInChrome;
      this.signInChrome = null;
      if (cleanProc) {
        await cleanProc.close();
        // Give Chrome a brief moment to flush SQLite cookie journal & release SingletonLock
        await new Promise((r) => setTimeout(r, 350));
      }
      this.signInSession = null;
      this.emitChange();

      await this.ensureStarted();
      const restoreUrl = this.signInRestoreUrls[0];
      this.signInRestoreUrls = [];
      if (restoreUrl && this.activeTabId) {
        try {
          // Restore the authenticated site and hand it right back to the agent (unless it's a strict OAuth/payment URL)
          const postDriver: "agent" | "user" =
            isStrictOAuthUrl(restoreUrl) || isSensitivePaymentUrl(restoreUrl) ? "user" : "agent";
          this.setDriver(this.activeTabId, postDriver);
          await this.navigate(this.activeTabId, restoreUrl, postDriver);
        } catch {
          // non-fatal
        }
      }
      this.emitChange();
      try {
        this.onSignInResumed?.({ restoredUrl: restoreUrl, activeTabId: this.activeTabId });
      } catch {
        // non-fatal callback error
      }
      return this.status();
    } finally {
      this.resumingSignIn = false;
    }
  }

  private async closeAutomatedOnly(): Promise<void> {
    this.stopIdleWatcher();
    for (const t of this.pendingTaskReleases.values()) clearTimeout(t);
    this.pendingTaskReleases.clear();
    const cur = this.launched;
    this.launched = null;
    for (const tab of this.tabs.values()) {
      tab.detachNetLog?.();
      tab.dialogs.detach();
      try {
        this.onTabClosed?.(tab.targetId);
      } catch {
        // ignore
      }
    }
    this.downloads?.detach();
    this.downloads = null;
    this.tabs.clear();
    this.taskTabs.clear();
    this.pendingAttachTargets.clear();
    this.activeTabId = null;
    this.lastFrameByTab.clear();
    if (cur) await cur.close();
  }

  async closeAll(): Promise<void> {
    this.signInSession = null;
    const cleanProc = this.signInChrome;
    this.signInChrome = null;
    if (cleanProc) {
      await cleanProc.close();
    }
    await this.closeAutomatedOnly();
  }
}

export function createStubBrowserDevice(): BrowserDevice {
  const emptyStatus: BrowserStatus = {
    running: false,
    available: false,
    binaryPath: null,
    activeTabId: null,
    viewport: { width: 1280, height: 800 },
    tabs: [],
  };
  return {
    engine: "chromium",
    status: () => emptyStatus,
    ensureStarted: async () => emptyStatus,
    openTab: async () => {
      throw new Error("Stub browser unavailable in replay mode");
    },
    selectTab: async () => {
      throw new Error("Stub browser unavailable");
    },
    closeTab: async () => {},
    setDriver: () => {
      throw new Error("Stub browser unavailable");
    },
    setPrivate: () => {
      throw new Error("Stub browser unavailable");
    },
    navigate: async () => {
      throw new Error("Stub browser unavailable");
    },
    back: async () => {},
    forward: async () => {},
    reload: async () => {},
    resize: async () => {},
    mouseEvent: async () => {},
    keyEvent: async () => {},
    insertText: async () => {},
    captureScreenshot: async () => {
      throw new Error("Stub browser unavailable");
    },
    subscribeFrames: () => () => {},
    readPage: async () => {
      throw new Error("Stub browser unavailable");
    },
    inspectPoint: async () => ({ found: false }),
    evalInTab: async () => {
      throw new Error("Stub browser unavailable");
    },
    inspectHierarchy: async () => ({ found: false, depth: 0, maxParentSteps: 0, ancestors: [] }),
    captureRegion: async () => {
      throw new Error("Stub browser unavailable");
    },
    applyStylePreview: async (_tabId, selector) => ({ found: false, selector, styleDiff: {} }),
    resetStylePreview: async () => ({ found: false, restored: 0 }),
    setDownloadDir: async () => {},
    clickByQuery: async () => {
      throw new Error("Stub browser unavailable");
    },
    execCommand: async (req) => ({
      ok: false,
      verb: req.verb,
      text: "Stub browser unavailable in replay mode",
      error: "Stub browser unavailable in replay mode",
    }),
    openCleanSignInWindow: async () => emptyStatus,
    resumeAfterCleanSignIn: async () => emptyStatus,
    closeAll: async () => {},
  };
}
