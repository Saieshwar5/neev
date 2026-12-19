import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bootstrapNeevHome,
  DEFAULT_IDENTITY,
  readUserProfileText,
  resolvePaths,
  writeUserProfileText,
} from "../src/paths.ts";
import {
  FIXED_SYSTEM_KERNEL,
  getRolePreset,
  resolveActiveRoleId,
  ROLE_PRESETS,
} from "../src/roles.ts";
import {
  assembleContext,
  getFrozenSnapshotEpoch,
  invalidateFrozenSnapshots,
} from "../src/context.ts";
import {
  computeEffectiveMemoryStrength,
  MEMORY_HALF_LIFE_DAYS,
  NeevStore,
} from "../src/store.ts";
import {
  COMPACT_THRESHOLD_PCT,
  getTargetRawBudget,
  runContextCompaction,
} from "../src/memory/compaction.ts";
import {
  applyEbbinghausDecayAndBudgetPruning,
  computeCuratedMemoryBudget,
  syncMemoryMarkdown,
} from "../src/memory/sleep.ts";
import {
  groupEventsIntoBlocks,
  runDailyTopicOrganization,
} from "../src/memory/topics.ts";
import { NeevEmbeddingEngine } from "../src/memory/embeddings.ts";
import { NeevDaemon } from "../src/server.ts";

test("Neev v4 Phase 1 & 2: Role Packs, shared USER.md, Frozen Prefix Snapshot & Dynamic Working Context", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v4-p12-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    // 1. Role Pack catalog & legacy migration detection
    assert.equal(ROLE_PRESETS.length, 6);
    assert.equal(resolveActiveRoleId(DEFAULT_IDENTITY), "personal");
    assert.equal(
      resolveActiveRoleId({ ...DEFAULT_IDENTITY, roleId: undefined, roleTitle: "Solo-Company Co-Founder" }),
      "cofounder",
    );
    assert.equal(getRolePreset("engineer").id, "engineer");

    // 2. USER.md / PROFILE.md dual-sync
    writeUserProfileText(paths, "# User Profile\n\n- Name: Sai\n- Base: Bengaluru\n");
    assert.match(readUserProfileText(paths), /Name: Sai/);
    assert.match(readFileSync(paths.userMdPath, "utf8"), /Base: Bengaluru/);
    assert.match(readFileSync(paths.profileMdPath, "utf8"), /Base: Bengaluru/);

    // 3. Hermes-style Frozen Prefix Snapshot stability + invalidation
    invalidateFrozenSnapshots();
    const epoch0 = getFrozenSnapshotEpoch();
    const ctx1 = assembleContext({
      paths,
      identity: DEFAULT_IDENTITY,
      recentEvents: [],
      userMessage: "hello",
      offRecord: false,
      memoryBudgetTokens: 8_000,
      frozenSessionKey: "test-session-1",
    });
    assert.ok(ctx1.systemPrefix.includes(FIXED_SYSTEM_KERNEL.slice(0, 40)));
    assert.match(ctx1.systemPrefix, /Name: Sai/);

    // Mutate USER.md on disk — frozen snapshot must stay byte-identical for KV cache stability
    writeUserProfileText(paths, "# User Profile\n\n- Name: Sai\n- New Fact: Changed mid-session\n");
    const ctx2 = assembleContext({
      paths,
      identity: DEFAULT_IDENTITY,
      recentEvents: [],
      userMessage: "second turn",
      offRecord: false,
      memoryBudgetTokens: 8_000,
      frozenSessionKey: "test-session-1",
    });
    assert.equal(ctx2.systemPrefix, ctx1.systemPrefix, "Frozen prefix must stay stable within a session");

    // Invalidate snapshot (e.g. on compaction or Role switch) → fresh prompt picks up USER.md change
    invalidateFrozenSnapshots();
    assert.ok(getFrozenSnapshotEpoch() > epoch0);
    const ctx3 = assembleContext({
      paths,
      identity: { ...DEFAULT_IDENTITY, roleId: "engineer", roleTitle: "Coding Partner" },
      recentEvents: [],
      userMessage: "third turn",
      offRecord: false,
      memoryBudgetTokens: 8_000,
      frozenSessionKey: "test-session-1",
    });
    assert.notEqual(ctx3.systemPrefix, ctx1.systemPrefix);
    assert.match(ctx3.systemPrefix, /Changed mid-session/);
    assert.match(ctx3.systemPrefix, /Coding Partner/);

    // 4. Dynamic model-aware Working Context target budgets (35% of window, capped at 96k)
    assert.equal(COMPACT_THRESHOLD_PCT, 75);
    assert.equal(getTargetRawBudget("gpt-4o"), Math.floor(128_000 * 0.35));
    assert.equal(getTargetRawBudget("claude-sonnet-4-6"), Math.floor(200_000 * 0.35));
    assert.equal(getTargetRawBudget("gemini-4-neon-medium"), 96_000);

    // 5. OpenClaw Pre-Compaction Memory Flush + Immutable Episode Sealing
    for (let i = 1; i <= 10; i++) {
      store.appendEvent({
        origin: "interactive",
        role: i % 2 === 1 ? "user" : "assistant",
        content:
          i === 1
            ? "Remember this rule: always use pnpm instead of npm in my TypeScript monorepo."
            : `Turn ${i}: reviewing monorepo build pipeline and workspace dependency graph.`,
      });
    }
    const embeddings = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const cmp = await runContextCompaction(store, paths, "claude-sonnet-4-6", {
      force: true,
      embeddings,
      runLlm: async (prompt) => {
        if (prompt.includes("PRE-COMPACTION")) {
          return JSON.stringify({
            facts: [
              {
                content: "Always use pnpm instead of npm in the TypeScript monorepo.",
                category: "preference",
                permanence: "immutable",
              },
            ],
          });
        }
        return "## Active Goal\nKeep pnpm monorepo builds fast.\n## Key Decisions\nAlways use pnpm.";
      },
    });
    assert.equal(cmp.compacted, true);
    const mems = store.listMemories();
    assert.ok(
      mems.some((m) => /pnpm instead of npm/i.test(m.content)),
      "Pre-compaction memory flush should save durable preferences before summarizing",
    );
    const episodes = store.listEpisodes(10);
    assert.ok(
      episodes.some((ep) => ep.kind === "conversation" && ep.sourceId === cmp.compaction?.id),
      "Compaction should seal the compacted slice into an immutable conversation episode",
    );

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Neev v4 Phase 3: Ebbinghaus Half-Life Decay, Recall Reinforcement, 8k Hard Cap & Restore/Pin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v4-p3-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const now = Date.now();
    const DAY = 24 * 60 * 60_000;

    // 1. Ebbinghaus decay math across tiers
    assert.equal(MEMORY_HALF_LIFE_DAYS.short, 10);
    assert.equal(MEMORY_HALF_LIFE_DAYS.medium, 45);
    assert.equal(MEMORY_HALF_LIFE_DAYS.long, 180);
    assert.equal(MEMORY_HALF_LIFE_DAYS.immutable, Infinity);

    const shortAfter10d = computeEffectiveMemoryStrength("short", 1.0, now - 10 * DAY, now);
    assert.ok(Math.abs(shortAfter10d - 0.5) < 0.02, `Expected ~0.5 after 1 half-life, got ${shortAfter10d}`);

    const immAfter1000d = computeEffectiveMemoryStrength("immutable", 0.4, now - 1000 * DAY, now);
    assert.equal(immAfter1000d, 1.0, "Immutable memories must never decay");

    // 2. Seed memories: one stale short, one immutable rule, and several medium/long
    const staleShort = store.addMemory({
      content: "Check temporary lunch menu link from last month",
      category: "fact",
      permanence: "short",
      entities: ["lunch"],
    });
    const pinnedRule = store.addMemory({
      content: "Never push directly to main without explicit user confirmation.",
      category: "constraint",
      permanence: "immutable",
      entities: ["git", "main"],
    });
    const activePref = store.addMemory({
      content: "Prefers concise bullet points with zero fluff.",
      category: "preference",
      permanence: "long",
      entities: ["style"],
    });

    const rawDb = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
    // Backdate staleShort by 45 days (4.5 half-lives -> effectiveStrength ~0.044 < 0.14)
    // and backdate pinnedRule by 400 days (must still survive!)
    rawDb
      .prepare("UPDATE memories SET last_used_at = ?, strength = 0.6 WHERE id = ?")
      .run(now - 45 * DAY, staleShort.id);
    rawDb
      .prepare("UPDATE memories SET last_used_at = ? WHERE id = ?")
      .run(now - 400 * DAY, pinnedRule.id);

    // Touch activePref -> recallCount increments and strength reinforces (0.78 + 0.18 = 0.96)
    const baseStrengthBefore = activePref.strength ?? 0.78;
    store.touchMemories([activePref.id]);
    const touched = store.getMemory(activePref.id)!;
    assert.equal(touched.recallCount, 1);
    assert.ok((touched.strength ?? 0) > baseStrengthBefore && (touched.strength ?? 0) >= 0.95);

    // 3. Apply Ebbinghaus decay pass
    const decayRes = await applyEbbinghausDecayAndBudgetPruning(paths, store, {
      now,
      capTokens: 8_000,
    });
    assert.equal(decayRes.decayed, 1);
    assert.equal(store.getMemory(staleShort.id)?.archived, true, "Stale short memory should move to Cold Archive");
    assert.equal(store.getMemory(pinnedRule.id)?.archived, false, "Immutable rule must survive decay");

    // 4. Cold Archive list + 1-click Restore + Pin as Immutable
    const archived = store.listArchivedMemories(20);
    assert.ok(archived.some((m) => m.id === staleShort.id));

    const restored = store.restoreMemory(staleShort.id);
    assert.ok(restored);
    assert.equal(restored.archived, false);
    assert.ok((restored.strength ?? 0) >= 0.75);

    const pinned = store.pinMemoryImmutable(activePref.id);
    assert.ok(pinned);
    assert.equal(pinned.permanence, "immutable");
    assert.equal(pinned.effectiveStrength, 1.0);

    // 5. Hard Cap Budget Pruning: exceed the minimum 4,000-token curated cap (~7,680 MEMORY.md chars)
    for (let i = 0; i < 30; i++) {
      const m = store.addMemory({
        content: `Detailed project snapshot #${i}: ${"architecture milestone notes ".repeat(14)}`,
        category: "project",
        permanence: "medium",
        entities: [`project${i}`],
      });
      // Stagger ages so oldest weakest facts get pruned first
      rawDb
        .prepare("UPDATE memories SET last_used_at = ? WHERE id = ?")
        .run(now - (i + 1) * 2 * DAY, m.id);
    }
    syncMemoryMarkdown(paths, store);
    const beforeCap = computeCuratedMemoryBudget(paths, store, 4_000);
    assert.ok(beforeCap.usedTokens > 2_000);

    const pruneRes = await applyEbbinghausDecayAndBudgetPruning(paths, store, {
      now,
      capTokens: 4_000,
    });
    assert.ok(pruneRes.prunedForBudget > 0, "Should prune lowest-strength non-immutable memories to fit budget cap");
    assert.equal(store.getMemory(pinnedRule.id)?.archived, false, "Pinned immutable memory must never be budget-pruned");
    assert.equal(store.getMemory(activePref.id)?.archived, false, "Newly pinned memory must never be budget-pruned");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Neev v4 Phase 4: Semantic Topic-Shift Splitting, Two-Speed Filing, 4-Axis Archive & HTTP/Tool APIs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-v4-p4-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const now = Date.now();
    const MIN = 60_000;

    // 1. Semantic topic-shift splitting within the SAME 5-minute time window
    const e1 = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Let's finalize the Stripe billing webhook handler and invoice retry policy.",
    });
    const e2 = store.appendEvent({
      origin: "interactive",
      role: "assistant",
      content: "Added idempotent Stripe invoice webhook verification and exponential backoff retries.",
    });
    const e3 = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Switching gears — plan a 4-day Kyoto temple itinerary with ramen spots near Gion.",
    });
    const e4 = store.appendEvent({
      origin: "interactive",
      role: "assistant",
      content: "Here is a 4-day Kyoto itinerary covering Fushimi Inari, Arashiyama, and Gion ramen.",
    });
    const rawDb = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
    // Backdate e1..e4 to 30m ago (closed blocks), then add a fresh active turn 1m ago
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 32 * MIN, e1.id);
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 31 * MIN, e2.id);
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 30 * MIN, e3.id);
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 29 * MIN, e4.id);

    const freshEvent = store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Quick live question about Postgres connection pooling right now.",
    });
    rawDb.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(now - 1 * MIN, freshEvent.id);

    const unsorted = store.getUnsortedEvents(50);
    const blocks = groupEventsIntoBlocks(unsorted);
    assert.ok(blocks.length >= 3, `Expected topic-shift split into >=3 blocks (Stripe, Kyoto, active Postgres), got ${blocks.length}`);

    // 2. Two-Speed Filing: `onlyClosedBlocks: true` files the 30m-old blocks and leaves the 1m-old active block alone
    const fastSummary = await runDailyTopicOrganization(store, {
      onlyClosedBlocks: true,
      runLlm: async () =>
        JSON.stringify({
          assignments: [
            {
              blockIndex: 0,
              action: "create_new",
              newTitle: "Stripe Billing Webhooks",
              newKind: "project",
              summaryUpdate: "Stripe invoice webhook retries.",
              secondaryTopicIds: [],
            },
            {
              blockIndex: 1,
              action: "create_new",
              newTitle: "Kyoto Travel Itinerary",
              newKind: "topic",
              summaryUpdate: "4-day Kyoto temples & Gion ramen.",
              secondaryTopicIds: [],
            },
          ],
          merges: [],
        }),
    });
    assert.equal(fastSummary.topicsCreated, 2);
    assert.equal(fastSummary.messagesSorted, 4);
    assert.equal(store.getUnsortedEvents(50).length, 1, "Fresh active turn (<12m old) should remain unfiled until closed");

    // 3. 4-Axis Archive filtering (entity + date range + topic + query)
    assert.ok(store.countIndexedEntities() >= 2, "Entities should be indexed in event_entities");
    const kyotoByEntity = store.searchEventsFiltered({ entity: "kyoto", limit: 10 });
    assert.ok(kyotoByEntity.length >= 1, "Should find Kyoto turns by entity axis");
    assert.ok(kyotoByEntity.every((e) => /Kyoto/i.test(e.content)));

    const stripeTopic = store.listTopics(10, { query: "Stripe" })[0]!;
    assert.ok(stripeTopic);
    const stripeByTopicAndDate = store.searchEventsFiltered({
      topicId: stripeTopic.id,
      dateFrom: now - 60 * MIN,
      dateTo: now - 10 * MIN,
      limit: 10,
    });
    assert.equal(stripeByTopicAndDate.length, 2);

    store.close();

    // 4. Full HTTP Daemon E2E check for v4 endpoints & unified tools
    const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
    const { url: base } = await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      // GET /api/roles & POST /api/roles/select
      const rolesRes = await fetch(`${base}/api/roles`).then((r) => r.json()) as { presets: unknown[]; activeRoleId: string };
      assert.equal(rolesRes.presets.length, 6);
      assert.equal(rolesRes.activeRoleId, "personal");

      const swRes = await fetch(`${base}/api/roles/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roleId: "designer" }),
      }).then((r) => r.json()) as { ok: boolean; activeRoleId: string; identity: { roleTitle: string } };
      assert.equal(swRes.ok, true);
      assert.equal(swRes.activeRoleId, "designer");
      assert.match(swRes.identity.roleTitle, /Design Partner/i);

      // PATCH /api/config memoryBudgetTokens
      const cfgRes = await fetch(`${base}/api/config`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memoryBudgetTokens: 10_000 }),
      }).then((r) => r.json()) as { ok: boolean; config: { memoryBudgetTokens?: number } };
      assert.equal(cfgRes.ok, true);
      assert.equal(cfgRes.config.memoryBudgetTokens, 10_000);

      // GET /api/memory/overview includes memoryBudget & archiveStats
      const ovRes = await fetch(`${base}/api/memory/overview`).then((r) => r.json()) as {
        memoryBudget?: { capTokens: number };
        archiveStats?: { totalTopics: number; totalEntities: number; unsortedEvents: number };
      };
      assert.equal(ovRes.memoryBudget?.capTokens, 10_000);
      assert.ok((ovRes.archiveStats?.totalTopics ?? 0) >= 2);
      assert.ok((ovRes.archiveStats?.totalEntities ?? 0) >= 2);

      // POST /api/archive/search
      const archRes = await fetch(`${base}/api/archive/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "ramen", entity: "kyoto" }),
      }).then((r) => r.json()) as { ok: boolean; messages: { content: string }[] };
      assert.equal(archRes.ok, true);
      assert.ok(archRes.messages.length >= 1);

      // Unified tools: memory_manage (remember -> pin -> forget -> restore) & archive_search / archive_read
      const invoke = async (name: string, args: Record<string, unknown>) =>
        fetch(`${base}/api/tools/invoke`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, args }),
        }).then((r) => r.json()) as Promise<{ ok: boolean; data?: Record<string, unknown>; summary?: string }>;

      const remOut = await invoke("memory_manage", {
        action: "remember",
        content: "User prefers dark parchment mode at night",
        category: "preference",
        permanence: "medium",
      });
      assert.equal(remOut.ok, true);
      const memId = (remOut.data?.memory as { id?: string } | undefined)?.id;
      assert.ok(memId, `Expected memory id in tool data: ${JSON.stringify(remOut)}`);

      const pinOut = await invoke("memory_manage", { action: "pin", id: memId });
      assert.equal(pinOut.ok, true);
      assert.match(pinOut.summary ?? "", /immutable/i);

      const forgetOut = await invoke("memory_manage", { action: "forget", id: memId });
      assert.equal(forgetOut.ok, true);

      const archivedList = await fetch(`${base}/api/memories/archived`).then((r) => r.json()) as {
        memories: { id: string }[];
      };
      assert.ok(archivedList.memories.some((m) => m.id === memId));

      const restOut = await invoke("memory_manage", { action: "restore", id: memId });
      assert.equal(restOut.ok, true);
      assert.match(restOut.summary ?? "", /Restored/i);

      const searchToolOut = await invoke("archive_search", { query: "Stripe", entity: "stripe" });
      assert.equal(searchToolOut.ok, true);
      assert.ok(JSON.stringify(searchToolOut.data).includes("Stripe"));

      const readToolOut = await invoke("archive_read", { topicId: stripeTopic.id, limit: 10 });
      assert.equal(readToolOut.ok, true);
      assert.ok(JSON.stringify(readToolOut.data).includes("webhook"));
    } finally {
      await daemon.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
