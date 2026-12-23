import type {
  ActionKind,
  ActiveTurnState,
  AgentArticle,
  AgentIdentity,
  AgentRoleId,
  AgentRolePreset,
  AgentTask,
  AgentTaskMessage,
  ApprovalCard,
  AsyncJob,
  AutonomySnapshot,
  AwayBriefSnapshot,
  BrainHistoryCommit,
  CalendarData,
  CommitmentRecord,
  ConnectorId,
  ConnectorPackId,
  ConnectorStatus,
  DailySpendSummary,
  DecisionModelStatus,
  DecisionRecord,
  DeliverableItem,
  DriveFileEntry,
  EntityDossier,
  EntityEdge,
  EventOrigin,
  EventTriggerRule,
  FolderMount,
  GitHubData,
  HomePanel,
  HomePanelAccent,
  HomePanelKind,
  KnowHowEntry,
  LiveConnectorEvent,
  LockedUiElement,
  MailData,
  MailDetail,
  MailFolder,
  McpRegistryEntry,
  McpStatusSnapshot,
  McpWatcherRule,
  MemoryEpisode,
  MemoryFact,
  MemoryOverviewSnapshot,
  MemoryPermanence,
  MemoryQuizRun,
  NeedsMeCategory,
  NeedsMeItem,
  NowBoardSnapshot,
  PersonCard,
  WeeklyReflectionRun,
  NeedsMeResponsePayload,
  NeevConfig,
  NodeDescriptor,
  ProspectiveMemory,
  ProviderTestResult,
  RightWingContext,
  RunnerHealth,
  RunnerId,
  ScheduleDeliveryMode,
  ScheduleEscalationPolicy,
  ScheduleIntervalSpec,
  ScheduleKind,
  ScheduleRule,
  ScheduleRunRecord,
  ServerNotice,
  SetupReadinessReport,
  TaskRouteDecision,
  SessionTransport,
  ShellExecResult,
  SleepRunSummary,
  TaskItem,
  TimelineEvent,
  TopicChapter,
  TriggerActionMode,
  TriggerCondition,
  TriggerRunRecord,
  WebhookAuthMode,
  WebhookEndpointRule,
  TopicOrganizationSummary,
  UiFeedbackChip,
  UpstreamMcpAuthSource,
  UpstreamMcpPolicy,
  UpstreamMcpServerStatus,
  UpstreamMcpTransport,
  VaultAuthMethod,
  VaultCredentialSummary,
  VaultStatus,
  VaultTrustTier,
  VisualPin,
  VoiceEngineStatus,
  VoiceModelId,
} from "@neev/core";

export interface CredentialStatus {
  key: string;
  configured: boolean;
  hint: string | null;
  source: "vault" | "env" | "none";
}

export interface BrowserTabSummary {
  id: string;
  url: string;
  title: string;
  driver: "agent" | "user";
  private: boolean;
  active: boolean;
}

export interface BrowserStatusPayload {
  running: boolean;
  available: boolean;
  binaryPath: string | null;
  activeTabId: string | null;
  viewport: { width: number; height: number };
  tabs: BrowserTabSummary[];
  signInSession?: {
    active: boolean;
    url: string;
    startedAt: number;
    binaryPath: string;
  } | null;
  activeHandoff?: {
    needsMeId: string;
    tabId: string | null;
    reason: string;
    url: string;
    handoffMode?: "oauth" | "password" | "otp" | "guided";
    authMethod: string | null;
    appName: string | null;
    startedAt: number;
    expiresAt: number;
  } | null;
  error?: string;
}

export interface BrowserFramePayload {
  tabId: string;
  dataBase64: string;
  width: number;
  height: number;
  timestamp: number;
}

export interface StudioFileSummary {
  path: string;
  name: string;
  ext: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface StudioDiffPayload {
  ok: boolean;
  path: string;
  hasDiff: boolean;
  undoId: string | null;
  label: string | null;
  createdAt: number | null;
  existed: boolean;
  before: string;
  current: string;
}

export interface BrowserInspectedElementPayload {
  found: boolean;
  tag?: string;
  role?: string;
  text?: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface CustomAppManifestPayload {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  version: string;
  hasSync: boolean;
  entryFile: string;
  updatedAt: number;
}

export interface DriveRootPayload {
  id: string;
  label: string;
  hostPath: string;
  access: "ro" | "rw";
  builtin: boolean;
}

export interface InspectedHierarchyPayload {
  found: boolean;
  tag?: string;
  role?: string;
  text?: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
  depth?: number;
  maxParentSteps?: number;
  ancestors?: { tag: string; selector: string; label: string }[];
  computedStyles?: Record<string, string>;
}

export interface BeforeAfterPairPayload {
  id: string;
  tabId: string;
  label: string;
  beforeBase64: string;
  afterBase64: string;
  createdAt: number;
}

export interface BootstrapPayload {
  version: string;
  webBuildId?: string | null;
  safeMode: boolean;
  replayMode: boolean;
  neevHome: string;
  config: NeevConfig;
  identity: AgentIdentity;
  runners: RunnerHealth[];
  setup?: {
    setupCompleted: boolean;
    needsSetup: boolean;
    readyBrainCount: number;
  };
  node: NodeDescriptor;
  browser: BrowserStatusPayload;
  spend: DailySpendSummary;
  credentials: CredentialStatus[];
  topics: TopicChapter[];
  chatEvents: TimelineEvent[];
  activityEvents: TimelineEvent[];
  activeTurn: ActiveTurnState | null;
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
  tasks: TaskItem[];
  /** Async Agent Engine tasks (newest first). */
  agentTasks?: AgentTask[];
  /** Rich visual articles authored by the agent (newest first). */
  articles?: AgentArticle[];
  /** Self-contained Neev Voice local dictation engine status. */
  voice?: VoiceEngineStatus;
  /** Google gemini-decision-2 ($0 output cost) decision model status. */
  decisionModel?: DecisionModelStatus;
  engine?: EngineStatus;
  approvals: ApprovalCard[];
  deliverables: DeliverableItem[];
  jobs: AsyncJob[];
  memories: MemoryFact[];
  episodes?: MemoryEpisode[];
  memoryOverview?: MemoryOverviewSnapshot;
  knowhow: { file: string; entries: KnowHowEntry[] }[];
  sleepRuns: SleepRunSummary[];
  tools: { name: string; description: string; actionKind: ActionKind }[];
  connectors: ConnectorStatus[];
  githubData: GitHubData;
  mailData: MailData;
  calendarData: CalendarData;
  mcp: McpStatusSnapshot;
  liveEvents: LiveConnectorEvent[];
  customApps: CustomAppManifestPayload[];
  rightWingContext: RightWingContext;
  homePanels: HomePanel[];
  needsMe: NeedsMeItem[];
  awayBrief?: AwayBriefSnapshot;
  autonomy: AutonomySnapshot;
  driveRoots?: DriveRootPayload[];
  mounts?: FolderMount[];
  vaultStatus?: VaultStatus;
  lockedUiElements?: LockedUiElement[];
}

export interface EngineStatus {
  maxParallel: number;
  running: number;
  queued: number;
  frontDeskBusy: boolean;
  frontDeskQueue: number;
  sessions: { providerId: RunnerId; origin: string; transport: SessionTransport; alive: boolean; pid?: number; idleWarm: number; restarts: number }[];
  transports: Partial<Record<RunnerId, SessionTransport>>;
  providerFallbackOrder: RunnerId[];
  latency: {
    frontDeskFirstTokenMs: { transport: string; ms: number; at: number }[];
    taskFirstTokenMs: { taskId: string; transport: string; ms: number }[];
  };
}

export type { AgentTask, AgentTaskMessage, TaskRouteDecision };

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Neev-UI": "1",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  bootstrap: () => req<BootstrapPayload>("/api/bootstrap"),
  daemonHealth: () =>
    req<{
      ok: boolean;
      pid: number;
      uptimeSec: number;
      rssMb: number;
      clients: number;
      runningTasks: number;
      queuedTasks: number;
      serviceManaged: boolean;
      url?: string;
    }>("/api/health"),
  daemonRestart: () =>
    req<{ ok: boolean; restarting?: boolean; message?: string; error?: string }>("/api/daemon/restart", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  setupStatus: () => req<SetupReadinessReport>("/api/setup/status"),
  setupTestProvider: (runnerId: RunnerId, model?: string) =>
    req<ProviderTestResult>("/api/setup/provider/test", {
      method: "POST",
      body: JSON.stringify({ runnerId, ...(model ? { model } : {}) }),
    }),
  setupStartAction: (
    kind: "install" | "login",
    runnerId: Exclude<RunnerId, "replay">,
    opts?: { deviceAuth?: boolean },
  ) =>
    req<{
      ok: boolean;
      job: {
        id: string;
        kind: "install" | "login";
        runnerId: Exclude<RunnerId, "replay">;
        status: "running" | "done" | "error";
        logs: string[];
        urls: string[];
        deviceCode?: string;
        awaitingInput?: boolean;
        inputPrompt?: string;
        error?: string;
        startedAt: number;
      };
    }>("/api/setup/action", {
      method: "POST",
      body: JSON.stringify({ kind, runnerId, ...(opts?.deviceAuth ? { deviceAuth: true } : {}) }),
    }),
  setupGetAction: (id: string) =>
    req<{
      ok: boolean;
      job: {
        id: string;
        kind: "install" | "login";
        runnerId: Exclude<RunnerId, "replay">;
        status: "running" | "done" | "error";
        logs: string[];
        urls: string[];
        deviceCode?: string;
        awaitingInput?: boolean;
        inputPrompt?: string;
        error?: string;
        startedAt: number;
      };
    }>(`/api/setup/action/${encodeURIComponent(id)}`),
  setupSubmitActionInput: (id: string, input: string) =>
    req<{
      ok: boolean;
      job: {
        id: string;
        kind: "install" | "login";
        runnerId: Exclude<RunnerId, "replay">;
        status: "running" | "done" | "error";
        logs: string[];
        urls: string[];
        deviceCode?: string;
        awaitingInput?: boolean;
        inputPrompt?: string;
        error?: string;
        startedAt: number;
      };
    }>(`/api/setup/action/${encodeURIComponent(id)}/input`, {
      method: "POST",
      body: JSON.stringify({ input }),
    }),
  setupCancelAction: (id: string) =>
    req<{ ok: boolean }>(`/api/setup/action/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  setupRefreshAuth: (runnerId?: RunnerId) =>
    req<{ ok: boolean; runners: RunnerHealth[] }>("/api/setup/refresh-auth", {
      method: "POST",
      body: JSON.stringify(runnerId ? { runnerId } : {}),
    }),
  setupComplete: (payload: {
    activeRunner: Exclude<RunnerId, "replay">;
    activeModel?: string;
    failoverChain?: RunnerId[];
    autoFailover?: boolean;
    dailyApiSpendCapUsd?: number;
    founderName?: string;
    companyFocus?: string;
    agentName?: string;
    agentAvatar?: string;
  }) =>
    req<{ ok: boolean; config: NeevConfig; identity: AgentIdentity }>("/api/setup/complete", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  events: (origin: "interactive" | "autonomous", topicId?: string | null) => {
    const qs = new URLSearchParams({ origin });
    if (topicId) qs.set("topicId", topicId);
    return req<{
      events: TimelineEvent[];
      topics: TopicChapter[];
      spend: DailySpendSummary;
      activeTurn: ActiveTurnState | null;
    }>(`/api/events?${qs.toString()}`);
  },
  search: (q: string) => req<{ results: TimelineEvent[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  sendChat: (payload: { text: string; runnerId: RunnerId; model: string; offRecord: boolean; origin?: "interactive" | "autonomous"; feedbackChips?: UiFeedbackChip[] }) =>
    req<{ ok: boolean; turnId: string | null; userEvent?: TimelineEvent; queued?: boolean; position?: number }>("/api/chat", { method: "POST", body: JSON.stringify(payload) }),
  sendVoiceChat: (payload: {
    audioBase64: string;
    mimeType: string;
    durationMs: number;
    peaks: number[];
    offRecord: boolean;
    targetTaskId?: string | null;
    runnerId: RunnerId;
    model: string;
    feedbackChips?: UiFeedbackChip[];
    attachedPrefix?: string;
  }) =>
    req<{ ok: boolean; userEvent: TimelineEvent; voiceId: string; status: string }>("/api/chat/voice", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  retryVoiceChat: (eventId: string) =>
    req<{ ok: boolean; eventId: string }>(`/api/chat/voice/${encodeURIComponent(eventId)}/retry`, { method: "POST" }),
  voiceStatus: () => req<VoiceEngineStatus>("/api/voice/status"),
  setupVoice: (modelId?: VoiceModelId) =>
    req<{ ok: boolean; voice: VoiceEngineStatus }>("/api/voice/setup", {
      method: "POST",
      body: JSON.stringify(modelId ? { modelId } : {}),
    }),
  setVoiceModel: (modelId: VoiceModelId) =>
    req<{ ok: boolean; voice: VoiceEngineStatus }>("/api/voice/model", {
      method: "POST",
      body: JSON.stringify({ modelId }),
    }),
  testDecisionModel: () =>
    req<{ ok: boolean; latencyMs?: number; answers?: Record<string, unknown>; error?: string; decisionModel: DecisionModelStatus }>(
      "/api/decision/test",
      { method: "POST" },
    ),

  // Async Agent Engine — tasks, routing undo, provider override, schedules in plain English
  listAgentTasks: (limit = 60) => req<{ tasks: AgentTask[]; engine: EngineStatus }>(`/api/agent-tasks?limit=${limit}`),
  getAgentTask: (id: string) => req<{ task: AgentTask; messages: AgentTaskMessage[] }>(`/api/agent-tasks/${encodeURIComponent(id)}`),
  createAgentTask: (payload: { prompt: string; title?: string; providerId?: RunnerId; model?: string; eventId?: string }) =>
    req<{ ok: boolean; task: AgentTask }>("/api/agent-tasks", { method: "POST", body: JSON.stringify(payload) }),
  cancelAgentTask: (id: string) => req<{ ok: boolean; task: AgentTask }>(`/api/agent-tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  /** 1-click "Make it a new task" undo for a routed message. `id` = task it was routed to, `eventId` = the user message. */
  rerouteAgentTask: (id: string, eventId: string) =>
    req<{ ok: boolean; task: AgentTask; previousTaskId: string; removedFromPrevious: boolean }>(`/api/agent-tasks/${encodeURIComponent(id)}/reroute`, {
      method: "POST",
      body: JSON.stringify({ eventId }),
    }),
  noteAgentTask: (id: string, text: string) =>
    req<{ ok: boolean; task: AgentTask; event: TimelineEvent }>(`/api/agent-tasks/${encodeURIComponent(id)}/note`, { method: "POST", body: JSON.stringify({ text }) }),
  updateAgentTask: (id: string, patch: { providerId?: RunnerId; model?: string; title?: string }) =>
    req<{ ok: boolean; task: AgentTask }>(`/api/agent-tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  engineStatus: () => req<EngineStatus>("/api/engine"),
  parseSchedule: (when: string) =>
    req<{
      ok: boolean;
      cronExpr: string;
      description: string;
      nextRunAt: number | null;
      kind?: ScheduleKind;
      intervalSpec?: ScheduleIntervalSpec;
      expiresAt?: number | null;
      maxRuns?: number | null;
      stopCondition?: string | null;
      deliveryMode?: ScheduleDeliveryMode;
      escalationPolicy?: ScheduleEscalationPolicy;
    }>("/api/autonomy/schedules/parse", { method: "POST", body: JSON.stringify({ when }) }),
  createScheduleNl: (payload: { name: string; prompt: string; when?: string; cronExpr?: string; enabled?: boolean }) =>
    req<{ ok: boolean; schedule: ScheduleRule }>("/api/autonomy/schedules", { method: "POST", body: JSON.stringify(payload) }),
  createMission: (payload: {
    name: string;
    prompt: string;
    description?: string;
    kind?: ScheduleKind;
    intervalSpec?: ScheduleIntervalSpec;
    when?: string;
    cronExpr?: string;
    runAt?: number | string;
    expiresAt?: number | string | null;
    expiresInDays?: number;
    maxRuns?: number | null;
    stopCondition?: string | null;
    deliveryMode?: ScheduleDeliveryMode;
    escalationPolicy?: ScheduleEscalationPolicy;
    respectQuietHours?: boolean;
    autoMatchKeywords?: string[];
    enabled?: boolean;
  }) => req<{ ok: boolean; schedule: ScheduleRule; autonomy: AutonomySnapshot }>("/api/autonomy/schedules", { method: "POST", body: JSON.stringify(payload) }),
  resolveSchedule: (id: string, note?: string, saveToMemory = true) =>
    req<{ ok: boolean; schedule: ScheduleRule; autonomy: AutonomySnapshot }>(
      `/api/autonomy/schedules/${encodeURIComponent(id)}/resolve`,
      { method: "POST", body: JSON.stringify({ note, saveToMemory }) },
    ),
  snoozeSchedule: (id: string, hours = 24, reason?: string) =>
    req<{ ok: boolean; schedule: ScheduleRule; autonomy: AutonomySnapshot }>(
      `/api/autonomy/schedules/${encodeURIComponent(id)}/snooze`,
      { method: "POST", body: JSON.stringify({ hours, reason }) },
    ),
  deleteSchedule: (id: string) =>
    req<{ ok: boolean; autonomy: AutonomySnapshot }>(`/api/autonomy/schedules/${encodeURIComponent(id)}`, { method: "DELETE" }),
  scheduleRuns: (id: string, limit = 12) =>
    req<{ ok: boolean; runs: ScheduleRunRecord[] }>(`/api/autonomy/schedules/${encodeURIComponent(id)}/runs?limit=${limit}`),
  // Rich visual articles
  listArticles: (limit = 50) => req<{ articles: AgentArticle[] }>(`/api/articles?limit=${limit}`),
  getArticle: (id: string) => req<{ article: AgentArticle; html: string }>(`/api/articles/${encodeURIComponent(id)}`),
  articleRenderUrl: (id: string, theme: "limestone" | "basalt", download = false) =>
    `/api/articles/${encodeURIComponent(id)}/render?theme=${theme}${download ? "&download=1" : ""}`,
  steerChat: (text: string) =>
    req<{ ok: boolean; steered: boolean }>("/api/chat/steer", { method: "POST", body: JSON.stringify({ text }) }),
  abortChat: () => req<{ ok: boolean }>("/api/chat/abort", { method: "POST" }),
  updateConfig: (patch: Partial<NeevConfig>) =>
    req<{ ok: boolean; config: NeevConfig }>("/api/config", { method: "PATCH", body: JSON.stringify(patch) }),
  updateIdentity: (identity: Partial<AgentIdentity>) =>
    req<{ ok: boolean; identity: AgentIdentity }>("/api/identity", { method: "PUT", body: JSON.stringify(identity) }),
  runDoctor: () => req<{ runners: RunnerHealth[]; node: NodeDescriptor }>("/api/doctor", { method: "POST" }),
  setCredential: (key: string, value: string) =>
    req<{ ok: boolean; credentials: CredentialStatus[] }>("/api/credentials", {
      method: "POST",
      body: JSON.stringify({ key, value }),
    }),
  setKillSwitch: (paused: boolean) =>
    req<{ ok: boolean; autonomousPaused: boolean }>("/api/kill-switch", {
      method: "POST",
      body: JSON.stringify({ paused }),
    }),
  clearOffRecord: () => req<{ ok: boolean; deleted: number }>("/api/off-record/clear", { method: "POST" }),
  testSandbox: (command: string) =>
    req<ShellExecResult>("/api/shell/test", { method: "POST", body: JSON.stringify({ command }) }),

  // Stage 2: Tools, Approvals, Undo, Tasks, Deliverables, Jobs, Second Opinion, Memory & Sleep
  invokeTool: (name: string, args: Record<string, unknown>, origin: "interactive" | "autonomous" = "interactive") =>
    req<{ ok: boolean; summary: string; undoId?: string; approvalId?: string }>("/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({ name, args, origin, waitForApproval: false }),
    }),
  decideApproval: (id: string, approve: boolean) =>
    req<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify({ approve }),
    }),
  undo: (id: string) => req<{ ok: boolean; summary: string }>(`/api/undo/${encodeURIComponent(id)}`, { method: "POST" }),
  undoDiff: (id: string) =>
    req<{
      ok: boolean;
      id: string;
      label: string;
      target: string;
      undone: boolean;
      beforeContent: string | null;
      afterContent: string | null;
    }>(`/api/undo/${encodeURIComponent(id)}/diff`),
  createTask: (title: string, priority: "low" | "medium" | "high" = "medium") =>
    req<{ ok: boolean; task: TaskItem }>("/api/tasks", { method: "POST", body: JSON.stringify({ title, priority }) }),
  updateTask: (id: string, patch: Partial<TaskItem>) =>
    req<{ ok: boolean; task: TaskItem }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteTask: (id: string) => req<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  enqueueJob: (payload: { prompt: string; title?: string; runnerId: RunnerId; model: string; origin?: "interactive" | "autonomous" }) =>
    req<{ ok: boolean; job: AsyncJob }>("/api/jobs", { method: "POST", body: JSON.stringify(payload) }),
  jobAction: (id: string, action: "steer" | "pause" | "kill" | "resume", body: Record<string, unknown> = {}) =>
    req<{ ok: boolean; job?: AsyncJob }>(`/api/jobs/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  secondOpinion: (content: string, originalRunner: string) =>
    req<{ ok: boolean; job: AsyncJob; reviewer: string }>("/api/second-opinion", {
      method: "POST",
      body: JSON.stringify({ content, originalRunner }),
    }),
  addMemory: (
    content: string,
    permanence: MemoryPermanence = "long",
    category = "fact",
    opts?: { memoryType?: string; isPrivate?: boolean },
  ) =>
    req<{ ok: boolean; memory: MemoryFact }>("/api/memory", {
      method: "POST",
      body: JSON.stringify({
        content,
        permanence,
        category,
        ...(opts?.memoryType ? { memoryType: opts.memoryType } : {}),
        ...(typeof opts?.isPrivate === "boolean" ? { isPrivate: opts.isPrivate } : {}),
      }),
    }),
  updateMemory: (id: string, patch: { content?: string; category?: string; permanence?: MemoryPermanence }) =>
    req<{ ok: boolean; memory: MemoryFact }>(`/api/memory/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteMemory: (id: string) => req<{ ok: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: "DELETE" }),
  archivedMemories: () => req<{ memories: MemoryFact[] }>("/api/memories/archived"),
  restoreMemory: (id: string) =>
    req<{ ok: boolean; memory: MemoryFact; overview: MemoryOverviewSnapshot }>(
      `/api/memories/${encodeURIComponent(id)}/restore`,
      { method: "POST" },
    ),
  pinMemory: (id: string) =>
    req<{ ok: boolean; memory: MemoryFact; overview: MemoryOverviewSnapshot }>(
      `/api/memories/${encodeURIComponent(id)}/pin`,
      { method: "POST" },
    ),
  prospectiveMemories: () => req<{ prospective: ProspectiveMemory[] }>("/api/memories/prospective"),
  addProspectiveMemory: (payload: { triggerText: string; actionNote: string; expiresInDays?: number }) =>
    req<{ ok: boolean; prospective: ProspectiveMemory; overview: MemoryOverviewSnapshot }>("/api/memories/prospective", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  dismissProspectiveMemory: (id: string) =>
    req<{ ok: boolean; prospective: ProspectiveMemory; overview: MemoryOverviewSnapshot }>(
      `/api/memories/prospective/${encodeURIComponent(id)}/dismiss`,
      { method: "POST" },
    ),
  deleteProspectiveMemory: (id: string) =>
    req<{ ok: boolean }>(`/api/memories/prospective/${encodeURIComponent(id)}`, { method: "DELETE" }),
  memoryEntities: () =>
    req<{
      entities: { entity: string; entityNorm: string; mentionCount: number; edgeCount: number; lastSeenAt: number }[];
      edges: EntityEdge[];
    }>("/api/memory/entities"),
  entityDossier: (entity: string) =>
    req<{ ok: boolean; dossier: EntityDossier }>(`/api/memory/entities/${encodeURIComponent(entity)}`),
  memoryHistory: () => req<{ commits: BrainHistoryCommit[] }>("/api/memory/history"),
  restoreMemoryHistory: (sha: string) =>
    req<{ ok: boolean; restoredFiles: string[]; overview: MemoryOverviewSnapshot; commits: BrainHistoryCommit[] }>(
      `/api/memory/history/${encodeURIComponent(sha)}/restore`,
      { method: "POST" },
    ),
  archiveSearch: (payload: {
    query?: string;
    topicId?: string;
    entity?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
  }) =>
    req<{ ok: boolean; messages: TimelineEvent[]; topics: TopicChapter[]; episodes: MemoryEpisode[] }>(
      "/api/archive/search",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  roles: () => req<{ presets: AgentRolePreset[]; activeRoleId: AgentRoleId }>("/api/roles"),
  selectRole: (payload: { roleId: AgentRoleId; roleTitle?: string; personaMarkdown?: string }) =>
    req<{ ok: boolean; identity: AgentIdentity; activeRoleId: AgentRoleId }>("/api/roles/select", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteEpisode: (id: string) =>
    req<{ ok: boolean }>(`/api/memory/episodes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  purgeMemory: (keyword: string) =>
    req<{ ok: boolean; memoriesDeleted: number; eventsDeleted: number }>("/api/memory/purge", {
      method: "POST",
      body: JSON.stringify({ keyword }),
    }),
  addKnowHow: (target: string, lesson: string) =>
    req<{ ok: boolean }>("/api/knowhow", { method: "POST", body: JSON.stringify({ target, lesson }) }),
  runSleep: () => req<{ ok: boolean; run: SleepRunSummary; overview?: MemoryOverviewSnapshot }>("/api/sleep/run", { method: "POST" }),
  undoSleepRun: (id: string) => req<{ ok: boolean; removed: number }>(`/api/sleep/${encodeURIComponent(id)}/undo`, { method: "POST" }),
  memoryOverview: () => req<MemoryOverviewSnapshot>("/api/memory/overview"),
  memoryNowBoard: () => req<{ ok: boolean; nowBoard: NowBoardSnapshot }>("/api/memory/now-board"),
  memoryInbox: () => req<{ ok: boolean; items: MemoryFact[] }>("/api/memory/inbox"),
  confirmInboxMemory: (id: string) =>
    req<{ ok: boolean; memory: MemoryFact; overview: MemoryOverviewSnapshot }>(
      `/api/memory/inbox/${encodeURIComponent(id)}/confirm`,
      { method: "POST" },
    ),
  rejectInboxMemory: (id: string) =>
    req<{ ok: boolean; memory: MemoryFact; overview: MemoryOverviewSnapshot }>(
      `/api/memory/inbox/${encodeURIComponent(id)}/reject`,
      { method: "POST" },
    ),
  memoryPeople: (q?: string) =>
    req<{ ok: boolean; people: PersonCard[] }>(`/api/memory/people${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  upsertPersonCard: (payload: {
    name: string;
    kind?: "person" | "org";
    role?: string;
    company?: string;
    relationship?: string;
    openLoop?: string;
    notes?: string;
  }) =>
    req<{ ok: boolean; person: PersonCard }>("/api/memory/people", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deletePersonCard: (id: string) =>
    req<{ ok: boolean }>(`/api/memory/people/${encodeURIComponent(id)}`, { method: "DELETE" }),
  memoryDecisions: (q?: string) =>
    req<{ ok: boolean; decisions: DecisionRecord[] }>(`/api/memory/decisions${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  addDecisionRecord: (payload: { title: string; choice: string; rationale?: string; alternatives?: string[] }) =>
    req<{ ok: boolean; decision: DecisionRecord }>("/api/memory/decisions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateDecisionRecord: (id: string, patch: { status?: "active" | "revisited" | "superseded"; rationale?: string }) =>
    req<{ ok: boolean; decision: DecisionRecord }>(`/api/memory/decisions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  memoryCommitments: (status: "open" | "done" | "all" = "open") =>
    req<{ ok: boolean; commitments: CommitmentRecord[] }>(`/api/memory/commitments?status=${encodeURIComponent(status)}`),
  addCommitment: (payload: { owner?: "user" | "agent" | "waiting_on"; title: string; counterparty?: string; dueAt?: number | null }) =>
    req<{ ok: boolean; commitment: CommitmentRecord }>("/api/memory/commitments", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateCommitment: (id: string, patch: { status?: "open" | "done" | "cancelled" | "snoozed" }) =>
    req<{ ok: boolean; commitment: CommitmentRecord; overview?: MemoryOverviewSnapshot }>(
      `/api/memory/commitments/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),
  memoryQuizRuns: () => req<{ ok: boolean; runs: MemoryQuizRun[] }>("/api/memory/quiz"),
  runMemoryQuiz: () =>
    req<{ ok: boolean; run: MemoryQuizRun; overview: MemoryOverviewSnapshot }>("/api/memory/quiz/run", {
      method: "POST",
    }),
  runWeeklyReflection: () =>
    req<{ ok: boolean; run: WeeklyReflectionRun; overview: MemoryOverviewSnapshot }>("/api/memory/weekly-reflection/run", {
      method: "POST",
    }),
  compactContext: () =>
    req<{ ok: boolean; compacted: boolean; overview: MemoryOverviewSnapshot }>("/api/memory/compact", { method: "POST" }),
  setupEmbeddings: () =>
    req<{ ok: boolean; embeddings: MemoryOverviewSnapshot["embeddings"] }>("/api/memory/embeddings/setup", { method: "POST" }),
  listTopics: (opts?: { q?: string; daysBack?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    if (opts?.q) qs.set("q", opts.q);
    if (opts?.daysBack) qs.set("daysBack", String(opts.daysBack));
    if (opts?.limit) qs.set("limit", String(opts.limit));
    return req<{ topics: TopicChapter[]; unsortedCount: number }>(`/api/topics${qs.toString() ? `?${qs.toString()}` : ""}`);
  },
  organizeTopics: () =>
    req<{ ok: boolean; summary: TopicOrganizationSummary; topics: TopicChapter[] }>("/api/topics/organize", { method: "POST" }),
  mergeTopics: (sourceId: string, targetId: string) =>
    req<{ ok: boolean; topics: TopicChapter[] }>("/api/topics/merge", {
      method: "POST",
      body: JSON.stringify({ sourceId, targetId }),
    }),
  undoSleep: (id: string) => req<{ ok: boolean; removed: number }>(`/api/sleep/${encodeURIComponent(id)}/undo`, { method: "POST" }),

  // Stage 3A: Connector Hub & Native Apps
  syncConnector: (id: ConnectorId) =>
    req<{ ok: boolean; error?: string }>(`/api/connectors/${id}/sync`, { method: "POST" }),
  loginConnector: (id: ConnectorId) =>
    req<{ started: boolean; authUrl?: string; message: string; command?: string }>(`/api/connectors/${id}/login`, {
      method: "POST",
    }),
  createGitHubIssue: (repo: string, title: string, body: string) =>
    req<{ ok: boolean; url: string }>("/api/connectors/github/issue", {
      method: "POST",
      body: JSON.stringify({ repo, title, body }),
    }),
  readMailDetail: (id: string, threadId?: string) =>
    req<{ ok: boolean; body: string } & MailDetail>(
      `/api/connectors/gmail/message/${encodeURIComponent(id)}${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
    ),
  readMailBody: (id: string) =>
    req<{ ok: boolean; id: string; body: string }>(`/api/connectors/gmail/message/${encodeURIComponent(id)}`),
  listMail: (payload: { folder?: MailFolder; query?: string; pageToken?: string; max?: number }) =>
    req<{ ok: boolean; data?: MailData; error?: string }>("/api/connectors/gmail/list", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  modifyMail: (id: string, payload: { addLabelIds?: string[]; removeLabelIds?: string[] }) =>
    req<{ ok: boolean }>("/api/connectors/gmail/modify", {
      method: "POST",
      body: JSON.stringify({ id, ...payload }),
    }),
  archiveMail: (id: string) =>
    req<{ ok: boolean }>("/api/connectors/gmail/archive", { method: "POST", body: JSON.stringify({ id }) }),
  trashMail: (id: string) =>
    req<{ ok: boolean }>("/api/connectors/gmail/trash", { method: "POST", body: JSON.stringify({ id }) }),
  sendMail: (
    to: string,
    subject: string,
    body: string,
    opts?: { cc?: string; threadId?: string; inReplyTo?: string; references?: string },
  ) =>
    req<{ ok: boolean }>("/api/connectors/gmail/send", {
      method: "POST",
      body: JSON.stringify({ to, subject, body, ...(opts ?? {}) }),
    }),
  syncCalendarRange: (timeMin: string, timeMax: string) =>
    req<{ ok: boolean; data?: CalendarData; error?: string }>("/api/connectors/calendar/range", {
      method: "POST",
      body: JSON.stringify({ timeMin, timeMax }),
    }),
  createCalendarEvent: (payload: {
    summary: string;
    start: string;
    end: string;
    allDay?: boolean;
    description?: string;
    location?: string;
    calendarId?: string;
    addMeet?: boolean;
    attendees?: string[];
  }) =>
    req<{ ok: boolean; id?: string; htmlLink?: string; meetLink?: string }>("/api/connectors/calendar/event", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateCalendarEvent: (
    eventId: string,
    payload: {
      calendarId?: string;
      summary?: string;
      start?: string;
      end?: string;
      allDay?: boolean;
      description?: string;
      location?: string;
    },
  ) =>
    req<{ ok: boolean }>(`/api/connectors/calendar/event/${encodeURIComponent(eventId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteCalendarEvent: (eventId: string, calendarId = "primary") =>
    req<{ ok: boolean }>(
      `/api/connectors/calendar/event/${encodeURIComponent(eventId)}?calendarId=${encodeURIComponent(calendarId)}`,
      { method: "DELETE" },
    ),

  // Stage 3A-MCP: Unified MCP Server v2 + Live Connector Engine
  toggleMcpPack: (packId: ConnectorPackId, enabled: boolean) =>
    req<{ ok: boolean; mcp: McpStatusSnapshot }>(`/api/mcp/packs/${encodeURIComponent(packId)}`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  pollLiveConnectors: () =>
    req<{
      ok: boolean;
      checked: string[];
      emittedCount: number;
      mcp: McpStatusSnapshot;
      liveEvents: LiveConnectorEvent[];
    }>("/api/mcp/poll", { method: "POST" }),
  readMcpResource: (uri: string) =>
    req<{ ok: boolean; content: { uri: string; mimeType: string; text: string } }>(
      `/api/mcp/resource?uri=${encodeURIComponent(uri)}`,
    ),
  expandGoogleScopes: (services?: string[]) =>
    req<{ started: boolean; authUrl?: string; message: string; command?: string }>(
      "/api/connectors/google/expand-scopes",
      { method: "POST", body: JSON.stringify({ services }) },
    ),
  addUpstreamMcp: (payload: {
    presetId?: string;
    name?: string;
    transport?: UpstreamMcpTransport;
    url?: string;
    command?: string;
    args?: string[];
    authSource?: UpstreamMcpAuthSource;
    vaultKey?: string;
    policy?: UpstreamMcpPolicy;
    maxTools?: number;
  }) =>
    req<{ ok: boolean; server: UpstreamMcpServerStatus; mcp: McpStatusSnapshot }>("/api/mcp/upstream", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateUpstreamMcp: (
    id: string,
    patch: { enabled?: boolean; policy?: UpstreamMcpPolicy; maxTools?: number },
  ) =>
    req<{ ok: boolean; server: UpstreamMcpServerStatus; mcp: McpStatusSnapshot }>(
      `/api/mcp/upstream/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),
  syncUpstreamMcp: (id: string) =>
    req<{ ok: boolean; server: UpstreamMcpServerStatus; mcp: McpStatusSnapshot }>(
      `/api/mcp/upstream/${encodeURIComponent(id)}/sync`,
      { method: "POST" },
    ),
  removeUpstreamMcp: (id: string) =>
    req<{ ok: boolean; mcp: McpStatusSnapshot }>(`/api/mcp/upstream/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  startUpstreamOAuth: (id: string) =>
    req<{ ok: boolean; authUrl: string; message: string }>(
      `/api/mcp/upstream/${encodeURIComponent(id)}/oauth/start`,
      { method: "POST" },
    ),
  saveUpstreamToken: (id: string, token: string) =>
    req<{ ok: boolean; server: UpstreamMcpServerStatus; mcp: McpStatusSnapshot }>(
      `/api/mcp/upstream/${encodeURIComponent(id)}/token`,
      { method: "POST", body: JSON.stringify({ token }) },
    ),
  searchMcpRegistry: (q: string, limit = 18) =>
    req<{ ok: boolean; entries: McpRegistryEntry[] }>(
      `/api/mcp/registry?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),

  // Pass 3B: Shared Real Chromium Browser (`WEB`)
  browserStart: (url?: string) =>
    req<{ ok: boolean; browser: BrowserStatusPayload }>("/api/browser/start", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  browserOpenTab: (url?: string, opts?: { driver?: "user" | "agent"; private?: boolean }) =>
    req<{ ok: boolean; tab: BrowserTabSummary; browser: BrowserStatusPayload }>("/api/browser/tabs", {
      method: "POST",
      body: JSON.stringify({ url, ...(opts ?? {}) }),
    }),
  browserSelectTab: (tabId: string) =>
    req<{ ok: boolean; tab: BrowserTabSummary; browser: BrowserStatusPayload }>(
      `/api/browser/tabs/${encodeURIComponent(tabId)}/select`,
      { method: "POST" },
    ),
  browserCloseTab: (tabId: string) =>
    req<{ ok: boolean; browser: BrowserStatusPayload }>(`/api/browser/tabs/${encodeURIComponent(tabId)}`, {
      method: "DELETE",
    }),
  browserNavigate: (tabId: string, url: string) =>
    req<{ ok: boolean; tab: BrowserTabSummary; browser: BrowserStatusPayload }>(
      `/api/browser/tabs/${encodeURIComponent(tabId)}/navigate`,
      { method: "POST", body: JSON.stringify({ url }) },
    ),
  browserNavAction: (tabId: string, action: "back" | "forward" | "reload") =>
    req<{ ok: boolean }>(`/api/browser/tabs/${encodeURIComponent(tabId)}/${action}`, { method: "POST" }),
  browserSetDriver: (tabId: string, driver: "user" | "agent") =>
    req<{ ok: boolean; tab: BrowserTabSummary; browser: BrowserStatusPayload }>(
      `/api/browser/tabs/${encodeURIComponent(tabId)}/driver`,
      { method: "POST", body: JSON.stringify({ driver }) },
    ),
  browserSetPrivate: (tabId: string, isPrivate: boolean) =>
    req<{ ok: boolean; tab: BrowserTabSummary; browser: BrowserStatusPayload }>(
      `/api/browser/tabs/${encodeURIComponent(tabId)}/private`,
      { method: "POST", body: JSON.stringify({ private: isPrivate }) },
    ),
  browserMouse: (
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
  ) =>
    req<{ ok: boolean }>(`/api/browser/tabs/${encodeURIComponent(tabId)}/mouse`, {
      method: "POST",
      body: JSON.stringify(ev),
    }),
  browserKey: (
    tabId: string,
    ev: {
      type: "keyDown" | "keyUp" | "char";
      key?: string;
      code?: string;
      text?: string;
      modifiers?: number;
      windowsVirtualKeyCode?: number;
    },
  ) =>
    req<{ ok: boolean }>(`/api/browser/tabs/${encodeURIComponent(tabId)}/key`, {
      method: "POST",
      body: JSON.stringify(ev),
    }),
  browserText: (tabId: string, text: string) =>
    req<{ ok: boolean }>(`/api/browser/tabs/${encodeURIComponent(tabId)}/text`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  browserResize: (width: number, height: number) =>
    req<{ ok: boolean; browser: BrowserStatusPayload }>("/api/browser/resize", {
      method: "POST",
      body: JSON.stringify({ width, height }),
    }),
  browserScreenshot: (tabId?: string) =>
    req<{ ok: boolean; frame: BrowserFramePayload }>(
      `/api/browser/screenshot${tabId ? `?tabId=${encodeURIComponent(tabId)}` : ""}`,
    ),
  browserReadPage: (tabId: string) =>
    req<{
      ok: boolean;
      snapshot: { tabId: string; url: string; title: string; text: string; elements: unknown[] };
    }>(`/api/browser/tabs/${encodeURIComponent(tabId)}/read`),

  // Pass 3C: STUDIO Universal File Workbench (`~/neev/files/`)
  studioListFiles: () => req<{ ok: boolean; files: StudioFileSummary[]; rootDir: string }>("/api/studio/files"),
  studioReadFile: (path: string) =>
    req<{
      ok: boolean;
      path: string;
      name: string;
      ext: string;
      sizeBytes: number;
      modifiedAt: number;
      isBinary: boolean;
      content: string | null;
    }>(`/api/studio/file?path=${encodeURIComponent(path)}`),
  studioSaveFile: (path: string, content: string) =>
    req<{ ok: boolean; path: string; sizeBytes: number }>("/api/studio/file", {
      method: "PUT",
      body: JSON.stringify({ path, content }),
    }),
  studioDeleteFile: (path: string) =>
    req<{ ok: boolean }>(`/api/studio/file?path=${encodeURIComponent(path)}`, { method: "DELETE" }),
  studioDiff: (path: string) =>
    req<StudioDiffPayload>(`/api/studio/diff?path=${encodeURIComponent(path)}`),

  // Pass 4A: Eye Sync Context, CDP Pin Inspector & Visual Annotations
  updateWorkspaceContext: (ctx: Partial<RightWingContext>) =>
    req<{ ok: boolean; context: RightWingContext }>("/api/workspace/context", {
      method: "POST",
      body: JSON.stringify(ctx),
    }),
  browserInspectPoint: (x: number, y: number, tabId?: string) =>
    req<{ ok: boolean; element: BrowserInspectedElementPayload }>("/api/browser/inspect-point", {
      method: "POST",
      body: JSON.stringify({ x, y, ...(tabId ? { tabId } : {}) }),
    }),
  saveAnnotationImage: (dataUrl: string) =>
    req<{ ok: boolean; relPath: string; path: string }>("/api/annotations/save", {
      method: "POST",
      body: JSON.stringify({ dataUrl }),
    }),

  // Pass 4B: Living HOME Panel Framework & Unified Needs Me Queue
  panelsCreate: (payload: {
    id?: string;
    kind: HomePanelKind;
    title: string;
    subtitle?: string;
    size?: 1 | 2;
    pinned?: boolean;
    accent?: HomePanelAccent;
    data?: Record<string, unknown>;
  }) =>
    req<{ ok: boolean; panel: HomePanel; panels: HomePanel[] }>("/api/panels", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  panelsUpdate: (
    id: string,
    patch: {
      title?: string;
      subtitle?: string;
      size?: 1 | 2;
      pinned?: boolean;
      accent?: HomePanelAccent;
      data?: Record<string, unknown>;
      replaceData?: boolean;
    },
  ) =>
    req<{ ok: boolean; panel: HomePanel; panels: HomePanel[] }>(`/api/panels/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  panelsDelete: (id: string) =>
    req<{ ok: boolean; panels: HomePanel[] }>(`/api/panels/${encodeURIComponent(id)}`, { method: "DELETE" }),
  panelsReorder: (ids: string[]) =>
    req<{ ok: boolean; panels: HomePanel[] }>("/api/panels/reorder", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  panelsReset: () => req<{ ok: boolean; panels: HomePanel[] }>("/api/panels/reset", { method: "POST" }),
  needsMeCreate: (payload: {
    category?: NeedsMeCategory;
    severity?: "high" | "medium" | "low";
    title: string;
    impact?: string;
    recommendation?: string;
    primaryLabel?: string;
    secondaryLabel?: string;
    rightTarget?: NeedsMeItem["rightTarget"];
  }) =>
    req<{ ok: boolean; item: NeedsMeItem; items: NeedsMeItem[] }>("/api/needs-me", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  needsMeDecide: (
    id: string,
    action: "approve" | "decline" | "snooze" | "resolve",
    opts?: { reason?: string; snoozeMinutes?: number },
  ) =>
    req<{ ok: boolean; items: NeedsMeItem[]; summary?: string }>(`/api/needs-me/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify({ action, ...(opts ?? {}) }),
    }),
  needsMeRespond: (id: string, payload: NeedsMeResponsePayload) =>
    req<{
      ok: boolean;
      outcome?: string;
      summary: string;
      resumedTaskId?: string;
      spawnedTaskId?: string;
      resolvedMissionId?: string;
      learnedMemory?: boolean;
      items: NeedsMeItem[];
      awayBrief?: AwayBriefSnapshot;
    }>(`/api/needs-me/${encodeURIComponent(id)}/respond`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  needsMeMoveToChat: (id: string) =>
    req<{
      ok: boolean;
      summary: string;
      eventId?: string;
      item?: NeedsMeItem;
      items: NeedsMeItem[];
      awayBrief?: AwayBriefSnapshot;
    }>(`/api/needs-me/${encodeURIComponent(id)}/move-to-chat`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  reportPresence: (payload: {
    clientId: string;
    surface: "web" | "desktop" | "mobile" | "cli";
    focused: boolean;
    visible: boolean;
    lastInteractionAt?: number;
  }) =>
    req<{
      ok: boolean;
      presence: "active" | "away";
      activeClientCount: number;
      awaySince: number | null;
      lastAwayDurationMs: number;
      awayBrief?: AwayBriefSnapshot;
    }>("/api/presence", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  leavePresence: (clientId: string) => {
    const body = JSON.stringify({ clientId });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        navigator.sendBeacon("/api/presence/leave", new Blob([body], { type: "application/json" }));
        return Promise.resolve({ ok: true });
      } catch {
        // fallback to fetch keepalive
      }
    }
    return fetch("/api/presence/leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    })
      .then(() => ({ ok: true }))
      .catch(() => ({ ok: false }));
  },
  getAwayBrief: () => req<{ ok: boolean; awayBrief: AwayBriefSnapshot }>("/api/away-brief"),
  dismissAwayBrief: () =>
    req<{ ok: boolean; awayBrief: AwayBriefSnapshot }>("/api/away-brief/dismiss", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  // v7 Universal Triggers, Inbound Webhooks & $0 MCP Delta Watchers
  createTrigger: (payload: {
    name: string;
    description?: string;
    source: string;
    eventKind?: string;
    matchQuery?: string;
    conditions?: TriggerCondition[];
    actionMode?: TriggerActionMode;
    promptTemplate: string;
    cooldownMinutes?: number;
    enabled?: boolean;
  }) => req<{ ok: boolean; trigger: EventTriggerRule; autonomy: AutonomySnapshot }>("/api/autonomy/triggers", { method: "POST", body: JSON.stringify(payload) }),
  updateTrigger: (id: string, patch: Partial<EventTriggerRule>) =>
    req<{ ok: boolean; trigger: EventTriggerRule; autonomy: AutonomySnapshot }>(`/api/autonomy/triggers/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteTrigger: (id: string) =>
    req<{ ok: boolean; autonomy: AutonomySnapshot }>(`/api/autonomy/triggers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  testTrigger: (id: string, sample?: { title?: string; summary?: string; source?: string; kind?: string }) =>
    req<{ ok: boolean; note: string; autonomy: AutonomySnapshot }>(`/api/autonomy/triggers/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify({ ...sample, force: true }),
    }),
  triggerRuns: (id: string, limit = 15) =>
    req<{ ok: boolean; runs: TriggerRunRecord[] }>(`/api/autonomy/triggers/${encodeURIComponent(id)}/runs?limit=${limit}`),
  createWebhook: (payload: {
    name: string;
    description?: string;
    source: string;
    authMode?: WebhookAuthMode;
    secret?: string;
    eventKindPath?: string;
    titlePath?: string;
    summaryPath?: string;
    enabled?: boolean;
  }) =>
    req<{ ok: boolean; webhook: WebhookEndpointRule; endpointUrl: string; autonomy: AutonomySnapshot }>("/api/autonomy/webhooks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateWebhook: (id: string, patch: Partial<WebhookEndpointRule>) =>
    req<{ ok: boolean; webhook: WebhookEndpointRule; autonomy: AutonomySnapshot }>(`/api/autonomy/webhooks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteWebhook: (id: string) =>
    req<{ ok: boolean; autonomy: AutonomySnapshot }>(`/api/autonomy/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  testWebhook: (id: string, payload?: Record<string, unknown>) =>
    req<{ ok: boolean; event: LiveConnectorEvent; autonomy: AutonomySnapshot }>(`/api/autonomy/webhooks/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify(payload ? { payload } : {}),
    }),
  createMcpWatcher: (payload: {
    name: string;
    description?: string;
    serverId: string;
    toolName: string;
    toolArgs?: Record<string, unknown>;
    source?: string;
    eventKind?: string;
    itemsPath?: string;
    idField?: string;
    titleField?: string;
    summaryField?: string;
    intervalMinutes?: number;
    enabled?: boolean;
  }) =>
    req<{ ok: boolean; watcher: McpWatcherRule; autonomy: AutonomySnapshot }>("/api/autonomy/mcp-watchers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateMcpWatcher: (id: string, patch: Partial<McpWatcherRule>) =>
    req<{ ok: boolean; watcher: McpWatcherRule; autonomy: AutonomySnapshot }>(`/api/autonomy/mcp-watchers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteMcpWatcher: (id: string) =>
    req<{ ok: boolean; autonomy: AutonomySnapshot }>(`/api/autonomy/mcp-watchers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  pollMcpWatcher: (id: string, emitOnFirstPoll = false) =>
    req<{ ok: boolean; scanned: number; emitted: LiveConnectorEvent[]; seededBaseline?: boolean; error?: string; autonomy: AutonomySnapshot }>(
      `/api/autonomy/mcp-watchers/${encodeURIComponent(id)}/poll`,
      { method: "POST", body: JSON.stringify({ emitOnFirstPoll }) },
    ),

  // Pass 3C: Living Custom Apps Runtime (`~/neev/apps/`)
  appsList: () => req<{ ok: boolean; apps: CustomAppManifestPayload[] }>("/api/apps"),
  appsBundle: (id: string, theme: "limestone" | "basalt") =>
    req<{ ok: boolean; html: string }>(`/api/apps/${encodeURIComponent(id)}/bundle?theme=${theme}`),
  appsSource: (id: string) =>
    req<{ ok: boolean; manifest: CustomAppManifestPayload; code: string; syncCode?: string }>(
      `/api/apps/${encodeURIComponent(id)}/source`,
    ),
  appsSave: (payload: {
    id: string;
    name: string;
    description?: string;
    category?: string;
    icon?: string;
    entryFile?: "App.tsx" | "index.html";
    code: string;
    syncCode?: string;
  }) => req<{ ok: boolean; app: CustomAppManifestPayload; apps: CustomAppManifestPayload[] }>("/api/apps", { method: "POST", body: JSON.stringify(payload) }),
  appsGetState: (id: string) => req<{ ok: boolean; state: Record<string, unknown> }>(`/api/apps/${encodeURIComponent(id)}/state`),
  appsSetState: (id: string, state: Record<string, unknown>) =>
    req<{ ok: boolean }>(`/api/apps/${encodeURIComponent(id)}/state`, { method: "PUT", body: JSON.stringify({ state }) }),
  appsSync: (id: string) => req<{ ok: boolean; data?: unknown; error?: string }>(`/api/apps/${encodeURIComponent(id)}/sync`, { method: "POST" }),
  appsDelete: (id: string) => req<{ ok: boolean; apps: CustomAppManifestPayload[] }>(`/api/apps/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Agent-First V2: Neev Drive + Mounted Local Folders
  driveRoots: () => req<{ ok: boolean; roots: DriveRootPayload[] }>("/api/files/roots"),
  driveMounts: () => req<{ ok: boolean; mounts: FolderMount[] }>("/api/files/mounts"),
  driveAddMount: (payload: { hostPath: string; access: "ro" | "rw"; label?: string }) =>
    req<{ ok: boolean; mount: FolderMount; mounts: FolderMount[]; roots: DriveRootPayload[] }>("/api/files/mounts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  driveUpdateMount: (id: string, access: "ro" | "rw") =>
    req<{ ok: boolean; mount: FolderMount; mounts: FolderMount[]; roots: DriveRootPayload[] }>(
      `/api/files/mounts/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify({ access }) },
    ),
  driveRemoveMount: (id: string) =>
    req<{ ok: boolean; mounts: FolderMount[]; roots: DriveRootPayload[] }>(`/api/files/mounts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  driveList: (opts: { root?: string; path?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (opts.root) qs.set("root", opts.root);
    if (opts.path) qs.set("path", opts.path);
    if (opts.q) qs.set("q", opts.q);
    return req<{ ok: boolean; entries: DriveFileEntry[] }>(`/api/files/list?${qs.toString()}`);
  },
  driveUpload: (payload: { rootId: string; relPath: string; dataBase64: string }) =>
    req<{ ok: boolean; entry: DriveFileEntry; meta?: { summary: string } }>("/api/files/upload", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  driveSearchContent: (q: string, opts: { root?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams({ q });
    if (opts.root) qs.set("root", opts.root);
    if (opts.limit) qs.set("limit", String(opts.limit));
    return req<{
      ok: boolean;
      query: string;
      results: {
        rootId: string;
        relPath: string;
        name: string;
        ext: string;
        snippet: string;
        sizeBytes: number;
        mtimeMs: number;
      }[];
    }>(`/api/files/search-content?${qs.toString()}`);
  },
  driveMkdir: (payload: { rootId: string; relPath: string }) =>
    req<{ ok: boolean; entry: DriveFileEntry }>("/api/files/mkdir", { method: "POST", body: JSON.stringify(payload) }),
  driveDelete: (rootId: string, relPath: string) =>
    req<{ ok: boolean }>(`/api/files/entry?root=${encodeURIComponent(rootId)}&path=${encodeURIComponent(relPath)}`, {
      method: "DELETE",
    }),
  driveResolve: (path: string) =>
    req<{
      ok: boolean;
      exists: boolean;
      kind?: "file" | "article";
      rootId?: string;
      rootLabel?: string;
      relPath?: string;
      name?: string;
      ext?: string;
      sizeBytes?: number;
      access?: "ro" | "rw";
      viewPath?: string;
      viewUrl?: string;
      viewportKind?: import("@neev/core").ViewportKind;
      articleId?: string;
      code?: string;
      error?: string;
    }>(`/api/files/resolve?path=${encodeURIComponent(path)}`),

  // Agent-First V2: AES-256-GCM Encrypted Browser Password Vault & Blind Autofill
  vaultStatus: () => req<{ ok: boolean; status: VaultStatus }>("/api/vault/status"),
  vaultInit: (payload: { masterPassword: string; autoLockMinutes?: number; saveToKeyring?: boolean }) =>
    req<{ ok: boolean; status: VaultStatus }>("/api/vault/init", { method: "POST", body: JSON.stringify(payload) }),
  vaultUnlock: (masterPassword: string) =>
    req<{ ok: boolean; status: VaultStatus }>("/api/vault/unlock", { method: "POST", body: JSON.stringify({ masterPassword }) }),
  vaultLock: () => req<{ ok: boolean; status: VaultStatus }>("/api/vault/lock", { method: "POST" }),
  vaultList: () => req<{ ok: boolean; credentials: VaultCredentialSummary[]; status: VaultStatus }>("/api/vault/credentials"),
  vaultAdd: (payload: {
    domain: string;
    label?: string;
    username?: string;
    password?: string;
    totpSecret?: string;
    trustTier?: VaultTrustTier;
    authMethod?: VaultAuthMethod;
    linkedAccount?: string;
    notes?: string;
  }) => req<{ ok: boolean; credential: VaultCredentialSummary }>("/api/vault/credentials", { method: "POST", body: JSON.stringify(payload) }),
  vaultUpdate: (
    id: string,
    patch: Partial<{
      domain: string;
      label: string;
      username: string;
      password: string;
      totpSecret: string;
      trustTier: VaultTrustTier;
      authMethod: VaultAuthMethod;
      linkedAccount: string;
      notes: string;
    }>,
  ) =>
    req<{ ok: boolean; credential: VaultCredentialSummary }>(`/api/vault/credentials/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  vaultDelete: (id: string) =>
    req<{ ok: boolean }>(`/api/vault/credentials/${encodeURIComponent(id)}`, { method: "DELETE" }),
  vaultBlindFill: (payload: { credentialId?: string; tabId?: string; submit?: boolean; approvedByHuman?: boolean } = {}) =>
    req<{ ok: boolean; action: string; message: string; filledFields?: string[]; needsMeId?: string }>("/api/vault/blind-fill", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Document Creation
  driveCreateDocument: (payload: {
    rootId?: string;
    relPath: string;
    kind: "md" | "csv" | "xlsx" | "docx" | "pptx" | "mmd";
    title?: string;
  }) =>
    req<{ ok: boolean; rootId: string; relPath: string; viewUrl: string; name: string }>("/api/files/create", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Agent-First V2: 8-Tool Universal Co-Design APIs
  codesignInspect: (payload: { tabId?: string; x: number; y: number; parentSteps?: number }) =>
    req<{ ok: boolean; element: InspectedHierarchyPayload }>("/api/codesign/inspect", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  codesignRegion: (payload: { tabId?: string; rect: { x: number; y: number; width: number; height: number } }) =>
    req<{ ok: boolean; relPath: string; fileName: string; elements: { tag: string; role: string; text: string; selector: string }[] }>(
      "/api/codesign/region",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  codesignStylePreview: (payload: { tabId?: string; selector: string; styles: Record<string, string> }) =>
    req<{ ok: boolean; found: boolean; styleDiff: Record<string, { before: string; after: string }> }>("/api/codesign/style-preview", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  codesignStyleReset: (payload: { tabId?: string; selector: string }) =>
    req<{ ok: boolean; found: boolean; restored: boolean }>("/api/codesign/style-reset", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  codesignMoveGhost: (payload: {
    selector: string;
    label: string;
    originRect: { x: number; y: number; width: number; height: number };
    targetRect: { x: number; y: number; width: number; height: number };
    viewport?: { width: number; height: number };
  }) =>
    req<{ ok: boolean; descriptor: { summary: string; fromZone: string; toZone: string } }>("/api/codesign/move-ghost", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  codesignBeforeAfter: (payload: { action: "capture_before" | "commit_after" | "list"; tabId?: string; label?: string }) =>
    req<{ ok: boolean; pair?: BeforeAfterPairPayload | null; pairs?: BeforeAfterPairPayload[]; latest?: BeforeAfterPairPayload | null }>(
      "/api/codesign/before-after",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  codesignLocks: () => req<{ ok: boolean; locks: LockedUiElement[] }>("/api/codesign/locks"),
  codesignAddLock: (payload: { selector: string; label: string; urlPattern?: string }) =>
    req<{ ok: boolean; lock: LockedUiElement; locks: LockedUiElement[] }>("/api/codesign/locks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  codesignDeleteLock: (id: string) =>
    req<{ ok: boolean; locks: LockedUiElement[] }>(`/api/codesign/locks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  browserShow: (
    payload: {
      url?: string;
      reason?: string;
      handoffToUser?: boolean;
      viewportKind?: import("@neev/core").ViewportKind;
      title?: string;
      beforeUrl?: string;
      undoId?: string;
      isUpdate?: boolean;
    } = {},
  ) =>
    req<{ ok: boolean; url?: string; tabId?: string; viewportKind?: import("@neev/core").ViewportKind }>("/api/browser/show", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  browserSignInChrome: (url?: string) =>
    req<{ ok: boolean; browser: BrowserStatusPayload; message: string }>("/api/browser/signin-chrome", {
      method: "POST",
      body: JSON.stringify(url ? { url } : {}),
    }),
  browserSignInResume: () =>
    req<{ ok: boolean; browser: BrowserStatusPayload; message: string }>("/api/browser/signin-resume", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  browserHandoffComplete: (tabId?: string, note?: string) =>
    req<{ ok: boolean; resolvedCount: number; resumedTaskIds: string[]; browser: BrowserStatusPayload; message: string }>(
      "/api/browser/handoff-complete",
      {
        method: "POST",
        body: JSON.stringify({ ...(tabId ? { tabId } : {}), ...(note ? { note } : {}) }),
      },
    ),
  browserHandoffSubmitLogin: (payload: {
    tabId?: string;
    domain: string;
    username: string;
    password: string;
    saveToVault?: boolean;
  }) =>
    req<{ ok: boolean; injected: boolean; savedToVault: boolean; resolvedCount: number; resumedTaskIds: string[] }>(
      "/api/browser/handoff/submit-login",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  browserHandoffSubmitOtp: (payload: { tabId?: string; code: string }) =>
    req<{ ok: boolean; injected: boolean; resolvedCount: number; resumedTaskIds: string[] }>(
      "/api/browser/handoff/submit-otp",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
};

export function subscribeStream(
  onNotice: (n: ServerNotice) => void,
  opts?: { onOpen?: () => void; onError?: () => void },
): () => void {
  const es = new EventSource("/api/stream");
  es.onopen = () => {
    opts?.onOpen?.();
  };
  es.onerror = () => {
    opts?.onError?.();
  };
  es.onmessage = (ev) => {
    try {
      onNotice(JSON.parse(ev.data) as ServerNotice);
    } catch {
      // ignore malformed ping
    }
  };
  return () => es.close();
}
