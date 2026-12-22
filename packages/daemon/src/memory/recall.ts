/**
 * Neev Memory v5 — Unified Reciprocal Rank Fusion (RRF) Hybrid Retriever.
 *
 * Unifies:
 *   1. Semantic Facts (BM25 FTS5 + Local ONNX Vectors + 2-Hop Entity Graph + Ebbinghaus Strength via RRF)
 *   2. Immutable Episodes (BM25 + ONNX Vectors via RRF)
 *   3. Temporal-Expanded Verbatim Archive + Dialogue-Round Semantic Hits ("last week", "yesterday", etc.)
 *   4. Prospective Memory Triggers ("Next time we talk about X, remind me Y")
 *   5. Domain-Relevant Procedural Know-How
 *   6. Structured `MemoryAttribution` (powers transparent "Memory used" UI in chat `•••` menu)
 *
 * Fixes v4's double-`touchMemories()` bug: reinforces matched memories AT MOST ONCE per turn,
 * strictly above a real relevance floor (so unrelated or abstention queries never inflate strength).
 */
import type {
  CommitmentRecord,
  DecisionRecord,
  MemoryAttribution,
  MemoryEpisode,
  MemoryFact,
  MemoryRecallResult,
  PersonCard,
  ProspectiveMemory,
  TimelineEvent,
} from "@neev/core";
import type { NeevPaths } from "../paths.ts";
import { extractQuickEntities, type NeevStore } from "../store.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { listKnowHow } from "./knowhow.ts";
import { matchProspectiveMemories } from "./prospective.ts";
import { parseTemporalQuery } from "./temporal.ts";

const GREETING_RE =
  /^(hi+|hey+|hello+|yo|sup|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|ok|okay|cool|nice|got\s+it|sounds\s+good|yes|no|sure|yep|nope)[\s!.,?]*$/i;

const PAST_REF_RE =
  /\b(last week|yesterday|earlier|remember when|what did we|previously|days? ago|weeks? ago|months? ago|last month|before we|earlier today|we decided|we discussed|we talked|in (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))\b/i;

/**
 * Private Tier Gate (Phase 1): Only retrieve `isPrivate` memories (phone numbers, login emails,
 * home addresses, bank/GSTIN) when the user's query genuinely requires personal/contact/account details.
 */
const PRIVATE_QUERY_RE =
  /\b(phone|mobile|number|email|mail|login|address|contact|fill|form|application|bank|gstin|pan|aadhaar|passport|credential|my\s+details|my\s+info|personal\s+info|account)\b/i;

export function queryNeedsPrivateTier(query: string): boolean {
  return PRIVATE_QUERY_RE.test(query);
}

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by", "from",
  "is", "am", "are", "was", "were", "be", "been", "being", "have", "has", "had", "do", "does", "did",
  "will", "would", "could", "should", "can", "may", "might", "must", "shall",
  "i", "me", "my", "we", "our", "you", "your", "he", "she", "it", "they", "them", "this", "that",
  "these", "those", "what", "which", "who", "whom", "where", "when", "why", "how",
  "please", "tell", "about", "just", "like", "more", "make", "give", "show", "need", "want",
  "work", "into", "also", "then", "than", "very", "some", "any", "all", "not", "now", "here", "there",
]);

const RRF_K = 60;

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
      if (unique.length >= 12) break;
    }
  }
  return unique;
}

function permanenceTieBonus(p: MemoryFact["permanence"]): number {
  if (p === "immutable") return 0.0024;
  if (p === "long") return 0.0016;
  if (p === "medium") return 0.0008;
  return 0.0002;
}

function lexicalOverlapCount(haystackLower: string, keywords: string[]): number {
  let hits = 0;
  for (const kw of keywords) {
    if (haystackLower.includes(kw)) hits += 1;
  }
  return hits;
}

function emptyRecall(): MemoryRecallResult {
  return {
    facts: [],
    episodes: [],
    knowhow: [],
    prospective: [],
    people: [],
    decisions: [],
    commitments: [],
    archiveHits: [],
    graphEntities: [],
    temporalLabel: null,
    attribution: { memories: [], episodes: [], prospective: [], archiveSeqs: [] },
  };
}

function buildAttribution(
  facts: MemoryFact[],
  episodes: MemoryEpisode[],
  prospective: ProspectiveMemory[],
  archiveHits: TimelineEvent[],
): MemoryAttribution {
  return {
    memories: facts.map((f) => ({ id: f.id, content: f.content.slice(0, 140), category: f.category })),
    episodes: episodes.map((e) => ({ id: e.id, title: e.title })),
    prospective: prospective.map((p) => ({ id: p.id, triggerText: p.triggerText, actionNote: p.actionNote })),
    archiveSeqs: archiveHits.map((e) => e.seq),
  };
}

export interface RecallOptions {
  maxFacts?: number;
  maxEpisodes?: number;
  maxKnowhow?: number;
  maxArchiveHits?: number;
  excludeEventId?: string | null;
  /** Internal flag so `recallForMessageHybrid` touches matched memories at most ONCE. */
  touch?: boolean;
  /** Explicitly allow/deny private PII tier (defaults to automatic query-based gate). */
  includePrivate?: boolean;
  /** Optional `now` override for deterministic temporal benchmarks/tests. */
  now?: number;
}

export function recallForMessage(
  store: NeevStore,
  paths: NeevPaths,
  query: string,
  opts: RecallOptions = {},
): MemoryRecallResult {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 4 || GREETING_RE.test(trimmed)) {
    return emptyRecall();
  }

  const now = opts.now ?? Date.now();
  const temporal = parseTemporalQuery(trimmed, now);
  const searchBase = temporal.cleanedQuery || trimmed;
  const keywords = extractQueryKeywords(searchBase);
  if (keywords.length === 0 && !temporal.dateFrom) {
    return emptyRecall();
  }

  // 2-Hop Local SQLite Entity Graph expansion: pull neighbor entities connected to named entities!
  const seedEntities = [
    ...extractQuickEntities(searchBase),
    ...keywords.filter((k) => k.length >= 4).slice(0, 4),
  ];
  const graph = store.getConnectedEntities(seedEntities, 2, 8);
  const expandedKeywords = [...new Set([...keywords, ...graph.entities.map((e) => e.toLowerCase())])];

  const ftsQuery = expandedKeywords.slice(0, 10).join(" ");
  const maxFacts = opts.maxFacts ?? 6;
  const maxEpisodes = opts.maxEpisodes ?? 3;
  const maxKnowhow = opts.maxKnowhow ?? 3;
  const maxArchiveHits = opts.maxArchiveHits ?? 2;

  // 1. Semantic Facts via BM25 FTS5 + 2-Hop Entity Graph + Ebbinghaus Strength RRF (with Private Tier Gate!)
  const allowPrivate = opts.includePrivate ?? queryNeedsPrivateTier(trimmed);
  const bm25Facts = ftsQuery ? store.searchMemories(ftsQuery, 20, { includePrivate: allowPrivate }) : [];
  const factCandidates = new Map<string, { fact: MemoryFact; bm25Rank?: number; entityHits: number; lexHits: number }>();

  bm25Facts.forEach((fact, idx) => {
    if (fact.reviewStatus === "pending_inbox" || fact.reviewStatus === "rejected") return;
    if (!allowPrivate && fact.isPrivate) return;
    const hay = `${fact.content} ${fact.category} ${fact.memoryType ?? ""} ${fact.key ?? ""} ${fact.value ?? ""} ${fact.entities.join(" ")}`.toLowerCase();
    const entLow = fact.entities.map((e) => e.toLowerCase());
    let entityHits = 0;
    for (const kw of expandedKeywords) {
      if (entLow.some((e) => e.includes(kw) || kw.includes(e))) entityHits += 1;
    }
    factCandidates.set(fact.id, {
      fact,
      bm25Rank: idx + 1,
      entityHits,
      lexHits: lexicalOverlapCount(hay, expandedKeywords),
    });
  });

  // Also pull graph-neighbor entity memories directly if not yet in BM25 top 20
  for (const gEnt of graph.entities.slice(0, 4)) {
    for (const fact of store.searchMemories(gEnt, 4, { includePrivate: allowPrivate })) {
      if (fact.reviewStatus === "pending_inbox" || fact.reviewStatus === "rejected") continue;
      if (!allowPrivate && fact.isPrivate) continue;
      if (!factCandidates.has(fact.id)) {
        const hay = `${fact.content} ${fact.category} ${fact.memoryType ?? ""} ${fact.key ?? ""} ${fact.value ?? ""} ${fact.entities.join(" ")}`.toLowerCase();
        factCandidates.set(fact.id, {
          fact,
          entityHits: 1,
          lexHits: lexicalOverlapCount(hay, expandedKeywords),
        });
      }
    }
  }

  const rankedFacts = [...factCandidates.values()]
    .filter((c) => {
      // Abstention guard: require strong match (avoid accidental 1-word coincidence on long unrelated queries)
      if (c.lexHits === 0 && c.entityHits === 0) return false;
      if (keywords.length >= 3 && c.lexHits < 2 && c.entityHits === 0) return false;
      // Bi-temporal guard: if user asks about a past date range (`dateTo`), don't return facts that started AFTER that range
      if (typeof temporal.dateTo === "number" && (c.fact.validFrom ?? c.fact.createdAt) > temporal.dateTo) {
        return false;
      }
      return true;
    })
    .map((c) => {
      const bm25Rrf = c.bm25Rank ? 1 / (RRF_K + c.bm25Rank) : 0;
      const entBoost = Math.min(3, c.entityHits) * 0.006;
      const lexBoost = Math.min(4, c.lexHits) * 0.004;
      const strengthBonus = (c.fact.effectiveStrength ?? c.fact.strength ?? 0.78) * 0.003;
      const score = bm25Rrf + entBoost + lexBoost + strengthBonus + permanenceTieBonus(c.fact.permanence);
      return { fact: c.fact, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, maxFacts)
    .map((x) => x.fact);

  if (opts.touch !== false && rankedFacts.length > 0) {
    store.touchMemories(rankedFacts.map((f) => f.id));
  }

  // 2. Episodic Memory via BM25 + temporal filtering
  const rawEpisodes = ftsQuery ? store.searchEpisodes(ftsQuery, 12) : [];
  const rankedEpisodes = rawEpisodes
    .map((ep, idx) => {
      const hay = `${ep.title} ${ep.summary} ${ep.entities.join(" ")}`.toLowerCase();
      const lexHits = lexicalOverlapCount(hay, expandedKeywords);
      const ageDays = Math.max(0, (now - ep.createdAt) / (24 * 60 * 60_000));
      const recency = 1 / (1 + ageDays / 30);
      const score = 1 / (RRF_K + idx + 1) + lexHits * 0.005 + recency * 0.002;
      return { ep, score, lexHits };
    })
    .filter((x) => x.lexHits > 0)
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
      if (expandedKeywords.some((kw) => textLower.includes(kw))) {
        knowhowHits.push(`[${g.file}] ${entry.line}`);
        if (knowhowHits.length >= maxKnowhow) break;
      }
    }
    if (knowhowHits.length >= maxKnowhow) break;
  }

  // 4. Temporal-Expanded Verbatim Archive Hits (when temporal phrase or past reference is present)
  let archiveHits: TimelineEvent[] = [];
  if (temporal.dateFrom !== undefined || PAST_REF_RE.test(trimmed)) {
    archiveHits = store
      .searchEventsFiltered({
        query: keywords.length > 0 ? keywords.slice(0, 6).join(" ") : undefined,
        dateFrom: temporal.dateFrom,
        dateTo: temporal.dateTo,
        limit: Math.max(6, maxArchiveHits * 3),
      })
      .filter((ev) => ev.id !== opts.excludeEventId && !ev.offRecord)
      .slice(0, maxArchiveHits);
  }

  // 5. Neev Memory v6: Structured People/Org Cards, Decisions (with rationale) & Open Commitments
  const matchedPeople: PersonCard[] = ftsQuery
    ? store
        .searchPeopleCards(ftsQuery, 4)
        .filter((p) => {
          const hay = `${p.name} ${p.company} ${p.role} ${p.relationship} ${p.notes}`.toLowerCase();
          return lexicalOverlapCount(hay, expandedKeywords) > 0;
        })
        .slice(0, 3)
    : [];

  const matchedDecisions: DecisionRecord[] = ftsQuery
    ? store
        .searchDecisions(ftsQuery, 4)
        .filter((d) => {
          const hay = `${d.title} ${d.choice} ${d.rationale} ${d.entities.join(" ")}`.toLowerCase();
          return lexicalOverlapCount(hay, expandedKeywords) > 0;
        })
        .slice(0, 3)
    : [];

  const matchedCommitments: CommitmentRecord[] = store
    .listCommitments({ status: "open", limit: 12 })
    .filter((c) => {
      const hay = `${c.title} ${c.counterparty}`.toLowerCase();
      return lexicalOverlapCount(hay, expandedKeywords) > 0;
    })
    .slice(0, 3);

  return {
    facts: rankedFacts,
    episodes: rankedEpisodes,
    knowhow: knowhowHits,
    prospective: [],
    people: matchedPeople,
    decisions: matchedDecisions,
    commitments: matchedCommitments,
    archiveHits,
    graphEntities: graph.entities,
    temporalLabel: temporal.label ?? null,
    attribution: buildAttribution(rankedFacts, rankedEpisodes, [], archiveHits),
  };
}

/**
 * True Unified Hybrid Recall (v5/v6):
 * Fuses BM25 FTS5 + Local ONNX Dense Vectors + 2-Hop Entity Graph + Temporal Expansion +
 * Dialogue-Round Semantic Archive + Prospective Memory Trigger Gates + People/Decisions/Commitments.
 *
 * Reinforces matched facts AT MOST ONCE (strictly fixing v4's double-touch bug).
 */
export async function recallForMessageHybrid(
  store: NeevStore,
  paths: NeevPaths,
  embeddings: NeevEmbeddingEngine | undefined,
  query: string,
  opts: RecallOptions = {},
): Promise<MemoryRecallResult> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 4 || GREETING_RE.test(trimmed)) {
    return emptyRecall();
  }

  const now = opts.now ?? Date.now();
  const temporal = parseTemporalQuery(trimmed, now);
  const searchBase = temporal.cleanedQuery || trimmed;
  const keywords = extractQueryKeywords(searchBase);
  const allowPrivate = opts.includePrivate ?? queryNeedsPrivateTier(trimmed);

  // Run sync lexical/graph/temporal pass WITHOUT touching memories yet (`touch: false`)!
  const base = recallForMessage(store, paths, trimmed, { ...opts, touch: false, includePrivate: allowPrivate, now });
  const maxFacts = opts.maxFacts ?? 6;
  const maxEpisodes = opts.maxEpisodes ?? 3;
  const maxArchiveHits = opts.maxArchiveHits ?? 2;

  const [memVecs, epVecs, roundVecs, prospectiveHits] = await Promise.all([
    embeddings ? embeddings.searchVectorsAsync(store, "memory", searchBase, 12) : Promise.resolve(new Map<string, number>()),
    embeddings ? embeddings.searchVectorsAsync(store, "episode", searchBase, 8) : Promise.resolve(new Map<string, number>()),
    embeddings ? embeddings.searchVectorsAsync(store, "round", searchBase, 6) : Promise.resolve(new Map<string, number>()),
    matchProspectiveMemories(store, trimmed, {
      embeddings,
      excludeEventId: opts.excludeEventId,
      limit: 3,
    }),
  ]);

  // 1. RRF Fusion for Facts (BM25/Graph rank + Vector rank + Ebbinghaus Strength)
  const factMap = new Map<string, MemoryFact>();
  const bm25Rank = new Map<string, number>();
  base.facts.forEach((f, i) => {
    factMap.set(f.id, f);
    bm25Rank.set(f.id, i + 1);
  });

  const sortedVecMem = [...memVecs.entries()].sort((a, b) => b[1] - a[1]);
  const vecRank = new Map<string, number>();
  sortedVecMem.forEach(([id, sim], i) => {
    vecRank.set(id, i + 1);
    // Abstention precision floor: require genuine semantic similarity (>= 0.34) for vector-only candidates
    if (sim >= 0.34 && !factMap.has(id)) {
      const m = store.getMemory(id);
      if (m && !m.archived && m.validUntil === null && m.reviewStatus !== "pending_inbox" && m.reviewStatus !== "rejected") {
        if (!allowPrivate && m.isPrivate) return;
        if (typeof temporal.dateTo === "number" && (m.validFrom ?? m.createdAt) > temporal.dateTo) {
          return;
        }
        factMap.set(id, m);
      }
    }
  });

  const mergedFacts = [...factMap.values()]
    .map((fact) => {
      const rBm25 = bm25Rank.get(fact.id);
      const rVec = vecRank.get(fact.id);
      const sim = memVecs.get(fact.id) ?? 0;
      const rrf =
        (rBm25 ? 1 / (RRF_K + rBm25) : 0) +
        (rVec && sim >= 0.28 ? 1.15 / (RRF_K + rVec) : 0) +
        (fact.effectiveStrength ?? fact.strength ?? 0.78) * 0.002 +
        permanenceTieBonus(fact.permanence);
      return { fact, rrf, sim, hasBm25: rBm25 !== undefined };
    })
    // Strict abstention filter: drop weak noise that neither matched keywords nor strong semantic cosine
    .filter((x) => x.hasBm25 || x.sim >= 0.34)
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, maxFacts);

  const finalFacts = mergedFacts.map((x) => x.fact);

  // Reinforce ONLY ONCE per turn, and ONLY for genuinely relevant hits!
  if (opts.touch !== false && mergedFacts.length > 0) {
    const strongIds = mergedFacts
      .filter((x) => x.hasBm25 || x.sim >= 0.42)
      .map((x) => x.fact.id);
    if (strongIds.length > 0) {
      store.touchMemories(strongIds);
    }
  }

  // 2. RRF Fusion for Episodes
  const epMap = new Map<string, MemoryEpisode>();
  const epBm25Rank = new Map<string, number>();
  base.episodes.forEach((ep, i) => {
    epMap.set(ep.id, ep);
    epBm25Rank.set(ep.id, i + 1);
  });
  const sortedVecEp = [...epVecs.entries()].sort((a, b) => b[1] - a[1]);
  const epVecRank = new Map<string, number>();
  sortedVecEp.forEach(([id], i) => epVecRank.set(id, i + 1));

  if (epVecs.size > 0) {
    for (const ep of store.listEpisodes(120)) {
      const sim = epVecs.get(ep.id) ?? 0;
      if (sim >= 0.34 && !epMap.has(ep.id)) epMap.set(ep.id, ep);
    }
  }
  const mergedEpisodes = [...epMap.values()]
    .map((ep) => {
      const rB = epBm25Rank.get(ep.id);
      const rV = epVecRank.get(ep.id);
      const sim = epVecs.get(ep.id) ?? 0;
      const rrf = (rB ? 1 / (RRF_K + rB) : 0) + (rV && sim >= 0.28 ? 1.15 / (RRF_K + rV) : 0);
      return { ep, rrf };
    })
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, maxEpisodes)
    .map((x) => x.ep);

  // 3. Merge Temporal Archive Hits + Semantic Dialogue-Round Hits!
  const archiveMap = new Map<string, TimelineEvent>();
  for (const ev of base.archiveHits ?? []) archiveMap.set(ev.id, ev);
  for (const [rndId, sim] of [...roundVecs.entries()].sort((a, b) => b[1] - a[1])) {
    if (archiveMap.size >= maxArchiveHits) break;
    if (sim < 0.48) continue;
    const evId = rndId.startsWith("rnd_") ? rndId.slice(4) : rndId;
    if (evId === opts.excludeEventId || archiveMap.has(evId)) continue;
    const ev = store.getEvent(evId);
    if (!ev || ev.offRecord) continue;
    if (typeof temporal.dateFrom === "number" && ev.createdAt < temporal.dateFrom) continue;
    if (typeof temporal.dateTo === "number" && ev.createdAt > temporal.dateTo) continue;
    archiveMap.set(ev.id, ev);
  }
  const archiveHits = [...archiveMap.values()].slice(0, maxArchiveHits);

  // Check if temporal label matched nothing semantically yet — keep clean empty
  void keywords;

  return {
    facts: finalFacts,
    episodes: mergedEpisodes,
    knowhow: base.knowhow,
    prospective: prospectiveHits,
    people: base.people ?? [],
    decisions: base.decisions ?? [],
    commitments: base.commitments ?? [],
    archiveHits,
    graphEntities: base.graphEntities ?? [],
    temporalLabel: temporal.label ?? null,
    attribution: buildAttribution(finalFacts, mergedEpisodes, prospectiveHits, archiveHits),
  };
}
