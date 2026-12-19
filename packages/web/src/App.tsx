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
  UiFeedbackChip,
} from "@neev/core";
import { api, subscribeStream, type BootstrapPayload } from "./api.ts";
import { getStoredAvatarId, setStoredAvatarId, type AgentAvatarId } from "./avatars/catalog.ts";
import { AgentAvatar3D, type AgentPresenceState } from "./components/AgentAvatar3D.tsx";
import { AgentOsModal, type AgentOsTab } from "./components/AgentOsModal.tsx";
import { ArticleReaderModal } from "./components/ArticleReaderModal.tsx";
import { CommandSearchModal } from "./components/CommandSearchModal.tsx";
import { CompanionPresenceCard } from "./components/CompanionPresenceCard.tsx";
import { LeftWing, type AttachedChatFile } from "./components/LeftWing.tsx";
import { UnifiedBrowserStage } from "./components/UnifiedBrowserStage.tsx";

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

  // Selected 3D Companion Avatar (5 real-time CC0 VRM companions)
  const [avatarId, setAvatarId] = useState<AgentAvatarId>(() => getStoredAvatarId());
  const [voiceListening, setVoiceListening] = useState(false);

  // Responsive width tracker: shows Vertical Companion Card on spacious desktop left margin, auto-folds on narrow/split!
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440,
  );

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Centered Blurred Liquid Glass Agent OS Modal (opens in the middle when clicking Kiran!)
  const [agentOsOpen, setAgentOsOpen] = useState(false);
  const [agentOsTab, setAgentOsTab] = useState<AgentOsTab>("home");
  const [searchOpen, setSearchOpen] = useState(false);
  const [openArticleId, setOpenArticleId] = useState<string | null>(null);

  // Dynamic On-Demand Right Agent Surface (empty at rest!)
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

  // Conversations / Drafts / Toasts
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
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
      return Number.isFinite(saved) && saved >= 0.3 && saved <= 0.65 ? saved : 0.4;
    } catch {
      return 0.4;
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

  const handleSelectAvatar = useCallback((id: AgentAvatarId) => {
    setAvatarId(id);
    setStoredAvatarId(id);
  }, []);

  const openAgentOs = useCallback((tab?: AgentOsTab) => {
    setAgentOsTab(tab ?? "home");
    setSearchOpen(false);
    setAgentOsOpen(true);
  }, []);

  const selectedTopicIdRef = useRef<string | null>(selectedTopicId);
  selectedTopicIdRef.current = selectedTopicId;
  const reloadSeqRef = useRef(0);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async (topicOverride?: string | null) => {
    const seq = ++reloadSeqRef.current;
    try {
      const boot = await api.bootstrap();
      const topic = topicOverride !== undefined ? topicOverride : selectedTopicIdRef.current;
      if (topic) {
        const filtered = await api.events("interactive", topic);
        boot.chatEvents = filtered.events;
      }
      if (seq !== reloadSeqRef.current) return; // drop stale overlapping response
      setData(boot);
      if (boot.lockedUiElements) {
        setLockedElements(boot.lockedUiElements);
      }
      setLoadError(null);
    } catch (e) {
      if (seq === reloadSeqRef.current) {
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    }
  }, []);

  // Coalesce burst SSE invalidations (e.g. turn_finished + timeline_changed + task_finished) into 1 fetch.
  const scheduleReload = useCallback(() => {
    if (reloadTimerRef.current) return;
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      void reload();
    }, 80);
  }, [reload]);

  useEffect(() => {
    void reload(selectedTopicId);
  }, [reload, selectedTopicId]);

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    };
  }, []);

  // Apply Soft Liquid Glass materiality + personal pigment to <html>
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

  // Live SSE stream handling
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
          setAgentOsOpen(false);
          setBrowserOpen(true);
          setQuietBrowsing(null);
        } else if (!browserOpenRef.current) {
          setQuietBrowsing({
            reason: notice.reason || "Working in background",
            url: notice.url,
          });
        }
        scheduleReload();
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
        scheduleReload();
      } else if (notice.type === "vault_changed") {
        setVaultRefreshSeq((n) => n + 1);
        scheduleReload();
      } else if (notice.type === "tvashter_changed") {
        scheduleReload();
      } else if (notice.type === "connector_event") {
        setData((prev) =>
          prev
            ? {
                ...prev,
                liveEvents: [notice.event, ...prev.liveEvents.filter((e) => e.id !== notice.event.id)].slice(0, 40),
              }
            : prev,
        );
      } else if (notice.type === "frontdesk_delta") {
        setData((prev) => {
          if (!prev?.activeTurn || prev.activeTurn.turnId !== notice.turnId) return prev;
          return {
            ...prev,
            activeTurn: {
              ...prev.activeTurn,
              ...(notice.decision ? { decision: notice.decision } : {}),
            },
          };
        });
      } else if (notice.type === "task_created" || notice.type === "task_updated" || notice.type === "task_finished") {
        setData((prev) => {
          if (!prev) return prev;
          const existing = prev.agentTasks ?? [];
          const next = [notice.task, ...existing.filter((t) => t.id !== notice.task.id)].sort(
            (a, b) => b.createdAt - a.createdAt,
          );
          return { ...prev, agentTasks: next };
        });
        if (notice.type === "task_created" || notice.type === "task_finished") {
          scheduleReload();
        }
      } else if (notice.type === "task_progress") {
        setData((prev) => {
          if (!prev?.agentTasks) return prev;
          return {
            ...prev,
            agentTasks: prev.agentTasks.map((t) =>
              t.id === notice.taskId
                ? {
                    ...t,
                    lastProgress: notice.progress,
                    ...(notice.progressPct !== undefined ? { progressPct: notice.progressPct } : {}),
                  }
                : t,
            ),
          };
        });
      } else if (notice.type === "task_routed" || notice.type === "article_changed") {
        scheduleReload();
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
        scheduleReload();
      }
    });
  }, [scheduleReload]);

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

  // Global keyboard shortcuts (Esc, Cmd/Ctrl+K -> Centered Agent OS Sessions, Alt+1 -> Agent OS, Alt+B, Alt+M, Alt+Space)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAgentOsOpen(false);
        setSearchOpen(false);
        setOpenArticleId(null);
        setFloatingOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAgentOsOpen(false);
        setSearchOpen((v) => !v);
        return;
      }
      if (!e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "1") {
        e.preventDefault();
        setAgentOsOpen((v) => !v);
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

  // Drag-to-resize split between Left Co-Work Stream and Dynamic Right Agent Surface
  function startDragSplit(e: React.PointerEvent) {
    if (!browserOpen || browserMaximized) return;
    e.preventDefault();
    setDraggingSplit(true);
    const onMove = (ev: PointerEvent) => {
      const total = shellRef.current?.clientWidth ?? window.innerWidth;
      if (total <= 360) return;
      const next = Math.min(0.62, Math.max(0.3, ev.clientX / total));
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

  const handleDraftToChat = useCallback(
    (text: string) => {
      setDraftFromApp({ id: Date.now(), text });
      if (browserMaximized) setFloatingOpen(true);
    },
    [browserMaximized],
  );

  const handleOpenFileInBrowser = useCallback((rootId: string, relPath: string) => {
    const url = buildDriveViewerUrl(rootId, relPath);
    setAgentOsOpen(false);
    setBrowserOpen(true);
    setPendingBrowserUrl({
      id: Date.now(),
      url,
      reason: `Viewing ${relPath}`,
    });
  }, []);

  const handleStageTarget = useCallback((pathOrUrl: string, label?: string) => {
    setAgentOsOpen(false);
    setBrowserOpen(true);
    const url =
      /^https?:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith("/view/") || pathOrUrl.startsWith("/app/")
        ? pathOrUrl
        : buildDriveViewerUrl("workspace", pathOrUrl);
    setPendingBrowserUrl({
      id: Date.now(),
      url,
      reason: label || pathOrUrl,
    });
  }, []);

  const handleAttachFileToChat = useCallback((entry: DriveFileEntry) => {
    setAttachedFiles((prev) => {
      if (prev.some((f) => f.rootId === entry.rootId && f.relPath === entry.relPath)) return prev;
      return [...prev, { rootId: entry.rootId, relPath: entry.relPath, name: entry.name }];
    });
    setFocusComposerSignal((n) => n + 1);
  }, []);

  const handleDropUploadFile = useCallback(async (file: File) => {
    const dataBase64 = await fileToBase64(file);
    const relPath = `inbox/${file.name}`;
    const res = await api.driveUpload({ rootId: "workspace", relPath, dataBase64 });
    setFilesRefreshSeq((n) => n + 1);
    setAttachedFiles((prev) => {
      if (prev.some((f) => f.rootId === "workspace" && f.relPath === res.entry.relPath)) return prev;
      return [
        ...prev,
        {
          rootId: "workspace",
          relPath: res.entry.relPath,
          name: res.entry.name,
          quickSummary: res.meta?.summary,
        },
      ];
    });
  }, []);

  const handleOpenTvashter = useCallback(async () => {
    setTvashterStarting(true);
    setAgentOsOpen(false);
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
      setAgentOsOpen(false);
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
    const root = document.documentElement;
    root.classList.add("theme-switching");
    root.setAttribute("data-theme", next);
    void root.offsetHeight;
    requestAnimationFrame(() => root.classList.remove("theme-switching"));
    try {
      await api.updateConfig({ theme: next });
      void reload();
    } catch {
      // ignore
    }
  }, [data, reload]);

  if (loadError) {
    return (
      <div style={{ padding: 36, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 12 }}>
        <h2 style={{ margin: 0 }}>Cannot connect to neevd (127.0.0.1:4747)</h2>
        <p className="tabular" style={{ margin: 0, color: "var(--ink-muted)" }}>{loadError}</p>
        <button className="neev-btn neev-btn-accent" onClick={() => void reload()}>
          Retry Connection
        </button>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", fontWeight: 700, fontSize: 15 }}>
        Booting Neev (नींव)…
      </div>
    );
  }

  const activeTopicTitle = selectedTopicId
    ? data.topics.find((t) => t.id === selectedTopicId)?.title ?? null
    : null;

  const isRunning =
    data.activeTurn?.status === "running" ||
    (data.agentTasks ?? []).some((t) => t.status === "running");
  const presenceState: AgentPresenceState = isRunning
    ? "working"
    : voiceListening
      ? "listening"
      : data.needsMe.length > 0
        ? "away"
        : "idle";

  const presenceLabel =
    presenceState === "working"
      ? "Working…"
      : presenceState === "listening"
        ? "Listening…"
        : presenceState === "away"
          ? `${data.needsMe.length} Away`
          : "Ready";

  const tabCount = Math.max(stageTabCount, data.browser.tabs.length);
  const autoOpenMode: BrowserAutoOpenMode = data.config.browserAutoOpen ?? "smart";
  const suspendedForOverlay = agentOsOpen || searchOpen || Boolean(openArticleId) || (browserMaximized && floatingOpen);
  const activeArticle = openArticleId ? (data.articles ?? []).find((a) => a.id === openArticleId) ?? null : null;

  const shellModeClass = !browserOpen
    ? "living-mode-rest"
    : browserMaximized
      ? "living-mode-deep"
      : "living-mode-split";

  const shellStyle =
    browserOpen && !browserMaximized
      ? ({
          "--split-left": `${(splitRatio * 100).toFixed(2)}fr`,
          "--split-right": `${((1 - splitRatio) * 100).toFixed(2)}fr`,
        } as React.CSSProperties)
      : undefined;

  return (
    <div ref={shellRef} className="living-viewport">
      {/* ─── WORKSPACE LAYER (Blurs smoothly whenever the Centered Agent OS Sheet opens!) ─── */}
      <div
        style={shellStyle}
        className={`living-workspace-shell ${shellModeClass} ${agentOsOpen || Boolean(openArticleId) ? "is-blurred" : ""}`}
      >
        {/* 1. VERTICAL LIVING LIQUID GLASS COMPANION CARD (Open left margin in Rest Mode on desktop >= 1080px) */}
        {!browserMaximized && !browserOpen && viewportWidth >= 1080 && (
          <div className={`living-agent-portal-anchor ${agentOsOpen ? "is-morphed-away" : ""}`}>
            <CompanionPresenceCard
              mode="vertical"
              avatarId={avatarId}
              identity={data.identity}
              presenceState={presenceState}
              activeTurn={data.activeTurn}
              agentTasks={data.agentTasks ?? []}
              chatEvents={data.chatEvents}
              needsMe={data.needsMe}
              autonomy={data.autonomy}
              autonomousPaused={data.config.autonomousPaused}
              quietBrowsing={quietBrowsing}
              stageTabCount={tabCount}
              live3d={!browserMaximized}
              paused3d={agentOsOpen}
              onOpenAgentOs={openAgentOs}
              onWatchStage={() => {
                setBrowserOpen(true);
                setQuietBrowsing(null);
              }}
              onOpenRightTarget={handleOpenRightTarget}
              onRefresh={() => void reload()}
              onToast={setShellToast}
            />
          </div>
        )}

        {/* 2. SUBTLE FLOATING TOP-RIGHT WHISPER PILLS (Only in Rest Mode when Right Stage is empty!) */}
        {!browserOpen && (
          <div className="living-top-right-whisper">
            <button
              type="button"
              className={`stage-pill-action ${quietBrowsing ? "is-accent-soft" : ""}`}
              onClick={() => {
                setBrowserOpen(true);
                setQuietBrowsing(null);
              }}
              title={
                quietBrowsing
                  ? `${quietBrowsing.reason} — click to watch live`
                  : "Open Dynamic Right Agent Stage (Alt+B)"
              }
            >
              {quietBrowsing ? (
                <>
                  <span className="stage-watch-dot" />
                  <span>Watch Live</span>
                </>
              ) : (
                <>
                  <span>✦</span>
                  <span>{tabCount > 0 ? `Stage (${tabCount})` : "Stage"}</span>
                </>
              )}
            </button>

            <button
              type="button"
              className="stage-pill-action"
              onClick={() => void handleCycleAutoOpenMode()}
              title={`Stage auto-open: ${autoOpenMode} (click to cycle)`}
            >
              {autoOpenMode}
            </button>

            <button
              type="button"
              className="stage-pill-action"
              onClick={() => void handleToggleTheme()}
              title={data.config.theme === "limestone" ? "Switch to Smoked Basalt Night" : "Switch to Soft Limestone Day"}
            >
              {data.config.theme === "limestone" ? "☾" : "☀"}
            </button>
          </div>
        )}

        {/* 3. CENTERED / LEFT CO-WORK STREAM */}
        <section className="living-stream-col">
          {/* Auto-Folded Compact Companion Bar (Split Mode or narrow windows < 1080px — zero message overlap!) */}
          {!browserMaximized && (browserOpen || viewportWidth < 1080) && (
            <div className={`living-split-portal-row ${agentOsOpen ? "is-morphed-away" : ""}`}>
              <CompanionPresenceCard
                mode="folded"
                avatarId={avatarId}
                identity={data.identity}
                presenceState={presenceState}
                activeTurn={data.activeTurn}
                agentTasks={data.agentTasks ?? []}
                chatEvents={data.chatEvents}
                needsMe={data.needsMe}
                autonomy={data.autonomy}
                autonomousPaused={data.config.autonomousPaused}
                quietBrowsing={quietBrowsing}
                stageTabCount={tabCount}
                live3d={!browserMaximized}
                paused3d={agentOsOpen}
                onOpenAgentOs={openAgentOs}
                onWatchStage={() => {
                  setBrowserOpen(true);
                  setQuietBrowsing(null);
                }}
                onOpenRightTarget={handleOpenRightTarget}
                onRefresh={() => void reload()}
                onToast={setShellToast}
              />
            </div>
          )}

          {shellToast && (
            <div className="shell-toast-banner" role="status">
              <span>{shellToast}</span>
              <button type="button" className="micro-action-btn" onClick={() => setShellToast(null)}>
                ✕
              </button>
            </div>
          )}

          <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <LeftWing
            identity={data.identity}
            avatarId={avatarId}
            config={data.config}
            runners={data.runners}
            topics={data.topics}
            approvals={data.approvals}
            jobs={data.jobs}
            agentTasks={data.agentTasks ?? []}
            voiceStatus={data.voice}
            onOpenArticle={(id) => {
              setAgentOsOpen(false);
              setSearchOpen(false);
              setOpenArticleId(id);
            }}
            onOpenFile={handleOpenFileInBrowser}
            onOpenBrain={() => openAgentOs("tony")}
            chatEvents={data.chatEvents}
            activeTurn={data.activeTurn}
            activeTopicTitle={activeTopicTitle}
            onClearTopic={() => {
              setSelectedTopicId(null);
              void reload(null);
            }}
            centeredMode={!browserOpen}
            topReservePx={!browserOpen ? 68 : 28}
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
            onStageTarget={handleStageTarget}
            onListeningChange={setVoiceListening}
            focusSignal={focusComposerSignal}
            enableTypeAnywhere={!browserMaximized && !agentOsOpen && !searchOpen && !openArticleId}
            draftFromApp={draftFromApp}
            onRefresh={() => void reload()}
          />
          </div>
        </section>

        {/* 4. DYNAMIC CHROME-FREE RIGHT AGENT SURFACE (Empty at rest; always mounted so surfaces stay alive!) */}
        <main
          className={`living-stage-col ${browserOpen ? "is-open" : "is-hidden"} ${browserMaximized ? "is-deep" : ""}`}
          aria-hidden={!browserOpen}
        >
          {browserOpen && !browserMaximized && (
            <div
              className={`split-divider-v2 ${draggingSplit ? "is-dragging" : ""}`}
              onPointerDown={startDragSplit}
              onDoubleClick={() => setSplitRatio(0.4)}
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
      </div>

      {/* 5. 100% DEEP FOCUS FLOATING LIQUID GLASS MINI-KIRAN CO-PILOT ON TOP */}
      {browserOpen && browserMaximized && !agentOsOpen && (
        <div className="deep-focus-copilot">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="floating-agent-pill"
              onClick={() => setFloatingOpen((v) => !v)}
              title={`Toggle Floating ${data.identity.name} Mini-Chat (Alt+Space)`}
            >
              <AgentAvatar3D
                avatarId={avatarId}
                state={presenceState}
                size={30}
                live3d={!agentOsOpen && browserMaximized}
              />
              <div style={{ textAlign: "left" }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, lineHeight: 1.1 }}>{data.identity.name} · Co-Pilot</div>
                <div className="tabular" style={{ fontSize: 10.5, color: "var(--agent-accent)" }}>
                  {floatingOpen ? "Tap to dock" : feedbackChips.length > 0 ? `${feedbackChips.length} pin(s) ready` : presenceLabel}
                </div>
              </div>
            </button>

            <button
              type="button"
              className="neev-btn"
              style={{ padding: "7px 12px" }}
              onClick={() => openAgentOs()}
              title="Open Centered Agent OS"
            >
              OS
            </button>
          </div>

          {floatingOpen && (
            <div className="floating-agent-popover" role="dialog" aria-label={`Floating ${data.identity.name} Chat`}>
              <div className="floating-popover-head">
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 13 }}>
                  <AgentAvatar3D avatarId={avatarId} state={presenceState} size={24} live3d={false} />
                  <span>{data.identity.name} · Deep Focus</span>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "3px 10px", fontSize: 11 }}
                    onClick={() => {
                      setFloatingOpen(false);
                      setBrowserMaximized(false);
                    }}
                  >
                    ◧ Split View
                  </button>
                  <button
                    type="button"
                    className="neev-btn neev-btn-ghost"
                    style={{ padding: "3px 8px" }}
                    onClick={() => setFloatingOpen(false)}
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, minHeight: 0 }}>
                <LeftWing
                  identity={data.identity}
                  avatarId={avatarId}
                  config={data.config}
                  runners={data.runners}
                  topics={data.topics}
                  approvals={data.approvals}
                  jobs={data.jobs}
                  agentTasks={data.agentTasks ?? []}
                  voiceStatus={data.voice}
                  onOpenFile={handleOpenFileInBrowser}
                  onOpenBrain={() => openAgentOs("tony")}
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
                  onStageTarget={handleStageTarget}
                  onListeningChange={setVoiceListening}
                  draftFromApp={draftFromApp}
                  onRefresh={() => void reload()}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* 6. CENTERED LIQUID GLASS AGENT OS SHEET (4-tab decluttered prototype) */}
      <AgentOsModal
        open={agentOsOpen}
        initialTab={agentOsTab}
        avatarId={avatarId}
        onSelectAvatar={handleSelectAvatar}
        presenceState={presenceState}
        activeTurn={data.activeTurn}
        agentTasks={data.agentTasks ?? []}
        engine={data.engine}
        identity={data.identity}
        config={data.config}
        runners={data.runners}
        spend={data.spend}
        credentials={data.credentials}
        node={data.node}
        memories={data.memories}
        episodes={data.episodes ?? []}
        memoryOverview={data.memoryOverview}
        mcp={data.mcp}
        autonomy={data.autonomy}
        liveEvents={data.liveEvents}
        toolCount={data.tools.length}
        safeMode={data.safeMode}
        needsMe={data.needsMe}
        driveRoots={data.driveRoots ?? []}
        mounts={data.mounts ?? []}
        filesRefreshSeq={filesRefreshSeq}
        vaultStatus={data.vaultStatus}
        vaultRefreshSeq={vaultRefreshSeq}
        voiceStatus={data.voice}
        decisionModel={data.decisionModel}
        onOpenFileInBrowser={handleOpenFileInBrowser}
        onAttachFileToChat={handleAttachFileToChat}
        onOpenRightTarget={handleOpenRightTarget}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenTvashter={() => void handleOpenTvashter()}
        tvashterStarting={tvashterStarting}
        onDraftToChat={handleDraftToChat}
        onToggleTheme={() => void handleToggleTheme()}
        onClose={() => setAgentOsOpen(false)}
        onRefresh={() => void reload()}
      />

      {/* 7. ⌘K QUICK SEARCH MODAL (Past conversations & tasks) */}
      <CommandSearchModal
        open={searchOpen}
        topics={data.topics}
        agentTasks={data.agentTasks ?? []}
        articles={data.articles ?? []}
        selectedTopicId={selectedTopicId}
        onSelectTopic={(topicId) => {
          setSelectedTopicId(topicId);
          void reload(topicId);
        }}
        onOpenArticle={(id) => setOpenArticleId(id)}
        onOpenFile={handleOpenFileInBrowser}
        onNewChat={() => {
          setSelectedTopicId(null);
          setFocusComposerSignal((n) => n + 1);
          void reload(null);
        }}
        onOpenNow={() => openAgentOs("home")}
        onClose={() => setSearchOpen(false)}
      />

      {/* 8. FULL-ATTENTION EDITORIAL ARTICLE READER */}
      <ArticleReaderModal
        article={activeArticle}
        agentName={data.identity.name}
        theme={data.config.theme === "basalt" ? "basalt" : "limestone"}
        onDiscuss={(art) => {
          setOpenArticleId(null);
          handleDraftToChat(`About the article "${art.title}": `);
        }}
        onClose={() => setOpenArticleId(null)}
      />
    </div>
  );
}
