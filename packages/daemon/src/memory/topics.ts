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
  type DailyTopicSortBatch,
  type FastLlmRunner,
} from "./classifier.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";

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
      .map((e) => `${e.role === "user" ? "Founder" : "Agent"}: ${e.content.replace(/\s+/g, " ").trim().slice(0, 180)}`)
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
    }
    current.push(ev);
  }
  flush();
  return blocks;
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
      const cleanTitle = seed
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .slice(0, 6)
        .join(" ")
        .slice(0, 56);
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
 * Sorts unsorted chronological exchanges into up to 500 crisp, searchable topics.
 */
export async function runDailyTopicOrganization(
  store: NeevStore,
  opts: { runLlm?: FastLlmRunner; embeddings?: NeevEmbeddingEngine } = {},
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

  const blocks = groupEventsIntoBlocks(unsorted);
  const candidates = await shortlistCandidateTopics(store, blocks, opts.embeddings, 25);
  const candidateIds = new Set(candidates.map((c) => c.id));

  const prompt = [
    "You are Neev's Daily Conversation Topic Organizer. Silently file today's chronological chat blocks into clean, searchable Topics/Projects (max 500 total topics).",
    "",
    "RULES:",
    "- Output ONLY valid JSON matching the exact schema below.",
    "- If a block clearly belongs to one of the EXISTING TOPICS, use `attach_existing` with its `topicId` and optionally provide a concise updated 1–2 sentence `summaryUpdate`.",
    "- If a block is a genuinely new project, feature, or distinct subject, use `create_new` with a crisp 3–6 word `newTitle`, `newKind` (`project|topic|person|ops`), and a 1–2 sentence `summaryUpdate`.",
    "- If a block is purely greetings/chitchat/short reactions, use `general` (NEVER create a topic called 'Hi' or 'Hello').",
    "- If a block touches a second existing topic, include its ID in `secondaryTopicIds`.",
    "- If two EXISTING TOPICS are obvious duplicates of the same project, add them to `merges` (`sourceId` merged into `targetId`).",
    "",
    "EXISTING TOPICS (shortlist):",
    candidates.length > 0
      ? candidates.map((t) => `- [${t.id}] (${t.kind ?? "topic"}) "${t.title}" — ${t.summary || "(no summary)"}`).join("\n")
      : "(none yet)",
    "",
    "TODAY'S CONVERSATION BLOCKS TO SORT:",
    blocks.map((b) => `Block ${b.index} (events #${b.fromSeq}–#${b.toSeq}): ${b.preview}`).join("\n"),
    "",
    "OUTPUT JSON SCHEMA:",
    `{"assignments":[{"blockIndex":0,"action":"attach_existing|create_new|general","topicId":"top_...|null","newTitle":"...|null","newKind":"project|topic|person|ops","summaryUpdate":"...|null","secondaryTopicIds":[]}],"merges":[{"sourceId":"top_...","targetId":"top_...","reason":"..."}]}`,
  ].join("\n");

  const classified = await classifyStructured<DailyTopicSortBatch>({
    name: "daily_topic_organization",
    schema: DailyTopicSortSchema,
    prompt,
    runLlm: opts.runLlm,
    fallback: () => fallbackTopicSort(blocks, candidates),
  });

  const plan = classified.data;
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

  // Ensure any block omitted by the LLM is still cleanly marked sorted (into General)
  for (const block of blocks) {
    if (!assignedBlocks.has(block.index)) {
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

  return {
    messagesSorted,
    topicsCreated,
    topicsMerged,
    topicsArchived,
    totalActiveTopics,
    notes: parts.length > 0 ? `Organized conversations: ${parts.join(", ")}.` : "Conversations organized.",
  };
}
