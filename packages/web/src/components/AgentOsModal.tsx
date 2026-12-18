import React, { useEffect, useRef, useState } from "react";
import type {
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

export type AgentOsTab = "needs" | "sessions" | "drive" | "vault" | "mcp" | "autonomy" | "avatar";

export interface AgentOsModalProps {
  open: boolean;
  initialTab: AgentOsTab;
  avatarId: AgentAvatarId;
  onSelectAvatar: (id: AgentAvatarId) => void;
  presenceState: AgentPresenceState;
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
  onOpenTvashter: () => void;
  tvashterStarting: boolean;
  onDraftToChat: (prompt: string) => void;
  onToggleTheme: () => void;
  onClose: () => void;
  onRefresh: () => void;
}

export function AgentOsModal(props: AgentOsModalProps) {
  const [mounted, setMounted] = useState(props.open);
  const [phase, setPhase] = useState<"entering" | "open" | "closing">(props.open ? "open" : "entering");
  const [companionBooted, setCompanionBooted] = useState(false);
  const mountedRef = useRef(props.open);
  const [tab, setTab] = useState<AgentOsTab>(props.initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<TimelineEvent[]>([]);
  const [previewState, setPreviewState] = useState<AgentPresenceState>("idle");
  const [avatarSubTab, setAvatarSubTab] = useState<"studio" | "memory" | "safety">("studio");
  const [brainSubTab, setBrainSubTab] = useState<"connectors" | "runners">("connectors");

  // Predictable 3-phase GPU lifecycle:
  // - Open (420ms): pure-GPU glide with cached 3D portrait; live WebGL boots only AFTER settle (450ms)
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
        // Mid-close interruption: reverse smoothly from current pixel without resetting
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

  useEffect(() => {
    if (props.open) {
      setTab(props.initialTab);
      setDraft(props.identity);
      setNotice(null);
    }
  }, [props.open, props.initialTab, props.identity]);

  // Debounced FTS5 timeline search inside Sessions tab
  useEffect(() => {
    if (!props.open || tab !== "sessions" || !searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    const t = setTimeout(() => {
      void api.search(searchQuery).then((r) => setSearchResults(r.results)).catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  }, [props.open, tab, searchQuery]);

  useEffect(() => {
    if (mounted && tab === "avatar") {
      void warmAllAvatarSnapshots();
    }
  }, [mounted, tab]);

  if (!mounted) return null;

  const activePreset = getAvatarPreset(props.avatarId);
  const enabledScheduleCount = props.autonomy.schedules.filter((s) => s.enabled).length;
  const connectedMcpCount = props.mcp.upstreamServers.filter((u) => u.connected).length;
  const vaultUnlocked = Boolean(props.vaultStatus?.unlocked);
  const bigStudioActive = tab === "avatar" && avatarSubTab === "studio";

  const companionState: AgentPresenceState =
    tab === "avatar"
      ? previewState
      : tab === "needs"
        ? props.needsMe.length > 0
          ? "away"
          : "idle"
        : tab === "autonomy"
          ? props.config.autonomousPaused
            ? "away"
            : "working"
          : tab === "drive" || tab === "mcp"
            ? "working"
            : props.presenceState;

  const companionWhisper =
    tab === "needs"
      ? props.needsMe.length > 0
        ? `${props.needsMe.length} away decision${props.needsMe.length === 1 ? "" : "s"} waiting for your call.`
        : "Inbox zero — autonomous work is clear."
      : tab === "sessions"
        ? `${props.topics.length || "All"} chapters & SQLite FTS5 ready to search.`
        : tab === "drive"
          ? "Workspace & local mounts ready to stage in 1 click."
          : tab === "vault"
            ? vaultUnlocked
              ? "Zero-leak AES-256 vault armed locally."
              : "Vault locked — unlock for blind autofill."
            : tab === "mcp"
              ? `${connectedMcpCount} live MCP · CLI visual toolkit ready.`
              : tab === "autonomy"
                ? props.config.autonomousPaused
                  ? "Autonomy paused by kill switch."
                  : `${enabledScheduleCount} 24/7 runs watching in background.`
                : "Drag 3D stage to orbit or pick your companion.";

  async function saveIdentity() {
    setSaving(true);
    setNotice(null);
    try {
      await api.updateIdentity(draft);
      setNotice("Saved identity to ~/neev/IDENTITY.md (synced to all runners).");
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

  const navItems: { id: AgentOsTab; icon: string; label: string; meta?: string; accent?: string }[] = [
    {
      id: "needs",
      icon: "🔔",
      label: "Needs Me",
      meta: props.needsMe.length > 0 ? `${props.needsMe.length} Away` : "Clear",
      accent: props.needsMe.length > 0 ? "var(--pigment-vermilion)" : "var(--pigment-emerald)",
    },
    {
      id: "sessions",
      icon: "🕒",
      label: "Sessions",
      meta: `${props.topics.length || "∞"}`,
    },
    {
      id: "drive",
      icon: "📁",
      label: "Neev Drive",
      meta: props.mounts.length > 0 ? `+${props.mounts.length} mounts` : "Files",
    },
    {
      id: "vault",
      icon: "🔐",
      label: "Vault",
      meta: vaultUnlocked ? "Unlocked" : "Locked",
      accent: vaultUnlocked ? "var(--pigment-emerald)" : undefined,
    },
    {
      id: "mcp",
      icon: "⚡",
      label: "MCP & Brain",
      meta: `${connectedMcpCount} live`,
    },
    {
      id: "autonomy",
      icon: "⏰",
      label: "24/7 Runs",
      meta: `${enabledScheduleCount} active`,
    },
    {
      id: "avatar",
      icon: "✨",
      label: "Avatar & OS",
      meta: activePreset.name,
      accent: "var(--agent-accent)",
    },
  ];

  return (
    <div
      className={`agent-os-layer ${phase === "open" ? "is-open" : ""} ${phase === "closing" ? "is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${props.identity.name} Agent OS`}
    >
      {/* Independent Frosted Scrim (sibling of sheet so opacities never multiply!) */}
      <div className="agent-os-scrim" onClick={props.onClose} />

      {/* Subtle Expanding Optical Glass Iris Wave */}
      <div className={`agent-os-iris-wave ${phase === "open" ? "is-running" : ""}`} aria-hidden="true" />

      <div className="agent-os-sheet" onClick={(e) => e.stopPropagation()}>
        {/* ─── CENTERED LIQUID GLASS HEADER ─── */}
        <div className="agent-os-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 15.5, letterSpacing: "-0.015em" }}>
                  {props.identity.name} · Agent OS
                </span>
                <span className="neev-badge tabular" style={{ color: "var(--agent-accent)" }}>
                  {props.config.activeRunner}
                </span>
                {props.config.autonomousPaused && (
                  <span className="neev-badge tabular" style={{ color: "var(--pigment-vermilion)" }}>
                    AUTONOMY PAUSED
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1 }}>
                Click outside on the blurred glass or press Esc to collapse back into {props.identity.name}.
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
              title="Open Tvashter 3D Physical Product Studio on the Right Stage"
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

        {/* ─── SPACIOUS 2-COLUMN AGENT OS BODY ─── */}
        <div className="agent-os-body">
          {/* Left Frosted Category Rail with Persistent Living 3D Companion Card */}
          <nav className="agent-os-rail" aria-label="Agent OS Sections">
            <button
              type="button"
              className="agent-os-companion-card"
              onClick={() => {
                setTab("avatar");
                setAvatarSubTab("studio");
              }}
              title={`Customize ${activePreset.name} 3D Companion`}
            >
              <AgentAvatar3D
                avatarId={props.avatarId}
                state={companionState}
                size={84}
                live3d={companionBooted && !bigStudioActive}
                paused={phase !== "open" || bigStudioActive}
              />
              <div style={{ fontWeight: 700, fontSize: 12.5, lineHeight: 1.15 }}>
                {activePreset.name}
              </div>
              <div className="agent-os-companion-whisper">
                &ldquo;{companionWhisper}&rdquo;
              </div>
            </button>

            {navItems.map((item, idx) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`agent-os-nav-btn agent-os-stagger ${active ? "is-active" : ""}`}
                  style={{ ["--stagger-d" as string]: `${45 + idx * 20}ms` }}
                  onClick={() => setTab(item.id)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <span>{item.icon}</span>
                    <span>{item.label}</span>
                  </span>
                  {item.meta && (
                    <span
                      className="tabular"
                      style={{ fontSize: 10.5, fontWeight: 700, color: item.accent || "var(--ink-muted)" }}
                    >
                      {item.meta}
                    </span>
                  )}
                </button>
              );
            })}

            <div className="agent-os-rail-footer tabular">
              <div>{props.spend.cliTurns} CLI turns ($0.00)</div>
              <div>
                API ${props.spend.apiSpendUsd.toFixed(3)} / ${props.spend.dailyCapUsd.toFixed(2)}
              </div>
            </div>
          </nav>

          {/* Right Spacious Detail Canvas with Smooth Tab Choreography */}
          <div className="agent-os-content">
            <div key={tab} className="agent-os-tab-pane">
            {notice && (
              <div className="neev-card-quiet" style={{ padding: "8px 12px", marginBottom: 12, fontSize: 12, fontWeight: 600, color: "var(--agent-accent)" }}>
                {notice}
              </div>
            )}

            {/* 1. NEEDS ME (24/7 AWAY DECISIONS) */}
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

            {/* 2. SESSIONS & FTS5 TIMELINE SEARCH */}
            {tab === "sessions" && (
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

            {/* 3. NEEV DRIVE & MOUNTED FOLDERS */}
            {tab === "drive" && (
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

            {/* 4. ENCRYPTED PASSWORD VAULT */}
            {tab === "vault" && (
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

            {/* 5. MCP CONNECTORS & BRAIN RUNNERS */}
            {tab === "mcp" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div className="segmented">
                    <button
                      type="button"
                      className={brainSubTab === "connectors" ? "active" : ""}
                      onClick={() => setBrainSubTab("connectors")}
                    >
                      MCP Connectors ({connectedMcpCount})
                    </button>
                    <button
                      type="button"
                      className={brainSubTab === "runners" ? "active" : ""}
                      onClick={() => setBrainSubTab("runners")}
                    >
                      Brain Runners &amp; Keys
                    </button>
                  </div>
                  <span className="neev-badge tabular" style={{ color: "var(--pigment-emerald)" }}>
                    CLI-First · neev-browser / view / studio
                  </span>
                </div>

                {brainSubTab === "connectors" ? (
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
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <SectionLabel>Installed BYOS CLIs &amp; API Adapters</SectionLabel>
                      <button type="button" className="neev-btn" disabled={doctorBusy} onClick={() => void triggerDoctor()}>
                        {doctorBusy ? "Probing…" : "Run Doctor"}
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
                                {r.installed ? `${r.version ?? "ok"} · ${r.binaryPath ?? ""} · ${r.latencyMs ?? 0}ms` : r.error}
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

            {/* 6. 24/7 AUTONOMY SCHEDULES & TRIGGERS */}
            {tab === "autonomy" && (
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

            {/* 7. 3D AVATAR STUDIO, IDENTITY, MEMORY & SAFETY */}
            {tab === "avatar" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="segmented" style={{ alignSelf: "flex-start" }}>
                  <button
                    type="button"
                    className={avatarSubTab === "studio" ? "active" : ""}
                    onClick={() => setAvatarSubTab("studio")}
                  >
                    3D Avatar Studio &amp; Identity
                  </button>
                  <button
                    type="button"
                    className={avatarSubTab === "memory" ? "active" : ""}
                    onClick={() => setAvatarSubTab("memory")}
                  >
                    Memory ({props.memories.length})
                  </button>
                  <button
                    type="button"
                    className={avatarSubTab === "safety" ? "active" : ""}
                    onClick={() => setAvatarSubTab("safety")}
                  >
                    Safety &amp; Spend
                  </button>
                </div>

                {avatarSubTab === "studio" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    {/* Interactive 3D Companion Stage + 5-Avatar Selector */}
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
                        <SectionLabel>Choose 3D Companion Avatar (5 Real-Time VRM Models)</SectionLabel>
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

                    {/* Agent Name, Pigment & Persona */}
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
                        <SectionLabel>Personal Pigment (Soft Accent Tint)</SectionLabel>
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
                        <SectionLabel>Persona (~/neev/IDENTITY.md)</SectionLabel>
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

                {avatarSubTab === "memory" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div className="neev-card-quiet" style={{ padding: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <SectionLabel>Nightly Sleep Consolidation</SectionLabel>
                        <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                          Consolidates founder messages &amp; boundaries into ~/neev/MEMORY.md with source quotes.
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
                        Run Sleep Now
                      </button>
                    </div>

                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        className="neev-input"
                        placeholder="Add durable memory fact…"
                        value={memText}
                        onChange={(e) => setMemText(e.target.value)}
                      />
                      <select
                        className="neev-select"
                        style={{ width: 130 }}
                        value={memPerm}
                        onChange={(e) => setMemPerm(e.target.value as MemoryPermanence)}
                      >
                        <option value="immutable">Immutable ∞</option>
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
                          setNotice("Saved durable memory.");
                          props.onRefresh();
                        }}
                      >
                        Save
                      </button>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 200, overflowY: "auto" }}>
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
                      <SectionLabel>Procedural Know-How &amp; Atomic Purge</SectionLabel>
                      <div style={{ display: "flex", gap: 6 }}>
                        <select className="neev-select" style={{ width: 120 }} value={khTarget} onChange={(e) => setKhTarget(e.target.value)}>
                          <option value="rules">rules.md</option>
                          <option value="pitfalls">pitfalls.md</option>
                          <option value="apis">apis.md</option>
                          <option value="playbook">playbook.md</option>
                        </select>
                        <input
                          className="neev-input"
                          placeholder="Add operational lesson…"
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
                          Purge
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {avatarSubTab === "safety" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div className="neev-card-quiet" style={{ padding: 14 }}>
                      <SectionLabel>Today&apos;s Hybrid Economics ({props.spend.date})</SectionLabel>
                      <div className="tabular" style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>
                        {props.spend.cliTurns} CLI turns ($0.00) · {props.spend.apiTurns} API turns ($
                        {props.spend.apiSpendUsd.toFixed(4)} / ${props.spend.dailyCapUsd.toFixed(2)} cap)
                      </div>
                      <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 4 }}>
                        Tokens today: {props.spend.totalInputTokens.toLocaleString()} in ·{" "}
                        {props.spend.totalOutputTokens.toLocaleString()} out
                      </div>
                    </div>

                    <div
                      className="neev-card-quiet"
                      style={{
                        padding: 14,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        borderColor: props.config.autonomousPaused ? "var(--pigment-vermilion)" : undefined,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>Global Autonomous Kill Switch</div>
                        <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                          Pauses all 24/7 autonomous triggers while keeping live chat active.
                          {props.safeMode ? " (Safe Mode enabled)" : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`neev-btn ${props.config.autonomousPaused ? "neev-btn-danger" : ""}`}
                        onClick={async () => {
                          await api.setKillSwitch(!props.config.autonomousPaused);
                          props.onRefresh();
                        }}
                      >
                        {props.config.autonomousPaused ? "PAUSED · Resume" : "Pause Autonomy"}
                      </button>
                    </div>

                    <div className="neev-card-quiet" style={{ padding: 14 }}>
                      <SectionLabel>Local Node Seam ({props.node.transport})</SectionLabel>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                        {props.node.capabilities.map((cap) => (
                          <span key={cap} className="neev-badge tabular">{cap}</span>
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
    </div>
  );
}
