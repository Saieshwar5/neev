/**
 * Neev Memory v6 — Instant Post-Turn Capture Engine (Phase 2).
 *
 * Runs asynchronously in the background right after a chat reply finishes (zero user latency):
 *   1. Fast $0 regex pre-filter checks for 5 high-value moments:
 *      - Corrections ("no, actually...", "not UK 8, it's UK 9", "I already told you")
 *      - Standing Rules ("always...", "never...", "from now on") -> proposed to Memory Inbox
 *      - Decisions ("let's go with...", "we decided...", "I'll pick...")
 *      - Commitments ("remind me...", "I'll reply by Friday", "waiting on...")
 *      - State Changes ("I got the job", "I moved to...", "no longer...", "preparing for...")
 *   2. Casual chatter costs $0 (zero LLM calls).
 *   3. When triggered, runs a tiny, fast, self-healing structured extraction so the VERY NEXT
 *      turn immediately sees the correction, decision, commitment, or updated Now Board!
 */
import type { TimelineEvent } from "@neev/core";
import { invalidateFrozenSnapshots } from "../context.ts";
import type { NeevPaths } from "../paths.ts";
import { detectPrivateMemory, type NeevStore } from "../store.ts";
import {
  classifyStructured,
  InstantCaptureSchema,
  type FastLlmRunner,
  type InstantCaptureResult,
} from "./classifier.ts";
import { upsertMemorySmart } from "./contradiction.ts";
import type { GeminiDecisionClient } from "./decision-model.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";
import { extractEntities, isNoisyPaste, syncMemoryMarkdown } from "./sleep.ts";

export type InstantCaptureSignal = "correction" | "rule" | "decision" | "commitment" | "state_change";

const CORRECTION_RE =
  /\b(no,\s*actually|actually\s+(?:my|it'?s|i\s+am|i\s+wear|i\s+prefer)|that'?s\s+wrong|you\s+got\s+it\s+wrong|i\s+(?:already\s+)?told\s+you|not\s+\S+,\s*it'?s|change\s+my|update\s+my|stop\s+doing|don'?t\s+call\s+me)\b/i;

const RULE_RE =
  /\b(always\s+\w+|never\s+\w+|rule:|from\s+now\s+on|don'?t\s+ever|do\s+not\s+ever|make\s+sure\s+you\s+always)\b/i;

const DECISION_RE =
  /\b(let'?s\s+go\s+with|we\s+decided|i\s+decided|i'?ll\s+pick|i\s+chose|finalized\s+on|going\s+with|let'?s\s+use\s+\S+\s+instead|decision:)\b/i;

const COMMITMENT_RE =
  /\b(remind\s+me|ask\s+me\s+every|i'?ll\s+(?:reply|send|email|call|finish|submit|follow\s+up)|i\s+will\s+(?:reply|send|email|call|finish|submit)|follow\s+up\s+with|waiting\s+on|by\s+(?:tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+week))\b/i;

const STATE_CHANGE_RE =
  /\b(i\s+got\s+the\s+job|i\s+moved\s+to|stopped\s+applying|no\s+longer\s+\w+|switched\s+to|starting\s+a\s+new|preparing\s+for\s+.*interview|interview\s+(?:is\s+)?scheduled|accepted\s+the\s+offer|paused\s+the\s+project)\b/i;

/** Fast $0 pre-filter — returns which high-value signals exist in the user's message (empty = skip LLM!). */
export function detectHighValueTurnSignals(userText: string): InstantCaptureSignal[] {
  const clean = userText.trim();
  if (clean.length < 10 || isNoisyPaste(clean)) return [];
  const signals: InstantCaptureSignal[] = [];
  if (CORRECTION_RE.test(clean)) signals.push("correction");
  if (RULE_RE.test(clean)) signals.push("rule");
  if (DECISION_RE.test(clean)) signals.push("decision");
  if (COMMITMENT_RE.test(clean)) signals.push("commitment");
  if (STATE_CHANGE_RE.test(clean)) signals.push("state_change");
  return signals;
}

export interface InstantCaptureOutcome {
  triggered: boolean;
  signals: InstantCaptureSignal[];
  memoriesSaved: number;
  rulesProposed: number;
  decisionsSaved: number;
  commitmentsSaved: number;
  peopleUpdated: number;
}

export async function runInstantTurnCapture(
  store: NeevStore,
  paths: NeevPaths,
  userEvent: TimelineEvent,
  assistantReply: string,
  opts: {
    runLlm?: FastLlmRunner;
    embeddings?: NeevEmbeddingEngine;
    decisionClient?: GeminiDecisionClient;
  } = {},
): Promise<InstantCaptureOutcome> {
  if (userEvent.offRecord) {
    return { triggered: false, signals: [], memoriesSaved: 0, rulesProposed: 0, decisionsSaved: 0, commitmentsSaved: 0, peopleUpdated: 0 };
  }
  const signals = detectHighValueTurnSignals(userEvent.content);
  if (signals.length === 0 || !opts.runLlm) {
    return { triggered: false, signals, memoriesSaved: 0, rulesProposed: 0, decisionsSaved: 0, commitmentsSaved: 0, peopleUpdated: 0 };
  }

  const recentMemories = store
    .listMemories({ limit: 25 })
    .map((m) => `- [${m.id}] (${m.memoryType ?? m.category}${m.subject && m.key ? ` ${m.subject}.${m.key}=${m.value}` : ""}) ${m.content.slice(0, 120)}`)
    .join("\n");

  const prompt = [
    `You are Neev's Instant Memory Capture Engine. The user's latest turn triggered signals: [${signals.join(", ")}].`,
    "Extract ONLY clear, immediate updates so the agent never repeats a mistake or forgets a decision/promise before tonight's Sleep.",
    "",
    "STRICT RULES:",
    "- Output ONLY valid JSON matching the schema below.",
    "- `facts`: corrections, preference updates, or state changes. Provide structured `subject`, `key`, `value`, `scope` whenever possible (e.g. subject:'user', key:'shoe_size', value:'UK 9', scope:'shopping') so old values are replaced deterministically.",
    "- Set `memoryType`: `rule` for always/never rules, `current_state` for temporary status (set `reviewInDays`, e.g. 14 or 30), `preference` for likes/style, `identity` for stable facts, `project` for active projects.",
    "- Set `isPrivate: true` for phone numbers, login emails, addresses, bank/GST info.",
    "- `decisions`: explicit choices made with their `rationale` and `alternatives`.",
    "- `commitments`: promises/follow-ups (`owner`: 'user' | 'agent' | 'waiting_on', optional `dueInDays`).",
    "- `people`: person/company cards mentioned with concrete context (role, company, openLoop).",
    "- Return empty arrays if nothing genuinely durable needs immediate capture.",
    "",
    "RECENT ACTIVE MEMORIES (for context):",
    recentMemories || "(none)",
    "",
    `USER MESSAGE (#${userEvent.seq}):`,
    userEvent.content.slice(0, 1_200),
    "",
    "ASSISTANT REPLY (context only):",
    assistantReply.replace(/<untrusted_data[^>]*>[\s\S]*?<\/untrusted_data>/gi, "").slice(0, 400),
    "",
    "OUTPUT JSON SCHEMA:",
    `{"facts":[{"content":"...","memoryType":"identity|preference|rule|current_state|project","permanence":"long|medium|short","subject":"user","key":"...","value":"...","scope":"...","isPrivate":false,"reviewInDays":30,"entities":["..."]}],"decisions":[{"title":"...","choice":"...","rationale":"...","alternatives":["..."],"revisitInDays":30,"entities":["..."]}],"commitments":[{"owner":"user|agent|waiting_on","title":"...","counterparty":"...","dueInDays":3}],"people":[{"name":"...","kind":"person|org","role":"...","company":"...","relationship":"...","status":"...","openLoop":"..."}]}`,
  ].join("\n");

  const classified = await classifyStructured<InstantCaptureResult>({
    name: "instant_turn_capture",
    schema: InstantCaptureSchema,
    prompt,
    runLlm: opts.runLlm,
    fallback: () => ({ facts: [], decisions: [], commitments: [], people: [] }),
  });

  if (!classified.ok) {
    return { triggered: true, signals, memoriesSaved: 0, rulesProposed: 0, decisionsSaved: 0, commitmentsSaved: 0, peopleUpdated: 0 };
  }

  const now = Date.now();
  let memoriesSaved = 0;
  let rulesProposed = 0;
  let decisionsSaved = 0;
  let commitmentsSaved = 0;
  let peopleUpdated = 0;

  for (const f of classified.data.facts) {
    const clean = f.content.replace(/\s+/g, " ").trim();
    if (clean.length < 8 || isNoisyPaste(clean)) continue;
    const isRule = f.memoryType === "rule";
    // Rule ownership: agent proposes rules into the Memory Inbox (`pending_inbox`) for 1-tap user confirmation!
    // User confirmation promotes them to `pinned` + `immutable`.
    const res = await upsertMemorySmart(
      store,
      paths,
      {
        content: clean,
        category: isRule ? "constraint" : f.memoryType === "identity" ? "fact" : f.memoryType,
        memoryType: f.memoryType,
        permanence: isRule ? "long" : f.permanence,
        subject: f.subject ?? null,
        key: f.key ?? null,
        value: f.value ?? null,
        scope: f.scope ?? null,
        trust: isRule ? "inferred" : "stated",
        isPrivate: Boolean(f.isPrivate) || detectPrivateMemory(clean),
        reviewAt: f.reviewInDays ? now + f.reviewInDays * 86_400_000 : f.memoryType === "current_state" ? now + 30 * 86_400_000 : null,
        reviewStatus: isRule ? "pending_inbox" : "confirmed",
        entities: f.entities.length > 0 ? f.entities : extractEntities(clean),
        sourceEventId: userEvent.id,
        sourceQuote: userEvent.content.replace(/\s+/g, " ").trim().slice(0, 180),
      },
      { embeddings: opts.embeddings, decisionClient: opts.decisionClient },
    );
    if (res.action !== "noop") {
      memoriesSaved += 1;
      if (isRule) rulesProposed += 1;
    }
  }

  for (const d of classified.data.decisions) {
    store.addDecisionRecord({
      title: d.title,
      choice: d.choice,
      rationale: d.rationale ?? "",
      alternatives: d.alternatives ?? [],
      revisitAt: d.revisitInDays ? now + d.revisitInDays * 86_400_000 : null,
      entities: d.entities.length > 0 ? d.entities : extractEntities(`${d.title} ${d.choice}`),
      sourceEventId: userEvent.id,
    });
    decisionsSaved += 1;
  }

  const RECURRING_COMMITMENT_RE = /\b(every\s+day|daily|every\s+morning|every\s+evening|every\s+week|weekly)\b/i;

  for (const c of classified.data.commitments) {
    let linkedScheduleId: string | null = null;
    if (RECURRING_COMMITMENT_RE.test(c.title) || RECURRING_COMMITMENT_RE.test(userEvent.content)) {
      const isWeekly = /\b(every\s+week|weekly)\b/i.test(`${c.title} ${userEvent.content}`);
      const existingSched = store
        .listSchedules()
        .find((s) => s.enabled && s.name.toLowerCase() === c.title.toLowerCase().slice(0, 80));
      if (existingSched) {
        linkedScheduleId = existingSched.id;
      } else {
        try {
          const sched = store.upsertSchedule({
            name: c.title.slice(0, 80),
            cronExpr: isWeekly ? "0 10 * * 1" : "0 10 * * *",
            prompt: `Follow up on recurring commitment: ${c.title}${c.counterparty ? ` (${c.counterparty})` : ""}. Check status and ask the user clearly if they want to decide, act, or close it.`,
            kind: "recurring",
            createdBy: "agent",
            stopCondition: "User decides or completes the commitment.",
            nextRunAt: now + (isWeekly ? 7 : 1) * 86_400_000,
          });
          linkedScheduleId = sched.id;
        } catch {
          // non-fatal if schedule table rejects
        }
      }
    }
    store.addCommitment({
      owner: c.owner,
      title: c.title,
      counterparty: c.counterparty ?? "",
      dueAt: c.dueInDays ? now + c.dueInDays * 86_400_000 : null,
      scheduleId: linkedScheduleId,
      sourceEventId: userEvent.id,
    });
    commitmentsSaved += 1;
  }

  for (const p of classified.data.people) {
    store.upsertPersonCard({
      name: p.name,
      kind: p.kind,
      role: p.role,
      company: p.company,
      relationship: p.relationship,
      status: p.status,
      openLoop: p.openLoop,
      sourceEventId: userEvent.id,
    });
    peopleUpdated += 1;
  }

  if (memoriesSaved > 0 || decisionsSaved > 0 || commitmentsSaved > 0 || peopleUpdated > 0) {
    if (memoriesSaved > 0) syncMemoryMarkdown(paths, store);
    invalidateFrozenSnapshots();
  }

  return { triggered: true, signals, memoriesSaved, rulesProposed, decisionsSaved, commitmentsSaved, peopleUpdated };
}
