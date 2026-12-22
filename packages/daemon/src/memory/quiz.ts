/**
 * Neev Memory v6 — Nightly Real-Life Memory Quiz Engine (Phase 4).
 *
 * Automatically generates deterministic recall quiz questions from the user's OWN
 * confirmed memories, People cards, and Decisions (e.g. "What is my shoe size?" → "UK 8",
 * "Who is Ben Asfaha?" → "FillDesk"), evaluates them against the real hybrid retriever
 * (`recallForMessageHybrid(..., { touch: false })`), and records a live accuracy score.
 *
 * If accuracy drops below 75% (with >= 4 questions), callers can raise a Needs Me alert
 * so memory regressions are caught automatically before the agent forgets in live chat.
 */
import type { MemoryFact, MemoryQuizQuestionResult, MemoryQuizRun } from "@neev/core";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { recallForMessageHybrid } from "./recall.ts";

interface QuizPromptSpec {
  memoryId: string;
  kind: "memory" | "person" | "decision";
  question: string;
  expected: string;
  expectedTokens: string[];
}

const QUIZ_STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have",
  "founder", "user", "prefers", "prefer", "always", "never", "about", "into", "their", "your",
  "india", "building", "working", "using", "based", "actively", "currently",
]);

function significantTokens(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !QUIZ_STOP.has(w)),
    ),
  );
}

function buildQuestionForMemory(m: MemoryFact): QuizPromptSpec | null {
  // Structured (subject, key, value) -> crisp direct recall question
  if (m.key && m.value) {
    const humanKey = m.key.replace(/_/g, " ");
    const tokens = significantTokens(m.value);
    const valLow = m.value.toLowerCase().trim();
    const expectedTokens = tokens.length > 0 ? tokens.slice(0, 3) : valLow ? [valLow] : [];
    if (expectedTokens.length === 0) return null;
    return {
      memoryId: m.id,
      kind: "memory",
      question: `What is my ${humanKey}?`,
      expected: m.value,
      expectedTokens,
    };
  }

  // Fallback for unstructured confirmed memories: query using entities / anchor terms
  const anchorEntities = m.entities.filter((e) => e.trim().length >= 3).slice(0, 3);
  const contentToks = significantTokens(m.content);
  if (anchorEntities.length === 0 && contentToks.length < 3) return null;

  const querySubject = anchorEntities.length > 0 ? anchorEntities.join(" and ") : contentToks.slice(0, 3).join(" ");
  const expected = contentToks.slice(0, 4).join(" ");
  return {
    memoryId: m.id,
    kind: "memory",
    question: `What do you remember about ${querySubject}?`,
    expected: m.content.slice(0, 100),
    expectedTokens: significantTokens(expected).slice(0, 3),
  };
}

export async function runMemoryQuiz(
  store: NeevStore,
  paths: NeevPaths,
  opts: {
    embeddings?: NeevEmbeddingEngine;
    maxQuestions?: number;
    now?: number;
  } = {},
): Promise<MemoryQuizRun> {
  const now = opts.now ?? Date.now();
  const maxQ = Math.max(3, Math.min(20, opts.maxQuestions ?? 12));
  const specs: QuizPromptSpec[] = [];

  // 1. Confirmed active memories (structured keys first, then strong non-insight memories)
  const confirmed = store
    .listMemories({ limit: 80 })
    .filter((m) => m.reviewStatus !== "pending_inbox" && m.memoryType !== "insight");

  const structuredFirst = [
    ...confirmed.filter((m) => Boolean(m.key && m.value)),
    ...confirmed.filter((m) => !(m.key && m.value)),
  ];

  for (const m of structuredFirst) {
    if (specs.length >= Math.ceil(maxQ * 0.65)) break;
    const spec = buildQuestionForMemory(m);
    if (spec) specs.push(spec);
  }

  // 2. People / Org cards
  for (const p of store.listPeopleCards(10)) {
    if (specs.length >= Math.ceil(maxQ * 0.85)) break;
    const expectedText = [p.company, p.role, p.relationship, p.notes].filter(Boolean).join(" ").trim();
    const toks = significantTokens(expectedText);
    if (!p.name || toks.length === 0) continue;
    specs.push({
      memoryId: p.id,
      kind: "person",
      question: `Who is ${p.name}?`,
      expected: [p.role, p.company].filter(Boolean).join(" at ") || expectedText.slice(0, 80),
      expectedTokens: toks.slice(0, 2),
    });
  }

  // 3. Active Decisions
  for (const d of store.listDecisions({ status: "active", limit: 6 })) {
    if (specs.length >= maxQ) break;
    const toks = significantTokens(d.choice);
    if (toks.length === 0) continue;
    specs.push({
      memoryId: d.id,
      kind: "decision",
      question: `What did we decide about ${d.title}?`,
      expected: d.choice,
      expectedTokens: toks.slice(0, 2),
    });
  }

  const details: MemoryQuizQuestionResult[] = [];
  let passedCount = 0;

  for (const spec of specs) {
    const recalled = await recallForMessageHybrid(store, paths, opts.embeddings, spec.question, {
      now,
      touch: false, // NEVER inflate recall counts during self-testing!
      maxFacts: 6,
    });

    let passed = false;
    let matchedSummary: string | null = null;

    if (spec.kind === "memory") {
      const exactHit = recalled.facts.find((f) => f.id === spec.memoryId);
      if (exactHit) {
        passed = true;
        matchedSummary = exactHit.content.slice(0, 100);
      } else {
        const hay = recalled.facts.map((f) => `${f.content} ${f.value ?? ""}`).join(" ").toLowerCase();
        passed = spec.expectedTokens.length > 0 && spec.expectedTokens.every((t) => hay.includes(t));
        if (passed) matchedSummary = recalled.facts[0]?.content.slice(0, 100) ?? null;
      }
    } else if (spec.kind === "person") {
      const pHit = (recalled.people ?? []).find((p) => p.id === spec.memoryId);
      const hay = [
        ...(recalled.people ?? []).map((p) => `${p.name} ${p.role} ${p.company} ${p.notes}`),
        ...recalled.facts.map((f) => f.content),
      ]
        .join(" ")
        .toLowerCase();
      passed = Boolean(pHit) || spec.expectedTokens.some((t) => hay.includes(t));
      matchedSummary = pHit ? `${pHit.name} (${pHit.role || pHit.company})` : recalled.facts[0]?.content.slice(0, 100) ?? null;
    } else if (spec.kind === "decision") {
      const dHit = (recalled.decisions ?? []).find((d) => d.id === spec.memoryId);
      const hay = [
        ...(recalled.decisions ?? []).map((d) => `${d.title} ${d.choice} ${d.rationale}`),
        ...recalled.facts.map((f) => f.content),
      ]
        .join(" ")
        .toLowerCase();
      passed = Boolean(dHit) || spec.expectedTokens.every((t) => hay.includes(t));
      matchedSummary = dHit ? `${dHit.title}: ${dHit.choice}` : recalled.facts[0]?.content.slice(0, 100) ?? null;
    }

    if (passed) passedCount += 1;
    details.push({
      memoryId: spec.memoryId,
      kind: spec.kind,
      question: spec.question,
      expected: spec.expected,
      passed,
      matchedSummary,
    });
  }

  const totalQuestions = details.length;
  const scorePct = totalQuestions > 0 ? Math.round((passedCount / totalQuestions) * 100) : 100;
  return store.recordMemoryQuizRun({
    ranAt: now,
    totalQuestions,
    passedCount,
    scorePct,
    details,
  });
}
