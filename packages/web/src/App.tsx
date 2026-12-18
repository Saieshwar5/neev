import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  ActiveTurnState,
  BrowserAgentAction,
  BrowserAutoOpenMode,
  DriveFileEntry,
  LockedUiElement,
  NeedsMeItem,
  RightWingContext,
  ServerNotice,
  TimelineEvent,
  UiFeedbackChip,
} from "@neev/core";
import { PigmentAvatar, SectionLabel } from "@neev/ui-kit";
import { api, subscribeStream, type BootstrapPayload } from "./api.ts";
import { FileDrawer } from "./components/FileDrawer.tsx";
import { LeftShutter, type LeftShutterTab } from "./components/LeftShutter.tsx";
import { LeftWing, type AttachedChatFile } from "./components/LeftWing.tsx";
import { NeedsMeQueue } from "./components/NeedsMeQueue.tsx";
import { UnifiedBrowserStage } from "./components/UnifiedBrowserStage.tsx";
import { VaultDrawer } from "./components/VaultDrawer.tsx";

declare global {
  interface Window {
    neevDesktop?: {
      platform: string;
      isDesktop: boolean;
      browserStage?: {
        setSuspended: (suspended: boolean) => Promise<void>;
        hide: () => Promise<void>;
        listTabs: () => Promise<unknown>;
        openTab: (url?: string) => Promise<unknown>;
      };
    };
  }
}

type PendingBrowserUrl = {
  id: number;
  url: string;
  tabId?: string;
  handoffToUser?: boolean;
  reason?: string;
};

const AUTO_OPEN_ORDER: BrowserAutoOpenMode[] = ["smart", "always", "manual"];

const AUTO_OPEN_LABELS: Record<BrowserAutoOpenMode, { label: string; title: string }> = {
  smart: {
    label: "Smart",
    title: "Browser auto-open: Smart — opens for interactive actions & handoffs; background research stays quiet with Watch badge (click to cycle)",
  },
  always: {
    label: "Always",
    title: "Browser auto-open: Always — opens Right Browser whenever Kiran browses (click to cycle)",
  },
  manual: {
    label: "Manual",
    title: "Browser auto-open: Manual — only opens on click or mandatory 2FA/CAPTCHA/Checkout safety handoffs (click to cycle)",
  },
};

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function buildDriveViewerUrl(rootId: string, relPath: string): string {
  const encodedRel = relPath
    .split("/")
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `http://127.0.0.1:4747/view/${encodeURIComponent(rootId)}/${encodedRel}`;
}

export function App() {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [leftMode, setLeftMode] = useState<"chat" | "needs">("chat");
  const [activeDrawer, setActiveDrawer] = useState<"files" | "vault" | null>(null);
  const [leftShutterOpen, setLeftShutterOpen] = useState(false);
  const [leftShutterInitialTab, setLeftShutterInitialTab] = useState<LeftShutterTab>("identity");

  // On-Demand Right Browser Stage state (closed by default on load!)
  const [browserOpen, setBrowserOpen] = useState(false);
  const [stageTabCount, setStageTabCount] = useState(0);
  const [browserMaximized, setBrowserMaximized] = useState(false);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<PendingBrowserUrl | null>(null);
  const [lastBrowserAction, setLastBrowserAction] = useState<BrowserAgentAction | null>(null);
  const [quietBrowsing, setQuietBrowsing] = useState<{ reason: string; url?: string } | null>(null);
  const [eyeSync, setEyeSync] = useState(true);

  // Co-Design Feedback Chips, Locked Elements, Attached Files
  const [feedbackChips, setFeedbackChips] = useState<UiFeedbackChip[]>([]);
  const [lockedElements, setLockedElements] = useState<LockedUiElement[]>([]);
  const [attachedFiles, setAttachedFiles] = useState<AttachedChatFile[]>([]);

  // Conversations / Search / Drafts / Toasts
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<TimelineEvent[]>([]);
  const [draftFromApp, setDraftFromApp] = useState<{ id: number; text: string } | null>(null);
  const [focusComposerSignal, setFocusComposerSignal] = useState(0);
  const [filesRefreshSeq, setFilesRefreshSeq] = useState(0);
  const [vaultRefreshSeq, setVaultRefreshSeq] = useState(0);
  const [tvashterStarting, setTvashterStarting] = useState(false);
  const [shellToast, setShellToast] = useState<string | null>(null);

  // Resizable Split Ratio (persisted in localStorage)
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("neev:splitRatio"));
      return Number.isFinite(saved) && saved >= 0.3 && saved <= 0.72 ? saved : 0.46;
    } catch {
      return 0.46;
    }
  });
  const [draggingSplit, setDraggingSplit] = useState(false);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const autoOpenModeRef = useRef<BrowserAutoOpenMode>("smart");
  const browserOpenRef = useRef(browserOpen);

  useEffect(() => {
    browserOpenRef.current = browserOpen;
    if (browserOpen) {
      setQuietBrowsing(null);
    }
  }, [browserOpen]);

  useEffect(() => {
    autoOpenModeRef.current = data?.config.browserAutoOpen ?? "smart";
  }, [data?.config.browserAutoOpen]);

  useEffect(() => {
    try {
      localStorage.setItem("neev:splitRatio", splitRatio.toFixed(3));
    } catch {
      // ignore
    }
  }, [splitRatio]);

  useEffect(() => {
    if (!shellToast) return;
    const t = setTimeout(() => setShellToast(null), 4200);
    return () => clearTimeout(t);
  }, [shellToast]);

  const reload = useCallback(
    async (topicOverride?: string | null) => {
      try {
        const boot = await api.bootstrap();
        const topic = topicOverride !== undefined ? topicOverride : selectedTopicId;
        if (topic) {
          const filtered = await api.events("interactive", topic);
          boot.chatEvents = filtered.events;
        }
        setData(boot);
        if (boot.lockedUiElements) {
          setLockedElements(boot.lockedUiElements);
        }
        setLoadError(null);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    },
    [selectedTopicId],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  // Apply Modernist Indian materiality + personal pigment to <html>
  useEffect(() => {
    if (!data) return;
    document.documentElement.setAttribute("data-theme", data.config.theme);
    document.documentElement.setAttribute("data-pigment", data.identity.pigment);
  }, [data?.config.theme, data?.identity.pigment]);

  const handleAddFeedbackChip = useCallback(
    (partial: Omit<UiFeedbackChip, "id" | "badge" | "createdAt">) => {
      setFeedbackChips((prev) => {
        const nextBadge = prev.reduce((max, c) => Math.max(max, c.badge), 0) + 1;
        const chip: UiFeedbackChip = {
          ...partial,
          id: `chip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          badge: nextBadge,
          createdAt: Date.now(),
        };
        return [...prev, chip];
      });
    },
    [],
  );

  // Live SSE stream handling (thin invalidation + token streaming + Agent-First V2 notices)
  useEffect(() => {
    return subscribeStream((notice: ServerNotice) => {
      if (notice.type === "turn_started") {
        setData((prev) => (prev ? { ...prev, activeTurn: notice.turn } : prev));
      } else if (notice.type === "turn_delta") {
        setData((prev) => {
          if (!prev?.activeTurn || prev.activeTurn.turnId !== notice.turnId) return prev;
          const updated: ActiveTurnState = {
            ...prev.activeTurn,
            text: prev.activeTurn.text + notice.delta,
          };
          return { ...prev, activeTurn: updated };
        });
      } else if (notice.type === "turn_steered") {
        setData((prev) => {
          if (!prev?.activeTurn || prev.activeTurn.turnId !== notice.turnId) return prev;
          return {
            ...prev,
            activeTurn: { ...prev.activeTurn, steersQueued: prev.activeTurn.steersQueued + 1 },
          };
        });
      } else if (notice.type === "browser_action") {
        setLastBrowserAction(notice.action);
        if (!browserOpenRef.current && autoOpenModeRef.current !== "manual") {
          setActiveDrawer(null);
          setBrowserOpen(true);
          setQuietBrowsing(null);
        }
      } else if (notice.type === "browser_open_requested") {
        const mode = autoOpenModeRef.current;
        const shouldOpen =
          notice.handoffToUser === true ||
          mode === "always" ||
          (mode === "smart" && notice.interactive !== false);

        if (notice.url || notice.tabId || notice.handoffToUser) {
          setPendingBrowserUrl({
            id: Date.now() + Math.floor(Math.random() * 1000),
            url: notice.url ?? "",
            ...(notice.tabId ? { tabId: notice.tabId } : {}),
            handoffToUser: notice.handoffToUser,
            reason: notice.reason,
          });
        }

        if (shouldOpen) {
          setActiveDrawer(null);
          setBrowserOpen(true);
          setQuietBrowsing(null);
        } else if (!browserOpenRef.current) {
          setQuietBrowsing({
            reason: notice.reason || "Kiran browsing in background",
            url: notice.url,
          });
        }
        void reload();
      } else if (notice.type === "ui_feedback_chip") {
        setFeedbackChips((prev) => {
          if (prev.some((c) => c.id === notice.chip.id)) return prev;
          const nextBadge = prev.reduce((max, c) => Math.max(max, c.badge), 0) + 1;
          return [
            ...prev,
            {
              ...notice.chip,
              badge: notice.chip.badge > 0 ? notice.chip.badge : nextBadge,
            },
          ];
        });
      } else if (notice.type === "files_changed") {
        setFilesRefreshSeq((n) => n + 1);
        void reload();
      } else if (notice.type === "vault_changed") {
        setVaultRefreshSeq((n) => n + 1);
        void reload();
      } else if (notice.type === "tvashter_changed") {
        void reload();
      } else if (notice.type === "connector_event") {
        setData((prev) =>
          prev
            ? {
                ...prev,
                liveEvents: [notice.event, ...prev.liveEvents.filter((e) => e.id !== notice.event.id)].slice(0, 40),
              }
            : prev,
        );
      } else if (
        notice.type === "turn_finished" ||
        notice.type === "timeline_changed" ||
        notice.type === "config_changed" ||
        notice.type === "identity_changed" ||
        notice.type === "doctor_updated" ||
        notice.type === "kill_switch_changed" ||
        notice.type === "approval_changed" ||
        notice.type === "tasks_changed" ||
        notice.type === "deliverables_changed" ||
        notice.type === "jobs_changed" ||
        notice.type === "memory_changed" ||
        notice.type === "connectors_changed" ||
        notice.type === "mcp_changed" ||
        notice.type === "browser_changed" ||
        notice.type === "needs_me_changed" ||
        notice.type === "autonomy_changed"
      ) {
        void reload();
      }
    });
  }, [reload]);

  // Listen to Tvashter 3D Studio postMessage pin events
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const payload = ev.data;
      if (!payload || typeof payload !== "object") return;
      const msg = payload as Record<string, unknown>;
      if (msg.source !== "tvashter" || msg.type !== "pin_created") return;

      const partId = typeof msg.partId === "string" ? msg.partId : typeof msg.part === "string" ? msg.part : undefined;
      const note = typeof msg.note === "string" ? msg.note : typeof msg.comment === "string" ? msg.comment : undefined;
      const rawPt = Array.isArray(msg.pointMm) ? msg.pointMm : Array.isArray(msg.point) ? msg.point : null;
      const pointMm: [number, number, number] | undefined =
        rawPt && rawPt.length >= 3 && rawPt.slice(0, 3).every((n) => typeof n === "number")
          ? [rawPt[0] as number, rawPt[1] as number, rawPt[2] as number]
          : undefined;
      const label =
        typeof msg.label === "string" && msg.label.trim()
          ? msg.label.trim()
          : partId
            ? `3D Pin on ${partId}`
            : "3D Studio Pin";

      handleAddFeedbackChip({
        kind: "tvashter_3d",
        source: "tvashter",
        label,
        ...(note ? { note } : {}),
        ...(partId ? { partId } : {}),
        ...(pointMm ? { pointMm } : {}),
        ...(typeof msg.url === "string" ? { url: msg.url } : {}),
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [handleAddFeedbackChip]);

  // Keyboard shortcuts (Esc, Ctrl/Cmd+K, Alt+1, Alt+B, Alt+M, Alt+Space)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLeftShutterOpen(false);
        setActiveDrawer(null);
        setSearchOpen(false);
        setFloatingOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if (!e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "1") {
        e.preventDefault();
        setLeftShutterOpen((v) => !v);
        setActiveDrawer(null);
      } else if (k === "b") {
        e.preventDefault();
        setBrowserOpen((v) => {
          const next = !v;
          if (!next) {
            setBrowserMaximized(false);
            setFloatingOpen(false);
          }
          return next;
        });
      } else if (k === "m") {
        e.preventDefault();
        setBrowserOpen(true);
        setBrowserMaximized((v) => !v);
      } else if (e.code === "Space") {
        e.preventDefault();
        if (browserOpenRef.current) {
          setBrowserMaximized(true);
          setFloatingOpen((v) => !v);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Debounced FTS5 timeline search
  useEffect(() => {
    if (!searchOpen || !searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    const t = setTimeout(() => {
      void api.search(searchQuery).then((r) => setSearchResults(r.results)).catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  }, [searchOpen, searchQuery]);

  // Push Eye Sync workspace context to daemon
  useEffect(() => {
    if (!data) return;
    const activeTab =
      data.browser.tabs.find((t) => t.id === data.browser.activeTabId) ?? data.browser.tabs[0];
    const payload: Partial<RightWingContext> = {
      eyeSync,
      activeApp: "browser",
      web:
        browserOpen && activeTab
          ? {
              url: activeTab.private ? "" : activeTab.url,
              title: activeTab.private ? "Private Tab" : activeTab.title,
              private: activeTab.private,
              tabCount: data.browser.tabs.length,
            }
          : undefined,
    };
    void api.updateWorkspaceContext(payload).catch(() => {});
  }, [data?.browser.activeTabId, data?.browser.tabs.length, eyeSync, browserOpen]);

  // Drag-to-resize split between Left Chat and On-Demand Right Browser
  function startDragSplit(e: React.PointerEvent) {
    if (!browserOpen || browserMaximized) return;
    e.preventDefault();
    setDraggingSplit(true);
    const sidebarPx = sidebarCollapsed ? 56 : 196;
    const onMove = (ev: PointerEvent) => {
      const total = (shellRef.current?.clientWidth ?? window.innerWidth) - sidebarPx;
      if (total <= 300) return;
      const leftPx = ev.clientX - sidebarPx;
      const next = Math.min(0.68, Math.max(0.3, leftPx / total));
      setSplitRatio(next);
    };
    const onUp = () => {
      setDraggingSplit(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const handleOpenLeftShutter = useCallback((tab: LeftShutterTab) => {
    setLeftShutterInitialTab(tab);
    setLeftShutterOpen(true);
    setActiveDrawer(null);
    if (browserMaximized) setBrowserMaximized(false);
  }, [browserMaximized]);

  const handleDraftToChat = useCallback((text: string) => {
    setLeftMode("chat");
    setDraftFromApp({ id: Date.now(), text });
    if (browserMaximized) setFloatingOpen(true);
  }, [browserMaximized]);

  const handleOpenFileInBrowser = useCallback((rootId: string, relPath: string) => {
    const url = buildDriveViewerUrl(rootId, relPath);
    setActiveDrawer(null);
    setBrowserOpen(true);
    setPendingBrowserUrl({
      id: Date.now(),
      url,
      reason: `Viewing ${relPath}`,
    });
  }, []);

  const handleAttachFileToChat = useCallback((entry: DriveFileEntry) => {
    setAttachedFiles((prev) => {
      if (prev.some((f) => f.rootId === entry.rootId && f.relPath === entry.relPath)) return prev;
      return [...prev, { rootId: entry.rootId, relPath: entry.relPath, name: entry.name }];
    });
    setLeftMode("chat");
    setFocusComposerSignal((n) => n + 1);
  }, []);

  const handleDropUploadFile = useCallback(async (file: File) => {
    const dataBase64 = await fileToBase64(file);
    const relPath = `inbox/${file.name}`;
    const res = await api.driveUpload({ rootId: "workspace", relPath, dataBase64 });
    setFilesRefreshSeq((n) => n + 1);
    setAttachedFiles((prev) => {
      if (prev.some((f) => f.rootId === "workspace" && f.relPath === res.entry.relPath)) return prev;
      return [...prev, { rootId: "workspace", relPath: res.entry.relPath, name: res.entry.name }];
    });
  }, []);

  const handleOpenTvashter = useCallback(async () => {
    setTvashterStarting(true);
    setActiveDrawer(null);
    try {
      const res = await api.tvashterStart();
      const targetUrl = res.tvashter?.embedUrl || `${res.tvashter?.url || "http://127.0.0.1:4748"}/?embed=neev`;
      setBrowserOpen(true);
      setPendingBrowserUrl({
        id: Date.now(),
        url: targetUrl,
        reason: "Tvashter 3D Physical Product Studio",
      });
      void reload();
    } catch (err) {
      setShellToast(err instanceof Error ? err.message : "Could not start Tvashter 3D Studio.");
    } finally {
      setTvashterStarting(false);
    }
  }, [reload]);

  const handleOpenRightTarget = useCallback(
    (target: NonNullable<NeedsMeItem["rightTarget"]>) => {
      setActiveDrawer(null);
      setBrowserOpen(true);
      if (target.pathOrUrl) {
        const url = /^https?:\/\//i.test(target.pathOrUrl)
          ? target.pathOrUrl
          : buildDriveViewerUrl("workspace", target.pathOrUrl);
        setPendingBrowserUrl({ id: Date.now(), url, reason: target.label });
      }
    },
    [],
  );

  const handleCycleAutoOpenMode = useCallback(async () => {
    const current: BrowserAutoOpenMode = data?.config.browserAutoOpen ?? "smart";
    const idx = AUTO_OPEN_ORDER.indexOf(current);
    const next = AUTO_OPEN_ORDER[(idx + 1) % AUTO_OPEN_ORDER.length] ?? "smart";
    try {
      await api.updateConfig({ browserAutoOpen: next });
      void reload();
    } catch (err) {
      setShellToast(err instanceof Error ? err.message : String(err));
    }
  }, [data?.config.browserAutoOpen, reload]);

  const handleToggleTheme = useCallback(async () => {
    if (!data) return;
    const next = data.config.theme === "limestone" ? "basalt" : "limestone";
    document.documentElement.setAttribute("data-theme", next);
    try {
      await api.updateConfig({ theme: next });
      void reload();
    } catch {
      // ignore
    }
  }, [data, reload]);

  if (loadError) {
    return (
      <div style={{ padding: 32 }}>
        <h2>Cannot connect to neevd (127.0.0.1:4747)</h2>
        <p className="tabular">{loadError}</p>
        <button className="neev-btn neev-btn-accent" onClick={() => void reload()}>
          Retry
        </button>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", fontWeight: 800 }}>
        Booting Neev (नींव)…
      </div>
    );
  }

  const activeTopicTitle = selectedTopicId
    ? data.topics.find((t) => t.id === selectedTopicId)?.title ?? null
    : null;

  const autoOpenMode: BrowserAutoOpenMode = data.config.browserAutoOpen ?? "smart";
  const autoOpenMeta = AUTO_OPEN_LABELS[autoOpenMode];
  const enabledScheduleCount = data.autonomy.schedules.filter((s) => s.enabled).length;
  const tabCount = Math.max(stageTabCount, data.browser.tabs.length);
  const vaultUnlocked = Boolean(data.vaultStatus?.unlocked);
  const suspendedForOverlay =
    leftShutterOpen || activeDrawer !== null || searchOpen || (browserMaximized && floatingOpen);

  const shellModeClass = !browserOpen
    ? "mode-chat-only"
    : browserMaximized
      ? "mode-browser-max"
      : "mode-browser-split";

  const shellStyle =
    browserOpen && !browserMaximized
      ? ({
          "--split-left": `${(splitRatio * 100).toFixed(2)}fr`,
          "--split-right": `${((1 - splitRatio) * 100).toFixed(2)}fr`,
        } as React.CSSProperties)
      : undefined;

  const leftShutterTab = (
    <button
      type="button"
      className="shutter-tab-inline"
      onClick={() => {
        setLeftShutterOpen((v) => !v);
        setActiveDrawer(null);
      }}
    >
      <PigmentAvatar letter={data.identity.avatar} size={16} pulsing={data.activeTurn?.status === "running"} />
      <span>{data.identity.name}</span>
      <span className="tabular" style={{ opacity: 0.65 }}>· Alt+1 ▾</span>
    </button>
  );

  // Floating Top-Right Stage Pill (sleek, unobtrusive)
  const stagePill = (
    <div className="stage-pill-cluster" role="toolbar" aria-label="Stage Controls">
      <button
        type="button"
        className={`stage-pill-btn ${browserOpen ? "is-open" : ""} ${quietBrowsing && !browserOpen ? "is-watching" : ""}`}
        onClick={() => {
          setActiveDrawer(null);
          if (browserOpen) {
            setBrowserOpen(false);
            setBrowserMaximized(false);
            setFloatingOpen(false);
          } else {
            setBrowserOpen(true);
            setQuietBrowsing(null);
          }
        }}
        title={
          quietBrowsing && !browserOpen
            ? `${quietBrowsing.reason} — click to watch Kiran live`
            : browserOpen
              ? "Hide Right Browser (tabs stay alive in background · Alt+B)"
              : "Open On-Demand Right Browser (Alt+B)"
        }
      >
        {quietBrowsing && !browserOpen ? (
          <>
            <span className="stage-watch-dot" />
            <span>Watch</span>
          </>
        ) : (
          <>
            <span>🌐</span>
            <span className="tabular">{tabCount > 0 ? `${tabCount} ${tabCount === 1 ? "tab" : "tabs"}` : "Browser"}</span>
          </>
        )}
      </button>

      <button
        type="button"
        className="stage-pill-btn tabular"
        onClick={() => handleOpenLeftShutter("autonomy")}
        title={`${enabledScheduleCount} active autonomous schedules — click to open Autonomy`}
      >
        <span>⏰</span>
        <span>{enabledScheduleCount}</span>
      </button>

      <button
        type="button"
        className="stage-pill-btn stage-pill-mode"
        onClick={() => void handleCycleAutoOpenMode()}
        title={autoOpenMeta.title}
      >
        {autoOpenMeta.label}
      </button>
    </div>
  );

  return (
    <div
      ref={shellRef}
      style={shellStyle}
      className={`neev-shell-v2 ${shellModeClass} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
    >
      {/* 1. SLIM FAR-LEFT SIDEBAR (196px, collapsible to 56px) */}
      <aside className="col-far-left">
        <div
          style={{
            height: 40,
            padding: "0 10px",
            display: "flex",
            alignItems: "center",
            justifyContent: sidebarCollapsed ? "center" : "space-between",
            gap: 6,
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          {!sidebarCollapsed && (
            <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 800, fontSize: 12.5, letterSpacing: "0.05em" }}>
              <span style={{ color: "var(--agent-accent)" }}>■</span>
              <span>NEEV</span>
            </div>
          )}
          <button
            type="button"
            className="micro-action-btn"
            style={{ padding: "3px 6px", fontSize: 12 }}
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {sidebarCollapsed ? "»" : "«"}
          </button>
        </div>

        {/* Primary Agent-First Actions */}
        <div className="sidebar-actions-group">
          {/* 🔔 Needs Me */}
          <button
            type="button"
            className={`needs-me-sidebar-btn ${data.needsMe.length > 0 ? "is-urgent" : "is-clear"} ${leftMode === "needs" ? "is-active" : ""}`}
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            onClick={() => {
              setActiveDrawer(null);
              setLeftMode((m) => (m === "needs" ? "chat" : "needs"));
              if (browserMaximized) setBrowserMaximized(false);
            }}
            title={
              data.needsMe.length > 0
                ? `${data.needsMe.length} item(s) waiting on your decision`
                : "Needs Me: 0 — All autonomous work running smoothly"
            }
          >
            {sidebarCollapsed ? (
              <span className="tabular" style={{ fontWeight: 900, fontSize: 11.5 }}>
                {data.needsMe.length > 0 ? `🔔${data.needsMe.length}` : "🔔"}
              </span>
            ) : (
              <>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span>🔔</span>
                  <span>Needs Me</span>
                </span>
                <span
                  className="tabular"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 900,
                    padding: "1px 6px",
                    borderRadius: 3,
                    background:
                      leftMode === "needs"
                        ? "rgba(255,255,255,0.22)"
                        : data.needsMe.length > 0
                          ? "var(--pigment-vermilion)"
                          : "var(--bg-surface)",
                    color:
                      leftMode === "needs" || data.needsMe.length > 0 ? "#FAF7F1" : "var(--ink-muted)",
                  }}
                >
                  {data.needsMe.length}
                </span>
              </>
            )}
          </button>

          {/* 📁 Files Drawer */}
          <button
            type="button"
            className={`sidebar-nav-btn ${activeDrawer === "files" ? "is-active" : ""}`}
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            onClick={() => {
              setLeftShutterOpen(false);
              setActiveDrawer((d) => (d === "files" ? null : "files"));
            }}
            title="Open Neev Drive & Mounted Folders"
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <span>📁</span>
              {!sidebarCollapsed && <span>Files</span>}
            </span>
            {!sidebarCollapsed && (data.mounts?.length ?? 0) > 0 && (
              <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                +{(data.mounts?.length ?? 0)}
              </span>
            )}
          </button>

          {/* 🔐 Vault Drawer */}
          <button
            type="button"
            className={`sidebar-nav-btn ${activeDrawer === "vault" ? "is-active" : ""}`}
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            onClick={() => {
              setLeftShutterOpen(false);
              setActiveDrawer((d) => (d === "vault" ? null : "vault"));
            }}
            title={vaultUnlocked ? "Encrypted Password Vault (Unlocked)" : "Encrypted Password Vault (Locked)"}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7, position: "relative" }}>
              <span>🔐</span>
              {!sidebarCollapsed && <span>Vault</span>}
              {sidebarCollapsed && vaultUnlocked && <span className="sidebar-vault-dot is-collapsed" />}
            </span>
            {!sidebarCollapsed && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                {vaultUnlocked && <span className="sidebar-vault-dot" title="Vault unlocked" />}
                {data.vaultStatus && data.vaultStatus.count > 0 && (
                  <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                    {data.vaultStatus.count}
                  </span>
                )}
              </span>
            )}
          </button>

          {/* 🧊 3D Studio (Tvashter) */}
          <button
            type="button"
            className={`sidebar-nav-btn ${data.tvashter?.running && browserOpen ? "is-active-soft" : ""}`}
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            disabled={tvashterStarting}
            onClick={() => void handleOpenTvashter()}
            title="Open Tvashter Physical Product 3D Studio in Right Browser"
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <span>🧊</span>
              {!sidebarCollapsed && <span>{tvashterStarting ? "Starting…" : "3D Studio"}</span>}
            </span>
            {!sidebarCollapsed && data.tvashter?.running && (
              <span className="sidebar-vault-dot" title="Tvashter running" />
            )}
          </button>

          {/* 🔍 Search (⌘K) */}
          <button
            type="button"
            className="sidebar-search-btn"
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            onClick={() => {
              setActiveDrawer(null);
              setSearchOpen(true);
            }}
            title="Search Infinite Timeline (Ctrl/Cmd+K)"
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span>🔍</span>
              {!sidebarCollapsed && <span>Search</span>}
            </span>
            {!sidebarCollapsed && <span className="tabular" style={{ opacity: 0.55, fontSize: 10 }}>⌘K</span>}
          </button>
        </div>

        {/* Conversations / Topics + New Chat */}
        <div style={{ flex: 1, overflowY: "auto", padding: "6px 8px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: sidebarCollapsed ? "center" : "space-between",
              gap: 4,
              marginBottom: 4,
            }}
          >
            {!sidebarCollapsed && <SectionLabel>Conversations</SectionLabel>}
            <button
              type="button"
              className="sidebar-new-chat-btn"
              onClick={() => {
                setActiveDrawer(null);
                setLeftMode("chat");
                setSelectedTopicId(null);
                setFocusComposerSignal((n) => n + 1);
                void reload(null);
              }}
              title="Start a new chat on the timeline"
            >
              {sidebarCollapsed ? "+" : "+ New Chat"}
            </button>
          </div>

          <button
            type="button"
            className={`topic-item ${leftMode === "chat" && selectedTopicId === null ? "active" : ""}`}
            onClick={() => {
              setLeftMode("chat");
              setSelectedTopicId(null);
              void reload(null);
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 700 }}>{sidebarCollapsed ? "∞" : "∞ Full Timeline"}</span>
          </button>

          {data.topics.map((t) => (
            <button
              type="button"
              key={t.id}
              className={`topic-item ${leftMode === "chat" && selectedTopicId === t.id ? "active" : ""}`}
              onClick={() => {
                setSelectedTopicId(t.id);
                setLeftMode("chat");
                void reload(t.id);
              }}
              title={t.title}
            >
              <span style={{ fontSize: 12, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {sidebarCollapsed ? t.title.slice(0, 2).toUpperCase() : t.title}
              </span>
              {!sidebarCollapsed && (
                <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                  {t.eventCount} msgs
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Sidebar Footer: Spend + Quick Materiality Toggle */}
        <div className="sidebar-footer">
          <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {sidebarCollapsed
              ? `$${data.spend.apiSpendUsd.toFixed(0)}`
              : `${data.spend.cliTurns} CLI · $${data.spend.apiSpendUsd.toFixed(2)}`}
          </div>
          <button
            type="button"
            className="micro-action-btn"
            style={{ padding: "2px 5px", fontSize: 12 }}
            onClick={() => void handleToggleTheme()}
            title={data.config.theme === "limestone" ? "Switch to Basalt Night" : "Switch to Limestone Day"}
          >
            {data.config.theme === "limestone" ? "☾" : "☀"}
          </button>
        </div>
      </aside>

      {/* SLIDE-OUT DRAWERS (Files & Vault) + Soft Dismiss Backdrop */}
      {activeDrawer !== null && (
        <div
          className="drawer-backdrop-soft"
          style={{ left: sidebarCollapsed ? 56 : 196 }}
          onClick={() => setActiveDrawer(null)}
        />
      )}

      <FileDrawer
        open={activeDrawer === "files"}
        sidebarCollapsed={sidebarCollapsed}
        roots={data.driveRoots ?? []}
        mounts={data.mounts ?? []}
        refreshSeq={filesRefreshSeq}
        onClose={() => setActiveDrawer(null)}
        onOpenFileInBrowser={handleOpenFileInBrowser}
        onAttachFileToChat={handleAttachFileToChat}
        onRefreshBootstrap={() => void reload()}
      />

      <VaultDrawer
        open={activeDrawer === "vault"}
        sidebarCollapsed={sidebarCollapsed}
        vaultStatus={data.vaultStatus}
        refreshSeq={vaultRefreshSeq}
        onClose={() => setActiveDrawer(null)}
        onRefreshBootstrap={() => void reload()}
      />

      {/* 2. PURE CENTERED CHAT (or Split Left Chat) / NEEDS ME */}
      <section className="col-left-wing">
        {leftShutterOpen && (
          <LeftShutter
            initialTab={leftShutterInitialTab}
            identity={data.identity}
            config={data.config}
            runners={data.runners}
            spend={data.spend}
            credentials={data.credentials}
            node={data.node}
            memories={data.memories}
            knowhow={data.knowhow}
            sleepRuns={data.sleepRuns}
            mcp={data.mcp}
            autonomy={data.autonomy}
            liveEvents={data.liveEvents}
            toolCount={data.tools.length}
            safeMode={data.safeMode}
            onDraftToChat={handleDraftToChat}
            onClose={() => setLeftShutterOpen(false)}
            onRefresh={() => void reload()}
          />
        )}

        {shellToast && (
          <div className="shell-toast-banner" role="status">
            <span>{shellToast}</span>
            <button type="button" className="micro-action-btn" onClick={() => setShellToast(null)}>
              ✕
            </button>
          </div>
        )}

        {leftMode === "needs" ? (
          <NeedsMeQueue
            items={data.needsMe}
            shutterTab={leftShutterTab}
            onBackToChat={() => setLeftMode("chat")}
            onDiscussInChat={handleDraftToChat}
            onOpenRightTarget={handleOpenRightTarget}
            onRefresh={() => void reload()}
          />
        ) : (
          <LeftWing
            identity={data.identity}
            config={data.config}
            runners={data.runners}
            topics={data.topics}
            approvals={data.approvals}
            jobs={data.jobs}
            chatEvents={data.chatEvents}
            activeTurn={data.activeTurn}
            activeTopicTitle={activeTopicTitle}
            onClearTopic={() => {
              setSelectedTopicId(null);
              void reload(null);
            }}
            shutterTab={leftShutterTab}
            stagePill={stagePill}
            centeredMode={!browserOpen}
            feedbackChips={feedbackChips}
            onRemoveFeedbackChip={(id) =>
              setFeedbackChips((prev) => prev.filter((c) => c.id !== id))
            }
            onClearFeedbackChips={() => setFeedbackChips([])}
            attachedFiles={attachedFiles}
            onRemoveAttachedFile={(relPath) =>
              setAttachedFiles((prev) => prev.filter((f) => f.relPath !== relPath))
            }
            onDropUploadFile={handleDropUploadFile}
            focusSignal={focusComposerSignal}
            enableTypeAnywhere={!browserMaximized && !suspendedForOverlay}
            draftFromApp={draftFromApp}
            onRefresh={() => void reload()}
          />
        )}
      </section>

      {/* 3. ON-DEMAND RIGHT BROWSER STAGE (Always mounted so tabs stay alive when hidden!) */}
      <main
        className={`col-browser-stage ${browserOpen ? "is-open" : "is-hidden"}`}
        aria-hidden={!browserOpen}
      >
        {browserOpen && !browserMaximized && (
          <div
            className={`split-divider-v2 ${draggingSplit ? "is-dragging" : ""}`}
            onPointerDown={startDragSplit}
            onDoubleClick={() => setSplitRatio(0.46)}
            title="Drag to resize split (double-click to reset)"
          />
        )}

        <UnifiedBrowserStage
          visible={browserOpen}
          browser={data.browser}
          tvashter={data.tvashter}
          customApps={data.customApps}
          pendingUrl={pendingBrowserUrl}
          lastAgentAction={lastBrowserAction}
          lockedElements={lockedElements}
          suspendedForOverlay={suspendedForOverlay}
          eyeSync={eyeSync}
          onToggleEyeSync={() => setEyeSync((v) => !v)}
          onHide={() => {
            setBrowserOpen(false);
            setBrowserMaximized(false);
            setFloatingOpen(false);
          }}
          onToggleMaximize={() => setBrowserMaximized((v) => !v)}
          isMaximized={browserMaximized}
          onAddFeedbackChip={handleAddFeedbackChip}
          onLocksChanged={(locks: LockedUiElement[]) => setLockedElements(locks)}
          onRefresh={() => void reload()}
          onOpenTvashter={() => void handleOpenTvashter()}
          onTabCountChange={setStageTabCount}
        />
      </main>

      {/* FLOATING KIRAN PILL + POPOVER WHEN RIGHT BROWSER IS MAXIMIZED */}
      {browserOpen && browserMaximized && (
        <>
          <button
            type="button"
            className="floating-agent-pill"
            onClick={() => setFloatingOpen((v) => !v)}
            title="Toggle Floating Kiran Chat (Alt+Space)"
          >
            <PigmentAvatar letter={data.identity.avatar} size={24} pulsing={data.activeTurn?.status === "running"} />
            <span>{data.identity.name}</span>
            {feedbackChips.length > 0 && (
              <span className="neev-badge tabular" style={{ fontSize: 10, padding: "1px 5px" }}>
                {feedbackChips.length}
              </span>
            )}
            <span className="tabular" style={{ fontSize: 10, opacity: 0.7 }}>Alt+Space</span>
          </button>

          {floatingOpen && (
            <div className="floating-agent-popover" role="dialog" aria-label="Floating Kiran Chat">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 12px",
                  background: "var(--bg-surface)",
                  borderBottom: "1.5px solid var(--border-strong)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13 }}>
                  <PigmentAvatar letter={data.identity.avatar} size={20} />
                  <span>{data.identity.name}</span>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "3px 8px", fontSize: 11 }}
                    onClick={() => {
                      setFloatingOpen(false);
                      setBrowserMaximized(false);
                    }}
                  >
                    ◧ Restore Split
                  </button>
                  <button
                    type="button"
                    className="neev-btn neev-btn-ghost"
                    style={{ padding: "3px 7px" }}
                    onClick={() => setFloatingOpen(false)}
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, minHeight: 0 }}>
                <LeftWing
                  identity={data.identity}
                  config={data.config}
                  runners={data.runners}
                  topics={data.topics}
                  approvals={data.approvals}
                  jobs={data.jobs}
                  chatEvents={data.chatEvents}
                  activeTurn={data.activeTurn}
                  activeTopicTitle={activeTopicTitle}
                  onClearTopic={() => {
                    setSelectedTopicId(null);
                    void reload(null);
                  }}
                  compact
                  feedbackChips={feedbackChips}
                  onRemoveFeedbackChip={(id) =>
                    setFeedbackChips((prev) => prev.filter((c) => c.id !== id))
                  }
                  onClearFeedbackChips={() => setFeedbackChips([])}
                  attachedFiles={attachedFiles}
                  onRemoveAttachedFile={(relPath) =>
                    setAttachedFiles((prev) => prev.filter((f) => f.relPath !== relPath))
                  }
                  onDropUploadFile={handleDropUploadFile}
                  draftFromApp={draftFromApp}
                  onRefresh={() => void reload()}
                />
              </div>
            </div>
          )}
        </>
      )}

      {/* CMD+K FTS5 SEARCH MODAL */}
      {searchOpen && (
        <div className="modal-backdrop" onClick={() => setSearchOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <SectionLabel>Search Infinite Timeline (SQLite FTS5)</SectionLabel>
            <input
              autoFocus
              className="neev-input"
              placeholder="Search past turns, decisions, topics…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div style={{ marginTop: 10, maxHeight: 300, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
              {searchResults.map((r) => (
                <div key={r.id} className="neev-card" style={{ padding: "8px 10px" }}>
                  <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                    {r.role} · {r.runnerId ?? "neev"} · {new Date(r.createdAt).toLocaleString()}
                  </div>
                  <div style={{ fontSize: 12.5, marginTop: 3 }}>{r.content.slice(0, 220)}</div>
                </div>
              ))}
              {searchQuery.trim() && searchResults.length === 0 && (
                <div style={{ fontSize: 12, color: "var(--ink-muted)", padding: 8 }}>No matches found.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
