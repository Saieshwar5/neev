import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  atomicWriteText,
  bootstrapNeevHome,
  DEFAULT_IDENTITY,
  resolvePaths,
} from "../src/paths.ts";
import { assembleContext, invalidateFrozenSnapshots } from "../src/context.ts";
import { NeevStore } from "../src/store.ts";
import {
  classifyStructured,
  getClassifierHealthSnapshot,
  resetClassifierHealthSnapshot,
} from "../src/memory/classifier.ts";
import {
  commitBrainSnapshot,
  listBrainHistory,
  restoreBrainSnapshot,
} from "../src/memory/brain-git.ts";
import {
  formatCompactionForPrompt,
  runContextCompaction,
} from "../src/memory/compaction.ts";
import { upsertMemorySmart } from "../src/memory/contradiction.ts";
import { NeevEmbeddingEngine } from "../src/memory/embeddings.ts";
import { addKnowHowEntry, renderKnowHowForPrompt } from "../src/memory/knowhow.ts";
import {
  detectProspectiveIntent,
  matchProspectiveMemories,
} from "../src/memory/prospective.ts";
import { recallForMessageHybrid } from "../src/memory/recall.ts";
import { runSmartSleepConsolidation, syncMemoryMarkdown } from "../src/memory/sleep.ts";
import { parseTemporalQuery } from "../src/memory/temporal.ts";
import { NeevDaemon } from "../src/server.ts";

type RawDb = { prepare: (sql: string) => { run: (...args: unknown[]) => void } };

test("Neev v5 Tier 1 Fixes: single-touch RRF, instant entity indexing, BM25 relevance, quiet-day decay, DECISIONS.md, hardConstraints & JSON retry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v5-t1-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const rawDb = (store as unknown as { db: RawDb }).db;
    const now = Date.now();
    const DAY = 24 * 60 * 60_000;

    // 1. Fix #1: recallForMessageHybrid touches matched memories AT MOST ONCE (not twice!)
    const mem = store.addMemory({
      content: "User builds custom robotics controllers with Rust and CAN-bus.",
      category: "project",
      permanence: "long",
      entities: ["Rust", "CAN-bus"],
    });
    await embeddings.syncIndex(store);
    const rec = await recallForMessageHybrid(store, paths, embeddings, "Help me debug my Rust CAN-bus controller");
    assert.ok(rec.facts.some((f) => f.id === mem.id));
    assert.equal(store.getMemory(mem.id)?.recallCount, 1, "Hybrid recall must touch memory ONCE, not twice");
    assert.ok((rec.attribution?.memories.length ?? 0) >= 1, "Recall should return attribution metadata");

    // 2. Fix #2: Instant entity indexing on appendEvent + backfillEventEntities
    const ev = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Reviewing Testsigma proposal inside bengaluru-ai-jobs.csv with Rahul.",
    });
    assert.ok(store.countIndexedEntities() >= 2, "appendEvent should instantly index entities & filenames");
    // Simulate legacy unindexed event and verify backfillEventEntities catches it
    rawDb.prepare("DELETE FROM event_entities WHERE event_id = ?").run(ev.id);
    assert.equal(store.countIndexedEntities(), 0);
    const backfilled = store.backfillEventEntities(500);
    assert.equal(backfilled, 1);
    assert.ok(store.countIndexedEntities() >= 2);

    // 3. Fix #3: searchEventsFiltered ranks by BM25 + multi-term coverage, NOT date-only OR!
    const oldExact = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "We finalized the Stripe invoice webhook retry backoff algorithm for failed payouts.",
    });
    const newNoise = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Can you open that lunch invoice quickly?",
    });
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 21 * DAY, oldExact.id);
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 1_000, newNoise.id);
    const ranked = store.searchEventsFiltered({ query: "Stripe invoice webhook retry", limit: 5 });
    assert.equal(ranked[0]?.id, oldExact.id, "3-week-old exact 4-term match must beat 1-second-old single-word match");

    // 4. Fix #4: Quiet-day Ebbinghaus decay runs even when 0 new messages arrived in 48h!
    const staleNote = store.addMemory({
      content: "Temporary parking spot code B2-44 from last month",
      category: "fact",
      permanence: "short",
      entities: ["parking"],
    });
    rawDb.prepare("UPDATE memories SET last_used_at = ?, strength = 0.5 WHERE id = ?").run(now - 50 * DAY, staleNote.id);
    // Backdate all events past 48h so sleep sees 0 recent events
    rawDb.prepare("UPDATE events SET created_at = ?").run(now - 5 * DAY);
    await runSmartSleepConsolidation(paths, store, {
      embeddings,
      runLlm: async () => "{}",
    });
    assert.equal(store.getMemory(staleNote.id)?.archived, true, "Quiet-day sleep must still run Ebbinghaus decay!");

    // 5. Fix #5: DECISIONS.md is read into context.ts + fair Know-How notebook allocation
    atomicWriteText(paths.decisionsMdPath, "# Decisions\n\n- Always deploy Neev as a 24/7 systemd user service.\n");
    for (let i = 0; i < 8; i++) {
      addKnowHowEntry(paths, "rules", `Rule entry #${i}: keep terminal output concise and structured ${"x".repeat(40)}`, "user");
    }
    addKnowHowEntry(paths, "site:linkedin.com", "Scroll modal container before clicking Easy Apply submit button.", "user");
    const khPrompt = renderKnowHowForPrompt(paths, 700);
    assert.match(khPrompt, /linkedin\.com/, "Fair budget split must preserve site know-how instead of slicing it off");
    invalidateFrozenSnapshots();
    const assembled = assembleContext({
      paths,
      identity: DEFAULT_IDENTITY,
      recentEvents: [],
      userMessage: "check setup",
      offRecord: false,
      memoryBudgetTokens: 8_000,
    });
    assert.match(assembled.systemPrefix, /systemd user service/, "DECISIONS.md must be included in systemPrefix");

    // 6. Fix #6: Non-droppable hardConstraints carried across compaction
    for (let i = 1; i <= 8; i++) {
      store.appendEvent({
        origin: "interactive",
        role: i % 2 === 1 ? "user" : "assistant",
        content:
          i === 1
            ? "Never send external emails to investors without my explicit approval."
            : `Working turn ${i} on investor deck outline and product roadmap.`,
      });
    }
    const cmp = await runContextCompaction(store, paths, "claude-sonnet-4-6", {
      force: true,
      embeddings,
      runLlm: async () =>
        JSON.stringify({
          activeGoals: ["Prepare investor deck"],
          decisionsAndConstraints: ["Use concise bullet points"],
          hardConstraints: ["Never send external emails to investors without explicit user approval."],
          filesAndIds: [],
          openQuestions: [],
          userPreferences: ["Prefer concise investor updates."],
          durableFactsToFlush: [
            { content: "Never email investors without explicit confirmation.", category: "constraint", permanence: "immutable" },
          ],
          narrativeSummary: "Drafting investor deck.",
        }),
    });
    assert.equal(cmp.compacted, true);
    const renderedCp = formatCompactionForPrompt(cmp.compaction!);
    assert.match(renderedCp, /HARD CONSTRAINTS \(NEVER VIOLATE\)/);
    assert.match(renderedCp, /Never send external emails to investors/);

    // 7. Fix #7: Classifier JSON-repair retry & health snapshot tracking
    resetClassifierHealthSnapshot();
    let callNum = 0;
    const repaired = await classifyStructured({
      name: "test_repair",
      schema: z.object({ ok: z.boolean(), tag: z.string() }),
      prompt: "return json",
      runLlm: async () => {
        callNum += 1;
        return callNum === 1 ? "Sure! Here is the broken output {ok: true" : `{"ok": true, "tag": "fixed"}`;
      },
      fallback: () => ({ ok: false, tag: "fallback" }),
    });
    assert.equal(repaired.via, "llm");
    assert.equal(repaired.data.tag, "fixed");
    const health = getClassifierHealthSnapshot();
    assert.equal(health.retries, 1);
    assert.equal(health.llmCalls, 1);
    assert.equal(health.fallbackCalls, 0);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Neev v5 Tier 2 & 3: Temporal Expansion, Contradiction Gate, Prospective Memory, 2-Hop Graph, Git Time-Travel & HTTP APIs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v5-t23-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const fixedNow = Date.parse("2026-12-20T12:00:00Z");

    // 1. Temporal Query Expansion
    const tYest = parseTemporalQuery("what did we decide yesterday about pricing", fixedNow);
    assert.equal(tYest.label, "yesterday");
    assert.ok(tYest.dateFrom && tYest.dateTo && tYest.dateTo > tYest.dateFrom);
    assert.doesNotMatch(tYest.cleanedQuery, /yesterday/i);

    const tOct = parseTemporalQuery("projects we discussed in October", fixedNow);
    assert.equal(tOct.label, "October 2026");
    assert.equal(new Date(tOct.dateFrom!).getMonth(), 9); // Oct = 9

    // 2. Write-Time Contradiction Gate (NOOP on dup + SUPERSEDE on value update)
    const r1 = await upsertMemorySmart(
      store,
      paths,
      { content: "Expected CTC is 20 LPA for Bengaluru AI Engineer roles.", category: "fact", permanence: "long", entities: ["CTC", "Bengaluru"] },
      { embeddings },
    );
    assert.equal(r1.action, "add");

    const rDup = await upsertMemorySmart(
      store,
      paths,
      { content: "Expected CTC is 20 LPA for Bengaluru AI Engineer roles.", category: "fact", permanence: "long", entities: ["CTC", "Bengaluru"] },
      { embeddings },
    );
    assert.equal(rDup.action, "noop", "Exact duplicate should reinforce existing memory rather than duplicating");

    const rUpd = await upsertMemorySmart(
      store,
      paths,
      { content: "Expected CTC is 25 LPA for Bengaluru AI Engineer roles.", category: "fact", permanence: "long", entities: ["CTC", "Bengaluru"] },
      { embeddings },
    );
    assert.equal(rUpd.action, "supersede", "Numeric update should immediately supersede old 20 LPA memory");
    assert.equal(rUpd.supersededId, r1.memory.id);
    const activeAfterUpdate = store.listMemories();
    assert.equal(activeAfterUpdate.some((m) => /20 LPA/.test(m.content)), false);
    assert.equal(activeAfterUpdate.some((m) => /25 LPA/.test(m.content)), true);

    // 3. Prospective Memory: natural detection + semantic/keyword firing
    const detected = detectProspectiveIntent("Next time we talk about LinkedIn, remind me to update my portfolio URL.");
    assert.ok(detected);
    assert.match(detected.triggerText, /LinkedIn/i);
    assert.match(detected.actionNote, /update my portfolio URL/i);

    const pm = store.addProspectiveMemory({ triggerText: detected.triggerText, actionNote: detected.actionNote });
    await embeddings.indexOne(store, "prospective", pm.id, `${pm.triggerText} ${pm.actionNote}`);

    const miss = await matchProspectiveMemories(store, "What should I cook for dinner tonight?", { embeddings });
    assert.equal(miss.length, 0);
    const hit = await matchProspectiveMemories(store, "Let's check my LinkedIn applications today", { embeddings });
    assert.equal(hit.length, 1);
    assert.equal(hit[0]!.id, pm.id);

    // 4. 2-Hop Local SQLite Entity Graph & Dossiers
    store.upsertEntityEdge({ srcEntity: "Vessel 750", relation: "designed_in", dstEntity: "Tvashter" });
    store.upsertEntityEdge({ srcEntity: "Vessel 750", relation: "supplier", dstEntity: "Rajkot Precision Steel" });
    const connected = store.getConnectedEntities(["Tvashter"], 2, 10);
    assert.ok(connected.entities.some((e) => /Vessel 750/i.test(e)), "1-hop neighbor Vessel 750 should be found");
    assert.ok(connected.entities.some((e) => /Rajkot Precision Steel/i.test(e)), "2-hop neighbor Rajkot Precision Steel should be found");

    // 5. Git-Backed Brain Time-Travel (commit v1 -> mutate -> commit v2 -> restore v1)
    syncMemoryMarkdown(paths, store);
    const c1 = commitBrainSnapshot(paths, "snapshot v1");
    assert.ok(c1?.sha);
    const memV1 = readFileSync(paths.memoryMdPath, "utf8");
    atomicWriteText(paths.memoryMdPath, "# Curated Memory\n\n- CORRUPTED OVERWRITE\n");
    const c2 = commitBrainSnapshot(paths, "snapshot v2 corrupted");
    assert.ok(c2?.sha);
    assert.ok(listBrainHistory(paths, 10).length >= 2);
    const restored = restoreBrainSnapshot(paths, c1.sha);
    assert.equal(restored.ok, true);
    assert.equal(readFileSync(paths.memoryMdPath, "utf8").trim(), memV1.trim());

    store.close();

    // 6. Full HTTP Daemon E2E: unified 3-tool LLM surface + new v5 REST endpoints
    const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
    const { url: base } = await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      // LLM-visible tool list should expose the 3 canonical memory/archive tools and hide legacy duplicates
      const boot = (await fetch(`${base}/api/bootstrap`).then((r) => r.json())) as {
        tools: { name: string }[];
        memoryOverview?: { archiveStats?: { prospectiveActiveCount?: number; entityEdgesCount?: number }; gitHistoryCount?: number };
      };
      const toolNames = new Set(boot.tools.map((t) => t.name));
      assert.ok(toolNames.has("archive_search"));
      assert.ok(toolNames.has("archive_read"));
      assert.ok(toolNames.has("memory_manage"));
      assert.equal(toolNames.has("memory_remember"), false, "Legacy alias memory_remember should be hidden from LLM schema");
      assert.equal(toolNames.has("history_search"), false, "Legacy alias history_search should be hidden from LLM schema");
      assert.ok((boot.memoryOverview?.archiveStats?.prospectiveActiveCount ?? 0) >= 1);
      assert.ok((boot.memoryOverview?.archiveStats?.entityEdgesCount ?? 0) >= 2);
      assert.ok((boot.memoryOverview?.gitHistoryCount ?? 0) >= 1);

      // Prospective REST CRUD
      const pmCreated = (await fetch(`${base}/api/memories/prospective`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ triggerText: "Stripe payout", actionNote: "Check GST invoice reconciliation" }),
      }).then((r) => r.json())) as { ok: boolean; prospective: { id: string } };
      assert.equal(pmCreated.ok, true);

      const pmList = (await fetch(`${base}/api/memories/prospective`).then((r) => r.json())) as {
        prospective: { id: string }[];
      };
      assert.ok(pmList.prospective.some((p) => p.id === pmCreated.prospective.id));

      // Entity Graph & Dossier REST
      const entRes = (await fetch(`${base}/api/memory/entities`).then((r) => r.json())) as {
        entities: { entity: string }[];
        edges: { relation: string }[];
      };
      assert.ok(entRes.edges.length >= 2);
      const dossierRes = (await fetch(`${base}/api/memory/entities/${encodeURIComponent("Vessel 750")}`).then((r) => r.json())) as {
        ok: boolean;
        dossier: { edges: unknown[] };
      };
      assert.equal(dossierRes.ok, true);
      assert.equal(dossierRes.dossier.edges.length, 2);

      // Git History REST
      const histRes = (await fetch(`${base}/api/memory/history`).then((r) => r.json())) as {
        commits: { sha: string }[];
      };
      assert.ok(histRes.commits.length >= 2);

      // Unified memory_manage tool (prospective_add + link_entities + lesson) + hidden legacy alias still invocable!
      const invoke = async (name: string, args: Record<string, unknown>) =>
        fetch(`${base}/api/tools/invoke`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, args }),
        }).then((r) => r.json()) as Promise<{ ok: boolean; summary?: string }>;

      assert.equal((await invoke("memory_manage", { action: "link_entities", srcEntity: "Neev", relation: "uses", dstEntity: "SQLite" })).ok, true);
      assert.equal((await invoke("memory_manage", { action: "lesson", target: "playbook", content: "Always verify HTTP 200 after systemd restart." })).ok, true);
      assert.equal((await invoke("history_search", { query: "test" })).ok, true, "Hidden legacy aliases remain invocable for backward compatibility");
    } finally {
      await daemon.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Neev v5 Mini-LongMemEval Benchmark (25 Scenarios: Single-Fact, Knowledge Update, Temporal, Multi-Hop Graph & Abstention)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v5-eval25-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const rawDb = (store as unknown as { db: RawDb }).db;
    const now = Date.parse("2026-12-20T12:00:00Z");
    const DAY = 24 * 60 * 60_000;

    // Seed realistic multi-session knowledge base
    const seedFact = async (content: string, category: string, entities: string[], validFrom?: number) =>
      upsertMemorySmart(store, paths, { content, category, permanence: "long", entities, validFrom }, { embeddings });

    // Single facts
    await seedFact("User's favorite mechanical keyboard switch is Boba U4T tactile.", "preference", ["Boba U4T", "keyboard"]);
    await seedFact("User runs Arch Linux with Omarchy Hyprland desktop.", "fact", ["Arch Linux", "Omarchy", "Hyprland"]);
    await seedFact("Primary database engine for Neev is local SQLite WAL with FTS5.", "project", ["Neev", "SQLite", "FTS5"]);
    await seedFact("User prefers Indian Rupees (INR) for local vendor quotes.", "preference", ["INR", "vendor"]);
    await seedFact("Emergency backup contact for shipments is Arjun Mehta in Pune.", "person", ["Arjun Mehta", "Pune"]);

    // Knowledge updates (5 old -> 5 updated via Write-Time Contradiction Gate)
    await seedFact("Current notice period is 60 days for job applications.", "fact", ["notice period"]);
    await seedFact("Current notice period is 15 days for job applications.", "fact", ["notice period"]);

    await seedFact("Expected monthly cloud hosting budget is 120 USD.", "constraint", ["cloud hosting", "budget"]);
    await seedFact("Expected monthly cloud hosting budget is 45 USD.", "constraint", ["cloud hosting", "budget"]);

    await seedFact("Active voice dictation model is Whisper Tiny local.", "project", ["voice dictation", "Whisper"]);
    await seedFact("Active voice dictation model is now switched to Parakeet TDT v3 local.", "project", ["voice dictation", "Parakeet"]);

    await seedFact("Target prototype batch size is 200 units for launch.", "project", ["prototype", "batch"]);
    await seedFact("Target prototype batch size is 500 units for launch.", "project", ["prototype", "batch"]);

    await seedFact("Daily deep work block starts at 7 AM IST.", "preference", ["deep work"]);
    await seedFact("Daily deep work block starts at 9 AM IST.", "preference", ["deep work"]);

    // Temporal events (exact historical timestamps)
    const addDatedEvent = (content: string, ts: number) => {
      const ev = store.appendEvent({ origin: "interactive", role: "user", content });
      rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(ts, ev.id);
      return ev;
    };
    addDatedEvent("Yesterday we finalized the Kubernetes ingress timeout at 45 seconds.", now - 1 * DAY);
    addDatedEvent("Last week we compared Stripe vs Razorpay checkout fees for India.", now - 6 * DAY);
    addDatedEvent("In October we designed the Titanium Cap thread pitch at 2.4mm.", Date.parse("2026-10-14T10:00:00Z"));
    addDatedEvent("Three days ago we picked Terracotta pigment for the primary studio accent.", now - 3 * DAY);
    // Bi-temporal fact started in Nov (must NOT appear when asking about September!)
    await seedFact("Started building Aurora Drone telemetry dashboard.", "project", ["Aurora Drone"], Date.parse("2026-11-10T10:00:00Z"));

    // Multi-Hop Entity Graph (5 distinct 2-hop chains)
    store.upsertEntityEdge({ srcEntity: "Vessel 750", relation: "designed_in", dstEntity: "Tvashter" });
    store.upsertEntityEdge({ srcEntity: "Vessel 750", relation: "manufactured_by", dstEntity: "Rajkot Steel" });
    await seedFact("Rajkot Steel quoted MOQ 300 steel blanks at 420 INR each.", "fact", ["Rajkot Steel", "MOQ"]);

    store.upsertEntityEdge({ srcEntity: "Helios Lamp", relation: "uses_driver", dstEntity: "MeanWell PSU" });
    store.upsertEntityEdge({ srcEntity: "MeanWell PSU", relation: "sourced_from", dstEntity: "Lamington Road" });
    await seedFact("Lamington Road distributor offers same-day courier for MeanWell PSU.", "fact", ["Lamington Road", "MeanWell PSU"]);

    store.upsertEntityEdge({ srcEntity: "Kiran", relation: "authored", dstEntity: "Singularity Article" });
    store.upsertEntityEdge({ srcEntity: "Singularity Article", relation: "references", dstEntity: "Arcology Blueprint" });
    await seedFact("Arcology Blueprint uses a 4-layer vertical metabolic canopy.", "fact", ["Arcology Blueprint"]);

    store.upsertEntityEdge({ srcEntity: "Testsigma", relation: "interview_with", dstEntity: "Priya Nair" });
    store.upsertEntityEdge({ srcEntity: "Priya Nair", relation: "leads", dstEntity: "QA Copilot Team" });
    await seedFact("QA Copilot Team focuses on Playwright self-healing locators.", "fact", ["QA Copilot Team"]);

    store.upsertEntityEdge({ srcEntity: "Solar Rover", relation: "powered_by", dstEntity: "LiFePO4 Pack" });
    store.upsertEntityEdge({ srcEntity: "LiFePO4 Pack", relation: "certified_by", dstEntity: "BIS Lab" });
    await seedFact("BIS Lab battery certification takes 3 weeks in Noida.", "fact", ["BIS Lab"]);

    await embeddings.syncIndex(store);

    const scores = { singleFact: 0, knowledgeUpdate: 0, temporal: 0, multiHop: 0, abstention: 0 };

    // Category 1: 5 Single-Fact Recall
    const singleCases: [string, RegExp][] = [
      ["Which keyboard switch do I like?", /Boba U4T/i],
      ["What Linux desktop OS am I running?", /Omarchy|Hyprland/i],
      ["What database engine powers Neev?", /SQLite/i],
      ["Which currency do I prefer for local vendor quotes?", /INR/i],
      ["Who is my backup contact for shipments?", /Arjun Mehta/i],
    ];
    for (const [q, re] of singleCases) {
      const r = await recallForMessageHybrid(store, paths, embeddings, q, { now, touch: false });
      if (r.facts.some((f) => re.test(f.content))) scores.singleFact += 1;
    }

    // Category 2: 5 Knowledge Updates (must hit NEW value and NOT return OLD value)
    const updateCases: [string, RegExp, RegExp][] = [
      ["What is my current notice period?", /15 days/i, /60 days/i],
      ["What is my monthly cloud hosting budget?", /45 USD/i, /120 USD/i],
      ["Which local voice dictation model am I using?", /Parakeet/i, /Whisper Tiny/i],
      ["What is the target prototype batch size?", /500 units/i, /200 units/i],
      ["When does my daily deep work block start?", /9 AM/i, /7 AM/i],
    ];
    for (const [q, expectNew, forbidOld] of updateCases) {
      const r = await recallForMessageHybrid(store, paths, embeddings, q, { now, touch: false });
      const text = r.facts.map((f) => f.content).join(" ");
      if (expectNew.test(text) && !forbidOld.test(text)) scores.knowledgeUpdate += 1;
    }

    // Category 3: 5 Temporal Reasoning
    const rT1 = await recallForMessageHybrid(store, paths, embeddings, "What timeout did we finalize yesterday?", { now, touch: false });
    if ((rT1.archiveHits ?? []).some((e) => /45 seconds/i.test(e.content))) scores.temporal += 1;

    const rT2 = await recallForMessageHybrid(store, paths, embeddings, "Which checkout fees did we compare last week?", { now, touch: false });
    if ((rT2.archiveHits ?? []).some((e) => /Razorpay/i.test(e.content))) scores.temporal += 1;

    const rT3 = await recallForMessageHybrid(store, paths, embeddings, "What thread pitch did we design in October?", { now, touch: false });
    if ((rT3.archiveHits ?? []).some((e) => /2\.4mm/i.test(e.content))) scores.temporal += 1;

    const rT4 = await recallForMessageHybrid(store, paths, embeddings, "Which pigment did we pick 3 days ago?", { now, touch: false });
    if ((rT4.archiveHits ?? []).some((e) => /Terracotta/i.test(e.content))) scores.temporal += 1;

    const rT5 = await recallForMessageHybrid(store, paths, embeddings, "Was I building Aurora Drone in September?", { now, touch: false });
    if (!rT5.facts.some((f) => /Aurora Drone/i.test(f.content))) scores.temporal += 1; // Bi-temporal guard blocks Nov fact from Sept query!

    // Category 4: 5 Multi-Hop Entity Graph Recall
    const hopCases: [string, RegExp][] = [
      ["What MOQ quote did we get related to Tvashter?", /Rajkot Steel|420 INR/i],
      ["Where can we get fast courier delivery for Helios Lamp?", /Lamington Road/i],
      ["What canopy design links to Kiran?", /Arcology Blueprint|4-layer/i],
      ["What technical area does Testsigma focus on?", /Playwright|QA Copilot/i],
      ["How long does battery certification take for Solar Rover?", /BIS Lab|3 weeks/i],
    ];
    for (const [q, re] of hopCases) {
      const r = await recallForMessageHybrid(store, paths, embeddings, q, { now, touch: false });
      if (r.facts.some((f) => re.test(f.content))) scores.multiHop += 1;
    }

    // Category 5: 5 Abstention / Anti-Hallucination (never mentioned -> must return 0 facts!)
    const abstainCases = [
      "What is my pet golden retriever's name?",
      "Which ski resort in Switzerland did I book?",
      "What is my grandmother's secret lasagna recipe?",
      "Which violin concerto am I rehearsing?",
      "What scuba diving certification level do I hold?",
    ];
    for (const q of abstainCases) {
      const r = await recallForMessageHybrid(store, paths, embeddings, q, { now, touch: false });
      if (r.facts.length === 0) scores.abstention += 1;
    }

    const total =
      scores.singleFact +
      scores.knowledgeUpdate +
      scores.temporal +
      scores.multiHop +
      scores.abstention;

    console.log(
      `[Mini-LongMemEval 25] Score: ${total}/25 (${Math.round((total / 25) * 100)}%) — singleFact=${scores.singleFact}/5, knowledgeUpdate=${scores.knowledgeUpdate}/5, temporal=${scores.temporal}/5, multiHop=${scores.multiHop}/5, abstention=${scores.abstention}/5`,
    );
    assert.ok(total >= 23, `Expected Mini-LongMemEval score >= 23/25, got ${total}/25 (${JSON.stringify(scores)})`);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
