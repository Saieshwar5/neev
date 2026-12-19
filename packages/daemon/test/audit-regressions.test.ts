import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uploadFilesToInput } from "@neev/browser";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { NeevEmbeddingEngine } from "../src/memory/embeddings.ts";
import { runSmartSleepConsolidation } from "../src/memory/sleep.ts";
import { NeevDaemon } from "../src/server.ts";

test("Audit regressions: FTS5 events_au, off_record isolation, newest-N getEventsSinceSeq & embedding cleanup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-audit-store-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    // 1. Voice event updated after insert MUST be searchable in events_fts (`events_au`)
    const voiceEv = store.appendEvent({ origin: "interactive", role: "user", content: "Voice message" });
    store.updateEvent(voiceEv.id, { content: "Check the Rajkot titanium bottle shipment status" });
    const hits = store.searchHistory("titanium");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.id, voiceEv.id);

    // 2. getEventsAround MUST exclude off_record neighbors and off_record anchor
    const pub1 = store.appendEvent({ origin: "interactive", role: "user", content: "Public alpha" });
    const priv = store.appendEvent({ origin: "interactive", role: "user", content: "Top secret salary 99999", offRecord: true });
    const pub2 = store.appendEvent({ origin: "interactive", role: "assistant", content: "Public beta" });
    const aroundPub = store.getEventsAround(pub1.id, 5);
    assert.equal(aroundPub.some((e) => e.id === priv.id), false);
    assert.equal(aroundPub.some((e) => e.id === pub2.id), true);
    assert.equal(store.getEventsAround(priv.id, 5).length, 0);

    // 3. getEventsSinceSeq MUST return the NEWEST `limit` rows in chronological order
    for (let i = 1; i <= 10; i++) {
      store.appendEvent({ origin: "interactive", role: "user", content: `Turn number ${i}` });
    }
    const newest3 = store.getEventsSinceSeq(0, { origin: "interactive", limit: 3 });
    assert.equal(newest3.length, 3);
    assert.equal(newest3[0]!.content, "Turn number 8");
    assert.equal(newest3[2]!.content, "Turn number 10");

    // 4. Deleting/archiving/superseding memories removes stale embeddings cleanly
    const emb = new NeevEmbeddingEngine(paths.embeddingModelsDir);
    const m1 = store.addMemory({ content: "Always ship on Fridays", category: "preference", permanence: "long" });
    const m2 = store.addMemory({ content: "Use blue packaging", category: "fact", permanence: "short" });
    await emb.syncIndex(store);
    assert.ok(store.countEmbeddings() >= 2);
    store.archiveMemory(m1.id);
    store.deleteMemory(m2.id);
    assert.equal(store.getEmbeddingsByType("memory", emb.activeModelId()).length, 0);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit regressions: Sleep promotion is not immediately decayed & PROFILE.md sections are preserved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-audit-sleep-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);

    // Seed PROFILE.md with founder-authored top section
    writeFileSync(
      paths.profileMdPath,
      "# Founder Profile\n\n## about you\n- Name: Sai Eshwar\n- Building Neev OS in Hyderabad\n\n## learned preferences & facts\n" +
        Array.from({ length: 40 }, (_, i) => `- Old learned preference number ${i} with enough length to exceed the character budget cleanly.`).join("\n") +
        "\n",
    );

    const oldMem = store.addMemory({ content: "Prefers matte steel finish", category: "preference", permanence: "short" });
    // Backdate last_used_at to 20 days ago via raw update through supersede-safe check:
    // Use an internal DB update through a second short memory check via runSmartSleepConsolidation mock LLM
    store.appendEvent({ origin: "interactive", role: "user", content: "We definitely stick with matte steel finish for all bottles." });
    store.appendEvent({ origin: "interactive", role: "user", content: "Also keep replies concise and direct." });

    const run = await runSmartSleepConsolidation(paths, store, {
      runLlm: async () =>
        JSON.stringify({
          add: [],
          supersede: [],
          lifecycle: [{ id: oldMem.id, action: "promote", nextPermanence: "medium" }],
          episodes: [],
          profileBullets: ["Brand new learned preference about matte steel packaging."],
          companyBullets: [],
          decisionBullets: [],
          knowhowLessons: [],
        }),
    });

    assert.equal(run.factsDecayed, 0);
    const refreshed = store.getMemory(oldMem.id)!;
    assert.equal(refreshed.permanence, "medium");
    assert.equal(refreshed.archived, false);

    const profileAfter = readFileSync(paths.profileMdPath, "utf8");
    assert.ok(profileAfter.includes("## about you"), "Founder section header must never be spliced out");
    assert.ok(profileAfter.includes("Name: Sai Eshwar"), "Founder bio must remain intact");
    assert.ok(profileAfter.includes("matte steel packaging"), "New bullet must be added");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit regressions: HTTP security (400 malformed JSON, 403 cross-origin POST) & upload confinement", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-audit-http-"));
  const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
  try {
    const { url } = await daemon.start({ port: 0 });

    // 1. Malformed JSON returns 400 (not 500)
    const badRes = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    assert.equal(badRes.status, 400);

    // 2. Non-localhost Origin on mutating POST returns 403
    const evilRes = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example.com" },
      body: JSON.stringify({ text: "steal everything" }),
    });
    assert.equal(evilRes.status, 403);

    // 3. Localhost Origin is allowed and reflected
    const okOpt = await fetch(`${url}/api/health`, {
      headers: { Origin: "http://localhost:5173" },
    });
    assert.equal(okOpt.status, 200);
    assert.equal(okOpt.headers.get("access-control-allow-origin"), "http://localhost:5173");

    // 4. uploadFilesToInput rejects files outside allowedRoots
    const allowedDir = join(dir, "files");
    const outsideFile = join(dir, "secret.txt");
    writeFileSync(outsideFile, "top secret");
    await assert.rejects(
      () => uploadFilesToInput({} as never, "s1", 1, [outsideFile], [allowedDir]),
      /blocked upload outside allowed/i,
    );

    // 5. /api/bootstrap strips rawCli while /api/events/:id/raw serves it lazily (capped at 32 KB)
    const bigEv = daemon.store.appendEvent({
      origin: "interactive",
      role: "assistant",
      content: "Done.",
      rawCli: "X".repeat(60_000),
    });
    const bootRes = await fetch(`${url}/api/bootstrap`);
    assert.equal(bootRes.status, 200);
    const boot = (await bootRes.json()) as { chatEvents: { id: string; rawCli?: string | null }[]; credentials: { key: string }[] };
    const found = boot.chatEvents.find((e) => e.id === bigEv.id);
    assert.ok(found);
    assert.equal(found!.rawCli, null);
    assert.ok(boot.credentials.some((c) => c.key === "GEMINI_API_KEY"));

    const rawRes = await fetch(`${url}/api/events/${bigEv.id}/raw`);
    assert.equal(rawRes.status, 200);
    const rawJson = (await rawRes.json()) as { id: string; rawCli: string | null };
    assert.equal(rawJson.id, bigEv.id);
    assert.equal(rawJson.rawCli?.length, 32_768);
  } finally {
    await daemon.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
