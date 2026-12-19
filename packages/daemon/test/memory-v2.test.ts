import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { addKnowHowEntry } from "../src/memory/knowhow.ts";
import { computeContextBudget, runContextCompaction } from "../src/memory/compaction.ts";
import { NeevEmbeddingEngine } from "../src/memory/embeddings.ts";
import { isNoisyPaste, runSmartSleepConsolidation } from "../src/memory/sleep.ts";
import { recallForMessage, recallForMessageHybrid } from "../src/memory/recall.ts";
import { runDailyTopicOrganization } from "../src/memory/topics.ts";

test("Neev Memory v3: typesafe consolidation, lifecycle promotion, compaction checkpoints, verbatim history & hybrid vectors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-mem-v3-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);

    // 1. Noise filter rejects pasted emails & long raw dumps
    assert.equal(isNoisyPaste("Summarize this email cleanly: From: LinkedIn <notifications-noreply@linkedin.com> Subject: New message"), true);
    assert.equal(isNoisyPaste("Always reply casually without mentioning internal task numbers."), false);

    // Seed an outdated memory + a short memory to promote + raw chat turns
    const oldMem = store.addMemory({
      content: "Agent name is Kiran",
      category: "fact",
      permanence: "long",
      entities: ["Kiran"],
    });
    const shortMem = store.addMemory({
      content: "Testing local Parakeet TDT v3 voice dictation",
      category: "project",
      permanence: "short",
      entities: ["Parakeet"],
    });
    store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Summarize this email: From: LinkedIn <notifications-noreply@linkedin.com> Subject: Always check this",
    });
    store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Call the agent tony and always keep replies casual without mentioning task numbers.",
    });

    // 2. Typesafe Classifier-Driven Daily Consolidation (supersede + promote + living PROFILE/COMPANY/DECISIONS)
    const run = await runSmartSleepConsolidation(paths, store, {
      embeddings,
      runLlm: async () =>
        JSON.stringify({
          add: [
            {
              content: "Founder renamed the agent to tony.",
              category: "fact",
              permanence: "immutable",
              entities: ["tony"],
            },
            {
              content: "Prefers casual human replies with no internal task numbers.",
              category: "preference",
              permanence: "immutable",
              entities: ["chat", "Neev"],
            },
          ],
          supersede: [{ oldId: oldMem.id, reason: "Renamed from Kiran to tony" }],
          lifecycle: [{ id: shortMem.id, action: "promote", nextPermanence: "long", reason: "Core voice stack" }],
          episodes: [
            {
              title: "Built Vessel 750 steel bottle CAD",
              summary: "Designed Vessel 750 steel bottle STL in Tvashter and previewed it in Right Browser.",
              entities: ["Vessel 750", "Tvashter", "steel bottle"],
            },
          ],
          profileBullets: ["Solo founder in Bengaluru building Neev."],
          companyBullets: ["Shipping provider-agnostic memory & local voice in Neev."],
          decisionBullets: ["Use local Parakeet TDT v3 for voice instead of laptop voxtype."],
          knowhowLessons: ["Keep chat replies casual with zero internal task numbers."],
        }),
    });

    assert.equal(run.factsAdded, 2);
    const active = store.listMemories();
    assert.equal(active.some((m) => m.id === oldMem.id), false, "outdated memory should be superseded");
    assert.equal(store.getMemory(shortMem.id)?.permanence, "long", "short memory should be promoted to long");
    assert.match(readFileSync(paths.memoryMdPath, "utf8"), /Prefers casual human replies/);
    assert.match(readFileSync(paths.profileMdPath, "utf8"), /Solo founder in Bengaluru/);
    assert.match(readFileSync(paths.companyMdPath, "utf8"), /provider-agnostic memory/);
    assert.match(readFileSync(paths.decisionsMdPath, "utf8"), /Parakeet TDT v3/);

    // 3. Know-how entry & hybrid recall (FTS5 + local vector cosine similarity)
    addKnowHowEntry(paths, "rules", "Keep steel bottle CAD exports inside ~/neev/workspace/products/", "founder");
    assert.equal(store.countEmbeddings() >= 3, true, "embeddings should be synced into SQLite");

    const greetRecall = recallForMessage(store, paths, "hi");
    assert.equal(greetRecall.facts.length, 0);

    const hybridBottle = await recallForMessageHybrid(store, paths, embeddings, "Can you reopen my steel bottle design from Tvashter?");
    assert.equal(hybridBottle.episodes.length, 1);
    assert.match(hybridBottle.episodes[0]!.title, /Vessel 750/);
    assert.equal(hybridBottle.knowhow.length, 1);

    // 4. Context-Length Budgeting & Engineered 6-Section Compaction + Verbatim History Search
    for (let i = 1; i <= 10; i++) {
      store.appendEvent({
        origin: "interactive",
        role: i % 2 === 1 ? "user" : "assistant",
        content: `Turn ${i}: discussing vessel-750.stl stainless steel bottle tolerance and neev memory compaction.`,
      });
    }
    const beforeBudget = computeContextBudget(store, paths, "gemini-4-neon-medium");
    assert.equal(beforeBudget.rawTurnsCount >= 10, true);
    assert.equal(beforeBudget.modelWindow, 1_000_000);

    const cmp = await runContextCompaction(store, paths, "gemini-4-neon-medium", { force: true });
    assert.equal(cmp.compacted, true);
    assert.ok(cmp.compaction);
    assert.ok(cmp.compaction!.turnsCompacted >= 4);
    assert.ok(cmp.compaction!.structured.filesAndIds.includes("vessel-750.stl"));
    assert.equal(cmp.budget.rawTurnsCount < beforeBudget.rawTurnsCount, true);

    // Raw verbatim history is NEVER deleted — history_search + getEventsAround still find compacted turns!
    const historyHits = store.searchHistory("tolerance");
    assert.equal(historyHits.length >= 1, true);
    const around = store.getEventsAround(historyHits[0]!.id, 2);
    assert.equal(around.length >= 3, true);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Silent Daily Topic Organizer: sorts blocks into <=500 topics, secondary links, merges duplicates & filters history by topic", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-topics-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);

    const existingBottle = store.createTopic({
      title: "Vessel 750 Steel Bottle",
      summary: "3D CAD design of the stainless steel bottle.",
      kind: "project",
    });
    const dupBottle = store.createTopic({
      title: "Steel bottle tolerances",
      summary: "Early duplicate bottle thread.",
      kind: "topic",
    });

    // Greeting must NOT create a junk topic
    const hiEv = store.appendEvent({ origin: "interactive", role: "user", content: "hi" });
    assert.equal(hiEv.topicId, null);

    // Substantive conversation turns
    store.appendEvent({ origin: "interactive", role: "user", content: "Make the bottle wall thickness 1.2mm in Tvashter." });
    store.appendEvent({ origin: "interactive", role: "assistant", content: "Updated wall thickness to 1.2mm and exported STL." });

    const out = await runDailyTopicOrganization(store, {
      embeddings,
      runLlm: async () =>
        JSON.stringify({
          assignments: [
            {
              blockIndex: 0,
              action: "attach_existing",
              topicId: existingBottle.id,
              summaryUpdate: "Updated Vessel 750 wall thickness to 1.2mm and exported STL.",
              secondaryTopicIds: [],
            },
          ],
          merges: [
            {
              sourceId: dupBottle.id,
              targetId: existingBottle.id,
              reason: "Same steel bottle project",
            },
          ],
        }),
    });

    assert.equal(out.messagesSorted >= 3, true);
    assert.equal(out.topicsMerged, 1);
    assert.equal(store.getTopic(dupBottle.id), null, "duplicate topic should be merged and removed");

    const updated = store.getTopic(existingBottle.id)!;
    assert.match(updated.summary, /1\.2mm/);
    const thread = store.getTopicEvents(existingBottle.id);
    assert.equal(thread.length >= 2, true);

    const topicSearch = store.searchHistory("thickness", { topicId: existingBottle.id });
    assert.equal(topicSearch.length >= 1, true);

    // Running again should report 0 unsorted messages
    const second = await runDailyTopicOrganization(store, { embeddings });
    assert.equal(second.messagesSorted, 0);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
