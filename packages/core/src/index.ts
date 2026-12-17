import { z } from "zod";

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

export const EventRoleSchema = z.enum(["user", "assistant", "system", "tool", "approval", "steer"]);
export type EventRole = z.infer<typeof EventRoleSchema>;

export interface AgentIdentity {
  name: string;
  avatar: string;
  pigment: PigmentId;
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

export interface TopicChapter {
  id: string;
  title: string;
  summary: string;
  eventCount: number;
  lastEventAt: number;
  createdAt: number;
}

export interface RunnerHealth {
  id: RunnerId;
  label: string;
  billingKind: "subscription" | "api" | "local";
  installed: boolean;
  authenticated: boolean;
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
  | { type: "kill_switch_changed"; paused: boolean };

export * from "./node-transport.ts";
export * from "./safety.ts";
