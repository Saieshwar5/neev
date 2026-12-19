/**
 * High-Trust-Only Sleep Consolidation Engine (Neev Memory v2).
 *
 * Reads ONLY high-trust founder sources:
 *   1. Founder's own non-off-record `user` and `steer` messages (filtered against pasted emails/dumps)
 *   2. Declined approval cards & undone actions (strongest preference signal!)
 *   3. Completed task titles & concise outcomes (for episodic summaries)
 * NEVER reads raw web page text or untrusted external tool outputs, making user profile
 * and long-term memory immune to prompt-injection poisoning.
 */
import type { MemoryPermanence, SleepRunSummary } from "@neev/core";
import { atomicWriteText, readOptionalText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import {
  classifyStructured,
  DailyConsolidationBatchSchema,
  type DailyConsolidationBatch,
  type FastLlmRunner,
} from "./classifier.ts";
import { addKnowHowEntry } from "./knowhow.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { runDailyTopicOrganization } from "./topics.ts";

const EXPLICIT_MEMORY_RE =
  /\b(remember|always|never|i prefer|my name is|call me|we are building|our company|our price|our supplier|constraint|rule:)\b/i;

const IMMUTABLE_RE = /\b(my name is|call me|never|always|legal|gstin|bank|constraint)\b/i;

// Filter out pasted emails, web scrapes, stack traces, or long raw dumps so they never pollute memory.
export function isNoisyPaste(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 320) return true;
  if (/^(summarize this email|draft a .*reply to this email|from:\s.+subject:)/i.test(trimmed)) return true;
  if (/\b(unsubscribe:|linkedin corporation|view in browser|privacy policy|notifications-noreply@)/i.test(trimmed)) {
    return true;
  }
  const urlCount = (trimmed.match(/https?:\/\/\S+/g) ?? []).length;
  if (urlCount >= 2) return true;
  return false;
}

export function extractEntities(text: string): string[] {
  const found = new Set<string>();
  const wikis = text.matchAll(/\[\[([^\]]+)\]\]/g);
  for (const m of wikis) {
    if (m[1]) found.add(m[1].trim());
  }
  // Extract capitalized proper-noun phrases (e.g., "Rajkot Steel", "Shopify", "Neev")
  const caps = text.matchAll(/\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/g);
  const skip = new Set(["The", "This", "That", "When", "What", "Where", "Please", "Remember", "Always", "Never", "Founder"]);
  for (const m of caps) {
    const word = m[1]!;
    if (!skip.has(word) && found.size < 6) found.add(word);
  }
  return [...found];
}

export function syncMemoryMarkdown(paths: NeevPaths, store: NeevStore): void {
  const active = store.listMemories({ includeArchived: false, limit: 120 });
  const grouped = new Map<string, typeof active>();
  for (const m of active) {
    const list = grouped.get(m.permanence) ?? [];
    list.push(m);
    grouped.set(m.permanence, list);
  }

  const sections: string[] = [
    "# Long-Term Memory (Compiled by Neev Memory v2)",
    "",
    `_Last updated: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · ${active.length} active memories_`,
    "",
  ];

  const order: { key: MemoryPermanence; title: string }[] = [
    { key: "immutable", title: "Immutable Truths (∞)" },
    { key: "long", title: "Long-Term Company & Founder Facts" },
    { key: "medium", title: "Medium-Term Working Context" },
    { key: "short", title: "Short-Term Active Notes" },
  ];

  for (const { key, title } of order) {
    const list = grouped.get(key) ?? [];
    if (list.length === 0) continue;
    sections.push(`## ${title}`);
    for (const m of list) {
      const links = m.entities.length ? ` ${m.entities.map((e) => `[[${e}]]`).join(" ")}` : "";
      sections.push(`- [${m.category}] ${m.content}${links}`);
    }
    sections.push("");
  }

  atomicWriteText(paths.memoryMdPath, sections.join("\n"));
}

/** Deterministic, synchronous consolidation (used offline, in tests, and as LLM fallback). */
export function runSleepConsolidation(paths: NeevPaths, store: NeevStore): SleepRunSummary {
  const ranAt = Date.now();
  const since = ranAt - 24 * 60 * 60_000;

  // 1. High-trust founder turns ONLY (never external tool output, never off-record, never raw pasted emails!)
  const recentEvents = store
    .listEvents({ limit: 250 })
    .filter((e) => !e.offRecord && e.createdAt >= since && (e.role === "user" || e.role === "steer"));

  const existing = store.listMemories({ includeArchived: false, limit: 200 });
  const existingNorm = new Set(existing.map((m) => m.content.toLowerCase().trim()));

  const pendingAdds: {
    content: string;
    category: string;
    permanence: MemoryPermanence;
    entities: string[];
    sourceEventId: string | null;
    sourceQuote: string;
  }[] = [];

  for (const ev of recentEvents) {
    const text = ev.content.replace(/\s+/g, " ").trim();
    if (text.length < 16 || isNoisyPaste(text) || !EXPLICIT_MEMORY_RE.test(text)) continue;
    const candidate = `Founder stated: ${text.slice(0, 220)}`;
    if (existingNorm.has(candidate.toLowerCase())) continue;
    existingNorm.add(candidate.toLowerCase());
    pendingAdds.push({
      content: candidate,
      category: ev.role === "steer" ? "preference" : "fact",
      permanence: IMMUTABLE_RE.test(text) ? "immutable" : "long",
      entities: extractEntities(text),
      sourceEventId: ev.id,
      sourceQuote: text.slice(0, 180),
    });
  }

  // 2. High-trust declined approvals become standing boundary preferences
  const declined = store
    .listApprovals({ status: "declined", limit: 20 })
    .filter((a) => (a.decidedAt ?? a.createdAt) >= since);

  for (const d of declined) {
    const candidate = `Founder declined ${d.toolName} (${d.actionKind}): "${d.summary}"`;
    if (existingNorm.has(candidate.toLowerCase())) continue;
    existingNorm.add(candidate.toLowerCase());
    pendingAdds.push({
      content: candidate,
      category: "constraint",
      permanence: "long",
      entities: [d.toolName],
      sourceEventId: null,
      sourceQuote: d.summary,
    });
  }

  // 3. Soft-decay stale `short` memories older than 14 days into Cold Archive
  const fourteenDaysAgo = ranAt - 14 * 24 * 60 * 60_000;
  let decayed = 0;
  for (const m of existing) {
    if (m.permanence === "short" && m.lastUsedAt < fourteenDaysAgo) {
      store.archiveMemory(m.id);
      decayed += 1;
    }
  }

  const run = store.recordSleepRun({
    ranAt,
    turnsScanned: recentEvents.length,
    factsAdded: pendingAdds.length,
    factsDecayed: decayed,
    profileUpdated: pendingAdds.length > 0 || decayed > 0,
    notes:
      pendingAdds.length > 0 || decayed > 0
        ? `Consolidated ${pendingAdds.length} high-trust fact(s) and archived ${decayed} stale short-term note(s).`
        : "No new durable founder facts found; memory is already clean and up to date.",
  });

  for (const item of pendingAdds) {
    store.addMemory({ ...item, sleepRunId: run.id });
  }

  syncMemoryMarkdown(paths, store);
  return run;
}

function appendUniqueBullets(filePath: string, heading: string, bullets: string[], maxChars = 2800): boolean {
  const clean = bullets.map((b) => b.replace(/\s+/g, " ").trim()).filter((b) => b.length >= 8 && !isNoisyPaste(b));
  if (clean.length === 0) return false;
  const existing = readOptionalText(filePath, 16_000).trim();
  const existingLower = existing.toLowerCase();
  const fresh = clean.filter((b) => !existingLower.includes(b.toLowerCase().slice(0, 48)));
  if (fresh.length === 0) return false;

  const newBulletLines = fresh.map((b) => `- ${b}`);
  let lines = existing ? existing.split("\n") : [];
  let headingIdx = lines.findIndex((l) => l.trim().toLowerCase() === heading.trim().toLowerCase());

  if (headingIdx === -1) {
    if (lines.length > 0 && lines[lines.length - 1]!.trim() !== "") lines.push("");
    headingIdx = lines.length;
    lines.push(heading, ...newBulletLines);
  } else {
    // Insert right before the next `## ` section (or end of file) so sibling sections stay intact.
    let sectionEnd = lines.length;
    for (let i = headingIdx + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i]!.trim())) {
        sectionEnd = i;
        break;
      }
    }
    let insertAt = sectionEnd;
    while (insertAt > headingIdx + 1 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
    lines.splice(insertAt, 0, ...newBulletLines);
  }

  // Only trim the oldest bullets *under `heading`* if over budget — never touch founder-authored sections above it!
  while (lines.join("\n").length > maxChars) {
    let sectionEnd = lines.length;
    for (let i = headingIdx + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i]!.trim())) {
        sectionEnd = i;
        break;
      }
    }
    const bulletIndices: number[] = [];
    for (let i = headingIdx + 1; i < sectionEnd; i++) {
      if (lines[i]!.trim().startsWith("- ")) bulletIndices.push(i);
    }
    if (bulletIndices.length <= 2) break;
    lines.splice(bulletIndices[0]!, 1);
  }

  atomicWriteText(filePath, `${lines.join("\n").trimEnd()}\n`);
  return true;
}

const PROMOTE_NEXT: Record<MemoryPermanence, MemoryPermanence> = {
  short: "medium",
  medium: "long",
  long: "immutable",
  immutable: "immutable",
};

/**
 * Typesafe Classifier-Driven Daily Consolidation (Neev Memory v3).
 *
 * Uses `DailyConsolidationBatchSchema` (Zod-validated) in ONE batched fast-tier call to:
 *   1. Distill clean atomic facts (`preference`, `constraint`, `project`, `person`, `fact`)
 *   2. Resolve contradictions by superseding outdated memories
 *   3. Manage memory life (`reinforce`, `promote` short→medium→long→immutable, or `archive`)
 *   4. Save episodic summaries & implicit Know-How lessons
 *   5. Keep `PROFILE.md`, `COMPANY.md`, `DECISIONS.md` and `MEMORY.md` fresh and compact
 *   6. Re-index local semantic embeddings
 */
export async function runSmartSleepConsolidation(
  paths: NeevPaths,
  store: NeevStore,
  opts: { runLlm?: FastLlmRunner; embeddings?: NeevEmbeddingEngine } = {},
): Promise<SleepRunSummary> {
  const topicSummary = await runDailyTopicOrganization(store, {
    runLlm: opts.runLlm,
    embeddings: opts.embeddings,
  }).catch(() => null);

  if (!opts.runLlm) {
    const run = runSleepConsolidation(paths, store);
    if (opts.embeddings) {
      await opts.embeddings.syncIndex(store).catch(() => {});
    }
    return run;
  }

  const ranAt = Date.now();
  const since = ranAt - 48 * 60 * 60_000;

  const recentEvents = store
    .listEvents({ limit: 250 })
    .filter((e) => !e.offRecord && e.createdAt >= since && (e.role === "user" || e.role === "steer"))
    .filter((e) => e.content.trim().length >= 8 && !isNoisyPaste(e.content))
    .slice(0, 60);

  const declined = store
    .listApprovals({ status: "declined", limit: 15 })
    .filter((a) => (a.decidedAt ?? a.createdAt) >= since);

  const existing = store.listMemories({ includeArchived: false, limit: 120 });

  if (recentEvents.length === 0 && declined.length === 0) {
    return runSleepConsolidation(paths, store);
  }

  const prompt = [
    "You are Neev's Typesafe Daily Memory Consolidation Classifier. Distill clean, atomic, durable memories from ONLY the founder's own high-trust signals below.",
    "",
    "STRICT RULES:",
    "- Output ONLY valid JSON matching the exact schema below (no prose).",
    "- Extract ONLY durable preferences, standing constraints/rules, active projects, key people, or biographical facts.",
    "- NEVER store greetings, pasted emails, temporary chatter, or noisy quotes.",
    "- If a new fact updates or contradicts an EXISTING memory, put its id in `supersede`.",
    "- Use `lifecycle` to `promote` repeatedly useful short/medium facts to longer permanence, `reinforce` active ones, or `archive` obsolete ones.",
    "- Put concise 1-line founder identity updates in `profileBullets`, current project/company focus in `companyBullets`, major architectural/business choices in `decisionBullets`, and implicit workflow lessons/corrections in `knowhowLessons`.",
    "- Return empty arrays for any section with nothing genuinely new.",
    "",
    "EXISTING MEMORIES:",
    existing.length > 0
      ? existing.map((m) => `- [${m.id}] (${m.category}/${m.permanence}) ${m.content}`).join("\n")
      : "(none)",
    "",
    "RECENT FOUNDER MESSAGES (last 48h):",
    recentEvents.map((e) => `- ${e.content.replace(/\s+/g, " ").trim().slice(0, 260)}`).join("\n"),
    declined.length > 0
      ? `\nDECLINED APPROVALS (boundaries):\n${declined.map((d) => `- Declined ${d.toolName}: ${d.summary}`).join("\n")}`
      : "",
    "",
    "OUTPUT JSON SCHEMA:",
    `{"add":[{"content":"...","category":"preference|constraint|project|person|fact","permanence":"immutable|long|medium|short","entities":["..."]}],"supersede":[{"oldId":"mem_...","reason":"..."}],"lifecycle":[{"id":"mem_...","action":"reinforce|promote|archive","nextPermanence":"immutable|long|medium|short","reason":"..."}],"episodes":[{"title":"...","summary":"...","entities":["..."]}],"profileBullets":["..."],"companyBullets":["..."],"decisionBullets":["..."],"knowhowLessons":["..."]}`,
  ]
    .filter(Boolean)
    .join("\n");

  const classified = await classifyStructured<DailyConsolidationBatch>({
    name: "daily_memory_consolidation",
    schema: DailyConsolidationBatchSchema,
    prompt,
    runLlm: opts.runLlm,
    fallback: () => ({
      add: [],
      supersede: [],
      lifecycle: [],
      episodes: [],
      profileBullets: [],
      companyBullets: [],
      decisionBullets: [],
      knowhowLessons: [],
    }),
  });

  if (!classified.ok) {
    const run = runSleepConsolidation(paths, store);
    if (opts.embeddings) {
      await opts.embeddings.syncIndex(store).catch(() => {});
    }
    return run;
  }

  const plan = classified.data;
  const existingMap = new Map(existing.map((m) => [m.id, m]));
  const existingNorm = new Set(existing.map((m) => m.content.toLowerCase().trim()));
  const mutatedIds = new Set<string>();

  let superseded = 0;
  for (const s of plan.supersede) {
    if (s.oldId && existingMap.has(s.oldId) && !mutatedIds.has(s.oldId)) {
      store.supersedeMemory(s.oldId);
      mutatedIds.add(s.oldId);
      superseded += 1;
    }
  }

  let promoted = 0;
  let archivedByClassifier = 0;
  for (const lc of plan.lifecycle) {
    const target = existingMap.get(lc.id);
    if (!target || mutatedIds.has(target.id)) continue;
    if (lc.action === "archive") {
      store.archiveMemory(target.id);
      mutatedIds.add(target.id);
      archivedByClassifier += 1;
    } else if (lc.action === "reinforce") {
      store.touchMemories([target.id]);
      mutatedIds.add(target.id);
    } else if (lc.action === "promote") {
      const nextPerm = lc.nextPermanence ?? PROMOTE_NEXT[target.permanence];
      store.updateMemory(target.id, { permanence: nextPerm });
      mutatedIds.add(target.id);
      promoted += 1;
    }
  }

  const toAdd: {
    content: string;
    category: string;
    permanence: MemoryPermanence;
    entities: string[];
  }[] = [];

  for (const item of plan.add) {
    const content = item.content.replace(/\s+/g, " ").trim();
    if (content.length < 8 || isNoisyPaste(content)) continue;
    const key = content.toLowerCase();
    if (existingNorm.has(key)) continue;
    existingNorm.add(key);
    toAdd.push({
      content,
      category: item.category,
      permanence: item.permanence,
      entities: item.entities.length > 0 ? item.entities : extractEntities(content),
    });
  }

  let episodesAdded = 0;
  for (const ep of plan.episodes) {
    store.addEpisode({
      title: ep.title.trim(),
      summary: ep.summary.trim(),
      kind: "conversation",
      entities: ep.entities.length > 0 ? ep.entities : extractEntities(`${ep.title} ${ep.summary}`),
    });
    episodesAdded += 1;
  }

  let docsUpdated = false;
  if (appendUniqueBullets(paths.profileMdPath, "## learned preferences & facts", plan.profileBullets)) docsUpdated = true;
  if (appendUniqueBullets(paths.companyMdPath, "## Active Focus", plan.companyBullets)) docsUpdated = true;
  if (appendUniqueBullets(paths.decisionsMdPath, "## Consolidated Decisions", plan.decisionBullets)) docsUpdated = true;
  for (const lesson of plan.knowhowLessons) {
    if (lesson.trim().length >= 8) {
      addKnowHowEntry(paths, "rules", lesson.trim(), "sleep");
      docsUpdated = true;
    }
  }

  // Decay stale `short` memories older than 14 days (skip any promoted/reinforced/archived/superseded above!)
  const fourteenDaysAgo = ranAt - 14 * 24 * 60 * 60_000;
  let decayed = 0;
  for (const m of existing) {
    if (mutatedIds.has(m.id)) continue;
    if (m.permanence === "short" && m.lastUsedAt < fourteenDaysAgo) {
      store.archiveMemory(m.id);
      decayed += 1;
    }
  }

  const notesParts: string[] = [];
  if (topicSummary && topicSummary.messagesSorted > 0) {
    notesParts.push(
      `sorted ${topicSummary.messagesSorted} msg(s)${topicSummary.topicsCreated > 0 ? ` (+${topicSummary.topicsCreated} topic)` : ""}${topicSummary.topicsMerged > 0 ? ` (${topicSummary.topicsMerged} merged)` : ""}`,
    );
  }
  if (toAdd.length > 0) notesParts.push(`learned ${toAdd.length} fact(s)`);
  if (promoted > 0) notesParts.push(`promoted ${promoted}`);
  if (superseded > 0) notesParts.push(`updated ${superseded} outdated`);
  if (episodesAdded > 0) notesParts.push(`saved ${episodesAdded} episode(s)`);
  if (docsUpdated) notesParts.push("refreshed profile/know-how");
  if (decayed + archivedByClassifier > 0) notesParts.push(`archived ${decayed + archivedByClassifier} stale`);

  const run = store.recordSleepRun({
    ranAt,
    turnsScanned: recentEvents.length,
    factsAdded: toAdd.length,
    factsDecayed: decayed + superseded + archivedByClassifier,
    profileUpdated: notesParts.length > 0,
    notes:
      notesParts.length > 0
        ? `Daily consolidation: ${notesParts.join(", ")}.`
        : "Daily consolidation complete — memory is clean and up to date.",
  });

  for (const item of toAdd) {
    store.addMemory({ ...item, sleepRunId: run.id });
  }

  syncMemoryMarkdown(paths, store);
  if (opts.embeddings) {
    await opts.embeddings.syncIndex(store).catch(() => {});
  }
  return run;
}
