/**
 * Silent Daily Backend Topic Organizer (supports up to 500 topics).
 *
 * The user sees one calm, chronological chat stream.
 * Once per day (alongside daily memory consolidation, or on-demand), this engine:
 *   1. Groups unsorted chronological messages into natural conversation blocks (>20 min gap).
 *   2. Shortlists the Top ~25 relevant existing topics from up to 500 topics using local vectors + overlap.
 *   3. Runs a single batched Typesafe Classifier call (`DailyTopicSortSchema`) to:
 *      - Attach each block to an existing topic (plus optional secondary topic links)
 *      - Create a clean new topic (3–5 word title + kind: project | topic | person | ops)
 *      - File greetings/small-talk into "General" (never spawns junk topics)
 *      - Merge duplicate topics & enforce the 500-topic cap gracefully
 *      - Refresh each touched topic's 2-line living summary & embedding vector
 */
import type { TimelineEvent, TopicChapter, TopicOrganizationSummary } from "@neev/core";
import type { NeevStore } from "../store.ts";
import {
  classifyStructured,
  DailyTopicSortSchema,
  TopicHygieneSchema,
  type DailyTopicSortBatch,
  type FastLlmRunner,
  type TopicHygieneBatch,
} from "./classifier.ts";
import type { GeminiDecisionClient } from "./decision-model.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { extractEntities } from "./sleep.ts";

export const MAX_ACTIVE_TOPICS = 500;
const BLOCK_GAP_MS = 20 * 60_000;
const MAX_MSGS_PER_BLOCK = 16;

const CHITCHAT_RE =
  /^(hi+|hey+|hello+|yo|sup|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|ok|okay|cool|nice|got\s+it|yes|no|sure|done|work on it)[\s!.,?]*$/i;

export interface ConversationBlock {
  index: number;
  fromSeq: number;
  toSeq: number;
  events: TimelineEvent[];
  preview: string;
}

export function groupEventsIntoBlocks(events: TimelineEvent[]): ConversationBlock[] {
  if (events.length === 0) return [];
  const blocks: ConversationBlock[] = [];
  let current: TimelineEvent[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const preview = current
      .map((e) => `${e.role === "user" ? "User" : "Agent"}: ${e.content.replace(/\s+/g, " ").trim().slice(0, 180)}`)
      .join(" | ")
      .slice(0, 680);
    blocks.push({
      index: blocks.length,
      fromSeq: current[0]!.seq,
      toSeq: current[current.length - 1]!.seq,
      events: current,
      preview,
    });
    current = [];
  };

  for (const ev of events) {
    const prev = current[current.length - 1];
    if (prev && (ev.createdAt - prev.createdAt > BLOCK_GAP_MS || current.length >= MAX_MSGS_PER_BLOCK)) {
      flush();
    } else if (prev && ev.role === "user" && current.length >= 2) {
      // Semantic Topic-Shift Detection: split a continuous session cleanly when the user
      // pivots to a completely distinct subject (zero lexical overlap on substantial turns).
      const prevUserText = current
        .filter((x) => x.role === "user")
        .slice(-2)
        .map((x) => x.content)
        .join(" ");
      const curText = ev.content.trim();
      if (curText.length >= 28 && !CHITCHAT_RE.test(curText) && prevUserText.length >= 24) {
        const prevToks = tokenize(prevUserText);
        const curToks = tokenize(curText);
        if (prevToks.size >= 4 && curToks.size >= 4) {
          let shared = 0;
          for (const w of curToks) if (prevToks.has(w)) shared += 1;
          if (shared === 0) {
            flush();
          }
        }
      }
    }
    current.push(ev);
  }
  flush();
  return blocks;
}

const FILE_ENTITY_RE = /\b[\w.-]+\.(?:ts|tsx|js|json|md|stl|pdf|csv|html|py|sql|yaml|yml)\b/gi;

function indexEntitiesForBlock(store: NeevStore, block: ConversationBlock): void {
  for (const ev of block.events) {
    if (ev.offRecord) continue;
    const ents = new Set<string>(extractEntities(ev.content));
    for (const m of ev.content.matchAll(FILE_ENTITY_RE)) {
      ents.add(m[0]);
    }
    if (ents.size > 0) {
      store.indexEventEntities(ev.id, [...ents], ev.createdAt);
    }
  }
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
}

/** Narrow up to 500 active topics down to the Top ~25 most relevant candidates for today's blocks. */
async function shortlistCandidateTopics(
  store: NeevStore,
  blocks: ConversationBlock[],
  embeddings?: NeevEmbeddingEngine,
  limit = 25,
): Promise<TopicChapter[]> {
  const allTopics = store.listTopics(MAX_ACTIVE_TOPICS);
  if (allTopics.length <= limit) return allTopics;

  const combinedText = blocks.map((b) => b.preview).join(" ").slice(0, 3000);
  const queryTokens = tokenize(combinedText);
  const vecScores = embeddings
    ? await embeddings.searchVectorsAsync(store, "topic", combinedText, limit)
    : new Map<string, number>();

  const scored = allTopics.map((t, idx) => {
    const tTokens = tokenize(`${t.title} ${t.summary}`);
    let overlap = 0;
    for (const w of tTokens) {
      if (queryTokens.has(w)) overlap += 1;
    }
    const recencyBoost = idx < 8 ? 1.5 : 0;
    const score = overlap * 2.0 + (vecScores.get(t.id) ?? 0) * 6.0 + recencyBoost;
    return { topic: t, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.topic);
}

function ensureGeneralTopic(store: NeevStore): TopicChapter {
  const existing = store.listTopics(MAX_ACTIVE_TOPICS).find((t) => t.kind === "general" || t.title.toLowerCase() === "general");
  if (existing) return existing;
  return store.createTopic({
    title: "General",
    summary: "Casual greetings, quick check-ins, and miscellaneous chat.",
    kind: "general",
  });
}

function fallbackTopicSort(blocks: ConversationBlock[], candidates: TopicChapter[]): DailyTopicSortBatch {
  const assignments: DailyTopicSortBatch["assignments"] = [];
  for (const block of blocks) {
    const userMsgs = block.events.filter((e) => e.role === "user").map((e) => e.content.trim());
    const allChitchat = userMsgs.length > 0 && userMsgs.every((m) => m.length < 14 || CHITCHAT_RE.test(m));
    if (allChitchat) {
      assignments.push({ blockIndex: block.index, action: "general", secondaryTopicIds: [] });
      continue;
    }

    const bTokens = tokenize(block.preview);
    let best: { topic: TopicChapter; score: number } | null = null;
    for (const cand of candidates) {
      if (cand.kind === "general") continue;
      const cTokens = tokenize(`${cand.title} ${cand.summary}`);
      let overlap = 0;
      for (const w of cTokens) {
        if (bTokens.has(w)) overlap += 1;
      }
      if (overlap >= 2 && (!best || overlap > best.score)) {
        best = { topic: cand, score: overlap };
      }
    }

    if (best) {
      assignments.push({
        blockIndex: block.index,
        action: "attach_existing",
        topicId: best.topic.id,
        secondaryTopicIds: [],
      });
    } else {
      const seed = userMsgs[0] ?? block.events[0]?.content ?? "Conversation";
      const stripped = seed
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^(?:hey|hi|hello|please|can you|could you|tell me|check|okk|ok)\b[\s,:-]*/i, "")
        .trim();
      const rawTitle = (stripped || seed)
        .split(" ")
        .slice(0, 5)
        .join(" ")
        .replace(/[?!.,:;]+$/g, "")
        .slice(0, 52);
      const cleanTitle = rawTitle.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
      assignments.push({
        blockIndex: block.index,
        action: "create_new",
        newTitle: cleanTitle || "General Discussion",
        newKind: "topic",
        summaryUpdate: seed.replace(/\s+/g, " ").trim().slice(0, 160),
        secondaryTopicIds: [],
      });
    }
  }
  return { assignments, merges: [] };
}

/**
 * Run the daily (or on-demand) silent backend topic organizer.
 * Sorts unsorted chronological exchanges into up to 500 crisp, searchable topics,
 * indexes Axis 2 entities (`event_entities`), and uses `gemini-decision-2` + fast LLM when available.
 */
export async function runDailyTopicOrganization(
  store: NeevStore,
  opts: {
    runLlm?: FastLlmRunner;
    embeddings?: NeevEmbeddingEngine;
    decisionClient?: GeminiDecisionClient;
    /** When true (fast near-real-time filing), only file closed blocks older than 12m so active chats stay fluid. */
    onlyClosedBlocks?: boolean;
  } = {},
): Promise<TopicOrganizationSummary> {
  const unsorted = store.getUnsortedEvents(250);
  if (unsorted.length === 0) {
    const total = store.listTopics(MAX_ACTIVE_TOPICS).length;
    return {
      messagesSorted: 0,
      topicsCreated: 0,
      topicsMerged: 0,
      topicsArchived: 0,
      totalActiveTopics: total,
      notes: "All conversations are already organized into topics.",
    };
  }

  let blocks = groupEventsIntoBlocks(unsorted);
  if (opts.onlyClosedBlocks) {
    const cutoff = Date.now() - 12 * 60_000;
    blocks = blocks
      .filter((b) => (b.events[b.events.length - 1]?.createdAt ?? 0) <= cutoff)
      .map((b, i) => ({ ...b, index: i }));
    if (blocks.length === 0) {
      return {
        messagesSorted: 0,
        topicsCreated: 0,
        topicsMerged: 0,
        topicsArchived: 0,
        totalActiveTopics: store.listTopics(MAX_ACTIVE_TOPICS).length,
        notes: "No closed blocks ready for fast filing yet.",
      };
    }
  }
  for (const b of blocks) {
    indexEntitiesForBlock(store, b);
  }
  const candidates = await shortlistCandidateTopics(store, blocks, opts.embeddings, 25);
  const candidateIds = new Set(candidates.map((c) => c.id));

  // Fast $0-output Gemini Decision Model pre-match when configured (matches clear existing topics before LLM!)
  const decisionPreAssigned = new Map<number, string>();
  if (opts.decisionClient?.isReady() && candidates.length > 0 && blocks.length <= 12) {
    const topCands = candidates.filter((t) => t.kind !== "general").slice(0, 12);
    if (topCands.length > 0) {
      const criteria: Record<string, string> = {
        general: "Casual greeting, small talk, or quick acknowledgement",
        new_topic: "Clearly a brand-new subject or project not listed below",
      };
      for (const t of topCands) {
        criteria[t.id] = `${t.title}: ${(t.summary || "").slice(0, 90)}`;
      }
      const questions: Record<string, { type: "choice"; instructions: string; criteria: Record<string, string> }> = {};
      for (const b of blocks) {
        questions[`b_${b.index}`] = {
          type: "choice",
          instructions: `Classify conversation block: ${b.preview.slice(0, 320)}`,
          criteria,
        };
      }
      const decided = await opts.decisionClient
        .decide("Classify conversation blocks into existing topics, general, or new_topic.", questions)
        .catch(() => null);
      if (decided) {
        for (const b of blocks) {
          const ans = decided[`b_${b.index}`];
          if (ans && ans.confidence >= 0.72 && typeof ans.value === "string" && ans.value !== "new_topic") {
            decisionPreAssigned.set(b.index, ans.value);
          }
        }
      }
    }
  }

  const remainingForLlm = blocks.filter((b) => !decisionPreAssigned.has(b.index));
  const deferredBlocks = new Set<number>();
  let deferredReason: string | null = null;
  let plan: DailyTopicSortBatch = { assignments: [], merges: [] };
  if (remainingForLlm.length > 0) {
    const prompt = [
      "You are Neev's Conversation Topic Organizer. Silently file chronological chat blocks into clean, searchable Topics/Projects (max 500 total topics).",
      "",
      "RULES:",
      "- Output ONLY valid JSON matching the exact schema below.",
      "- If a block clearly belongs to one of the EXISTING TOPICS, use `attach_existing` with its `topicId` and optionally provide a concise updated 1–2 sentence `summaryUpdate`.",
      "- If a block is a genuinely new project, feature, or distinct subject, use `create_new` with a crisp 2–5 word Title Case `newTitle` (fix any typos from raw chat!), `newKind` (`project|topic|person|ops`), and a 1–2 sentence `summaryUpdate`.",
      "- If a block is purely greetings/chitchat/short reactions, use `general` (NEVER create a topic called 'Hi' or 'Hello').",
      "- If a block touches a second existing topic, include its ID in `secondaryTopicIds`.",
      "- If two EXISTING TOPICS are obvious duplicates of the same project, add them to `merges` (`sourceId` merged into `targetId`).",
      "",
      "EXISTING TOPICS (shortlist):",
      candidates.length > 0
        ? candidates.map((t) => `- [${t.id}] (${t.kind ?? "topic"}) "${t.title}" — ${t.summary || "(no summary)"}`).join("\n")
        : "(none yet)",
      "",
      "CONVERSATION BLOCKS TO SORT:",
      remainingForLlm.map((b) => `Block ${b.index} (events #${b.fromSeq}–#${b.toSeq}): ${b.preview}`).join("\n"),
      "",
      "OUTPUT JSON SCHEMA:",
      `{"assignments":[{"blockIndex":0,"action":"attach_existing|create_new|general","topicId":"top_...|null","newTitle":"...|null","newKind":"project|topic|person|ops","summaryUpdate":"...|null","secondaryTopicIds":[]}],"merges":[{"sourceId":"top_...","targetId":"top_...","reason":"..."}]}`,
    ].join("\n");

    const classified = await classifyStructured<DailyTopicSortBatch>({
      name: "daily_topic_organization",
      schema: DailyTopicSortSchema,
      prompt,
      runLlm: opts.runLlm,
      fallback: () => fallbackTopicSort(remainingForLlm, candidates),
    });

    if (opts.runLlm && !classified.ok) {
      // Defer-on-Failure: never stamp permanent typo-filled fallback titles when an LLM is configured.
      // Leave these messages unsorted (`topic_sorted = 0`) so the next pass or nightly Sleep files them cleanly.
      for (const b of remainingForLlm) {
        deferredBlocks.add(b.index);
      }
      deferredReason = classified.failureReason ?? "llm_unavailable";
      plan = { assignments: [], merges: [] };
    } else {
      plan = classified.data;
    }
  }

  for (const [blockIndex, choice] of decisionPreAssigned) {
    if (choice === "general") {
      plan.assignments.push({ blockIndex, action: "general", secondaryTopicIds: [] });
    } else if (candidateIds.has(choice)) {
      plan.assignments.push({ blockIndex, action: "attach_existing", topicId: choice, secondaryTopicIds: [] });
    }
  }
  const assignedBlocks = new Set<number>();
  const createdByTitle = new Map<string, TopicChapter>();

  let messagesSorted = 0;
  let topicsCreated = 0;
  let topicsMerged = 0;

  for (const a of plan.assignments) {
    const block = blocks[a.blockIndex];
    if (!block || assignedBlocks.has(block.index)) continue;
    assignedBlocks.add(block.index);

    const validSecondary = (a.secondaryTopicIds ?? []).filter((id) => candidateIds.has(id));

    if (a.action === "general") {
      const gen = ensureGeneralTopic(store);
      messagesSorted += store.assignEventsToTopic(block.fromSeq, block.toSeq, gen.id, validSecondary);
    } else if (a.action === "attach_existing" && a.topicId && candidateIds.has(a.topicId)) {
      messagesSorted += store.assignEventsToTopic(block.fromSeq, block.toSeq, a.topicId, validSecondary);
      if (a.summaryUpdate?.trim()) {
        store.updateTopic(a.topicId, { summary: a.summaryUpdate.trim() });
      }
    } else if (a.action === "create_new" && a.newTitle?.trim()) {
      const title = a.newTitle.trim();
      const key = title.toLowerCase();
      let topic = createdByTitle.get(key);
      if (!topic) {
        topic = store.createTopic({
          title,
          summary: a.summaryUpdate?.trim() || block.preview.slice(0, 180),
          kind: a.newKind ?? "topic",
        });
        createdByTitle.set(key, topic);
        topicsCreated += 1;
      }
      messagesSorted += store.assignEventsToTopic(block.fromSeq, block.toSeq, topic.id, validSecondary);
    } else {
      const gen = ensureGeneralTopic(store);
      messagesSorted += store.assignEventsToTopic(block.fromSeq, block.toSeq, gen.id, validSecondary);
    }
  }

  // Ensure any non-deferred block omitted by the LLM is still cleanly marked sorted (into General)
  for (const block of blocks) {
    if (!assignedBlocks.has(block.index) && !deferredBlocks.has(block.index)) {
      const gen = ensureGeneralTopic(store);
      messagesSorted += store.assignEventsToTopic(block.fromSeq, block.toSeq, gen.id);
    }
  }

  // Apply duplicate merges
  for (const m of plan.merges) {
    if (m.sourceId && m.targetId && m.sourceId !== m.targetId && store.mergeTopics(m.sourceId, m.targetId)) {
      topicsMerged += 1;
    }
  }

  // Enforce 500-topic cap gracefully: archive oldest 0–1 message stale topics if over cap
  let topicsArchived = 0;
  const activeAfter = store.listTopics(MAX_ACTIVE_TOPICS + 50);
  if (activeAfter.length > MAX_ACTIVE_TOPICS) {
    const excess = activeAfter.length - MAX_ACTIVE_TOPICS;
    const archivable = [...activeAfter]
      .filter((t) => t.kind !== "general")
      .sort((a, b) => a.eventCount - b.eventCount || a.lastEventAt - b.lastEventAt)
      .slice(0, excess);
    for (const t of archivable) {
      store.updateTopic(t.id, { archived: true });
      topicsArchived += 1;
    }
  }

  if (opts.embeddings) {
    await opts.embeddings.syncIndex(store).catch(() => {});
  }

  const totalActiveTopics = store.listTopics(MAX_ACTIVE_TOPICS).length;
  const parts: string[] = [];
  if (messagesSorted > 0) parts.push(`sorted ${messagesSorted} message(s)`);
  if (topicsCreated > 0) parts.push(`created ${topicsCreated} topic(s)`);
  if (topicsMerged > 0) parts.push(`merged ${topicsMerged} duplicate(s)`);
  if (topicsArchived > 0) parts.push(`archived ${topicsArchived} stale`);
  if (deferredBlocks.size > 0) {
    parts.push(`deferred ${deferredBlocks.size} block(s) (${deferredReason ?? "llm_unavailable"})`);
  }

  return {
    messagesSorted,
    topicsCreated,
    topicsMerged,
    topicsArchived,
    totalActiveTopics,
    notes: parts.length > 0 ? `Organized conversations: ${parts.join(", ")}.` : "Conversations organized.",
  };
}

// ─── Nightly Topic Hygiene Pass ───

const MESSY_TOPIC_PREFIX_RE =
  /^(?:can you|could you|please|hey|hi|hello|tell me|check|find|ask|show|go|i want|i need|what|why|how|still|okk|ok|looks|let me|next|write|make|give me|help me|do you|create a|search for)\b/i;

/**
 * Heuristic to spot legacy fallback/raw-prompt topic titles that deserve LLM cleanup
 * (e.g. "Find Best Wired Hestaste", "Ask Phylosophical Questions Try", long chat snippets).
 */
export function isMessyTopicTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (trimmed.length > 44) return true;
  const words = trimmed.split(/\s+/);
  if (words.length > 6) return true;
  if (MESSY_TOPIC_PREFIX_RE.test(trimmed)) return true;
  if (/[?,]|\.\.\./.test(trimmed)) return true;
  if (words.length >= 3 && trimmed === trimmed.toLowerCase()) return true;
  return false;
}

export interface TopicHygieneSummary {
  renamed: number;
  merged: number;
  skipped: boolean;
  notes: string;
}

/**
 * Nightly Topic Hygiene Pass (runs during Sleep consolidation):
 * Scans existing topics for typo-filled raw snippets or obvious duplicates and asks the
 * LLM to cleanly rename them into crisp 2–5 word Title Case titles or merge duplicates.
 */
export async function runTopicHygienePass(
  store: NeevStore,
  opts: {
    runLlm?: FastLlmRunner;
    embeddings?: NeevEmbeddingEngine;
    force?: boolean;
  } = {},
): Promise<TopicHygieneSummary> {
  if (!opts.runLlm) {
    return { renamed: 0, merged: 0, skipped: true, notes: "Skipped topic hygiene (no LLM runner)." };
  }

  const allActive = store.listTopics(MAX_ACTIVE_TOPICS).filter((t) => t.kind !== "general");
  if (allActive.length === 0) {
    return { renamed: 0, merged: 0, skipped: true, notes: "No topics to tidy." };
  }

  const messy = allActive.filter((t) => isMessyTopicTitle(t.title));
  const lastHygieneAt = Number(store.getKv("last_topic_hygiene_at") ?? "0") || 0;
  const dueForRoutineAudit = allActive.length >= 6 && Date.now() - lastHygieneAt >= 24 * 60 * 60_000;

  if (!opts.force && messy.length === 0 && !dueForRoutineAudit) {
    return { renamed: 0, merged: 0, skipped: true, notes: "All topic titles look clean." };
  }

  // Prioritize messy topics first, then fill up to 45 active topics so duplicates are spotted too
  const seen = new Set<string>();
  const shortlist: TopicChapter[] = [];
  for (const t of [...messy, ...allActive]) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    shortlist.push(t);
    if (shortlist.length >= 45) break;
  }

  const byId = new Map(shortlist.map((t) => [t.id, t]));
  const prompt = [
    "You are Neev's Nightly Topic Hygiene Editor. Clean up awkward, typo-filled, or raw-chat-snippet topic titles and merge obvious duplicate topics.",
    "",
    "STRICT RULES:",
    "- Output ONLY valid JSON matching the schema below.",
    "- Only put a topic in `renames` if its current title has typos, reads like a raw user prompt/question, or is unclear. Rewrite it to a crisp 2–5 word Title Case title (fix spelling mistakes!). Leave already-clean titles untouched.",
    "- Only put a pair in `merges` (`sourceId` merged into `targetId`) if two topics clearly represent the exact same project or subject. Prefer keeping the richer topic as `targetId`.",
    "- Return empty arrays if all topics are already clean and distinct.",
    "",
    "ACTIVE TOPICS:",
    shortlist
      .map(
        (t) =>
          `- [${t.id}] (${t.kind ?? "topic"}, ${t.eventCount} msgs${isMessyTopicTitle(t.title) ? ", NEEDS_CLEANUP" : ""}) "${t.title}" — ${(t.summary || "(no summary)").slice(0, 140)}`,
      )
      .join("\n"),
    "",
    "OUTPUT JSON SCHEMA:",
    `{"renames":[{"topicId":"top_...","newTitle":"Crisp Clean Title","newKind":"project|topic|person|ops","summaryUpdate":"Optional clean 1-sentence summary"}],"merges":[{"sourceId":"top_...","targetId":"top_...","reason":"..."}]}`,
  ].join("\n");

  const classified = await classifyStructured<TopicHygieneBatch>({
    name: "nightly_topic_hygiene",
    schema: TopicHygieneSchema,
    prompt,
    runLlm: opts.runLlm,
    fallback: () => ({ renames: [], merges: [] }),
  });

  if (!classified.ok) {
    return {
      renamed: 0,
      merged: 0,
      skipped: true,
      notes: `Topic hygiene deferred (${classified.failureReason ?? "llm_unavailable"}).`,
    };
  }

  let renamed = 0;
  let merged = 0;
  const mergedAway = new Set<string>();

  for (const r of classified.data.renames) {
    const existing = byId.get(r.topicId);
    if (!existing) continue;
    const cleanTitle = r.newTitle.trim();
    if (cleanTitle.length < 3 || cleanTitle === existing.title) continue;
    const updated = store.updateTopic(r.topicId, {
      title: cleanTitle,
      ...(r.newKind ? { kind: r.newKind } : {}),
      ...(r.summaryUpdate?.trim() ? { summary: r.summaryUpdate.trim() } : {}),
    });
    if (updated) renamed += 1;
  }

  for (const m of classified.data.merges) {
    if (
      !m.sourceId ||
      !m.targetId ||
      m.sourceId === m.targetId ||
      mergedAway.has(m.sourceId) ||
      mergedAway.has(m.targetId) ||
      !byId.has(m.sourceId) ||
      !byId.has(m.targetId)
    ) {
      continue;
    }
    if (store.mergeTopics(m.sourceId, m.targetId)) {
      mergedAway.add(m.sourceId);
      merged += 1;
    }
  }

  store.setKv("last_topic_hygiene_at", String(Date.now()));
  if ((renamed > 0 || merged > 0) && opts.embeddings) {
    await opts.embeddings.syncIndex(store).catch(() => {});
  }

  const parts: string[] = [];
  if (renamed > 0) parts.push(`renamed ${renamed} messy topic(s)`);
  if (merged > 0) parts.push(`merged ${merged} duplicate topic(s)`);
  return {
    renamed,
    merged,
    skipped: false,
    notes: parts.length > 0 ? `Topic hygiene: ${parts.join(", ")}.` : "Topic hygiene: all titles clean.",
  };
}
