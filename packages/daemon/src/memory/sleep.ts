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
import { atomicWriteText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";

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

interface SmartConsolidationPlan {
  add?: {
    content?: string;
    category?: string;
    permanence?: string;
    entities?: string[];
  }[];
  supersede?: {
    oldId?: string;
    reason?: string;
  }[];
  episodes?: {
    title?: string;
    summary?: string;
    entities?: string[];
  }[];
}

function parseJsonPlan(raw: string): SmartConsolidationPlan | null {
  const stripped = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1)) as SmartConsolidationPlan;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

const VALID_CATEGORIES = new Set(["preference", "constraint", "project", "person", "fact"]);
const VALID_PERMANENCE = new Set<MemoryPermanence>(["immutable", "long", "medium", "short"]);

/**
 * Smart LLM-Assisted Sleep Consolidation.
 * Distills clean atomic facts, supersedes outdated memories, and records episodic summaries
 * from high-trust founder signals only. Falls back gracefully to deterministic consolidation.
 */
export async function runSmartSleepConsolidation(
  paths: NeevPaths,
  store: NeevStore,
  opts: { runLlm?: (prompt: string) => Promise<string> } = {},
): Promise<SleepRunSummary> {
  if (!opts.runLlm) {
    return runSleepConsolidation(paths, store);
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
    "You are Neev's Memory Consolidation Engine. Distill clean, atomic, durable memories from ONLY the founder's own messages below.",
    "",
    "STRICT RULES:",
    "- Output ONLY valid JSON matching the schema below (no markdown prose).",
    "- Extract ONLY durable preferences, standing constraints/rules, active projects, key people, or biographical facts about the founder.",
    "- NEVER store one-off greetings, pasted emails, temporary questions, or noisy quotes.",
    "- Write each memory as a crisp, self-contained 1-sentence fact (e.g., \"Prefers casual human replies with no internal task numbers.\").",
    "- If a new fact contradicts or updates an EXISTING memory, include the old memory's id in `supersede`.",
    "- Categories must be one of: preference, constraint, project, person, fact.",
    "- Permanence must be one of: immutable, long, medium, short.",
    "- Return empty arrays if nothing genuinely durable is worth adding.",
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
    `{"add":[{"content":"...","category":"preference|constraint|project|person|fact","permanence":"immutable|long|medium|short","entities":["..."]}],"supersede":[{"oldId":"mem_...","reason":"..."}],"episodes":[{"title":"...","summary":"...","entities":["..."]}]}`,
  ]
    .filter(Boolean)
    .join("\n");

  let plan: SmartConsolidationPlan | null = null;
  try {
    const raw = await opts.runLlm(prompt);
    plan = parseJsonPlan(raw);
  } catch {
    plan = null;
  }

  if (!plan) {
    return runSleepConsolidation(paths, store);
  }

  const existingIds = new Set(existing.map((m) => m.id));
  const existingNorm = new Set(existing.map((m) => m.content.toLowerCase().trim()));

  let superseded = 0;
  for (const s of plan.supersede ?? []) {
    if (s.oldId && existingIds.has(s.oldId)) {
      store.supersedeMemory(s.oldId);
      superseded += 1;
    }
  }

  const toAdd: {
    content: string;
    category: string;
    permanence: MemoryPermanence;
    entities: string[];
  }[] = [];

  for (const item of (plan.add ?? []).slice(0, 12)) {
    const content = (item.content ?? "").replace(/\s+/g, " ").trim();
    if (content.length < 10 || isNoisyPaste(content)) continue;
    const key = content.toLowerCase();
    if (existingNorm.has(key)) continue;
    existingNorm.add(key);
    const category = VALID_CATEGORIES.has(String(item.category ?? "")) ? String(item.category) : "fact";
    const permanence: MemoryPermanence = VALID_PERMANENCE.has(item.permanence as MemoryPermanence)
      ? (item.permanence as MemoryPermanence)
      : "long";
    const entities = Array.isArray(item.entities)
      ? item.entities.map((e) => String(e).trim()).filter(Boolean).slice(0, 6)
      : extractEntities(content);
    toAdd.push({ content, category, permanence, entities });
  }

  let episodesAdded = 0;
  for (const ep of (plan.episodes ?? []).slice(0, 5)) {
    const title = (ep.title ?? "").trim();
    const summary = (ep.summary ?? "").trim();
    if (title.length < 4 || summary.length < 12) continue;
    store.addEpisode({
      title,
      summary,
      kind: "conversation",
      entities: Array.isArray(ep.entities) ? ep.entities.map(String).slice(0, 6) : extractEntities(`${title} ${summary}`),
    });
    episodesAdded += 1;
  }

  // Decay stale `short` memories older than 14 days
  const fourteenDaysAgo = ranAt - 14 * 24 * 60 * 60_000;
  let decayed = 0;
  for (const m of existing) {
    if (m.permanence === "short" && m.lastUsedAt < fourteenDaysAgo) {
      store.archiveMemory(m.id);
      decayed += 1;
    }
  }

  const notesParts: string[] = [];
  if (toAdd.length > 0) notesParts.push(`learned ${toAdd.length} fact(s)`);
  if (superseded > 0) notesParts.push(`updated ${superseded} outdated fact(s)`);
  if (episodesAdded > 0) notesParts.push(`saved ${episodesAdded} episode(s)`);
  if (decayed > 0) notesParts.push(`archived ${decayed} stale note(s)`);

  const run = store.recordSleepRun({
    ranAt,
    turnsScanned: recentEvents.length,
    factsAdded: toAdd.length,
    factsDecayed: decayed + superseded,
    profileUpdated: notesParts.length > 0,
    notes:
      notesParts.length > 0
        ? `Smart consolidation: ${notesParts.join(", ")}.`
        : "Smart consolidation complete — memory is clean and up to date.",
  });

  for (const item of toAdd) {
    store.addMemory({ ...item, sleepRunId: run.id });
  }

  syncMemoryMarkdown(paths, store);
  return run;
}
