/**
 * Context-Length Engine & Engineered 6-Section Compaction.
 *
 * Principle:
 *   - Keep 100% of raw verbatim conversation in context until the active token budget
 *     reaches ~72% capacity (never prematurely slice at 16 messages!).
 *   - Micro-compact bulky old tool outputs (> 6 turns old) into 2-line receipts first.
 *   - When the threshold is reached (or manually triggered), compact the oldest ~75% of raw
 *     turns into a strict 6-section structured Compaction Checkpoint linked to `fromSeq..toSeq`,
 *     while keeping the newest ~25% raw verbatim.
 *   - Raw events are NEVER deleted — `history_search` and `history_read_around` can inspect
 *     any past turn verbatim at any time, across any provider.
 */
import type {
  CompactionStructuredData,
  ContextBudgetSnapshot,
  ContextCompaction,
  TimelineEvent,
} from "@neev/core";
import { readOptionalText, readUserProfileText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import {
  classifyStructured,
  CompactionCheckpointSchema,
  type FastLlmRunner,
} from "./classifier.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { extractEntities, isNoisyPaste, syncMemoryMarkdown } from "./sleep.ts";

export const COMPACT_THRESHOLD_PCT = 75;
// Smart model-aware Working Context ceiling: ~35% of the active model's window, capped at 96k tokens
// (e.g. 128k → 44.8k, 200k → 70k, 1M → 96k) so every model gets generous verbatim runway while staying fast.
const MAX_ACTIVE_RAW_BUDGET = 96_000;
const WORKING_WINDOW_FRACTION = 0.35;

export function estimateTokens(text: string): number {
  return Math.ceil((text?.length ?? 0) / 4);
}

export function getModelContextWindow(model: string): number {
  const m = (model || "").toLowerCase();
  if (m.includes("gemini") || m.includes("neon") || m.includes("carbon") || m.includes("helium")) {
    return 1_000_000;
  }
  if (m.includes("claude") || m.includes("opus") || m.includes("sonnet") || m.includes("haiku")) {
    return 200_000;
  }
  if (m.includes("gpt-5") || m.includes("gpt-4.1") || m.includes("codex") || m.includes("o3") || m.includes("o4")) {
    return 200_000;
  }
  return 128_000;
}

export function getTargetRawBudget(model: string): number {
  const win = getModelContextWindow(model);
  return Math.min(Math.floor(win * WORKING_WINDOW_FRACTION), MAX_ACTIVE_RAW_BUDGET);
}

/**
 * Micro-compaction: fold bulky tool outputs or huge older messages (> 6 turns old)
 * into crisp receipts so human conversation stays 100% raw for much longer.
 */
export function formatEventForContext(ev: TimelineEvent, turnsFromEnd: number): string {
  const raw = ev.content;
  if (ev.role === "tool" && turnsFromEnd > 6 && raw.length > 320) {
    const toolName = typeof ev.meta?.toolName === "string" ? ev.meta.toolName : "tool";
    return `[Folded ${toolName} output (${raw.length} chars): ${raw.slice(0, 140).replace(/\s+/g, " ")}…]`;
  }
  if (turnsFromEnd > 14 && raw.length > 3600) {
    return `${raw.slice(0, 1800)}\n…[trimmed ${raw.length - 1800} chars; full text in history event ${ev.id}]`;
  }
  return raw;
}

export function formatCompactionForPrompt(c: ContextCompaction): string {
  const s = c.structured;
  const lines: string[] = [
    `[Earlier Conversation Checkpoint · events #${c.fromSeq}–#${c.toSeq} (${c.turnsCompacted} turns compacted)]`,
    `If you need exact quotes or details from before event #${c.toSeq}, call history_search or history_read_around.`,
  ];
  if (s.narrativeSummary) lines.push(`Summary: ${s.narrativeSummary}`);
  if (s.activeGoals.length) lines.push(`Active Goals:\n${s.activeGoals.map((g) => `- ${g}`).join("\n")}`);
  if (s.decisionsAndConstraints.length) {
    lines.push(`Decisions & Constraints:\n${s.decisionsAndConstraints.map((d) => `- ${d}`).join("\n")}`);
  }
  if (s.filesAndIds.length) lines.push(`Files / Artifacts / IDs:\n${s.filesAndIds.map((f) => `- ${f}`).join("\n")}`);
  if (s.userPreferences.length) lines.push(`User Preferences:\n${s.userPreferences.map((p) => `- ${p}`).join("\n")}`);
  if (s.openQuestions.length) lines.push(`Open Questions:\n${s.openQuestions.map((q) => `- ${q}`).join("\n")}`);
  return lines.join("\n\n");
}

export function computeContextBudget(
  store: NeevStore,
  paths: NeevPaths,
  model: string,
): ContextBudgetSnapshot {
  const modelWindow = getModelContextWindow(model);
  const targetBudgetTokens = getTargetRawBudget(model);
  const latestCompaction = store.getLatestCompaction();
  const allCompactions = store.listCompactions(50);

  const prefixText = [
    readOptionalText(paths.roleMdPath, 4_000) || readOptionalText(paths.identityMdPath, 4_000),
    readUserProfileText(paths, 6_400),
    readOptionalText(paths.companyMdPath, 6_400),
    readOptionalText(paths.memoryMdPath, 14_000),
  ].join("\n");
  const prefixTokens = estimateTokens(prefixText) + 400; // base protocol overhead
  const checkpointTokens = latestCompaction ? estimateTokens(formatCompactionForPrompt(latestCompaction)) : 0;

  const afterSeq = latestCompaction?.toSeq ?? 0;
  const rawEvents = store
    .getEventsSinceSeq(afterSeq, { origin: "interactive", includeOffRecord: false, limit: 1500 })
    .filter((e) => e.role === "user" || e.role === "assistant");

  let rawHistoryTokens = 0;
  const total = rawEvents.length;
  for (let i = 0; i < total; i++) {
    rawHistoryTokens += estimateTokens(formatEventForContext(rawEvents[i]!, total - 1 - i)) + 8;
  }

  const usedTokens = prefixTokens + checkpointTokens + rawHistoryTokens;
  const pct = Math.min(100, Math.round((usedTokens / Math.max(1, targetBudgetTokens)) * 100));

  return {
    model,
    modelWindow,
    targetBudgetTokens,
    compactThresholdPct: COMPACT_THRESHOLD_PCT,
    prefixTokens,
    checkpointTokens,
    rawHistoryTokens,
    usedTokens,
    pct,
    rawTurnsCount: rawEvents.length,
    shouldCompact: pct >= COMPACT_THRESHOLD_PCT && rawEvents.length >= 12,
    latestCompaction,
    totalCompactions: allCompactions.length,
  };
}

function deterministicCompactionFallback(
  prior: ContextCompaction | null,
  events: TimelineEvent[],
): CompactionStructuredData {
  const filesAndIds = new Set<string>(prior?.structured.filesAndIds ?? []);
  const decisions = new Set<string>(prior?.structured.decisionsAndConstraints ?? []);
  const prefs = new Set<string>(prior?.structured.userPreferences ?? []);
  const goals = new Set<string>(prior?.structured.activeGoals ?? []);

  const fileRe = /\b[\w.-]+\.(?:ts|tsx|js|json|md|stl|pdf|csv|html|onnx|wav|webm)\b/gi;
  for (const ev of events) {
    const text = ev.content.replace(/\s+/g, " ").trim();
    for (const m of text.matchAll(fileRe)) {
      if (filesAndIds.size < 14) filesAndIds.add(m[0]);
    }
    if (ev.role === "user") {
      if (/\b(prefer|always|never|don't|should not)\b/i.test(text) && text.length < 220 && prefs.size < 8) {
        prefs.add(text.slice(0, 180));
      } else if (/\b(decide|lock|go with|build|implement)\b/i.test(text) && text.length < 220 && decisions.size < 10) {
        decisions.add(text.slice(0, 180));
      } else if (text.length >= 20 && text.length < 180 && goals.size < 6) {
        goals.add(text.slice(0, 150));
      }
    }
  }

  const recentSnippets = events
    .filter((e) => e.role === "user")
    .slice(-5)
    .map((e) => e.content.replace(/\s+/g, " ").trim().slice(0, 120))
    .join(" · ");

  return {
    activeGoals: [...goals].slice(0, 6),
    decisionsAndConstraints: [...decisions].slice(0, 10),
    filesAndIds: [...filesAndIds].slice(0, 14),
    openQuestions: [],
    userPreferences: [...prefs].slice(0, 8),
    narrativeSummary: recentSnippets
      ? `Compacted ${events.length} turns covering: ${recentSnippets}`
      : `Compacted ${events.length} conversation turns.`,
  };
}

const FLUSH_DURABLE_RE =
  /\b(remember|always|never|i prefer|prefer |don't |do not |my name is|call me|i am building|we are building|constraint|rule:|important:|from now on)\b/i;

/**
 * OpenClaw-style Pre-Compaction Memory Flush:
 * Before sealing older dialogue turns into a summary checkpoint, extract any unsaved durable
 * preferences, rules, or facts from high-trust user turns directly into Curated Memory so
 * compaction can never erase them.
 */
export function flushMemoriesBeforeCompaction(
  store: NeevStore,
  paths: NeevPaths,
  slice: TimelineEvent[],
  structuredPrefs: string[],
): number {
  const existing = store.listMemories({ includeArchived: false, limit: 250 });
  const existingLow = new Set(existing.map((m) => m.content.toLowerCase().trim().slice(0, 64)));
  let added = 0;

  // 1) Explicit high-trust user statements in the slice being compacted
  for (const ev of slice) {
    if (ev.role !== "user" || ev.offRecord) continue;
    const text = ev.content.replace(/\s+/g, " ").trim();
    if (text.length < 18 || isNoisyPaste(text) || !FLUSH_DURABLE_RE.test(text)) continue;
    const candidate = text.slice(0, 240);
    const sig = candidate.toLowerCase().slice(0, 64);
    if (existingLow.has(sig)) continue;
    existingLow.add(sig);
    const isImmutable = /\b(my name is|call me|always|never|legal|bank|gstin)\b/i.test(text);
    store.addMemory({
      content: candidate,
      category: /\b(prefer|always|never|don't|do not|call me)\b/i.test(text) ? "preference" : "fact",
      permanence: isImmutable ? "immutable" : "medium",
      entities: extractEntities(text),
      sourceEventId: ev.id,
      sourceQuote: text.slice(0, 180),
    });
    added += 1;
    if (added >= 6) break;
  }

  // 2) Structured user preferences surfaced by the LLM compaction pass
  for (const pref of structuredPrefs.slice(0, 4)) {
    const clean = pref.replace(/\s+/g, " ").trim();
    if (clean.length < 12 || isNoisyPaste(clean)) continue;
    const sig = clean.toLowerCase().slice(0, 64);
    if (existingLow.has(sig)) continue;
    existingLow.add(sig);
    store.addMemory({
      content: clean.slice(0, 240),
      category: "preference",
      permanence: "medium",
      entities: extractEntities(clean),
      sourceEventId: slice[slice.length - 1]?.id ?? null,
      sourceQuote: clean.slice(0, 180),
    });
    added += 1;
  }

  if (added > 0) {
    syncMemoryMarkdown(paths, store);
  }
  return added;
}

/**
 * Run engineered 6-section compaction on the oldest ~75% of raw events since the last checkpoint,
 * flushing durable memories FIRST (OpenClaw pattern), sealing an immutable Episode (zero drift!),
 * and keeping the newest ~25% raw verbatim for seamless continuity.
 */
export async function runContextCompaction(
  store: NeevStore,
  paths: NeevPaths,
  model: string,
  opts: { force?: boolean; runLlm?: FastLlmRunner; embeddings?: NeevEmbeddingEngine } = {},
): Promise<{
  compacted: boolean;
  compaction: ContextCompaction | null;
  budget: ContextBudgetSnapshot;
  flushedMemories?: number;
}> {
  const before = computeContextBudget(store, paths, model);
  if (!opts.force && !before.shouldCompact) {
    return { compacted: false, compaction: before.latestCompaction, budget: before };
  }

  const afterSeq = before.latestCompaction?.toSeq ?? 0;
  const rawEvents = store
    .getEventsSinceSeq(afterSeq, { origin: "interactive", includeOffRecord: false, limit: 1500 })
    .filter((e) => e.role === "user" || e.role === "assistant");

  if (rawEvents.length < 4) {
    return { compacted: false, compaction: before.latestCompaction, budget: before };
  }

  // Keep the newest ~25% (at least 4, at most 16 turns) raw verbatim; compact the older slice,
  // capped by both turn count and transcript size so `toSeq` NEVER skips turns the model didn't read!
  const keepRecentCount = Math.min(16, Math.max(4, Math.floor(rawEvents.length * 0.25)));
  const candidates = rawEvents.slice(0, Math.max(2, rawEvents.length - keepRecentCount));
  const sliceToCompact: TimelineEvent[] = [];
  const transcriptLines: string[] = [];
  let transcriptChars = 0;
  const MAX_COMPACT_CHARS = 28_000;
  const MAX_COMPACT_TURNS = 45;
  for (const e of candidates) {
    const line = `[#${e.seq} ${e.role}]: ${e.content.replace(/\s+/g, " ").trim().slice(0, 600)}`;
    if (sliceToCompact.length >= 2 && (sliceToCompact.length >= MAX_COMPACT_TURNS || transcriptChars + line.length + 1 > MAX_COMPACT_CHARS)) {
      break;
    }
    sliceToCompact.push(e);
    transcriptLines.push(line);
    transcriptChars += line.length + 1;
  }
  if (sliceToCompact.length < 2) {
    return { compacted: false, compaction: before.latestCompaction, budget: before };
  }

  const fromSeq = before.latestCompaction ? before.latestCompaction.fromSeq : sliceToCompact[0]!.seq;
  const toSeq = sliceToCompact[sliceToCompact.length - 1]!.seq;
  const transcript = transcriptLines.join("\n");

  const priorBlock = before.latestCompaction
    ? `PREVIOUS CHECKPOINT (merge & preserve still-relevant facts):\n${formatCompactionForPrompt(before.latestCompaction)}\n\n`
    : "";

  const prompt = [
    "You are Neev's Engineered Context Compaction Engine. Compress the conversation slice below into a lossless structured JSON checkpoint.",
    "Preserve exact decisions, constraints, file paths, IDs, user preferences, and open questions. Drop small talk and filler.",
    "Return ONLY valid JSON matching this schema:",
    `{"activeGoals":["..."],"decisionsAndConstraints":["..."],"filesAndIds":["..."],"openQuestions":["..."],"userPreferences":["..."],"narrativeSummary":"..."}`,
    "",
    priorBlock + "TURNS TO COMPACT:",
    transcript,
  ].join("\n");

  const classified = await classifyStructured({
    name: "context_compaction",
    schema: CompactionCheckpointSchema,
    prompt,
    runLlm: opts.runLlm,
    fallback: () => deterministicCompactionFallback(before.latestCompaction, sliceToCompact),
  });

  const structured = classified.data;
  // Step 1: Pre-Compaction Memory Flush — never lose durable preferences/facts during compression
  const flushedMemories = flushMemoriesBeforeCompaction(
    store,
    paths,
    sliceToCompact,
    structured.userPreferences ?? [],
  );

  const summary =
    structured.narrativeSummary ||
    `Compacted ${sliceToCompact.length} turns (#${fromSeq}–#${toSeq}).`;
  const tokenEstimate = estimateTokens(JSON.stringify(structured));

  const compaction = store.addCompaction({
    fromSeq,
    toSeq,
    turnsCompacted: (before.latestCompaction?.turnsCompacted ?? 0) + sliceToCompact.length,
    summary,
    structured,
    tokenEstimate,
    modelWindow: before.modelWindow,
  });

  // Step 2: Seal this compacted slice as an immutable Episodic Memory node (eliminates multi-cycle summary drift!)
  try {
    const sliceFrom = sliceToCompact[0]!.seq;
    const sliceTo = sliceToCompact[sliceToCompact.length - 1]!.seq;
    const epTitle =
      structured.activeGoals[0]?.slice(0, 72) ||
      `Conversation Chapter #${sliceFrom}–#${sliceTo}`;
    const epEntities = extractEntities(
      `${summary} ${structured.activeGoals.join(" ")} ${structured.filesAndIds.join(" ")}`,
    );
    const ep = store.addEpisode({
      title: epTitle,
      summary: [
        summary,
        structured.decisionsAndConstraints.length
          ? `Decisions: ${structured.decisionsAndConstraints.slice(0, 3).join("; ")}`
          : "",
        structured.filesAndIds.length
          ? `Files/IDs: ${structured.filesAndIds.slice(0, 5).join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 600),
      kind: "conversation",
      entities: epEntities,
      sourceId: compaction.id,
    });
    if (opts.embeddings) {
      void opts.embeddings.indexOne(store, "episode", ep.id, `${ep.title} ${ep.summary}`).catch(() => {});
    }
  } catch {
    // non-fatal
  }

  const after = computeContextBudget(store, paths, model);
  return { compacted: true, compaction, budget: after, flushedMemories };
}
