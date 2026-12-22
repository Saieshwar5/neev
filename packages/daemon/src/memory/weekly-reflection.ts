/**
 * Neev Memory v6 — Weekly Reflection Engine (Phase 4).
 *
 * Runs once every 7 days (automatically inside nightly Sleep when >= 7 days have passed,
 * or on-demand from Memory Studio):
 *   1. Reviews `current_state` memories past `reviewAt` (or untouched > 21 days):
 *      - Flags stale states for check-in in the Memory Inbox, and archives severely expired (>45d) states.
 *   2. Deduplicates obvious duplicate People/Org cards.
 *   3. Synthesizes 1–3 higher-order `insight` patterns (explicitly labeled `trust: "inferred"`
 *      and routed to `pending_inbox` — can NEVER overwrite stated facts!).
 *   4. Records a clean `WeeklyReflectionRun` summary for Memory Studio & the weekly note.
 */
import type { WeeklyReflectionRun } from "@neev/core";
import { invalidateFrozenSnapshots } from "../context.ts";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import {
  classifyStructured,
  WeeklyReflectionSchema,
  type FastLlmRunner,
  type WeeklyReflectionBatch,
} from "./classifier.ts";
import { upsertMemorySmart } from "./contradiction.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { extractEntities, syncMemoryMarkdown } from "./sleep.ts";

const WEEK_MS = 7 * 24 * 60 * 60_000;
const STALE_STATE_CHECK_MS = 21 * 24 * 60 * 60_000;
const EXPIRED_STATE_ARCHIVE_MS = 45 * 24 * 60 * 60_000;

export function isWeeklyReflectionDue(store: NeevStore, now = Date.now()): boolean {
  const latest = store.listWeeklyReflections(1)[0];
  if (!latest) {
    const active = store.listMemories({ limit: 50 });
    if (active.length < 5) return false;
    const oldestAt = active.reduce((min, m) => Math.min(min, m.createdAt), now);
    // Auto-run first weekly reflection once the user has at least 5 days of memory history
    return now - oldestAt >= 5 * 24 * 60 * 60_000;
  }
  return now - latest.ranAt >= WEEK_MS;
}

export async function runWeeklyReflection(
  paths: NeevPaths,
  store: NeevStore,
  opts: {
    now?: number;
    runLlm?: FastLlmRunner;
    embeddings?: NeevEmbeddingEngine;
  } = {},
): Promise<WeeklyReflectionRun> {
  const now = opts.now ?? Date.now();
  let staleStatesFlagged = 0;
  let staleStatesClosed = 0;
  let insightsAdded = 0;
  let duplicatesMerged = 0;

  // 1. Audit `current_state` memories for staleness
  const states = store.listMemories({ memoryType: "current_state", limit: 50 });
  for (const st of states) {
    const idleMs = now - st.lastUsedAt;
    const pastReview = typeof st.reviewAt === "number" && st.reviewAt <= now;
    if (idleMs >= EXPIRED_STATE_ARCHIVE_MS) {
      store.archiveMemory(st.id);
      staleStatesClosed += 1;
    } else if (pastReview || idleMs >= STALE_STATE_CHECK_MS) {
      store.updateMemory(st.id, { reviewStatus: "pending_inbox", reviewAt: now + 14 * 86_400_000 });
      staleStatesFlagged += 1;
    }
  }

  // 2. Deterministic duplicate People/Org card check (exact substring/prefix match with same company)
  const people = store.listPeopleCards(100);
  const removedIds = new Set<string>();
  for (let i = 0; i < people.length; i++) {
    const a = people[i]!;
    if (removedIds.has(a.id)) continue;
    for (let j = i + 1; j < people.length; j++) {
      const b = people[j]!;
      if (removedIds.has(b.id)) continue;
      const aNorm = a.name.toLowerCase().trim();
      const bNorm = b.name.toLowerCase().trim();
      const shorter = aNorm.length <= bNorm.length ? aNorm : bNorm;
      const longer = aNorm.length <= bNorm.length ? bNorm : aNorm;
      const longerWords = new Set(longer.split(/\s+/));
      const sameCompany = Boolean(a.company && b.company && a.company.toLowerCase() === b.company.toLowerCase());
      if (sameCompany && shorter.length >= 3 && (longerWords.has(shorter) || longer.startsWith(`${shorter} `))) {
        const keep = a.name.length >= b.name.length ? a : b;
        const drop = keep.id === a.id ? b : a;
        if (store.mergePersonCards(drop.id, keep.id)) {
          removedIds.add(drop.id);
          duplicatesMerged += 1;
        }
      }
    }
  }

  // 3. Optional LLM synthesis of weekly reflection summary + inferred insights + extra merges
  const activeMemories = store.listMemories({ includePrivate: false, limit: 60 });
  const recentEpisodes = store.listEpisodes(15).filter((ep) => ep.createdAt >= now - WEEK_MS);
  const openCommitments = store.listCommitments({ status: "open", limit: 15 });
  const activeDecisions = store.listDecisions({ status: "active", limit: 15 });

  let llmSummary = "";
  if (opts.runLlm && (activeMemories.length > 0 || recentEpisodes.length > 0)) {
    const prompt = [
      "You are Neev's Weekly Reflection Strategist. Review the user's memories, this week's episodes, open commitments, and people cards.",
      "",
      "STRICT RULES:",
      "- Output ONLY valid JSON matching the schema below.",
      "- `insights`: 0–3 high-signal behavioral patterns or recurring themes you noticed (e.g. working style, priorities, concerns). Keep each concise (<200 chars). These will be clearly labeled as INFERRED and sent to the user's Memory Inbox.",
      "- `staleStateIds`: IDs of any `current_state` memories below that look clearly finished/outdated.",
      "- `personMerges`: obvious duplicate people cards (`sourceId` merged into `targetId`).",
      "- `summary`: a warm, crisp 2–3 sentence weekly digest for the user (what moved forward, what's open).",
      "",
      "ACTIVE MEMORIES:",
      activeMemories
        .slice(0, 40)
        .map((m) => `- [${m.id}] (${m.memoryType ?? m.category}) ${m.content.slice(0, 150)}`)
        .join("\n") || "(none)",
      "",
      "THIS WEEK'S EPISODES:",
      recentEpisodes.map((e) => `- ${e.title}: ${e.summary.slice(0, 140)}`).join("\n") || "(none)",
      "",
      "OPEN COMMITMENTS:",
      openCommitments.map((c) => `- [${c.owner}] ${c.title}${c.counterparty ? ` (${c.counterparty})` : ""}`).join("\n") || "(none)",
      "",
      "RECENT DECISIONS:",
      activeDecisions.slice(0, 8).map((d) => `- ${d.title}: ${d.choice}`).join("\n") || "(none)",
      "",
      "PEOPLE CARDS:",
      store
        .listPeopleCards(30)
        .map((p) => `- [${p.id}] ${p.name}${p.company ? ` (${p.company})` : ""} — ${p.role || p.relationship}`)
        .join("\n") || "(none)",
      "",
      "OUTPUT JSON SCHEMA:",
      `{"insights":["..."],"staleStateIds":["mem_..."],"personMerges":[{"sourceId":"ppl_...","targetId":"ppl_...","reason":"..."}],"summary":"..."}`,
    ].join("\n");

    const classified = await classifyStructured<WeeklyReflectionBatch>({
      name: "weekly_memory_reflection",
      schema: WeeklyReflectionSchema,
      prompt,
      runLlm: opts.runLlm,
      fallback: () => ({ insights: [], staleStateIds: [], personMerges: [], summary: "" }),
    });

    if (classified.ok) {
      llmSummary = classified.data.summary;
      const stateIds = new Set(states.map((s) => s.id));
      for (const sid of classified.data.staleStateIds) {
        if (stateIds.has(sid)) {
          store.updateMemory(sid, { reviewStatus: "pending_inbox" });
          staleStatesFlagged += 1;
        }
      }
      for (const pm of classified.data.personMerges) {
        if (store.mergePersonCards(pm.sourceId, pm.targetId)) {
          duplicatesMerged += 1;
        }
      }
      for (const ins of classified.data.insights.slice(0, 3)) {
        const clean = ins.trim();
        if (clean.length < 12) continue;
        const res = await upsertMemorySmart(
          store,
          paths,
          {
            content: clean,
            category: "insight",
            memoryType: "insight",
            permanence: "medium",
            trust: "inferred",
            reviewStatus: "pending_inbox",
            entities: extractEntities(clean),
          },
          { embeddings: opts.embeddings },
        );
        if (res.action !== "noop") insightsAdded += 1;
      }
    }
  }

  const summary =
    llmSummary.trim() ||
    `Weekly review complete: ${recentEpisodes.length} episode(s) this week, ${openCommitments.length} open commitment(s), ${staleStatesFlagged} state(s) queued for check-in, ${staleStatesClosed} expired state(s) archived, ${insightsAdded} insight(s) proposed.`;

  const run = store.recordWeeklyReflection({
    ranAt: now,
    staleStatesFlagged,
    staleStatesClosed,
    insightsAdded,
    duplicatesMerged,
    summary,
  });

  syncMemoryMarkdown(paths, store);
  invalidateFrozenSnapshots();
  return run;
}
