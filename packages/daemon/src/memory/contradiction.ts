/**
 * Write-Time Contradiction Gate (Mem0 / Zep Pattern).
 *
 * Before inserting any new memory fact, checks active memories in <10ms using
 * local embeddings + FTS5 + attribute overlap to decide:
 *   - `noop`: already stored (reinforces existing strength instead of creating clutter)
 *   - `supersede`: contradicts/updates an existing memory (marks old `valid_until` + `superseded_by`)
 *   - `add`: genuinely new fact
 *
 * Uses `$0`-output `gemini-decision-2` when configured for borderline semantic conflicts,
 * with a clean deterministic numeric/attribute fallback so it works 100% offline too.
 */
import type {
  MemoryFact,
  MemoryPermanence,
  MemoryReviewStatus,
  MemoryTrust,
  MemoryType,
} from "@neev/core";
import type { NeevPaths } from "../paths.ts";
import {
  extractStructuredTriple,
  MEMORY_TRUST_RANK,
  normalizeStructKey,
  type NeevStore,
} from "../store.ts";
import type { GeminiDecisionClient } from "./decision-model.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { extractHistoricalValidFrom } from "./temporal.ts";

export interface SmartMemoryUpsertResult {
  action: "add" | "noop" | "supersede";
  memory: MemoryFact;
  supersededId?: string;
}

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have",
  "user", "founder", "prefers", "prefer", "always", "never", "about", "into", "their", "your",
]);

function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function contentTokens(s: string): Set<string> {
  return new Set(
    normText(s)
      .split(" ")
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/**
 * Fraction of `incoming` tokens already covered by `existing`.
 * Asymmetric by design: a short stub that is a subset of a rich existing memory
 * scores ~1.0 (NOOP), whereas a richer new fact expanding a tiny stub scores low
 * and is NOT dropped.
 */
function incomingCoverage(existing: Set<string>, incoming: Set<string>): number {
  if (incoming.size === 0) return 0;
  let shared = 0;
  for (const x of incoming) if (existing.has(x)) shared += 1;
  return shared / incoming.size;
}

function hasNegativePolarity(s: string): boolean {
  return /\b(never|don't|dont|do not|must not|avoid|no longer|stopped|not |without)\b/i.test(s);
}

function extractValues(s: string): string[] {
  const vals: string[] = [];
  for (const m of s.matchAll(/\b\d+(?:\.\d+)?(?:\s*(?:lpa|k|m|usd|inr|days?|weeks?|months?|years?|%|px|gb|mb))?\b/gi)) {
    vals.push(m[0].toLowerCase().replace(/\s+/g, ""));
  }
  return vals;
}

/**
 * Deterministic numeric/attribute contradiction check:
 * e.g. "Expected CTC is 20 LPA" vs "Expected CTC is 25 LPA" -> high topic overlap + differing numeric value!
 */
function looksLikeValueUpdate(existingContent: string, nextContent: string, similarity: number): boolean {
  const oldToks = contentTokens(existingContent);
  const newToks = contentTokens(nextContent);
  const overlap = jaccard(oldToks, newToks);
  const oldVals = extractValues(existingContent);
  const newVals = extractValues(nextContent);
  if (oldVals.length > 0 && newVals.length > 0 && (overlap >= 0.35 || similarity >= 0.68)) {
    const oldSet = new Set(oldVals);
    if (newVals.some((v) => !oldSet.has(v))) return true;
  }
  // Explicit update wording ("switched from X to Y", "moved to", "renamed to", "now uses")
  if (
    (overlap >= 0.42 || similarity >= 0.72) &&
    /\b(now|updated|changed|switched|moved|renamed|instead of|no longer|stopped)\b/i.test(nextContent)
  ) {
    return true;
  }
  return false;
}

export async function upsertMemorySmart(
  store: NeevStore,
  _paths: NeevPaths,
  input: {
    content: string;
    category?: string;
    memoryType?: MemoryType;
    permanence?: MemoryPermanence;
    subject?: string | null;
    key?: string | null;
    value?: string | null;
    scope?: string | null;
    trust?: MemoryTrust;
    isPrivate?: boolean;
    reviewAt?: number | null;
    reviewStatus?: MemoryReviewStatus;
    entities?: string[];
    sourceEventId?: string | null;
    sourceQuote?: string | null;
    sleepRunId?: string | null;
    validFrom?: number | null;
  },
  opts: {
    embeddings?: NeevEmbeddingEngine;
    decisionClient?: GeminiDecisionClient;
  } = {},
): Promise<SmartMemoryUpsertResult> {
  const clean = input.content.replace(/\s+/g, " ").trim();
  const cleanNorm = normText(clean);
  const nextToks = contentTokens(clean);
  const incomingTrust: MemoryTrust = input.trust ?? (input.permanence === "immutable" ? "pinned" : "stated");
  const incomingTrustRank = MEMORY_TRUST_RANK[incomingTrust] ?? 3;

  // 0. Neev Memory v6: Deterministic `(subject, key)` exact lookup BEFORE fuzzy guessing!
  const autoTriple = extractStructuredTriple(clean);
  const structSubject = normalizeStructKey(input.subject) ?? autoTriple.subject;
  const structKey = normalizeStructKey(input.key) ?? autoTriple.key;
  const structVal = (input.value?.trim() || autoTriple.value) ?? null;

  if (structSubject && structKey) {
    const exactKeyMatch = store.findMemoryBySubjectKey(structSubject, structKey);
    if (exactKeyMatch) {
      const existingTrustRank = MEMORY_TRUST_RANK[exactKeyMatch.trust ?? "stated"] ?? 3;
      const oldValNorm = normText(exactKeyMatch.value ?? exactKeyMatch.content);
      const newValNorm = normText(structVal ?? clean);
      // Same value -> reinforce cleanly (NOOP)
      if (oldValNorm && newValNorm && (oldValNorm === newValNorm || normText(exactKeyMatch.content) === cleanNorm)) {
        store.touchMemories([exactKeyMatch.id]);
        return { action: "noop", memory: store.getMemory(exactKeyMatch.id) ?? exactKeyMatch };
      }
      // Strict Trust Precedence: lower trust (e.g. inferred/external) can NEVER overwrite higher trust (stated/pinned)!
      if (incomingTrustRank < existingTrustRank) {
        return { action: "noop", memory: exactKeyMatch };
      }
      // Deterministic exact-key replacement with bi-temporal history preserved!
      const validFrom =
        typeof input.validFrom === "number" && Number.isFinite(input.validFrom)
          ? input.validFrom
          : extractHistoricalValidFrom(clean);
      const created = store.addMemory({
        ...input,
        content: clean,
        subject: structSubject,
        key: structKey,
        value: structVal,
        trust: incomingTrust,
        validFrom,
      });
      store.supersedeMemory(exactKeyMatch.id, created.id);
      if (opts.embeddings) {
        void opts.embeddings
          .indexOne(store, "memory", created.id, `${created.category}: ${created.content} ${created.entities.join(" ")}`)
          .catch(() => {});
      }
      return { action: "supersede", memory: created, supersededId: exactKeyMatch.id };
    }
  }

  // 1. Gather top active candidate memories via FTS5 + local vectors
  const candMap = new Map<string, { mem: MemoryFact; sim: number }>();
  for (const m of store.searchMemories(clean, 8)) {
    candMap.set(m.id, { mem: m, sim: jaccard(contentTokens(m.content), nextToks) });
  }
  if (opts.embeddings) {
    const vecHits = await opts.embeddings.searchVectorsAsync(store, "memory", clean, 6).catch(() => new Map<string, number>());
    for (const [id, sim] of vecHits) {
      const m = store.getMemory(id);
      if (m && !m.archived && m.validUntil === null) {
        const prev = candMap.get(id);
        candMap.set(id, { mem: m, sim: Math.max(prev?.sim ?? 0, sim) });
      }
    }
  }

  const ranked = [...candMap.values()].sort((a, b) => b.sim - a.sim);
  const top = ranked[0];

  // 2. Exact / near-duplicate / subset-containment -> NOOP + reinforce existing memory!
  const incomingVals = extractValues(clean);
  const incomingNeg = hasNegativePolarity(clean);
  for (const cand of ranked.slice(0, 5)) {
    const candNorm = normText(cand.mem.content);
    const candToks = contentTokens(cand.mem.content);
    const lexJac = jaccard(candToks, nextToks);
    const coverage = incomingCoverage(candToks, nextToks);
    const candVals = extractValues(cand.mem.content);
    const candValSet = new Set(candVals);
    const sameNumbers = candVals.join("|") === incomingVals.join("|");
    const incomingHasNewNumber = incomingVals.some((v) => !candValSet.has(v));
    const samePolarity = hasNegativePolarity(cand.mem.content) === incomingNeg;

    const isExactOrHighSim = candNorm === cleanNorm || (sameNumbers && samePolarity && (lexJac >= 0.85 || cand.sim >= 0.91));
    const isCoveredSubset =
      samePolarity &&
      !incomingHasNewNumber &&
      nextToks.size >= 4 &&
      (coverage >= 0.80 || (sameNumbers && cand.sim >= 0.78 && coverage >= 0.70));

    if (isExactOrHighSim || isCoveredSubset) {
      store.touchMemories([cand.mem.id]);
      return { action: "noop", memory: store.getMemory(cand.mem.id) ?? cand.mem };
    }
  }

  // 3. Contradiction / update detection on top similar candidate
  let supersedeTarget: MemoryFact | null = null;
  if (top && (top.sim >= 0.66 || jaccard(contentTokens(top.mem.content), nextToks) >= 0.36)) {
    if (looksLikeValueUpdate(top.mem.content, clean, top.sim)) {
      supersedeTarget = top.mem;
    } else if (opts.decisionClient?.isReady() && top.sim >= 0.70) {
      const ans = await opts.decisionClient
        .decide("Decide whether a new personal memory contradicts/updates an existing memory.", {
          conflict: {
            type: "choice",
            instructions: `Existing: "${top.mem.content}"\nNew: "${clean}"`,
            criteria: {
              keep_both: "Both facts can be true at the same time; keep both",
              supersede: "New fact updates, corrects, or contradicts the existing fact; replace the old one",
              noop: "New fact says the exact same thing as the existing fact",
            },
          },
        })
        .catch(() => null);
      const decision = ans?.conflict;
      if (decision && decision.confidence >= 0.68) {
        if (decision.value === "noop") {
          store.touchMemories([top.mem.id]);
          return { action: "noop", memory: store.getMemory(top.mem.id) ?? top.mem };
        }
        if (decision.value === "supersede") {
          supersedeTarget = top.mem;
        }
      }
    }
  }

  const validFrom =
    typeof input.validFrom === "number" && Number.isFinite(input.validFrom)
      ? input.validFrom
      : extractHistoricalValidFrom(clean);

  const created = store.addMemory({
    ...input,
    content: clean,
    validFrom,
  });

  if (supersedeTarget) {
    // Enforce Trust Precedence on fuzzy supersede too: never let inferred/external overwrite stated/pinned!
    const existingTrustRank = MEMORY_TRUST_RANK[supersedeTarget.trust ?? "stated"] ?? 3;
    if (incomingTrustRank < existingTrustRank) {
      store.deleteMemory(created.id);
      return { action: "noop", memory: supersedeTarget };
    }
    store.supersedeMemory(supersedeTarget.id, created.id);
    if (opts.embeddings) {
      void opts.embeddings
        .indexOne(store, "memory", created.id, `${created.category}: ${created.content} ${created.entities.join(" ")}`)
        .catch(() => {});
    }
    return { action: "supersede", memory: created, supersededId: supersedeTarget.id };
  }

  if (opts.embeddings) {
    void opts.embeddings
      .indexOne(store, "memory", created.id, `${created.category}: ${created.content} ${created.entities.join(" ")}`)
      .catch(() => {});
  }
  return { action: "add", memory: created };
}
