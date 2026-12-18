import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ActiveTurnState, BrowserAgentAction, NeedsMeItem, RightWingContext, ServerNotice, TimelineEvent, VisualPin } from "@neev/core";
import { PigmentAvatar, SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, subscribeStream, type BootstrapPayload } from "./api.ts";
import { LeftShutter, type LeftShutterTab } from "./components/LeftShutter.tsx";
import { LeftWing } from "./components/LeftWing.tsx";
import { NeedsMeQueue } from "./components/NeedsMeQueue.tsx";
import { RightShutter, type LayoutMode } from "./components/RightShutter.tsx";
import { RightWing, type RightAppId } from "./components/RightWing.tsx";
import { AppsIcon, HomeIcon, MaxLeftIcon, MaxRightIcon, SplitIcon, StudioIcon, WebIcon } from "./components/SpineIcons.tsx";

export function App() {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [layout, setLayout] = useState<LayoutMode>("split");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [leftMode, setLeftMode] = useState<"chat" | "needs">("chat");
  const [rightApp, setRightApp] = useState<RightAppId>("home");
  const [leftShutterOpen, setLeftShutterOpen] = useState(false);
  const [leftShutterInitialTab, setLeftShutterInitialTab] = useState<LeftShutterTab>("identity");
  const [rightShutterOpen, setRightShutterOpen] = useState(false);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<TimelineEvent[]>([]);
  const [draftFromApp, setDraftFromApp] = useState<{ id: number; text: string } | null>(null);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<{ id: number; url: string } | null>(null);
  const [pendingStudioFile, setPendingStudioFile] = useState<{ id: number; path: string } | null>(null);
  const [eyeSync, setEyeSync] = useState(true);
  const [lastBrowserAction, setLastBrowserAction] = useState<BrowserAgentAction | null>(null);
  const [lastUpdatedPanelId, setLastUpdatedPanelId] = useState<string | null>(null);
  const studioCtxRef = useRef<RightWingContext["studio"]>(undefined);
  const pinsRef = useRef<VisualPin[]>([]);
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("neev:splitRatio"));
      return Number.isFinite(saved) && saved >= 0.3 && saved <= 0.72 ? saved : 0.48;
    } catch {
      return 0.48;
    }
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem("neev:splitRatio", splitRatio.toFixed(3));
    } catch {
      // ignore
    }
  }, [splitRatio]);

  function startDragSplit(e: React.PointerEvent) {
    if (layout !== "split") return;
    e.preventDefault();
    setDraggingSplit(true);
    const sidebarPx = sidebarCollapsed ? 54 : 184;
    const spinePx = 54;
    const onMove = (ev: PointerEvent) => {
      const total = (shellRef.current?.clientWidth ?? window.innerWidth) - sidebarPx - spinePx;
      if (total <= 200) return;
      const leftPx = ev.clientX - sidebarPx;
      const next = Math.min(0.72, Math.max(0.3, leftPx / total));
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

  const reload = useCallback(async (topicOverride?: string | null) => {
    try {
      const boot = await api.bootstrap();
      const topic = topicOverride !== undefined ? topicOverride : selectedTopicId;
      if (topic) {
        const filtered = await api.events("interactive", topic);
        boot.chatEvents = filtered.events;
      }
      setData(boot);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [selectedTopicId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Apply Modernist Indian materiality + personal pigment to <html>
  useEffect(() => {
    if (!data) return;
    document.documentElement.setAttribute("data-theme", data.config.theme);
    document.documentElement.setAttribute("data-pigment", data.identity.pigment);
  }, [data?.config.theme, data?.identity.pigment]);

  // Live SSE thin invalidation + token streaming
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
      } else if (notice.type === "connector_event") {
        setData((prev) =>
          prev
            ? {
                ...prev,
                liveEvents: [notice.event, ...prev.liveEvents.filter((e) => e.id !== notice.event.id)].slice(0, 40),
              }
            : prev,
        );
      } else if (notice.type === "panels_changed") {
        if (notice.panelId && notice.updatedBy === "kiran") {
          setLastUpdatedPanelId(notice.panelId);
          setTimeout(() => setLastUpdatedPanelId((cur) => (cur === notice.panelId ? null : cur)), 2800);
        }
        void reload();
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

  // Keyboard shortcuts (Alt+1, Alt+2, Alt+M, Alt+L, Alt+Space, Ctrl/Cmd+K, Esc)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLeftShutterOpen(false);
        setRightShutterOpen(false);
        setSearchOpen(false);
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
        setRightShutterOpen(false);
      } else if (k === "2") {
        e.preventDefault();
        setRightShutterOpen((v) => !v);
        setLeftShutterOpen(false);
      } else if (k === "m") {
        e.preventDefault();
        setLayout((cur) => (cur === "max-right" ? "split" : "max-right"));
      } else if (k === "l") {
        e.preventDefault();
        setLayout((cur) => (cur === "max-left" ? "split" : "max-left"));
      } else if (e.code === "Space") {
        e.preventDefault();
        setLayout("max-right");
        setFloatingOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  const handleDraftToChat = useCallback((text: string) => {
    setLeftMode("chat");
    setDraftFromApp({ id: Date.now(), text });
    if (layout === "max-right") setFloatingOpen(true);
  }, [layout]);

  const handleOpenInBrowser = useCallback((url: string) => {
    setRightApp("browser");
    if (layout === "max-left") setLayout("split");
    setPendingBrowserUrl({ id: Date.now(), url });
  }, [layout]);

  const handleOpenInStudio = useCallback((path: string) => {
    setRightApp("studio");
    if (layout === "max-left") setLayout("split");
    setPendingStudioFile({ id: Date.now(), path });
  }, [layout]);

  const handleOpenLeftShutter = useCallback((tab: LeftShutterTab) => {
    setLeftShutterInitialTab(tab);
    setLeftShutterOpen(true);
    setRightShutterOpen(false);
    if (layout === "max-right") setLayout("split");
  }, [layout]);

  const pushEyeSync = useCallback(
    (overrides?: { eyeSync?: boolean; studio?: RightWingContext["studio"]; pins?: VisualPin[] }) => {
      if (!data) return;
      const syncOn = overrides?.eyeSync ?? eyeSync;
      const activeTab =
        data.browser.tabs.find((t) => t.id === data.browser.activeTabId) ?? data.browser.tabs[0];
      const firstCustomApp = data.customApps[0];
      const payload: Partial<RightWingContext> = {
        eyeSync: syncOn,
        activeApp: rightApp,
        web:
          rightApp === "browser" && activeTab
            ? {
                url: activeTab.private ? "" : activeTab.url,
                title: activeTab.private ? "Private Tab" : activeTab.title,
                private: activeTab.private,
                tabCount: data.browser.tabs.length,
              }
            : undefined,
        studio: rightApp === "studio" ? (overrides?.studio !== undefined ? overrides.studio : studioCtxRef.current) : undefined,
        apps:
          rightApp === "apps" && firstCustomApp
            ? { appId: firstCustomApp.id, name: firstCustomApp.name }
            : undefined,
        pins: overrides?.pins !== undefined ? overrides.pins : pinsRef.current,
      };
      void api.updateWorkspaceContext(payload).catch(() => {});
    },
    [data, eyeSync, rightApp],
  );

  useEffect(() => {
    pushEyeSync();
  }, [rightApp, eyeSync, data?.browser.activeTabId, data?.browser.tabs.length]);

  const handleStudioContextChange = useCallback(
    (studio: RightWingContext["studio"], pins?: VisualPin[]) => {
      studioCtxRef.current = studio;
      if (pins !== undefined) pinsRef.current = pins;
      pushEyeSync({ studio, ...(pins !== undefined ? { pins } : {}) });
    },
    [pushEyeSync],
  );

  const handleWebPinsChange = useCallback(
    (pins: VisualPin[]) => {
      pinsRef.current = pins;
      pushEyeSync({ pins });
    },
    [pushEyeSync],
  );

  const handleOpenRightTarget = useCallback(
    (target: NonNullable<NeedsMeItem["rightTarget"]>) => {
      if (layout === "max-left") setLayout("split");
      if (target.app === "browser" && target.pathOrUrl) {
        handleOpenInBrowser(target.pathOrUrl);
      } else if (target.app === "studio" && target.pathOrUrl) {
        handleOpenInStudio(target.pathOrUrl);
      } else {
        setRightApp(target.app);
      }
    },
    [layout, handleOpenInBrowser, handleOpenInStudio],
  );

  if (loadError) {
    return (
      <div style={{ padding: 32 }}>
        <h2>Cannot connect to neevd (127.0.0.1:4747)</h2>
        <p className="tabular">{loadError}</p>
        <button className="neev-btn neev-btn-accent" onClick={() => reload()}>Retry</button>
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

  const spineItems: { id: RightAppId; icon: React.ReactNode; label: string }[] = [
    { id: "home", icon: <HomeIcon />, label: "HOME" },
    { id: "browser", icon: <WebIcon />, label: "WEB" },
    { id: "studio", icon: <StudioIcon />, label: "STUDIO" },
    { id: "apps", icon: <AppsIcon />, label: "APPS" },
  ];

  const shellStyle =
    layout === "split"
      ? ({
          "--split-left": `${(splitRatio * 100).toFixed(2)}fr`,
          "--split-right": `${((1 - splitRatio) * 100).toFixed(2)}fr`,
        } as React.CSSProperties)
      : undefined;

  const leftShutterTab = (
    <button
      className="shutter-tab-inline"
      onClick={() => {
        setLeftShutterOpen((v) => !v);
        setRightShutterOpen(false);
      }}
    >
      <PigmentAvatar letter={data.identity.avatar} size={16} pulsing={data.activeTurn?.status === "running"} />
      <span>{data.identity.name}</span>
      <span className="tabular" style={{ opacity: 0.65 }}>· Alt+1 ▾</span>
    </button>
  );

  const anyOverlayOpen = leftShutterOpen || rightShutterOpen || searchOpen;

  return (
    <div
      ref={shellRef}
      style={shellStyle}
      className={`neev-shell mode-${layout} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
    >
      {/* 1. FAR-LEFT AUTO-TOPIC SIDEBAR */}
      <aside className="col-far-left">
        <div style={{ height: 40, padding: "0 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, borderBottom: "1px solid var(--border-subtle)" }}>
          {!sidebarCollapsed && (
            <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 800, fontSize: 12.5, letterSpacing: "0.04em" }}>
              <span style={{ color: "var(--agent-accent)" }}>■</span>
              <span>NEEV</span>
            </div>
          )}
          <button
            className="micro-action-btn"
            style={{ padding: "3px 6px", fontSize: 12 }}
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            title="Collapse/Expand sidebar"
          >
            {sidebarCollapsed ? "»" : "«"}
          </button>
        </div>

        <div style={{ padding: "8px 8px 6px" }}>
          <button
            className="sidebar-search-btn"
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            onClick={() => setSearchOpen(true)}
            title="Search Infinite Timeline (Ctrl+K)"
          >
            <span>⌕{sidebarCollapsed ? "" : " Search"}</span>
            {!sidebarCollapsed && <span className="tabular" style={{ opacity: 0.55, fontSize: 10 }}>⌘K</span>}
          </button>
        </div>

        {/* PERMANENT "NEEDS ME" FOUNDER COCKPIT BUTTON */}
        <div style={{ padding: "2px 8px 8px", borderBottom: "1px solid var(--border-subtle)" }}>
          <button
            type="button"
            className={`needs-me-sidebar-btn ${data.needsMe.length > 0 ? "is-urgent" : "is-clear"} ${leftMode === "needs" ? "is-active" : ""}`}
            style={{ justifyContent: sidebarCollapsed ? "center" : "space-between" }}
            onClick={() => {
              setLeftMode((m) => (m === "needs" ? "chat" : "needs"));
              if (layout === "max-right") setLayout("split");
            }}
            title={
              data.needsMe.length > 0
                ? `${data.needsMe.length} item(s) waiting on your decision (Right Wing stays open!)`
                : "Needs Me: 0 — All autonomous work running smoothly"
            }
          >
            {sidebarCollapsed ? (
              <span
                className="tabular"
                style={{
                  fontWeight: 900,
                  color:
                    leftMode === "needs"
                      ? "#FAF7F1"
                      : data.needsMe.length > 0
                        ? "var(--pigment-vermilion)"
                        : "var(--status-emerald)",
                }}
              >
                {data.needsMe.length > 0 ? data.needsMe.length : "✓"}
              </span>
            ) : (
              <>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      color:
                        leftMode === "needs"
                          ? "#FAF7F1"
                          : data.needsMe.length > 0
                            ? "var(--pigment-vermilion)"
                            : "var(--status-emerald)",
                    }}
                  >
                    {data.needsMe.length > 0 ? "●" : "✓"}
                  </span>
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
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "4px 8px" }}>
          {!sidebarCollapsed && <SectionLabel>Conversations</SectionLabel>}
          <button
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

        <div style={{ padding: "8px 10px", borderTop: "1px solid var(--border-subtle)" }}>
          <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", textAlign: sidebarCollapsed ? "center" : "left" }}>
            {sidebarCollapsed ? `$${data.spend.apiSpendUsd.toFixed(0)}` : `${data.spend.cliTurns} CLI · $${data.spend.apiSpendUsd.toFixed(2)} API`}
          </div>
        </div>
      </aside>

      {/* 2. LEFT AGENT WING */}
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
            enableTypeAnywhere={layout !== "max-right" && !anyOverlayOpen}
            draftFromApp={draftFromApp}
            onRefresh={() => void reload()}
          />
        )}
      </section>

      {/* 3. CENTER SPINE (+ Drag-to-Resize Handle) */}
      <nav className="col-center-spine" aria-label="Right Wing App Spine">
        {layout === "split" && (
          <div
            className={`split-drag-handle ${draggingSplit ? "is-dragging" : ""}`}
            onPointerDown={startDragSplit}
            onDoubleClick={() => setSplitRatio(0.48)}
            title="Drag to resize split (double-click to reset)"
          />
        )}

        {spineItems.map((item) => (
          <button
            key={item.id}
            className={`spine-btn ${rightApp === item.id && layout !== "max-left" ? "active" : ""}`}
            onClick={() => {
              setRightApp(item.id);
              if (layout === "max-left") setLayout("split");
            }}
            title={item.label}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}

        <div style={{ flex: 1 }} />

        <button
          className="spine-btn"
          onClick={() => setLayout(layout === "max-left" ? "split" : "max-left")}
          title="Maximize Left Agent (Alt+L)"
        >
          {layout === "max-left" ? <SplitIcon /> : <MaxLeftIcon />}
          <span>LEFT</span>
        </button>
        <button
          className="spine-btn"
          onClick={() => setLayout(layout === "max-right" ? "split" : "max-right")}
          title="Maximize Right App (Alt+M)"
        >
          {layout === "max-right" ? <SplitIcon /> : <MaxRightIcon />}
          <span>MAX</span>
        </button>
      </nav>

      {/* 4. RIGHT APP VIEWPORT */}
      <main className="col-right-wing">
        <div
          style={{
            position: "absolute",
            top: 0,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 30,
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <button
            className="shutter-tab"
            style={{ position: "static", transform: "none" }}
            onClick={() => {
              setRightShutterOpen((v) => !v);
              setLeftShutterOpen(false);
            }}
          >
            <StatusDot tone="emerald" />
            <span>{rightApp.toUpperCase()} · {data.config.theme === "limestone" ? "Limestone" : "Basalt"}</span>
            <span className="tabular" style={{ opacity: 0.65 }}>· Alt+2 ▾</span>
          </button>
          <button
            type="button"
            className="shutter-tab"
            style={{
              position: "static",
              transform: "none",
              background: eyeSync ? "var(--bg-elevated)" : "var(--ink-primary)",
              color: eyeSync ? "var(--ink-primary)" : "var(--ink-inverse)",
            }}
            onClick={() => setEyeSync((v) => !v)}
            title={
              eyeSync
                ? "Eye Sync ON: Kiran automatically knows what file/page/app you are viewing on the Right Wing (click to hide)"
                : "Eye Sync OFF: Kiran cannot see your active Right Wing surface"
            }
          >
            <span>{eyeSync ? "👁 Sync" : "🔒 Blind"}</span>
          </button>
        </div>

        {rightShutterOpen && (
          <RightShutter
            config={data.config}
            layout={layout}
            onLayoutChange={setLayout}
            onClose={() => setRightShutterOpen(false)}
            onRefresh={() => void reload()}
          />
        )}

        <RightWing
          activeApp={rightApp}
          identity={data.identity}
          config={data.config}
          runners={data.runners}
          tasks={data.tasks}
          deliverables={data.deliverables}
          customApps={data.customApps}
          jobs={data.jobs}
          activityEvents={data.activityEvents}
          liveEvents={data.liveEvents}
          outboundAudit={data.outboundAudit}
          homePanels={data.homePanels}
          needsMe={data.needsMe}
          autonomy={data.autonomy}
          lastUpdatedPanelId={lastUpdatedPanelId}
          toolCount={data.tools.length}
          memoryCount={data.memories.length}
          connectors={data.connectors}
          browser={data.browser}
          lastBrowserAction={lastBrowserAction}
          pendingBrowserUrl={pendingBrowserUrl}
          pendingStudioFile={pendingStudioFile}
          spend={data.spend}
          node={data.node}
          neevHome={data.neevHome}
          safeMode={data.safeMode}
          layout={layout}
          onLayoutChange={setLayout}
          onSelectApp={setRightApp}
          onOpenLeftShutter={handleOpenLeftShutter}
          onOpenNeedsMe={() => {
            setLeftMode("needs");
            if (layout === "max-right") setLayout("split");
          }}
          onOpenInBrowser={handleOpenInBrowser}
          onOpenInStudio={handleOpenInStudio}
          onStudioContextChange={handleStudioContextChange}
          onWebPinsChange={handleWebPinsChange}
          onDraftToChat={handleDraftToChat}
          onRefresh={() => void reload()}
        />
      </main>

      {/* FLOATING AGENT PILL + POPOVER WHEN RIGHT APP IS MAXIMIZED */}
      {layout === "max-right" && (
        <>
          <button
            className="floating-agent-pill"
            onClick={() => setFloatingOpen((v) => !v)}
            title="Toggle Floating Agent (Alt+Space)"
          >
            <PigmentAvatar letter={data.identity.avatar} size={24} pulsing={data.activeTurn?.status === "running"} />
            <span>{data.identity.name}</span>
            <span className="tabular" style={{ fontSize: 10, opacity: 0.7 }}>Alt+Space</span>
          </button>

          {floatingOpen && (
            <div className="floating-agent-popover" role="dialog" aria-label="Floating Agent">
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
                    className="neev-btn"
                    style={{ padding: "3px 8px", fontSize: 11 }}
                    onClick={() => {
                      setFloatingOpen(false);
                      setLayout("split");
                    }}
                  >
                    ◧ Restore Split
                  </button>
                  <button className="neev-btn neev-btn-ghost" style={{ padding: "3px 7px" }} onClick={() => setFloatingOpen(false)}>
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
