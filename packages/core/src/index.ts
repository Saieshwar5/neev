import { z } from "zod";
import type { LiveConnectorEvent } from "./connectors.ts";

export const RunnerIdSchema = z.enum(["agy", "codex", "claude", "pi", "replay"]);
export type RunnerId = z.infer<typeof RunnerIdSchema>;

export const ModelTierSchema = z.enum(["fast", "balanced", "deep"]);
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const ThemeModeSchema = z.enum(["limestone", "basalt"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const PigmentIdSchema = z.enum([
  "terracotta",
  "cobalt",
  "emerald",
  "turmeric",
  "vermilion",
  "indigo",
]);
export type PigmentId = z.infer<typeof PigmentIdSchema>;

export const EventOriginSchema = z.enum(["interactive", "autonomous"]);
export type EventOrigin = z.infer<typeof EventOriginSchema>;

export const EventRoleSchema = z.enum([
  "user",
  "assistant",
  "system",
  "tool",
  "approval",
  "needs_me",
  "steer",
  "job",
  "opinion",
]);
export type EventRole = z.infer<typeof EventRoleSchema>;

export type PresenceMode = "active" | "away";
export type PresenceClientSurface = "web" | "desktop" | "mobile" | "cli";
export type NeedsMeDeliverySurface = "chat" | "away_desk";

export type ActionKind = "money" | "delete" | "send" | "shell_external" | "write" | "read";
export type AskMode = "ask" | "told" | "never";

export interface ApprovalCard {
  id: string;
  origin: EventOrigin;
  toolName: string;
  actionKind: ActionKind;
  summary: string;
  payloadJson: string;
  payloadHash: string;
  status: "waiting" | "approved" | "declined" | "expired";
  surface?: NeedsMeDeliverySurface;
  resultSummary?: string | null;
  reason?: string | null;
  taskTitle?: string | null;
  turnId?: string | null;
  jobId?: string | null;
  createdAt: number;
  decidedAt?: number | null;
}

export interface UndoSnapshot {
  id: string;
  label: string;
  kind: "file_write" | "drive_write" | "task_create" | "task_update" | "memory_add" | "decision_add";
  target: string;
  beforeJson: string | null;
  undone: boolean;
  createdAt: number;
}

export interface TaskItem {
  id: string;
  title: string;
  notes: string;
  status: "open" | "in_progress" | "done";
  priority: "low" | "medium" | "high";
  dueDate: string | null;
  sourceEventId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DeliverableItem {
  id: string;
  name: string;
  path: string;
  kind: string;
  sizeBytes: number;
  summary: string;
  sourceTurnId: string | null;
  createdAt: number;
}

export interface AsyncJob {
  id: string;
  title: string;
  prompt: string;
  origin: EventOrigin;
  runnerId: RunnerId;
  model: string;
  status: "queued" | "running" | "paused" | "needs_approval" | "done" | "failed" | "killed" | "interrupted";
  stepCount: number;
  maxSteps: number;
  maxDurationMs: number;
  maxSpendUsd: number;
  spendUsd: number;
  progressText: string;
  resultText: string | null;
  logs: string[];
  parentTurnId: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export type MemoryPermanence = "immutable" | "long" | "medium" | "short";

/** Neev Memory v6: 11 typed memory categories across 4 groups. */
export const MEMORY_TYPES = [
  "identity",
  "preference",
  "rule",
  "current_state",
  "project",
  "commitment",
  "person",
  "decision",
  "episode",
  "playbook",
  "insight",
] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** Trust provenance level enforcing strict overwrite precedence (pinned > stated > inferred > external). */
export type MemoryTrust = "pinned" | "stated" | "inferred" | "external";

export type MemoryReviewStatus = "confirmed" | "pending_inbox" | "rejected";

export interface MemoryFact {
  id: string;
  content: string;
  category: string;
  /** Structured v6 memory type (11 types across 4 groups). */
  memoryType?: MemoryType;
  permanence: MemoryPermanence;
  /** Structured triple + scope for deterministic updates (e.g. subject='Sai', key='shoe_size', value='UK 8', scope='shopping'). */
  subject?: string | null;
  key?: string | null;
  value?: string | null;
  scope?: string | null;
  /** Trust provenance tier governing overwrite safety. */
  trust?: MemoryTrust;
  /** Private PII tier (phone, personal email, address, bank/GSTIN): excluded from default every-turn prompts. */
  isPrivate?: boolean;
  /** Optional review timestamp (for current_state / project / commitment check-ins). */
  reviewAt?: number | null;
  /** Inbox confirmation status (`pending_inbox` surfaces for 1-tap confirm/reject). */
  reviewStatus?: MemoryReviewStatus;
  entities: string[];
  sourceEventId: string | null;
  sourceQuote: string | null;
  /** Bi-temporal start: when this fact became true in real life (null = same as createdAt). */
  validFrom?: number | null;
  validUntil: number | null;
  archived: boolean;
  sleepRunId: string | null;
  /** Stored base memory strength (0.0–1.0), boosted on recall/reinforcement. */
  strength?: number;
  /** Time-decayed effective strength computed via tier half-life (0.0–1.0). */
  effectiveStrength?: number;
  /** How many times this memory has been actively recalled & reinforced. */
  recallCount?: number;
  /** ID of the newer memory that superseded this one, if any. */
  supersededBy?: string | null;
  createdAt: number;
  lastUsedAt: number;
}

export interface PersonCard {
  id: string;
  name: string;
  kind: "person" | "org";
  role: string;
  company: string;
  relationship: string;
  howWeMet: string;
  status: string;
  tone: string;
  openLoop: string;
  contactInfo: string;
  notes: string;
  isPrivate: boolean;
  lastContactAt: number;
  sourceEventId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DecisionRecord {
  id: string;
  title: string;
  choice: string;
  rationale: string;
  alternatives: string[];
  status: "active" | "revisited" | "superseded";
  revisitAt: number | null;
  entities: string[];
  sourceEventId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CommitmentRecord {
  id: string;
  owner: "user" | "agent" | "waiting_on";
  title: string;
  counterparty: string;
  status: "open" | "done" | "cancelled" | "snoozed";
  dueAt: number | null;
  scheduleId: string | null;
  sourceEventId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NowBoardSnapshot {
  rendered: string;
  generatedAt: number;
  activeProjects: { id: string; content: string; reviewAt?: number | null }[];
  currentStates: { id: string; content: string; reviewAt?: number | null; dueForReview: boolean }[];
  openCommitments: CommitmentRecord[];
  waitingOn: CommitmentRecord[];
  revisitDecisions: DecisionRecord[];
  activeTriggersCount: number;
}

export interface MemoryQuizQuestionResult {
  memoryId: string;
  kind: "memory" | "person" | "decision";
  question: string;
  expected: string;
  passed: boolean;
  matchedSummary?: string | null;
}

export interface MemoryQuizRun {
  id: string;
  ranAt: number;
  totalQuestions: number;
  passedCount: number;
  scorePct: number;
  details: MemoryQuizQuestionResult[];
}

export interface WeeklyReflectionRun {
  id: string;
  ranAt: number;
  staleStatesFlagged: number;
  staleStatesClosed: number;
  insightsAdded: number;
  duplicatesMerged: number;
  summary: string;
}

export interface SleepRunSummary {
  id: string;
  ranAt: number;
  turnsScanned: number;
  factsAdded: number;
  factsDecayed: number;
  profileUpdated: boolean;
  undone: boolean;
  notes: string;
}

export interface KnowHowEntry {
  id: string;
  file: string;
  line: string;
  date: string;
  source: string;
}

export const AgentRoleIdSchema = z.enum(["personal", "cofounder", "engineer", "designer", "researcher", "custom"]);
export type AgentRoleId = z.infer<typeof AgentRoleIdSchema>;

export interface AgentRolePreset {
  id: AgentRoleId;
  name: string;
  tagline: string;
  roleTitle: string;
  contextLabel: string;
  roleMarkdown: string;
}

export interface AgentIdentity {
  name: string;
  avatar: string;
  pigment: PigmentId;
  roleId?: AgentRoleId;
  roleTitle: string;
  traits: {
    conciseness: number; // 1-10
    proactivity: number; // 1-10
    directness: number; // 1-10
  };
  personaMarkdown: string;
}

export const AgentIdentitySchema = z.object({
  name: z.string().min(1).max(40),
  avatar: z.string().min(1).max(8),
  pigment: PigmentIdSchema,
  roleId: AgentRoleIdSchema.optional(),
  roleTitle: z.string().min(1).max(80),
  traits: z.object({
    conciseness: z.number().int().min(1).max(10),
    proactivity: z.number().int().min(1).max(10),
    directness: z.number().int().min(1).max(10),
  }),
  personaMarkdown: z.string().max(12000),
});

export interface ModelTiersConfig {
  fast: { runner: RunnerId; model: string };
  balanced: { runner: RunnerId; model: string };
  deep: { runner: RunnerId; model: string };
}

export type BrowserAutoOpenMode = "smart" | "always" | "manual";

export interface NeevConfig {
  version: number;
  theme: ThemeMode;
  activeRunner: RunnerId;
  activeModel: string;
  failoverChain: RunnerId[];
  autoFailover: boolean;
  tiers: ModelTiersConfig;
  autonomousPaused: boolean;
  dailyApiSpendCapUsd: number;
  quietHours: { enabled: boolean; start: string; end: string };
  browserAutoOpen?: BrowserAutoOpenMode;
  /** Provider order tried when a task's provider is rate-limited / unavailable (subscription CLIs only). */
  providerFallbackOrder?: RunnerId[];
  /** Max concurrently running agent tasks (default 3). Extra tasks wait in the queue. */
  maxParallelTasks?: number;
  /** Optional fast model for the always-free Front Desk session (defaults to tiers.fast when same runner). */
  frontDeskModel?: string;
  /** Per-task wall-clock timeout in ms (default 30 min). */
  taskTimeoutMs?: number;
  /** Use persistent warm sessions (ACP / stream-json) instead of spawn-per-turn (default true). */
  warmSessions?: boolean;
  /** Active local Neev Voice dictation model (default "parakeet-tdt-0.6b-v3"). */
  voiceModel?: VoiceModelId;
  /** Enable Google gemini-decision-2 ($0 output cost) for closed-ended routing & classification when GEMINI_API_KEY is set. */
  decisionModelEnabled?: boolean;
  /** Hard token budget for curated injected memory (USER.md + MEMORY.md + LESSONS.md + active short notes; default 8000). */
  memoryBudgetTokens?: number;
  /** Optional public base URL (e.g. Tailscale Funnel / Cloudflare Tunnel) shown on inbound webhook URLs. */
  publicWebhookBaseUrl?: string;
  /** Whether the user has completed the first-run setup wizard (CLI or Web UI). */
  setupCompleted?: boolean;
}

// ─── First-Run Setup & Readiness Engine ───────────────────────────────────

export interface SetupProviderStatus {
  id: Exclude<RunnerId, "replay">;
  label: string;
  tagline: string;
  billingKind: "subscription" | "api";
  installed: boolean;
  authenticated: boolean;
  authDetail: string;
  accountLabel?: string | null;
  authExpiresAt?: string | null;
  binaryPath: string | null;
  version: string | null;
  models: { id: string; label: string }[];
  defaultModel: string;
  installCommand: string | null;
  installNote: string;
  loginCommand: string | null;
  apiKeyProviders?: {
    id: "google" | "anthropic" | "openai" | "openrouter";
    label: string;
    envKey: string;
    configured: boolean;
  }[];
}

export interface SetupCapabilityStatus {
  id: "node" | "browser" | "systemd" | "github" | "gws" | "voice" | "embeddings";
  label: string;
  status: "ready" | "optional" | "attention";
  detail: string;
  optional: boolean;
}

export interface SetupReadinessReport {
  checkedAt: number;
  setupCompleted: boolean;
  needsSetup: boolean;
  neevHome: string;
  activeRunner: RunnerId;
  activeModel: string;
  readyBrainCount: number;
  recommendedRunner: Exclude<RunnerId, "replay"> | null;
  daemonRunning: boolean;
  daemonServiceManaged: boolean;
  providers: SetupProviderStatus[];
  capabilities: SetupCapabilityStatus[];
}

export interface ProviderTestResult {
  ok: boolean;
  runnerId: RunnerId;
  model: string;
  latencyMs: number;
  reply: string;
  error?: string;
}

// ─── Native Local Voice Engine (Neev Voice / sherpa-onnx) ──────────────────

export type VoiceModelId = "parakeet-tdt-0.6b-v3" | "whisper-large-v3-turbo";

export interface VoiceModelInfo {
  id: VoiceModelId;
  name: string;
  tagline: string;
  sizeLabel: string;
  languages: string;
  installed: boolean;
  active: boolean;
  recommended?: boolean;
}

export interface VoiceDownloadProgress {
  modelId: VoiceModelId;
  stage: "downloading" | "extracting" | "vad";
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

export interface VoiceEngineStatus {
  engine: "neev-voice-onnx";
  activeModelId: VoiceModelId;
  ready: boolean;
  loaded: boolean;
  vadInstalled: boolean;
  ffmpegAvailable: boolean;
  downloading: VoiceDownloadProgress | null;
  models: VoiceModelInfo[];
  lastError: string | null;
}

export interface VoiceClipMeta {
  id: string;
  audioUrl: string;
  mimeType: string;
  durationMs: number;
  peaks: number[];
  status: "transcribing" | "ready" | "needs_setup" | "error";
  transcript: string | null;
  modelId: VoiceModelId;
  transcribeMs?: number;
  error?: string;
}

// ─── Neev Memory v2: Episodic Memory & Dynamic Recall ──────────────────────

export type MemoryEpisodeKind = "task" | "article" | "conversation";

export interface MemoryEpisode {
  id: string;
  title: string;
  summary: string;
  kind: MemoryEpisodeKind;
  entities: string[];
  sourceId: string | null;
  createdAt: number;
}

export type ProspectiveMemoryStatus = "active" | "triggered" | "dismissed" | "expired";

export interface ProspectiveMemory {
  id: string;
  triggerText: string;
  actionNote: string;
  sourceEventId: string | null;
  status: ProspectiveMemoryStatus;
  expiresAt: number | null;
  createdAt: number;
  triggeredAt: number | null;
  lastMatchedEventId: string | null;
}

export interface EntityEdge {
  id: string;
  srcEntity: string;
  srcNorm: string;
  relation: string;
  dstEntity: string;
  dstNorm: string;
  confidence: number;
  sourceEventId: string | null;
  validFrom: number | null;
  validUntil: number | null;
  createdAt: number;
}

export interface EntityDossier {
  entity: string;
  entityNorm: string;
  edges: EntityEdge[];
  memories: MemoryFact[];
  recentEvents: TimelineEvent[];
}

export interface MemoryAttribution {
  memories: { id: string; content: string; category: string }[];
  episodes: { id: string; title: string }[];
  prospective: { id: string; triggerText: string; actionNote: string }[];
  archiveSeqs: number[];
}

export interface MemoryRecallResult {
  facts: MemoryFact[];
  episodes: MemoryEpisode[];
  knowhow: string[];
  prospective?: ProspectiveMemory[];
  people?: PersonCard[];
  decisions?: DecisionRecord[];
  commitments?: CommitmentRecord[];
  archiveHits?: TimelineEvent[];
  graphEntities?: string[];
  temporalLabel?: string | null;
  attribution?: MemoryAttribution;
}

// ─── Neev Memory v3–v5: Context-Length Compaction, Embeddings & Overview ────

export interface CompactionStructuredData {
  activeGoals: string[];
  decisionsAndConstraints: string[];
  /** Non-droppable standing rules & negative constraints preserved verbatim across compactions. */
  hardConstraints?: string[];
  filesAndIds: string[];
  openQuestions: string[];
  userPreferences: string[];
  narrativeSummary: string;
}

export interface ContextCompaction {
  id: string;
  fromSeq: number;
  toSeq: number;
  turnsCompacted: number;
  summary: string;
  structured: CompactionStructuredData;
  tokenEstimate: number;
  modelWindow: number;
  createdAt: number;
}

export interface ContextBudgetSnapshot {
  model: string;
  modelWindow: number;
  targetBudgetTokens: number;
  compactThresholdPct: number;
  prefixTokens: number;
  checkpointTokens: number;
  rawHistoryTokens: number;
  usedTokens: number;
  pct: number;
  rawTurnsCount: number;
  shouldCompact: boolean;
  latestCompaction: ContextCompaction | null;
  totalCompactions: number;
}

export interface EmbeddingEngineStatus {
  mode: "onnx" | "lexical-fallback";
  modelId: string;
  ready: boolean;
  downloading: boolean;
  indexedCount: number;
  lastError: string | null;
}

export interface CuratedMemoryBudgetSnapshot {
  usedTokens: number;
  capTokens: number;
  pct: number;
  activeCount: number;
  archivedCount: number;
  byTier: Record<MemoryPermanence, number>;
}

export interface ArchiveStatsSnapshot {
  totalTopics: number;
  totalEpisodes: number;
  totalEntities: number;
  unsortedEvents: number;
  prospectiveActiveCount?: number;
  entityEdgesCount?: number;
}

export interface ClassifierHealthSnapshot {
  llmCalls: number;
  fallbackCalls: number;
  retries: number;
  lastFallbackReason: string | null;
  lastFallbackAt: number | null;
}

export interface BrainHistoryCommit {
  sha: string;
  date: string;
  message: string;
}

export interface MemoryOverviewSnapshot {
  budget: ContextBudgetSnapshot;
  memoryBudget?: CuratedMemoryBudgetSnapshot;
  archiveStats?: ArchiveStatsSnapshot;
  embeddings: EmbeddingEngineStatus;
  classifierHealth?: ClassifierHealthSnapshot;
  gitHistoryCount?: number;
  compactions: ContextCompaction[];
  lastSleepRun: SleepRunSummary | null;
  nextAutoSleepAt: number | null;
  /** Neev Memory v6 telemetry */
  nowBoard?: NowBoardSnapshot;
  pendingInboxCount?: number;
  privateCount?: number;
  peopleCount?: number;
  decisionsCount?: number;
  openCommitmentsCount?: number;
  latestQuiz?: MemoryQuizRun | null;
  latestWeeklyReflection?: WeeklyReflectionRun | null;
  byType?: Record<string, number>;
}

// ─── Async Agent Engine: Tasks, Front Desk routing ─────────────────────────

export const AgentTaskStatusSchema = z.enum(["queued", "running", "waiting_on_you", "done", "failed", "cancelled"]);
export type AgentTaskStatus = z.infer<typeof AgentTaskStatusSchema>;

export type AgentTaskOrigin = "interactive" | "schedule" | "autonomous";

/** Transport used to drive a provider CLI or direct pi-ai API session. */
export type SessionTransport = "acp" | "codex-app-server" | "stream-json" | "spawn" | "pi-api";

export interface DecisionModelStatus {
  model: string;
  configured: boolean;
  enabled: boolean;
  outputCostUsd: number;
  callsCount: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface AgentTask {
  id: string;
  /** Human-friendly sequential number ("Task #12"). */
  number: number;
  title: string;
  /** Original instruction that created the task. */
  prompt: string;
  status: AgentTaskStatus;
  providerId: RunnerId;
  model: string;
  /** True when the provider was explicitly chosen for this task (PATCH override). */
  providerOverride: boolean;
  /** Provider CLI conversation / ACP session id, when known. */
  sessionId: string | null;
  transport: SessionTransport | null;
  origin: AgentTaskOrigin;
  scheduleId?: string | null;
  topicId?: string | null;
  /** Timeline event (user message) that spawned this task. */
  sourceEventId?: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  lastProgress: string;
  progressPct?: number | null;
  resultSummary?: string | null;
  error?: string | null;
  /** Pending question for the founder when status = waiting_on_you. */
  question?: string | null;
  /** Notes delivered while the task was not running, applied at next turn. */
  pendingNotes: number;
  attempts: number;
}

export interface AgentTaskMessage {
  id: string;
  taskId: string;
  role: "user" | "note" | "assistant" | "progress" | "system";
  content: string;
  /** Note not yet delivered to the worker session. */
  pending: boolean;
  eventId: string | null;
  createdAt: number;
}

export interface TaskRouteDecision {
  kind: "answer" | "new_task" | "route_to_task" | "cancel_task";
  taskId?: string;
  title?: string;
  reason: string;
  /** How the decision was made: explicit user syntax, LLM header, or heuristic fallback. */
  via?: "explicit" | "llm" | "fallback";
}

export interface AgentArticle {
  id: string;
  title: string;
  subtitle: string;
  category: string;
  readMinutes: number;
  summary: string;
  highlights: string;
  coverSvg: string | null;
  filePath: string;
  messageEventId: string | null;
  taskId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TimelineEvent {
  id: string;
  seq: number;
  origin: EventOrigin;
  role: EventRole;
  content: string;
  topicId: string | null;
  runnerId: RunnerId | null;
  model: string | null;
  offRecord: boolean;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  rawCli?: string | null;
  contextSlices?: ContextSlice[] | null;
  meta?: Record<string, unknown> | null;
  createdAt: number;
}

export interface ContextSlice {
  label: string;
  chars: number;
  approxTokens: number;
  cachedPrefix: boolean;
}

export type TopicKind = "project" | "topic" | "person" | "ops" | "general";

export interface TopicChapter {
  id: string;
  title: string;
  summary: string;
  kind?: TopicKind;
  archived?: boolean;
  eventCount: number;
  lastEventAt: number;
  createdAt: number;
}

export interface TopicOrganizationSummary {
  messagesSorted: number;
  topicsCreated: number;
  topicsMerged: number;
  topicsArchived: number;
  totalActiveTopics: number;
  notes: string;
}

export interface RunnerHealth {
  id: RunnerId;
  label: string;
  billingKind: "subscription" | "api" | "local";
  installed: boolean;
  authenticated: boolean;
  accountLabel?: string | null;
  authExpiresAt?: string | null;
  binaryPath: string | null;
  version: string | null;
  latencyMs: number | null;
  models: { id: string; label: string }[];
  cooldownUntil: number | null;
  error?: string;
}

export interface DailySpendSummary {
  date: string;
  cliTurns: number;
  apiTurns: number;
  apiSpendUsd: number;
  dailyCapUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

export interface ActiveTurnState {
  turnId: string;
  runnerId: RunnerId;
  model: string;
  origin: EventOrigin;
  startedAt: number;
  text: string;
  status: "running" | "steered" | "loop_broken" | "done" | "error" | "aborted";
  steersQueued: number;
  rawLines: string[];
  error?: string;
  /** "frontdesk" when produced by the always-free Front Desk session. */
  kind?: "frontdesk" | "legacy";
  /** Routing decision once the Front Desk header was parsed. */
  decision?: TaskRouteDecision;
  /** Messages waiting for the Front Desk behind this turn. */
  queuedMessages?: number;
}

export interface VisualPin {
  index: number;
  kind: "point" | "box";
  /** Normalized 0..1 coordinates relative to the visual viewport/page */
  x: number;
  y: number;
  w?: number;
  h?: number;
  note?: string;
  page?: number;
  elementTag?: string;
  elementText?: string;
  elementSelector?: string;
}

export interface RightWingContext {
  eyeSync: boolean;
  activeApp: "home" | "browser" | "studio" | "apps";
  updatedAt: number;
  web?: {
    url: string;
    title: string;
    private: boolean;
    tabCount: number;
  };
  studio?: {
    path: string;
    ext: string;
    page?: number;
    totalPages?: number;
    selectedRows?: number[];
    selectionSnippet?: string;
  };
  apps?: {
    appId: string;
    name: string;
    stateSummary?: string;
  };
  pins?: VisualPin[];
}

export interface BrowserAgentAction {
  id: string;
  kind: "click" | "type" | "navigate" | "read";
  /** Viewport pixels (0..viewport.width, 0..viewport.height) */
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  label: string;
  tabId?: string;
  timestamp: number;
}

export type HomePanelKind =
  | "live_feed"
  | "metric_strip"
  | "table"
  | "progress"
  | "checklist"
  | "note_brief"
  | "launcher"
  | "micro_app";

export type HomePanelAccent = "terracotta" | "emerald" | "turmeric" | "vermilion" | "ink";

export interface HomePanel {
  id: string;
  kind: HomePanelKind;
  title: string;
  subtitle: string;
  /** 1 = half-width (1 column), 2 = full-width (2 columns) */
  size: 1 | 2;
  sortOrder: number;
  pinned: boolean;
  accent: HomePanelAccent;
  updatedBy: "kiran" | "founder" | "system";
  /** Typed panel payload specific to `kind` */
  data: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export type NeedsMeCategory = "money_commitment" | "blocked_job" | "ops_exception" | "proactive_move";

export type NeedsMeKind =
  | "draft_review"
  | "content_review"
  | "decision_choice"
  | "input_needed"
  | "money_approval"
  | "action_approval"
  | "human_handoff"
  | "alert_escalation";

export type NeedsMeUrgency = "urgent" | "high" | "normal" | "low";

export interface NeedsMeDraftPayload {
  channel: string;
  recipient?: string;
  subject?: string;
  body: string;
  draftId?: string;
  editable?: boolean;
  sourceContext?: string;
}

export interface NeedsMeContentPayload {
  platform?: string;
  title?: string;
  body: string;
  mediaPath?: string;
  scheduledFor?: string;
}

export interface NeedsMeChoiceOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface NeedsMeInputField {
  id: string;
  label: string;
  type: "text" | "number" | "select" | "boolean";
  placeholder?: string;
  options?: string[];
  required?: boolean;
  defaultValue?: string | number | boolean;
}

export interface NeedsMeMoneyPayload {
  amount: number;
  currency: string;
  payee: string;
  reason?: string;
  recurring?: boolean;
  reversible?: boolean;
}

export interface NeedsMePayload {
  draft?: NeedsMeDraftPayload;
  content?: NeedsMeContentPayload;
  choices?: NeedsMeChoiceOption[];
  fields?: NeedsMeInputField[];
  money?: NeedsMeMoneyPayload;
  handoff?: {
    wall?: string;
    url?: string;
    instructions?: string;
    authMethod?:
      | VaultAuthMethod
      | "oauth"
      | "captcha"
      | "otp"
      | "banking"
      | "login"
      | "signin"
      | "rate"
      | "blocked"
      | "verification";
    appName?: string;
    domain?: string;
    scopes?: string[];
    tabId?: string;
    canOpenCleanChrome?: boolean;
  };
  toolArgsPreview?: Record<string, unknown>;
  actionKind?: ActionKind;
  reason?: string;
  taskTitle?: string;
}

export type NeedsMeCallbackSpec =
  | { mode: "resume_task"; taskId: string }
  | { mode: "spawn_followup"; title: string; promptTemplate: string }
  | { mode: "invoke_tool"; toolName: string; args: Record<string, unknown>; editedBodyArgKey?: string }
  | { mode: "notify_only" };

export interface NeedsMeResponsePayload {
  action: "approve" | "decline" | "snooze" | "choose" | "submit_input" | "request_changes" | "handoff_done" | "resolve";
  choiceId?: string;
  choiceLabel?: string;
  editedBody?: string;
  answers?: Record<string, unknown>;
  rememberDefault?: boolean;
  note?: string;
  snoozeMinutes?: number;
  respondedAt?: number;
}

export interface NeedsMeItem {
  id: string;
  /** Either an ActionGate approval ID or a standalone needs_me item ID */
  source: "approval" | "custom";
  category: NeedsMeCategory;
  severity: "high" | "medium" | "low";
  /** Rich v7 Request Type (8 structured interactive card archetypes) */
  kind?: NeedsMeKind;
  urgency?: NeedsMeUrgency;
  title: string;
  impact: string;
  recommendation: string;
  primaryLabel: string;
  secondaryLabel: string;
  rightTarget?: {
    app: "home" | "browser" | "studio" | "apps";
    label: string;
    pathOrUrl?: string;
  };
  status: "open" | "snoozed" | "approved" | "declined" | "resolved";
  /** Where this item should surface: inline in active Chat or in the While-You-Were-Away Left Desk */
  surface?: NeedsMeDeliverySurface;
  snoozedUntil: number | null;
  approvalId?: string;
  toolName?: string;
  /** Typed interactive payload (draft, content, choices, fields, money, handoff) */
  payload?: NeedsMePayload | null;
  /** Executable continuation callback fired when the user acts on this card */
  onApprove?: NeedsMeCallbackSpec | null;
  /** Recorded user response once decided */
  response?: NeedsMeResponsePayload | null;
  taskId?: string | null;
  missionId?: string | null;
  triggerId?: string | null;
  triggerEventId?: string | null;
  dedupeKey?: string | null;
  expiresAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface QuietHandledReceipt {
  id: string;
  kind: "task_done" | "schedule_run" | "trigger_handled" | "deliverable" | "article";
  icon: string;
  title: string;
  summary: string;
  createdAt: number;
  rightTarget?: NeedsMeItem["rightTarget"];
  articleId?: string;
}

export interface AwayBriefSnapshot {
  presence: PresenceMode;
  activeClientCount: number;
  awaySince: number | null;
  lastAwayDurationMs: number;
  /** Open items that occurred while user was away (or explicitly routed to away_desk) */
  awayItems: NeedsMeItem[];
  /** Quietly handled receipts & ready deliverables from while user was away */
  quietHandled: QuietHandledReceipt[];
  /** Concise 1-line human executive summary */
  summaryLine: string;
}

export type ScheduleKind = "recurring" | "until_resolved" | "strategic_monitor" | "once";

export type ScheduleStatus = "active" | "paused" | "snoozed" | "resolved" | "expired";

export type ScheduleDeliveryMode = "always_chat" | "diff_only" | "draft_and_ask" | "silent_log";

export type ScheduleEscalationPolicy = "auto_expire_silent" | "escalate_needs_me" | "summary_in_chat";

export type ScheduleIntervalMode =
  | "every_minutes"
  | "every_hours"
  | "daily"
  | "weekdays"
  | "weekly"
  | "monthly"
  | "once"
  | "agent_adaptive"
  | "cron";

export interface ScheduleIntervalSpec {
  mode: ScheduleIntervalMode;
  everyN?: number;
  hour?: number;
  minute?: number;
  /** 0 = Sunday .. 6 = Saturday */
  weekdays?: number[];
  dayOfMonth?: number;
  /** Exact epoch ms for one-shot wake-ups */
  runAt?: number;
  cronExpr?: string;
}

export interface ScheduleRunRecord {
  id: string;
  scheduleId: string;
  ranAt: number;
  outcome: "ok" | "no_change" | "nudged" | "resolved" | "escalated" | "expired" | "error";
  summary: string;
  diffDetected: boolean;
  nextWakeReason: string | null;
}

export interface ScheduleRule {
  id: string;
  name: string;
  description: string;
  /** Standard 5-field cron expression: min hour dom month dow */
  cronExpr: string;
  prompt: string;
  /** Optional built-in zero-LLM action, e.g. "sleep" */
  builtinAction?: "sleep" | null;
  runnerId?: RunnerId | null;
  enabled: boolean;
  respectQuietHours: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: "idle" | "running" | "ok" | "skipped" | "error";
  lastJobId: string | null;
  lastNote: string;
  runCount: number;
  /** Who created this schedule. Agent-created schedules can be reviewed/undone in the UI. */
  createdBy?: "user" | "agent" | "system";
  /** Last AgentTask created by this schedule (when schedules run as tasks). */
  lastTaskId?: string | null;
  /** Living Mission fields (v6 autonomous self-scheduling & bounded lifespans) */
  kind?: ScheduleKind;
  status?: ScheduleStatus;
  intervalSpec?: ScheduleIntervalSpec | null;
  expiresAt?: number | null;
  maxRuns?: number | null;
  stopCondition?: string | null;
  deliveryMode?: ScheduleDeliveryMode;
  escalationPolicy?: ScheduleEscalationPolicy;
  stateJson?: Record<string, unknown> | null;
  snoozedUntil?: number | null;
  resolvedAt?: number | null;
  resolvedNote?: string | null;
  autoMatchKeywords?: string[];
  recentRuns?: ScheduleRunRecord[];
  createdAt: number;
  updatedAt: number;
}

export type TriggerSource =
  | "gmail"
  | "github"
  | "calendar"
  | "drive"
  | "shopify"
  | "stripe"
  | "mcp"
  | "webhook"
  | "any"
  | (string & {});

export type TriggerActionMode = "draft_and_ask" | "auto_safe" | "notify_only";

export interface TriggerCondition {
  /** Dot-path into event payload or top-level field (e.g. "total_price", "customer.email", "rating") */
  field: string;
  op: "eq" | "neq" | "contains" | "not_contains" | "gt" | "gte" | "lt" | "lte" | "exists";
  value?: string | number | boolean;
}

export interface TriggerRunRecord {
  id: string;
  triggerId: string;
  eventId: string | null;
  source: string;
  eventTitle: string;
  ranAt: number;
  outcome: "fired" | "notify_only" | "skipped_cooldown" | "skipped_guardrail" | "no_action" | "error";
  taskId: string | null;
  note: string;
}

export interface EventTriggerRule {
  id: string;
  name: string;
  description: string;
  source: TriggerSource;
  /** Optional event kind match (e.g. "gmail.message.received", "order.refund", or pipe-separated) */
  eventKind?: string | null;
  /** Optional pipe-separated keywords matched case-insensitively against event title+summary (e.g. "quote|invoice|rfq") */
  matchQuery: string;
  /** Optional structured JSON payload predicates evaluated at $0 before firing */
  conditions?: TriggerCondition[];
  /** Playbook safety policy: draft_and_ask (default), auto_safe, or notify_only ($0 Needs Me alert) */
  actionMode?: TriggerActionMode;
  /** Prompt template supporting {{title}}, {{summary}}, {{source}}, {{kind}}, {{payload}} (wrapped in untrusted_data) */
  promptTemplate: string;
  cooldownMinutes: number;
  enabled: boolean;
  fireCount: number;
  lastFiredAt: number | null;
  lastJobId: string | null;
  lastTaskId?: string | null;
  lastNote: string;
  recentRuns?: TriggerRunRecord[];
  createdAt: number;
  updatedAt: number;
}

export type WebhookAuthMode = "bearer" | "shopify_hmac" | "stripe_hmac" | "github_hmac" | "none";

export interface WebhookEndpointRule {
  id: string;
  name: string;
  description: string;
  /** Source tag assigned to emitted events (e.g. "shopify", "stripe", "custom:warehouse") */
  source: string;
  authMode: WebhookAuthMode;
  /** Shared secret used to verify Bearer token or HMAC-SHA256 signature */
  secret: string;
  /** Optional dot-paths to map arbitrary incoming JSON into normalized event fields */
  eventKindPath?: string | null;
  titlePath?: string | null;
  summaryPath?: string | null;
  dedupeKeyPath?: string | null;
  enabled: boolean;
  hitCount: number;
  lastHitAt: number | null;
  lastEventTitle?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface McpWatcherRule {
  id: string;
  name: string;
  description: string;
  /** Connected upstream MCP server ID (or built-in server key) */
  serverId: string;
  /** Read-only tool name on that MCP server (e.g. "list_orders", "list_tickets") */
  toolName: string;
  /** Static JSON args passed to the read-only MCP tool */
  toolArgs: Record<string, unknown>;
  /** Source tag assigned to emitted events (e.g. "shopify", "linear", "mcp:stripe") */
  source: string;
  eventKind: string;
  /** Dot-path to array of items inside tool response (blank = auto-detect top array / items / data) */
  itemsPath?: string | null;
  idField: string;
  titleField: string;
  summaryField?: string | null;
  intervalMinutes: number;
  enabled: boolean;
  lastPolledAt: number | null;
  lastEmittedCount: number;
  lastError?: string | null;
  seenIdsCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface HeartbeatConfig {
  enabled: boolean;
  intervalMinutes: number;
  quietStartHour: number;
  quietEndHour: number;
  lastCheckedAt: number | null;
  lastSummary: string;
  /** Proactive Inbox & Signal Triage: wake agent on actionable live signals to prep drafts & ask founder. */
  proactiveTriageEnabled?: boolean;
  proactiveSources?: TriggerSource[];
  proactiveCoalesceSeconds?: number;
  proactiveMaxWakeupsPerDay?: number;
  proactiveLastSummary?: string;
  proactiveWakeupsToday?: number;
}

export interface AutonomySnapshot {
  schedules: ScheduleRule[];
  triggers: EventTriggerRule[];
  webhooks?: WebhookEndpointRule[];
  mcpWatchers?: McpWatcherRule[];
  publicWebhookBaseUrl?: string | null;
  heartbeat: HeartbeatConfig;
  inQuietHours: boolean;
}

export interface FolderMount {
  id: string;
  label: string;
  hostPath: string;
  access: "ro" | "rw";
  createdAt: number;
}

export interface DriveFileEntry {
  name: string;
  /** Full absolute path on host */
  path: string;
  /** Path relative to the root (workspace or mount) */
  relPath: string;
  rootId: string;
  rootLabel: string;
  access: "ro" | "rw";
  kind: "dir" | "file";
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
}

export type VaultTrustTier = "auto" | "ask" | "human_only";

export type VaultAuthMethod = "password" | "google_oauth" | "github_oauth" | "microsoft_oauth" | "apple_oauth" | "passkey";

export interface VaultCredentialSummary {
  id: string;
  domain: string;
  label: string;
  username: string;
  trustTier: VaultTrustTier;
  authMethod?: VaultAuthMethod;
  linkedAccount?: string;
  hasTotp: boolean;
  notes: string;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  count: number;
  adapter: "local-aes256gcm" | "bitwarden" | "1password";
  autoLockMinutes: number;
}

export type UiFeedbackKind =
  | "pick"
  | "pin"
  | "sketch"
  | "region"
  | "move_ghost"
  | "style_tweak"
  | "lock"
  | "doc_selection";

export interface UiFeedbackChip {
  id: string;
  badge: number;
  kind: UiFeedbackKind;
  label: string;
  source: "browser" | "document";
  tabId?: string;
  url?: string;
  note?: string;
  selector?: string;
  axRef?: string;
  tag?: string;
  rect?: { x: number; y: number; width: number; height: number };
  targetRect?: { x: number; y: number; width: number; height: number };
  styleDiff?: Record<string, { before: string; after: string }>;
  imageRelPath?: string;
  filePath?: string;
  rangeLabel?: string;
  selectionText?: string;
  createdAt: number;
}

export interface LockedUiElement {
  id: string;
  urlPattern: string;
  selector: string;
  label: string;
  createdAt: number;
}

export type ServerNotice =
  | { type: "hello"; safeMode: boolean; autonomousPaused: boolean; version: string }
  | { type: "timeline_changed"; latestSeq: number }
  | { type: "turn_started"; turn: ActiveTurnState }
  | { type: "turn_delta"; turnId: string; delta: string; rawLine?: string }
  | { type: "turn_steered"; turnId: string; note: string }
  | { type: "turn_finished"; turnId: string; eventId?: string; status: ActiveTurnState["status"]; error?: string; rateLimited?: boolean }
  | { type: "config_changed" }
  | { type: "identity_changed" }
  | { type: "doctor_updated"; runners: RunnerHealth[] }
  | { type: "kill_switch_changed"; paused: boolean }
  | { type: "approval_changed"; approvalId: string; status: ApprovalCard["status"] }
  | { type: "tasks_changed" }
  | { type: "deliverables_changed" }
  | { type: "jobs_changed"; jobId?: string }
  | { type: "memory_changed" }
  | { type: "connectors_changed"; connectorId?: string }
  | { type: "connector_event"; event: LiveConnectorEvent }
  | { type: "mcp_changed" }
  | { type: "browser_changed" }
  | { type: "browser_action"; action: BrowserAgentAction }
  | { type: "workspace_context_changed"; context: RightWingContext }
  | { type: "panels_changed"; panelId?: string; updatedBy?: "kiran" | "founder" | "system" }
  | { type: "needs_me_changed"; itemId?: string }
  | { type: "presence_changed"; presence: PresenceMode; activeClientCount: number }
  | { type: "autonomy_changed" }
  | { type: "files_changed"; rootId?: string; relPath?: string; mtimeMs?: number }
  | { type: "vault_changed" }
  | { type: "ui_feedback_chip"; chip: UiFeedbackChip }
  | {
      type: "browser_open_requested";
      reason: string;
      url?: string;
      tabId?: string;
      handoffToUser?: boolean;
      interactive?: boolean;
      viewportKind?: ViewportKind;
      title?: string;
      beforeUrl?: string;
      undoId?: string;
      isUpdate?: boolean;
      needsMeId?: string;
      authMethod?: string;
    }
  | { type: "task_created"; task: AgentTask; eventId?: string }
  | { type: "task_updated"; task: AgentTask }
  | { type: "task_progress"; taskId: string; progress: string; progressPct?: number | null; delta?: string }
  | { type: "task_routed"; taskId: string; eventId: string; decision: TaskRouteDecision; previousTaskId?: string | null }
  | { type: "task_finished"; task: AgentTask; eventId?: string }
  | { type: "frontdesk_delta"; turnId: string; delta: string; decision?: TaskRouteDecision }
  | { type: "article_changed"; articleId: string };

export type ViewportKind = "product" | "image" | "document" | "preview" | "handoff" | "peek";

export function inferViewportKindFromUrl(url?: string, opts?: { handoffToUser?: boolean; interactive?: boolean }): ViewportKind {
  if (opts?.handoffToUser) return "handoff";
  const raw = (url ?? "").trim();
  const clean = raw.split("?")[0]!.split("#")[0]!.toLowerCase();
  if (/\.(stl|obj|glb|gltf|3mf)$/.test(clean)) {
    return "product";
  }
  if (/\.(png|jpe?g|webp|gif|svg|bmp|avif)$/.test(clean)) {
    return "image";
  }
  if (
    clean.includes("/view/") &&
    (/\.(pdf|docx?|xlsx?|ods|pptx?|csv|tsv|md|markdown|mmd|txt|json|jsonl|ya?ml|toml|py|ts|tsx|js|jsx|css|sql|log|sh)$/.test(clean) ||
      !/\.(html?|htm)$/.test(clean))
  ) {
    return "document";
  }
  if (
    clean.includes("/app/") ||
    /\.(html?|htm)$/.test(clean) ||
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(clean)
  ) {
    return "preview";
  }
  if (opts?.interactive === false) return "peek";
  return "handoff";
}

export * from "./node-transport.ts";
export * from "./safety.ts";
export * from "./connectors.ts";
