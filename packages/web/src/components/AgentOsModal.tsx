import React, { useEffect, useRef, useState } from "react";
import type {
  ActiveTurnState,
  AgentIdentity,
  AgentTask,
  AutonomySnapshot,
  DailySpendSummary,
  DecisionModelStatus,
  DriveFileEntry,
  FolderMount,
  LiveConnectorEvent,
  McpStatusSnapshot,
  MemoryEpisode,
  MemoryFact,
  MemoryOverviewSnapshot,
  NeedsMeItem,
  NeevConfig,
  NodeDescriptor,
  RunnerHealth,
  RunnerId,
  ScheduleRule,
  VaultStatus,
  VoiceEngineStatus,
} from "@neev/core";
import { api, type CredentialStatus, type DriveRootPayload, type EngineStatus } from "../api.ts";
import { AGENT_AVATARS, type AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D, warmAllAvatarSnapshots, type AgentPresenceState } from "./AgentAvatar3D.tsx";
import { AutonomyPanel } from "./AutonomyPanel.tsx";
import { FileDrawer } from "./FileDrawer.tsx";
import { McpHubApp } from "./apps/McpHubApp.tsx";
import { VaultDrawer } from "./VaultDrawer.tsx";

/** Decluttered 4-tab Agent page matching the approved prototype. */
export type AgentOsTab = "now" | "schedules" | "connections" | "tony";

export interface AgentOsModalProps {
  open: boolean;
  initialTab: AgentOsTab;
  avatarId: AgentAvatarId;
  onSelectAvatar: (id: AgentAvatarId) => void;
  presenceState: AgentPresenceState;
  activeTurn: ActiveTurnState | null;
  agentTasks: AgentTask[];
  engine?: EngineStatus;
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  spend: DailySpendSummary;
  credentials: CredentialStatus[];
  node: NodeDescriptor;
  memories: MemoryFact[];
  episodes?: MemoryEpisode[];
  memoryOverview?: MemoryOverviewSnapshot;
  mcp: McpStatusSnapshot;
  autonomy: AutonomySnapshot;
  liveEvents: LiveConnectorEvent[];
  toolCount: number;
  safeMode: boolean;
  needsMe: NeedsMeItem[];
  driveRoots: DriveRootPayload[];
  mounts: FolderMount[];
  filesRefreshSeq: number;
  vaultStatus?: VaultStatus;
  vaultRefreshSeq: number;
  voiceStatus?: VoiceEngineStatus;
  decisionModel?: DecisionModelStatus;
  onOpenFileInBrowser: (rootId: string, relPath: string) => void;
  onAttachFileToChat: (entry: DriveFileEntry) => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onOpenSearch: () => void;
  onOpenTvashter: () => void;
  tvashterStarting: boolean;
  onDraftToChat: (prompt: string) => void;
  onToggleTheme: () => void;
  onClose: () => void;
  onRefresh: () => void;
}

const PERSONA_OPTIONS = [
  {
    id: "warm",
    label: "Warm & concise",
    text: "Calm, warm, and direct personal AI companion. Keep answers concise, surface only what matters, and ask before any irreversible external action.",
  },
  {
    id: "tech",
    label: "Direct technical",
    text: "Senior systems & AI engineering partner. Prioritize exact verification, clean architecture, minimal fluff, and crisp trade-offs.",
  },
  {
    id: "cofounder",
    label: "Proactive co-founder",
    text: "Proactive executive partner. Monitor routines quietly, flag high-leverage opportunities in Needs Me, and prepare drafts ready for 1-click approval.",
  },
];

function formatNextRun(ts: number | null): string {
  if (!ts) return "Not scheduled";
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `Today ${time}`;
  const tmrw = new Date(now);
  tmrw.setDate(now.getDate() + 1);
  const isTmrw =
    d.getFullYear() === tmrw.getFullYear() &&
    d.getMonth() === tmrw.getMonth() &&
    d.getDate() === tmrw.getDate();
  if (isTmrw) return `Tomorrow ${time}`;
  return `${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

function formatPastShort(ts: number | null): string {
  if (!ts) return "just now";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

function classifyNeed(item: NeedsMeItem): { icon: string; label: string } {
  const s = `${item.title} ${item.impact ?? ""}`.toLowerCase();
  if (/sign in|login|cookie|captcha|session|oauth|auth/.test(s)) return { icon: "🔑", label: "Sign in" };
  if (/question|\?|clarif|travel|prefer/.test(s)) return { icon: "💬", label: "Question" };
  if (item.category === "money_commitment") return { icon: "💳", label: "Confirm" };
  if (item.category === "proactive_move") return { icon: "✨", label: "Review" };
  return { icon: "✉️", label: "Approve" };
}

async function scheduleApi(path: string, method: "POST" | "PATCH", body: Record<string, unknown>) {
  const res = await fetch(`/api/autonomy${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return res.json();
}

export function AgentOsModal(props: AgentOsModalProps) {
  const [mounted, setMounted] = useState(props.open);
  const [phase, setPhase] = useState<"entering" | "open" | "closing">(props.open ? "open" : "entering");
  const [companionBooted, setCompanionBooted] = useState(false);
  const mountedRef = useRef(props.open);

  const [tab, setTab] = useState<AgentOsTab>(props.initialTab);
  const [notice, setNotice] = useState<string | null>(null);

  // Schedules tab state
  const [schedInput, setSchedInput] = useState("");
  const [schedPreview, setSchedPreview] = useState<{ cronExpr: string; description: string; nextRunAt: number | null } | null>(null);
  const [schedBusy, setSchedBusy] = useState(false);
  const [showAdvancedAuto, setShowAdvancedAuto] = useState(false);

  // Connections tab disclosures
  const [showAllApps, setShowAllApps] = useState(false);
  const [showFolders, setShowFolders] = useState(false);
  const [showVault, setShowVault] = useState(false);

  // Tony tab state
  const [nameDraft, setNameDraft] = useState(props.identity.name);
  const [personaDraft, setPersonaDraft] = useState(props.identity.personaMarkdown);
  const [savingId, setSavingId] = useState(false);
  const [memInput, setMemInput] = useState("");
  const [memCategory, setMemCategory] = useState<"preference" | "constraint" | "project" | "fact">("preference");
  const [memFilter, setMemFilter] = useState<"all" | "rules" | "projects" | "episodes">("all");
  const [memSearch, setMemSearch] = useState("");
  const [consolidating, setConsolidating] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [showCheckpoint, setShowCheckpoint] = useState(false);
  const [enablingVectors, setEnablingVectors] = useState(false);
  const [testingDecision, setTestingDecision] = useState(false);
  const [apiKeyDraftName, setApiKeyDraftName] = useState("GEMINI_API_KEY");
  const [apiKeyDraftVal, setApiKeyDraftVal] = useState("");
  const [showAdvancedBrain, setShowAdvancedBrain] = useState(false);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [keyName, setKeyName] = useState("OPENROUTER_API_KEY");
  const [keyInput, setKeyInput] = useState("");

  // Predictable 3-phase GPU lifecycle (420ms open / 360ms close, zero WebGL teardown mid-flight)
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
          raf2 = requestAnimationFrame(() => setPhase("open"));
        });
      } else {
        raf1 = requestAnimationFrame(() => setPhase("open"));
      }

      const bootTimer = window.setTimeout(() => setCompanionBooted(true), 450);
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
      setNameDraft(props.identity.name);
      setPersonaDraft(props.identity.personaMarkdown);
      setNotice(null);
    }
  }, [props.open, props.initialTab, props.identity.name, props.identity.personaMarkdown]);

  useEffect(() => {
    if (mounted && tab === "tony") {
      void warmAllAvatarSnapshots();
    }
  }, [mounted, tab]);

  // Debounced natural-language schedule parser preview
  useEffect(() => {
    const raw = schedInput.trim();
    if (!props.open || tab !== "schedules" || raw.length < 4) {
      setSchedPreview(null);
      return;
    }
    const t = window.setTimeout(() => {
      void api
        .parseSchedule(raw)
        .then((res) => {
          if (res.ok) setSchedPreview({ cronExpr: res.cronExpr, description: res.description, nextRunAt: res.nextRunAt });
        })
        .catch(() => setSchedPreview(null));
    }, 260);
    return () => window.clearTimeout(t);
  }, [props.open, tab, schedInput]);

  if (!mounted) return null;

  const runningTasks = props.agentTasks.filter((t) => t.status === "running");
  const queuedTasks = props.agentTasks.filter((t) => t.status === "queued");
  const doneTasks = props.agentTasks.filter((t) => t.status === "done" || t.status === "failed").slice(0, 8);
  const maxParallel = props.engine?.maxParallel ?? props.config.maxParallelTasks ?? 3;
  const openCount = props.needsMe.length + runningTasks.length + queuedTasks.length;
  const enabledSchedules = props.autonomy.schedules.filter((s) => s.enabled).length;
  const connectedApps = props.mcp.upstreamServers.filter((u) => u.connected).length;
  const vaultUnlocked = Boolean(props.vaultStatus?.unlocked);

  // Ordered subscription CLI providers (fall back order 1 -> 2 -> 3)
  const defaultOrder: RunnerId[] = ["agy", "claude", "codex"];
  const rawOrder = props.config.providerFallbackOrder?.length
    ? props.config.providerFallbackOrder
    : defaultOrder;
  const orderedProviderIds: RunnerId[] = [
    ...rawOrder.filter((id) => defaultOrder.includes(id)),
    ...defaultOrder.filter((id) => !rawOrder.includes(id)),
  ];

  const runnerMap = new Map<RunnerId, RunnerHealth>(props.runners.map((r) => [r.id, r]));
  const installedProviders = orderedProviderIds
    .map((id) => runnerMap.get(id))
    .filter((r): r is RunnerHealth => Boolean(r && r.installed));

  const tabs: { id: AgentOsTab; label: string; meta?: string | number; hot?: boolean }[] = [
    { id: "now", label: "Now", meta: openCount > 0 ? openCount : undefined, hot: props.needsMe.length > 0 },
    { id: "schedules", label: "Schedules", meta: enabledSchedules },
    { id: "connections", label: "Connections", meta: connectedApps },
    { id: "tony", label: props.identity.name },
  ];

  async function flash(msg: string) {
    setNotice(msg);
    props.onRefresh();
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    const raw = schedInput.trim();
    if (!raw || schedBusy) return;
    setSchedBusy(true);
    try {
      const title = raw.length > 46 ? `${raw.slice(0, 45)}…` : raw;
      await api.createScheduleNl({
        name: title.charAt(0).toUpperCase() + title.slice(1),
        prompt: raw,
        when: raw,
        enabled: true,
      });
      setSchedInput("");
      setSchedPreview(null);
      await flash(`Created schedule "${title}".`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSchedBusy(false);
    }
  }

  async function moveFallback(id: RunnerId, dir: -1 | 1) {
    const idx = orderedProviderIds.indexOf(id);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= orderedProviderIds.length) return;
    const copy = [...orderedProviderIds];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item!);
    await api.updateConfig({ providerFallbackOrder: copy });
    props.onRefresh();
  }

  async function handleSaveIdentity() {
    if (!nameDraft.trim() || savingId) return;
    setSavingId(true);
    try {
      await api.updateIdentity({
        ...props.identity,
        name: nameDraft.trim(),
        personaMarkdown: personaDraft,
      });
      await flash("Saved companion settings.");
    } finally {
      setSavingId(false);
    }
  }

  const headerStatusText =
    props.needsMe.length > 0
      ? `${props.needsMe.length} needs you`
      : runningTasks.length > 0
        ? `${runningTasks.length} task${runningTasks.length > 1 ? "s" : ""} running`
        : "All clear";

  const headerStatusColor =
    props.needsMe.length > 0
      ? "var(--pigment-vermilion)"
      : runningTasks.length > 0
        ? "var(--agent-accent)"
        : "var(--pigment-emerald)";

  const selectedPersonaId =
    PERSONA_OPTIONS.find((p) => p.text.trim() === personaDraft.trim())?.id ?? "custom";

  return (
    <div
      className={`agent-os-layer ${phase === "open" ? "is-open" : ""} ${phase === "closing" ? "is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${props.identity.name} Agent Page`}
    >
      <div className="agent-os-scrim" onClick={props.onClose} />
      <div className={`agent-os-iris-wave ${phase === "open" ? "is-running" : ""}`} aria-hidden="true" />

      <div className="agent-os-sheet" style={{ maxWidth: 920 }} onClick={(e) => e.stopPropagation()}>
        {/* ─── HEADER ─── */}
        <div className="agent-os-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <AgentAvatar3D
              avatarId={props.avatarId}
              state={props.presenceState}
              size={36}
              live3d={companionBooted && tab !== "tony"}
              paused={phase !== "open" || tab === "tony"}
            />
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 15.5, letterSpacing: "-0.015em" }}>
                  {props.identity.name}
                </span>
                <span className="neev-badge tabular" style={{ color: headerStatusColor }}>
                  {headerStatusText}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1 }}>
                Esc or click outside to return to chat
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 10px", fontSize: 11.5 }}
              disabled={props.tvashterStarting}
              onClick={() => {
                props.onClose();
                props.onOpenTvashter();
              }}
            >
              🧊 {props.tvashterStarting ? "Starting…" : "3D Studio"}
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 10px", fontSize: 11.5 }}
              onClick={props.onToggleTheme}
            >
              {props.config.theme === "limestone" ? "☾ Basalt" : "☀ Limestone"}
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 12px", fontSize: 11.5 }}
              onClick={props.onClose}
            >
              ✕ Close
            </button>
          </div>
        </div>

        {/* ─── 4 CLEAN TOP TABS ─── */}
        <nav className="agent-os-top-tabs" aria-label="Agent Page Sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`agent-os-top-tab ${tab === t.id ? "is-active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              <span>{t.label}</span>
              {t.meta !== undefined && (
                <span className={`agent-os-top-tab-meta tabular ${t.hot ? "is-hot" : ""}`}>
                  {t.meta}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* ─── BODY ─── */}
        <div className="agent-os-content-wide">
          <div key={tab} className="agent-os-tab-pane os-col">
            {notice && (
              <div className="neev-card-quiet" style={{ padding: "9px 13px", fontSize: 12, fontWeight: 600, color: "var(--agent-accent)" }}>
                {notice}
              </div>
            )}

            {/* ═══ 1. NOW ═══ */}
            {tab === "now" && (
              <>
                {props.needsMe.length > 0 && (
                  <section className="os-section">
                    <h3 className="os-section-title">Needs you</h3>
                    {props.needsMe.map((item) => {
                      const c = classifyNeed(item);
                      return (
                        <div key={item.id} className="os-card" style={{ borderLeft: "3px solid var(--pigment-vermilion)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--pigment-vermilion)" }}>
                              {c.icon} {c.label}
                            </div>
                            <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 2 }}>{item.title}</div>
                            <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                              {item.impact || item.recommendation || "Waiting on your call"} · {formatPastShort(item.createdAt)}
                            </div>
                          </div>
                          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "5px 11px", fontSize: 11.5 }}
                              onClick={async () => {
                                if (item.rightTarget && /sign in|login|stage|inspect|review/i.test(item.primaryLabel || item.title)) {
                                  props.onClose();
                                  props.onOpenRightTarget(item.rightTarget);
                                  return;
                                }
                                await api.needsMeDecide(item.id, "approve");
                                await flash(`Approved "${item.title}".`);
                              }}
                            >
                              {item.primaryLabel || "Approve"}
                            </button>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "5px 10px", fontSize: 11.5 }}
                              onClick={async () => {
                                await api.needsMeDecide(item.id, item.source === "custom" ? "snooze" : "decline");
                                props.onRefresh();
                              }}
                            >
                              {item.source === "custom" ? "Snooze" : item.secondaryLabel || "Decline"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </section>
                )}

                <section className="os-section">
                  <h3 className="os-section-title">
                    Running · {runningTasks.length} of {maxParallel} slots
                  </h3>
                  {runningTasks.length === 0 ? (
                    <div className="neev-card-quiet" style={{ padding: "22px 16px", textAlign: "center", fontSize: 12.5, color: "var(--ink-muted)" }}>
                      Nothing running. Send {props.identity.name} a message and long work becomes a task automatically.
                    </div>
                  ) : (
                    runningTasks.map((t) => {
                      const pct = typeof t.progressPct === "number" ? Math.max(8, Math.min(98, Math.round(t.progressPct))) : 42;
                      return (
                        <div key={t.id} className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                #{t.number} · {t.title}
                              </div>
                              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                                {t.lastProgress || "Working…"}
                                {t.pendingNotes > 0 ? ` · ${t.pendingNotes} note${t.pendingNotes > 1 ? "s" : ""} added` : ""}
                              </div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                              <select
                                className="neev-select"
                                style={{ width: "auto", padding: "3px 8px", fontSize: 11.5 }}
                                value={t.providerId}
                                onChange={async (e) => {
                                  await api.updateAgentTask(t.id, { providerId: e.target.value as RunnerId });
                                  await flash(`Task #${t.number} switched to ${e.target.value}.`);
                                }}
                                title="Override provider for this task"
                              >
                                {orderedProviderIds.map((pid) => {
                                  const r = runnerMap.get(pid);
                                  return (
                                    <option key={pid} value={pid} disabled={!r?.installed && pid !== t.providerId}>
                                      {pid}
                                    </option>
                                  );
                                })}
                              </select>
                              <button
                                type="button"
                                className="neev-btn"
                                style={{ padding: "4px 10px", fontSize: 11.5 }}
                                onClick={async () => {
                                  await api.cancelAgentTask(t.id);
                                  props.onRefresh();
                                }}
                              >
                                Stop
                              </button>
                            </div>
                          </div>
                          <div className="async-bar is-live">
                            <i style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })
                  )}
                </section>

                {queuedTasks.length > 0 && (
                  <section className="os-section">
                    <h3 className="os-section-title">Queued · {queuedTasks.length}</h3>
                    {queuedTasks.map((t) => (
                      <div key={t.id} className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            #{t.number} · {t.title}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                            Queued — starts automatically when a slot frees
                          </div>
                        </div>
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={async () => {
                            await api.cancelAgentTask(t.id);
                            props.onRefresh();
                          }}
                        >
                          Stop
                        </button>
                      </div>
                    ))}
                  </section>
                )}

                {doneTasks.length > 0 && (
                  <section className="os-section">
                    <h3 className="os-section-title">Recently finished</h3>
                    <div style={{ display: "flex", flexDirection: "column" }}>
                      {doneTasks.map((t) => (
                        <div
                          key={t.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            padding: "8px 4px",
                            borderBottom: "1px solid var(--border-subtle)",
                            fontSize: 12.5,
                          }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            <span style={{ color: t.status === "done" ? "var(--pigment-emerald)" : "var(--pigment-vermilion)", marginRight: 6 }}>
                              {t.status === "done" ? "✓" : "✕"}
                            </span>
                            #{t.number} · {t.title}
                          </span>
                          <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", flexShrink: 0 }}>
                            {t.providerId} · {formatPastShort(t.finishedAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                <div style={{ textAlign: "center", fontSize: 12, color: "var(--ink-muted)", paddingTop: 6 }}>
                  Looking for an old conversation?{" "}
                  <button
                    type="button"
                    className="micro-action-btn tabular"
                    style={{ border: "1px solid var(--border-subtle)", padding: "2px 8px", borderRadius: 999, fontWeight: 600 }}
                    onClick={() => {
                      props.onClose();
                      props.onOpenSearch();
                    }}
                  >
                    ⌘K Search everything
                  </button>
                </div>
              </>
            )}

            {/* ═══ 2. SCHEDULES ═══ */}
            {tab === "schedules" && (
              <>
                <form className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }} onSubmit={(e) => void handleCreateSchedule(e)}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>New schedule — just describe it</div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="neev-input"
                      style={{ flex: 1 }}
                      placeholder='e.g. "check GitHub PRs every 4 hours" or "brief me every weekday at 8:30"'
                      value={schedInput}
                      onChange={(e) => setSchedInput(e.target.value)}
                    />
                    <button type="submit" className="neev-btn neev-btn-accent" disabled={schedBusy || !schedInput.trim()}>
                      {schedBusy ? "Saving…" : "Create"}
                    </button>
                  </div>
                  <div style={{ fontSize: 11.5, color: schedPreview ? "var(--pigment-emerald)" : "var(--ink-muted)" }}>
                    {schedPreview
                      ? `${schedPreview.description} · Next: ${formatNextRun(schedPreview.nextRunAt)} (${schedPreview.cronExpr})`
                      : `${props.identity.name} shows the next run time before saving. Each run becomes a task.`}
                  </div>
                </form>

                <section className="os-section">
                  <h3 className="os-section-title">All schedules</h3>
                  {props.autonomy.schedules.length === 0 ? (
                    <div className="neev-card-quiet" style={{ padding: "18px 16px", textAlign: "center", fontSize: 12.5, color: "var(--ink-muted)" }}>
                      No schedules yet. Describe one above or ask {props.identity.name} in chat.
                    </div>
                  ) : (
                    props.autonomy.schedules.map((s: ScheduleRule) => {
                      const isAgent = s.createdBy === "agent";
                      return (
                        <div key={s.id} className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 13.5, fontWeight: 600 }}>{s.name}</span>
                              <span
                                className="neev-badge"
                                style={isAgent ? { color: "var(--agent-accent)" } : { color: "var(--ink-muted)" }}
                              >
                                {isAgent ? `✦ by ${props.identity.name}` : "by you"}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 2 }}>
                              {s.description || s.cronExpr}
                            </div>
                            <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                              {s.enabled && !props.config.autonomousPaused ? `Next: ${formatNextRun(s.nextRunAt)}` : "Paused"}
                              {s.lastNote ? ` · ${s.lastNote}` : ""}
                            </div>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              onClick={async () => {
                                await scheduleApi(`/schedules/${encodeURIComponent(s.id)}/run`, "POST", { force: true });
                                await flash(`Queued "${s.name}" to run as a task.`);
                              }}
                            >
                              Run now
                            </button>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={s.enabled}
                              className={`os-switch ${s.enabled ? "is-on" : ""}`}
                              onClick={async () => {
                                await scheduleApi(`/schedules/${encodeURIComponent(s.id)}`, "PATCH", { enabled: !s.enabled });
                                props.onRefresh();
                              }}
                              title={s.enabled ? "Pause schedule" : "Enable schedule"}
                            >
                              <i />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </section>

                <div style={{ textAlign: "center" }}>
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{ fontSize: 12, color: "var(--agent-accent)", fontWeight: 600 }}
                    onClick={() => setShowAdvancedAuto((v) => !v)}
                  >
                    {showAdvancedAuto ? "Hide heartbeat & event triggers ↑" : "Heartbeat interval & event triggers →"}
                  </button>
                </div>

                {showAdvancedAuto && (
                  <AutonomyPanel
                    autonomy={props.autonomy}
                    autonomousPaused={props.config.autonomousPaused}
                    onDraftToChat={(prompt) => {
                      props.onDraftToChat(prompt);
                      props.onClose();
                    }}
                    onRefresh={props.onRefresh}
                  />
                )}
              </>
            )}

            {/* ═══ 3. CONNECTIONS ═══ */}
            {tab === "connections" && (
              <>
                <section className="os-section">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h3 className="os-section-title">Apps</h3>
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ fontSize: 11.5, color: "var(--agent-accent)", fontWeight: 600 }}
                      onClick={() => setShowAllApps((v) => !v)}
                    >
                      {showAllApps ? "Compact view" : "Manage all / custom MCP →"}
                    </button>
                  </div>

                  {showAllApps ? (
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
                  ) : (
                    <div className="agent-os-grid-2">
                      {props.mcp.upstreamServers.length === 0 ? (
                        <div className="neev-card-quiet" style={{ padding: 14, fontSize: 12.5, color: "var(--ink-muted)", gridColumn: "1 / -1" }}>
                          No apps connected yet. Click &ldquo;Manage all / custom MCP →&rdquo; to connect Gmail, Calendar, GitHub, Notion, and more.
                        </div>
                      ) : (
                        props.mcp.upstreamServers.map((u) => (
                          <div key={u.id} className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {u.name}
                              </div>
                              <div style={{ fontSize: 11, color: u.connected ? "var(--pigment-emerald)" : "var(--ink-muted)", marginTop: 2 }}>
                                {u.connected ? `Connected · ${u.toolCount} tools` : "Not connected"}
                              </div>
                            </div>
                            <button
                              type="button"
                              className={`neev-btn ${u.connected ? "" : "neev-btn-accent"}`}
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              onClick={() => setShowAllApps(true)}
                            >
                              {u.connected ? "Manage" : "Connect"}
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>

                <section className="os-section">
                  <h3 className="os-section-title">Folders</h3>
                  <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ fontSize: 13 }}>
                      📁 ~/neev/workspace{" "}
                      <span style={{ color: "var(--ink-muted)", fontSize: 12 }}>
                        · {props.mounts.length} mounted folder{props.mounts.length === 1 ? "" : "s"}
                      </span>
                    </span>
                    <button type="button" className="neev-btn" style={{ padding: "4px 10px", fontSize: 11.5 }} onClick={() => setShowFolders((v) => !v)}>
                      {showFolders ? "Done" : "+ Manage folders"}
                    </button>
                  </div>
                  {showFolders && (
                    <FileDrawer
                      open
                      embedded
                      sidebarCollapsed={false}
                      roots={props.driveRoots}
                      mounts={props.mounts}
                      refreshSeq={props.filesRefreshSeq}
                      onClose={() => setShowFolders(false)}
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
                </section>

                <section className="os-section">
                  <h3 className="os-section-title">Saved logins</h3>
                  <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ fontSize: 13 }}>
                      🔐 {vaultUnlocked ? "Vault unlocked" : "Vault locked"}{" "}
                      <span style={{ color: "var(--ink-muted)", fontSize: 12 }}>
                        · {props.identity.name} never sees passwords
                      </span>
                    </span>
                    <button type="button" className="neev-btn" style={{ padding: "4px 10px", fontSize: 11.5 }} onClick={() => setShowVault((v) => !v)}>
                      {showVault ? "Done" : "Manage"}
                    </button>
                  </div>
                  {showVault && (
                    <VaultDrawer
                      open
                      embedded
                      sidebarCollapsed={false}
                      vaultStatus={props.vaultStatus}
                      refreshSeq={props.vaultRefreshSeq}
                      onClose={() => setShowVault(false)}
                      onRefreshBootstrap={props.onRefresh}
                    />
                  )}
                </section>
              </>
            )}

            {/* ═══ 4. TONY (AVATAR · BRAIN · MEMORY · SAFETY) ═══ */}
            {tab === "tony" && (
              <>
                <div className="os-card" style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <AgentAvatar3D
                    avatarId={props.avatarId}
                    state={props.presenceState}
                    size={88}
                    shape="stage"
                    bust
                    live3d={companionBooted}
                    paused={phase !== "open"}
                    interactiveOrbit
                  />
                  <div style={{ flex: 1, minWidth: 220, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        className="neev-input"
                        style={{ flex: 1, fontWeight: 700, fontSize: 14 }}
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        style={{ padding: "5px 12px", fontSize: 11.5 }}
                        disabled={savingId}
                        onClick={() => void handleSaveIdentity()}
                      >
                        {savingId ? "Saving…" : "Save"}
                      </button>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {AGENT_AVATARS.map((av) => {
                        const active = av.id === props.avatarId;
                        return (
                          <button
                            key={av.id}
                            type="button"
                            className={`neev-badge ${active ? "is-active" : ""}`}
                            style={{
                              cursor: "pointer",
                              color: active ? "var(--agent-accent)" : "var(--ink-secondary)",
                              border: active ? "1px solid var(--agent-accent)" : "1px solid transparent",
                            }}
                            onClick={() => props.onSelectAvatar(av.id)}
                          >
                            {av.name}
                          </button>
                        );
                      })}
                      <select
                        className="neev-select"
                        style={{ width: "auto", padding: "3px 8px", fontSize: 11.5 }}
                        value={selectedPersonaId}
                        onChange={(e) => {
                          const found = PERSONA_OPTIONS.find((p) => p.id === e.target.value);
                          if (found) setPersonaDraft(found.text);
                        }}
                      >
                        {PERSONA_OPTIONS.map((p) => (
                          <option key={p.id} value={p.id}>{p.label}</option>
                        ))}
                        {selectedPersonaId === "custom" && <option value="custom">Custom</option>}
                      </select>
                    </div>
                  </div>
                </div>

                {/* BRAIN — PROVIDER SWITCHING & FALLBACK */}
                <section className="os-section">
                  <h3 className="os-section-title">Brain — which AI does the work</h3>
                  {orderedProviderIds.map((pid, idx) => {
                    const r = runnerMap.get(pid);
                    const installed = Boolean(r?.installed);
                    const authed = Boolean(r?.authenticated);
                    const isDefault = props.config.activeRunner === pid;
                    const label = r?.label ?? (pid === "agy" ? "Antigravity" : pid === "claude" ? "Claude Code" : "Codex");
                    const transport = props.engine?.transports?.[pid];
                    return (
                      <div
                        key={pid}
                        className="os-card"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                          borderColor: isDefault ? "var(--agent-accent)" : undefined,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 1 }}>
                            <button
                              type="button"
                              className="micro-action-btn"
                              style={{ padding: "0 4px", fontSize: 10, opacity: idx === 0 ? 0.25 : 0.75 }}
                              disabled={idx === 0}
                              onClick={() => void moveFallback(pid, -1)}
                              title="Move up in fallback order"
                            >
                              ▲
                            </button>
                            <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-muted)" }}>
                              {idx + 1}
                            </span>
                            <button
                              type="button"
                              className="micro-action-btn"
                              style={{ padding: "0 4px", fontSize: 10, opacity: idx === orderedProviderIds.length - 1 ? 0.25 : 0.75 }}
                              disabled={idx === orderedProviderIds.length - 1}
                              onClick={() => void moveFallback(pid, 1)}
                              title="Move down in fallback order"
                            >
                              ▼
                            </button>
                          </div>
                          <div>
                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                              {label}{" "}
                              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>· {pid}</span>
                            </div>
                            <div style={{ fontSize: 11.5, color: installed && authed ? "var(--pigment-emerald)" : "var(--ink-muted)", marginTop: 2 }}>
                              {installed
                                ? authed
                                  ? `Signed in${transport ? ` · ${transport} warm` : ""}`
                                  : `Installed · sign in via \`${pid} login\``
                                : "Not installed"}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          {installed && r && r.models.length > 0 && (
                            <select
                              className="neev-select"
                              style={{ width: "auto", maxWidth: 210, padding: "4px 8px", fontSize: 11.5 }}
                              value={isDefault ? props.config.activeModel : r.models[0]?.id ?? ""}
                              onChange={async (e) => {
                                await api.updateConfig({ activeRunner: pid, activeModel: e.target.value });
                                props.onRefresh();
                              }}
                            >
                              {r.models.slice(0, 14).map((m) => (
                                <option key={m.id} value={m.id}>{m.label}</option>
                              ))}
                            </select>
                          )}
                          <button
                            type="button"
                            className={`neev-btn ${isDefault ? "neev-btn-accent" : ""}`}
                            style={{ padding: "4px 11px", fontSize: 11.5, opacity: installed ? 1 : 0.55 }}
                            disabled={!installed}
                            onClick={async () => {
                              const firstModel = r?.models[0]?.id ?? "";
                              await api.updateConfig({ activeRunner: pid, activeModel: firstModel });
                              await flash(`Default provider set to ${label}.`);
                            }}
                          >
                            {isDefault ? "Default" : installed ? "Make default" : "Install & sign in"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)", padding: "0 2px" }}>
                    If a provider hits its limit, tasks continue on the next one in this order (1 → 2 → 3) with the same memory and transcript. Each task can also override its provider in <b>Now</b>.
                    {installedProviders.length === 1 ? " Only Antigravity is installed on this laptop right now." : ""}
                  </div>

                  {/* API MODE (pi-dev + gemini-decision-2) — Full Parity Without Subscriptions */}
                  {(() => {
                    const piRunner = props.runners.find((x) => x.id === "pi");
                    const isPiDefault = props.config.activeRunner === "pi";
                    const piReady = Boolean(piRunner?.authenticated);
                    const dm = props.decisionModel;
                    const configuredKeys = props.credentials.filter((c) =>
                      ["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY"].includes(c.key) && c.configured,
                    );
                    return (
                      <div className={`os-card ${isPiDefault ? "is-selected" : ""}`} style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <strong style={{ fontSize: 13 }}>API Mode · pi-dev + Decision Model</strong>
                              <span className="os-voice-badge">No Subscription Needed</span>
                            </div>
                            <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                              {piReady
                                ? `Active keys: ${configuredKeys.map((k) => k.key.replace("_API_KEY", "")).join(", ")} · Today: $${props.spend.apiSpendUsd.toFixed(3)} / $${props.config.dailyApiSpendCapUsd.toFixed(2)} cap`
                                : "Run Neev purely on API keys (Gemini, Anthropic, OpenAI, or OpenRouter) with full tools & async tasks."}
                            </div>
                          </div>

                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            {piReady && piRunner && piRunner.models.length > 0 && (
                              <select
                                className="neev-select"
                                style={{ width: "auto", maxWidth: 215, padding: "4px 8px", fontSize: 11.5 }}
                                value={isPiDefault ? props.config.activeModel : piRunner.models[0]?.id ?? ""}
                                onChange={async (e) => {
                                  await api.updateConfig({ activeRunner: "pi", activeModel: e.target.value });
                                  props.onRefresh();
                                }}
                              >
                                {piRunner.models.map((m) => (
                                  <option key={m.id} value={m.id}>{m.label}</option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              className={`neev-btn ${isPiDefault ? "neev-btn-accent" : ""}`}
                              style={{ padding: "4px 11px", fontSize: 11.5, opacity: piReady ? 1 : 0.55 }}
                              disabled={!piReady}
                              onClick={async () => {
                                const firstModel = piRunner?.models[0]?.id ?? "google:gemini-2.5-flash";
                                await api.updateConfig({ activeRunner: "pi", activeModel: firstModel });
                                await flash("Switched to API Mode (pi-dev).");
                              }}
                            >
                              {isPiDefault ? "Default" : piReady ? "Use API Mode" : "Add API key below"}
                            </button>
                          </div>
                        </div>

                        {/* Quick Encrypted API Key Adder */}
                        <form
                          style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!apiKeyDraftVal.trim()) return;
                            await api.setCredential(apiKeyDraftName, apiKeyDraftVal.trim());
                            setApiKeyDraftVal("");
                            await api.runDoctor();
                            await flash(`Saved ${apiKeyDraftName} to Neev Vault.`);
                          }}
                        >
                          <select
                            className="neev-select"
                            style={{ width: 162, padding: "5px 8px", fontSize: 11.5 }}
                            value={apiKeyDraftName}
                            onChange={(e) => setApiKeyDraftName(e.target.value)}
                          >
                            <option value="GEMINI_API_KEY">GEMINI_API_KEY</option>
                            <option value="ANTHROPIC_API_KEY">ANTHROPIC_API_KEY</option>
                            <option value="OPENAI_API_KEY">OPENAI_API_KEY</option>
                            <option value="OPENROUTER_API_KEY">OPENROUTER_API_KEY</option>
                          </select>
                          <input
                            className="neev-input"
                            type="password"
                            style={{ flex: 1, minWidth: 160, fontSize: 12, padding: "5px 9px" }}
                            placeholder="Paste API key (stored encrypted locally)…"
                            value={apiKeyDraftVal}
                            onChange={(e) => setApiKeyDraftVal(e.target.value)}
                          />
                          <button type="submit" className="neev-btn" style={{ padding: "5px 11px", fontSize: 11.5 }} disabled={!apiKeyDraftVal.trim()}>
                            Save key
                          </button>
                        </form>

                        {/* Dedicated Gemini Decision Model (gemini-decision-2) Row */}
                        {dm && (
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, borderTop: "1px solid var(--glass-border-outer)", paddingTop: 8, flexWrap: "wrap" }}>
                            <div>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <strong style={{ fontSize: 12.5 }}>Decision Model · {dm.model}</strong>
                                <span
                                  className="tabular"
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    padding: "1px 7px",
                                    borderRadius: 999,
                                    background: dm.configured && dm.enabled ? "var(--emerald-soft)" : "var(--glass-well)",
                                    color: dm.configured && dm.enabled ? "var(--pigment-emerald)" : "var(--ink-muted)",
                                  }}
                                >
                                  {dm.configured && dm.enabled ? "Ready · $0 output cost" : dm.configured ? "Paused" : "Needs GEMINI_API_KEY"}
                                </span>
                              </div>
                              <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
                                Single forward-pass routing &amp; classification (0 output tokens).
                                {dm.lastLatencyMs !== null ? ` Last: ${dm.lastLatencyMs} ms · ${dm.callsCount} calls` : ""}
                              </div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              {dm.configured && dm.enabled && (
                                <button
                                  type="button"
                                  className="neev-btn"
                                  style={{ padding: "4px 10px", fontSize: 11 }}
                                  disabled={testingDecision}
                                  onClick={async () => {
                                    setTestingDecision(true);
                                    try {
                                      const res = await api.testDecisionModel();
                                      await flash(res.ok ? `Decision model responded in ${res.latencyMs} ms.` : (res.error ?? "Test failed."));
                                    } finally {
                                      setTestingDecision(false);
                                    }
                                  }}
                                >
                                  {testingDecision ? "Testing…" : "Test"}
                                </button>
                              )}
                              <button
                                type="button"
                                role="switch"
                                aria-checked={props.config.decisionModelEnabled !== false}
                                className={`os-switch ${props.config.decisionModelEnabled !== false ? "is-on" : ""}`}
                                onClick={async () => {
                                  await api.updateConfig({ decisionModelEnabled: props.config.decisionModelEnabled === false });
                                  props.onRefresh();
                                }}
                              >
                                <i />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </section>

                {/* MEMORY */}
                <section className="os-section">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <h3 className="os-section-title" style={{ margin: 0 }}>
                      Memory · {props.memories.length} facts · {(props.episodes ?? []).length} episodes
                    </h3>
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ fontSize: 11.5, color: "var(--agent-accent)", fontWeight: 600 }}
                      disabled={consolidating}
                      onClick={async () => {
                        setConsolidating(true);
                        try {
                          const res = await api.runSleep();
                          await flash(res.run.notes);
                        } finally {
                          setConsolidating(false);
                        }
                      }}
                    >
                      {consolidating ? "Consolidating…" : "Consolidate now"}
                    </button>
                  </div>

                  {/* Live Context-Length Meter + Local Semantic Vector Status */}
                  {props.memoryOverview && (
                    <div className="os-card os-ctx-card">
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <div className="tabular" style={{ fontSize: 12, color: "var(--ink-primary)", fontWeight: 600 }}>
                          Raw context: {(props.memoryOverview.budget.usedTokens / 1000).toFixed(1)}k /{" "}
                          {Math.round(props.memoryOverview.budget.targetBudgetTokens / 1000)}k tok ({props.memoryOverview.budget.pct}%)
                          <span style={{ color: "var(--ink-muted)", fontWeight: 500 }}>
                            {" "}· {props.memoryOverview.budget.rawTurnsCount} raw turns · auto-compacts at {props.memoryOverview.budget.compactThresholdPct}%
                          </span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          {props.memoryOverview.budget.latestCompaction && (
                            <button
                              type="button"
                              className="micro-action-btn"
                              style={{ fontSize: 11, color: "var(--ink-secondary)" }}
                              onClick={() => setShowCheckpoint((v) => !v)}
                            >
                              {showCheckpoint ? "Hide checkpoint ↑" : `Checkpoint (${props.memoryOverview.budget.totalCompactions})`}
                            </button>
                          )}
                          <button
                            type="button"
                            className="neev-btn"
                            style={{ padding: "3px 9px", fontSize: 11 }}
                            disabled={compacting || props.memoryOverview.budget.rawTurnsCount < 4}
                            onClick={async () => {
                              setCompacting(true);
                              try {
                                const res = await api.compactContext();
                                await flash(res.compacted ? "Compacted older raw turns into a structured checkpoint." : "Not enough raw turns to compact yet.");
                              } finally {
                                setCompacting(false);
                              }
                            }}
                          >
                            {compacting ? "Compacting…" : "Compact now"}
                          </button>
                        </div>
                      </div>

                      <div className="os-ctx-bar">
                        <div
                          className={`os-ctx-fill ${props.memoryOverview.budget.pct >= props.memoryOverview.budget.compactThresholdPct ? "is-hot" : ""}`}
                          style={{ width: `${Math.max(2, props.memoryOverview.budget.pct)}%` }}
                        />
                      </div>

                      {showCheckpoint && props.memoryOverview.budget.latestCompaction && (
                        <div className="os-ctx-checkpoint">
                          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginBottom: 4 }}>
                            Events #{props.memoryOverview.budget.latestCompaction.fromSeq}–#{props.memoryOverview.budget.latestCompaction.toSeq} ·{" "}
                            {props.memoryOverview.budget.latestCompaction.turnsCompacted} turns compacted (raw history still searchable anytime)
                          </div>
                          <div style={{ fontSize: 12, lineHeight: 1.45, color: "var(--ink-primary)" }}>
                            {props.memoryOverview.budget.latestCompaction.summary}
                          </div>
                        </div>
                      )}

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 11.5, color: "var(--ink-muted)" }}>
                        <span className="tabular">
                          Semantic recall:{" "}
                          <strong style={{ color: props.memoryOverview.embeddings.ready ? "var(--pigment-emerald)" : "var(--ink-secondary)" }}>
                            {props.memoryOverview.embeddings.ready
                              ? "Local ONNX MiniLM + FTS5"
                              : "Hybrid Lexical + FTS5"}
                          </strong>{" "}
                          ({props.memoryOverview.embeddings.indexedCount} indexed)
                        </span>
                        {!props.memoryOverview.embeddings.ready && (
                          <button
                            type="button"
                            className="micro-action-btn"
                            style={{ fontSize: 11, color: "var(--agent-accent)", fontWeight: 600 }}
                            disabled={enablingVectors || props.memoryOverview.embeddings.downloading}
                            onClick={async () => {
                              setEnablingVectors(true);
                              try {
                                await api.setupEmbeddings();
                                await flash("Downloading local ONNX embedding model (~23 MB)…");
                              } finally {
                                setEnablingVectors(false);
                              }
                            }}
                          >
                            {props.memoryOverview.embeddings.downloading ? "Downloading ONNX…" : "Enable ONNX vectors (~23 MB)"}
                          </button>
                        )}
                      </div>

                      {props.memoryOverview.lastSleepRun && !props.memoryOverview.lastSleepRun.undone && (
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 11.5, color: "var(--ink-muted)", borderTop: "1px solid var(--glass-border-outer)", paddingTop: 6 }}>
                          <span>
                            Last daily consolidation: {props.memoryOverview.lastSleepRun.notes}
                          </span>
                          <button
                            type="button"
                            className="micro-action-btn"
                            style={{ fontSize: 11, color: "var(--pigment-vermilion)" }}
                            onClick={async () => {
                              await api.undoSleepRun(props.memoryOverview!.lastSleepRun!.id);
                              await flash("Undid last consolidation run.");
                            }}
                          >
                            Undo
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="os-mem-toolbar">
                    <div className="os-mem-pills">
                      {(
                        [
                          { id: "all", label: "All" },
                          { id: "rules", label: "Preferences & Rules" },
                          { id: "projects", label: "Projects & Facts" },
                          { id: "episodes", label: `Episodes (${(props.episodes ?? []).length})` },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`os-mem-pill ${memFilter === p.id ? "is-active" : ""}`}
                          onClick={() => setMemFilter(p.id)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <input
                      className="neev-input os-mem-search"
                      placeholder="Filter memory…"
                      value={memSearch}
                      onChange={(e) => setMemSearch(e.target.value)}
                    />
                  </div>

                  {memFilter === "episodes" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {(props.episodes ?? [])
                        .filter((ep) => {
                          const q = memSearch.trim().toLowerCase();
                          return !q || ep.title.toLowerCase().includes(q) || ep.summary.toLowerCase().includes(q);
                        })
                        .slice(0, 14)
                        .map((ep) => (
                          <div key={ep.id} className="neev-card-quiet os-mem-row">
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                                <span className="os-mem-cat">{ep.kind}</span>
                                <strong style={{ fontSize: 12.5 }}>{ep.title}</strong>
                                <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                  {new Date(ep.createdAt).toLocaleDateString()}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
                                {ep.summary}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="micro-action-btn"
                              title="Delete episode"
                              onClick={async () => {
                                await api.deleteEpisode(ep.id);
                                props.onRefresh();
                              }}
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      {(props.episodes ?? []).length === 0 && (
                        <div style={{ fontSize: 12, color: "var(--ink-muted)", padding: "8px 4px" }}>
                          Completed work and key conversations will appear here automatically and be recalled when relevant.
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {props.memories
                        .filter((m) => {
                          if (memFilter === "rules" && !["preference", "constraint", "boundary", "correction"].includes(m.category)) {
                            return false;
                          }
                          if (memFilter === "projects" && !["project", "person", "fact", "founder_fact"].includes(m.category)) {
                            return false;
                          }
                          const q = memSearch.trim().toLowerCase();
                          return !q || m.content.toLowerCase().includes(q) || m.category.toLowerCase().includes(q);
                        })
                        .slice(0, 16)
                        .map((m) => {
                          const pinned = m.permanence === "immutable";
                          return (
                            <div key={m.id} className="neev-card-quiet os-mem-row">
                              <div style={{ minWidth: 0, flex: 1, display: "flex", alignItems: "flex-start", gap: 8 }}>
                                <span className={`os-mem-cat is-${m.category}`}>{m.category}</span>
                                <span style={{ fontSize: 12.5, lineHeight: 1.45 }}>{m.content}</span>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  className={`micro-action-btn os-mem-pin ${pinned ? "is-pinned" : ""}`}
                                  title={pinned ? "Pinned forever (click to unpin)" : "Pin forever (immutable)"}
                                  onClick={async () => {
                                    await api.updateMemory(m.id, { permanence: pinned ? "long" : "immutable" });
                                    props.onRefresh();
                                  }}
                                >
                                  ∞
                                </button>
                                <button
                                  type="button"
                                  className="micro-action-btn"
                                  title="Forget memory"
                                  onClick={async () => {
                                    await api.deleteMemory(m.id);
                                    props.onRefresh();
                                  }}
                                >
                                  ✕
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      <form
                        className="os-mem-add-form"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!memInput.trim()) return;
                          await api.addMemory(memInput.trim(), "immutable", memCategory);
                          setMemInput("");
                          await flash("Saved to memory.");
                        }}
                      >
                        <select
                          className="neev-input os-mem-cat-select"
                          value={memCategory}
                          onChange={(e) => setMemCategory(e.target.value as typeof memCategory)}
                          aria-label="Memory category"
                        >
                          <option value="preference">Preference</option>
                          <option value="constraint">Rule</option>
                          <option value="project">Project</option>
                          <option value="fact">Fact</option>
                        </select>
                        <input
                          className="neev-input"
                          style={{ flex: 1 }}
                          placeholder={`Teach ${props.identity.name} something to always remember… (Enter to save)`}
                          value={memInput}
                          onChange={(e) => setMemInput(e.target.value)}
                        />
                      </form>
                    </div>
                  )}
                </section>

                {/* SAFETY */}
                <section className="os-section">
                  <h3 className="os-section-title">Safety</h3>
                  <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>Pause all background work</div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                        Stops scheduled runs and heartbeats. Chat still works.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={props.config.autonomousPaused}
                      className={`os-switch ${props.config.autonomousPaused ? "is-on" : ""}`}
                      onClick={async () => {
                        await api.setKillSwitch(!props.config.autonomousPaused);
                        props.onRefresh();
                      }}
                    >
                      <i />
                    </button>
                  </div>

                  <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>Warm CLI sessions</div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                        Keep Front Desk and worker sessions running so replies don&apos;t cold-start.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={props.config.warmSessions !== false}
                      className={`os-switch ${props.config.warmSessions !== false ? "is-on" : ""}`}
                      onClick={async () => {
                        await api.updateConfig({ warmSessions: props.config.warmSessions === false });
                        props.onRefresh();
                      }}
                    >
                      <i />
                    </button>
                  </div>
                </section>

                {/* Built-in Neev Voice (Self-Contained Local Dictation Engine) */}
                {props.voiceStatus && (
                  <section className="os-section">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <h3 className="os-section-title" style={{ margin: 0 }}>
                        Neev Voice — local dictation engine
                      </h3>
                      <span
                        className="tabular"
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: props.voiceStatus.ready ? "var(--emerald-soft)" : "var(--glass-well)",
                          color: props.voiceStatus.ready ? "var(--pigment-emerald)" : "var(--ink-muted)",
                        }}
                      >
                        {props.voiceStatus.downloading
                          ? `${props.voiceStatus.downloading.stage === "extracting" ? "Extracting" : "Downloading"} ${props.voiceStatus.downloading.percent}%`
                          : props.voiceStatus.loaded
                            ? "Ready · Warm"
                            : props.voiceStatus.ready
                              ? "Installed"
                              : "Not downloaded"}
                      </span>
                    </div>

                    <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ fontSize: 12, color: "var(--ink-muted)", lineHeight: 1.5 }}>
                        Self-contained ONNX speech engine inside Neev (zero external apps, 100% private &amp; offline).
                        {props.voiceStatus.vadInstalled ? " Silero VAD silence filter active." : ""}
                      </div>

                      {props.voiceStatus.downloading && (
                        <div className="voice-dl-progress tabular">
                          <span>
                            {props.voiceStatus.downloading.stage === "extracting"
                              ? "Extracting model archive…"
                              : props.voiceStatus.downloading.stage === "vad"
                                ? "Installing Silero VAD…"
                                : `Downloading ${props.voiceStatus.downloading.modelId}… ${props.voiceStatus.downloading.percent}%`}
                          </span>
                          <div className="voice-dl-bar">
                            <div
                              className="voice-dl-fill"
                              style={{ width: `${Math.max(4, props.voiceStatus.downloading.percent)}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {props.voiceStatus.lastError && (
                        <div style={{ fontSize: 12, color: "var(--pigment-vermilion)", fontWeight: 600 }}>
                          {props.voiceStatus.lastError}
                        </div>
                      )}

                      <div className="os-voice-list">
                        {props.voiceStatus.models.map((m) => (
                          <div key={m.id} className={`os-voice-row ${m.active ? "is-active" : ""}`}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                <strong style={{ fontSize: 13 }}>{m.name}</strong>
                                {m.recommended && (
                                  <span className="os-voice-badge">Best</span>
                                )}
                                <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                  {m.sizeLabel} · {m.languages}
                                </span>
                              </div>
                              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                                {m.tagline}
                              </div>
                            </div>

                            <div style={{ flexShrink: 0 }}>
                              {m.installed ? (
                                m.active ? (
                                  <span className="os-voice-active-pill">Active</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="neev-btn"
                                    style={{ padding: "5px 11px", fontSize: 11.5 }}
                                    onClick={async () => {
                                      await api.setVoiceModel(m.id);
                                      props.onRefresh();
                                    }}
                                  >
                                    Use
                                  </button>
                                )
                              ) : (
                                <button
                                  type="button"
                                  className="neev-btn neev-btn-accent"
                                  style={{ padding: "5px 11px", fontSize: 11.5 }}
                                  disabled={Boolean(props.voiceStatus?.downloading)}
                                  onClick={async () => {
                                    await api.setupVoice(m.id);
                                    props.onRefresh();
                                  }}
                                >
                                  {props.voiceStatus?.downloading?.modelId === m.id ? "Downloading…" : "Download"}
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </section>
                )}

                <div style={{ textAlign: "center" }}>
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                    onClick={() => setShowAdvancedBrain((v) => !v)}
                  >
                    {showAdvancedBrain ? "Hide advanced diagnostics ↑" : `Advanced · ${props.spend.cliTurns} CLI turns ($0.00) · Doctor & API keys`}
                  </button>
                </div>

                {showAdvancedBrain && (
                  <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
                      <span className="tabular" style={{ color: "var(--ink-muted)" }}>
                        Node: {props.node.label} · {props.safeMode ? "Safe Mode" : "Standard"} · API ${props.spend.apiSpendUsd.toFixed(4)}
                      </span>
                      <button
                        type="button"
                        className="neev-btn"
                        style={{ padding: "4px 10px", fontSize: 11.5 }}
                        disabled={doctorBusy}
                        onClick={async () => {
                          setDoctorBusy(true);
                          try {
                            await api.runDoctor();
                            await flash("Runner diagnostics refreshed.");
                          } finally {
                            setDoctorBusy(false);
                          }
                        }}
                      >
                        {doctorBusy ? "Checking…" : "Run Doctor"}
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <select className="neev-select" style={{ width: 185 }} value={keyName} onChange={(e) => setKeyName(e.target.value)}>
                        <option value="OPENROUTER_API_KEY">OPENROUTER_API_KEY</option>
                        <option value="ANTHROPIC_API_KEY">ANTHROPIC_API_KEY</option>
                        <option value="OPENAI_API_KEY">OPENAI_API_KEY</option>
                      </select>
                      <input
                        className="neev-input"
                        style={{ flex: 1, minWidth: 150 }}
                        type="password"
                        placeholder="Optional API key (write-only 0600)…"
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="neev-btn"
                        onClick={async () => {
                          if (!keyInput.trim()) return;
                          await api.setCredential(keyName, keyInput.trim());
                          setKeyInput("");
                          await flash(`Saved ${keyName}.`);
                        }}
                      >
                        Save
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
