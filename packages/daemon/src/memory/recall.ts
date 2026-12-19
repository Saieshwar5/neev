/**
 * Neev Memory v2 — Dynamic Hybrid Recall Engine.
 *
 * Given an incoming user message, retrieves ONLY the most relevant:
 *   1. Semantic Facts (weighted by BM25 match, entity overlap, permanence, and recency)
 *   2. Past Episodes (completed tasks, articles, and consolidated conversations)
 *   3. Domain-relevant Procedural Know-How entries
 *
 * Fast (< 5 ms), 100% local, zero API keys, and automatically skips recall on short greetings
 * so casual messages like "hi" or "thanks" stay ultra-fast and unbloated.
 */
import type { MemoryEpisode, MemoryFact, MemoryRecallResult } from "@neev/core";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { listKnowHow } from "./knowhow.ts";

const GREETING_RE =
  /^(hi+|hey+|hello+|yo|sup|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|ok|okay|cool|nice|got\s+it|sounds\s+good|yes|no|sure|yep|nope)[\s!.,?]*$/i;

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by", "from",
  "is", "am", "are", "was", "were", "be", "been", "being", "have", "has", "had", "do", "does", "did",
  "will", "would", "could", "should", "can", "may", "might", "must", "shall",
  "i", "me", "my", "we", "our", "you", "your", "he", "she", "it", "they", "them", "this", "that",
  "these", "those", "what", "which", "who", "whom", "where", "when", "why", "how",
  "please", "tell", "about", "just", "like", "more", "make", "give", "show", "need", "want",
  "work", "into", "also", "then", "than", "very", "some", "any", "all", "not", "now", "here", "there",
]);

export function extractQueryKeywords(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9_\-.\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const w of cleaned) {
    if (!seen.has(w)) {
      seen.add(w);
      unique.push(w);
      if (unique.length >= 10) break;
    }
  }
  return unique;
}

function permanenceBoost(p: MemoryFact["permanence"]): number {
  if (p === "immutable") return 3.0;
  if (p === "long") return 2.0;
  if (p === "medium") return 1.2;
  return 0.7;
}

function scoreFact(fact: MemoryFact, keywords: string[], now: number): number {
  const hay = `${fact.content} ${fact.category} ${fact.entities.join(" ")}`.toLowerCase();
  let hits = 0;
  let entityHits = 0;
  const entityLower = fact.entities.map((e) => e.toLowerCase());
  for (const kw of keywords) {
    if (hay.includes(kw)) hits += 1;
    if (entityLower.some((e) => e.includes(kw) || kw.includes(e))) entityHits += 1;
  }
  const ageDays = Math.max(0, (now - fact.lastUsedAt) / (24 * 60 * 60_000));
  const recency = 1 / (1 + ageDays / 30);
  return hits * 2.5 + entityHits * 3.0 + permanenceBoost(fact.permanence) * 0.6 + recency;
}

function scoreEpisode(ep: MemoryEpisode, keywords: string[], now: number): number {
  const hay = `${ep.title} ${ep.summary} ${ep.entities.join(" ")}`.toLowerCase();
  let hits = 0;
  for (const kw of keywords) {
    if (hay.includes(kw)) hits += 1;
  }
  const ageDays = Math.max(0, (now - ep.createdAt) / (24 * 60 * 60_000));
  const recency = 1 / (1 + ageDays / 21);
  return hits * 3.0 + recency;
}

export function recallForMessage(
  store: NeevStore,
  paths: NeevPaths,
  query: string,
  opts: { maxFacts?: number; maxEpisodes?: number; maxKnowhow?: number } = {},
): MemoryRecallResult {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 4 || GREETING_RE.test(trimmed)) {
    return { facts: [], episodes: [], knowhow: [] };
  }

  const keywords = extractQueryKeywords(trimmed);
  if (keywords.length === 0) {
    return { facts: [], episodes: [], knowhow: [] };
  }

  const now = Date.now();
  const ftsQuery = keywords.join(" ");
  const maxFacts = opts.maxFacts ?? 6;
  const maxEpisodes = opts.maxEpisodes ?? 3;
  const maxKnowhow = opts.maxKnowhow ?? 3;

  // 1. Semantic Facts via FTS5 + entity/recency reranking
  const rawFacts = store.searchMemories(ftsQuery, 20);
  const rankedFacts = rawFacts
    .map((fact) => ({ fact, score: scoreFact(fact, keywords, now) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxFacts)
    .map((x) => x.fact);

  if (rankedFacts.length > 0) {
    store.touchMemories(rankedFacts.map((f) => f.id));
  }

  // 2. Episodic Memory via FTS5 + recency reranking
  const rawEpisodes = store.searchEpisodes(ftsQuery, 12);
  const rankedEpisodes = rawEpisodes
    .map((ep) => ({ ep, score: scoreEpisode(ep, keywords, now) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxEpisodes)
    .map((x) => x.ep);

  // 3. Domain-relevant Procedural Know-How
  const knowhowHits: string[] = [];
  const groups = listKnowHow(paths);
  for (const g of groups) {
    const fileLower = g.file.toLowerCase();
    for (const entry of g.entries) {
      const textLower = `${fileLower} ${entry.line}`.toLowerCase();
      if (keywords.some((kw) => textLower.includes(kw))) {
        knowhowHits.push(`[${g.file}] ${entry.line}`);
        if (knowhowHits.length >= maxKnowhow) break;
      }
    }
    if (knowhowHits.length >= maxKnowhow) break;
  }

  return {
    facts: rankedFacts,
    episodes: rankedEpisodes,
    knowhow: knowhowHits,
  };
}

/**
 * True Hybrid Recall: fuses BM25 FTS5 keyword hits with local ONNX/cosine semantic vector similarity
 * so `tony` matches by MEANING as well as exact words.
 */
export async function recallForMessageHybrid(
  store: NeevStore,
  paths: NeevPaths,
  embeddings: NeevEmbeddingEngine,
  query: string,
  opts: { maxFacts?: number; maxEpisodes?: number; maxKnowhow?: number } = {},
): Promise<MemoryRecallResult> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 4 || GREETING_RE.test(trimmed)) {
    return { facts: [], episodes: [], knowhow: [] };
  }

  const base = recallForMessage(store, paths, trimmed, opts);
  const maxFacts = opts.maxFacts ?? 6;
  const maxEpisodes = opts.maxEpisodes ?? 3;
  const keywords = extractQueryKeywords(trimmed);
  const now = Date.now();

  const [memVecs, epVecs] = await Promise.all([
    embeddings.searchVectorsAsync(store, "memory", trimmed, 10),
    embeddings.searchVectorsAsync(store, "episode", trimmed, 8),
  ]);

  // Merge FTS5 hits + Semantic Vector hits for facts
  const factMap = new Map<string, MemoryFact>();
  for (const f of base.facts) factMap.set(f.id, f);
  for (const id of memVecs.keys()) {
    if (!factMap.has(id)) {
      const m = store.getMemory(id);
      if (m && !m.archived && m.validUntil === null) factMap.set(id, m);
    }
  }
  const mergedFacts = [...factMap.values()]
    .map((fact) => ({
      fact,
      score: scoreFact(fact, keywords, now) + (memVecs.get(fact.id) ?? 0) * 6.5,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxFacts)
    .map((x) => x.fact);

  if (mergedFacts.length > 0) {
    store.touchMemories(mergedFacts.map((f) => f.id));
  }

  // Merge FTS5 hits + Semantic Vector hits for episodes
  const epMap = new Map<string, MemoryEpisode>();
  for (const ep of base.episodes) epMap.set(ep.id, ep);
  const allRecentEps = epVecs.size > 0 ? store.listEpisodes(120) : [];
  for (const ep of allRecentEps) {
    if (epVecs.has(ep.id) && !epMap.has(ep.id)) epMap.set(ep.id, ep);
  }
  const mergedEpisodes = [...epMap.values()]
    .map((ep) => ({
      ep,
      score: scoreEpisode(ep, keywords, now) + (epVecs.get(ep.id) ?? 0) * 7.0,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxEpisodes)
    .map((x) => x.ep);

  return {
    facts: mergedFacts,
    episodes: mergedEpisodes,
    knowhow: base.knowhow,
  };
}
