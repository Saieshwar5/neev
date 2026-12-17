import type {
  ActionKind,
  ActiveTurnState,
  AgentIdentity,
  ApprovalCard,
  AsyncJob,
  CalendarData,
  ConnectorId,
  ConnectorPackId,
  ConnectorStatus,
  DailySpendSummary,
  DeliverableItem,
  GitHubData,
  KnowHowEntry,
  LiveConnectorEvent,
  MailData,
  MailDetail,
  MailFolder,
  McpRegistryEntry,
  McpStatusSnapshot,
  MemoryFact,
  MemoryPermanence,
  NeevConfig,
  NodeDescriptor,
  RunnerHealth,
  RunnerId,
  ServerNotice,
  ShellExecResult,
  SleepRunSummary,
  TaskItem,
  TimelineEvent,
  TopicChapter,
  UpstreamMcpAuthSource,
  UpstreamMcpPolicy,
  UpstreamMcpServerStatus,
  UpstreamMcpTransport,
} from "@neev/core";

export interface CredentialStatus {
  key: string;
  configured: boolean;
  hint: string | null;
  source: "vault" | "env" | "none";
}

export interface BootstrapPayload {
  version: string;
  safeMode: boolean;
  replayMode: boolean;
  neevHome: string;
  config: NeevConfig;
  identity: AgentIdentity;
  runners: RunnerHealth[];
  node: NodeDescriptor;
  browser: { running: boolean; tabs: unknown[] };
  spend: DailySpendSummary;
  credentials: CredentialStatus[];
  topics: TopicChapter[];
  chatEvents: TimelineEvent[];
  activityEvents: TimelineEvent[];
  activeTurn: ActiveTurnState | null;
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
  tasks: TaskItem[];
  approvals: ApprovalCard[];
  deliverables: DeliverableItem[];
  jobs: AsyncJob[];
  memories: MemoryFact[];
  knowhow: { file: string; entries: KnowHowEntry[] }[];
  sleepRuns: SleepRunSummary[];
  tools: { name: string; description: string; actionKind: ActionKind }[];
  connectors: ConnectorStatus[];
  githubData: GitHubData;
  mailData: MailData;
  calendarData: CalendarData;
  mcp: McpStatusSnapshot;
  liveEvents: LiveConnectorEvent[];
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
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
  sendChat: (payload: { text: string; runnerId: RunnerId; model: string; offRecord: boolean; origin?: "interactive" | "autonomous" }) =>
    req<{ ok: boolean; turnId: string }>("/api/chat", { method: "POST", body: JSON.stringify(payload) }),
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
  addMemory: (content: string, permanence: MemoryPermanence = "long") =>
    req<{ ok: boolean; memory: MemoryFact }>("/api/memory", { method: "POST", body: JSON.stringify({ content, permanence }) }),
  deleteMemory: (id: string) => req<{ ok: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: "DELETE" }),
  purgeMemory: (keyword: string) =>
    req<{ ok: boolean; memoriesDeleted: number; eventsDeleted: number }>("/api/memory/purge", {
      method: "POST",
      body: JSON.stringify({ keyword }),
    }),
  addKnowHow: (target: string, lesson: string) =>
    req<{ ok: boolean }>("/api/knowhow", { method: "POST", body: JSON.stringify({ target, lesson }) }),
  runSleep: () => req<{ ok: boolean; run: SleepRunSummary }>("/api/sleep/run", { method: "POST" }),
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
};

export function subscribeStream(onNotice: (n: ServerNotice) => void): () => void {
  const es = new EventSource("/api/stream");
  es.onmessage = (ev) => {
    try {
      onNotice(JSON.parse(ev.data) as ServerNotice);
    } catch {
      // ignore malformed ping
    }
  };
  return () => es.close();
}
