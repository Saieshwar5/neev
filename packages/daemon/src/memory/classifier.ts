/**
 * Provider-Agnostic Self-Healing Typesafe Classification Layer.
 *
 * Routes compact, structured classification jobs to whichever model the user is
 * authenticated with (Antigravity / Gemini, Claude, OpenAI, or API mode) and
 * validates every response at runtime with self-healing Zod schemas:
 *   - Coerces `null` optional fields to `undefined` instead of crashing
 *   - Gracefully trims & caps slightly overlong strings instead of rejecting the batch
 *   - Validates arrays per-item (`safeArray`) so 1 malformed entry never nukes 10 valid ones
 *   - Unwraps accidental single-key wrappers (`{ data: {...} }`) and strips trailing commas
 *   - Passes exact Zod validation errors + full JSON (up to 12k chars) into the repair retry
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

// ─── Self-Healing Zod Primitives ───

function safeString(maxLen: number, minLen = 0) {
  return z.preprocess((raw) => {
    if (typeof raw === "string") return raw.trim().slice(0, maxLen);
    if (typeof raw === "number" || typeof raw === "boolean") return String(raw).slice(0, maxLen);
    return raw;
  }, z.string().min(minLen).max(maxLen));
}

function safeOptString(maxLen: number) {
  return z.preprocess((raw) => {
    if (raw === null || raw === undefined) return undefined;
    if (typeof raw === "string") {
      const cleaned = raw.trim();
      return cleaned.length === 0 ? undefined : cleaned.slice(0, maxLen);
    }
    if (typeof raw === "number" || typeof raw === "boolean") {
      return String(raw).slice(0, maxLen);
    }
    return undefined;
  }, z.string().max(maxLen).optional());
}

function safeNullableOptString(maxLen: number) {
  return z.preprocess((raw) => {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "string") {
      const cleaned = raw.trim();
      return cleaned.length === 0 ? null : cleaned.slice(0, maxLen);
    }
    if (typeof raw === "number" || typeof raw === "boolean") {
      return String(raw).slice(0, maxLen);
    }
    return null;
  }, z.string().max(maxLen).nullable().optional());
}

function safeDefaultString(maxLen: number, fallback: string) {
  return z.preprocess((raw) => {
    if (typeof raw === "string") {
      const cleaned = raw.trim();
      return cleaned.length === 0 ? fallback : cleaned.slice(0, maxLen);
    }
    return fallback;
  }, z.string().max(maxLen));
}

function safeEnum<const T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) {
  const allowed = new Set<string>(values);
  return z.preprocess((raw) => {
    if (typeof raw === "string") {
      const norm = raw.trim().toLowerCase();
      if (allowed.has(norm)) return norm;
    }
    return fallback;
  }, z.enum(values));
}

function safeOptEnum<const T extends readonly [string, ...string[]]>(values: T) {
  const allowed = new Set<string>(values);
  return z.preprocess((raw) => {
    if (typeof raw === "string") {
      const norm = raw.trim().toLowerCase();
      if (allowed.has(norm)) return norm;
    }
    return undefined;
  }, z.enum(values).optional());
}

function safeOptInt(min: number, max: number) {
  return z.preprocess((raw) => {
    if (raw === null || raw === undefined || raw === "") return undefined;
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num)) return undefined;
    return Math.max(min, Math.min(max, Math.round(num)));
  }, z.number().int().min(min).max(max).optional());
}

/**
 * Per-item forgiving array validator: validates each item independently so one
 * malformed entry is cleanly dropped while every other valid entry is preserved.
 */
function safeArray<T>(itemSchema: z.ZodType<T, z.ZodTypeDef, unknown>, maxItems: number) {
  return z.preprocess((raw) => {
    if (!Array.isArray(raw)) return [];
    const kept: T[] = [];
    for (const item of raw) {
      if (kept.length >= maxItems) break;
      const res = itemSchema.safeParse(item);
      if (res.success) {
        kept.push(res.data);
      }
    }
    return kept;
  }, z.array(itemSchema));
}

// ─── Shared Item Schemas ───

const MemoryCategoryEnum = ["preference", "constraint", "project", "person", "fact"] as const;
const MemoryTypeEnum = [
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
const PermanenceEnum = ["immutable", "long", "medium", "short"] as const;
const TopicKindEnum = ["project", "topic", "person", "ops"] as const;

function safeOptBool() {
  return z.preprocess((raw) => {
    if (typeof raw === "boolean") return raw;
    if (raw === "true" || raw === 1) return true;
    if (raw === "false" || raw === 0) return false;
    return undefined;
  }, z.boolean().optional());
}

const FlushFactItemSchema = z.object({
  content: safeString(260, 6),
  category: safeEnum(MemoryCategoryEnum, "fact"),
  permanence: safeEnum(PermanenceEnum, "medium"),
});

const SleepAddItemSchema = z.object({
  content: safeString(400, 6),
  category: safeEnum(MemoryCategoryEnum, "fact"),
  memoryType: safeOptEnum(MemoryTypeEnum),
  permanence: safeEnum(PermanenceEnum, "long"),
  subject: safeOptString(64),
  key: safeOptString(64),
  value: safeOptString(200),
  scope: safeOptString(48),
  isPrivate: safeOptBool(),
  reviewInDays: safeOptInt(1, 365),
  entities: safeArray(safeString(60, 1), 6),
  sourceSeq: safeOptInt(1, 10_000_000),
});

const PersonCardItemSchema = z.object({
  name: safeString(100, 2),
  kind: safeEnum(["person", "org"] as const, "person"),
  role: safeOptString(120),
  company: safeOptString(120),
  relationship: safeOptString(140),
  howWeMet: safeOptString(140),
  status: safeOptString(60),
  tone: safeOptString(60),
  openLoop: safeOptString(200),
  notes: safeOptString(300),
  sourceSeq: safeOptInt(1, 10_000_000),
});

const DecisionItemSchema = z.object({
  title: safeString(120, 3),
  choice: safeString(240, 3),
  rationale: safeOptString(320),
  alternatives: safeArray(safeString(120, 2), 5),
  revisitInDays: safeOptInt(1, 365),
  entities: safeArray(safeString(60, 1), 6),
  sourceSeq: safeOptInt(1, 10_000_000),
});

const CommitmentItemSchema = z.object({
  owner: safeEnum(["user", "agent", "waiting_on"] as const, "user"),
  title: safeString(200, 4),
  counterparty: safeOptString(100),
  dueInDays: safeOptInt(1, 365),
  sourceSeq: safeOptInt(1, 10_000_000),
});

const SleepSupersedeItemSchema = z.object({
  oldId: safeString(80, 1),
  reason: safeDefaultString(160, "Superseded by newer fact"),
});

const SleepLifecycleItemSchema = z.object({
  id: safeString(80, 1),
  action: z.preprocess(
    (raw) => (typeof raw === "string" ? raw.trim().toLowerCase() : raw),
    z.enum(["reinforce", "promote", "archive"]),
  ),
  nextPermanence: safeOptEnum(PermanenceEnum),
  reason: safeOptString(160),
});

const SleepEpisodeItemSchema = z.object({
  title: safeString(120, 3),
  summary: safeString(360, 10),
  entities: safeArray(safeString(60, 1), 6),
});

const SleepEdgeItemSchema = z.object({
  src: safeString(80, 2),
  relation: safeString(48, 2),
  dst: safeString(80, 2),
});

const SleepProspectiveItemSchema = z.object({
  triggerText: safeString(200, 3),
  actionNote: safeString(320, 4),
  expiresInDays: safeOptInt(1, 365),
});

// 1. Engineered 7-Section Compaction Checkpoint Schema (with non-droppable hardConstraints + pre-flush facts)
export const CompactionCheckpointSchema = z.object({
  activeGoals: safeArray(safeString(200, 2), 8),
  decisionsAndConstraints: safeArray(safeString(240, 2), 12),
  hardConstraints: safeArray(safeString(240, 2), 12),
  filesAndIds: safeArray(safeString(180, 1), 16),
  openQuestions: safeArray(safeString(200, 2), 8),
  userPreferences: safeArray(safeString(200, 2), 10),
  durableFactsToFlush: safeArray(FlushFactItemSchema, 6),
  narrativeSummary: safeDefaultString(1200, ""),
});
export type CompactionCheckpointResult = z.infer<typeof CompactionCheckpointSchema>;

// 2A. Focused Sleep Pass A — Durable Personal, Structured Facts, People Cards & Decisions
export const SleepPersonalPassSchema = z.object({
  add: safeArray(SleepAddItemSchema, 15),
  supersede: safeArray(SleepSupersedeItemSchema, 12),
  lifecycle: safeArray(SleepLifecycleItemSchema, 15),
  people: safeArray(PersonCardItemSchema, 8),
  decisions: safeArray(DecisionItemSchema, 6),
  commitments: safeArray(CommitmentItemSchema, 8),
  profileBullets: safeArray(safeString(200, 4), 5),
  companyBullets: safeArray(safeString(200, 4), 5),
  decisionBullets: safeArray(safeString(220, 4), 5),
});
export type SleepPersonalPassResult = z.infer<typeof SleepPersonalPassSchema>;

// 2B. Focused Sleep Pass B — Episodes, Entity Graph, Prospective Triggers, Insights & Workflow Lessons
export const SleepGraphPassSchema = z.object({
  episodes: safeArray(SleepEpisodeItemSchema, 8),
  edges: safeArray(SleepEdgeItemSchema, 15),
  prospective: safeArray(SleepProspectiveItemSchema, 6),
  knowhowLessons: safeArray(safeString(240, 6), 6),
  insights: safeArray(safeString(240, 10), 4),
});
export type SleepGraphPassResult = z.infer<typeof SleepGraphPassSchema>;

// 2C. Instant Post-Turn Capture Schema (high-value moments only: corrections, rules, decisions, promises, states)
export const InstantCaptureSchema = z.object({
  facts: safeArray(
    z.object({
      content: safeString(360, 6),
      memoryType: safeEnum(["identity", "preference", "rule", "current_state", "project"] as const, "preference"),
      permanence: safeEnum(["long", "medium", "short"] as const, "long"),
      subject: safeOptString(64),
      key: safeOptString(64),
      value: safeOptString(200),
      scope: safeOptString(48),
      isPrivate: safeOptBool(),
      reviewInDays: safeOptInt(1, 365),
      entities: safeArray(safeString(60, 1), 6),
    }),
    5,
  ),
  decisions: safeArray(DecisionItemSchema, 3),
  commitments: safeArray(CommitmentItemSchema, 4),
  people: safeArray(PersonCardItemSchema, 3),
});
export type InstantCaptureResult = z.infer<typeof InstantCaptureSchema>;

// 2D. Weekly Reflection Schema
export const WeeklyReflectionSchema = z.object({
  insights: safeArray(safeString(240, 10), 4),
  staleStateIds: safeArray(safeString(80, 3), 10),
  personMerges: safeArray(
    z.object({
      sourceId: safeString(80, 2),
      targetId: safeString(80, 2),
      reason: safeOptString(160),
    }),
    8,
  ),
  summary: safeDefaultString(900, ""),
});
export type WeeklyReflectionBatch = z.infer<typeof WeeklyReflectionSchema>;

// 3. Combined Daily Memory Consolidation & Lifecycle Schema (preserved for compatibility)
export const DailyConsolidationBatchSchema = SleepPersonalPassSchema.merge(SleepGraphPassSchema);
export type DailyConsolidationBatch = z.infer<typeof DailyConsolidationBatchSchema>;

// 4. Batched Daily Conversation Topic Sorter Schema (scales cleanly up to 500 topics)
export const DailyTopicSortSchema = z.object({
  assignments: safeArray(
    z.object({
      blockIndex: z.preprocess((raw) => {
        const num = typeof raw === "number" ? raw : Number(raw);
        return Number.isFinite(num) ? Math.round(num) : raw;
      }, z.number().int().min(0)),
      action: safeEnum(["attach_existing", "create_new", "general"] as const, "general"),
      topicId: safeNullableOptString(80),
      newTitle: safeNullableOptString(72),
      newKind: safeOptEnum(TopicKindEnum),
      summaryUpdate: safeNullableOptString(240),
      secondaryTopicIds: safeArray(safeString(80, 1), 3),
    }),
    60,
  ),
  merges: safeArray(
    z.object({
      sourceId: safeString(80, 1),
      targetId: safeString(80, 1),
      reason: safeOptString(140),
    }),
    8,
  ),
});
export type DailyTopicSortBatch = z.infer<typeof DailyTopicSortSchema>;

// 5. Nightly Topic Hygiene Schema (renames awkward/typo fallback titles & merges duplicates)
export const TopicHygieneSchema = z.object({
  renames: safeArray(
    z.object({
      topicId: safeString(80, 2),
      newTitle: safeString(72, 3),
      newKind: safeOptEnum(["project", "topic", "person", "ops", "general"] as const),
      summaryUpdate: safeOptString(240),
    }),
    25,
  ),
  merges: safeArray(
    z.object({
      sourceId: safeString(80, 2),
      targetId: safeString(80, 2),
      reason: safeOptString(160),
    }),
    12,
  ),
});
export type TopicHygieneBatch = z.infer<typeof TopicHygieneSchema>;

// ─── Resilient JSON Extraction & Repair Helpers ───

function tryParseJson(candidate: string): unknown | null {
  try {
    return JSON.parse(candidate);
  } catch {
    // Strip trailing commas before `}` or `]` (very common LLM hiccup)
    const noTrailingCommas = candidate.replace(/,\s*([}\]])/g, "$1");
    if (noTrailingCommas !== candidate) {
      try {
        return JSON.parse(noTrailingCommas);
      } catch {
        return null;
      }
    }
    return null;
  }
}

function scanBalancedJsonObjects(text: string): unknown | null {
  let bestObj: unknown | null = null;
  let bestLen = 0;

  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("{", i);
    if (start < 0) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = start; j < text.length; j++) {
      const ch = text[j]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end > start) {
      const slice = text.slice(start, end + 1);
      if (slice.length > bestLen) {
        const parsed = tryParseJson(slice);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          bestObj = parsed;
          bestLen = slice.length;
        }
      }
      i = end + 1;
    } else {
      i = start + 1;
    }
  }
  return bestObj;
}

export function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Prefer fenced ```json ... ``` blocks if present
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    const fencedParsed = tryParseJson(fenceMatch[1].trim());
    if (fencedParsed !== null && typeof fencedParsed === "object" && !Array.isArray(fencedParsed)) {
      return fencedParsed;
    }
  }

  // 2. Direct parse or outermost `{ ... }`
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const outerParsed = tryParseJson(cleaned.slice(start, end + 1));
    if (outerParsed !== null && typeof outerParsed === "object" && !Array.isArray(outerParsed)) {
      return outerParsed;
    }
  }

  // 3. Fallback: scan for the largest balanced `{ ... }` JSON object
  return scanBalancedJsonObjects(cleaned);
}

function getExpectedObjectKeys(schema: z.ZodType<unknown, z.ZodTypeDef, unknown>): string[] | null {
  if (schema instanceof z.ZodObject) {
    return Object.keys(schema.shape as Record<string, unknown>);
  }
  return null;
}

function normalizeParsedForSchema(
  parsed: unknown,
  expectedKeys: string[] | null,
): { value: unknown; rejectedReason: string | null } {
  if (!expectedKeys || parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { value: parsed, rejectedReason: null };
  }
  const rec = parsed as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length === 0) {
    return { value: rec, rejectedReason: null };
  }
  const keySet = new Set(expectedKeys);
  if (keys.some((k) => keySet.has(k))) {
    return { value: rec, rejectedReason: null };
  }
  // Unwrap accidental single-key wrappers like `{ data: { ... } }` or `{ result: { ... } }`
  if (keys.length === 1) {
    const inner = rec[keys[0]!];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      const innerKeys = Object.keys(inner as Record<string, unknown>);
      if (innerKeys.length === 0 || innerKeys.some((k) => keySet.has(k))) {
        return { value: inner, rejectedReason: null };
      }
    }
  }
  return {
    value: rec,
    rejectedReason: `unexpected_keys:${keys.slice(0, 3).join(",")}`,
  };
}

function countSalvagedDrops(rawObj: unknown, parsedData: unknown): number {
  if (!rawObj || typeof rawObj !== "object" || !parsedData || typeof parsedData !== "object") return 0;
  const rawRec = rawObj as Record<string, unknown>;
  const outRec = parsedData as Record<string, unknown>;
  let dropped = 0;
  for (const [k, rawVal] of Object.entries(rawRec)) {
    const outVal = outRec[k];
    if (Array.isArray(rawVal) && Array.isArray(outVal) && rawVal.length > outVal.length) {
      dropped += rawVal.length - outVal.length;
    }
  }
  return dropped;
}

function formatZodIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/**
 * Execute a self-healing typesafe classification call validated by a Zod schema.
 * Returns `{ ok: true, via: "llm", data, salvagedDropped }` on valid structured output,
 * or `{ ok: false, via: "fallback", data: fallback, failureReason }` on error.
 */
export async function classifyStructured<T>(opts: {
  name: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  prompt: string;
  runLlm?: FastLlmRunner;
  fallback: () => T;
}): Promise<{
  ok: boolean;
  via: "llm" | "fallback";
  data: T;
  salvagedDropped?: number;
  failureReason?: string;
}> {
  if (!opts.runLlm) {
    return { ok: true, via: "fallback", data: opts.fallback() };
  }
  const expectedKeys = getExpectedObjectKeys(opts.schema);
  let lastReason = "malformed_json";
  let repairGuidance = "Your previous response was not valid JSON. Return STRICT valid JSON ONLY (no markdown, no explanation).";

  try {
    const raw = await opts.runLlm(opts.prompt);
    const parsed = extractJsonObject(raw);
    if (parsed !== null) {
      const normalized = normalizeParsedForSchema(parsed, expectedKeys);
      if (normalized.rejectedReason) {
        lastReason = `schema:${normalized.rejectedReason}`;
        repairGuidance = `Your previous JSON had unexpected top-level keys (${normalized.rejectedReason}). Expected keys from: ${expectedKeys?.join(", ")}. Return STRICT valid JSON ONLY.`;
      } else {
        const checked = opts.schema.safeParse(normalized.value);
        if (checked.success) {
          classifierStats.llmCalls += 1;
          const salvagedDropped = countSalvagedDrops(normalized.value, checked.data);
          return {
            ok: true,
            via: "llm",
            data: checked.data,
            ...(salvagedDropped > 0 ? { salvagedDropped } : {}),
          };
        }
        const issueSummary = formatZodIssues(checked.error);
        lastReason = `schema:${checked.error.issues[0]?.path.join(".") || "invalid"}`;
        repairGuidance = `Your previous JSON failed validation on: ${issueSummary}. Fix those fields and return STRICT valid JSON ONLY (no markdown, no prose).`;
      }
    }

    // Error-guided JSON-repair retry (preserves up to 12,000 chars so valid JSON is never sliced mid-object)
    if (raw.trim().length > 0) {
      classifierStats.retries += 1;
      const repaired = await opts.runLlm(
        `Task: "${opts.name}"\n${repairGuidance}\n\nPrevious output to repair:\n${raw.slice(0, 12_000)}`,
      );
      const parsed2 = extractJsonObject(repaired);
      if (parsed2 !== null) {
        const normalized2 = normalizeParsedForSchema(parsed2, expectedKeys);
        if (!normalized2.rejectedReason) {
          const checked2 = opts.schema.safeParse(normalized2.value);
          if (checked2.success) {
            classifierStats.llmCalls += 1;
            const salvagedDropped = countSalvagedDrops(normalized2.value, checked2.data);
            return {
              ok: true,
              via: "llm",
              data: checked2.data,
              ...(salvagedDropped > 0 ? { salvagedDropped } : {}),
            };
          }
          lastReason = `schema:${checked2.error.issues[0]?.path.join(".") || "invalid"}`;
        } else {
          lastReason = `schema:${normalized2.rejectedReason}`;
        }
      }
    }
  } catch (err) {
    lastReason = err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
  }
  classifierStats.fallbackCalls += 1;
  classifierStats.lastFallbackReason = `${opts.name}: ${lastReason}`;
  classifierStats.lastFallbackAt = Date.now();
  return { ok: false, via: "fallback", data: opts.fallback(), failureReason: lastReason };
}
