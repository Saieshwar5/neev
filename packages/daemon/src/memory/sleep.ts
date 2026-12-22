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
import type { CuratedMemoryBudgetSnapshot, MemoryPermanence, SleepRunSummary } from "@neev/core";
import { invalidateFrozenSnapshots } from "../context.ts";
import { atomicWriteText, readOptionalText, readUserProfileText, writeUserProfileText, type NeevPaths } from "../paths.ts";
import { computeEffectiveMemoryStrength, type NeevStore } from "../store.ts";
import { commitBrainSnapshot } from "./brain-git.ts";
import {
  classifyStructured,
  SleepGraphPassSchema,
  SleepPersonalPassSchema,
  type FastLlmRunner,
  type SleepGraphPassResult,
  type SleepPersonalPassResult,
} from "./classifier.ts";
import { upsertMemorySmart } from "./contradiction.ts";
import type { GeminiDecisionClient, DecisionQuestion } from "./decision-model.ts";
import { addKnowHowEntry, renderKnowHowForPrompt } from "./knowhow.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { runDailyTopicOrganization, runTopicHygienePass } from "./topics.ts";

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
export function runSleepConsolidation(
  paths: NeevPaths,
  store: NeevStore,
  opts?: { fallbackReason?: string },
): SleepRunSummary {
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

  const notes = opts?.fallbackReason
    ? `LLM consolidation failed (${opts.fallbackReason}); fallback scanned ${recentEvents.length} turn(s)${
        pendingAdds.length > 0 ? `, added ${pendingAdds.length} fact(s)` : ""
      }${decayed > 0 ? `, archived ${decayed} stale` : ""}.`
    : pendingAdds.length > 0 || decayed > 0
      ? `Consolidated ${pendingAdds.length} high-trust fact(s) and archived ${decayed} stale short-term note(s).`
      : "No new durable founder facts found; memory is already clean and up to date.";

  const run = store.recordSleepRun({
    ranAt,
    turnsScanned: recentEvents.length,
    factsAdded: pendingAdds.length,
    factsDecayed: decayed,
    profileUpdated: pendingAdds.length > 0 || decayed > 0,
    notes,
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

const approxTok = (chars: number) => Math.ceil(chars / 4);

/**
 * Compute live Curated Memory token budget across USER.md + Role Context + MEMORY.md + LESSONS.md.
 */
export function computeCuratedMemoryBudget(
  paths: NeevPaths,
  store: NeevStore,
  capTokens = 8_000,
): CuratedMemoryBudgetSnapshot {
  const safeCap = Math.max(4_000, Math.min(16_000, capTokens));
  const active = store.listMemories({ includeArchived: false, limit: 400 });
  const archivedCount = store.countArchivedMemories();
  const byTier: Record<MemoryPermanence, number> = { immutable: 0, long: 0, medium: 0, short: 0 };
  for (const m of active) byTier[m.permanence] = (byTier[m.permanence] ?? 0) + 1;

  const userChars = readUserProfileText(paths, 24_000).length;
  const roleCtxChars = readOptionalText(paths.companyMdPath, 24_000).length;
  const memMdChars = readOptionalText(paths.memoryMdPath, 48_000).length;
  const lessonsChars = renderKnowHowForPrompt(paths, 24_000).length;
  const usedTokens = approxTok(userChars + roleCtxChars + memMdChars + lessonsChars);
  const pct = Math.min(100, Math.round((usedTokens / safeCap) * 100));

  return {
    usedTokens,
    capTokens: safeCap,
    pct,
    activeCount: active.length,
    archivedCount,
    byTier,
  };
}

/**
 * Apply Ebbinghaus exponential half-life decay + optional `gemini-decision-2` borderline triage
 * + strict Curated Memory size-cap pruning (soft-archives lowest-strength non-immutable memories
 * to searchable Cold Archive — never hard-deletes!).
 */
export async function applyEbbinghausDecayAndBudgetPruning(
  paths: NeevPaths,
  store: NeevStore,
  opts: {
    now?: number;
    mutatedIds?: Set<string>;
    capTokens?: number;
    decisionClient?: GeminiDecisionClient;
  } = {},
): Promise<{ decayed: number; prunedForBudget: number; promotedByDecision: number }> {
  const now = opts.now ?? Date.now();
  const mutated = opts.mutatedIds ?? new Set<string>();
  const capTokens = Math.max(4_000, Math.min(16_000, opts.capTokens ?? 8_000));
  const active = store.listMemories({ includeArchived: false, limit: 400 });

  let decayed = 0;
  let promotedByDecision = 0;
  const borderline: typeof active = [];

  for (const m of active) {
    if (mutated.has(m.id) || m.permanence === "immutable") continue;
    const eff = computeEffectiveMemoryStrength(m.permanence, m.strength ?? 0.78, m.lastUsedAt, now);
    const threshold = m.permanence === "long" ? 0.15 : 0.20;
    if (eff < threshold) {
      store.archiveMemory(m.id);
      mutated.add(m.id);
      decayed += 1;
    } else if (eff < 0.42 && borderline.length < 10) {
      borderline.push(m);
    }
  }

  // Optional $0-output Gemini Decision Model triage on borderline aging memories
  if (opts.decisionClient?.isReady() && borderline.length > 0) {
    const questions: Record<string, DecisionQuestion> = {};
    for (const m of borderline) {
      questions[m.id] = {
        type: "choice",
        instructions: `Lifecycle decision for aging ${m.permanence} memory (${m.category}, recalled ${m.recallCount ?? 0}x): "${m.content.slice(0, 180)}"`,
        criteria: {
          keep: "Still useful active context; keep as-is",
          promote: "Durable user preference/identity/core project rule; promote to longer tier",
          archive: "Temporary or likely stale; move to searchable Cold Archive",
        },
      };
    }
    const answers = await opts.decisionClient
      .decide(
        `Evaluate ${borderline.length} aging personal-agent memories for lifecycle management.`,
        questions,
      )
      .catch(() => null);
    if (answers) {
      for (const m of borderline) {
        const ans = answers[m.id];
        if (!ans || ans.confidence < 0.65 || mutated.has(m.id)) continue;
        if (ans.value === "archive") {
          store.archiveMemory(m.id);
          mutated.add(m.id);
          decayed += 1;
        } else if (ans.value === "promote") {
          store.updateMemory(m.id, { permanence: PROMOTE_NEXT[m.permanence], strength: 0.9 });
          mutated.add(m.id);
          promotedByDecision += 1;
        }
      }
    }
  }

  // Hard Curated Memory Budget Enforcement: keep MEMORY.md comfortably inside ~48% of total curated budget
  const memorySliceCharCap = Math.floor(capTokens * 4 * 0.48);
  const remaining = store.listMemories({ includeArchived: false, limit: 400 });
  const totalMemChars = remaining.reduce((sum, m) => sum + m.content.length + 28, 0);
  let prunedForBudget = 0;

  if (totalMemChars > memorySliceCharCap) {
    const prunable = remaining
      .filter((m) => m.permanence !== "immutable")
      .map((m) => ({
        m,
        eff: computeEffectiveMemoryStrength(m.permanence, m.strength ?? 0.78, m.lastUsedAt, now),
      }))
      .sort((a, b) => a.eff - b.eff);

    let currentChars = totalMemChars;
    for (const entry of prunable) {
      if (currentChars <= Math.floor(memorySliceCharCap * 0.9)) break;
      store.archiveMemory(entry.m.id);
      currentChars -= entry.m.content.length + 28;
      prunedForBudget += 1;
    }
  }

  return { decayed, prunedForBudget, promotedByDecision };
}

/**
 * Typesafe Classifier-Driven Daily Consolidation (Neev Memory v4).
 *
 * Combines:
 *   1. Silent 4-Axis Topic Organizer (with semantic topic-shift splitting)
 *   2. Zod-validated LLM synthesis (`add`, `supersede`, `lifecycle`, `episodes`, `knowhowLessons`)
 *   3. Ebbinghaus half-life decay across short (10d) / medium (45d) / long (180d) / immutable (∞)
 *   4. Optional `$0`-output `gemini-decision-2` triage on borderline aging memories
 *   5. Hard Curated Memory budget enforcement (default 8,000 tokens → Cold Archive pruning)
 */
export async function runSmartSleepConsolidation(
  paths: NeevPaths,
  store: NeevStore,
  opts: {
    runLlm?: FastLlmRunner;
    topicRunLlm?: FastLlmRunner;
    embeddings?: NeevEmbeddingEngine;
    decisionClient?: GeminiDecisionClient;
    memoryBudgetTokens?: number;
    skipTopicHygiene?: boolean;
  } = {},
): Promise<SleepRunSummary> {
  const topicSummary = await runDailyTopicOrganization(store, {
    runLlm: opts.topicRunLlm ?? opts.runLlm,
    embeddings: opts.embeddings,
    decisionClient: opts.decisionClient,
  }).catch(() => null);

  const hygieneSummary =
    opts.runLlm && !opts.skipTopicHygiene
      ? await runTopicHygienePass(store, {
          runLlm: opts.runLlm,
          embeddings: opts.embeddings,
        }).catch(() => null)
      : null;

  if (!opts.runLlm) {
    const run = runSleepConsolidation(paths, store);
    await applyEbbinghausDecayAndBudgetPruning(paths, store, {
      capTokens: opts.memoryBudgetTokens,
      decisionClient: opts.decisionClient,
    });
    syncMemoryMarkdown(paths, store);
    invalidateFrozenSnapshots();
    commitBrainSnapshot(paths, `sleep: ${run.notes.slice(0, 80)}`);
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

  // Sleep-Time Trajectory Reflection (Letta pattern): inspect recent done/failed tasks to distill procedural lessons!
  const recentTasks = store
    .listAgentTasks({ statuses: ["done", "failed"], limit: 15 })
    .filter((t) => (t.finishedAt ?? t.updatedAt) >= since)
    .slice(0, 10);

  const existing = store.listMemories({ includeArchived: false, limit: 120 });

  // Quiet-day fix: even when 0 new messages arrived, ALWAYS run Ebbinghaus decay + budget pruning + git snapshot!
  if (recentEvents.length === 0 && declined.length === 0 && recentTasks.length === 0) {
    const decayRes = await applyEbbinghausDecayAndBudgetPruning(paths, store, {
      now: ranAt,
      capTokens: opts.memoryBudgetTokens,
      decisionClient: opts.decisionClient,
    });
    const totalDecayed = decayRes.decayed + decayRes.prunedForBudget;
    const quietParts: string[] = [];
    if (hygieneSummary && (hygieneSummary.renamed > 0 || hygieneSummary.merged > 0)) {
      quietParts.push(
        `cleaned topics (${hygieneSummary.renamed} renamed${hygieneSummary.merged > 0 ? `, ${hygieneSummary.merged} merged` : ""})`,
      );
    }
    if (totalDecayed > 0) quietParts.push(`archived ${totalDecayed} stale memory item(s)`);
    if (decayRes.promotedByDecision > 0) quietParts.push(`promoted ${decayRes.promotedByDecision}`);

    const quietRun = store.recordSleepRun({
      ranAt,
      turnsScanned: 0,
      factsAdded: 0,
      factsDecayed: totalDecayed,
      profileUpdated: quietParts.length > 0,
      notes:
        quietParts.length > 0
          ? `Quiet-day maintenance: ${quietParts.join(", ")}.`
          : "Quiet-day check complete — all active memories are fresh.",
    });
    syncMemoryMarkdown(paths, store);
    invalidateFrozenSnapshots();
    commitBrainSnapshot(paths, `sleep: ${quietRun.notes.slice(0, 80)}`);
    if (opts.embeddings) {
      await opts.embeddings.syncIndex(store).catch(() => {});
    }
    return quietRun;
  }

  const existingBlock =
    existing.length > 0
      ? existing
          .map(
            (m) =>
              `- [${m.id}] (${m.category}/${m.permanence} · str=${Math.round((m.effectiveStrength ?? 0.78) * 100)}%) ${m.content}`,
          )
          .join("\n")
      : "(none)";

  const recentUserBlock =
    recentEvents.length > 0
      ? recentEvents.map((e) => `- ${e.content.replace(/\s+/g, " ").trim().slice(0, 260)}`).join("\n")
      : "(none)";

  const declinedBlock =
    declined.length > 0
      ? `\nDECLINED APPROVALS (boundaries):\n${declined.map((d) => `- Declined ${d.toolName}: ${d.summary}`).join("\n")}`
      : "";

  const recentTasksBlock =
    recentTasks.length > 0
      ? `\nRECENT TASK TRAJECTORIES (for episodes & workflow lessons):\n${recentTasks
          .map((t) => `- [${t.status}] ${t.title}: ${(t.error || t.resultSummary || "").replace(/\s+/g, " ").slice(0, 180)}`)
          .join("\n")}`
      : "";

  // ─── Pass A: Focused Personal & Durable Founder Memory ───
  const personalPrompt = [
    "You are Neev's Personal Memory Curator (Pass A). Distill clean, atomic, durable personal & founder memories from ONLY the high-trust signals below.",
    "",
    "STRICT RULES:",
    "- Output ONLY valid JSON matching the exact schema below (no markdown, no prose).",
    "- Extract durable facts that help a personal co-founder remember the user long-term: personal preferences (sizes, budgets, brands, devices, UI/style tastes), standing rules/constraints, active projects/ideas, key people, locations, and biographical details.",
    "- NEVER store greetings, pasted emails, temporary one-off chatter, or duplicate facts already listed under EXISTING MEMORIES.",
    "- If a new fact updates or contradicts an EXISTING memory, put its id in `supersede`.",
    "- Use `lifecycle` to `promote` repeatedly useful short/medium memories to longer permanence, `reinforce` active ones, or `archive` obsolete ones.",
    "- Keep each `reason` short (<120 chars). Omit optional fields instead of passing null.",
    "- Put concise 1-line user profile/style updates in `profileBullets`, current active project/domain focus in `companyBullets`, and major choices in `decisionBullets`.",
    "- Return empty arrays for any section with nothing genuinely new.",
    "",
    "EXISTING MEMORIES:",
    existingBlock,
    "",
    "RECENT USER MESSAGES (last 48h):",
    recentUserBlock,
    declinedBlock,
    "",
    "OUTPUT JSON SCHEMA:",
    `{"add":[{"content":"...","category":"preference|constraint|project|person|fact","permanence":"immutable|long|medium|short","entities":["..."]}],"supersede":[{"oldId":"mem_...","reason":"..."}],"lifecycle":[{"id":"mem_...","action":"reinforce|promote|archive","nextPermanence":"immutable|long|medium|short","reason":"..."}],"profileBullets":["..."],"companyBullets":["..."],"decisionBullets":["..."]}`,
  ]
    .filter(Boolean)
    .join("\n");

  const passA = await classifyStructured<SleepPersonalPassResult>({
    name: "daily_memory_personal",
    schema: SleepPersonalPassSchema,
    prompt: personalPrompt,
    runLlm: opts.runLlm,
    fallback: () => ({
      add: [],
      supersede: [],
      lifecycle: [],
      profileBullets: [],
      companyBullets: [],
      decisionBullets: [],
    }),
  });

  // ─── Pass B: Focused Episodes, Entity Graph, Prospective Triggers & Workflow Lessons ───
  const graphPrompt = [
    "You are Neev's Activity Graph & Trajectory Reflection Curator (Pass B). Distill concise work episodes, entity relationships, prospective future triggers, and reusable workflow lessons from the recent high-trust signals below.",
    "",
    "STRICT RULES:",
    "- Output ONLY valid JSON matching the exact schema below (no markdown, no prose).",
    "- `episodes`: Summarize 1–4 notable accomplishments, research sessions, or problem-solving threads from the last 48h.",
    "- `edges`: Extract crisp entity-relationship triplets (e.g. `{src:'Vessel 750', relation:'designed_in', dst:'Tvashter'}`).",
    "- `prospective`: If the user mentioned a conditional future reminder ('next time we talk about X, remind me Y'), capture it here.",
    "- `knowhowLessons`: From RECENT TASK TRAJECTORIES (especially failures, pitfalls, or tricky wins), distill 1-line reusable operational lessons.",
    "- Return empty arrays for any section with nothing genuinely new.",
    "",
    "RECENT USER MESSAGES (last 48h):",
    recentUserBlock,
    recentTasksBlock,
    "",
    "OUTPUT JSON SCHEMA:",
    `{"episodes":[{"title":"...","summary":"...","entities":["..."]}],"edges":[{"src":"...","relation":"...","dst":"..."}],"prospective":[{"triggerText":"...","actionNote":"...","expiresInDays":30}],"knowhowLessons":["..."]}`,
  ]
    .filter(Boolean)
    .join("\n");

  const passB = await classifyStructured<SleepGraphPassResult>({
    name: "daily_memory_graph",
    schema: SleepGraphPassSchema,
    prompt: graphPrompt,
    runLlm: opts.runLlm,
    fallback: () => ({
      episodes: [],
      edges: [],
      prospective: [],
      knowhowLessons: [],
    }),
  });

  // Fault isolation: only fall back to deterministic consolidation if BOTH passes failed!
  if (!passA.ok && !passB.ok) {
    const reasons = [
      passA.failureReason ? `Pass A: ${passA.failureReason}` : null,
      passB.failureReason ? `Pass B: ${passB.failureReason}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    const run = runSleepConsolidation(paths, store, {
      fallbackReason: reasons || "llm_unavailable",
    });
    await applyEbbinghausDecayAndBudgetPruning(paths, store, {
      now: ranAt,
      capTokens: opts.memoryBudgetTokens,
      decisionClient: opts.decisionClient,
    });
    syncMemoryMarkdown(paths, store);
    invalidateFrozenSnapshots();
    commitBrainSnapshot(paths, `sleep-fallback: ${run.notes.slice(0, 80)}`);
    if (opts.embeddings) {
      await opts.embeddings.syncIndex(store).catch(() => {});
    }
    return run;
  }

  const plan = {
    ...passA.data,
    ...passB.data,
  };
  const totalSalvagedDropped = (passA.salvagedDropped ?? 0) + (passB.salvagedDropped ?? 0);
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

  let edgesAdded = 0;
  for (const edge of plan.edges ?? []) {
    if (store.upsertEntityEdge({ srcEntity: edge.src, relation: edge.relation, dstEntity: edge.dst })) {
      edgesAdded += 1;
    }
  }

  let prospectiveAdded = 0;
  for (const pm of plan.prospective ?? []) {
    store.addProspectiveMemory({
      triggerText: pm.triggerText,
      actionNote: pm.actionNote,
      expiresAt: pm.expiresInDays ? ranAt + pm.expiresInDays * 24 * 60 * 60_000 : null,
    });
    prospectiveAdded += 1;
  }

  let docsUpdated = false;
  if (appendUniqueBullets(paths.profileMdPath, "## learned preferences & facts", plan.profileBullets, 4800)) {
    writeUserProfileText(paths, readOptionalText(paths.profileMdPath, 16_000));
    docsUpdated = true;
  }
  if (appendUniqueBullets(paths.companyMdPath, "## Active Focus", plan.companyBullets, 4800)) docsUpdated = true;
  if (appendUniqueBullets(paths.decisionsMdPath, "## Consolidated Decisions", plan.decisionBullets, 4800)) docsUpdated = true;
  for (const lesson of plan.knowhowLessons) {
    if (lesson.trim().length >= 8) {
      const targetBook = /\b(fail|error|pitfall|avoid|bug|broke|timeout|never)\b/i.test(lesson) ? "pitfalls" : "playbook";
      addKnowHowEntry(paths, targetBook, lesson.trim(), "sleep");
      docsUpdated = true;
    }
  }

  // Ebbinghaus half-life decay (short 10d / medium 45d / long 180d / immutable ∞)
  // + optional $0-output Decision Model triage + hard curated budget pruning
  const decayRes = await applyEbbinghausDecayAndBudgetPruning(paths, store, {
    now: ranAt,
    mutatedIds,
    capTokens: opts.memoryBudgetTokens,
    decisionClient: opts.decisionClient,
  });
  const decayed = decayRes.decayed + decayRes.prunedForBudget;
  promoted += decayRes.promotedByDecision;

  const notesParts: string[] = [];
  if (topicSummary && topicSummary.messagesSorted > 0) {
    notesParts.push(
      `sorted ${topicSummary.messagesSorted} msg(s)${topicSummary.topicsCreated > 0 ? ` (+${topicSummary.topicsCreated} topic)` : ""}${topicSummary.topicsMerged > 0 ? ` (${topicSummary.topicsMerged} merged)` : ""}`,
    );
  }
  if (hygieneSummary && (hygieneSummary.renamed > 0 || hygieneSummary.merged > 0)) {
    notesParts.push(
      `cleaned topics (${hygieneSummary.renamed} renamed${hygieneSummary.merged > 0 ? `, ${hygieneSummary.merged} merged` : ""})`,
    );
  }
  if (toAdd.length > 0) notesParts.push(`learned ${toAdd.length} fact(s)`);
  if (promoted > 0) notesParts.push(`promoted ${promoted}`);
  if (superseded > 0) notesParts.push(`updated ${superseded} outdated`);
  if (episodesAdded > 0) notesParts.push(`saved ${episodesAdded} episode(s)`);
  if (edgesAdded > 0) notesParts.push(`linked ${edgesAdded} graph edge(s)`);
  if (prospectiveAdded > 0) notesParts.push(`set ${prospectiveAdded} trigger(s)`);
  if (docsUpdated) notesParts.push("refreshed profile/playbook");
  if (decayed + archivedByClassifier > 0) {
    notesParts.push(
      `archived ${decayed + archivedByClassifier} stale${decayRes.prunedForBudget > 0 ? ` (${decayRes.prunedForBudget} budget-pruned)` : ""}`,
    );
  }
  if (!passA.ok) notesParts.push(`Pass A failed (${passA.failureReason ?? "error"})`);
  if (!passB.ok) notesParts.push(`Pass B failed (${passB.failureReason ?? "error"})`);
  if (totalSalvagedDropped > 0) notesParts.push(`salvaged (${totalSalvagedDropped} malformed item(s) skipped)`);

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
    await upsertMemorySmart(
      store,
      paths,
      { ...item, sleepRunId: run.id },
      { embeddings: opts.embeddings, decisionClient: opts.decisionClient },
    );
  }

  syncMemoryMarkdown(paths, store);
  invalidateFrozenSnapshots();
  commitBrainSnapshot(paths, `sleep: ${run.notes.slice(0, 80)}`);
  if (opts.embeddings) {
    await opts.embeddings.syncIndex(store).catch(() => {});
  }
  return run;
}
