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
import { runSmartSleepConsolidation } from "../src/memory/sleep.ts";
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

    // Scenario 2: Both Pass A and Pass B fail — must record honest LLM failure note (never hide it!)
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
