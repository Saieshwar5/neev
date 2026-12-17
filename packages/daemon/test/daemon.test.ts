import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";

function makeTempHome(): string {
  return mkdtempSync(join(tmpdir(), "neev-test-"));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, init);
  return res.json();
}

test("neevd boots, runs replay turn, tracks Auto-Topics, FTS5 search, Off-Record clear, and Kill Switch", async () => {
  const home = makeTempHome();
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  const { url } = await daemon.start({ port: 0 });

  try {
    // 1. Health & bootstrap
    const health = await fetchJson(`${url}/api/health`);
    assert.equal(health.ok, true);
    assert.equal(health.replayMode, true);
    assert.equal(health.node.transport, "in-process");

    // 2. Customize agent identity
    const idRes = await fetchJson(`${url}/api/identity`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Aarav", pigment: "cobalt", avatar: "A" }),
    });
    assert.equal(idRes.ok, true);
    assert.equal(idRes.identity.name, "Aarav");

    // 3. Send interactive chat turn via ReplayRunner
    const chatRes = await fetchJson(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Check Rajkot supplier steel pricing", runnerId: "replay" }),
    });
    assert.equal(chatRes.ok, true);

    // Wait briefly for replay turn to finish
    for (let i = 0; i < 40; i++) {
      const ev = await fetchJson(`${url}/api/events?origin=interactive`);
      if (ev.events.some((e: { role: string }) => e.role === "assistant")) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const after = await fetchJson(`${url}/api/events?origin=interactive`);
    assert.equal(after.events.length, 2);
    assert.equal(after.topics.length, 1);
    assert.ok(after.topics[0].title.toLowerCase().includes("rajkot"));

    // 4. FTS5 Search finds the timeline event
    const search = await fetchJson(`${url}/api/search?q=Rajkot`);
    assert.ok(search.results.length >= 1);

    // 5. Off-Record turn does not create a topic and clears cleanly
    await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Random off-record throwaway note", runnerId: "replay", offRecord: true }),
    });
    for (let i = 0; i < 40; i++) {
      const ev = await fetchJson(`${url}/api/events?origin=interactive`);
      if (ev.events.length >= 4) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const cleared = await fetchJson(`${url}/api/off-record/clear`, { method: "POST" });
    assert.equal(cleared.deleted, 2);

    // 6. Kill Switch blocks autonomous turns with HTTP 423 while leaving interactive open
    await fetch(`${url}/api/kill-switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: true }),
    });
    const blocked = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Autonomous heartbeat", origin: "autonomous", runnerId: "replay" }),
    });
    assert.equal(blocked.status, 423);

    // 7. Write-only credentials enforce 0600 permissions & never return raw key
    const credRes = await fetchJson(`${url}/api/credentials`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "OPENROUTER_API_KEY", value: "sk-or-v1-testsecret1234567890abcd" }),
    });
    const orStatus = credRes.credentials.find((c: { key: string }) => c.key === "OPENROUTER_API_KEY");
    assert.equal(orStatus.configured, true);
    assert.equal(orStatus.hint, "••••abcd");
    assert.equal(statSync(join(home, "secrets.json")).mode & 0o777, 0o600);

    // 8. LoopWatch automatically breaks simulated runaway repetition
    await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "/simulate-loop", runnerId: "replay" }),
    });
    for (let i = 0; i < 60; i++) {
      const ev = await fetchJson(`${url}/api/events?origin=interactive`);
      const last = ev.events.at(-1);
      if (last?.role === "assistant" && last.content.includes("LoopWatch")) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const loopAfter = await fetchJson(`${url}/api/events?origin=interactive`);
    assert.ok(loopAfter.events.at(-1).content.includes("LoopWatch"));

    // 9. Rate-limit simulation sets runner cooldown
    await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "/simulate-rate-limit", runnerId: "replay" }),
    });
    for (let i = 0; i < 40; i++) {
      const ev = await fetchJson(`${url}/api/events?origin=interactive`);
      if (ev.events.at(-1)?.meta?.rateLimited === true) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const doctorAfter = await fetchJson(`${url}/api/doctor`);
    const replayHealth = doctorAfter.runners.find((r: { id: string }) => r.id === "replay");
    assert.ok(replayHealth.cooldownUntil > Date.now());

    // 10. bwrap sandbox test executes cleanly inside /workspace
    const shell = await fetchJson(`${url}/api/shell/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "pwd && echo hello-neev" }),
    });
    assert.equal(shell.ok, true);
    assert.ok(shell.stdout.includes("hello-neev"));
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
