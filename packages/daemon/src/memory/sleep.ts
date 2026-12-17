/**
 * High-Trust-Only Nightly Sleep Consolidation Engine (Patterns #6 & #7).
 *
 * Reads ONLY high-trust founder sources:
 *   1. Founder's own non-off-record `user` and `steer` messages
 *   2. Declined approval cards & undone actions (strongest preference signal!)
 * NEVER reads raw web page text or external tool outputs, making user profile
 * and long-term memory immune to prompt-injection poisoning.
 */
import type { MemoryPermanence, SleepRunSummary } from "@neev/core";
import { atomicWriteText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";

const EXPLICIT_MEMORY_RE =
  /\b(remember|always|never|i prefer|my name is|call me|we are building|our company|our price|our supplier|constraint|rule:)\b/i;

const IMMUTABLE_RE = /\b(my name is|call me|never|always|legal|gstin|bank|constraint)\b/i;

function extractEntities(text: string): string[] {
  const found = new Set<string>();
  const wikis = text.matchAll(/\[\[([^\]]+)\]\]/g);
  for (const m of wikis) {
    if (m[1]) found.add(m[1].trim());
  }
  // Extract capitalized proper-noun phrases (e.g., "Rajkot Steel", "Shopify", "Neev")
  const caps = text.matchAll(/\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/g);
  const skip = new Set(["The", "This", "That", "When", "What", "Where", "Please", "Remember", "Always", "Never"]);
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
    "# Long-Term Memory (Compiled by Neev Sleep Consolidation)",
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
      sections.push(`- ${m.content}${links}`);
    }
    sections.push("");
  }

  atomicWriteText(paths.memoryMdPath, sections.join("\n"));
}

export function runSleepConsolidation(paths: NeevPaths, store: NeevStore): SleepRunSummary {
  const ranAt = Date.now();
  const since = ranAt - 24 * 60 * 60_000;

  // 1. High-trust founder turns ONLY (never external tool output, never off-record!)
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
    if (text.length < 16 || !EXPLICIT_MEMORY_RE.test(text)) continue;
    const candidate = `Founder stated: ${text.slice(0, 220)}`;
    if (existingNorm.has(candidate.toLowerCase())) continue;
    existingNorm.add(candidate.toLowerCase());
    pendingAdds.push({
      content: candidate,
      category: ev.role === "steer" ? "correction" : "founder_fact",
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
      category: "boundary",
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
    profileUpdated: pendingAdds.length > 0,
    notes:
      pendingAdds.length > 0
        ? `Consolidated ${pendingAdds.length} high-trust fact(s) from ${recentEvents.length} founder turn(s); soft-decayed ${decayed}.`
        : `Scanned ${recentEvents.length} founder turn(s); memory already up to date (decayed ${decayed}).`,
  });

  for (const item of pendingAdds) {
    store.addMemory({ ...item, sleepRunId: run.id });
  }

  syncMemoryMarkdown(paths, store);
  return run;
}
