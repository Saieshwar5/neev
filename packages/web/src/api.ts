import type {
  ActionKind,
  ActiveTurnState,
  AgentIdentity,
  ApprovalCard,
  AsyncJob,
  AutonomySnapshot,
  CalendarData,
  ConnectorId,
  ConnectorPackId,
  ConnectorStatus,
  DailySpendSummary,
  DeliverableItem,
  EventOrigin,
  GitHubData,
  HomePanel,
  HomePanelAccent,
  HomePanelKind,
  KnowHowEntry,
  LiveConnectorEvent,
  MailData,
  MailDetail,
  MailFolder,
  McpRegistryEntry,
  McpStatusSnapshot,
  MemoryFact,
  MemoryPermanence,
  NeedsMeCategory,
  NeedsMeItem,
  NeevConfig,
  NodeDescriptor,
  RightWingContext,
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
  VisualPin,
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

export interface BootstrapPayload {
  version: string;
  safeMode: boolean;
  replayMode: boolean;
  neevHome: string;
  config: NeevConfig;
  identity: AgentIdentity;
  runners: RunnerHealth[];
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
  customApps: CustomAppManifestPayload[];
  rightWingContext: RightWingContext;
  homePanels: HomePanel[];
  needsMe: NeedsMeItem[];
  autonomy: AutonomySnapshot;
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
    req<{ ok: boolean; items: NeedsMeItem[] }>(`/api/needs-me/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify({ action, ...(opts ?? {}) }),
    }),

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
