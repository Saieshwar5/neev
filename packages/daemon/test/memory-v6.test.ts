import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleContext, invalidateFrozenSnapshots, trimDynamicLayersToBudget } from "../src/context.ts";
import { atomicWriteText, bootstrapNeevHome, DEFAULT_IDENTITY, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { backfillV6StructuredCards } from "../src/memory/backfill-v6.ts";
import { runContextCompaction } from "../src/memory/compaction.ts";
import { upsertMemorySmart } from "../src/memory/contradiction.ts";
import { NeevEmbeddingEngine } from "../src/memory/embeddings.ts";
import { detectHighValueTurnSignals, runInstantTurnCapture } from "../src/memory/instant-capture.ts";
import { addKnowHowEntry } from "../src/memory/knowhow.ts";
import { buildNowBoard } from "../src/memory/now-board.ts";
import { runMemoryQuiz } from "../src/memory/quiz.ts";
import { recallForMessageHybrid } from "../src/memory/recall.ts";
import { runSmartSleepConsolidation, syncMemoryMarkdown } from "../src/memory/sleep.ts";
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

test("Neev Memory v6 Final Polish: overdue commitment nudges, recurring schedule link, v6 backfill, strict 8-layer token trimmer & multi-step playbooks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v6-complete-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    // 1. Strict 8-layer dynamic token budget drop sequence (Layer 8 -> Layer 5 lowest-priority)
    const trimmed = trimDynamicLayersToBudget(
      {
        factsBlock: "Relevant facts:\n- [identity] Founder is Sai Eshwar in Hyderabad.\n- [preference] Shoe size UK 8.",
        peopleBlock: "Relevant people & organizations:\n- Ben Asfaha (CEO · FillDesk · Germany)",
        decisionsBlock: "Relevant past decisions:\n- Vessel 750 Delivery: chose Drive link because Gmail is text-only",
        commitmentsBlock: "Related open commitments:\n- [user] Reply to Ben Asfaha by Friday",
        playbooksBlock: "Relevant playbooks & lessons:\n- Step 1: Check JD -> Step 2: Tailor resume -> Step 3: Submit",
        episodesBlock: "Relevant past chapters:\n- Prepared FillDesk interview intro and 100 fundamentals Q&A",
        insightsBlock: "Inferred patterns (tentative):\n- User frequently compares items under 5000 INR before buying",
      },
      75,
    );
    assert.equal(trimmed.droppedLayers[0], "inferred_insights", "Layer 8 inferred insights MUST be dropped 1st");
    assert.equal(trimmed.droppedLayers[1], "episodes", "Layer 8 past episodes MUST be dropped 2nd");
    assert.equal(trimmed.droppedLayers[2], "playbooks", "Layer 5 playbooks MUST be dropped 3rd");
    assert.match(trimmed.rendered, /Relevant facts:/, "Core recalled facts must survive tightest dynamic cap");

    // 2. Multi-step Playbooks (>300 chars allowed cleanly up to 650 chars)
    const multiStep =
      "Apply to AI Engineer roles on Naukri & LinkedIn: 1) Verify role is Bangalore or remote; " +
      "2) Tailor intro around Capgemini Airbus experience, ayati-v1, and Neev; " +
      "3) Answer screening questions positively with 4 years experience and 15 LPA expected CTC; " +
      "4) Avoid submitting forms with missing phone/email without checking Private Tier first.";
    assert.ok(multiStep.length > 320);
    const khRes = addKnowHowEntry(paths, "playbook", multiStep, "founder");
    assert.equal(khRes.ok, true, "Multi-step playbook >300 chars must save cleanly");

    // 3. One-time Backfill of pre-v6 person memories & DECISIONS.md bullets
    store.addMemory({
      content: "Ben Asfaha is the CEO and Co-Founder of PipeLaunch / FillDesk (Germany), who reached out on LinkedIn.",
      category: "person",
      memoryType: "person",
    });
    atomicWriteText(
      paths.decisionsMdPath,
      "# Decisions\n\n- Vessel 750 Delivery: Share files via Google Drive link because Gmail send tool is text-only.\n",
    );
    const bf1 = backfillV6StructuredCards(store, paths, { force: true });
    assert.equal(bf1.peopleCreated, 1);
    assert.equal(bf1.decisionsCreated, 1);
    assert.equal(store.listPeopleCards().some((p) => p.name === "Ben Asfaha"), true);
    assert.equal(store.listDecisions().some((d) => /Vessel 750/.test(d.title)), true);
    const bf2 = backfillV6StructuredCards(store, paths);
    assert.equal(bf2.skipped, true, "Backfill must be idempotent and run once");

    // 4. Recurring commitment auto-links a real ScheduleRule
    const recEv = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Ask me every day about Bangalore tech events until I decide which one to attend.",
    });
    await runInstantTurnCapture(store, paths, recEv, "Will check in with you daily!", {
      runLlm: async () =>
        JSON.stringify({
          facts: [],
          decisions: [],
          commitments: [
            { owner: "agent", title: "Ask every day about Bangalore tech events", counterparty: "User", dueInDays: 1 },
          ],
          people: [],
        }),
    });
    const linkedCmt = store.listCommitments({ status: "open" }).find((c) => /Bangalore tech events/i.test(c.title));
    assert.ok(linkedCmt?.scheduleId, "Recurring commitment must auto-link a real ScheduleRule");

    // 5. Overdue commitment triggers active Needs Me nudge on heartbeat + POST /api/memory accepts memoryType & isPrivate
    const overdueCmt = store.addCommitment({
      owner: "user",
      title: "Send revised pitch deck to investor",
      counterparty: "Seed Fund",
      dueAt: Date.now() - 2 * 3_600_000,
    });
    store.close();

    const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
    const { url: base } = await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      const hb = (await fetch(`${base}/api/autonomy/heartbeat/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      }).then((r) => r.json())) as { ok: boolean; suggestionsRaised: number };
      assert.equal(hb.ok, true);
      assert.ok(hb.suggestionsRaised >= 1, "Heartbeat must raise active Needs Me nudge for overdue commitment");

      const boot = (await fetch(`${base}/api/bootstrap`).then((r) => r.json())) as {
        needsMe: { title: string; onApprove?: { toolName?: string; args?: { id?: string } } }[];
      };
      const dueCard = boot.needsMe.find((n) => /Overdue: Send revised pitch deck/i.test(n.title));
      assert.ok(dueCard, "Overdue commitment card must appear in Needs Me");
      assert.equal(dueCard!.onApprove?.toolName, "memory_manage");
      assert.equal(dueCard!.onApprove?.args?.id, overdueCmt.id);

      // POST /api/memory with explicit v6 memoryType + isPrivate
      const created = (await fetch(`${base}/api/memory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "Currently evaluating two hardware prototypes in Bangalore.",
          memoryType: "current_state",
          permanence: "medium",
          isPrivate: true,
        }),
      }).then((r) => r.json())) as { ok: boolean; memory: { memoryType: string; isPrivate: boolean } };
      assert.equal(created.ok, true);
      assert.equal(created.memory.memoryType, "current_state");
      assert.equal(created.memory.isPrivate, true);
    } finally {
      await daemon.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Quiet-day Sleep still executes Nightly Memory Quiz & Weekly Reflection when due", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-quiet-sleep-quiz-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const rawDb = (store as unknown as { db: RawDb }).db;
    const now = Date.now();
    const DAY = 24 * 60 * 60_000;

    // Seed 5 confirmed memories backdated 6 days so Weekly Reflection is due, with 0 recent events!
    const seeds = [
      { content: "Founder's shoe size is UK 8.", key: "shoe_size", value: "UK 8", subject: "user", memoryType: "preference" as const },
      { content: "Founder's name is Sai Eshwar Gandrath.", key: "full_name", value: "Sai Eshwar Gandrath", subject: "user", memoryType: "identity" as const },
      { content: "Founder is building Neev personal AI agent.", memoryType: "project" as const },
      { content: "Founder targets AI Engineer roles in Bengaluru.", memoryType: "current_state" as const },
      { content: "Never send external emails without explicit approval.", memoryType: "rule" as const },
    ];
    for (const s of seeds) {
      const m = store.addMemory({ ...s, reviewStatus: "confirmed", trust: "stated" });
      rawDb.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(now - 6 * DAY, m.id);
    }
    store.upsertPersonCard({
      name: "Ben Asfaha",
      kind: "person",
      role: "CEO",
      company: "FillDesk",
    });

    let weeklyLlmCalled = false;
    const run = await runSmartSleepConsolidation(paths, store, {
      embeddings,
      skipTopicHygiene: true,
      runLlm: async (prompt) => {
        if (prompt.includes("Weekly Reflection Strategist")) {
          weeklyLlmCalled = true;
          return JSON.stringify({
            insights: ["User systematically validates hardware & software ideas before building."],
            staleStateIds: [],
            personMerges: [],
            summary: "Quiet week review: active memories healthy and verified.",
          });
        }
        throw new Error(`Quiet-day sleep must not invoke Pass A/B LLM; got prompt: ${prompt.slice(0, 80)}`);
      },
    });

    assert.equal(run.turnsScanned, 0, "Quiet-day path must be taken");
    const quizzes = store.listMemoryQuizRuns(5);
    assert.equal(quizzes.length, 1, "Quiet-day Sleep must still run Nightly Memory Quiz");
    assert.ok(quizzes[0]!.totalQuestions >= 4, `Expected >=4 quiz questions, got ${quizzes[0]!.totalQuestions}`);
    assert.ok(quizzes[0]!.scorePct >= 80, `Expected high quiz score, got ${quizzes[0]!.scorePct}%`);

    assert.equal(weeklyLlmCalled, true, "Quiet-day Sleep must trigger Weekly Reflection when >= 5d history is due");
    const reflections = store.listWeeklyReflections(5);
    assert.equal(reflections.length, 1, "Weekly reflection run must be persisted on quiet-day Sleep");
    assert.match(reflections[0]!.summary, /Quiet week review/);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pre-Compaction Memory Flush deduplicates overlapping durableFactsToFlush, userPreferences & existing subset facts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-compaction-dedupe-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);

    // Pre-existing memory that compaction should see in prompt & never duplicate via subset phrasing
    store.addMemory({
      content: "Founder's LinkedIn login email is saieshwargandrath5@gmail.com (credentials stored in vault).",
      category: "fact",
      memoryType: "identity",
      permanence: "immutable",
    });

    for (let i = 1; i <= 8; i++) {
      store.appendEvent({
        origin: "interactive",
        role: i % 2 === 1 ? "user" : "assistant",
        content:
          i === 1
            ? "Please explain my latest emails clearly and thoroughly. I am also exploring a sub-5000 INR D2C consumer brand in India across Amazon, Flipkart, and Meesho."
            : `Discussion turn ${i} on D2C product evaluation and inbox clarity.`,
      });
    }

    let capturedPrompt = "";
    const cmp = await runContextCompaction(store, paths, "gemini-4-neon-high", {
      force: true,
      embeddings,
      runLlm: async (prompt) => {
        capturedPrompt = prompt;
        return JSON.stringify({
          activeGoals: ["Review latest emails clearly", "Explore sub-5000 INR D2C consumer brand"],
          decisionsAndConstraints: [],
          hardConstraints: [],
          filesAndIds: [],
          openQuestions: [],
          // Overlapping userPreferences (the exact real-world pattern that previously created 4 duplicate rows!)
          userPreferences: [
            "Full name: Sai Eshwar Gandrath; email: saieshwargandrath5@gmail.com",
            "Interested in sub-5000 INR D2C brand product opportunities in India researched across Amazon India, Flipkart, and Meesho",
            "Prefers clear, well-structured, and easy-to-understand explanations when reviewing latest emails",
          ],
          durableFactsToFlush: [
            {
              content: "User's full name is Sai Eshwar Gandrath (email: saieshwargandrath5@gmail.com), an AI Engineer targeting Bengaluru.",
              category: "person",
              permanence: "long",
            },
            {
              content: "User is exploring launching a sub-5000 INR D2C consumer product brand in India across Amazon India, Flipkart, and Meesho.",
              category: "project",
              permanence: "medium",
            },
            {
              content: "User prefers email summaries to be explained clearly, thoroughly, and in an accessible format.",
              category: "preference",
              permanence: "long",
            },
            // Near-duplicate inside durableFactsToFlush itself (subset of item #1)
            {
              content: "Full name: Sai Eshwar Gandrath; email: saieshwargandrath5@gmail.com",
              category: "preference",
              permanence: "medium",
            },
          ],
          narrativeSummary: "Reviewed emails and explored D2C brand ideas.",
        });
      },
    });

    assert.equal(cmp.compacted, true);
    assert.match(capturedPrompt, /ALREADY STORED MEMORIES/, "Compaction prompt must show existing memories to prevent re-flushing");
    assert.equal(cmp.flushedMemories, 3, "Must save ONLY the 3 unique durable facts — zero duplicate userPreferences or intra-batch copies");

    const active = store.listMemories({ includeArchived: false, limit: 50 });
    // 1 pre-existing + 3 newly flushed = 4 total
    assert.equal(active.length, 4, `Expected 4 active memories total, got ${active.length}: ${active.map((m) => m.content).join(" | ")}`);

    // Subset containment gate directly in upsertMemorySmart:
    // 1. Shorter subset of existing rich memory -> NOOP
    const subsetRes = await upsertMemorySmart(
      store,
      paths,
      { content: "Full name: Sai Eshwar Gandrath; email: saieshwargandrath5@gmail.com", category: "preference" },
      { embeddings },
    );
    assert.equal(subsetRes.action, "noop", "Subset stub already contained in rich memory must NOOP");

    // 2. Opposite polarity must NEVER be noop'd!
    const rulePos = await upsertMemorySmart(
      store,
      paths,
      { content: "Always send Slack status alerts after deployment.", category: "constraint", memoryType: "rule" },
      { embeddings },
    );
    assert.equal(rulePos.action, "add");
    const ruleNeg = await upsertMemorySmart(
      store,
      paths,
      { content: "Never send Slack status alerts after deployment.", category: "constraint", memoryType: "rule" },
      { embeddings },
    );
    assert.notEqual(ruleNeg.action, "noop", "Opposite polarity rule must never be dropped as a duplicate NOOP");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Memory Inbox chat card persists confirm/reject status across reload and auto-resolves matching Needs Me notification", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-inbox-persist-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    const m1 = store.addMemory({
      content: "INFERRED: Prefers scoped high-signal sweeps over exhaustive scans.",
      memoryType: "insight",
      trust: "inferred",
      reviewStatus: "pending_inbox",
    });
    const m2 = store.addMemory({
      content: "INFERRED: Works late evenings on AI agent architecture.",
      memoryType: "insight",
      trust: "inferred",
      reviewStatus: "pending_inbox",
    });

    const chatCardEv = store.appendEvent({
      origin: "interactive",
      role: "assistant",
      content: "I learned 2 things today — look right?",
      meta: {
        memoryInbox: {
          items: [
            { id: m1.id, content: m1.content, memoryType: "insight", trust: "inferred" },
            { id: m2.id, content: m2.content, memoryType: "insight", trust: "inferred" },
          ],
        },
      },
    });
    const nmItem = store.createNeedsMeItem({
      category: "proactive_move",
      severity: "low",
      kind: "decision_choice",
      title: "Memory Inbox: 2 new memory proposals to check",
      impact: "Preview",
      recommendation: "Review in Memory Studio",
      primaryLabel: "Review Memory Inbox",
      secondaryLabel: "Dismiss",
      rightTarget: { app: "home", label: "Memory Studio", pathOrUrl: "neev://memory/inbox" },
      dedupeKey: "memory_inbox:2026-12-23",
    });
    store.close();

    const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
    const { url: base } = await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      // Confirm #1: persists status on chat event, but Needs Me stays open while #2 is still pending
      const c1 = await fetch(`${base}/api/memory/inbox/${m1.id}/confirm`, { method: "POST" }).then((r) => r.json() as Promise<{ ok: boolean }>);
      assert.equal(c1.ok, true);
      const bootMid = (await fetch(`${base}/api/bootstrap`).then((r) => r.json())) as {
        chatEvents: { id: string; meta?: { memoryInbox?: { items: { id: string; status?: string }[] } } }[];
        needsMe: { id: string; status: string }[];
      };
      const evMid = bootMid.chatEvents.find((e) => e.id === chatCardEv.id);
      assert.equal(evMid?.meta?.memoryInbox?.items.find((i) => i.id === m1.id)?.status, "confirmed");
      assert.equal(evMid?.meta?.memoryInbox?.items.find((i) => i.id === m2.id)?.status, undefined);
      assert.equal(bootMid.needsMe.some((n) => n.id === nmItem.id), true, "Needs Me stays open until all inbox items are reviewed");

      // Reject #2: persists rejected status on chat event AND auto-resolves the memory_inbox Needs Me item!
      const c2 = await fetch(`${base}/api/memory/inbox/${m2.id}/reject`, { method: "POST" }).then((r) => r.json() as Promise<{ ok: boolean }>);
      assert.equal(c2.ok, true);
      const bootAfter = (await fetch(`${base}/api/bootstrap`).then((r) => r.json())) as {
        chatEvents: { id: string; meta?: { memoryInbox?: { items: { id: string; status?: string }[] } } }[];
        needsMe: { id: string; status: string }[];
      };
      const evAfter = bootAfter.chatEvents.find((e) => e.id === chatCardEv.id);
      assert.equal(evAfter?.meta?.memoryInbox?.items.find((i) => i.id === m1.id)?.status, "confirmed");
      assert.equal(evAfter?.meta?.memoryInbox?.items.find((i) => i.id === m2.id)?.status, "rejected");
      assert.equal(bootAfter.needsMe.some((n) => n.id === nmItem.id), false, "Needs Me memory_inbox notification must auto-resolve once 0 pending items remain");
    } finally {
      await daemon.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
