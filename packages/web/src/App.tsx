import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  inferViewportKindFromUrl,
  type ActiveTurnState,
  type BrowserAgentAction,
  type BrowserAutoOpenMode,
  type DriveFileEntry,
  type LockedUiElement,
  type NeedsMeItem,
  type RightWingContext,
  type RunnerId,
  type ServerNotice,
  type UiFeedbackChip,
  type ViewportKind,
} from "@neev/core";
import { api, subscribeStream, type BootstrapPayload } from "./api.ts";
import { getStoredAvatarId, setStoredAvatarId, type AgentAvatarId } from "./avatars/catalog.ts";
import { AgentAvatar3D, type AgentPresenceState } from "./components/AgentAvatar3D.tsx";
import { AgentOsModal, type AgentOsTab } from "./components/AgentOsModal.tsx";
import { FirstRunWizard } from "./components/FirstRunWizard.tsx";
import { ArticleReaderModal } from "./components/ArticleReaderModal.tsx";
import { AwayCatchUpDesk } from "./components/AwayCatchUpDesk.tsx";
import { CommandSearchModal } from "./components/CommandSearchModal.tsx";
import { CompanionPresenceCard } from "./components/CompanionPresenceCard.tsx";
import { LeftWing, type AttachedChatFile } from "./components/LeftWing.tsx";
import { UnifiedBrowserStage, type ViewportAsset } from "./components/UnifiedBrowserStage.tsx";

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
  viewportKind?: ViewportKind;
  title?: string;
  authMethod?: string;
};

const KIND_ICON: Record<ViewportKind, string> = {
  product: "🧊",
  image: "🖼️",
  document: "📄",
  preview: "✨",
  handoff: "🔐",
  peek: "👁",
};

const KIND_SHORT_LABEL: Record<ViewportKind, string> = {
  product: "Product Studio",
  image: "Visual Studio",
  document: "Document Studio",
  preview: "Preview Studio",
  handoff: "Needs your step",
  peek: "Live Peek",
};

function friendlyAssetTitle(url?: string, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  if (!url) return "Active Viewport";
  const viewMatch = /\/view\/[^/]+\/(.+?)(?:[?#].*)?$/.exec(url);
  if (viewMatch) {
    const seg = decodeURIComponent(viewMatch[1]!.split("/").pop() || viewMatch[1]!);
    return seg;
  }
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 40);
  }
}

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
  const [reconnecting, setReconnecting] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const dataRef = useRef<BootstrapPayload | null>(null);
  const initialBuildIdRef = useRef<string | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  dataRef.current = data;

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

  // Centered Blurred Liquid Glass Agent OS Modal (Pull-based Studio: Files, Memory, Automations, Integrations, Preferences)
  const [agentOsOpen, setAgentOsOpen] = useState(false);
  const [agentOsTab, setAgentOsTab] = useState<AgentOsTab>("home");
  const [setupWizardOpen, setSetupWizardOpen] = useState(false);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [openArticleId, setOpenArticleId] = useState<string | null>(null);

  // Presence-Aware "While You Were Away" Left Desk state
  const [awayTucked, setAwayTucked] = useState(false);
  const [awayAllClearFlash, setAwayAllClearFlash] = useState(false);
  const [splitAwayPopoverOpen, setSplitAwayPopoverOpen] = useState(false);
  const [narrowAwaySheetOpen, setNarrowAwaySheetOpen] = useState(false);
  const prevAwayCountRef = useRef<number>(0);
  const allClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clientIdRef = useRef<string>(
    `${typeof window !== "undefined" && window.neevDesktop?.isDesktop ? "desktop" : "web"}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  );
  const lastInteractionAtRef = useRef<number>(Date.now());

  // Dynamic Agent-First Adaptive Viewport (empty at rest & during silent background work!)
  const [browserOpen, setBrowserOpen] = useState(false);
  const [stageTabCount, setStageTabCount] = useState(0);
  const [browserMaximized, setBrowserMaximized] = useState(false);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<PendingBrowserUrl | null>(null);
  const [lastBrowserAction, setLastBrowserAction] = useState<BrowserAgentAction | null>(null);
  const [quietBrowsing, setQuietBrowsing] = useState<{ reason: string; url?: string; tabId?: string } | null>(null);
  const [sessionAssets, setSessionAssets] = useState<ViewportAsset[]>([]);
  const [activeAssetId, setActiveAssetId] = useState<string | null>(null);
  const [refreshingAssetId, setRefreshingAssetId] = useState<string | null>(null);
  const [readyReveal, setReadyReveal] = useState<ViewportAsset | null>(null);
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
  const [shellToast, setShellToast] = useState<string | null>(null);

  // Multi-device Presence Heartbeat (Desktop / Web / Mobile-ready):
  // Active -> everything (even parallel agent work) stays in Chat. Away -> curated into Left Catch-Up Desk.
  useEffect(() => {
    const surface = window.neevDesktop?.isDesktop ? "desktop" : "web";
    const clientId = clientIdRef.current;
    let lastPingAt = 0;

    const sendHeartbeat = (force = false) => {
      const now = Date.now();
      if (!force && now - lastPingAt < 4_000) return;
      lastPingAt = now;
      const visible = document.visibilityState !== "hidden";
      const focused = typeof document.hasFocus === "function" ? document.hasFocus() : visible;
      void api
        .reportPresence({
          clientId,
          surface,
          focused,
          visible,
          lastInteractionAt: lastInteractionAtRef.current,
        })
        .then((res) => {
          if (res?.awayBrief) {
            setData((prev) => (prev ? { ...prev, awayBrief: res.awayBrief } : prev));
          }
        })
        .catch(() => {
          // non-fatal during transient daemon restarts
        });
    };

    const markInteraction = () => {
      lastInteractionAtRef.current = Date.now();
    };
    const onFocusOrVisible = () => {
      if (document.visibilityState !== "hidden") {
        lastInteractionAtRef.current = Date.now();
      }
      sendHeartbeat(true);
    };
    const onBlur = () => sendHeartbeat(true);
    const onLeave = () => {
      void api.leavePresence(clientId);
    };

    sendHeartbeat(true);
    const interval = window.setInterval(() => sendHeartbeat(true), 20_000);
    window.addEventListener("focus", onFocusOrVisible);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("pointerdown", markInteraction, { passive: true });
    window.addEventListener("keydown", markInteraction, { passive: true });
    window.addEventListener("wheel", markInteraction, { passive: true });
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("beforeunload", onLeave);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVisible);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("pointerdown", markInteraction);
      window.removeEventListener("keydown", markInteraction);
      window.removeEventListener("wheel", markInteraction);
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("beforeunload", onLeave);
      onLeave();
    };
  }, []);

  // Resizable Split Ratio (persisted in localStorage — defaults strictly to 40% Chat / 60% Viewport!)
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("neev:viewportSplitRatio"));
      return Number.isFinite(saved) && saved >= 0.3 && saved <= 0.65 ? saved : 0.4;
    } catch {
      return 0.4;
    }
  });
  const [draggingSplit, setDraggingSplit] = useState(false);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const autoOpenModeRef = useRef<BrowserAutoOpenMode>("smart");
  const browserOpenRef = useRef(browserOpen);
  const activeAssetIdRef = useRef<string | null>(activeAssetId);
  const sessionAssetsRef = useRef<ViewportAsset[]>(sessionAssets);
  const userTypingRef = useRef(false);
  const shimmerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    browserOpenRef.current = browserOpen;
    if (browserOpen) {
      setQuietBrowsing(null);
    }
  }, [browserOpen]);

  useEffect(() => {
    activeAssetIdRef.current = activeAssetId;
  }, [activeAssetId]);

  useEffect(() => {
    sessionAssetsRef.current = sessionAssets;
  }, [sessionAssets]);

  useEffect(() => {
    autoOpenModeRef.current = data?.config.browserAutoOpen ?? "smart";
  }, [data?.config.browserAutoOpen]);

  useEffect(() => {
    try {
      localStorage.setItem("neev:viewportSplitRatio", splitRatio.toFixed(3));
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
      if (boot.webBuildId) {
        if (!initialBuildIdRef.current) {
          initialBuildIdRef.current = boot.webBuildId;
        } else if (boot.webBuildId !== initialBuildIdRef.current) {
          setUpdateAvailable(true);
        }
      }
      setData(boot);
      if (boot.lockedUiElements) {
        setLockedElements(boot.lockedUiElements);
      }
      setLoadError(null);
      setReconnecting(false);
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    } catch (e) {
      if (seq === reloadSeqRef.current) {
        // Never wipe an already-mounted UI on a transient daemon restart — keep chat intact and auto-reconnect!
        if (dataRef.current) {
          setReconnecting(true);
        } else {
          setLoadError(e instanceof Error ? e.message : String(e));
        }
        if (!reconnectTimerRef.current) {
          reconnectTimerRef.current = setTimeout(() => {
            reconnectTimerRef.current = null;
            void reload();
          }, 1500);
        }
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
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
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
    return subscribeStream(
      (notice: ServerNotice) => {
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
        // Agent-First Principle: low-level browser actions NEVER hijack the screen!
        // Only update the subtle background whisper if the Viewport is closed.
        setLastBrowserAction(notice.action);
        if (!browserOpenRef.current) {
          setQuietBrowsing((prev) => ({
            reason: notice.action.label || prev?.reason || "Working quietly in background…",
            url: prev?.url,
            tabId: notice.action.tabId ?? prev?.tabId,
          }));
        }
      } else if (notice.type === "browser_open_requested") {
        const mode = autoOpenModeRef.current;
        const kind: ViewportKind =
          notice.viewportKind ??
          inferViewportKindFromUrl(notice.url, {
            handoffToUser: notice.handoffToUser,
            interactive: notice.interactive,
          });

        // 1) Silent background work (`interactive: false` or `peek`): NEVER auto-open!
        if (notice.interactive === false && notice.handoffToUser !== true) {
          if (!browserOpenRef.current) {
            setQuietBrowsing({
              reason: notice.reason || "Working quietly in background…",
              url: notice.url,
              tabId: notice.tabId,
            });
          }
          scheduleReload();
          return;
        }

        // 2) Upsert asset in the zero-tab Session Asset Shelf (increment version on updates!)
        const targetUrl = notice.url ?? "";
        const normKey = targetUrl ? targetUrl.split("?")[0]!.split("#")[0]! : (notice.tabId ?? `asset_${Date.now()}`);
        const existing = sessionAssetsRef.current.find(
          (a) => (targetUrl && a.url.split("?")[0] === normKey) || (notice.tabId && a.tabId === notice.tabId),
        );
        const nextAsset: ViewportAsset = existing
          ? {
              ...existing,
              url: targetUrl || existing.url,
              tabId: notice.tabId ?? existing.tabId,
              kind,
              title: friendlyAssetTitle(targetUrl || existing.url, notice.title ?? existing.title),
              reason: notice.reason || existing.reason,
              handoffToUser: notice.handoffToUser,
              beforeUrl: notice.beforeUrl ?? existing.beforeUrl,
              undoId: notice.undoId ?? existing.undoId,
              version: notice.isUpdate || notice.undoId ? existing.version + 1 : existing.version,
              updatedAt: Date.now(),
            }
          : {
              id: `va_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
              url: targetUrl,
              tabId: notice.tabId,
              kind,
              title: friendlyAssetTitle(targetUrl, notice.title),
              reason: notice.reason,
              handoffToUser: notice.handoffToUser,
              beforeUrl: notice.beforeUrl,
              undoId: notice.undoId,
              version: 1,
              updatedAt: Date.now(),
            };

        setSessionAssets((prev) => [nextAsset, ...prev.filter((a) => a.id !== nextAsset.id)].slice(0, 12));

        // 3) Smart Reveal Decision Matrix
        const sameAssetAlreadyOpen = browserOpenRef.current && activeAssetIdRef.current === nextAsset.id;
        const viewingDifferentAsset = browserOpenRef.current && activeAssetIdRef.current !== null && activeAssetIdRef.current !== nextAsset.id;
        const isUrgentHandoff = notice.handoffToUser === true;

        const openNow = () => {
          setAgentOsOpen(false);
          setBrowserOpen(true);
          setActiveAssetId(nextAsset.id);
          setReadyReveal(null);
          setQuietBrowsing(null);
          if (nextAsset.url || nextAsset.tabId || nextAsset.handoffToUser) {
            setPendingBrowserUrl({
              id: Date.now() + Math.floor(Math.random() * 1000),
              url: nextAsset.url,
              ...(nextAsset.tabId ? { tabId: nextAsset.tabId } : {}),
              handoffToUser: nextAsset.handoffToUser,
              reason: nextAsset.reason,
              viewportKind: nextAsset.kind,
              title: nextAsset.title,
              ...(notice.authMethod ? { authMethod: notice.authMethod } : {}),
            });
          }
        };

        if (sameAssetAlreadyOpen) {
          // Stay open + silky in-place shimmer cross-fade into v2!
          setRefreshingAssetId(nextAsset.id);
          if (shimmerTimerRef.current) window.clearTimeout(shimmerTimerRef.current);
          shimmerTimerRef.current = window.setTimeout(() => setRefreshingAssetId(null), 950);
          openNow();
        } else if (isUrgentHandoff || mode === "always") {
          openNow();
        } else if (mode === "smart") {
          if (userTypingRef.current || viewingDifferentAsset) {
            // Smart Reveal: user is mid-typing or viewing another asset — show gentle 1-click Ready Chip!
            setReadyReveal(nextAsset);
          } else {
            openNow();
          }
        } else {
          // Manual mode: never steal focus; surface as Ready Chip!
          setReadyReveal(nextAsset);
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
        notice.type === "presence_changed" ||
        notice.type === "autonomy_changed"
      ) {
        scheduleReload();
      }
      },
      {
        onOpen: () => {
          setReconnecting(false);
          scheduleReload();
        },
        onError: () => {
          if (dataRef.current) {
            setReconnecting(true);
          }
        },
      },
    );
  }, [scheduleReload]);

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

  const [activeDocContext, setActiveDocContext] = useState<{
    rootId?: string;
    path?: string;
    page?: number;
    selectionSnippet?: string;
    selectedRows?: number[];
  } | null>(null);

  // Push Eye Sync workspace context to daemon (supports both active Document Studio files & Browser tabs)
  useEffect(() => {
    if (!data) return;
    const activeTab =
      data.browser.tabs.find((t) => t.id === data.browser.activeTabId) ?? data.browser.tabs[0];
    const docPath = activeDocContext?.path;
    const hasDoc = Boolean(browserOpen && docPath);
    const extMatch = docPath ? /(\.[^./]+)$/.exec(docPath) : null;
    const docExt = extMatch ? extMatch[1]!.toLowerCase() : "";
    const payload: Partial<RightWingContext> = {
      eyeSync,
      activeApp: hasDoc ? "studio" : "browser",
      studio:
        hasDoc && docPath && activeDocContext
          ? {
              path: docPath,
              ext: docExt,
              ...(activeDocContext.page !== undefined ? { page: activeDocContext.page } : {}),
              ...(activeDocContext.selectionSnippet ? { selectionSnippet: activeDocContext.selectionSnippet } : {}),
              ...(activeDocContext.selectedRows && activeDocContext.selectedRows.length > 0
                ? { selectedRows: activeDocContext.selectedRows }
                : {}),
            }
          : undefined,
      web:
        browserOpen && !hasDoc && activeTab
          ? {
              url: activeTab.private ? "" : activeTab.url,
              title: activeTab.private ? "Private Tab" : activeTab.title,
              private: activeTab.private,
              tabCount: data.browser.tabs.length,
            }
          : undefined,
    };
    void api.updateWorkspaceContext(payload).catch(() => {});
  }, [data?.browser.activeTabId, data?.browser.tabs.length, eyeSync, browserOpen, activeDocContext]);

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

  const openViewportAsset = useCallback(
    (opts: { url: string; tabId?: string; kind?: ViewportKind; title?: string; reason?: string; handoffToUser?: boolean }) => {
      const kind = opts.kind ?? inferViewportKindFromUrl(opts.url, { handoffToUser: opts.handoffToUser, interactive: true });
      const title = friendlyAssetTitle(opts.url, opts.title);
      const normKey = opts.url ? opts.url.split("?")[0]!.split("#")[0]! : (opts.tabId ?? `asset_${Date.now()}`);
      const existing = sessionAssetsRef.current.find(
        (a) => (opts.url && a.url.split("?")[0] === normKey) || (opts.tabId && a.tabId === opts.tabId),
      );
      const asset: ViewportAsset = existing
        ? { ...existing, url: opts.url || existing.url, tabId: opts.tabId ?? existing.tabId, kind, title, reason: opts.reason ?? existing.reason, updatedAt: Date.now() }
        : {
            id: `va_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            url: opts.url,
            tabId: opts.tabId,
            kind,
            title,
            reason: opts.reason,
            handoffToUser: opts.handoffToUser,
            version: 1,
            updatedAt: Date.now(),
          };
      setSessionAssets((prev) => [asset, ...prev.filter((a) => a.id !== asset.id)].slice(0, 12));
      setActiveAssetId(asset.id);
      setReadyReveal(null);
      setQuietBrowsing(null);
      setAgentOsOpen(false);
      setBrowserOpen(true);
      setPendingBrowserUrl({
        id: Date.now(),
        url: asset.url,
        ...(asset.tabId ? { tabId: asset.tabId } : {}),
        handoffToUser: asset.handoffToUser,
        reason: asset.reason,
        viewportKind: asset.kind,
        title: asset.title,
      });
    },
    [],
  );

  const handleOpenFileInBrowser = useCallback(
    (rootId: string, relPath: string) => {
      const url = buildDriveViewerUrl(rootId, relPath);
      const name = relPath.split("/").pop() || relPath;
      openViewportAsset({ url, title: name, reason: `Viewing ${name}` });
    },
    [openViewportAsset],
  );

  const handleOpenLocalPath = useCallback(
    async (rawPath: string, label?: string) => {
      const trimmed = rawPath.trim();
      if (!trimmed) return;

      // Fast path for direct interactive custom apps (/app/<id>)
      if (/^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/app\/[^/?#]+/i.test(trimmed)) {
        const url =
          trimmed.startsWith("/") && typeof window !== "undefined" && window.location.origin.startsWith("http")
            ? `${window.location.origin}${trimmed}`
            : trimmed;
        openViewportAsset({ url, kind: "preview", title: label, reason: label || "Custom App" });
        return;
      }

      try {
        const res = await api.driveResolve(trimmed);
        if (res.kind === "article" && res.articleId) {
          setAgentOsOpen(false);
          setSearchOpen(false);
          setOpenArticleId(res.articleId);
          return;
        }
        if (res.kind === "file" && res.viewPath) {
          const viewUrl =
            typeof window !== "undefined" && window.location.origin.startsWith("http")
              ? `${window.location.origin}${res.viewPath}`
              : res.viewUrl || `http://127.0.0.1:4747${res.viewPath}`;
          openViewportAsset({
            url: viewUrl,
            kind: res.viewportKind,
            title: res.name || label,
            reason: `Viewing ${res.name || label || res.relPath}`,
          });
          return;
        }
        const displayName = label || trimmed.split("/").pop() || trimmed;
        setShellToast(`"${displayName}" wasn't found in Neev Drive.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        const displayName = label || trimmed.split("/").pop() || trimmed;
        if (/outside|secret/i.test(msg)) {
          setShellToast(msg);
        } else {
          setShellToast(`"${displayName}" wasn't found in Neev Drive — it may have been moved or lives outside your workspace.`);
        }
      }
    },
    [openViewportAsset],
  );

  const handleStageTarget = useCallback(
    (pathOrUrl: string, label?: string) => {
      const trimmed = pathOrUrl.trim();
      if (
        /^file:\/\//i.test(trimmed) ||
        trimmed.startsWith("/view/") ||
        trimmed.startsWith("/files/") ||
        !/^https?:\/\//i.test(trimmed)
      ) {
        void handleOpenLocalPath(trimmed, label);
        return;
      }
      openViewportAsset({ url: trimmed, title: label, reason: label || trimmed });
    },
    [openViewportAsset, handleOpenLocalPath],
  );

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

  const handleOpenRightTarget = useCallback(
    (target: NonNullable<NeedsMeItem["rightTarget"]>) => {
      const rawUrl = (target.pathOrUrl ?? "").trim();
      // Internal Neev Studio deep-links (`neev://memory/*`, `neev://automations`, `neev://home`)
      // and legacy `{ app: "home", label: "Memory Studio" }` targets MUST open the matching Studio tab
      // instead of sliding open an empty Right-Side Browser Viewport!
      if (rawUrl.startsWith("neev://")) {
        const dest = rawUrl.slice("neev://".length).toLowerCase();
        if (dest.startsWith("memory")) {
          openAgentOs("memory");
          return;
        }
        if (dest.startsWith("automation") || dest.startsWith("schedule")) {
          openAgentOs("automations");
          return;
        }
        if (dest.startsWith("integration") || dest.startsWith("connector")) {
          openAgentOs("integrations");
          return;
        }
        if (dest.startsWith("chat")) {
          setAgentOsOpen(false);
          return;
        }
        openAgentOs("home");
        return;
      }
      if (target.app === "home" && !rawUrl) {
        const lbl = (target.label ?? "").toLowerCase();
        if (lbl.includes("memory")) {
          openAgentOs("memory");
          return;
        }
        if (lbl.includes("automation") || lbl.includes("schedule") || lbl.includes("routine")) {
          openAgentOs("automations");
          return;
        }
        if (lbl.includes("integration") || lbl.includes("connector")) {
          openAgentOs("integrations");
          return;
        }
        if (lbl.includes("chat")) {
          setAgentOsOpen(false);
          return;
        }
        openAgentOs("home");
        return;
      }
      if (rawUrl) {
        const url = /^https?:\/\//i.test(rawUrl)
          ? rawUrl
          : buildDriveViewerUrl("workspace", rawUrl);
        openViewportAsset({ url, title: target.label, reason: target.label, handoffToUser: target.app === "browser" });
      } else {
        setAgentOsOpen(false);
        setBrowserOpen(true);
      }
    },
    [openViewportAsset, openAgentOs],
  );

  const handlePeekLive = useCallback(() => {
    if (quietBrowsing?.url || quietBrowsing?.tabId) {
      openViewportAsset({
        url: quietBrowsing.url ?? "",
        tabId: quietBrowsing.tabId,
        kind: "peek",
        title: quietBrowsing.reason || "Live Peek",
        reason: quietBrowsing.reason,
      });
    } else if (sessionAssetsRef.current.length > 0) {
      const latest = sessionAssetsRef.current[0]!;
      openViewportAsset(latest);
    } else {
      setBrowserOpen(true);
      setQuietBrowsing(null);
    }
  }, [quietBrowsing, openViewportAsset]);

  const handleOpenReadyReveal = useCallback(() => {
    if (!readyReveal) return;
    openViewportAsset(readyReveal);
  }, [readyReveal, openViewportAsset]);

  const handleUndoAsset = useCallback(
    async (undoId: string, asset: ViewportAsset) => {
      const res = await api.undo(undoId);
      setShellToast(res.summary || `Restored previous version of ${asset.title}.`);
      setSessionAssets((prev) =>
        prev.map((a) => (a.id === asset.id ? { ...a, version: a.version + 1, undoId: undefined } : a)),
      );
      setRefreshingAssetId(asset.id);
      if (shimmerTimerRef.current) window.clearTimeout(shimmerTimerRef.current);
      shimmerTimerRef.current = window.setTimeout(() => setRefreshingAssetId(null), 700);
      void reload();
    },
    [reload],
  );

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

  const awayItems: NeedsMeItem[] = data?.awayBrief?.awayItems ?? (data?.needsMe ?? []).filter((i) => i.surface === "away_desk");
  const quietHandled = data?.awayBrief?.quietHandled ?? [];

  // Smooth "You're all caught up ✓" beat before gliding the Left Away Desk back into Calm Rest
  useEffect(() => {
    const count = awayItems.length;
    const prev = prevAwayCountRef.current;
    if (prev > 0 && count === 0 && !browserOpen && !awayTucked) {
      setAwayAllClearFlash(true);
      if (allClearTimerRef.current) clearTimeout(allClearTimerRef.current);
      allClearTimerRef.current = setTimeout(() => {
        setAwayAllClearFlash(false);
        allClearTimerRef.current = null;
      }, 1050);
    } else if (count > 0) {
      setAwayAllClearFlash(false);
      if (allClearTimerRef.current) {
        clearTimeout(allClearTimerRef.current);
        allClearTimerRef.current = null;
      }
      if (prev === 0) {
        // Fresh batch arrived while away -> un-tuck cleanly so founder sees it on return
        setAwayTucked(false);
      }
    }
    prevAwayCountRef.current = count;
  }, [awayItems.length, browserOpen, awayTucked]);

  useEffect(() => {
    return () => {
      if (allClearTimerRef.current) clearTimeout(allClearTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!browserOpen || awayItems.length === 0) {
      setSplitAwayPopoverOpen(false);
    }
  }, [browserOpen, awayItems.length]);

  const handleMoveAwayToChat = useCallback(
    async (itemId: string) => {
      try {
        const res = await api.needsMeMoveToChat(itemId);
        setSplitAwayPopoverOpen(false);
        setNarrowAwaySheetOpen(false);
        setShellToast(res.summary || "Moved into active chat.");
        setFocusComposerSignal((n) => n + 1);
        void reload();
      } catch (err) {
        setShellToast(err instanceof Error ? err.message : "Could not move item to chat.");
      }
    },
    [reload],
  );

  const handleDismissQuiet = useCallback(async () => {
    try {
      await api.dismissAwayBrief();
      void reload();
    } catch {
      // ignore
    }
  }, [reload]);

  const handleReconnectProvider = useCallback(
    (_rid: Exclude<RunnerId, "replay">) => {
      setSplitAwayPopoverOpen(false);
      setNarrowAwaySheetOpen(false);
      openAgentOs("tony");
    },
    [openAgentOs],
  );

  const handleOpenScheduleDraft = useCallback(
    (_title: string) => {
      setSplitAwayPopoverOpen(false);
      setNarrowAwaySheetOpen(false);
      openAgentOs("automations");
    },
    [openAgentOs],
  );

  if (loadError && !data) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "var(--bg-ground)",
          color: "var(--ink-primary)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: 36,
          gap: 12,
          textAlign: "center",
        }}
      >
        <h2 style={{ margin: 0, fontSize: 18 }}>Reconnecting to Neev daemon…</h2>
        <p className="tabular" style={{ margin: 0, color: "var(--ink-muted)", fontSize: 13, maxWidth: 420 }}>
          Waiting for <code>127.0.0.1:4747</code> ({loadError}). This page reconnects automatically once neevd is ready.
        </p>
        <button className="neev-btn neev-btn-accent" onClick={() => void reload()}>
          Retry Now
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
  const hasRunningTools =
    (data.agentTasks ?? []).some((t) => t.status === "running") ||
    (data.activeTurn?.rawLines?.length ?? 0) > 1;
  const presenceState: AgentPresenceState = isRunning
    ? quietBrowsing
      ? "browsing"
      : hasRunningTools
        ? "coding"
        : "thinking"
    : voiceListening
      ? "listening"
      : data.needsMe.length > 0
        ? "away"
        : "idle";

  const presenceLabel =
    presenceState === "browsing"
      ? "Browsing…"
      : presenceState === "coding"
        ? "Running tools…"
        : presenceState === "thinking"
          ? "Thinking…"
          : presenceState === "listening"
            ? "Listening…"
            : presenceState === "away"
              ? `${data.needsMe.length} Away`
              : "Ready";

  const tabCount = Math.max(stageTabCount, data.browser.tabs.length);
  const autoOpenMode: BrowserAutoOpenMode = data.config.browserAutoOpen ?? "smart";
  const suspendedForOverlay = agentOsOpen || searchOpen || Boolean(openArticleId) || (browserMaximized && floatingOpen);
  const activeArticle = openArticleId ? (data.articles ?? []).find((a) => a.id === openArticleId) ?? null : null;

  const showDesktopAwayRail =
    !browserOpen &&
    !browserMaximized &&
    viewportWidth >= 1040 &&
    !awayTucked &&
    (awayItems.length > 0 || awayAllClearFlash);

  const shellModeClass = browserOpen
    ? browserMaximized
      ? "living-mode-deep"
      : "living-mode-split"
    : showDesktopAwayRail
      ? "living-mode-away"
      : "living-mode-rest";

  const shellStyle =
    browserOpen && !browserMaximized
      ? ({
          "--split-left": `${(splitRatio * 100).toFixed(2)}fr`,
          "--split-right": `${((1 - splitRatio) * 100).toFixed(2)}fr`,
        } as React.CSSProperties)
      : undefined;

  const activeAssetObj = sessionAssets.find((a) => a.id === activeAssetId) ?? null;
  const activeViewportLabel =
    browserOpen && activeAssetObj
      ? `${KIND_ICON[activeAssetObj.kind]} ${KIND_SHORT_LABEL[activeAssetObj.kind]}`
      : null;
  const readyRevealChip = readyReveal
    ? { title: readyReveal.title, icon: KIND_ICON[readyReveal.kind] }
    : null;

  return (
    <div ref={shellRef} className="living-viewport">
      {/* ─── WORKSPACE LAYER (Blurs smoothly whenever the Centered Agent OS Sheet opens!) ─── */}
      <div
        style={shellStyle}
        className={`living-workspace-shell ${shellModeClass} ${agentOsOpen || Boolean(openArticleId) ? "is-blurred" : ""}`}
      >
        {/* 1. FLOATING LIQUID GLASS "WHILE YOU WERE AWAY" DESK (Left Wing — 0px when calm OR when Right Viewport opens!) */}
        <aside
          className={`living-away-col ${showDesktopAwayRail ? "is-open" : "is-hidden"}`}
          aria-hidden={!showDesktopAwayRail}
        >
          {(showDesktopAwayRail || awayItems.length > 0) && !browserOpen && viewportWidth >= 1040 && (
            <AwayCatchUpDesk
              mode="rail"
              avatarId={avatarId}
              identity={data.identity}
              presenceState={presenceState}
              live3d={showDesktopAwayRail && !agentOsOpen}
              paused3d={agentOsOpen || !showDesktopAwayRail}
              awayItems={awayItems}
              quietHandled={quietHandled}
              awayDurationMs={data.awayBrief?.lastAwayDurationMs ?? 0}
              summaryLine={data.awayBrief?.summaryLine}
              allClearFlash={awayAllClearFlash}
              onTuck={() => {
                setAwayTucked(true);
                setShellToast("Tucked away — click the top-left badge anytime to finish catching up.");
              }}
              onOpenStudio={openAgentOs}
              onResponded={async (summary) => {
                setShellToast(summary);
                await reload();
              }}
              onMoveToChat={handleMoveAwayToChat}
              onReconnectProvider={handleReconnectProvider}
              onOpenScheduleDraft={handleOpenScheduleDraft}
              onOpenRightTarget={handleOpenRightTarget}
              onOpenArticle={(id) => {
                setAgentOsOpen(false);
                setSearchOpen(false);
                setOpenArticleId(id);
              }}
              onDismissQuiet={handleDismissQuiet}
              onRefresh={() => void reload()}
            />
          )}
        </aside>

        {/* 2. QUIET-MODE TOP-RIGHT WHISPER (Zero permanent browser buttons — only Peek/Ready when relevant + theme!) */}
        {!browserOpen && (
          <div className="living-top-right-whisper">
            {readyRevealChip ? (
              <button
                type="button"
                className="stage-pill-action is-accent"
                onClick={handleOpenReadyReveal}
                title={`Open ${readyRevealChip.title} in Viewport`}
              >
                <span>{readyRevealChip.icon}</span>
                <span>{readyRevealChip.title} · View →</span>
              </button>
            ) : quietBrowsing ? (
              <button
                type="button"
                className="stage-pill-action is-accent-soft"
                onClick={handlePeekLive}
                title={`${quietBrowsing.reason} — click to peek live`}
              >
                <span className="stage-watch-dot" />
                <span>👁 Peek live</span>
              </button>
            ) : sessionAssets.length > 0 ? (
              <button
                type="button"
                className="stage-pill-action"
                onClick={handlePeekLive}
                title="Reopen last Viewport asset (Alt+B)"
              >
                <span>{KIND_ICON[sessionAssets[0]!.kind]}</span>
                <span>{sessionAssets[0]!.title}</span>
              </button>
            ) : null}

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

        {/* 3. CENTERED (0%) OR LEFT 40% CO-WORK CHAT STREAM */}
        <section className="living-stream-col">
          {/* Quiet Corner Orb (Desktop Calm Rest — ONLY when Left Away Desk is hidden & Right Viewport is closed!) */}
          {!browserMaximized && !browserOpen && !showDesktopAwayRail && viewportWidth >= 1040 && (
            <div className={`living-corner-orb-anchor ${agentOsOpen ? "is-morphed-away" : ""}`}>
              <CompanionPresenceCard
                mode="orb"
                avatarId={avatarId}
                identity={data.identity}
                presenceState={presenceState}
                activeTurn={data.activeTurn}
                agentTasks={data.agentTasks ?? []}
                chatEvents={data.chatEvents}
                needsMe={data.needsMe}
                awayWaitingCount={awayItems.length}
                onReopenAwayDesk={() => setAwayTucked(false)}
                autonomy={data.autonomy}
                autonomousPaused={data.config.autonomousPaused}
                quietBrowsing={quietBrowsing}
                stageTabCount={tabCount}
                readyReveal={readyRevealChip}
                onOpenReadyReveal={handleOpenReadyReveal}
                live3d={!browserMaximized}
                paused3d={agentOsOpen}
                onOpenAgentOs={openAgentOs}
                onWatchStage={handlePeekLive}
                onOpenRightTarget={handleOpenRightTarget}
                onRefresh={() => void reload()}
                onToast={setShellToast}
              />
            </div>
          )}

          {/* Silky top gradient mask + Floating Top-of-Chat Companion Pill when Viewport is open (40/60) or narrow screen */}
          {!browserMaximized && (browserOpen || viewportWidth < 1040) && (
            <>
              <div className="living-chat-top-fade" aria-hidden="true" />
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
                  awayWaitingCount={awayItems.length}
                  onToggleAwayPopover={() => {
                    if (browserOpen) {
                      setSplitAwayPopoverOpen((v) => !v);
                    } else {
                      setNarrowAwaySheetOpen((v) => !v);
                    }
                  }}
                  autonomy={data.autonomy}
                  autonomousPaused={data.config.autonomousPaused}
                  quietBrowsing={quietBrowsing}
                  stageTabCount={tabCount}
                  activeViewportLabel={activeViewportLabel}
                  readyReveal={readyRevealChip}
                  onOpenReadyReveal={handleOpenReadyReveal}
                  live3d={!browserMaximized}
                  paused3d={agentOsOpen}
                  onOpenAgentOs={openAgentOs}
                  onWatchStage={handlePeekLive}
                  onOpenRightTarget={handleOpenRightTarget}
                  onRefresh={() => void reload()}
                  onToast={setShellToast}
                />
              </div>
            </>
          )}

          {/* Non-blocking Floating Away Popover (only when founder peeks at waiting away items while Right Viewport is open) */}
          {browserOpen && !browserMaximized && splitAwayPopoverOpen && awayItems.length > 0 && (
            <div className="split-away-popover" role="dialog" aria-label="While you were away">
              <div className="split-away-popover-head">
                <span>While you were away ({awayItems.length})</span>
                <button
                  type="button"
                  className="micro-action-btn"
                  onClick={() => setSplitAwayPopoverOpen(false)}
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>
              <div className="split-away-popover-list">
                {awayItems.slice(0, 6).map((item) => (
                  <div key={item.id} className="split-away-popover-item">
                    <div className="split-away-popover-title">{item.title}</div>
                    {item.impact && <div className="split-away-popover-sub">{item.impact}</div>}
                    <div className="split-away-popover-actions">
                      {item.rightTarget ? (
                        <button
                          type="button"
                          className="neev-btn neev-btn-accent"
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={() => {
                            setSplitAwayPopoverOpen(false);
                            handleOpenRightTarget(item.rightTarget!);
                          }}
                        >
                          ↗ {item.rightTarget.label}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="neev-btn neev-btn-accent"
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={async () => {
                            const res = await api.needsMeRespond(item.id, { action: "approve" });
                            setShellToast(res.summary || `Handled "${item.title}".`);
                            void reload();
                          }}
                        >
                          {item.primaryLabel || "Approve"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="neev-btn"
                        style={{ padding: "4px 9px", fontSize: 11.5 }}
                        onClick={() => void handleMoveAwayToChat(item.id)}
                      >
                        💬 Chat
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="split-away-popover-foot">
                Close the Right Viewport anytime and the Left Desk glides right back.
              </div>
            </div>
          )}

          {/* Narrow / Mobile Catch-Up Sheet Overlay (< 1040px) */}
          {!browserOpen && viewportWidth < 1040 && narrowAwaySheetOpen && awayItems.length > 0 && (
            <div className="narrow-away-sheet-backdrop" onClick={() => setNarrowAwaySheetOpen(false)}>
              <div className="narrow-away-sheet-wrap" onClick={(e) => e.stopPropagation()}>
                <AwayCatchUpDesk
                  mode="sheet"
                  avatarId={avatarId}
                  identity={data.identity}
                  presenceState={presenceState}
                  live3d={!agentOsOpen}
                  paused3d={agentOsOpen}
                  awayItems={awayItems}
                  quietHandled={quietHandled}
                  awayDurationMs={data.awayBrief?.lastAwayDurationMs ?? 0}
                  summaryLine={data.awayBrief?.summaryLine}
                  allClearFlash={awayAllClearFlash}
                  onTuck={() => setNarrowAwaySheetOpen(false)}
                  onOpenStudio={(tab) => {
                    setNarrowAwaySheetOpen(false);
                    openAgentOs(tab);
                  }}
                  onResponded={async (summary) => {
                    setShellToast(summary);
                    await reload();
                  }}
                  onMoveToChat={handleMoveAwayToChat}
                  onReconnectProvider={handleReconnectProvider}
                  onOpenScheduleDraft={handleOpenScheduleDraft}
                  onOpenRightTarget={(t) => {
                    setNarrowAwaySheetOpen(false);
                    handleOpenRightTarget(t);
                  }}
                  onOpenArticle={(id) => {
                    setNarrowAwaySheetOpen(false);
                    setOpenArticleId(id);
                  }}
                  onDismissQuiet={handleDismissQuiet}
                  onRefresh={() => void reload()}
                />
              </div>
            </div>
          )}

          {reconnecting && (
            <div className="shell-toast-banner" role="status">
              <span>Reconnecting to Neev daemon…</span>
              <button type="button" className="micro-action-btn" onClick={() => void reload()}>
                Retry
              </button>
            </div>
          )}

          {!reconnecting && updateAvailable && (
            <div className="shell-toast-banner" role="status">
              <span>A newer Neev UI build is ready</span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="neev-btn neev-btn-accent"
                  style={{ padding: "3px 10px", fontSize: 11.5 }}
                  onClick={() => window.location.reload()}
                >
                  Refresh
                </button>
                <button type="button" className="micro-action-btn" onClick={() => setUpdateAvailable(false)}>
                  ✕
                </button>
              </div>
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
            needsMe={data.needsMe ?? []}
            jobs={data.jobs}
            agentTasks={data.agentTasks ?? []}
            voiceStatus={data.voice}
            onOpenArticle={(id) => {
              setAgentOsOpen(false);
              setSearchOpen(false);
              setOpenArticleId(id);
            }}
            onOpenFile={handleOpenFileInBrowser}
            onOpenLocalPath={handleOpenLocalPath}
            onOpenRightTarget={handleOpenRightTarget}
            onReconnectProvider={handleReconnectProvider}
            onOpenScheduleDraft={handleOpenScheduleDraft}
            onToast={setShellToast}
            onOpenBrain={() => openAgentOs("tony")}
            chatEvents={data.chatEvents}
            activeTurn={data.activeTurn}
            activeTopicTitle={activeTopicTitle}
            onClearTopic={() => {
              setSelectedTopicId(null);
              void reload(null);
            }}
            centeredMode={!browserOpen}
            topReservePx={browserOpen || viewportWidth < 1040 ? 74 : showDesktopAwayRail ? 28 : 68}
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
            onTypingChange={(typing) => {
              userTypingRef.current = typing;
            }}
            focusSignal={focusComposerSignal}
            enableTypeAnywhere={!browserMaximized && !agentOsOpen && !searchOpen && !openArticleId}
            draftFromApp={draftFromApp}
            onRefresh={() => void reload()}
          />
          </div>
        </section>

        {/* 4. DYNAMIC 60% AGENT-FIRST ADAPTIVE VIEWPORT (Empty at rest & during silent background work!) */}
        <main
          className={`living-stage-col ${browserOpen ? "is-open" : "is-hidden"} ${browserMaximized ? "is-deep" : ""}`}
          aria-hidden={!browserOpen}
        >
          {browserOpen && !browserMaximized && (
            <div
              className={`split-divider-v2 ${draggingSplit ? "is-dragging" : ""}`}
              onPointerDown={startDragSplit}
              onDoubleClick={() => setSplitRatio(0.4)}
              title="Drag to resize split (double-click to reset to 40 / 60)"
            />
          )}

          <UnifiedBrowserStage
            visible={browserOpen}
            agentName={data.identity.name}
            browser={data.browser}
            customApps={data.customApps}
            pendingUrl={pendingBrowserUrl}
            sessionAssets={sessionAssets}
            activeAssetId={activeAssetId}
            refreshingAssetId={refreshingAssetId}
            onSelectAsset={(asset) => openViewportAsset(asset)}
            onHandBackComplete={() => {
              setBrowserOpen(false);
              setBrowserMaximized(false);
              setFloatingOpen(false);
              setShellToast(`Handed back to ${data.identity.name} — finishing quietly in the background.`);
            }}
            onUndoAsset={handleUndoAsset}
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
            onTabCountChange={setStageTabCount}
            onDocumentContextChange={setActiveDocContext}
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
                  {floatingOpen
                    ? "Tap to dock"
                    : feedbackChips.length > 0
                      ? `${feedbackChips.length} pin(s) ready`
                      : awayItems.length > 0
                        ? `${awayItems.length} while away · ${presenceLabel}`
                        : presenceLabel}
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
                  needsMe={data.needsMe ?? []}
                  jobs={data.jobs}
                  agentTasks={data.agentTasks ?? []}
                  voiceStatus={data.voice}
                  onOpenArticle={(id) => {
                    setAgentOsOpen(false);
                    setSearchOpen(false);
                    setOpenArticleId(id);
                  }}
                  onOpenFile={handleOpenFileInBrowser}
                  onOpenLocalPath={handleOpenLocalPath}
                  onOpenRightTarget={handleOpenRightTarget}
                  onReconnectProvider={handleReconnectProvider}
                  onOpenScheduleDraft={handleOpenScheduleDraft}
                  onToast={setShellToast}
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
        onDraftToChat={handleDraftToChat}
        onToggleTheme={() => void handleToggleTheme()}
        onOpenSetupWizard={() => {
          setAgentOsOpen(false);
          setSetupWizardOpen(true);
        }}
        onClose={() => setAgentOsOpen(false)}
        onRefresh={() => void reload()}
      />

      {/* 6b. UI-SECOND FIRST-RUN & RE-SETUP WIZARD */}
      <FirstRunWizard
        open={setupWizardOpen || (!setupDismissed && Boolean(data.setup?.needsSetup))}
        canDismiss={setupWizardOpen || Boolean(data.setup?.readyBrainCount && data.setup.readyBrainCount > 0)}
        config={data.config}
        identity={data.identity}
        avatarId={avatarId}
        onSelectAvatar={handleSelectAvatar}
        onComplete={() => {
          setSetupWizardOpen(false);
          setSetupDismissed(true);
          void reload();
        }}
        onClose={() => {
          setSetupWizardOpen(false);
          setSetupDismissed(true);
        }}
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
        onOpenWebpage={(url) => openViewportAsset({ url, kind: "handoff", handoffToUser: true })}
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
