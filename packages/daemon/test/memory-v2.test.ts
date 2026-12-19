import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { addKnowHowEntry } from "../src/memory/knowhow.ts";
import { isNoisyPaste, runSmartSleepConsolidation } from "../src/memory/sleep.ts";
import { recallForMessage } from "../src/memory/recall.ts";

test("Neev Memory v2: noise filter, smart LLM consolidation with superseding, episodes & dynamic hybrid recall", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-mem-v2-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    // 1. Noise filter rejects pasted emails & long raw dumps
    assert.equal(isNoisyPaste("Summarize this email cleanly: From: LinkedIn <notifications-noreply@linkedin.com> Subject: New message"), true);
    assert.equal(isNoisyPaste("Always reply casually without mentioning internal task numbers."), false);

    // Seed an outdated memory and a noisy pasted user message + a real founder preference
    const oldMem = store.addMemory({
      content: "Agent name is Kiran",
      category: "fact",
      permanence: "long",
      entities: ["Kiran"],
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

    // 2. Smart LLM Sleep Consolidation supersedes old fact, adds clean atomic facts & episodes
    const run = await runSmartSleepConsolidation(paths, store, {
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
          episodes: [
            {
              title: "Built Vessel 750 steel bottle CAD",
              summary: "Designed Vessel 750 steel bottle STL in Tvashter and previewed it in Right Browser.",
              entities: ["Vessel 750", "Tvashter", "steel bottle"],
            },
          ],
        }),
    });

    assert.equal(run.factsAdded, 2);
    const active = store.listMemories();
    assert.equal(active.some((m) => m.id === oldMem.id), false, "outdated memory should be superseded");
    assert.equal(active.length, 2);

    const md = readFileSync(paths.memoryMdPath, "utf8");
    assert.match(md, /Prefers casual human replies/);

    // 3. Know-how entry
    addKnowHowEntry(paths, "rules", "Keep steel bottle CAD exports inside ~/neev/workspace/products/", "founder");

    // 4. Dynamic hybrid recall skips short greetings
    const greetRecall = recallForMessage(store, paths, "hi");
    assert.equal(greetRecall.facts.length, 0);
    assert.equal(greetRecall.episodes.length, 0);

    // 5. Dynamic hybrid recall retrieves relevant facts, episodes, and know-how
    const bottleRecall = recallForMessage(store, paths, "Can you reopen my steel bottle design from Tvashter?");
    assert.equal(bottleRecall.episodes.length, 1);
    assert.match(bottleRecall.episodes[0]!.title, /Vessel 750/);
    assert.equal(bottleRecall.knowhow.length, 1);

    const prefRecall = recallForMessage(store, paths, "How does the founder like chat replies?");
    assert.equal(prefRecall.facts.length >= 1, true);
    assert.match(prefRecall.facts[0]!.content, /casual human replies/);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
