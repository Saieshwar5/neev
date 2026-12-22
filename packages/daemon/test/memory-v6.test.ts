import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleContext, invalidateFrozenSnapshots } from "../src/context.ts";
import { bootstrapNeevHome, DEFAULT_IDENTITY, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { upsertMemorySmart } from "../src/memory/contradiction.ts";
import { NeevEmbeddingEngine } from "../src/memory/embeddings.ts";
import { detectHighValueTurnSignals, runInstantTurnCapture } from "../src/memory/instant-capture.ts";
import { buildNowBoard } from "../src/memory/now-board.ts";
import { runMemoryQuiz } from "../src/memory/quiz.ts";
import { recallForMessageHybrid } from "../src/memory/recall.ts";
import { syncMemoryMarkdown } from "../src/memory/sleep.ts";
import { runWeeklyReflection } from "../src/memory/weekly-reflection.ts";
import { NeevDaemon } from "../src/server.ts";

type RawDb = { prepare: (sql: string) => { run: (...args: unknown[]) => void } };

test("Neev Memory v6 Phase 1: 11 types, deterministic (subject,key) updates, trust precedence & Private PII tier", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v6-p1-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);

    // 1. Deterministic (subject, key) exact replacement
    const r1 = await upsertMemorySmart(
      store,
      paths,
      {
        content: "Founder's shoe size is UK 8.",
        memoryType: "preference",
        subject: "user",
        key: "shoe_size",
        value: "UK 8",
        scope: "shopping",
        trust: "stated",
      },
      { embeddings },
    );
    assert.equal(r1.action, "add");
    assert.equal(r1.memory.key, "shoe_size");
    assert.equal(r1.memory.value, "UK 8");

    const r2 = await upsertMemorySmart(
      store,
      paths,
      {
        content: "Actually my shoe size is UK 9.",
        memoryType: "preference",
        subject: "user",
        key: "shoe_size",
        value: "UK 9",
        scope: "shopping",
        trust: "stated",
      },
      { embeddings },
    );
    assert.equal(r2.action, "supersede", "Exact (subject, key) must supersede old UK 8 deterministically");
    assert.equal(r2.supersededId, r1.memory.id);
    assert.equal(store.getMemory(r1.memory.id)?.supersededBy, r2.memory.id);
    assert.equal(store.listMemories().filter((m) => m.key === "shoe_size").length, 1);

    // 2. Strict Trust Precedence: pinned > stated > inferred > external
    store.pinMemoryImmutable(r2.memory.id);
    const blockedOverwrite = await upsertMemorySmart(
      store,
      paths,
      {
        content: "Guessing user wears UK 10.",
        memoryType: "preference",
        subject: "user",
        key: "shoe_size",
        value: "UK 10",
        trust: "inferred",
      },
      { embeddings },
    );
    assert.equal(blockedOverwrite.action, "noop", "Inferred memory must NEVER overwrite pinned memory");
    assert.equal(store.findMemoryBySubjectKey("user", "shoe_size")?.value, "UK 9");

    // 3. Private PII Tier: auto-detected, excluded from MEMORY.md & default prompts, unlocked ONLY on personal-info queries
    const priv = await upsertMemorySmart(
      store,
      paths,
      {
        content: "Founder phone number is 9100173417.",
        memoryType: "identity",
        permanence: "long",
      },
      { embeddings },
    );
    assert.equal(priv.memory.isPrivate, true, "Phone number must automatically enter Private Tier");
    syncMemoryMarkdown(paths, store);
    const md = readFileSync(paths.memoryMdPath, "utf8");
    assert.equal(md.includes("9100173417"), false, "Private PII must NOT be written into default MEMORY.md");

    invalidateFrozenSnapshots();
    const normalCtx = assembleContext({
      paths,
      identity: DEFAULT_IDENTITY,
      recentEvents: [],
      userMessage: "Suggest good running shoes under 5000 INR",
      offRecord: false,
      memories: store.listMemories({ limit: 30 }),
    });
    assert.equal(normalCtx.systemPrefix.includes("9100173417"), false, "Private PII must NEVER leak into default systemPrefix");

    await embeddings.syncIndex(store);
    const normalRecall = await recallForMessageHybrid(store, paths, embeddings, "Tell me about my shoe size preferences");
    assert.equal(normalRecall.facts.some((f) => f.isPrivate), false, "Normal query must not pull Private Tier memories");

    const privateRecall = await recallForMessageHybrid(store, paths, embeddings, "What is my phone number for the form?");
    assert.equal(privateRecall.facts.some((f) => f.id === priv.memory.id), true, "Personal-info query must unlock Private Tier");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Neev Memory v6 Phase 2 & 3: Instant Capture ($0 gate), Now Board, 8-Layer Context Planner, People Cards, Decisions & Commitments", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v6-p23-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);

    // 1. $0 Pre-filter skips casual chatter
    assert.deepEqual(detectHighValueTurnSignals("sounds great, thanks!"), []);
    const sigs = detectHighValueTurnSignals(
      "Actually my shoe size is UK 9, never send emails without my approval, let's go with Drive links for Vessel 750, and remind me to reply to Ben Asfaha by Friday.",
    );
    assert.ok(sigs.includes("correction"));
    assert.ok(sigs.includes("rule"));
    assert.ok(sigs.includes("decision"));
    assert.ok(sigs.includes("commitment"));

    // 2. Instant Turn Capture runs immediately after turn & populates structured tables + rule inbox proposal
    const ev = store.appendEvent({
      origin: "interactive",
      role: "user",
      content:
        "Actually my shoe size is UK 9, never send emails without my approval, let's go with Drive links for Vessel 750 because Gmail tool is text-only, and remind me to reply to Ben Asfaha at FillDesk by Friday.",
    });

    const captured = await runInstantTurnCapture(
      store,
      paths,
      ev,
      "Got it — noted UK 9, Drive link decision, and your follow-up with Ben Asfaha.",
      {
        embeddings,
        runLlm: async () =>
          JSON.stringify({
            facts: [
              {
                content: "Founder's shoe size is UK 9.",
                memoryType: "preference",
                permanence: "long",
                subject: "user",
                key: "shoe_size",
                value: "UK 9",
                scope: "shopping",
                entities: ["shoes"],
              },
              {
                content: "Never send external emails without explicit founder approval.",
                memoryType: "rule",
                permanence: "long",
                entities: ["email"],
              },
              {
                content: "Preparing for AI Engineer interview with FillDesk.",
                memoryType: "current_state",
                permanence: "medium",
                reviewInDays: 14,
                entities: ["FillDesk"],
              },
            ],
            decisions: [
              {
                title: "Vessel 750 File Sharing",
                choice: "Send Vessel 750 files via Google Drive link",
                rationale: "Built-in Gmail send tool is text-only without attachments",
                alternatives: ["Direct email attachments"],
                revisitInDays: 5,
                entities: ["Vessel 750", "Google Drive"],
              },
            ],
            commitments: [
              {
                owner: "user",
                title: "Reply to Ben Asfaha with intro",
                counterparty: "Ben Asfaha",
                dueInDays: 2,
              },
              {
                owner: "waiting_on",
                title: "Screening feedback from Talent500",
                counterparty: "Talent500",
              },
            ],
            people: [
              {
                name: "Ben Asfaha",
                kind: "person",
                role: "CEO & Co-Founder",
                company: "FillDesk",
                relationship: "Interviewer / founder outreach",
                status: "interview_prep",
                openLoop: "Send concise intro",
              },
            ],
          }),
      },
    );

    assert.equal(captured.triggered, true);
    assert.equal(captured.memoriesSaved, 3);
    assert.equal(captured.rulesProposed, 1, "Agent-extracted rules must enter Memory Inbox for user confirmation");
    assert.equal(captured.decisionsSaved, 1);
    assert.equal(captured.commitmentsSaved, 2);
    assert.equal(captured.peopleUpdated, 1);

    // Verify rule is in pending_inbox until user confirms!
    const inbox = store.listPendingInboxMemories();
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]!.memoryType, "rule");

    // 3. Live Now Board compiles projects, current states, open commitments, waiting-on & revisit decisions
    const nowBoard = buildNowBoard(store);
    assert.match(nowBoard.rendered, /NOW \(/);
    assert.match(nowBoard.rendered, /FillDesk/);
    assert.match(nowBoard.rendered, /Reply to Ben Asfaha/);
    assert.match(nowBoard.rendered, /Talent500/);
    assert.match(nowBoard.rendered, /Vessel 750 File Sharing/);

    // 4. Hybrid recall pulls People cards, Decisions with rationale & Commitments
    const benRecall = await recallForMessageHybrid(store, paths, embeddings, "What should I say to Ben Asfaha at FillDesk?");
    assert.equal((benRecall.people ?? []).length, 1);
    assert.equal(benRecall.people![0]!.name, "Ben Asfaha");
    assert.equal((benRecall.commitments ?? []).length, 1);

    const decRecall = await recallForMessageHybrid(store, paths, embeddings, "What did we decide about Vessel 750?");
    assert.equal((decRecall.decisions ?? []).length, 1);
    assert.match(decRecall.decisions![0]!.rationale, /text-only/i);

    // 5. 8-Layer Context Planner includes Now Board, People Card, Decision Rationale, and labels inferred insights
    const insight = store.addMemory({
      content: "User tends to prefer minimalist tools over complex dashboards.",
      memoryType: "insight",
      trust: "inferred",
      reviewStatus: "confirmed",
    });
    invalidateFrozenSnapshots();
    const ctx = assembleContext({
      paths,
      identity: DEFAULT_IDENTITY,
      recentEvents: [],
      userMessage: "Draft reply to Ben Asfaha",
      offRecord: false,
      memories: store.listMemories({ limit: 30 }),
      nowBoard,
      recalled: {
        ...benRecall,
        facts: [...benRecall.facts, insight],
        decisions: decRecall.decisions,
      },
    });
    assert.match(ctx.systemPrefix, /NOW BOARD/);
    assert.match(ctx.dynamicContext ?? "", /Relevant people & organizations:/);
    assert.match(ctx.dynamicContext ?? "", /Ben Asfaha/);
    assert.match(ctx.dynamicContext ?? "", /Relevant past decisions:/);
    assert.match(ctx.dynamicContext ?? "", /Inferred patterns \(tentative/);
    // Unconfirmed pending_inbox rule must NOT be injected as active standing rule until confirmed!
    assert.equal(ctx.systemPrefix.includes("Never send external emails without explicit founder approval"), false);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Neev Memory v6 Phase 4: Memory Inbox confirm/reject, Weekly Reflection, Nightly Quiz & Full HTTP Daemon E2E", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v6-p4-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const rawDb = (store as unknown as { db: RawDb }).db;
    const now = Date.now();
    const DAY = 24 * 60 * 60_000;

    // Seed confirmed memory, People cards (including 1 duplicate!), Decision, and stale/expired current_state
    const shoeMem = store.addMemory({
      content: "Founder's shoe size is UK 8.",
      memoryType: "preference",
      subject: "user",
      key: "shoe_size",
      value: "UK 8",
      scope: "shopping",
      trust: "stated",
      reviewStatus: "confirmed",
    });
    store.upsertPersonCard({
      name: "Ben Asfaha",
      kind: "person",
      role: "CEO",
      company: "FillDesk",
      openLoop: "Send intro",
    });
    store.upsertPersonCard({
      name: "Ben",
      kind: "person",
      company: "FillDesk",
      notes: "LinkedIn outreach",
    });
    store.addDecisionRecord({
      title: "Vessel 750 Delivery",
      choice: "Use Google Drive shared link",
      rationale: "Gmail send tool has no attachments",
    });
    const staleState = store.addMemory({
      content: "Applying to Bangalore AI roles.",
      memoryType: "current_state",
      permanence: "medium",
    });
    const expiredState = store.addMemory({
      content: "Traveling to Chennai for conference.",
      memoryType: "current_state",
      permanence: "short",
    });
    rawDb.prepare("UPDATE memories SET last_used_at = ?, review_at = ? WHERE id = ?").run(now - 25 * DAY, now - 2 * DAY, staleState.id);
    rawDb.prepare("UPDATE memories SET last_used_at = ? WHERE id = ?").run(now - 50 * DAY, expiredState.id);

    await embeddings.syncIndex(store);

    // 1. Nightly Real-Life Memory Quiz scores recall cleanly without inflating recallCount!
    const quiz = await runMemoryQuiz(store, paths, { embeddings, now });
    assert.ok(quiz.totalQuestions >= 3, `Expected >=3 quiz questions, got ${quiz.totalQuestions}`);
    assert.equal(quiz.scorePct, 100, `Expected 100% quiz score, got ${quiz.scorePct}%: ${JSON.stringify(quiz.details)}`);
    assert.equal(store.getMemory(shoeMem.id)?.recallCount, 0, "Memory Quiz must NOT inflate recallCount");

    // 2. Weekly Reflection flags stale state, archives expired state, merges duplicate person card & proposes inferred insight
    const reflection = await runWeeklyReflection(paths, store, {
      now,
      embeddings,
      runLlm: async () =>
        JSON.stringify({
          insights: ["User systematically evaluates hardware products under 5000 INR before purchasing."],
          staleStateIds: [],
          personMerges: [],
          summary: "This week: FillDesk interview prep active, Vessel 750 delivered via Drive.",
        }),
    });
    assert.equal(reflection.staleStatesFlagged, 1);
    assert.equal(reflection.staleStatesClosed, 1);
    assert.equal(reflection.duplicatesMerged, 1, "Duplicate 'Ben' + 'Ben Asfaha' at FillDesk must be auto-merged");
    assert.equal(reflection.insightsAdded, 1);
    assert.equal(store.getMemory(expiredState.id)?.archived, true);
    assert.equal(store.getMemory(staleState.id)?.reviewStatus, "pending_inbox");
    assert.equal(store.listPeopleCards().length, 1);

    // Seed an agent-proposed rule for HTTP inbox confirm test
    const proposedRule = store.addMemory({
      content: "Always confirm before sending external emails.",
      memoryType: "rule",
      permanence: "long",
      trust: "inferred",
      reviewStatus: "pending_inbox",
    });
    store.close();

    // 3. Full HTTP Daemon E2E for all v6 endpoints & memory_manage tool actions
    const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
    const { url: base } = await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      const overview = (await fetch(`${base}/api/memory/overview`).then((r) => r.json())) as {
        nowBoard?: { rendered: string };
        pendingInboxCount?: number;
        peopleCount?: number;
        decisionsCount?: number;
        latestQuiz?: { scorePct: number };
        latestWeeklyReflection?: { summary: string };
      };
      assert.ok(overview.nowBoard);
      assert.ok((overview.pendingInboxCount ?? 0) >= 2);
      assert.equal(overview.peopleCount, 1);
      assert.equal(overview.decisionsCount, 1);
      assert.equal(overview.latestQuiz?.scorePct, 100);
      assert.match(overview.latestWeeklyReflection?.summary ?? "", /FillDesk/);

      // Confirm proposed rule -> becomes pinned + immutable!
      const confirmed = (await fetch(`${base}/api/memory/inbox/${proposedRule.id}/confirm`, {
        method: "POST",
      }).then((r) => r.json())) as { ok: boolean; memory: { trust: string; permanence: string; reviewStatus: string } };
      assert.equal(confirmed.ok, true);
      assert.equal(confirmed.memory.trust, "pinned");
      assert.equal(confirmed.memory.permanence, "immutable");
      assert.equal(confirmed.memory.reviewStatus, "confirmed");

      // Commitments CRUD over HTTP
      const cmtCreated = (await fetch(`${base}/api/memory/commitments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: "user", title: "Send thank-you note to Ben", counterparty: "Ben Asfaha" }),
      }).then((r) => r.json())) as { ok: boolean; commitment: { id: string } };
      assert.equal(cmtCreated.ok, true);

      const cmtDone = (await fetch(`${base}/api/memory/commitments/${cmtCreated.commitment.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }).then((r) => r.json())) as { ok: boolean; commitment: { status: string } };
      assert.equal(cmtDone.commitment.status, "done");

      // Quiz run over HTTP
      const quizRes = (await fetch(`${base}/api/memory/quiz/run`, { method: "POST" }).then((r) => r.json())) as {
        ok: boolean;
        run: { scorePct: number };
      };
      assert.equal(quizRes.ok, true);
      assert.ok(quizRes.run.scorePct >= 75);

      // Unified memory_manage v6 tool actions
      const invoke = async (args: Record<string, unknown>) =>
        fetch(`${base}/api/tools/invoke`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "memory_manage", args }),
        }).then((r) => r.json()) as Promise<{ ok: boolean; summary?: string }>;

      assert.equal((await invoke({ action: "now_board" })).ok, true);
      assert.equal(
        (await invoke({ action: "person_upsert", name: "Arjun Mehta", company: "Rajkot Steel", role: "Supplier" })).ok,
        true,
      );
      assert.equal(
        (await invoke({ action: "decision_log", title: "Database Choice", choice: "SQLite WAL", rationale: "Zero-config local speed" })).ok,
        true,
      );
      assert.equal(
        (await invoke({ action: "commitment_add", owner: "agent", title: "Check prices every Monday" })).ok,
        true,
      );
    } finally {
      await daemon.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
