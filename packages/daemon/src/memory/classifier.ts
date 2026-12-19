/**
 * Provider-Agnostic Typesafe Classification Layer (inspired by ocean-1).
 *
 * Routes compact, structured classification jobs to whichever fast/cheap model
 * the user is authenticated with (Gemini Flash-Lite / agy carbon-low, Claude Haiku,
 * or OpenAI Nano/Mini) and validates every response at runtime with Zod.
 * Always includes a deterministic fallback so Neev never breaks offline or on malformed JSON.
 */
import { z } from "zod";
import type { ClassifierHealthSnapshot } from "@neev/core";

export type FastLlmRunner = (prompt: string) => Promise<string>;

const classifierStats: ClassifierHealthSnapshot = {
  llmCalls: 0,
  fallbackCalls: 0,
  retries: 0,
  lastFallbackReason: null,
  lastFallbackAt: null,
};

export function getClassifierHealthSnapshot(): ClassifierHealthSnapshot {
  return { ...classifierStats };
}

export function resetClassifierHealthSnapshot(): void {
  classifierStats.llmCalls = 0;
  classifierStats.fallbackCalls = 0;
  classifierStats.retries = 0;
  classifierStats.lastFallbackReason = null;
  classifierStats.lastFallbackAt = null;
}

// 1. Engineered 7-Section Compaction Checkpoint Schema (with non-droppable hardConstraints + pre-flush facts)
export const CompactionCheckpointSchema = z.object({
  activeGoals: z.array(z.string().max(200)).max(8).default([]),
  decisionsAndConstraints: z.array(z.string().max(240)).max(12).default([]),
  hardConstraints: z.array(z.string().max(240)).max(12).default([]),
  filesAndIds: z.array(z.string().max(180)).max(16).default([]),
  openQuestions: z.array(z.string().max(200)).max(8).default([]),
  userPreferences: z.array(z.string().max(200)).max(10).default([]),
  durableFactsToFlush: z
    .array(
      z.object({
        content: z.string().min(6).max(260),
        category: z.enum(["preference", "constraint", "project", "person", "fact"]).default("fact"),
        permanence: z.enum(["immutable", "long", "medium", "short"]).default("medium"),
      }),
    )
    .max(6)
    .default([]),
  narrativeSummary: z.string().max(1200).default(""),
});
export type CompactionCheckpointResult = z.infer<typeof CompactionCheckpointSchema>;

// 3. Batched Daily Memory Consolidation & Lifecycle Schema
export const DailyConsolidationBatchSchema = z.object({
  add: z
    .array(
      z.object({
        content: z.string().min(6).max(400),
        category: z.enum(["preference", "constraint", "project", "person", "fact"]).default("fact"),
        permanence: z.enum(["immutable", "long", "medium", "short"]).default("long"),
        entities: z.array(z.string().max(60)).max(6).default([]),
      }),
    )
    .max(15)
    .default([]),
  supersede: z
    .array(
      z.object({
        oldId: z.string(),
        reason: z.string().max(160).default("Superseded by newer fact"),
      }),
    )
    .max(12)
    .default([]),
  lifecycle: z
    .array(
      z.object({
        id: z.string(),
        action: z.enum(["reinforce", "promote", "archive"]),
        nextPermanence: z.enum(["immutable", "long", "medium", "short"]).optional(),
        reason: z.string().max(140).optional(),
      }),
    )
    .max(15)
    .default([]),
  episodes: z
    .array(
      z.object({
        title: z.string().min(3).max(120),
        summary: z.string().min(10).max(360),
        entities: z.array(z.string().max(60)).max(6).default([]),
      }),
    )
    .max(6)
    .default([]),
  profileBullets: z.array(z.string().max(180)).max(4).default([]),
  companyBullets: z.array(z.string().max(180)).max(4).default([]),
  decisionBullets: z.array(z.string().max(200)).max(4).default([]),
  knowhowLessons: z.array(z.string().max(220)).max(4).default([]),
  edges: z
    .array(
      z.object({
        src: z.string().min(2).max(80),
        relation: z.string().min(2).max(48),
        dst: z.string().min(2).max(80),
      }),
    )
    .max(12)
    .default([]),
  prospective: z
    .array(
      z.object({
        triggerText: z.string().min(3).max(200),
        actionNote: z.string().min(4).max(320),
        expiresInDays: z.number().int().min(1).max(365).optional(),
      }),
    )
    .max(5)
    .default([]),
});
export type DailyConsolidationBatch = z.infer<typeof DailyConsolidationBatchSchema>;

// 4. Batched Daily Conversation Topic Sorter Schema (scales cleanly up to 500 topics)
export const DailyTopicSortSchema = z.object({
  assignments: z
    .array(
      z.object({
        blockIndex: z.number().int().min(0),
        action: z.enum(["attach_existing", "create_new", "general"]),
        topicId: z.string().nullable().optional(),
        newTitle: z.string().max(72).nullable().optional(),
        newKind: z.enum(["project", "topic", "person", "ops"]).optional(),
        summaryUpdate: z.string().max(240).nullable().optional(),
        secondaryTopicIds: z.array(z.string()).max(3).default([]),
      }),
    )
    .default([]),
  merges: z
    .array(
      z.object({
        sourceId: z.string(),
        targetId: z.string(),
        reason: z.string().max(120).optional(),
      }),
    )
    .max(8)
    .default([]),
});
export type DailyTopicSortBatch = z.infer<typeof DailyTopicSortSchema>;

function extractJsonObject(raw: string): unknown | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Execute a typesafe classification call validated by a Zod schema.
 * Returns `{ ok: true, data }` on valid structured output, or `{ ok: false, data: fallback }` on error.
 */
export async function classifyStructured<T>(opts: {
  name: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  prompt: string;
  runLlm?: FastLlmRunner;
  fallback: () => T;
}): Promise<{ ok: boolean; via: "llm" | "fallback"; data: T }> {
  if (!opts.runLlm) {
    return { ok: true, via: "fallback", data: opts.fallback() };
  }
  let lastReason = "malformed_json";
  try {
    const raw = await opts.runLlm(opts.prompt);
    const parsed = extractJsonObject(raw);
    if (parsed !== null) {
      const checked = opts.schema.safeParse(parsed);
      if (checked.success) {
        classifierStats.llmCalls += 1;
        return { ok: true, via: "llm", data: checked.data };
      }
      lastReason = `schema:${checked.error.issues[0]?.path.join(".") || "invalid"}`;
    }
    // Single lightweight JSON-repair retry on malformed output before falling back
    if (raw.trim().length > 0) {
      classifierStats.retries += 1;
      const repaired = await opts.runLlm(
        `Fix the following response into STRICT valid JSON ONLY (no markdown, no explanation) for task "${opts.name}":\n${raw.slice(0, 2400)}`,
      );
      const parsed2 = extractJsonObject(repaired);
      if (parsed2 !== null) {
        const checked2 = opts.schema.safeParse(parsed2);
        if (checked2.success) {
          classifierStats.llmCalls += 1;
          return { ok: true, via: "llm", data: checked2.data };
        }
      }
    }
  } catch (err) {
    lastReason = err instanceof Error ? err.message.slice(0, 100) : String(err).slice(0, 100);
  }
  classifierStats.fallbackCalls += 1;
  classifierStats.lastFallbackReason = `${opts.name}: ${lastReason}`;
  classifierStats.lastFallbackAt = Date.now();
  return { ok: false, via: "fallback", data: opts.fallback() };
}
