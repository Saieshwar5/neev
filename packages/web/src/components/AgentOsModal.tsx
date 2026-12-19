import React, { useEffect, useRef, useState } from "react";
import type {
  ActiveTurnState,
  AgentIdentity,
  AgentRoleId,
  AgentRolePreset,
  AgentTask,
  AutonomySnapshot,
  BrainHistoryCommit,
  BrowserAutoOpenMode,
  DailySpendSummary,
  DecisionModelStatus,
  DriveFileEntry,
  EntityDossier,
  FolderMount,
  LiveConnectorEvent,
  McpStatusSnapshot,
  MemoryEpisode,
  MemoryFact,
  MemoryOverviewSnapshot,
  NeedsMeItem,
  NeevConfig,
  NodeDescriptor,
  ProspectiveMemory,
  RunnerHealth,
  RunnerId,
  ScheduleDeliveryMode,
  ScheduleEscalationPolicy,
  ScheduleIntervalMode,
  ScheduleIntervalSpec,
  ScheduleKind,
  ScheduleRule,
  VaultStatus,
  VoiceEngineStatus,
} from "@neev/core";
import { api, type CredentialStatus, type DriveRootPayload, type EngineStatus } from "../api.ts";
import { AGENT_AVATARS, type AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D, warmAllAvatarSnapshots, type AgentPresenceState } from "./AgentAvatar3D.tsx";
import { AutonomyPanel } from "./AutonomyPanel.tsx";
import { FileDrawer } from "./FileDrawer.tsx";
import { IntegrationsStudio } from "./IntegrationsStudio.tsx";
import { NeedsMeCard } from "./NeedsMeCard.tsx";
import { TriggersHubPanel } from "./TriggersHubPanel.tsx";

export type AgentStudioView = "home" | "files" | "memory" | "automations" | "integrations" | "preferences";
/** Accepts both new Studio view names and legacy tab names for seamless routing. */
export type AgentOsTab = AgentStudioView | "now" | "schedules" | "connections" | "tony";

type PrefSubTab = "persona" | "brain" | "voice" | "safety";
type FilesFilter = "all" | "inbox" | "docs" | "products" | "downloads";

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
  onOpenSetupWizard?: () => void;
  onClose: () => void;
  onRefresh: () => void;
}

const PERSONA_OPTIONS = [
  {
    id: "warm",
    label: "Warm & concise",
    tagline: "Calm, direct, zero fluff",
    text: "Calm, warm, and direct personal AI companion. Keep answers concise, surface only what matters, and ask before any irreversible external action.",
  },
  {
    id: "tech",
    label: "Technical",
    tagline: "Systems & clean trade-offs",
    text: "Senior systems & AI engineering partner. Prioritize exact verification, clean architecture, minimal fluff, and crisp trade-offs.",
  },
  {
    id: "cofounder",
    label: "Co-founder",
    tagline: "Proactive & strategic",
    text: "Proactive executive partner. Monitor routines quietly, flag high-leverage opportunities in Needs Me, and prepare drafts ready for 1-click approval.",
  },
];

function normalizeTab(raw: AgentOsTab): { view: AgentStudioView; pref?: PrefSubTab } {
  if (raw === "now" || raw === "home") return { view: "home" };
  if (raw === "files") return { view: "files" };
  if (raw === "memory") return { view: "memory" };
  if (raw === "schedules" || raw === "automations") return { view: "automations" };
  if (raw === "connections" || raw === "integrations") return { view: "integrations" };
  if (raw === "tony") return { view: "preferences", pref: "brain" };
  return { view: "preferences" };
}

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

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function iconForFile(ext: string, kind: "file" | "dir", relPath: string): string {
  if (kind === "dir") return relPath.startsWith("products") ? "🧊" : "📁";
  const e = ext.toLowerCase();
  if (e === ".pdf") return "📕";
  if (e === ".xlsx" || e === ".xls" || e === ".csv" || e === ".tsv") return "📊";
  if (e === ".docx") return "📝";
  if (e === ".pptx") return "📽️";
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(e)) return "🖼️";
  if ([".stl", ".obj", ".step", ".glb", ".fcstd"].includes(e)) return "🧊";
  return "📄";
}

function classifyNeed(item: NeedsMeItem): { icon: string; label: string } {
  const s = `${item.title} ${item.impact ?? ""}`.toLowerCase();
  if (/sign in|login|cookie|captcha|session|oauth|auth/.test(s)) return { icon: "🔑", label: "Sign in" };
  if (/question|\?|clarif|travel|prefer/.test(s)) return { icon: "💬", label: "Question" };
  if (item.category === "money_commitment") return { icon: "💳", label: "Confirm" };
  if (item.category === "proactive_move") return { icon: "✨", label: "Review" };
  return { icon: "✉️", label: "Approval" };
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

  const initial = normalizeTab(props.initialTab);
  const [view, setView] = useState<AgentStudioView>(initial.view);
  const [prefTab, setPrefTab] = useState<PrefSubTab>(initial.pref ?? "persona");
  const [notice, setNotice] = useState<string | null>(null);

  // Home state
  const [taskMenuId, setTaskMenuId] = useState<string | null>(null);
  const [needsFilter, setNeedsFilter] = useState<"all" | "drafts" | "decisions" | "approvals">("all");

  // Automations sub-tab
  const [autoSubTab, setAutoSubTab] = useState<"missions" | "triggers">("missions");

  // Files view state
  const [filesFilter, setFilesFilter] = useState<FilesFilter>("all");
  const [filesSearch, setFilesSearch] = useState("");
  const [driveEntries, setDriveEntries] = useState<DriveFileEntry[]>([]);
  const [contentHits, setContentHits] = useState<
    { rootId: string; relPath: string; name: string; ext: string; snippet: string; sizeBytes: number; mtimeMs: number }[]
  >([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [showFullFileManager, setShowFullFileManager] = useState(false);

  // Automations state (v6 Visual Builder + Quick English + Mission filters)
  const [schedMode, setSchedMode] = useState<"visual" | "english">("visual");
  const [schedInput, setSchedInput] = useState("");
  const [schedPreview, setSchedPreview] = useState<{
    cronExpr: string;
    description: string;
    nextRunAt: number | null;
    kind?: ScheduleKind;
    deliveryMode?: ScheduleDeliveryMode;
  } | null>(null);
  const [schedBusy, setSchedBusy] = useState(false);
  const [missionFilter, setMissionFilter] = useState<"active" | "paused" | "history">("active");

  // Visual Builder fields
  const [vbName, setVbName] = useState("");
  const [vbPrompt, setVbPrompt] = useState("");
  const [vbKind, setVbKind] = useState<ScheduleKind>("recurring");
  const [vbIntervalMode, setVbIntervalMode] = useState<ScheduleIntervalMode>("daily");
  const [vbEveryN, setVbEveryN] = useState(4);
  const [vbTime, setVbTime] = useState("09:00");
  const [vbWeekdays, setVbWeekdays] = useState<number[]>([1, 3, 5]);
  const [vbDayOfMonth, setVbDayOfMonth] = useState(1);
  const [vbOnceAt, setVbOnceAt] = useState(() => {
    const d = new Date(Date.now() + 24 * 3_600_000);
    d.setMinutes(0, 0, 0);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
  });
  const [vbLifespan, setVbLifespan] = useState<"forever" | "until_date" | "max_runs">("forever");
  const [vbExpiresDate, setVbExpiresDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 24 * 3_600_000);
    return d.toISOString().slice(0, 10);
  });
  const [vbMaxRuns, setVbMaxRuns] = useState(4);
  const [vbStopCondition, setVbStopCondition] = useState("");
  const [vbDelivery, setVbDelivery] = useState<ScheduleDeliveryMode>("always_chat");
  const [vbEscalation, setVbEscalation] = useState<ScheduleEscalationPolicy>("auto_expire_silent");

  // Memory state
  const [memInput, setMemInput] = useState("");
  const [memCategory, setMemCategory] = useState<"preference" | "constraint" | "project" | "fact">("preference");
  const [memFilter, setMemFilter] = useState<"all" | "rules" | "projects" | "episodes" | "triggers" | "entities" | "archive">("all");
  const [memSearch, setMemSearch] = useState("");
  const [archivedMemories, setArchivedMemories] = useState<MemoryFact[]>([]);
  const [prospectiveList, setProspectiveList] = useState<ProspectiveMemory[]>([]);
  const [pmTriggerInput, setPmTriggerInput] = useState("");
  const [pmActionInput, setPmActionInput] = useState("");
  const [entityList, setEntityList] = useState<{ entity: string; entityNorm: string; mentionCount: number; edgeCount: number; lastSeenAt: number }[]>([]);
  const [selectedDossier, setSelectedDossier] = useState<EntityDossier | null>(null);
  const [brainCommits, setBrainCommits] = useState<BrainHistoryCommit[]>([]);
  const [restoringSha, setRestoringSha] = useState<string | null>(null);
  const [consolidating, setConsolidating] = useState(false);
  const [organizingTopics, setOrganizingTopics] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [savingBudget, setSavingBudget] = useState(false);
  const [showCheckpoint, setShowCheckpoint] = useState(false);
  const [enablingVectors, setEnablingVectors] = useState(false);

  // Preferences state
  const [nameDraft, setNameDraft] = useState(props.identity.name);
  const [personaDraft, setPersonaDraft] = useState(props.identity.personaMarkdown);
  const [savingId, setSavingId] = useState(false);
  const [rolePresets, setRolePresets] = useState<AgentRolePreset[]>([]);
  const [activeRoleId, setActiveRoleId] = useState<AgentRoleId>(props.identity.roleId ?? "personal");
  const [switchingRole, setSwitchingRole] = useState(false);
  const [brainMode, setBrainMode] = useState<"subscription" | "api">(props.config.activeRunner === "pi" ? "api" : "subscription");
  const [testingDecision, setTestingDecision] = useState(false);
  const [apiKeyDraftName, setApiKeyDraftName] = useState("GEMINI_API_KEY");
  const [apiKeyDraftVal, setApiKeyDraftVal] = useState("");
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [testingRunnerId, setTestingRunnerId] = useState<RunnerId | null>(null);
  const [brainAuthJob, setBrainAuthJob] = useState<{
    id: string;
    kind: "install" | "login";
    runnerId: Exclude<RunnerId, "replay">;
    status: "running" | "done" | "error";
    logs: string[];
    urls: string[];
    deviceCode?: string;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!brainAuthJob || brainAuthJob.status !== "running") return;
    const timer = setInterval(async () => {
      try {
        const res = await api.setupGetAction(brainAuthJob.id);
        setBrainAuthJob(res.job);
        if (res.job.status !== "running") {
          props.onRefresh();
          if (res.job.status === "done") {
            await flash(`✓ ${res.job.runnerId} ${res.job.kind === "login" ? "signed in & ready" : "installed"}!`);
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 1_100);
    return () => clearInterval(timer);
  }, [brainAuthJob]);

  const startBrainAuthAction = async (
    kind: "install" | "login",
    runnerId: Exclude<RunnerId, "replay">,
    opts?: { deviceAuth?: boolean },
  ) => {
    try {
      const res = await api.setupStartAction(kind, runnerId, opts);
      setBrainAuthJob(res.job);
      if (res.job.status === "done") {
        props.onRefresh();
        await flash(`✓ ${runnerId} ${kind === "login" ? "signed in & ready" : "installed"}!`);
      }
    } catch (e) {
      await flash(`✗ ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const [daemonHealth, setDaemonHealth] = useState<{
    pid: number;
    uptimeSec: number;
    rssMb: number;
    clients: number;
    runningTasks: number;
    serviceManaged: boolean;
  } | null>(null);
  const [restartingDaemon, setRestartingDaemon] = useState(false);

  useEffect(() => {
    if (!props.open || view !== "preferences" || prefTab !== "safety") return;
    let alive = true;
    void api
      .daemonHealth()
      .then((h) => {
        if (alive && h?.ok) setDaemonHealth(h);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [props.open, view, prefTab]);

  // Predictable 3-phase GPU lifecycle (420ms open / 360ms close)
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

      const bootTimer = window.setTimeout(() => setCompanionBooted(true), 440);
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
    }, 400);
    return () => window.clearTimeout(unmountTimer);
  }, [props.open]);

  useEffect(() => {
    if (props.open) {
      const next = normalizeTab(props.initialTab);
      setView(next.view);
      if (next.pref) setPrefTab(next.pref);
      setNameDraft(props.identity.name);
      setPersonaDraft(props.identity.personaMarkdown);
      setBrainMode(props.config.activeRunner === "pi" ? "api" : "subscription");
      setNotice(null);
      setTaskMenuId(null);
    }
  }, [props.open, props.initialTab, props.identity.name, props.identity.personaMarkdown, props.config.activeRunner]);

  useEffect(() => {
    if (mounted && view === "preferences" && prefTab === "persona") {
      void warmAllAvatarSnapshots();
      let alive = true;
      void api
        .roles()
        .then((res) => {
          if (alive) {
            setRolePresets(res.presets);
            setActiveRoleId(res.activeRoleId);
          }
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }
  }, [mounted, view, prefTab, props.identity.roleId]);

  useEffect(() => {
    if (!props.open || view !== "memory") return;
    let alive = true;
    void Promise.all([
      api.archivedMemories().catch(() => ({ memories: [] })),
      api.prospectiveMemories().catch(() => ({ prospective: [] })),
      api.memoryEntities().catch(() => ({ entities: [], edges: [] })),
      api.memoryHistory().catch(() => ({ commits: [] })),
    ]).then(([arch, pm, ent, hist]) => {
      if (!alive) return;
      setArchivedMemories(arch.memories ?? []);
      setProspectiveList(pm.prospective ?? []);
      setEntityList(ent.entities ?? []);
      setBrainCommits(hist.commits ?? []);
    });
    return () => {
      alive = false;
    };
  }, [
    props.open,
    view,
    props.memories.length,
    props.memoryOverview?.memoryBudget?.archivedCount,
    props.memoryOverview?.archiveStats?.prospectiveActiveCount,
    props.memoryOverview?.archiveStats?.totalEntities,
    props.memoryOverview?.gitHistoryCount,
  ]);

  // Load files & content search cleanly when the Files view is open
  useEffect(() => {
    if (!props.open || view !== "files" || showFullFileManager) return;
    let cancelled = false;
    const q = filesSearch.trim();
    const timer = window.setTimeout(async () => {
      setFilesLoading(true);
      try {
        if (q) {
          const [listRes, contentRes] = await Promise.all([
            api.driveList({ root: "all", q }).catch(() => ({ ok: true, entries: [] })),
            api.driveSearchContent(q, { limit: 12 }).catch(() => ({ ok: true, query: q, results: [] })),
          ]);
          if (!cancelled) {
            setDriveEntries(listRes.entries.filter((e) => e.kind === "file").slice(0, 24));
            setContentHits(contentRes.results);
          }
        } else {
          setContentHits([]);
          if (filesFilter === "all") {
            const [docs, inbox, prods, dl] = await Promise.all([
              api.driveList({ root: "workspace", path: "docs" }).catch(() => ({ entries: [] })),
              api.driveList({ root: "workspace", path: "inbox" }).catch(() => ({ entries: [] })),
              api.driveList({ root: "workspace", path: "products" }).catch(() => ({ entries: [] })),
              api.driveList({ root: "workspace", path: "downloads" }).catch(() => ({ entries: [] })),
            ]);
            const merged = [...inbox.entries, ...docs.entries, ...prods.entries, ...dl.entries].sort(
              (a, b) => b.mtimeMs - a.mtimeMs,
            );
            if (!cancelled) setDriveEntries(merged.slice(0, 30));
          } else {
            const res = await api.driveList({ root: "workspace", path: filesFilter }).catch(() => ({ entries: [] }));
            if (!cancelled) setDriveEntries(res.entries.slice(0, 40));
          }
        }
      } finally {
        if (!cancelled) setFilesLoading(false);
      }
    }, q ? 160 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [props.open, view, filesFilter, filesSearch, props.filesRefreshSeq, showFullFileManager]);

  // Debounced natural-language schedule preview
  useEffect(() => {
    const raw = schedInput.trim();
    if (!props.open || view !== "automations" || raw.length < 4) {
      setSchedPreview(null);
      return;
    }
    const t = window.setTimeout(() => {
      void api
        .parseSchedule(raw)
        .then((res) => {
          if (res.ok) {
            setSchedPreview({
              cronExpr: res.cronExpr,
              description: res.description,
              nextRunAt: res.nextRunAt,
              kind: res.kind,
              deliveryMode: res.deliveryMode,
            });
          }
        })
        .catch(() => setSchedPreview(null));
    }, 260);
    return () => window.clearTimeout(t);
  }, [props.open, view, schedInput]);

  if (!mounted) return null;

  const runningTasks = props.agentTasks.filter((t) => t.status === "running");
  const queuedTasks = props.agentTasks.filter((t) => t.status === "queued");
  const doneTasks = props.agentTasks.filter((t) => t.status === "done" || t.status === "failed").slice(0, 6);
  const homeAlertCount = props.needsMe.length + runningTasks.length + queuedTasks.length;
  const enabledSchedules = props.autonomy.schedules.filter((s) => s.enabled).length;
  const googleConnected = props.mcp.packs.some((p) => p.provider === "google" && p.connected);
  const githubBuiltInConnected =
    props.mcp.packs.some((p) => p.provider === "github" && p.connected) &&
    !props.mcp.upstreamServers.some((s) => s.presetId?.startsWith("github") || s.name.toLowerCase().includes("github"));
  const connectedApps =
    props.mcp.upstreamServers.length + (googleConnected ? 1 : 0) + (githubBuiltInConnected ? 1 : 0);

  const defaultOrder: RunnerId[] = ["agy", "claude", "codex"];
  const rawOrder = props.config.providerFallbackOrder?.length ? props.config.providerFallbackOrder : defaultOrder;
  const orderedProviderIds: RunnerId[] = [
    ...rawOrder.filter((id) => defaultOrder.includes(id)),
    ...defaultOrder.filter((id) => !rawOrder.includes(id)),
  ];
  const runnerMap = new Map<RunnerId, RunnerHealth>(props.runners.map((r) => [r.id, r]));
  const allSubProviders = orderedProviderIds
    .map((id) => runnerMap.get(id))
    .filter((r): r is RunnerHealth => Boolean(r));
  const installedSubProviders = allSubProviders.filter((r) => r.installed);

  const heroStatusText =
    props.needsMe.length > 0
      ? `${props.needsMe.length} needs you${runningTasks.length > 0 ? ` · ${runningTasks.length} running` : ""}`
      : runningTasks.length > 0
        ? `${runningTasks.length} working now`
        : "All clear";

  const heroStatusTone =
    props.needsMe.length > 0 ? "is-hot" : runningTasks.length > 0 ? "is-accent" : "is-calm";

  const selectedPersonaId =
    PERSONA_OPTIONS.find((p) => p.text.trim() === personaDraft.trim())?.id ?? "custom";

  const navItems: { id: AgentStudioView; icon: string; label: string; count?: number; hot?: boolean }[] = [
    { id: "home", icon: "✦", label: "Home", count: homeAlertCount > 0 ? homeAlertCount : undefined, hot: props.needsMe.length > 0 },
    { id: "files", icon: "📁", label: "Files", count: props.mounts.length > 0 ? props.mounts.length + 1 : undefined },
    { id: "memory", icon: "🧠", label: "Memory", count: props.memories.length > 0 ? props.memories.length : undefined },
    { id: "automations", icon: "⏰", label: "Automations", count: enabledSchedules > 0 ? enabledSchedules : undefined },
    { id: "integrations", icon: "🔌", label: "Integrations", count: connectedApps > 0 ? connectedApps : undefined },
  ];

  const STAGE_META: Record<AgentStudioView, { title: string; sub: string }> = {
    home: { title: "Home", sub: `What needs your attention and what ${props.identity.name} is handling right now` },
    files: { title: "Files", sub: `Everything ${props.identity.name} created, downloaded, or mounted from your laptop` },
    memory: { title: "Memory", sub: `What ${props.identity.name} remembers about you, your rules, and active projects` },
    automations: { title: "Automations", sub: `Routines ${props.identity.name} runs automatically on your schedule` },
    integrations: { title: "Integrations", sub: `Apps ${props.identity.name} can read or act on, plus your encrypted login vault` },
    preferences: { title: "Preferences", sub: "Companion identity, AI brain, voice engine, and safety guardrails" },
  };

  async function flash(msg: string) {
    setNotice(msg);
    props.onRefresh();
  }

  function selectVisualMissionKind(kind: ScheduleKind) {
    setVbKind(kind);
    if (kind === "strategic_monitor") {
      setVbIntervalMode("agent_adaptive");
      setVbDelivery("diff_only");
      setVbLifespan("forever");
      setVbEscalation("auto_expire_silent");
    } else if (kind === "until_resolved") {
      if (vbIntervalMode === "once" || vbIntervalMode === "agent_adaptive") setVbIntervalMode("daily");
      setVbLifespan("max_runs");
      setVbDelivery("always_chat");
      setVbEscalation("escalate_needs_me");
    } else if (kind === "once") {
      setVbIntervalMode("once");
      setVbLifespan("forever");
      setVbDelivery("always_chat");
      setVbEscalation("auto_expire_silent");
    } else {
      if (vbIntervalMode === "once" || vbIntervalMode === "agent_adaptive") setVbIntervalMode("daily");
      setVbLifespan("forever");
      setVbDelivery("always_chat");
      setVbEscalation("auto_expire_silent");
    }
  }

  function buildVisualIntervalSpec(): ScheduleIntervalSpec {
    const [hh, mm] = vbTime.split(":").map((x) => Number(x));
    const hour = typeof hh === "number" && Number.isFinite(hh) ? Math.max(0, Math.min(23, hh)) : 9;
    const minute = typeof mm === "number" && Number.isFinite(mm) ? Math.max(0, Math.min(59, mm)) : 0;
    if (vbIntervalMode === "once") {
      const parsed = Date.parse(vbOnceAt);
      return { mode: "once", runAt: Number.isFinite(parsed) ? parsed : Date.now() + 3_600_000 };
    }
    if (vbIntervalMode === "every_hours") {
      return { mode: "every_hours", everyN: Math.max(1, Math.min(336, vbEveryN)), minute: 0 };
    }
    if (vbIntervalMode === "weekly") {
      return { mode: "weekly", weekdays: vbWeekdays.length > 0 ? vbWeekdays : [1], hour, minute };
    }
    if (vbIntervalMode === "monthly") {
      return { mode: "monthly", dayOfMonth: Math.max(1, Math.min(28, vbDayOfMonth)), hour, minute };
    }
    if (vbIntervalMode === "agent_adaptive") {
      return { mode: "agent_adaptive", hour, minute, cronExpr: `${minute} ${hour} * * 1` };
    }
    return { mode: vbIntervalMode, hour, minute };
  }

  async function handleCreateVisualMission(e: React.FormEvent) {
    e.preventDefault();
    const name = vbName.trim();
    const prompt = vbPrompt.trim() || name;
    if (!name || schedBusy) return;
    setSchedBusy(true);
    try {
      const intervalSpec = buildVisualIntervalSpec();
      const expiresAt =
        vbKind !== "once" && vbLifespan === "until_date" && vbExpiresDate
          ? Date.parse(`${vbExpiresDate}T23:59:59`)
          : null;
      const maxRuns = vbKind !== "once" && vbLifespan === "max_runs" ? Math.max(1, Math.min(100, vbMaxRuns)) : null;
      await api.createMission({
        name,
        prompt,
        kind: vbKind,
        intervalSpec,
        ...(expiresAt && Number.isFinite(expiresAt) ? { expiresAt } : {}),
        ...(maxRuns ? { maxRuns } : {}),
        ...(vbStopCondition.trim() ? { stopCondition: vbStopCondition.trim() } : {}),
        deliveryMode: vbDelivery,
        escalationPolicy: vbEscalation,
        enabled: true,
      });
      setVbName("");
      setVbPrompt("");
      setVbStopCondition("");
      setMissionFilter("active");
      await flash(`Created mission "${name}".`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSchedBusy(false);
    }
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
      setMissionFilter("active");
      await flash(`Created mission "${title}".`);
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

  async function handleSaveIdentity(overridePersona?: string) {
    if (!nameDraft.trim() || savingId) return;
    setSavingId(true);
    try {
      await api.updateIdentity({
        ...props.identity,
        name: nameDraft.trim(),
        personaMarkdown: overridePersona ?? personaDraft,
      });
      await flash("Saved companion settings.");
    } finally {
      setSavingId(false);
    }
  }

  const piRunner = props.runners.find((x) => x.id === "pi");
  const isPiDefault = props.config.activeRunner === "pi";
  const piReady = Boolean(piRunner?.authenticated);
  const dm = props.decisionModel;
  const configuredApiKeys = props.credentials.filter(
    (c) => ["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY"].includes(c.key) && c.configured,
  );
  const activeSubRunner =
    runnerMap.get(isPiDefault ? (installedSubProviders[0]?.id ?? "agy") : props.config.activeRunner) ??
    installedSubProviders[0] ??
    runnerMap.get("agy");

  return (
    <div
      className={`agent-os-layer ${phase === "open" ? "is-open" : ""} ${phase === "closing" ? "is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${props.identity.name} Studio`}
    >
      <div className="agent-os-scrim" onClick={props.onClose} />
      <div className={`agent-os-iris-wave ${phase === "open" ? "is-running" : ""}`} aria-hidden="true" />

      <div className="agent-os-sheet studio-sheet" onClick={(e) => e.stopPropagation()}>
        {/* ═══ LEFT PERSISTENT COMPANION RAIL ═══ */}
        <aside className="studio-rail">
          <div className="studio-hero-card">
            <AgentAvatar3D
              avatarId={props.avatarId}
              state={props.presenceState}
              size={76}
              shape="circle"
              live3d={companionBooted}
              paused={phase !== "open"}
              interactiveOrbit
            />
            <div className="studio-hero-name">{props.identity.name}</div>
            <div className={`studio-hero-status tabular ${heroStatusTone}`}>{heroStatusText}</div>
          </div>

          <nav className="studio-nav" aria-label="Agent Studio Navigation">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`studio-nav-item ${view === item.id ? "is-active" : ""}`}
                onClick={() => {
                  setView(item.id);
                  setNotice(null);
                }}
              >
                <span className="studio-nav-left">
                  <span className="studio-nav-icon" aria-hidden="true">{item.icon}</span>
                  <span>{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span className={`studio-nav-pill tabular ${item.hot ? "is-hot" : ""}`}>
                    {item.count}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="studio-rail-footer">
            <button
              type="button"
              className={`studio-footer-btn ${view === "preferences" ? "is-active" : ""}`}
              onClick={() => {
                setView("preferences");
                setNotice(null);
              }}
            >
              <span>⚙</span>
              <span>Preferences</span>
            </button>
            <button
              type="button"
              className="studio-footer-btn is-icon"
              onClick={props.onToggleTheme}
              title={props.config.theme === "limestone" ? "Switch to Basalt dark theme" : "Switch to Limestone light theme"}
            >
              {props.config.theme === "limestone" ? "☾" : "☀"}
            </button>
          </div>
        </aside>

        {/* ═══ RIGHT CLEAN CONTENT STAGE ═══ */}
        <main className="studio-stage">
          <header className="studio-stage-head">
            <div style={{ minWidth: 0 }}>
              <h2 className="studio-stage-title">{STAGE_META[view].title}</h2>
              <div className="studio-stage-sub">{STAGE_META[view].sub}</div>
            </div>
            <button
              type="button"
              className="studio-close-btn"
              onClick={props.onClose}
              title="Close (Esc)"
              aria-label="Close"
            >
              ✕
            </button>
          </header>

          <div className="studio-stage-body">
            <div key={view} className="agent-os-tab-pane studio-pane">
              {notice && (
                <div className="studio-toast-bar">
                  <span>{notice}</span>
                  <button type="button" className="micro-action-btn" onClick={() => setNotice(null)}>
                    ✕
                  </button>
                </div>
              )}

              {/* ═══ 1. HOME ═══ */}
              {view === "home" && (
                <>
                  {props.needsMe.length > 0 && (() => {
                    const isDraft = (i: NeedsMeItem) => i.kind === "draft_review" || i.kind === "content_review";
                    const isDecision = (i: NeedsMeItem) => i.kind === "decision_choice" || i.kind === "input_needed";
                    const isApproval = (i: NeedsMeItem) =>
                      i.kind === "money_approval" || i.kind === "action_approval" || i.kind === "human_handoff" || i.source === "approval";
                    const filteredNeeds =
                      needsFilter === "drafts"
                        ? props.needsMe.filter(isDraft)
                        : needsFilter === "decisions"
                          ? props.needsMe.filter(isDecision)
                          : needsFilter === "approvals"
                            ? props.needsMe.filter(isApproval)
                            : props.needsMe;
                    return (
                      <section className="os-section">
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                          <h3 className="os-section-title" style={{ marginBottom: 0 }}>Needs you ({props.needsMe.length})</h3>
                          {props.needsMe.length > 1 && (
                            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                              {(
                                [
                                  { id: "all", label: "All" },
                                  { id: "drafts", label: "Drafts & Content" },
                                  { id: "decisions", label: "Decisions & Inputs" },
                                  { id: "approvals", label: "Approvals & Handoffs" },
                                ] as const
                              ).map((f) => (
                                <button
                                  key={f.id}
                                  type="button"
                                  className={`studio-pill ${needsFilter === f.id ? "is-active" : ""}`}
                                  style={{ padding: "3px 8px", fontSize: 11 }}
                                  onClick={() => setNeedsFilter(f.id)}
                                >
                                  {f.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        {filteredNeeds.length === 0 ? (
                          <div className="os-card studio-calm-empty" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                            No items in this category.
                          </div>
                        ) : (
                          filteredNeeds.map((item) => (
                            <NeedsMeCard
                              key={item.id}
                              item={item}
                              agentName={props.identity.name}
                              onResponded={async (summary) => {
                                await flash(summary);
                              }}
                              onReconnectProvider={(rid) => {
                                setView("preferences");
                                setPrefTab("brain");
                                if (rid === "pi") {
                                  setBrainMode("api");
                                } else {
                                  setBrainMode("subscription");
                                  void startBrainAuthAction("login", rid);
                                }
                              }}
                              onOpenScheduleDraft={(title) => {
                                setSchedMode("english");
                                setSchedInput(title);
                                setView("automations");
                                setAutoSubTab("missions");
                              }}
                              onOpenRightTarget={(target) => {
                                props.onClose();
                                props.onOpenRightTarget(target);
                              }}
                              onRefresh={props.onRefresh}
                            />
                          ))
                        )}
                      </section>
                    );
                  })()}

                  <section className="os-section">
                    <h3 className="os-section-title">Working on now</h3>
                    {runningTasks.length === 0 && queuedTasks.length === 0 ? (
                      <div className="os-card studio-calm-empty">
                        <div style={{ fontSize: 14, fontWeight: 650, color: "var(--ink-primary)" }}>
                          All clear — nothing in flight
                        </div>
                        <div style={{ fontSize: 12.5, color: "var(--ink-muted)", marginTop: 3 }}>
                          Ask {props.identity.name} anything in chat; multi-step work runs quietly here while you keep talking.
                        </div>
                      </div>
                    ) : (
                      <>
                        {runningTasks.map((t) => {
                          const pct = typeof t.progressPct === "number" ? Math.max(10, Math.min(98, Math.round(t.progressPct))) : 45;
                          const menuOpen = taskMenuId === t.id;
                          return (
                            <div key={t.id} className="os-card" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ fontSize: 14, fontWeight: 680, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {t.title}
                                  </div>
                                  <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                                    {t.lastProgress || "Working…"}
                                    {t.pendingNotes > 0 ? ` · ${t.pendingNotes} follow-up note${t.pendingNotes > 1 ? "s" : ""}` : ""}
                                  </div>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                                  <button
                                    type="button"
                                    className="micro-action-btn"
                                    style={{ padding: "4px 8px", border: "1px solid var(--border-subtle)" }}
                                    onClick={() => setTaskMenuId(menuOpen ? null : t.id)}
                                    title="Switch AI provider for this task"
                                  >
                                    ⋯
                                  </button>
                                  <button
                                    type="button"
                                    className="neev-btn"
                                    style={{ padding: "5px 11px", fontSize: 12 }}
                                    onClick={async () => {
                                      await api.cancelAgentTask(t.id);
                                      props.onRefresh();
                                    }}
                                  >
                                    Stop
                                  </button>
                                </div>
                              </div>
                              {menuOpen && (
                                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--ink-muted)" }}>
                                  <span>Provider:</span>
                                  <select
                                    className="neev-select"
                                    style={{ width: "auto", padding: "3px 8px", fontSize: 11.5 }}
                                    value={t.providerId}
                                    onChange={async (e) => {
                                      await api.updateAgentTask(t.id, { providerId: e.target.value as RunnerId });
                                      setTaskMenuId(null);
                                      await flash(`Switched "${t.title}" to ${e.target.value}.`);
                                    }}
                                  >
                                    {[...orderedProviderIds, "pi" as RunnerId].map((pid) => {
                                      const r = runnerMap.get(pid);
                                      return (
                                        <option key={pid} value={pid} disabled={!r?.installed && !r?.authenticated && pid !== t.providerId}>
                                          {r?.label ?? pid}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </div>
                              )}
                              <div className="async-bar is-live">
                                <i style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                        {queuedTasks.map((t) => (
                          <div key={t.id} className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {t.title}
                              </div>
                              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                                Queued — starts automatically next
                              </div>
                            </div>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "5px 11px", fontSize: 12 }}
                              onClick={async () => {
                                await api.cancelAgentTask(t.id);
                                props.onRefresh();
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        ))}
                      </>
                    )}
                  </section>

                  {doneTasks.length > 0 && (
                    <section className="os-section">
                      <h3 className="os-section-title">Finished recently</h3>
                      <div className="os-card" style={{ display: "flex", flexDirection: "column", padding: "6px 14px" }}>
                        {doneTasks.map((t, idx) => (
                          <div
                            key={t.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                              padding: "9px 0",
                              borderTop: idx > 0 ? "1px solid var(--border-subtle)" : undefined,
                              fontSize: 13,
                            }}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              <span style={{ color: t.status === "done" ? "var(--pigment-emerald)" : "var(--pigment-vermilion)", marginRight: 8, fontWeight: 700 }}>
                                {t.status === "done" ? "✓" : "✕"}
                              </span>
                              {t.title}
                            </span>
                            <span className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", flexShrink: 0 }}>
                              {formatPastShort(t.finishedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <div className="studio-quick-bar">
                    <button
                      type="button"
                      className="studio-quick-btn"
                      onClick={() => {
                        props.onClose();
                        props.onOpenSearch();
                      }}
                    >
                      ⌘K Search everything
                    </button>
                    <button type="button" className="studio-quick-btn" onClick={() => setView("files")}>
                      📁 Browse files
                    </button>
                    <button type="button" className="studio-quick-btn" onClick={() => setView("automations")}>
                      + New routine
                    </button>
                  </div>
                </>
              )}

              {/* ═══ 2. FILES (FIRST-CLASS NEEV DRIVE) ═══ */}
              {view === "files" && (
                <>
                  {showFullFileManager ? (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                          Manage folders, uploads, and read-only / read-write laptop mounts
                        </span>
                        <button type="button" className="neev-btn" style={{ padding: "5px 12px", fontSize: 12 }} onClick={() => setShowFullFileManager(false)}>
                          ← Back to clean view
                        </button>
                      </div>
                      <FileDrawer
                        open
                        embedded
                        sidebarCollapsed={false}
                        roots={props.driveRoots}
                        mounts={props.mounts}
                        refreshSeq={props.filesRefreshSeq}
                        onClose={() => setShowFullFileManager(false)}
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
                    </>
                  ) : (
                    <>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <input
                          className="neev-input"
                          style={{ flex: 1, minWidth: 200 }}
                          placeholder="Search filenames or inside PDFs, Excel, Word & notes…"
                          value={filesSearch}
                          onChange={(e) => setFilesSearch(e.target.value)}
                        />
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "7px 12px", fontSize: 12 }}
                          onClick={() => setShowFullFileManager(true)}
                        >
                          + Mount / Upload
                        </button>
                      </div>

                      <div className="studio-pill-bar">
                        {(
                          [
                            { id: "all", label: "Recent" },
                            { id: "inbox", label: "Inbox" },
                            { id: "docs", label: "Docs" },
                            { id: "products", label: "Products (3D)" },
                            { id: "downloads", label: "Downloads" },
                          ] as const
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            className={`studio-pill ${filesFilter === f.id && !filesSearch.trim() ? "is-active" : ""}`}
                            onClick={() => {
                              setFilesSearch("");
                              setFilesFilter(f.id);
                            }}
                          >
                            {f.label}
                          </button>
                        ))}
                        {filesFilter === "products" && (
                          <button
                            type="button"
                            className="neev-btn neev-btn-accent"
                            style={{ marginLeft: "auto", padding: "5px 12px", fontSize: 11.5 }}
                            disabled={props.tvashterStarting}
                            onClick={() => {
                              props.onClose();
                              props.onOpenTvashter();
                            }}
                          >
                            🧊 {props.tvashterStarting ? "Starting 3D Studio…" : "Open 3D Studio"}
                          </button>
                        )}
                      </div>

                      {contentHits.length > 0 && (
                        <section className="os-section">
                          <h3 className="os-section-title">Matches inside files ({contentHits.length})</h3>
                          {contentHits.map((hit) => (
                            <div key={`${hit.rootId}:${hit.relPath}`} className="studio-file-row">
                              <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0, flex: 1 }}>
                                <div className="studio-file-icon">{iconForFile(hit.ext, "file", hit.relPath)}</div>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 660, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {hit.name}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                                    {hit.snippet}
                                  </div>
                                </div>
                              </div>
                              <button
                                type="button"
                                className="neev-btn"
                                style={{ padding: "5px 11px", fontSize: 12, flexShrink: 0 }}
                                onClick={() => {
                                  props.onClose();
                                  props.onOpenFileInBrowser(hit.rootId, hit.relPath);
                                }}
                              >
                                Open
                              </button>
                            </div>
                          ))}
                        </section>
                      )}

                      <section className="os-section">
                        <h3 className="os-section-title">
                          {filesSearch.trim() ? `Filename matches (${driveEntries.length})` : filesFilter === "all" ? "Workspace files" : `workspace/${filesFilter}`}
                        </h3>
                        {filesLoading ? (
                          <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                            Loading files…
                          </div>
                        ) : driveEntries.length === 0 ? (
                          <div className="os-card studio-calm-empty">
                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>No files here yet</div>
                            <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                              Drop any PDF, spreadsheet, image, or document into chat — or mount a local folder.
                            </div>
                          </div>
                        ) : (
                          driveEntries.map((entry) => {
                            const isProductDir = entry.kind === "dir" && entry.relPath.startsWith("products");
                            return (
                              <div key={`${entry.rootId}:${entry.relPath}`} className="studio-file-row">
                                <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0, flex: 1 }}>
                                  <div className="studio-file-icon">{iconForFile(entry.ext, entry.kind, entry.relPath)}</div>
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontWeight: 660, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {entry.name}
                                    </div>
                                    <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1 }}>
                                      {entry.relPath}
                                      {entry.kind === "file" && entry.sizeBytes > 0 ? ` · ${formatFileSize(entry.sizeBytes)}` : ""}
                                      {` · ${formatPastShort(entry.mtimeMs)}`}
                                    </div>
                                  </div>
                                </div>
                                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                                  {isProductDir ? (
                                    <button
                                      type="button"
                                      className="neev-btn neev-btn-accent"
                                      style={{ padding: "5px 11px", fontSize: 12 }}
                                      onClick={() => {
                                        props.onClose();
                                        props.onOpenTvashter();
                                      }}
                                    >
                                      Open 3D Studio
                                    </button>
                                  ) : entry.kind === "file" ? (
                                    <>
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        style={{ padding: "5px 11px", fontSize: 12 }}
                                        onClick={() => {
                                          props.onClose();
                                          props.onOpenFileInBrowser(entry.rootId, entry.relPath);
                                        }}
                                      >
                                        Open
                                      </button>
                                      <button
                                        type="button"
                                        className="micro-action-btn"
                                        style={{ padding: "5px 9px" }}
                                        onClick={() => {
                                          props.onAttachFileToChat(entry);
                                          props.onClose();
                                        }}
                                      >
                                        Attach
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      className="neev-btn"
                                      style={{ padding: "5px 11px", fontSize: 12 }}
                                      onClick={() => setShowFullFileManager(true)}
                                    >
                                      Browse
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </section>

                      {props.mounts.length > 0 && (
                        <div style={{ fontSize: 12, color: "var(--ink-muted)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <span>
                            Mounted folders: {props.mounts.map((m) => `${m.label} (${m.access.toUpperCase()})`).join(", ")}
                          </span>
                          <button type="button" className="micro-action-btn" style={{ color: "var(--agent-accent)" }} onClick={() => setShowFullFileManager(true)}>
                            Manage mounts →
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {/* ═══ 3. MEMORY (CLEAN, HUMAN-READABLE) ═══ */}
              {view === "memory" && (
                <>
                  <form
                    style={{ display: "flex", gap: 8, alignItems: "center" }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!memInput.trim()) return;
                      await api.addMemory(memInput.trim(), "immutable", memCategory);
                      setMemInput("");
                      await flash("Saved to permanent memory.");
                    }}
                  >
                    <select
                      className="neev-select"
                      style={{ width: 118, padding: "8px 9px", fontSize: 12 }}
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
                      placeholder={`Teach ${props.identity.name} something to always remember…`}
                      value={memInput}
                      onChange={(e) => setMemInput(e.target.value)}
                    />
                    <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "8px 14px", fontSize: 12 }} disabled={!memInput.trim()}>
                      Remember
                    </button>
                  </form>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <div className="studio-pill-bar">
                      {(
                        [
                          { id: "all", label: `Everything (${props.memories.length})` },
                          { id: "rules", label: "Rules" },
                          { id: "projects", label: "Projects" },
                          {
                            id: "triggers",
                            label: `🔔 Triggers (${props.memoryOverview?.archiveStats?.prospectiveActiveCount ?? prospectiveList.filter((x) => x.status === "active").length})`,
                          },
                          {
                            id: "entities",
                            label: `Entities (${props.memoryOverview?.archiveStats?.totalEntities ?? entityList.length})`,
                          },
                          { id: "episodes", label: `Past Work (${(props.episodes ?? []).length})` },
                          {
                            id: "archive",
                            label: `Cold Archive (${props.memoryOverview?.memoryBudget?.archivedCount ?? archivedMemories.length})`,
                          },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`studio-pill ${memFilter === p.id ? "is-active" : ""}`}
                          onClick={() => setMemFilter(p.id)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <input
                      className="neev-input"
                      style={{ width: 175, padding: "5px 10px", fontSize: 12 }}
                      placeholder="Filter memory…"
                      value={memSearch}
                      onChange={(e) => setMemSearch(e.target.value)}
                    />
                  </div>

                  {memFilter === "triggers" ? (
                    <div className="os-section">
                      <form
                        className="os-card"
                        style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: "10px 12px" }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!pmTriggerInput.trim() || !pmActionInput.trim()) return;
                          const res = await api.addProspectiveMemory({
                            triggerText: pmTriggerInput.trim(),
                            actionNote: pmActionInput.trim(),
                          });
                          setProspectiveList((prev) => [res.prospective, ...prev.filter((x) => x.id !== res.prospective.id)]);
                          setPmTriggerInput("");
                          setPmActionInput("");
                          await flash(`Set prospective trigger for "${res.prospective.triggerText}".`);
                        }}
                      >
                        <input
                          className="neev-input"
                          style={{ flex: "1 1 170px", fontSize: 12 }}
                          placeholder="When we talk about… (e.g. LinkedIn, Rahul)"
                          value={pmTriggerInput}
                          onChange={(e) => setPmTriggerInput(e.target.value)}
                        />
                        <input
                          className="neev-input"
                          style={{ flex: "2 1 240px", fontSize: 12 }}
                          placeholder="Remind me / do… (e.g. update portfolio URL)"
                          value={pmActionInput}
                          onChange={(e) => setPmActionInput(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="neev-btn neev-btn-accent"
                          style={{ padding: "7px 13px", fontSize: 12 }}
                          disabled={!pmTriggerInput.trim() || !pmActionInput.trim()}
                        >
                          Set Trigger
                        </button>
                      </form>
                      {prospectiveList
                        .filter((pm) => {
                          const q = memSearch.trim().toLowerCase();
                          return !q || pm.triggerText.toLowerCase().includes(q) || pm.actionNote.toLowerCase().includes(q);
                        })
                        .map((pm) => (
                          <div key={pm.id} className="os-card os-mem-row">
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", marginBottom: 3 }}>
                                <span className={`os-mem-tier ${pm.status === "active" ? "is-immutable" : ""}`}>
                                  {pm.status === "active" ? "🔔 armed" : pm.status}
                                </span>
                                <strong style={{ fontSize: 13 }}>When: {pm.triggerText}</strong>
                              </div>
                              <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
                                → {pm.actionNote}
                              </div>
                              <div className="os-mem-meta tabular">
                                <span>Set {formatPastShort(pm.createdAt)}</span>
                                {pm.triggeredAt && <span>· Triggered {formatPastShort(pm.triggeredAt)}</span>}
                              </div>
                            </div>
                            <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                              {pm.status === "active" && (
                                <button
                                  type="button"
                                  className="neev-btn"
                                  style={{ padding: "4px 9px", fontSize: 11 }}
                                  onClick={async () => {
                                    await api.dismissProspectiveMemory(pm.id);
                                    setProspectiveList((prev) =>
                                      prev.map((x) => (x.id === pm.id ? { ...x, status: "dismissed" } : x)),
                                    );
                                    props.onRefresh();
                                  }}
                                >
                                  Dismiss
                                </button>
                              )}
                              <button
                                type="button"
                                className="micro-action-btn"
                                title="Delete trigger"
                                onClick={async () => {
                                  await api.deleteProspectiveMemory(pm.id);
                                  setProspectiveList((prev) => prev.filter((x) => x.id !== pm.id));
                                  props.onRefresh();
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      {prospectiveList.length === 0 && (
                        <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                          No prospective triggers yet. Say &ldquo;Next time we talk about X, remind me to Y&rdquo; in chat — or add one above. Triggers fire automatically in chat and on matching live Gmail/GitHub signals!
                        </div>
                      )}
                    </div>
                  ) : memFilter === "entities" ? (
                    <div className="os-section">
                      <div className="os-card" style={{ padding: "10px 12px", display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {entityList
                          .filter((e) => !memSearch.trim() || e.entityNorm.includes(memSearch.trim().toLowerCase()))
                          .slice(0, 32)
                          .map((ent) => {
                            const active = selectedDossier?.entityNorm === ent.entityNorm;
                            return (
                              <button
                                key={ent.entityNorm}
                                type="button"
                                className={`studio-pill ${active ? "is-active" : ""}`}
                                style={{ fontSize: 11.5, padding: "4px 10px" }}
                                onClick={async () => {
                                  const res = await api.entityDossier(ent.entity);
                                  setSelectedDossier(res.dossier);
                                }}
                              >
                                {ent.entity}
                                <span style={{ opacity: 0.65, marginLeft: 5 }}>
                                  {ent.mentionCount}
                                  {ent.edgeCount > 0 ? ` · ${ent.edgeCount}↗` : ""}
                                </span>
                              </button>
                            );
                          })}
                        {entityList.length === 0 && (
                          <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                            Entities (people, projects, companies, filenames) appear here automatically as you chat.
                          </span>
                        )}
                      </div>
                      {selectedDossier && (
                        <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px" }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <strong style={{ fontSize: 14 }}>Entity Dossier: {selectedDossier.entity}</strong>
                            <button type="button" className="micro-action-btn" onClick={() => setSelectedDossier(null)}>
                              ✕
                            </button>
                          </div>
                          {selectedDossier.edges.length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <div className="os-section-title" style={{ marginBottom: 2 }}>Knowledge Graph Links</div>
                              {selectedDossier.edges.slice(0, 8).map((ed) => (
                                <div key={ed.id} style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                                  <strong>{ed.srcEntity}</strong>{" "}
                                  <span className="os-mem-tier">{ed.relation.replace(/_/g, " ")}</span>{" "}
                                  <strong>{ed.dstEntity}</strong>
                                </div>
                              ))}
                            </div>
                          )}
                          {selectedDossier.memories.length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <div className="os-section-title" style={{ marginBottom: 2 }}>Curated Memories ({selectedDossier.memories.length})</div>
                              {selectedDossier.memories.slice(0, 5).map((m) => (
                                <div key={m.id} style={{ fontSize: 12, color: "var(--ink-primary)", lineHeight: 1.45 }}>
                                  • {m.content}
                                </div>
                              ))}
                            </div>
                          )}
                          {selectedDossier.recentEvents.length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <div className="os-section-title" style={{ marginBottom: 2 }}>Recent Mentions ({selectedDossier.recentEvents.length})</div>
                              {selectedDossier.recentEvents.slice(0, 5).map((ev) => (
                                <div key={ev.id} style={{ fontSize: 11.5, color: "var(--ink-muted)", lineHeight: 1.45 }}>
                                  <span className="tabular">[{new Date(ev.createdAt).toLocaleDateString()} · {ev.role}]</span>{" "}
                                  {ev.content.slice(0, 160)}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : memFilter === "episodes" ? (
                    <div className="os-section">
                      {(props.episodes ?? [])
                        .filter((ep) => {
                          const q = memSearch.trim().toLowerCase();
                          return !q || ep.title.toLowerCase().includes(q) || ep.summary.toLowerCase().includes(q);
                        })
                        .slice(0, 16)
                        .map((ep) => (
                          <div key={ep.id} className="os-card os-mem-row">
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 3 }}>
                                <span className="os-mem-cat">{ep.kind}</span>
                                <strong style={{ fontSize: 13 }}>{ep.title}</strong>
                                <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                  {new Date(ep.createdAt).toLocaleDateString()}
                                </span>
                              </div>
                              <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.5 }}>{ep.summary}</div>
                            </div>
                            <button
                              type="button"
                              className="micro-action-btn"
                              title="Forget"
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
                        <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                          Completed work and key conversations will appear here automatically.
                        </div>
                      )}
                    </div>
                  ) : memFilter === "archive" ? (
                    <div className="os-section">
                      {archivedMemories
                        .filter((m) => {
                          const q = memSearch.trim().toLowerCase();
                          return !q || m.content.toLowerCase().includes(q) || m.category.toLowerCase().includes(q);
                        })
                        .slice(0, 30)
                        .map((m) => (
                          <div key={m.id} className="os-card os-mem-row">
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "flex-start", gap: 9 }}>
                                <span className={`os-mem-cat is-${m.category}`}>{m.category}</span>
                                <span style={{ fontSize: 13, lineHeight: 1.5, color: "var(--ink-secondary)" }}>{m.content}</span>
                              </div>
                              <div className="os-mem-meta tabular">
                                <span className="os-mem-tier">{m.permanence}</span>
                                <span>Archived · {formatPastShort(m.lastUsedAt)}</span>
                                {(m.recallCount ?? 0) > 0 && <span>recalled {m.recallCount}×</span>}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5, flexShrink: 0 }}
                              onClick={async () => {
                                await api.restoreMemory(m.id);
                                setArchivedMemories((prev) => prev.filter((x) => x.id !== m.id));
                                await flash("Restored memory back to active curated memory.");
                              }}
                            >
                              Restore
                            </button>
                          </div>
                        ))}
                      {archivedMemories.length === 0 && (
                        <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                          No archived memories yet. When old unused memories fade or make room for newer ones, they move here safely for 1-click restore.
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="os-section">
                      {props.memories
                        .filter((m) => {
                          if (memFilter === "rules" && !["preference", "constraint", "boundary", "correction"].includes(m.category)) return false;
                          if (memFilter === "projects" && !["project", "person", "fact", "founder_fact"].includes(m.category)) return false;
                          const q = memSearch.trim().toLowerCase();
                          return !q || m.content.toLowerCase().includes(q) || m.category.toLowerCase().includes(q);
                        })
                        .slice(0, 24)
                        .map((m) => {
                          const pinned = m.permanence === "immutable";
                          const strengthPct = pinned
                            ? 100
                            : Math.max(5, Math.min(100, Math.round((m.effectiveStrength ?? m.strength ?? 1) * 100)));
                          const tierLabel =
                            m.permanence === "immutable"
                              ? "∞ pinned"
                              : m.permanence === "long"
                                ? "180d long"
                                : m.permanence === "medium"
                                  ? "45d med"
                                  : "10d short";
                          const fillTone = strengthPct >= 65 ? "" : strengthPct >= 35 ? "is-mid" : "is-low";
                          return (
                            <div key={m.id} className="os-card os-mem-row">
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: "flex", alignItems: "flex-start", gap: 9 }}>
                                  <span className={`os-mem-cat is-${m.category}`}>{m.category}</span>
                                  <span style={{ fontSize: 13, lineHeight: 1.5 }}>{m.content}</span>
                                </div>
                                <div className="os-mem-meta tabular">
                                  <span className={`os-mem-tier ${pinned ? "is-immutable" : ""}`}>{tierLabel}</span>
                                  <span className="os-mem-strength" title={`Memory strength: ${strengthPct}% (recalled ${m.recallCount ?? 0} times)`}>
                                    <span className="os-mem-strength-track">
                                      <span className={`os-mem-strength-fill ${fillTone}`} style={{ width: `${strengthPct}%` }} />
                                    </span>
                                    <span>{strengthPct}%</span>
                                  </span>
                                  {(m.recallCount ?? 0) > 0 && <span>recalled {m.recallCount}×</span>}
                                </div>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  className={`micro-action-btn os-mem-pin ${pinned ? "is-pinned" : ""}`}
                                  title={pinned ? "Pinned forever (click to unpin)" : "Pin forever (never decays)"}
                                  onClick={async () => {
                                    if (pinned) {
                                      await api.updateMemory(m.id, { permanence: "long" });
                                    } else {
                                      await api.pinMemory(m.id);
                                    }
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
                      {props.memories.length === 0 && (
                        <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                          No memories saved yet. Teach {props.identity.name} a preference above or just chat normally.
                        </div>
                      )}
                    </div>
                  )}

                  {/* Collapsible Memory Health — Curated Memory Cap, Dynamic Context Budget & 4-Axis Archive */}
                  {props.memoryOverview && (
                    <details className="studio-disclosure">
                      <summary>
                        Memory health ·{" "}
                        <span style={{ color: "var(--pigment-emerald)" }}>Healthy</span> ·{" "}
                        {props.memoryOverview.memoryBudget
                          ? `Curated ${(props.memoryOverview.memoryBudget.usedTokens / 1000).toFixed(1)}k/${Math.round(props.memoryOverview.memoryBudget.capTokens / 1000)}k · `
                          : ""}
                        Context {props.memoryOverview.budget.pct}% ·{" "}
                        {props.memoryOverview.archiveStats
                          ? `${props.memoryOverview.archiveStats.totalTopics} topics`
                          : "auto-organizes nightly"}
                      </summary>
                      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
                        {/* Curated Memory Cap (6k / 8k / 10k) */}
                        {props.memoryOverview.memoryBudget && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                              <span className="tabular" style={{ fontSize: 12 }}>
                                <strong>Curated Memory:</strong>{" "}
                                {(props.memoryOverview.memoryBudget.usedTokens / 1000).toFixed(1)}k /{" "}
                                {Math.round(props.memoryOverview.memoryBudget.capTokens / 1000)}k tok ({props.memoryOverview.memoryBudget.pct}%) ·{" "}
                                {props.memoryOverview.memoryBudget.activeCount} active · {props.memoryOverview.memoryBudget.archivedCount} archived
                              </span>
                              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                {[6000, 8000, 10000].map((cap) => {
                                  const isCur = (props.config.memoryBudgetTokens ?? 8000) === cap;
                                  return (
                                    <button
                                      key={cap}
                                      type="button"
                                      className={`studio-pill ${isCur ? "is-active" : ""}`}
                                      style={{ padding: "2px 8px", fontSize: 11 }}
                                      disabled={savingBudget}
                                      onClick={async () => {
                                        setSavingBudget(true);
                                        try {
                                          await api.updateConfig({ memoryBudgetTokens: cap });
                                          await flash(`Curated memory cap set to ${cap / 1000}k tokens.`);
                                        } finally {
                                          setSavingBudget(false);
                                        }
                                      }}
                                    >
                                      {cap / 1000}k
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                            <div className="os-ctx-bar">
                              <div
                                className={`os-ctx-fill ${props.memoryOverview.memoryBudget.pct >= 85 ? "is-hot" : ""}`}
                                style={{ width: `${Math.max(2, props.memoryOverview.memoryBudget.pct)}%` }}
                              />
                            </div>
                            <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                              ∞ {props.memoryOverview.memoryBudget.byTier.immutable} pinned · {props.memoryOverview.memoryBudget.byTier.long} long (180d) · {props.memoryOverview.memoryBudget.byTier.medium} med (45d) · {props.memoryOverview.memoryBudget.byTier.short} short (10d)
                            </div>
                          </div>
                        )}

                        {/* Dynamic Working Context Budget */}
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                          <span className="tabular" style={{ fontSize: 12 }}>
                            <strong>Working Context:</strong>{" "}
                            {(props.memoryOverview.budget.usedTokens / 1000).toFixed(1)}k /{" "}
                            {Math.round(props.memoryOverview.budget.targetBudgetTokens / 1000)}k tok (auto-scales to {Math.round(props.memoryOverview.budget.modelWindow / 1000)}k model window) ·{" "}
                            {props.memoryOverview.budget.rawTurnsCount} raw turns
                          </span>
                          <div style={{ display: "flex", gap: 6 }}>
                            {props.memoryOverview.budget.latestCompaction && (
                              <button type="button" className="neev-btn" style={{ padding: "4px 10px", fontSize: 11.5 }} onClick={() => setShowCheckpoint((v) => !v)}>
                                {showCheckpoint ? "Hide checkpoint" : "View checkpoint"}
                              </button>
                            )}
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              disabled={compacting || props.memoryOverview.budget.rawTurnsCount < 4}
                              onClick={async () => {
                                setCompacting(true);
                                try {
                                  const res = await api.compactContext();
                                  await flash(res.compacted ? "Compacted older raw turns." : "Not enough raw turns to compact yet.");
                                } finally {
                                  setCompacting(false);
                                }
                              }}
                            >
                              {compacting ? "Compacting…" : "Compact now"}
                            </button>
                            <button
                              type="button"
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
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
                              {consolidating ? "Organizing…" : "Organize now"}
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
                            <div style={{ fontSize: 12, lineHeight: 1.5, color: "var(--ink-primary)" }}>
                              {props.memoryOverview.budget.latestCompaction.summary}
                            </div>
                          </div>
                        )}

                        {/* 4-Axis Archive Stats */}
                        {props.memoryOverview.archiveStats && (
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                            <span className="tabular" style={{ fontSize: 12 }}>
                              <strong>4-Axis Archive:</strong>{" "}
                              {props.memoryOverview.archiveStats.totalTopics} topics ·{" "}
                              {props.memoryOverview.archiveStats.totalEpisodes} episodes ·{" "}
                              {props.memoryOverview.archiveStats.totalEntities} entities ·{" "}
                              {props.memoryOverview.archiveStats.unsortedEvents} unsorted
                            </span>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              disabled={organizingTopics}
                              onClick={async () => {
                                setOrganizingTopics(true);
                                try {
                                  const res = await api.organizeTopics();
                                  await flash(res.summary.notes);
                                } finally {
                                  setOrganizingTopics(false);
                                }
                              }}
                            >
                              {organizingTopics ? "Filing…" : "File topics now"}
                            </button>
                          </div>
                        )}

                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <span className="tabular">
                            Semantic recall:{" "}
                            <strong>{props.memoryOverview.embeddings.ready ? "Local ONNX MiniLM" : "Hybrid Lexical + FTS5"}</strong> (
                            {props.memoryOverview.embeddings.indexedCount} indexed)
                          </span>
                          {!props.memoryOverview.embeddings.ready && (
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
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
                              {props.memoryOverview.embeddings.downloading ? "Downloading…" : "Enable ONNX vectors (~23 MB)"}
                            </button>
                          )}
                        </div>

                        {props.memoryOverview.classifierHealth && (
                          <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
                            <strong>Classifier health:</strong>{" "}
                            {props.memoryOverview.classifierHealth.llmCalls} LLM ·{" "}
                            {props.memoryOverview.classifierHealth.retries} retries ·{" "}
                            <span style={{ color: props.memoryOverview.classifierHealth.fallbackCalls > 0 ? "#d9822b" : "var(--pigment-emerald)" }}>
                              {props.memoryOverview.classifierHealth.fallbackCalls} fallbacks
                            </span>
                            {props.memoryOverview.classifierHealth.lastFallbackReason
                              ? ` (last: ${props.memoryOverview.classifierHealth.lastFallbackReason})`
                              : ""}
                          </div>
                        )}

                        {brainCommits.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 5, borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
                            <div className="tabular" style={{ fontSize: 11.5 }}>
                              <strong>Brain Time-Travel (Git History):</strong> {brainCommits.length} snapshot(s)
                            </div>
                            {brainCommits.slice(0, 4).map((c, idx) => (
                              <div
                                key={c.sha}
                                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 11.5 }}
                              >
                                <span className="tabular" style={{ color: "var(--ink-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  <code style={{ fontSize: 10.5, opacity: 0.75 }}>{c.sha}</code> · {c.message}
                                </span>
                                {idx > 0 && (
                                  <button
                                    type="button"
                                    className="neev-btn"
                                    style={{ padding: "2px 8px", fontSize: 10.5, flexShrink: 0 }}
                                    disabled={restoringSha === c.sha}
                                    onClick={async () => {
                                      setRestoringSha(c.sha);
                                      try {
                                        const res = await api.restoreMemoryHistory(c.sha);
                                        setBrainCommits(res.commits ?? []);
                                        await flash(`Restored brain snapshot ${c.sha} (${res.restoredFiles.length} files).`);
                                      } finally {
                                        setRestoringSha(null);
                                      }
                                    }}
                                  >
                                    {restoringSha === c.sha ? "Restoring…" : "Restore"}
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {props.memoryOverview.lastSleepRun && !props.memoryOverview.lastSleepRun.undone && (
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
                            <span>Last cleanup: {props.memoryOverview.lastSleepRun.notes}</span>
                            <button
                              type="button"
                              className="micro-action-btn"
                              style={{ color: "var(--pigment-vermilion)" }}
                              onClick={async () => {
                                await api.undoSleepRun(props.memoryOverview!.lastSleepRun!.id);
                                await flash("Undid last cleanup.");
                              }}
                            >
                              Undo
                            </button>
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </>
              )}

              {/* ═══ 4. AUTOMATIONS ═══ */}
              {view === "automations" && (
                <>
                  <div className="studio-pill-bar">
                    <button
                      type="button"
                      className={`studio-pill ${autoSubTab === "missions" ? "is-active" : ""}`}
                      onClick={() => setAutoSubTab("missions")}
                    >
                      ⏰ Missions &amp; Routines ({props.autonomy.schedules.length})
                    </button>
                    <button
                      type="button"
                      className={`studio-pill ${autoSubTab === "triggers" ? "is-active" : ""}`}
                      onClick={() => setAutoSubTab("triggers")}
                    >
                      ⚡ Triggers, Webhooks &amp; MCP Watchers ({props.autonomy.triggers.length + (props.autonomy.webhooks?.length ?? 0) + (props.autonomy.mcpWatchers?.length ?? 0)})
                    </button>
                  </div>

                  {autoSubTab === "triggers" ? (
                    <TriggersHubPanel
                      agentName={props.identity.name}
                      autonomy={props.autonomy}
                      mcp={props.mcp}
                      onFlash={flash}
                      onRefresh={props.onRefresh}
                    />
                  ) : (
                    <>
                  {/* PROACTIVE WAKE-UP TRIAGE (DRAFT & ASK) */}
                  {(() => {
                    const hb = props.autonomy.heartbeat;
                    const triageOn = hb.proactiveTriageEnabled !== false;
                    const activeSources = new Set(hb.proactiveSources ?? ["gmail", "calendar", "github"]);
                    const sourceDefs: { id: "gmail" | "calendar" | "github"; label: string }[] = [
                      { id: "gmail", label: "Gmail" },
                      { id: "calendar", label: "Calendar" },
                      { id: "github", label: "GitHub" },
                    ];
                    const toggleSource = async (src: "gmail" | "calendar" | "github") => {
                      const next = new Set(activeSources);
                      if (next.has(src)) {
                        if (next.size <= 1) return;
                        next.delete(src);
                      } else {
                        next.add(src);
                      }
                      await scheduleApi("/heartbeat", "PATCH", { proactiveSources: Array.from(next) });
                      props.onRefresh();
                    };
                    return (
                      <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 14, fontWeight: 700 }}>⚡ Proactive Wake-Up (Draft &amp; Ask)</span>
                              <span className="neev-badge" style={{ color: triageOn ? "var(--pigment-emerald)" : "var(--ink-muted)" }}>
                                {triageOn ? "Draft-only · Safe" : "Off"}
                              </span>
                            </div>
                            <div style={{ fontSize: 12.25, color: "var(--ink-secondary)", lineHeight: 1.45, marginTop: 3 }}>
                              {props.identity.name} filters out promos &amp; newsletters automatically, wakes up on actionable emails or events, saves Gmail drafts or preps answers, and asks you in chat before sending anything.
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={triageOn}
                            className={`os-switch ${triageOn ? "is-on" : ""}`}
                            onClick={async () => {
                              await scheduleApi("/heartbeat", "PATCH", { proactiveTriageEnabled: !triageOn });
                              props.onRefresh();
                              await flash(!triageOn ? `Proactive Wake-Up enabled for ${props.identity.name}.` : "Proactive Wake-Up paused.");
                            }}
                            title={triageOn ? "Pause Proactive Wake-Up" : "Enable Proactive Wake-Up"}
                          >
                            <i />
                          </button>
                        </div>

                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            {sourceDefs.map((s) => {
                              const on = activeSources.has(s.id);
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  className={`studio-pill ${on && triageOn ? "is-active" : ""}`}
                                  style={{ padding: "4px 10px", fontSize: 11.5, opacity: triageOn ? 1 : 0.55 }}
                                  disabled={!triageOn}
                                  onClick={() => void toggleSource(s.id)}
                                >
                                  {on ? "✓ " : ""}{s.label}
                                </button>
                              );
                            })}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                            <label className="tabular" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, color: "var(--ink-muted)" }}>
                              <span>Quiet (away):</span>
                              <select
                                className="neev-input"
                                style={{ padding: "2px 6px", fontSize: 11.5, width: "auto" }}
                                value={hb.quietStartHour === hb.quietEndHour ? "off" : `${hb.quietStartHour}-${hb.quietEndHour}`}
                                onChange={async (e) => {
                                  const v = e.target.value;
                                  const [start, end] = v === "off" ? [0, 0] : v.split("-").map(Number);
                                  await scheduleApi("/heartbeat", "PATCH", { quietStartHour: start, quietEndHour: end });
                                  props.onRefresh();
                                }}
                              >
                                <option value="22-7">22:00–07:00</option>
                                <option value="23-7">23:00–07:00</option>
                                <option value="0-7">00:00–07:00</option>
                                <option value="1-8">01:00–08:00</option>
                                <option value="off">Off (24/7)</option>
                              </select>
                            </label>
                            <button
                              type="button"
                              className="neev-btn"
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                              disabled={!triageOn}
                              onClick={async () => {
                                const res = (await scheduleApi("/proactive/check-now", "POST", {})) as {
                                  woken?: boolean;
                                  note?: string;
                                };
                                props.onRefresh();
                                await flash(res.woken ? `${props.identity.name} woke up on new signals!` : res.note || "All clear right now.");
                              }}
                            >
                              Check now
                            </button>
                          </div>
                        </div>

                        <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                          Stays awake while you&apos;re using Neev · holds overnight signals until morning{hb.proactiveLastSummary ? ` · ${hb.proactiveLastSummary}` : ""}
                        </div>
                      </div>
                    );
                  })()}

                  <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 680 }}>Schedule a wake-up or autonomous mission</div>
                        <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                          Pick an interval visually, let {props.identity.name} adapt cadence, or describe it in plain English (or right in chat).
                        </div>
                      </div>
                      <div style={{ display: "inline-flex", gap: 4, background: "var(--surface-2)", padding: 3, borderRadius: 10 }}>
                        <button
                          type="button"
                          className={`studio-pill ${schedMode === "visual" ? "is-active" : ""}`}
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={() => setSchedMode("visual")}
                        >
                          🎛 Visual Builder
                        </button>
                        <button
                          type="button"
                          className={`studio-pill ${schedMode === "english" ? "is-active" : ""}`}
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={() => setSchedMode("english")}
                        >
                          ✨ Quick English
                        </button>
                      </div>
                    </div>

                    {schedMode === "visual" ? (
                      <form style={{ display: "flex", flexDirection: "column", gap: 11 }} onSubmit={(e) => void handleCreateVisualMission(e)}>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 8 }}>
                          <input
                            className="neev-input"
                            placeholder='Mission title (e.g. "Follow up on next week events" or "Competitor pricing radar")'
                            value={vbName}
                            onChange={(e) => setVbName(e.target.value)}
                          />
                          <textarea
                            className="neev-input"
                            rows={2}
                            style={{ resize: "vertical", minHeight: 54 }}
                            placeholder={`What should ${props.identity.name} do on each wake-up? (e.g. "Ask me which event to attend until I pick one" or "Check top 3 competitors and only notify if pricing changed")`}
                            value={vbPrompt}
                            onChange={(e) => setVbPrompt(e.target.value)}
                          />
                        </div>

                        {/* Mission Type */}
                        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                          <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                            Mission type
                          </div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {(
                              [
                                { id: "recurring", label: "🔁 Recurring" },
                                { id: "until_resolved", label: "⏳ Until Resolved" },
                                { id: "strategic_monitor", label: "🔭 Strategic Monitor" },
                                { id: "once", label: "⏰ One-Time" },
                              ] as const
                            ).map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                className={`studio-pill ${vbKind === item.id ? "is-active" : ""}`}
                                style={{ padding: "5px 10px", fontSize: 12 }}
                                onClick={() => selectVisualMissionKind(item.id)}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Wake-Up Interval Selector */}
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                            Wake-up interval
                          </div>
                          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                            {(
                              [
                                { id: "every_hours", label: "Every N hrs" },
                                { id: "daily", label: "Daily" },
                                { id: "weekdays", label: "Weekdays" },
                                { id: "weekly", label: "Weekly" },
                                { id: "monthly", label: "Monthly" },
                                { id: "once", label: "One-Time" },
                                { id: "agent_adaptive", label: "✨ Agent Decides" },
                              ] as const
                            ).map((iv) => (
                              <button
                                key={iv.id}
                                type="button"
                                className={`studio-pill ${vbIntervalMode === iv.id ? "is-active" : ""}`}
                                style={{ padding: "4px 9px", fontSize: 11.5 }}
                                onClick={() => {
                                  setVbIntervalMode(iv.id);
                                  if (iv.id === "once") setVbKind("once");
                                  else if (vbKind === "once") setVbKind("recurring");
                                }}
                              >
                                {iv.label}
                              </button>
                            ))}
                          </div>

                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
                            {vbIntervalMode === "every_hours" && (
                              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <span style={{ color: "var(--ink-muted)" }}>Every</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={336}
                                  className="neev-input"
                                  style={{ width: 72, padding: "4px 8px" }}
                                  value={vbEveryN}
                                  onChange={(e) => setVbEveryN(Math.max(1, Number(e.target.value) || 1))}
                                />
                                <span style={{ color: "var(--ink-muted)" }}>
                                  hour(s){vbEveryN >= 24 && vbEveryN % 24 === 0 ? ` (${vbEveryN / 24}d)` : ""}
                                </span>
                              </label>
                            )}

                            {(vbIntervalMode === "daily" ||
                              vbIntervalMode === "weekdays" ||
                              vbIntervalMode === "weekly" ||
                              vbIntervalMode === "monthly") && (
                              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <span style={{ color: "var(--ink-muted)" }}>At</span>
                                <input
                                  type="time"
                                  className="neev-input"
                                  style={{ width: 112, padding: "4px 8px" }}
                                  value={vbTime}
                                  onChange={(e) => setVbTime(e.target.value)}
                                />
                              </label>
                            )}

                            {vbIntervalMode === "weekly" && (
                              <div style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                                {(
                                  [
                                    [0, "Su"],
                                    [1, "Mo"],
                                    [2, "Tu"],
                                    [3, "We"],
                                    [4, "Th"],
                                    [5, "Fr"],
                                    [6, "Sa"],
                                  ] as const
                                ).map(([dow, label]) => {
                                  const on = vbWeekdays.includes(dow);
                                  return (
                                    <button
                                      key={dow}
                                      type="button"
                                      className={`studio-pill ${on ? "is-active" : ""}`}
                                      style={{ padding: "3px 7px", fontSize: 11 }}
                                      onClick={() => {
                                        const next = on ? vbWeekdays.filter((d) => d !== dow) : [...vbWeekdays, dow].sort((a, b) => a - b);
                                        setVbWeekdays(next.length > 0 ? next : [dow]);
                                      }}
                                    >
                                      {label}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {vbIntervalMode === "monthly" && (
                              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <span style={{ color: "var(--ink-muted)" }}>Day of month</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={28}
                                  className="neev-input"
                                  style={{ width: 64, padding: "4px 8px" }}
                                  value={vbDayOfMonth}
                                  onChange={(e) => setVbDayOfMonth(Math.max(1, Math.min(28, Number(e.target.value) || 1)))}
                                />
                              </label>
                            )}

                            {vbIntervalMode === "once" && (
                              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <span style={{ color: "var(--ink-muted)" }}>Wake on</span>
                                <input
                                  type="datetime-local"
                                  className="neev-input"
                                  style={{ width: 205, padding: "4px 8px" }}
                                  value={vbOnceAt}
                                  onChange={(e) => setVbOnceAt(e.target.value)}
                                />
                              </label>
                            )}

                            {vbIntervalMode === "agent_adaptive" && (
                              <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                                Starts weekly and lets {props.identity.name} speed up or slow down wake-ups dynamically based on what changes.
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Lifespan & Delivery Row */}
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
                          {vbKind !== "once" && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                              <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                                Lifespan
                              </div>
                              <div style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
                                {(
                                  [
                                    { id: "forever", label: "♾️ Forever" },
                                    { id: "until_date", label: "📅 Until Date" },
                                    { id: "max_runs", label: "🔢 Max Runs" },
                                  ] as const
                                ).map((ls) => (
                                  <button
                                    key={ls.id}
                                    type="button"
                                    className={`studio-pill ${vbLifespan === ls.id ? "is-active" : ""}`}
                                    style={{ padding: "4px 8px", fontSize: 11.5 }}
                                    onClick={() => setVbLifespan(ls.id)}
                                  >
                                    {ls.label}
                                  </button>
                                ))}
                                {vbLifespan === "until_date" && (
                                  <input
                                    type="date"
                                    className="neev-input"
                                    style={{ width: 145, padding: "3px 7px", fontSize: 12 }}
                                    value={vbExpiresDate}
                                    onChange={(e) => setVbExpiresDate(e.target.value)}
                                  />
                                )}
                                {vbLifespan === "max_runs" && (
                                  <input
                                    type="number"
                                    min={1}
                                    max={100}
                                    className="neev-input"
                                    style={{ width: 64, padding: "3px 7px", fontSize: 12 }}
                                    value={vbMaxRuns}
                                    onChange={(e) => setVbMaxRuns(Math.max(1, Number(e.target.value) || 1))}
                                  />
                                )}
                              </div>
                            </div>
                          )}

                          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                            <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                              Delivery
                            </div>
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                              {(
                                [
                                  { id: "always_chat", label: "💬 Chat" },
                                  { id: "diff_only", label: "🤫 Only if Changed" },
                                  { id: "draft_and_ask", label: "✉️ Draft & Ask" },
                                ] as const
                              ).map((dl) => (
                                <button
                                  key={dl.id}
                                  type="button"
                                  className={`studio-pill ${vbDelivery === dl.id ? "is-active" : ""}`}
                                  style={{ padding: "4px 8px", fontSize: 11.5 }}
                                  onClick={() => setVbDelivery(dl.id)}
                                >
                                  {dl.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {vbKind !== "once" && (
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                            <input
                              className="neev-input"
                              style={{ flex: 1, minWidth: 200, fontSize: 12 }}
                              placeholder='Optional stop condition (e.g. "I pick an event" or "Client pays Invoice #1042")'
                              value={vbStopCondition}
                              onChange={(e) => setVbStopCondition(e.target.value)}
                            />
                            {(vbLifespan !== "forever" || vbKind === "until_resolved") && (
                              <select
                                className="neev-input"
                                style={{ width: "auto", fontSize: 12, padding: "6px 10px" }}
                                value={vbEscalation}
                                onChange={(e) => setVbEscalation(e.target.value as ScheduleEscalationPolicy)}
                                title="What happens if deadline or max runs is reached without resolution"
                              >
                                <option value="auto_expire_silent">When limit hits: Auto-close silently</option>
                                <option value="escalate_needs_me">When limit hits: Escalate to Needs Me</option>
                                <option value="summary_in_chat">When limit hits: Post wrap-up in chat</option>
                              </select>
                            )}
                          </div>
                        )}

                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, paddingTop: 2 }}>
                          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                            External emails &amp; irreversible actions stay Draft &amp; Ask behind ActionGate.
                          </span>
                          <button type="submit" className="neev-btn neev-btn-accent" disabled={schedBusy || !vbName.trim()}>
                            {schedBusy ? "Creating…" : "Create Mission"}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <form style={{ display: "flex", flexDirection: "column", gap: 9 }} onSubmit={(e) => void handleCreateSchedule(e)}>
                        <div style={{ display: "flex", gap: 8 }}>
                          <input
                            className="neev-input"
                            style={{ flex: 1 }}
                            placeholder='e.g. "Ask me every day at 10am until Friday about next week events" or "Every 3 days max 4 times until Invoice #1042 is paid"'
                            value={schedInput}
                            onChange={(e) => setSchedInput(e.target.value)}
                          />
                          <button type="submit" className="neev-btn neev-btn-accent" disabled={schedBusy || !schedInput.trim()}>
                            {schedBusy ? "Saving…" : "Create"}
                          </button>
                        </div>
                        {schedPreview && (
                          <div style={{ fontSize: 12, color: "var(--pigment-emerald)", fontWeight: 500 }}>
                            {schedPreview.kind ? `[${schedPreview.kind.replace("_", " ")}] ` : ""}
                            {schedPreview.description} · Next wake: {formatNextRun(schedPreview.nextRunAt)}
                          </div>
                        )}
                      </form>
                    )}
                  </div>

                  {(() => {
                    const allSchedules = props.autonomy.schedules;
                    const statusOf = (s: ScheduleRule) => s.status ?? (s.enabled ? "active" : "paused");
                    const activeList = allSchedules.filter((s) => s.enabled && statusOf(s) === "active");
                    const pausedList = allSchedules.filter((s) => !s.enabled && statusOf(s) !== "resolved" && statusOf(s) !== "expired");
                    const historyList = allSchedules.filter((s) => statusOf(s) === "resolved" || statusOf(s) === "expired");
                    const visibleList =
                      missionFilter === "active" ? activeList : missionFilter === "paused" ? pausedList : historyList;

                    const kindMeta = (k?: ScheduleKind): { icon: string; label: string } => {
                      if (k === "until_resolved") return { icon: "⏳", label: "Follow-Up" };
                      if (k === "strategic_monitor") return { icon: "🔭", label: "Monitor" };
                      if (k === "once") return { icon: "⏰", label: "One-Time" };
                      return { icon: "🔁", label: "Recurring" };
                    };

                    return (
                      <section className="os-section">
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
                          <h3 className="os-section-title" style={{ marginBottom: 0 }}>Your missions &amp; routines</h3>
                          <div style={{ display: "flex", gap: 5 }}>
                            {(
                              [
                                { id: "active", label: `Active (${activeList.length})` },
                                { id: "paused", label: `Paused / Snoozed (${pausedList.length})` },
                                { id: "history", label: `Resolved / History (${historyList.length})` },
                              ] as const
                            ).map((tab) => (
                              <button
                                key={tab.id}
                                type="button"
                                className={`studio-pill ${missionFilter === tab.id ? "is-active" : ""}`}
                                style={{ padding: "3px 9px", fontSize: 11.5 }}
                                onClick={() => setMissionFilter(tab.id)}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {visibleList.length === 0 ? (
                          <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                            {missionFilter === "active"
                              ? `No active missions yet. Build one above or ask ${props.identity.name} in chat.`
                              : missionFilter === "paused"
                                ? "No paused or snoozed missions."
                                : "No resolved or expired missions yet."}
                          </div>
                        ) : (
                          visibleList.map((s: ScheduleRule) => {
                            const isAgent = s.createdBy === "agent";
                            const isBuiltin = Boolean(s.builtinAction);
                            const st = statusOf(s);
                            const km = kindMeta(s.kind);
                            const runs = s.recentRuns ?? [];
                            const stateEntries = s.stateJson ? Object.entries(s.stateJson) : [];
                            const canResolve = !isBuiltin && st === "active" && s.kind !== "recurring";

                            return (
                              <div key={s.id} className="os-card" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                                  <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                      <span style={{ fontSize: 14, fontWeight: 660 }}>{s.name}</span>
                                      <span className="neev-badge" style={{ fontSize: 10.5 }}>
                                        {km.icon} {km.label}
                                      </span>
                                      {isAgent && (
                                        <span className="neev-badge" style={{ color: "var(--agent-accent)", fontSize: 10.5 }}>
                                          ✦ by {props.identity.name}
                                        </span>
                                      )}
                                      {s.deliveryMode === "diff_only" && (
                                        <span className="neev-badge" style={{ fontSize: 10.5 }}>
                                          🤫 Diff-only
                                        </span>
                                      )}
                                      {s.deliveryMode === "draft_and_ask" && (
                                        <span className="neev-badge" style={{ fontSize: 10.5 }}>
                                          ✉️ Draft &amp; Ask
                                        </span>
                                      )}
                                      {s.maxRuns != null && (
                                        <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>
                                          {s.runCount}/{s.maxRuns} runs
                                        </span>
                                      )}
                                      {s.expiresAt != null && st === "active" && (
                                        <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>
                                          until {new Date(s.expiresAt).toISOString().slice(0, 10)}
                                        </span>
                                      )}
                                      {st === "snoozed" && s.snoozedUntil != null && (
                                        <span className="neev-badge tabular" style={{ fontSize: 10.5, color: "var(--pigment-amber)" }}>
                                          Snoozed until {formatNextRun(s.snoozedUntil)}
                                        </span>
                                      )}
                                      {st === "resolved" && (
                                        <span className="neev-badge" style={{ fontSize: 10.5, color: "var(--pigment-emerald)" }}>
                                          ✓ Resolved
                                        </span>
                                      )}
                                      {st === "expired" && (
                                        <span className="neev-badge" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                          Ended
                                        </span>
                                      )}
                                    </div>
                                    <div className="tabular" style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                                      {st === "resolved"
                                        ? s.resolvedNote || "Resolved cleanly."
                                        : st === "expired"
                                          ? s.lastNote || "Lifespan ended."
                                          : s.enabled && !props.config.autonomousPaused
                                            ? `Next: ${formatNextRun(s.nextRunAt)}`
                                            : st === "snoozed"
                                              ? "Snoozed"
                                              : "Paused"}
                                      {s.description ? ` · ${s.description}` : ""}
                                    </div>
                                    {s.stopCondition && st !== "resolved" && (
                                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                                        Stop when: <em>{s.stopCondition}</em>
                                      </div>
                                    )}
                                  </div>

                                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap" }}>
                                    {st !== "resolved" && st !== "expired" && (
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        style={{ padding: "4px 10px", fontSize: 11.5 }}
                                        onClick={async () => {
                                          await scheduleApi(`/schedules/${encodeURIComponent(s.id)}/run`, "POST", { force: true });
                                          await flash(`Running "${s.name}" now.`);
                                        }}
                                      >
                                        Run now
                                      </button>
                                    )}
                                    {!isBuiltin && st === "active" && (
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        style={{ padding: "4px 9px", fontSize: 11.5 }}
                                        onClick={async () => {
                                          await api.snoozeSchedule(s.id, 24);
                                          await flash(`Snoozed "${s.name}" for 24h.`);
                                        }}
                                      >
                                        Snooze 24h
                                      </button>
                                    )}
                                    {canResolve && (
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        style={{ padding: "4px 9px", fontSize: 11.5, color: "var(--pigment-emerald)" }}
                                        onClick={async () => {
                                          await api.resolveSchedule(s.id, "Marked resolved in Automations.");
                                          await flash(`Resolved "${s.name}" and saved outcome to Memory.`);
                                        }}
                                      >
                                        ✓ Resolve
                                      </button>
                                    )}
                                    {st !== "resolved" && st !== "expired" && (
                                      <button
                                        type="button"
                                        role="switch"
                                        aria-checked={s.enabled}
                                        className={`os-switch ${s.enabled ? "is-on" : ""}`}
                                        onClick={async () => {
                                          await scheduleApi(`/schedules/${encodeURIComponent(s.id)}`, "PATCH", { enabled: !s.enabled });
                                          props.onRefresh();
                                        }}
                                        title={s.enabled ? "Pause mission" : "Resume mission"}
                                      >
                                        <i />
                                      </button>
                                    )}
                                    {!isBuiltin && (
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        style={{ padding: "4px 8px", fontSize: 11.5, color: "var(--ink-muted)" }}
                                        title="Delete mission"
                                        onClick={async () => {
                                          await api.deleteSchedule(s.id);
                                          await flash(`Deleted "${s.name}".`);
                                        }}
                                      >
                                        ✕
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {(stateEntries.length > 0 || runs.length > 0) && (
                                  <details style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                    <summary style={{ cursor: "pointer", userSelect: "none", fontWeight: 550 }}>
                                      State &amp; run ledger ({runs.length} run{runs.length === 1 ? "" : "s"}
                                      {stateEntries.length > 0 ? ` · ${stateEntries.length} state key${stateEntries.length === 1 ? "" : "s"}` : ""})
                                    </summary>
                                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 7, paddingTop: 7, borderTop: "1px solid var(--border-subtle)" }}>
                                      {stateEntries.length > 0 && (
                                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                          {stateEntries.slice(0, 6).map(([k, v]) => (
                                            <span key={k} className="neev-badge tabular" style={{ fontSize: 10.5 }}>
                                              {k}: {typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v).slice(0, 48) : JSON.stringify(v).slice(0, 48)}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                      {runs.slice(0, 5).map((r) => (
                                        <div key={r.id} className="tabular" style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 11.5 }}>
                                          <span style={{ opacity: 0.7, flexShrink: 0 }}>
                                            {new Date(r.ranAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                                          </span>
                                          <span className="neev-badge" style={{ fontSize: 10 }}>
                                            {r.outcome}
                                          </span>
                                          <span style={{ color: "var(--ink-main)", overflow: "hidden", textOverflow: "ellipsis" }}>
                                            {r.summary}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  </details>
                                )}
                              </div>
                            );
                          })
                        )}
                      </section>
                    );
                  })()}

                  <details className="studio-disclosure">
                    <summary>Quiet hours &amp; advanced autonomy panel</summary>
                    <div style={{ marginTop: 12 }}>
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
                  </details>
                    </>
                  )}
                </>
              )}

              {/* ═══ 5. INTEGRATIONS (UNIFIED CLEAN APP STORE + VAULT) ═══ */}
              {view === "integrations" && (
                <IntegrationsStudio
                  agentName={props.identity.name}
                  mcp={props.mcp}
                  liveEvents={props.liveEvents}
                  toolCount={props.toolCount}
                  vaultStatus={props.vaultStatus}
                  vaultRefreshSeq={props.vaultRefreshSeq}
                  onDraftToChat={(prompt) => {
                    props.onDraftToChat(prompt);
                    props.onClose();
                  }}
                  onRefresh={props.onRefresh}
                />
              )}

              {/* ═══ 6. PREFERENCES (4 CLEAN HORIZONTAL PILLS — ZERO MEGA-SCROLL!) ═══ */}
              {view === "preferences" && (
                <>
                  <div className="studio-pill-bar">
                    {(
                      [
                        { id: "persona", label: "Role & Avatar" },
                        { id: "brain", label: "AI Brain" },
                        { id: "voice", label: "Voice" },
                        { id: "safety", label: "Safety" },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`studio-pill ${prefTab === p.id ? "is-active" : ""}`}
                        onClick={() => setPrefTab(p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  {/* PREF 1: PERSONA & AVATAR */}
                  {prefTab === "persona" && (
                    <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <input
                          className="neev-input"
                          style={{ maxWidth: 260, fontWeight: 700, fontSize: 14 }}
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          placeholder="Companion name"
                        />
                        <button
                          type="button"
                          className="neev-btn neev-btn-accent"
                          style={{ padding: "7px 14px", fontSize: 12 }}
                          disabled={savingId}
                          onClick={() => void handleSaveIdentity()}
                        >
                          {savingId ? "Saving…" : "Save"}
                        </button>
                      </div>

                      <div>
                        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                          <div className="os-section-title" style={{ marginBottom: 0 }}>Agent Role Pack</div>
                          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                            Swaps role behavior only — memory, profile &amp; chat stay unified
                          </span>
                        </div>
                        <div className="studio-grid-3">
                          {(rolePresets.length > 0
                            ? rolePresets
                            : [
                                { id: "personal" as AgentRoleId, name: "Personal Assistant", tagline: "Everyday research, inbox & tasks", roleTitle: "Personal AI Agent", contextLabel: "Personal", roleMarkdown: "" },
                                { id: "cofounder" as AgentRoleId, name: "Co-Founder", tagline: "Strategy, ops & company execution", roleTitle: "Co-Founder", contextLabel: "Company", roleMarkdown: "" },
                                { id: "engineer" as AgentRoleId, name: "Coding Partner", tagline: "Architecture, debugging & shipping", roleTitle: "Coding Partner", contextLabel: "Engineering", roleMarkdown: "" },
                                { id: "designer" as AgentRoleId, name: "Design Partner", tagline: "UI craft, critique & systems", roleTitle: "Design Partner", contextLabel: "Design", roleMarkdown: "" },
                                { id: "researcher" as AgentRoleId, name: "Research Partner", tagline: "Deep synthesis & verification", roleTitle: "Research Partner", contextLabel: "Research", roleMarkdown: "" },
                                { id: "custom" as AgentRoleId, name: "Custom Role", tagline: "Your own role instructions below", roleTitle: "Custom Companion", contextLabel: "Custom", roleMarkdown: "" },
                              ]
                          ).map((preset) => {
                            const roleIcon: Record<AgentRoleId, string> = {
                              personal: "✦",
                              cofounder: "🚀",
                              engineer: "⚡",
                              designer: "🎨",
                              researcher: "🔬",
                              custom: "🧩",
                            };
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                className={`studio-mode-card ${activeRoleId === preset.id ? "is-selected" : ""}`}
                                disabled={switchingRole}
                                onClick={async () => {
                                  setSwitchingRole(true);
                                  try {
                                    const res = await api.selectRole({
                                      roleId: preset.id,
                                      ...(preset.id === "custom" ? { personaMarkdown: personaDraft } : {}),
                                    });
                                    setActiveRoleId(res.activeRoleId);
                                    setPersonaDraft(res.identity.personaMarkdown);
                                    await flash(`Switched role to ${preset.name}. Memory & chat stay unified.`);
                                  } finally {
                                    setSwitchingRole(false);
                                  }
                                }}
                              >
                                <div style={{ fontWeight: 680, fontSize: 13 }}>
                                  <span style={{ marginRight: 5 }}>{roleIcon[preset.id]}</span>
                                  {preset.name}
                                </div>
                                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 3 }}>{preset.tagline}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="os-section-title" style={{ marginBottom: 8 }}>3D Avatar</div>
                        <div className="studio-avatar-grid">
                          {AGENT_AVATARS.map((av) => {
                            const active = av.id === props.avatarId;
                            return (
                              <button
                                key={av.id}
                                type="button"
                                className={`studio-avatar-tile ${active ? "is-selected" : ""}`}
                                onClick={() => props.onSelectAvatar(av.id)}
                                title={av.tagline}
                              >
                                <AgentAvatar3D
                                  avatarId={av.id}
                                  state="idle"
                                  size={48}
                                  live3d={false}
                                />
                                <span className="studio-avatar-tile-name">{av.name}</span>
                                <span className="studio-avatar-tile-role">{av.archetype.split("·")[0]?.trim()}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="os-section-title" style={{ marginBottom: 8 }}>Tone &amp; Style</div>
                        <div className="studio-grid-3">
                          {PERSONA_OPTIONS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`studio-mode-card ${selectedPersonaId === p.id ? "is-selected" : ""}`}
                              onClick={() => {
                                setPersonaDraft(p.text);
                                void handleSaveIdentity(p.text);
                              }}
                            >
                              <div style={{ fontWeight: 680, fontSize: 13 }}>{p.label}</div>
                              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 3 }}>{p.tagline}</div>
                            </button>
                          ))}
                        </div>
                      </div>

                      <details className="studio-disclosure">
                        <summary>Custom companion instructions</summary>
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                          <textarea
                            className="neev-input"
                            rows={3}
                            style={{ resize: "vertical", fontSize: 12.5, lineHeight: 1.5 }}
                            value={personaDraft}
                            onChange={(e) => setPersonaDraft(e.target.value)}
                            placeholder="Write custom style or behavior instructions for your companion…"
                          />
                          <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <button
                              type="button"
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "6px 13px", fontSize: 12 }}
                              disabled={savingId}
                              onClick={() => void handleSaveIdentity()}
                            >
                              {savingId ? "Saving…" : "Save instructions"}
                            </button>
                          </div>
                        </div>
                      </details>
                    </div>
                  )}

                  {/* PREF 2: AI BRAIN */}
                  {prefTab === "brain" && (
                    <div className="os-section" style={{ gap: 12 }}>
                      <div className="agent-os-grid-2">
                        <button
                          type="button"
                          className={`studio-mode-card ${brainMode === "subscription" ? "is-selected" : ""}`}
                          onClick={async () => {
                            setBrainMode("subscription");
                            if (isPiDefault && activeSubRunner?.installed) {
                              await api.updateConfig({
                                activeRunner: activeSubRunner.id,
                                activeModel: activeSubRunner.models[0]?.id ?? "",
                              });
                              await flash(`Switched to ${activeSubRunner.label}.`);
                            }
                          }}
                        >
                          <div style={{ fontWeight: 700, fontSize: 14 }}>Subscription CLI</div>
                          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                            Uses your signed-in Antigravity, Claude, or Codex account ($0 API cost).
                          </div>
                        </button>
                        <button
                          type="button"
                          className={`studio-mode-card ${brainMode === "api" ? "is-selected" : ""}`}
                          onClick={async () => {
                            setBrainMode("api");
                            if (!isPiDefault && piReady) {
                              await api.updateConfig({
                                activeRunner: "pi",
                                activeModel: piRunner?.models[0]?.id ?? "google:gemini-2.5-flash",
                              });
                              await flash("Switched to API Keys Mode.");
                            }
                          }}
                        >
                          <div style={{ fontWeight: 700, fontSize: 14 }}>API Keys Mode</div>
                          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                            Run purely on Gemini, Anthropic, OpenAI, or OpenRouter API keys.
                          </div>
                        </button>
                      </div>

                      {brainMode === "subscription" ? (
                        <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                          {allSubProviders.map((r) => {
                            const isDefault = props.config.activeRunner === r.id;
                            const brainId = r.id as Exclude<RunnerId, "replay">;
                            const canInstall = brainId === "codex" || brainId === "claude";
                            const jobBusy = brainAuthJob?.status === "running";
                            return (
                              <div
                                key={r.id}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 10,
                                  flexWrap: "wrap",
                                  paddingBottom: 10,
                                  borderBottom: "1px solid var(--border-subtle)",
                                }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                                    <span style={{ fontSize: 13.5, fontWeight: 680 }}>{r.label}</span>
                                    {isDefault && r.authenticated && (
                                      <span
                                        style={{
                                          fontSize: 10.5,
                                          fontWeight: 650,
                                          padding: "1px 7px",
                                          borderRadius: 999,
                                          background: "rgba(176, 90, 62, 0.12)",
                                          color: "var(--pigment-terracotta, #B05A3E)",
                                        }}
                                      >
                                        Active
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: r.authenticated
                                        ? "var(--pigment-emerald)"
                                        : r.installed
                                          ? "#9A6315"
                                          : "var(--ink-muted)",
                                      marginTop: 2,
                                    }}
                                  >
                                    {r.authenticated
                                      ? `Signed in${r.accountLabel ? ` · ${r.accountLabel}` : " & ready"}`
                                      : r.installed
                                        ? (r.error ?? `Sign in via \`${r.id} login\``)
                                        : brainId === "agy"
                                          ? "Not installed · install Antigravity CLI from antigravity.google"
                                          : "Not installed on this machine"}
                                  </div>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  {r.installed && r.authenticated && r.models.length > 0 && (
                                    <select
                                      className="neev-select"
                                      style={{ width: "auto", maxWidth: 210, padding: "5px 9px", fontSize: 12 }}
                                      value={isDefault ? props.config.activeModel : r.models[0]?.id ?? ""}
                                      onChange={async (e) => {
                                        await api.updateConfig({ activeRunner: r.id, activeModel: e.target.value });
                                        props.onRefresh();
                                      }}
                                    >
                                      {r.models.slice(0, 14).map((m) => (
                                        <option key={m.id} value={m.id}>{m.label}</option>
                                      ))}
                                    </select>
                                  )}
                                  {r.installed && r.authenticated && (
                                    <>
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        disabled={testingRunnerId === r.id}
                                        style={{ padding: "5px 10px", fontSize: 12 }}
                                        onClick={async () => {
                                          setTestingRunnerId(r.id);
                                          try {
                                            const model = isDefault ? props.config.activeModel : r.models[0]?.id;
                                            const res = await api.setupTestProvider(r.id, model);
                                            await flash(
                                              res.ok
                                                ? `✓ ${r.label} responded in ${(res.latencyMs / 1000).toFixed(1)}s.`
                                                : `✗ ${r.label} failed: ${res.error ?? "no reply"}`,
                                            );
                                          } finally {
                                            setTestingRunnerId(null);
                                          }
                                        }}
                                      >
                                        {testingRunnerId === r.id ? "Testing…" : "Test"}
                                      </button>
                                      <button
                                        type="button"
                                        className="neev-btn"
                                        disabled={jobBusy}
                                        title={`Re-authenticate or switch ${r.label} account`}
                                        style={{ padding: "5px 9px", fontSize: 11.5 }}
                                        onClick={() => void startBrainAuthAction("login", brainId)}
                                      >
                                        Re-auth
                                      </button>
                                      {!isDefault && (
                                        <button
                                          type="button"
                                          className="neev-btn neev-btn-accent"
                                          style={{ padding: "5px 11px", fontSize: 12 }}
                                          onClick={async () => {
                                            await api.updateConfig({ activeRunner: r.id, activeModel: r.models[0]?.id ?? "" });
                                            await flash(`Active brain set to ${r.label}.`);
                                          }}
                                        >
                                          Use
                                        </button>
                                      )}
                                    </>
                                  )}
                                  {r.installed && !r.authenticated && (
                                    <button
                                      type="button"
                                      className="neev-btn neev-btn-accent"
                                      disabled={jobBusy}
                                      style={{ padding: "5px 12px", fontSize: 12 }}
                                      onClick={() => void startBrainAuthAction("login", brainId)}
                                    >
                                      {jobBusy && brainAuthJob?.runnerId === brainId ? "Signing in…" : "Sign in"}
                                    </button>
                                  )}
                                  {!r.installed && canInstall && (
                                    <button
                                      type="button"
                                      className="neev-btn"
                                      disabled={jobBusy}
                                      style={{ padding: "5px 11px", fontSize: 12 }}
                                      onClick={() => void startBrainAuthAction("install", brainId)}
                                    >
                                      {jobBusy && brainAuthJob?.runnerId === brainId ? "Installing…" : "Install CLI"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}

                          {brainAuthJob && (
                            <div
                              style={{
                                padding: "11px 13px",
                                borderRadius: 13,
                                background: "rgba(26, 24, 22, 0.92)",
                                color: "#f2ece3",
                                fontSize: 11.5,
                                fontFamily: "var(--font-mono, monospace)",
                                display: "flex",
                                flexDirection: "column",
                                gap: 7,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                                <span style={{ fontWeight: 600 }}>
                                  {brainAuthJob.status === "running"
                                    ? `${brainAuthJob.kind === "login" ? "Waiting for sign-in" : "Installing"} (${brainAuthJob.runnerId})…`
                                    : brainAuthJob.status === "done"
                                      ? `✓ ${brainAuthJob.runnerId} ${brainAuthJob.kind} complete`
                                      : `✗ ${brainAuthJob.error ?? "Action did not complete"}`}
                                </span>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  {brainAuthJob.deviceCode && (
                                    <button
                                      type="button"
                                      onClick={() => void navigator.clipboard?.writeText(brainAuthJob.deviceCode!)}
                                      style={{
                                        padding: "3px 9px",
                                        borderRadius: 999,
                                        border: "1px solid rgba(255,255,255,0.28)",
                                        background: "rgba(255,255,255,0.12)",
                                        color: "#fff",
                                        fontSize: 11,
                                        fontWeight: 700,
                                        cursor: "pointer",
                                      }}
                                    >
                                      Code: {brainAuthJob.deviceCode}
                                    </button>
                                  )}
                                  {brainAuthJob.urls.length > 0 && (
                                    <a
                                      href={brainAuthJob.urls[0]}
                                      target="_blank"
                                      rel="noreferrer"
                                      style={{
                                        padding: "3px 10px",
                                        borderRadius: 999,
                                        background: "#B05A3E",
                                        color: "#fff",
                                        textDecoration: "none",
                                        fontWeight: 600,
                                      }}
                                    >
                                      Open Sign-In Page ↗
                                    </a>
                                  )}
                                  {brainAuthJob.status === "running" ? (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        await api.setupCancelAction(brainAuthJob.id).catch(() => {});
                                        setBrainAuthJob((prev) => (prev ? { ...prev, status: "error", error: "Cancelled" } : null));
                                      }}
                                      style={{
                                        padding: "3px 9px",
                                        borderRadius: 999,
                                        border: "1px solid rgba(255,255,255,0.25)",
                                        background: "transparent",
                                        color: "#f2ece3",
                                        fontSize: 11,
                                        cursor: "pointer",
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setBrainAuthJob(null)}
                                      style={{
                                        padding: "2px 8px",
                                        borderRadius: 999,
                                        border: "1px solid rgba(255,255,255,0.2)",
                                        background: "transparent",
                                        color: "#f2ece3",
                                        fontSize: 11,
                                        cursor: "pointer",
                                      }}
                                    >
                                      Dismiss
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div style={{ maxHeight: 96, overflowY: "auto", opacity: 0.88, lineHeight: 1.45 }}>
                                {brainAuthJob.logs.slice(-6).map((line, i) => (
                                  <div key={i}>{line}</div>
                                ))}
                              </div>
                            </div>
                          )}

                          <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                            Terminal shortcut: <code>neev auth status</code> · <code>neev auth login claude</code> · <code>neev auth switch codex</code>
                          </div>
                        </div>
                      ) : (
                        <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                            <div>
                              <div style={{ fontSize: 13.5, fontWeight: 680 }}>API Model</div>
                              <div className="tabular" style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                                {piReady
                                  ? `Keys: ${configuredApiKeys.map((k) => k.key.replace("_API_KEY", "")).join(", ")} · Today: $${props.spend.apiSpendUsd.toFixed(3)} / $${props.config.dailyApiSpendCapUsd.toFixed(2)}`
                                  : "Add any API key below to activate API Mode"}
                              </div>
                            </div>
                            {piReady && piRunner && piRunner.models.length > 0 && (
                              <select
                                className="neev-select"
                                style={{ width: "auto", maxWidth: 230, padding: "5px 9px", fontSize: 12 }}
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
                          </div>

                          <form
                            style={{ display: "flex", gap: 7, flexWrap: "wrap" }}
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (!apiKeyDraftVal.trim()) return;
                              await api.setCredential(apiKeyDraftName, apiKeyDraftVal.trim());
                              setApiKeyDraftVal("");
                              await api.runDoctor();
                              await flash(`Saved ${apiKeyDraftName}.`);
                            }}
                          >
                            <select
                              className="neev-select"
                              style={{ width: 165, padding: "6px 9px", fontSize: 12 }}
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
                              style={{ flex: 1, minWidth: 160, fontSize: 12 }}
                              placeholder="Paste API key (stored encrypted locally)…"
                              value={apiKeyDraftVal}
                              onChange={(e) => setApiKeyDraftVal(e.target.value)}
                            />
                            <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "6px 12px", fontSize: 12 }} disabled={!apiKeyDraftVal.trim()}>
                              Save key
                            </button>
                          </form>

                          {dm && (
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 650 }}>Fast Routing · {dm.model}</div>
                                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                                  {dm.configured && dm.enabled ? "Active · $0 output cost" : dm.configured ? "Paused" : "Add GEMINI_API_KEY to enable"}
                                </div>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                {dm.configured && dm.enabled && (
                                  <button
                                    type="button"
                                    className="neev-btn"
                                    style={{ padding: "4px 10px", fontSize: 11.5 }}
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
                      )}

                      <details className="studio-disclosure">
                        <summary>Advanced · Multi-provider failover, warm sessions &amp; diagnostics</summary>
                        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
                          {installedSubProviders.length >= 2 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              <div className="os-section-title">Automatic fallback order</div>
                              {orderedProviderIds.map((pid, idx) => (
                                <div key={pid} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12.5 }}>
                                  <span>
                                    {idx + 1}. {runnerMap.get(pid)?.label ?? pid}
                                  </span>
                                  <div style={{ display: "flex", gap: 4 }}>
                                    <button type="button" className="micro-action-btn" disabled={idx === 0} onClick={() => void moveFallback(pid, -1)}>▲</button>
                                    <button type="button" className="micro-action-btn" disabled={idx === orderedProviderIds.length - 1} onClick={() => void moveFallback(pid, 1)}>▼</button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <div>
                              <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>Warm CLI sessions</div>
                              <div style={{ fontSize: 11.5 }}>Keep background sessions warm for instant replies</div>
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

                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                            <span className="tabular">
                              {props.spend.cliTurns} CLI turns · API ${props.spend.apiSpendUsd.toFixed(4)}
                            </span>
                            <div style={{ display: "flex", gap: 6 }}>
                              {props.onOpenSetupWizard && (
                                <button
                                  type="button"
                                  className="neev-btn"
                                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                                  onClick={() => props.onOpenSetupWizard?.()}
                                >
                                  Setup Wizard
                                </button>
                              )}
                              <button
                                type="button"
                                className="neev-btn"
                                style={{ padding: "4px 10px", fontSize: 11.5 }}
                                disabled={doctorBusy}
                                onClick={async () => {
                                  setDoctorBusy(true);
                                  try {
                                    await api.runDoctor();
                                    await flash("Provider diagnostics refreshed.");
                                  } finally {
                                    setDoctorBusy(false);
                                  }
                                }}
                              >
                                {doctorBusy ? "Checking…" : "Run Doctor"}
                              </button>
                            </div>
                          </div>
                        </div>
                      </details>
                    </div>
                  )}

                  {/* PREF 3: VOICE */}
                  {prefTab === "voice" && !props.voiceStatus && (
                    <div className="os-card studio-calm-empty">
                      <div style={{ fontSize: 13.5, fontWeight: 620 }}>Loading local voice engine…</div>
                      <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                        100% private on-device dictation models will appear here once the daemon responds.
                      </div>
                    </div>
                  )}
                  {prefTab === "voice" && props.voiceStatus && (
                    <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                        100% local private voice dictation inside Neev (zero external apps or cloud audio uploads).
                      </div>

                      {props.voiceStatus.downloading && (
                        <div className="voice-dl-progress tabular">
                          <span>
                            {props.voiceStatus.downloading.stage === "extracting"
                              ? "Extracting model archive…"
                              : props.voiceStatus.downloading.stage === "vad"
                                ? "Installing silence filter…"
                                : `Downloading ${props.voiceStatus.downloading.modelId}… ${props.voiceStatus.downloading.percent}%`}
                          </span>
                          <div className="voice-dl-bar">
                            <div className="voice-dl-fill" style={{ width: `${Math.max(4, props.voiceStatus.downloading.percent)}%` }} />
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
                                <strong style={{ fontSize: 13.5 }}>{m.name}</strong>
                                {m.recommended && <span className="os-voice-badge">Recommended</span>}
                                <span className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                  {m.sizeLabel} · {m.languages}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>{m.tagline}</div>
                            </div>
                            <div style={{ flexShrink: 0 }}>
                              {m.installed ? (
                                m.active ? (
                                  <span className="os-voice-active-pill">Active</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="neev-btn"
                                    style={{ padding: "5px 11px", fontSize: 12 }}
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
                                  style={{ padding: "5px 11px", fontSize: 12 }}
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
                  )}

                  {/* PREF 4: SAFETY */}
                  {prefTab === "safety" && (
                    <div className="os-section" style={{ gap: 10 }}>
                      <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 13.5, fontWeight: 680 }}>Always-On Daemon (neevd)</span>
                            <span
                              className="neev-badge"
                              style={{ color: daemonHealth?.serviceManaged ? "var(--pigment-emerald)" : "var(--ink-muted)" }}
                            >
                              {daemonHealth?.serviceManaged ? "● 24/7 systemd service" : "● Running"}
                            </span>
                          </div>
                          <div className="tabular" style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                            {daemonHealth
                              ? `PID ${daemonHealth.pid} · Uptime ${
                                  daemonHealth.uptimeSec >= 3600
                                    ? `${Math.floor(daemonHealth.uptimeSec / 3600)}h ${Math.floor((daemonHealth.uptimeSec % 3600) / 60)}m`
                                    : `${Math.max(1, Math.floor(daemonHealth.uptimeSec / 60))}m`
                                } · ${daemonHealth.rssMb} MB RAM · ${daemonHealth.clients} open window${daemonHealth.clients === 1 ? "" : "s"}`
                              : "Checking live daemon status…"}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "5px 11px", fontSize: 12 }}
                          disabled={restartingDaemon}
                          onClick={async () => {
                            setRestartingDaemon(true);
                            try {
                              const res = await api.daemonRestart();
                              await flash(res.ok ? "Restarting neevd service… reconnecting in 2s." : res.error || "Run `neev restart`.");
                              if (res.ok) {
                                setTimeout(() => {
                                  props.onRefresh();
                                  void api.daemonHealth().then((h) => h?.ok && setDaemonHealth(h)).catch(() => {});
                                }, 2600);
                              }
                            } catch {
                              await flash("Could not trigger daemon restart.");
                            } finally {
                              setRestartingDaemon(false);
                            }
                          }}
                        >
                          {restartingDaemon ? "Restarting…" : "Restart daemon"}
                        </button>
                      </div>

                      <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 680 }}>Pause all background work</div>
                          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                            Immediately stops scheduled routines and proactive triggers. Chat still works normally.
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

                      <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 680 }}>Right Stage auto-open</div>
                          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                            When {props.identity.name} opens a file, app, or webpage for you
                          </div>
                        </div>
                        <select
                          className="neev-select"
                          style={{ width: "auto", padding: "5px 10px", fontSize: 12 }}
                          value={props.config.browserAutoOpen ?? "smart"}
                          onChange={async (e) => {
                            await api.updateConfig({ browserAutoOpen: e.target.value as BrowserAutoOpenMode });
                            props.onRefresh();
                          }}
                        >
                          <option value="smart">Smart (when visual)</option>
                          <option value="always">Always open</option>
                          <option value="manual">Manual only</option>
                        </select>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
