import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import {
  classifyStructured,
  resetClassifierHealthSnapshot,
  SleepPersonalPassSchema,
} from "../src/memory/classifier.ts";
import { computeContextBudget, MAX_UNCOMPACTED_TURNS } from "../src/memory/compaction.ts";
import { addKnowHowEntry } from "../src/memory/knowhow.ts";
import { isNoisyPaste, runSmartSleepConsolidation } from "../src/memory/sleep.ts";
import {
  isMessyTopicTitle,
  runDailyTopicOrganization,
  runTopicHygienePass,
} from "../src/memory/topics.ts";

test("Self-healing classifier: handles null optional fields, overlong strings, trailing commas, wrapper objects & per-item array salvage", async () => {
  resetClassifierHealthSnapshot();

  // Reproduces exact real-world failure (`schema:lifecycle.1.reason`) + broken 3rd item + trailing comma + wrapper object
  const messyResponse = [
    "Here is the consolidation JSON:",
    "```json",
    `{
      "data": {
        "add": [
          { "content": "User wears UK 8 shoe size for running shoes.", "category": "PREFERENCE", "permanence": "Long", "entities": ["shoes", "UK 8"] },
          { "content": "x" }
        ],
        "supersede": [],
        "lifecycle": [
          { "id": "mem_1", "action": "reinforce", "reason": "${"Very detailed lifecycle explanation ".repeat(8)}" },
          { "id": "mem_2", "action": "promote", "nextPermanence": "long", "reason": null },
          { "id": "mem_bad", "action": "bogus_action_that_should_be_dropped" }
        ],
        "profileBullets": ["Prefers minimalist hardware aesthetics."],
        "companyBullets": [],
        "decisionBullets": [],
      }
    }`,
    "```",
  ].join("\n");

  const res = await classifyStructured({
    name: "daily_memory_personal",
    schema: SleepPersonalPassSchema,
    prompt: "consolidate",
    runLlm: async () => messyResponse,
    fallback: () => ({
      add: [],
      supersede: [],
      lifecycle: [],
      people: [],
      decisions: [],
      commitments: [],
      profileBullets: [],
      companyBullets: [],
      decisionBullets: [],
    }),
  });

  assert.equal(res.ok, true, "Self-healing parser must succeed without nuking the batch");
  assert.equal(res.via, "llm");
  assert.equal(res.data.add.length, 1, "Valid UK 8 shoe size fact must be preserved while 1-char junk item is dropped");
  assert.equal(res.data.add[0]!.category, "preference", "Case-insensitive enum normalization must work");
  assert.equal(res.data.add[0]!.permanence, "long");
  assert.equal(res.data.lifecycle.length, 2, "First 2 valid lifecycle items kept; 3rd invalid item dropped");
  assert.ok((res.data.lifecycle[0]!.reason?.length ?? 0) <= 160, "Overlong reason must be gracefully truncated");
  assert.equal(res.data.lifecycle[1]!.reason, undefined, "null optional reason must coerce cleanly to undefined");
  assert.equal(res.salvagedDropped, 2, "Should report 2 malformed items salvaged/dropped (1 in add, 1 in lifecycle)");
});

test("Self-healing classifier: error-guided retry sends exact validation issue & preserves >2400 char payloads", async () => {
  resetClassifierHealthSnapshot();
  const capturedPrompts: string[] = [];
  const bigPayload = JSON.stringify({
    error: "wrong top-level shape",
    filler: "a".repeat(3200),
  });

  const res = await classifyStructured({
    name: "retry_guidance_test",
    schema: z.object({ ok: z.boolean(), note: z.string() }),
    prompt: "return { ok, note }",
    runLlm: async (prompt) => {
      capturedPrompts.push(prompt);
      if (capturedPrompts.length === 1) return bigPayload;
      return JSON.stringify({ ok: true, note: "repaired" });
    },
    fallback: () => ({ ok: false, note: "fallback" }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.data.note, "repaired");
  assert.equal(capturedPrompts.length, 2);
  assert.match(capturedPrompts[1]!, /unexpected_keys/i, "Retry prompt must tell the LLM the exact validation failure");
  assert.ok(capturedPrompts[1]!.length > 3200, "Retry prompt must NOT truncate payloads at 2400 chars");
});

test("2-Pass Sleep Consolidation: fault isolation saves Pass A facts if Pass B fails, and logs honest failure when both fail", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-sleep-2pass-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Find me UK 8 running shoes under 5000 INR and remember I love minimalist smart hardware.",
    });

    // Scenario 1: Pass A succeeds, Pass B throws a timeout
    const runPartial = await runSmartSleepConsolidation(paths, store, {
      skipTopicHygiene: true,
      runLlm: async (prompt) => {
        if (prompt.includes("Personal Memory Curator (Pass A)")) {
          return JSON.stringify({
            add: [
              {
                content: "User wears UK 8 running shoes with a budget under 5,000 INR.",
                category: "preference",
                permanence: "long",
                entities: ["UK 8", "shoes"],
              },
            ],
            supersede: [],
            lifecycle: [],
            profileBullets: ["Interested in minimalist smart hardware."],
            companyBullets: [],
            decisionBullets: [],
          });
        }
        if (prompt.includes("Activity Graph & Trajectory Reflection Curator (Pass B)")) {
          throw new Error("Simulated Pass B 90s timeout");
        }
        return JSON.stringify({ assignments: [], merges: [] });
      },
    });

    assert.equal(runPartial.factsAdded, 1, "Pass A durable facts must be saved even when Pass B fails");
    assert.match(runPartial.notes, /learned 1 fact\(s\)/i);
    assert.match(runPartial.notes, /Pass B failed/i, "Sleep run notes must honestly disclose Pass B failure");
    assert.ok(
      store.listMemories().some((m) => /UK 8/.test(m.content)),
      "UK 8 fact must be persisted in SQLite",
    );

    // Scenario 2: Append a new turn and fail BOTH Pass A and Pass B — must record honest LLM failure note!
    store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Also remember I prefer morning meetings before 11 AM IST.",
    });
    const runBothFail = await runSmartSleepConsolidation(paths, store, {
      skipTopicHygiene: true,
      runLlm: async () => {
        throw new Error("CLI auth expired");
      },
    });
    assert.match(runBothFail.notes, /^LLM consolidation failed/i, "Full failure must be recorded honestly in sleep_runs.notes");
    assert.match(runBothFail.notes, /CLI auth expired/i);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Topic Organizer: defers cleanly on LLM failure (never stamps typo fallback titles) & Nightly Hygiene cleans messy titles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-topic-hygiene-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const rawDb = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;

    // 1. Defer-on-Failure during 15-min background filing
    const ev = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "find best wired hestaste for gaming under 3000 rs",
    });
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(Date.now() - 30 * 60_000, ev.id);

    const deferred = await runDailyTopicOrganization(store, {
      onlyClosedBlocks: true,
      runLlm: async () => {
        throw new Error("Transient network timeout");
      },
    });
    assert.equal(deferred.messagesSorted, 0, "Failed LLM run must NOT mark messages sorted");
    assert.equal(deferred.topicsCreated, 0, "Failed LLM run must NOT create ugly fallback topics");
    assert.equal(store.countUnsortedEvents(), 1, "Message must remain unsorted (topic_sorted = 0) for next pass");
    assert.match(deferred.notes, /deferred/i);

    // 2. Messy title heuristic & Nightly Topic Hygiene Pass
    assert.equal(isMessyTopicTitle("Find Best Wired Hestaste"), true);
    assert.equal(isMessyTopicTitle("Ask Phylosophical Questions Try"), true);
    assert.equal(isMessyTopicTitle("Vessel 750 Steel Bottle"), false);

    const messy1 = store.createTopic({
      title: "Find Best Wired Hestaste",
      summary: "Looking for wired headsets under 3000 INR.",
      kind: "topic",
    });
    const messy2 = store.createTopic({
      title: "Ask Phylosophical Questions Try",
      summary: "Deep philosophical questions discussion.",
      kind: "topic",
    });
    const dupHeadset = store.createTopic({
      title: "Wired Headphones Research",
      summary: "Duplicate thread about wired headphones.",
      kind: "topic",
    });

    const hygiene = await runTopicHygienePass(store, {
      runLlm: async () =>
        JSON.stringify({
          renames: [
            {
              topicId: messy1.id,
              newTitle: "Wired Headsets Research",
              newKind: "topic",
              summaryUpdate: "Comparing wired headsets under 3,000 INR.",
            },
            {
              topicId: messy2.id,
              newTitle: "Philosophical Discussions",
              newKind: "topic",
            },
          ],
          merges: [
            {
              sourceId: dupHeadset.id,
              targetId: messy1.id,
              reason: "Same wired headset shopping research",
            },
          ],
        }),
    });

    assert.equal(hygiene.skipped, false);
    assert.equal(hygiene.renamed, 2);
    assert.equal(hygiene.merged, 1);
    assert.equal(store.getTopic(messy1.id)?.title, "Wired Headsets Research");
    assert.equal(store.getTopic(messy2.id)?.title, "Philosophical Discussions");
    assert.equal(store.getTopic(dupHeadset.id), null, "Duplicate topic should be merged away");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Memory & Context Reliability: long personal messages preserved, paired assistant context, provenance, immutable guard, idempotent cursors & blind-spot compaction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-mem-reliable-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    // 1. isNoisyPaste keeps long personal bios (>320 chars) while blocking real pastes
    const longBio =
      "Hi, I am Sai Eshwar from Hyderabad. I did engineering and started at Capgemini as a full stack developer. " +
      "I spent about 2 years in Capgemini working on their work management tool for Airbus. After 2 years I felt too comfortable " +
      "and wanted harder engineering challenges, so I started building AI agents like ayati-v1 and Neev with custom memory and context management. " +
      "I took 2 years to try starting my own company and learn deeply about systems engineering and AI products.";
    assert.ok(longBio.length > 400, "Bio should exceed old 320-char cutoff");
    assert.equal(isNoisyPaste(longBio), false, "Long personal bio MUST NOT be rejected as noisy paste");
    assert.equal(isNoisyPaste("From: Recruiter <a@b.com>\nSubject: Hello\nPlease unsubscribe: click here"), true);
    assert.equal(isNoisyPaste("Error: boom\n    at foo (a.ts:1:1)\n    at bar (b.ts:2:2)\n    at baz (c.ts:3:3)"), true);
    assert.equal(isNoisyPaste("Check https://a.com https://b.com https://c.com"), true);

    // 2. Paired both-sides context, full long message, provenance, anti-hallucination & immutable guard
    const bioEvent = store.appendEvent({ origin: "interactive", role: "user", content: longBio });
    store.appendEvent({
      origin: "interactive",
      role: "assistant",
      content: "Got it — I've incorporated your Capgemini Airbus experience and FillDesk interview prep with Ben Asfaha.",
    });
    const ruleEvent = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Always keep my interview intro simple and clear because I am not a native speaker.",
    });

    let capturedPassAPrompt = "";
    let llmCallCount = 0;

    const run1 = await runSmartSleepConsolidation(paths, store, {
      skipTopicHygiene: true,
      runLlm: async (prompt) => {
        llmCallCount += 1;
        if (prompt.includes("Personal Memory Curator (Pass A)")) {
          capturedPassAPrompt = prompt;
          return JSON.stringify({
            add: [
              {
                // Valid bio fact — LLM tries to mark it immutable without explicit permanent keyword -> must downgrade to `long`!
                content: "Founder Sai Eshwar is from Hyderabad and worked 2 years at Capgemini on an Airbus work management tool.",
                category: "fact",
                permanence: "immutable",
                entities: ["Sai Eshwar", "Hyderabad", "Capgemini", "Airbus"],
                sourceSeq: bioEvent.seq,
              },
              {
                // Explicit permanent rule ("Always...") -> allowed to stay `immutable`!
                content: "Always keep interview introductions simple and clear because founder is not a native speaker.",
                category: "preference",
                permanence: "immutable",
                entities: ["interview"],
                sourceSeq: ruleEvent.seq,
              },
              {
                // Hallucinated fact with 0 overlap with the conversation -> must be rejected!
                content: "Founder owns a private yacht docked in Monaco harbor.",
                category: "fact",
                permanence: "long",
                entities: ["Monaco"],
              },
            ],
            supersede: [],
            lifecycle: [],
            profileBullets: [],
            companyBullets: [],
            decisionBullets: [],
          });
        }
        if (prompt.includes("Activity Graph & Trajectory Reflection Curator (Pass B)")) {
          return JSON.stringify({
            episodes: [
              {
                title: "FillDesk Interview Intro & Bio Prep",
                summary: "Crafted a concise introduction covering Capgemini Airbus work and AI agent projects.",
                entities: ["FillDesk", "Capgemini", "Airbus"],
              },
            ],
            edges: [{ src: "Ben Asfaha", relation: "associated_with", dst: "FillDesk" }],
            prospective: [],
            knowhowLessons: ["Keep interview intros crisp and conversational for non-native fluency."],
          });
        }
        return JSON.stringify({ assignments: [], merges: [] });
      },
    });

    // Verify full long bio + paired assistant context reached Pass A!
    assert.match(capturedPassAPrompt, /Airbus work management tool|work management tool for Airbus/i, "Full long bio must reach Pass A");
    assert.match(capturedPassAPrompt, /Ben Asfaha/, "Paired assistant reply context must reach Pass A");

    assert.equal(run1.factsAdded, 2, "2 grounded facts saved; 1 hallucinated yacht fact rejected");
    const mems = store.listMemories();
    const bioMem = mems.find((m) => /Capgemini/.test(m.content));
    const ruleMem = mems.find((m) => /native speaker/.test(m.content));
    assert.ok(bioMem, "Long bio fact must be saved");
    assert.equal(bioMem!.sourceEventId, bioEvent.id, "Memory must carry exact sourceEventId provenance");
    assert.ok(bioMem!.sourceQuote && bioMem!.sourceQuote.includes("Hyderabad"), "Memory must carry sourceQuote");
    assert.equal(bioMem!.permanence, "long", "Immutable guard must downgrade non-explicit immutable claim to long");
    assert.ok(ruleMem, "Explicit standing rule must be saved");
    assert.equal(ruleMem!.sourceEventId, ruleEvent.id);
    assert.equal(ruleMem!.permanence, "immutable", "Explicit 'Always...' rule may remain immutable");
    assert.equal(mems.some((m) => /Monaco|yacht/i.test(m.content)), false, "Hallucinated fact must be rejected");

    // 3. Idempotency: running Sleep a 2nd time on the same data must make 0 consolidation LLM calls & add 0 duplicates!
    const episodesBefore = store.listEpisodes(20).length;
    const callsBefore = llmCallCount;
    const run2 = await runSmartSleepConsolidation(paths, store, {
      skipTopicHygiene: true,
      runLlm: async () => {
        llmCallCount += 1;
        throw new Error("Should not call consolidation LLM when cursor is already caught up!");
      },
    });
    assert.equal(run2.factsAdded, 0);
    assert.equal(store.listEpisodes(20).length, episodesBefore, "Repeat Sleep must create 0 duplicate episodes");
    assert.equal(llmCallCount, callsBefore, "Repeat Sleep with caught-up cursor should make 0 wasted LLM calls");

    // 4. Near-duplicate know-how lesson dedupe
    const dupLesson = addKnowHowEntry(
      paths,
      "playbook",
      "Keep interview intros crisp and conversational for non-native speakers.",
      "sleep",
    );
    assert.equal(dupLesson.ok, true);
    if (dupLesson.ok) assert.equal(dupLesson.duplicate, true, "Near-duplicate rephrased lesson must be deduped");

    // 5. Working Context blind-spot fix: >= 48 raw turns triggers shouldCompact even on 1M model (<75% token budget)
    for (let i = 0; i < MAX_UNCOMPACTED_TURNS; i++) {
      store.appendEvent({
        origin: "interactive",
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Short turn #${i} discussing feature planning.`,
      });
    }
    const budget = computeContextBudget(store, paths, "gemini-4-neon-high", 8_000);
    assert.ok(budget.pct < 75, "Token pct should still be far below 75% on 1M model");
    assert.ok(budget.rawTurnsCount >= MAX_UNCOMPACTED_TURNS);
    assert.equal(budget.shouldCompact, true, "Blind-spot guard must trigger compaction once >= 48 uncompacted turns accumulate");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
