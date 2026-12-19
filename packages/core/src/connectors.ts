export type ConnectorId = "github" | "gmail" | "calendar";

export interface ConnectorStatus {
  id: ConnectorId;
  label: string;
  connected: boolean;
  needsReauth: boolean;
  account: string | null;
  authMethod: "gh-cli" | "gws-oauth" | "token" | "none";
  binaryPath: string | null;
  lastSyncedAt: number | null;
  error?: string;
}

export interface GitHubRepo {
  fullName: string;
  name: string;
  description: string;
  private: boolean;
  language: string | null;
  stars: number;
  openIssues: number;
  updatedAt: string;
  url: string;
}

export interface GitHubItem {
  id: string;
  number: number;
  repo: string;
  title: string;
  kind: "pr" | "issue";
  state: string;
  author: string;
  updatedAt: string;
  url: string;
  labels: string[];
  body?: string;
}

export interface GitHubNotification {
  id: string;
  repo: string;
  title: string;
  type: string;
  reason: string;
  unread: boolean;
  updatedAt: string;
  url: string;
}

export interface GitHubData {
  repos: GitHubRepo[];
  items: GitHubItem[];
  notifications: GitHubNotification[];
  syncedAt: number | null;
}

export type MailFolder = "inbox" | "unread" | "starred" | "sent" | "all";

export interface MailAttachment {
  filename: string;
  mimeType: string;
  size: number;
  attachmentId?: string;
}

export interface MailMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  snippet: string;
  body?: string;
  date: string;
  internalDateMs?: number;
  unread: boolean;
  starred?: boolean;
  hasAttachments?: boolean;
  labels: string[];
}

export interface MailThreadMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  date: string;
  internalDateMs?: number;
  snippet: string;
  unread: boolean;
  starred: boolean;
  messageIdHeader?: string;
  referencesHeader?: string;
  html: string | null;
  text: string;
  cleanText: string;
  attachments: MailAttachment[];
}

export interface MailDetail {
  id: string;
  threadId: string;
  subject: string;
  messages: MailThreadMessage[];
  /** Convenience fields for latest message in thread */
  html: string | null;
  text: string;
  cleanText: string;
  attachments: MailAttachment[];
}

export interface MailData {
  messages: MailMessage[];
  folder?: MailFolder;
  query?: string;
  nextPageToken?: string | null;
  syncedAt: number | null;
}

export interface CalendarSource {
  id: string;
  summary: string;
  backgroundColor: string;
  primary: boolean;
  accessRole: string;
  selected: boolean;
}

export interface CalendarAttendee {
  email: string;
  displayName?: string;
  responseStatus?: "accepted" | "declined" | "tentative" | "needsAction" | string;
  self?: boolean;
  organizer?: boolean;
}

export interface CalendarEventItem {
  id: string;
  calendarId?: string;
  calendarName?: string;
  calendarColor?: string;
  summary: string;
  description: string;
  location: string;
  meetLink: string | null;
  start: string;
  end: string;
  allDay: boolean;
  attendees: string[];
  attendeeDetails?: CalendarAttendee[];
  status: string;
  htmlLink: string;
  canEdit?: boolean;
}

export interface CalendarData {
  events: CalendarEventItem[];
  calendars?: CalendarSource[];
  rangeStart?: string;
  rangeEnd?: string;
  syncedAt: number | null;
}

export type ConnectorPackId =
  | "google-mail"
  | "google-calendar"
  | "google-drive"
  | "google-docs"
  | "google-tasks-people"
  | "github";

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink: string;
  sizeBytes?: number;
  owners?: string[];
}

export interface GoogleTaskItem {
  id: string;
  listId: string;
  listTitle: string;
  title: string;
  notes?: string;
  status: string;
  due?: string | null;
  updated?: string;
}

export interface GoogleContactItem {
  resourceName: string;
  name: string;
  email: string;
  phone?: string;
  organization?: string;
}

export interface GitHubWorkflowRun {
  id: number;
  repo: string;
  name: string;
  branch: string;
  status: string;
  conclusion: string | null;
  url: string;
  updatedAt: string;
}

export interface LiveConnectorEvent {
  id: string;
  source:
    | "gmail"
    | "calendar"
    | "drive"
    | "github"
    | "tasks"
    | "system"
    | "shopify"
    | "stripe"
    | "mcp"
    | "webhook"
    | (string & {});
  kind: string;
  resourceUri: string;
  title: string;
  summary: string;
  payload?: Record<string, unknown>;
  createdAt: number;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  liveSupported: boolean;
}

export interface McpPackSummary {
  id: ConnectorPackId;
  label: string;
  provider: "google" | "github";
  products: string[];
  enabled: boolean;
  connected: boolean;
  scopeGranted: boolean;
  liveMode: string;
  toolCount: number;
  lastPolledAt: number | null;
  note?: string;
}

export type UpstreamMcpTransport = "http" | "stdio";
export type UpstreamMcpAuthSource = "none" | "mcp-oauth" | "gh-token" | "google-token" | "vault";
export type UpstreamMcpPolicy = "gated" | "readonly" | "trusted";

export interface UpstreamMcpToolInfo {
  name: string;
  qualifiedName: string;
  description: string;
  actionKind: "read" | "write" | "send" | "delete" | "money";
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
}

export interface UpstreamMcpServerConfig {
  id: string;
  name: string;
  transport: UpstreamMcpTransport;
  url?: string;
  command?: string;
  args?: string[];
  authSource: UpstreamMcpAuthSource;
  vaultKey?: string;
  headers?: Record<string, string>;
  policy: UpstreamMcpPolicy;
  enabled: boolean;
  presetId?: string;
  /** Optional cap on tools exposed to LLMs to avoid context bloat (default 40). */
  maxTools?: number;
}

export interface UpstreamMcpServerStatus extends UpstreamMcpServerConfig {
  connected: boolean;
  needsAuth?: boolean;
  oauthSupported?: boolean;
  toolCount: number;
  readOnlyToolCount: number;
  gatedToolCount: number;
  tools: UpstreamMcpToolInfo[];
  latencyMs: number | null;
  lastSyncedAt: number | null;
  error?: string;
}

export interface McpRegistryEntry {
  id: string;
  name: string;
  title: string;
  description: string;
  version: string;
  remoteUrl: string;
  websiteUrl?: string;
}

export interface OfficialMcpPreset {
  id: string;
  name: string;
  provider: string;
  description: string;
  transport: UpstreamMcpTransport;
  url?: string;
  command?: string;
  args?: string[];
  authSource: UpstreamMcpAuthSource;
  vaultKey?: string;
  defaultPolicy: UpstreamMcpPolicy;
  docsNote: string;
}

export interface McpStatusSnapshot {
  httpEndpoint: string;
  stdioCommand: string;
  stdioArgs: string[];
  googleScopes: string[];
  googleWorkspaceOrgDetected: boolean;
  packs: McpPackSummary[];
  resources: McpResourceDescriptor[];
  upstreamServers: UpstreamMcpServerStatus[];
  officialPresets: OfficialMcpPreset[];
  liveEngineRunning: boolean;
  liveEventsCount: number;
  activeHttpSubscribers: number;
}
