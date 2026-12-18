import React, { useEffect, useRef, useState } from "react";
import type {
  ActiveTurnState,
  AgentIdentity,
  AutonomySnapshot,
  DailySpendSummary,
  DriveFileEntry,
  FolderMount,
  KnowHowEntry,
  LiveConnectorEvent,
  McpStatusSnapshot,
  MemoryFact,
  MemoryPermanence,
  NeedsMeItem,
  NeevConfig,
  NodeDescriptor,
  PigmentId,
  RunnerHealth,
  RunnerId,
  SleepRunSummary,
  TimelineEvent,
  TopicChapter,
  VaultStatus,
} from "@neev/core";
import { PIGMENT_OPTIONS, SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, type CredentialStatus, type DriveRootPayload } from "../api.ts";
import { AGENT_AVATARS, getAvatarPreset, type AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D, warmAllAvatarSnapshots, type AgentPresenceState } from "./AgentAvatar3D.tsx";
import { AutonomyPanel } from "./AutonomyPanel.tsx";
import { FileDrawer } from "./FileDrawer.tsx";
import { McpHubApp } from "./apps/McpHubApp.tsx";
import { NeedsMeQueue } from "./NeedsMeQueue.tsx";
import { VaultDrawer } from "./VaultDrawer.tsx";

/** Simplified 5-pillar human Agent Page tabs (zero nested sidebar clutter). */
export type AgentOsTab = "needs" | "tasks" | "automations" | "connectors" | "agent";

export interface AgentOsModalProps {
  open: boolean;
  initialTab: AgentOsTab;
  avatarId: AgentAvatarId;
  onSelectAvatar: (id: AgentAvatarId) => void;
  presenceState: AgentPresenceState;
  activeTurn: ActiveTurnState | null;
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  spend: DailySpendSummary;
  credentials: CredentialStatus[];
  node: NodeDescriptor;
  memories: MemoryFact[];
  knowhow: { file: string; entries: KnowHowEntry[] }[];
  sleepRuns: SleepRunSummary[];
  mcp: McpStatusSnapshot;
  autonomy: AutonomySnapshot;
  liveEvents: LiveConnectorEvent[];
  toolCount: number;
  safeMode: boolean;
  needsMe: NeedsMeItem[];
  topics: TopicChapter[];
  selectedTopicId: string | null;
  onSelectTopic: (topicId: string | null) => void;
  onNewChat: () => void;
  driveRoots: DriveRootPayload[];
  mounts: FolderMount[];
  filesRefreshSeq: number;
  vaultStatus?: VaultStatus;
  vaultRefreshSeq: number;
  onOpenFileInBrowser: (rootId: string, relPath: string) => void;
  onAttachFileToChat: (entry: DriveFileEntry) => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onWatchStage: () => void;
  onOpenTvashter: () => void;
  tvashterStarting: boolean;
  onDraftToChat: (prompt: string) => void;
  onToggleTheme: () => void;
  onClose: () => void;
  onRefresh: () => void;
}

const PERSONA_PRESETS = [
  {
    label: "Warm & Concise",
    text: "Calm, warm, and direct personal AI companion. Keep answers concise, surface only what matters, and ask before any irreversible external action.",
  },
  {
    label: "Direct Technical",
    text: "Senior systems & AI engineering partner. Prioritize exact verification, clean architecture, minimal fluff, and crisp trade-offs.",
  },
  {
    label: "Proactive Co-Founder",
    text: "Proactive executive partner. Monitor routines quietly, flag high-leverage opportunities in Needs Me, and prepare drafts ready for 1-click approval.",
  },
];

function formatPastShort(ts: number | null): string {
  if (!ts) return "not yet run";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function AgentOsModal(props: AgentOsModalProps) {
  const [mounted, setMounted] = useState(props.open);
  const [phase, setPhase] = useState<"entering" | "open" | "closing">(props.open ? "open" : "entering");
  const [companionBooted, setCompanionBooted] = useState(false);
  const mountedRef = useRef(props.open);

  const [tab, setTab] = useState<AgentOsTab>(props.initialTab);
  const [tasksSubTab, setTasksSubTab] = useState<"active" | "threads">("active");
  const [connectorsSubTab, setConnectorsSubTab] = useState<"apps" | "folders" | "vault">("apps");
  const [agentSubTab, setAgentSubTab] = useState<"studio" | "memory" | "brain">("studio");

  const [newTaskText, setNewTaskText] = useState("");
  const [assigningTask, setAssigningTask] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<TimelineEvent[]>([]);
  const [previewState, setPreviewState] = useState<AgentPresenceState>("idle");

  // Identity / Memory / Runner form states
  const [draft, setDraft] = useState<AgentIdentity>(props.identity);
  const [saving, setSaving] = useState(false);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [keyName, setKeyName] = useState("OPENROUTER_API_KEY");
  const [memText, setMemText] = useState("");
  const [memPerm, setMemPerm] = useState<MemoryPermanence>("long");
  const [khTarget, setKhTarget] = useState("rules");
  const [khText, setKhText] = useState("");
  const [purgeWord, setPurgeWord] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  // Predictable 3-phase GPU lifecycle:
  // - Open (420ms): pure-GPU glide with cached 3D portrait; live WebGL boots AFTER settle (450ms)
  // - Close (360ms): pause WebGL rAF without tearing down; unmount cleanly offscreen after 410ms
  useEffect(() => {
    if (props.open) {
      const wasMounted = mountedRef.current;
      mountedRef.current = true;
      setMounted(true);

      let raf1 = 0;
      let raf2 = 0;
      if (!wasMounted) {
        setPhase("entering");
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => {
            setPhase("open");
          });
        });
      } else {
        raf1 = requestAnimationFrame(() => {
          setPhase("open");
        });
      }

      const bootTimer = window.setTimeout(() => {
        setCompanionBooted(true);
      }, 450);

      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
        window.clearTimeout(bootTimer);
      };
    }

    if (!mountedRef.current) return;
    setPhase("closing");
    const unmountTimer = window.setTimeout(() => {
      mountedRef.current = false;
      setMounted(false);
      setCompanionBooted(false);
    }, 410);
    return () => window.clearTimeout(unmountTimer);
  }, [props.open]);

  useEffect(() => {
    if (props.open) {
      setTab(props.initialTab);
      setDraft(props.identity);
      setNotice(null);
    }
  }, [props.open, props.initialTab, props.identity]);

  // Debounced FTS5 timeline search inside Tasks -> Past Threads
  useEffect(() => {
    if (!props.open || tab !== "tasks" || tasksSubTab !== "threads" || !searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    const t = setTimeout(() => {
      void api.search(searchQuery).then((r) => setSearchResults(r.results)).catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  }, [props.open, tab, tasksSubTab, searchQuery]);

  useEffect(() => {
    if (mounted && tab === "agent") {
      void warmAllAvatarSnapshots();
    }
  }, [mounted, tab]);

  if (!mounted) return null;

  const activePreset = getAvatarPreset(props.avatarId);
  const enabledScheduleCount = props.autonomy.schedules.filter((s) => s.enabled).length;
  const enabledTriggerCount = props.autonomy.triggers.filter((t) => t.enabled).length;
  const activeAutoCount =
    enabledScheduleCount + enabledTriggerCount + (props.autonomy.heartbeat.enabled ? 1 : 0);
  const connectedMcpCount = props.mcp.upstreamServers.filter((u) => u.connected).length;
  const vaultUnlocked = Boolean(props.vaultStatus?.unlocked);
  const isTurnRunning = props.activeTurn?.status === "running";
  const bigStudioActive = tab === "agent" && agentSubTab === "studio";

  async function assignBackgroundTask(e: React.FormEvent) {
    e.preventDefault();
    const prompt = newTaskText.trim();
    if (!prompt || assigningTask) return;
    setAssigningTask(true);
    setNotice(null);
    try {
      await api.sendChat({
        text: prompt,
        runnerId: props.config.activeRunner,
        model: props.config.activeModel,
        offRecord: false,
        origin: "autonomous",
      });
      setNewTaskText("");
      setNotice(`Assigned "${prompt.slice(0, 60)}" to ${props.identity.name}.`);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setAssigningTask(false);
    }
  }

  async function saveIdentity() {
    setSaving(true);
    setNotice(null);
    try {
      await api.updateIdentity(draft);
      setNotice("Saved agent identity to ~/neev/IDENTITY.md.");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function triggerDoctor() {
    setDoctorBusy(true);
    setNotice(null);
    try {
      await api.runDoctor();
      setNotice("Runner diagnostics refreshed.");
      props.onRefresh();
    } finally {
      setDoctorBusy(false);
    }
  }

  async function saveKey() {
    if (!keyInput.trim()) return;
    await api.setCredential(keyName, keyInput.trim());
    setKeyInput("");
    setNotice(`Stored ${keyName} in write-only 0600 vault.`);
    props.onRefresh();
  }

  async function selectRunner(runnerId: RunnerId) {
    const info = props.runners.find((r) => r.id === runnerId);
    const defaultModel = info?.models[0]?.id ?? "";
    await api.updateConfig({ activeRunner: runnerId, activeModel: defaultModel });
    props.onRefresh();
  }

  const topTabs: { id: AgentOsTab; icon: string; label: string; meta: string; hot?: boolean }[] = [
    {
      id: "needs",
      icon: "🔔",
      label: "Needs Me",
      meta: props.needsMe.length > 0 ? `${props.needsMe.length}` : "Clear",
      hot: props.needsMe.length > 0,
    },
    {
      id: "tasks",
      icon: "✓",
      label: "Tasks",
      meta: isTurnRunning ? "1 Live" : `${props.topics.length || "∞"}`,
    },
    {
      id: "automations",
      icon: "💓",
      label: "Automations",
      meta: props.config.autonomousPaused ? "Paused" : `${activeAutoCount} on`,
    },
    {
      id: "connectors",
      icon: "⚡",
      label: "Connectors",
      meta: `${connectedMcpCount} live`,
    },
    {
      id: "agent",
      icon: "✨",
      label: "Agent",
      meta: activePreset.name,
    },
  ];

  // Collect recent autonomous runs (schedules + heartbeat) for the Tasks overview
  const recentRoutineRuns = [
    ...(props.autonomy.heartbeat.lastCheckedAt
      ? [
          {
            id: "hb-last",
            title: "Heartbeat Check-In",
            summary: props.autonomy.heartbeat.lastSummary || "Quiet check — all clear",
            at: props.autonomy.heartbeat.lastCheckedAt,
            kind: "Heartbeat",
          },
        ]
      : []),
    ...props.autonomy.schedules
      .filter((s) => s.lastRunAt !== null)
      .map((s) => ({
        id: s.id,
        title: s.name,
        summary: s.lastStatus || s.description || "Completed",
        at: s.lastRunAt as number,
        kind: "Schedule",
      })),
  ].sort((a, b) => b.at - a.at);

  return (
    <div
      className={`agent-os-layer ${phase === "open" ? "is-open" : ""} ${phase === "closing" ? "is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${props.identity.name} Agent Page`}
    >
      {/* Independent Frosted Scrim (sibling of sheet so opacities never multiply!) */}
      <div className="agent-os-scrim" onClick={props.onClose} />

      {/* Subtle Expanding Optical Glass Iris Wave */}
      <div className={`agent-os-iris-wave ${phase === "open" ? "is-running" : ""}`} aria-hidden="true" />

      <div className="agent-os-sheet" onClick={(e) => e.stopPropagation()}>
        {/* ─── 1. CLEAN LIQUID GLASS HEADER ─── */}
        <div className="agent-os-header">
          <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
            <button
              type="button"
              onClick={() => {
                setTab("agent");
                setAgentSubTab("studio");
              }}
              style={{
                border: "none",
                background: "transparent",
                padding: 0,
                cursor: "pointer",
                display: "inline-flex",
              }}
              title="Customize 3D Avatar & Identity"
            >
              <AgentAvatar3D
                avatarId={props.avatarId}
                state={props.presenceState}
                size={38}
                live3d={companionBooted && !bigStudioActive}
                paused={phase !== "open" || bigStudioActive}
              />
            </button>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 15.5, letterSpacing: "-0.015em" }}>
                  {props.identity.name}
                </span>
                <span
                  className="neev-badge tabular"
                  style={{
                    color:
                      props.needsMe.length > 0
                        ? "var(--pigment-vermilion)"
                        : isTurnRunning
                          ? "var(--agent-accent)"
                          : "var(--pigment-emerald)",
                  }}
                >
                  {props.needsMe.length > 0
                    ? `${props.needsMe.length} Needs Me`
                    : isTurnRunning
                      ? "Working Live"
                      : "All Clear"}
                </span>
                {props.config.autonomousPaused && (
                  <span className="neev-badge tabular" style={{ color: "var(--pigment-vermilion)" }}>
                    Paused
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1 }}>
                Click outside on the blurred glass or press Esc to return to chat
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 11px", fontSize: 11.5 }}
              disabled={props.tvashterStarting}
              onClick={() => {
                props.onClose();
                props.onOpenTvashter();
              }}
              title="Open 3D Physical Product Studio on the Right Stage"
            >
              <span>🧊</span>
              <span>{props.tvashterStarting ? "Starting…" : "3D Studio"}</span>
            </button>

            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 11px", fontSize: 11.5 }}
              onClick={props.onToggleTheme}
              title="Toggle Soft Limestone Day / Smoked Basalt Night"
            >
              {props.config.theme === "limestone" ? "☾ Basalt" : "☀ Limestone"}
            </button>

            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 12px", fontSize: 11.5 }}
              onClick={props.onClose}
            >
              <span>✕ Close</span>
              <span className="tabular" style={{ opacity: 0.6, fontSize: 10.5 }}>Esc</span>
            </button>
          </div>
        </div>

        {/* ─── 2. CLEAN 5-PILLAR TOP NAVIGATION BAR (ZERO INNER SIDEBAR!) ─── */}
        <nav className="agent-os-top-tabs" aria-label="Agent Page Sections">
          {topTabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`agent-os-top-tab ${active ? "is-active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                <span style={{ fontSize: 13 }}>{item.icon}</span>
                <span>{item.label}</span>
                <span
                  className={`agent-os-top-tab-meta tabular ${item.hot ? "is-hot" : ""}`}
                >
                  {item.meta}
                </span>
              </button>
            );
          })}
        </nav>

        {/* ─── 3. WIDE, SPACIOUS SINGLE-COLUMN CONTENT CANVAS ─── */}
        <div className="agent-os-content-wide">
          <div key={tab} className="agent-os-tab-pane">
            {notice && (
              <div
                className="neev-card-quiet"
                style={{
                  padding: "9px 13px",
                  marginBottom: 14,
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--agent-accent)",
                }}
              >
                {notice}
              </div>
            )}

            {/* ═══ PILLAR 1: NEEDS ME (AWAY DECISIONS) ═══ */}
            {tab === "needs" && (
              <NeedsMeQueue
                embedded
                items={props.needsMe}
                onBackToChat={props.onClose}
                onDiscussInChat={(prompt) => {
                  props.onDraftToChat(prompt);
                  props.onClose();
                }}
                onOpenRightTarget={(target) => {
                  props.onClose();
                  props.onOpenRightTarget(target);
                }}
                onRefresh={props.onRefresh}
              />
            )}

            {/* ═══ PILLAR 2: TASKS & PAST THREADS ═══ */}
            {tab === "tasks" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14.5 }}>Tasks &amp; History</div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                      Assign background tasks, follow live work, or jump back into past conversation chapters.
                    </div>
                  </div>
                  <div className="segmented">
                    <button
                      type="button"
                      className={tasksSubTab === "active" ? "active" : ""}
                      onClick={() => setTasksSubTab("active")}
                    >
                      Active Work
                    </button>
                    <button
                      type="button"
                      className={tasksSubTab === "threads" ? "active" : ""}
                      onClick={() => setTasksSubTab("threads")}
                    >
                      Past Threads ({props.topics.length || "∞"})
                    </button>
                  </div>
                </div>

                {tasksSubTab === "active" ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {/* Quick Assign Background Task */}
                    <form onSubmit={(e) => void assignBackgroundTask(e)} style={{ display: "flex", gap: 8 }}>
                      <input
                        className="neev-input"
                        style={{ flex: 1 }}
                        placeholder={`Assign a background task to ${props.identity.name} (e.g. "Check Bengaluru AI jobs and shortlist top 3")…`}
                        value={newTaskText}
                        onChange={(e) => setNewTaskText(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="neev-btn neev-btn-accent"
                        disabled={assigningTask || !newTaskText.trim()}
                      >
                        {assigningTask ? "Starting…" : "+ Assign Task"}
                      </button>
                    </form>

                    {/* Live Active Turn Card */}
                    {isTurnRunning && props.activeTurn && (
                      <div
                        className="neev-card"
                        style={{
                          padding: "14px 16px",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                          borderColor: "var(--agent-accent)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <StatusDot tone="emerald" />
                            <span style={{ fontWeight: 700, fontSize: 13.5 }}>Running Now</span>
                            <span className="neev-badge tabular">{props.activeTurn.model}</span>
                          </div>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              onClick={() => {
                                props.onClose();
                                props.onWatchStage();
                              }}
                            >
                              Watch Stage ↗
                            </button>
                            <button
                              type="button"
                              className="neev-btn neev-btn-danger"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              onClick={async () => {
                                await api.abortChat();
                                props.onRefresh();
                              }}
                            >
                              Stop
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
                          {props.activeTurn.text.trim()
                            ? `${props.activeTurn.text.trim().slice(0, 180)}…`
                            : `Processing ${props.activeTurn.origin} turn via ${props.activeTurn.runnerId}…`}
                        </div>
                      </div>
                    )}

                    {/* Blocked / Waiting in Needs Me */}
                    {props.needsMe.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <SectionLabel>Paused · Waiting on You ({props.needsMe.length})</SectionLabel>
                        {props.needsMe.map((item) => (
                          <div
                            key={item.id}
                            className="neev-card-quiet"
                            style={{
                              padding: "11px 14px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 13 }}>{item.title}</div>
                              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                                Waiting in Needs Me · {formatPastShort(item.createdAt)}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "4px 11px", fontSize: 11.5 }}
                              onClick={() => setTab("needs")}
                            >
                              Review →
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Recent Autonomous & Routine Runs */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <SectionLabel>Recent Routine Runs</SectionLabel>
                      {recentRoutineRuns.length > 0 ? (
                        recentRoutineRuns.map((run) => (
                          <div
                            key={run.id}
                            className="neev-card-quiet"
                            style={{
                              padding: "11px 14px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                                <span style={{ fontWeight: 700, fontSize: 13 }}>{run.title}</span>
                                <span className="neev-badge tabular">{run.kind}</span>
                              </div>
                              <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 2 }}>
                                {run.summary}
                              </div>
                            </div>
                            <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", flexShrink: 0 }}>
                              {formatPastShort(run.at)}
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="neev-card-quiet" style={{ padding: "18px 16px", textAlign: "center", fontSize: 12.5, color: "var(--ink-muted)" }}>
                          No background tasks running yet — assign one above or enable a Heartbeat in Automations.
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <input
                        autoFocus
                        className="neev-input"
                        style={{ flex: 1, minWidth: 200 }}
                        placeholder="Search infinite timeline, past decisions, files (SQLite FTS5)…"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        onClick={() => {
                          props.onNewChat();
                          props.onClose();
                        }}
                      >
                        + New Thread
                      </button>
                    </div>

                    {searchQuery.trim() ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <SectionLabel>Search Matches ({searchResults.length})</SectionLabel>
                        {searchResults.map((r) => (
                          <div key={r.id} className="neev-card-quiet" style={{ padding: "10px 12px" }}>
                            <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              {r.role} · {r.runnerId ?? "neev"} · {new Date(r.createdAt).toLocaleString()}
                            </div>
                            <div style={{ fontSize: 12.5, marginTop: 4, lineHeight: 1.45 }}>
                              {r.content.slice(0, 260)}
                            </div>
                          </div>
                        ))}
                        {searchResults.length === 0 && (
                          <div style={{ fontSize: 12.5, color: "var(--ink-muted)", padding: 12 }}>
                            No matches for &ldquo;{searchQuery}&rdquo;.
                          </div>
                        )}
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        <SectionLabel>Conversations &amp; Topic Chapters</SectionLabel>
                        <div className="agent-os-grid-2">
                          <button
                            type="button"
                            className={`agent-os-topic-card ${props.selectedTopicId === null ? "is-active" : ""}`}
                            onClick={() => {
                              props.onSelectTopic(null);
                              props.onClose();
                            }}
                          >
                            <div style={{ fontWeight: 700, fontSize: 13 }}>∞ Full Infinite Timeline</div>
                            <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
                              Continuous stream across all sessions
                            </div>
                          </button>

                          {props.topics.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              className={`agent-os-topic-card ${props.selectedTopicId === t.id ? "is-active" : ""}`}
                              onClick={() => {
                                props.onSelectTopic(t.id);
                                props.onClose();
                              }}
                            >
                              <div style={{ fontWeight: 700, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {t.title}
                              </div>
                              <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
                                {t.eventCount} messages
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ═══ PILLAR 3: AUTOMATIONS (SCHEDULES, HEARTBEATS & TRIGGERS) ═══ */}
            {tab === "automations" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div
                  className="neev-card-quiet"
                  style={{
                    padding: "11px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      Schedules, Heartbeats &amp; Triggers
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                      Your agent runs quietly in the background and only drops a card in Needs Me when your call is needed.
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`neev-btn ${props.config.autonomousPaused ? "neev-btn-accent" : ""}`}
                    onClick={async () => {
                      await api.setKillSwitch(!props.config.autonomousPaused);
                      setNotice(
                        props.config.autonomousPaused
                          ? "Resumed all background automations."
                          : "Paused all background automations (chat remains active).",
                      );
                      props.onRefresh();
                    }}
                  >
                    {props.config.autonomousPaused ? "▶ Resume All" : "⏸ Pause All"}
                  </button>
                </div>

                <AutonomyPanel
                  autonomy={props.autonomy}
                  autonomousPaused={props.config.autonomousPaused}
                  onDraftToChat={(prompt) => {
                    props.onDraftToChat(prompt);
                    props.onClose();
                  }}
                  onRefresh={props.onRefresh}
                />
              </div>
            )}

            {/* ═══ PILLAR 4: CONNECTORS & ACCESS (CLOUD APPS + FOLDERS + SAVED LOGINS) ═══ */}
            {tab === "connectors" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14.5 }}>Connectors &amp; Access</div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                      One place for every cloud app, local folder, and saved login {props.identity.name} can access.
                    </div>
                  </div>
                  <div className="segmented">
                    <button
                      type="button"
                      className={connectorsSubTab === "apps" ? "active" : ""}
                      onClick={() => setConnectorsSubTab("apps")}
                    >
                      Cloud Apps ({connectedMcpCount})
                    </button>
                    <button
                      type="button"
                      className={connectorsSubTab === "folders" ? "active" : ""}
                      onClick={() => setConnectorsSubTab("folders")}
                    >
                      Local Folders ({props.mounts.length + 1})
                    </button>
                    <button
                      type="button"
                      className={connectorsSubTab === "vault" ? "active" : ""}
                      onClick={() => setConnectorsSubTab("vault")}
                    >
                      Saved Logins ({vaultUnlocked ? "Unlocked" : "Locked"})
                    </button>
                  </div>
                </div>

                {connectorsSubTab === "apps" && (
                  <McpHubApp
                    mcp={props.mcp}
                    liveEvents={props.liveEvents}
                    toolCount={props.toolCount}
                    embedded
                    onDraftToChat={(prompt) => {
                      props.onDraftToChat(prompt);
                      props.onClose();
                    }}
                    onRefresh={props.onRefresh}
                  />
                )}

                {connectorsSubTab === "folders" && (
                  <FileDrawer
                    open
                    embedded
                    sidebarCollapsed={false}
                    roots={props.driveRoots}
                    mounts={props.mounts}
                    refreshSeq={props.filesRefreshSeq}
                    onClose={props.onClose}
                    onOpenFileInBrowser={(rootId, relPath) => {
                      props.onClose();
                      props.onOpenFileInBrowser(rootId, relPath);
                    }}
                    onAttachFileToChat={(entry) => {
                      props.onAttachFileToChat(entry);
                      props.onClose();
                    }}
                    onRefreshBootstrap={props.onRefresh}
                  />
                )}

                {connectorsSubTab === "vault" && (
                  <VaultDrawer
                    open
                    embedded
                    sidebarCollapsed={false}
                    vaultStatus={props.vaultStatus}
                    refreshSeq={props.vaultRefreshSeq}
                    onClose={props.onClose}
                    onRefreshBootstrap={props.onRefresh}
                  />
                )}
              </div>
            )}

            {/* ═══ PILLAR 5: AGENT (3D AVATAR, IDENTITY, MEMORY & BRAIN) ═══ */}
            {tab === "agent" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div className="segmented">
                    <button
                      type="button"
                      className={agentSubTab === "studio" ? "active" : ""}
                      onClick={() => setAgentSubTab("studio")}
                    >
                      3D Avatar &amp; Identity
                    </button>
                    <button
                      type="button"
                      className={agentSubTab === "memory" ? "active" : ""}
                      onClick={() => setAgentSubTab("memory")}
                    >
                      Memory &amp; Rules ({props.memories.length})
                    </button>
                    <button
                      type="button"
                      className={agentSubTab === "brain" ? "active" : ""}
                      onClick={() => setAgentSubTab("brain")}
                    >
                      Brain &amp; Safety
                    </button>
                  </div>
                  <span className="neev-badge tabular">
                    {props.spend.cliTurns} CLI turns ($0.00) · API ${props.spend.apiSpendUsd.toFixed(3)}
                  </span>
                </div>

                {agentSubTab === "studio" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div className="avatar-studio-grid">
                      <div className="neev-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                        <div style={{ position: "relative" }}>
                          <AgentAvatar3D
                            avatarId={props.avatarId}
                            state={previewState}
                            size={230}
                            shape="stage"
                            bust
                            live3d={companionBooted}
                            paused={phase !== "open"}
                            interactiveOrbit
                          />
                          <div
                            className="tabular"
                            style={{
                              position: "absolute",
                              bottom: 10,
                              left: "50%",
                              transform: "translateX(-50%)",
                              padding: "3px 10px",
                              borderRadius: 999,
                              background: "rgba(21, 20, 19, 0.56)",
                              backdropFilter: "blur(10px)",
                              color: "#F7F4EF",
                              fontSize: 10.5,
                              whiteSpace: "nowrap",
                              pointerEvents: "none",
                            }}
                          >
                            Drag to orbit 3D · Live blink &amp; gaze
                          </div>
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ fontWeight: 700, fontSize: 14 }}>{activePreset.name}</div>
                            <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>{activePreset.archetype}</div>
                          </div>
                          <div className="segmented" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", width: "100%" }}>
                            {(["idle", "working", "listening", "away"] as AgentPresenceState[]).map((st) => (
                              <button
                                key={st}
                                type="button"
                                className={previewState === st ? "active" : ""}
                                onClick={() => setPreviewState(st)}
                                style={{ textTransform: "capitalize", padding: "4px 4px", fontSize: 11, textAlign: "center" }}
                              >
                                {st}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <SectionLabel>Choose 3D Companion Avatar</SectionLabel>
                        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                          {AGENT_AVATARS.map((av) => {
                            const selected = av.id === props.avatarId;
                            return (
                              <button
                                key={av.id}
                                type="button"
                                className={`avatar-pick-card ${selected ? "is-selected" : ""}`}
                                onClick={() => props.onSelectAvatar(av.id)}
                              >
                                <AgentAvatar3D avatarId={av.id} size={38} live3d={false} />
                                <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <span style={{ fontWeight: 700, fontSize: 13 }}>{av.name}</span>
                                    <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                      {av.archetype}
                                    </span>
                                  </div>
                                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 1 }}>
                                    {av.tagline}
                                  </div>
                                </div>
                                {selected && (
                                  <span className="neev-badge" style={{ color: "var(--agent-accent)" }}>
                                    Active
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {/* Name, Role, Soft Pigment & Personality */}
                    <div className="neev-card-quiet" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                        <div>
                          <SectionLabel>Agent Name</SectionLabel>
                          <input
                            className="neev-input"
                            value={draft.name}
                            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                          />
                        </div>
                        <div>
                          <SectionLabel>Role Title</SectionLabel>
                          <input
                            className="neev-input"
                            value={draft.roleTitle}
                            onChange={(e) => setDraft({ ...draft, roleTitle: e.target.value })}
                          />
                        </div>
                      </div>

                      <div>
                        <SectionLabel>Accent Color</SectionLabel>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {PIGMENT_OPTIONS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => setDraft({ ...draft, pigment: p.id as PigmentId })}
                              className={`neev-btn ${draft.pigment === p.id ? "neev-btn-accent" : ""}`}
                              style={{ padding: "4px 11px", fontSize: 11.5 }}
                            >
                              <span style={{ width: 8, height: 8, borderRadius: 999, background: p.hex }} />
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                          <SectionLabel>Personality &amp; Instructions</SectionLabel>
                          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                            {PERSONA_PRESETS.map((p) => (
                              <button
                                key={p.label}
                                type="button"
                                className="micro-action-btn"
                                style={{ border: "1px solid var(--border-subtle)", padding: "2px 8px", borderRadius: 999 }}
                                onClick={() => setDraft({ ...draft, personaMarkdown: p.text })}
                              >
                                {p.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <textarea
                          className="neev-textarea"
                          rows={3}
                          value={draft.personaMarkdown}
                          onChange={(e) => setDraft({ ...draft, personaMarkdown: e.target.value })}
                        />
                      </div>

                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button type="button" className="neev-btn neev-btn-accent" disabled={saving} onClick={() => void saveIdentity()}>
                          {saving ? "Saving…" : "Save Identity"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {agentSubTab === "memory" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div className="neev-card-quiet" style={{ padding: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <SectionLabel>Memory Consolidation</SectionLabel>
                        <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                          Distills your preferences and rules into ~/neev/MEMORY.md cleanly.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        onClick={async () => {
                          const res = await api.runSleep();
                          setNotice(res.run.notes);
                          props.onRefresh();
                        }}
                      >
                        Consolidate Now
                      </button>
                    </div>

                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        className="neev-input"
                        placeholder="Add something your agent should always remember…"
                        value={memText}
                        onChange={(e) => setMemText(e.target.value)}
                      />
                      <select
                        className="neev-select"
                        style={{ width: 130 }}
                        value={memPerm}
                        onChange={(e) => setMemPerm(e.target.value as MemoryPermanence)}
                      >
                        <option value="immutable">Always ∞</option>
                        <option value="long">Long</option>
                        <option value="medium">Medium</option>
                        <option value="short">Short</option>
                      </select>
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        onClick={async () => {
                          if (!memText.trim()) return;
                          await api.addMemory(memText.trim(), memPerm);
                          setMemText("");
                          setNotice("Saved memory.");
                          props.onRefresh();
                        }}
                      >
                        Save
                      </button>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
                      {props.memories.map((m) => (
                        <div
                          key={m.id}
                          className="neev-card-quiet"
                          style={{ padding: "8px 12px", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{m.content}</div>
                            <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
                              [{m.permanence}] · {m.category}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="micro-action-btn"
                            onClick={async () => {
                              await api.deleteMemory(m.id);
                              props.onRefresh();
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>

                    <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                      <SectionLabel>Rules &amp; Forget Topic</SectionLabel>
                      <div style={{ display: "flex", gap: 6 }}>
                        <select className="neev-select" style={{ width: 120 }} value={khTarget} onChange={(e) => setKhTarget(e.target.value)}>
                          <option value="rules">rules.md</option>
                          <option value="pitfalls">pitfalls.md</option>
                          <option value="apis">apis.md</option>
                          <option value="playbook">playbook.md</option>
                        </select>
                        <input
                          className="neev-input"
                          placeholder="Add an Always / Never rule…"
                          value={khText}
                          onChange={(e) => setKhText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="neev-btn"
                          onClick={async () => {
                            if (!khText.trim()) return;
                            await api.addKnowHow(khTarget, khText.trim());
                            setKhText("");
                            setNotice(`Added lesson to knowhow/${khTarget}.md.`);
                            props.onRefresh();
                          }}
                        >
                          Add
                        </button>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          className="neev-input"
                          placeholder="Forget everything about keyword…"
                          value={purgeWord}
                          onChange={(e) => setPurgeWord(e.target.value)}
                        />
                        <button
                          type="button"
                          className="neev-btn neev-btn-danger"
                          onClick={async () => {
                            if (!purgeWord.trim()) return;
                            const res = await api.purgeMemory(purgeWord.trim());
                            setPurgeWord("");
                            setNotice(`Purged ${res.memoriesDeleted} memories & ${res.eventsDeleted} events.`);
                            props.onRefresh();
                          }}
                        >
                          Forget
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {agentSubTab === "brain" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <SectionLabel>AI Brain Runners &amp; Models</SectionLabel>
                      <button type="button" className="neev-btn" disabled={doctorBusy} onClick={() => void triggerDoctor()}>
                        {doctorBusy ? "Checking…" : "Run Doctor"}
                      </button>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {props.runners.map((r) => {
                        const active = props.config.activeRunner === r.id;
                        const tone = !r.installed ? "muted" : r.authenticated ? "emerald" : "turmeric";
                        return (
                          <div
                            key={r.id}
                            className="neev-card-quiet"
                            style={{
                              padding: "10px 12px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                              borderColor: active ? "var(--agent-accent)" : undefined,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12.5 }}>
                                <StatusDot tone={tone} />
                                <span>{r.label}</span>
                                <span className="neev-badge tabular">{r.billingKind.toUpperCase()}</span>
                              </div>
                              <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
                                {r.installed ? `${r.version ?? "ok"} · ${r.latencyMs ?? 0}ms` : r.error}
                              </div>
                            </div>
                            <button
                              type="button"
                              className={`neev-btn ${active ? "neev-btn-accent" : ""}`}
                              onClick={() => void selectRunner(r.id)}
                            >
                              {active ? "Active" : "Use"}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {(() => {
                      const activeRunnerInfo = props.runners.find((r) => r.id === props.config.activeRunner);
                      if (!activeRunnerInfo || activeRunnerInfo.models.length === 0) return null;
                      return (
                        <div>
                          <SectionLabel>Models for {activeRunnerInfo.label}</SectionLabel>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {activeRunnerInfo.models.slice(0, 12).map((m) => {
                              const selected = props.config.activeModel === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  className={`neev-btn ${selected ? "neev-btn-accent" : "neev-btn-ghost"}`}
                                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                                  onClick={async () => {
                                    await api.updateConfig({ activeRunner: activeRunnerInfo.id, activeModel: m.id });
                                    props.onRefresh();
                                  }}
                                >
                                  {m.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="neev-card-quiet" style={{ padding: 14 }}>
                      <SectionLabel>Today&apos;s Usage ({props.spend.date})</SectionLabel>
                      <div className="tabular" style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>
                        {props.spend.cliTurns} CLI turns ($0.00) · {props.spend.apiTurns} API turns ($
                        {props.spend.apiSpendUsd.toFixed(4)} / ${props.spend.dailyCapUsd.toFixed(2)} cap)
                      </div>
                      <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 4 }}>
                        Node: {props.node.label} · {props.safeMode ? "Safe Mode On" : "Standard Mode"}
                      </div>
                    </div>

                    <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 12 }}>
                      <SectionLabel>Write-Only API Key Vault (mode 0600)</SectionLabel>
                      <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                        <select className="neev-select" style={{ width: 195 }} value={keyName} onChange={(e) => setKeyName(e.target.value)}>
                          <option value="OPENROUTER_API_KEY">OPENROUTER_API_KEY</option>
                          <option value="ANTHROPIC_API_KEY">ANTHROPIC_API_KEY</option>
                          <option value="OPENAI_API_KEY">OPENAI_API_KEY</option>
                        </select>
                        <input
                          className="neev-input"
                          style={{ flex: 1, minWidth: 160 }}
                          type="password"
                          placeholder="Paste API key (write-only)…"
                          value={keyInput}
                          onChange={(e) => setKeyInput(e.target.value)}
                        />
                        <button type="button" className="neev-btn neev-btn-accent" onClick={() => void saveKey()}>
                          Save Key
                        </button>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {props.credentials.map((c) => (
                          <span key={c.key} className="neev-badge tabular">
                            <StatusDot tone={c.configured ? "emerald" : "muted"} />
                            {c.key}: {c.configured ? `${c.hint} (${c.source})` : "unset"}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
