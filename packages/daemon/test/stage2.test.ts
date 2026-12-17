import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NeevDaemon } from "../src/server.ts";

const execFileAsync = promisify(execFile);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, init);
  return res.json();
}

test("Stage 2: Tools, Action Gate, 1-Click Undo, neev-tool CLI, Async Jobs, Know-How & Sleep Consolidation", async () => {
  const home = mkdtempSync(join(tmpdir(), "neev-s2-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  const { url } = await daemon.start({ port: 0 });
  const neevToolBin = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/neev-tool");

  try {
    // 1. file_write creates file, indexes Deliverable, and 1-click Undo removes it cleanly
    const writeRes = await fetchJson(`${url}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "file_write",
        args: { path: "briefs/supplier.md", content: "# Rajkot Steel Brief\nPrice: ₹82/kg", summary: "Supplier brief" },
      }),
    });
    assert.equal(writeRes.ok, true);
    assert.ok(writeRes.undoId);
    assert.equal(existsSync(join(home, "files/briefs/supplier.md")), true);

    const delivs = await fetchJson(`${url}/api/deliverables`);
    assert.equal(delivs.deliverables.length, 1);
    assert.equal(delivs.deliverables[0].name, "supplier.md");

    const undoRes = await fetchJson(`${url}/api/undo/${writeRes.undoId}`, { method: "POST" });
    assert.equal(undoRes.ok, true);
    assert.equal(existsSync(join(home, "files/briefs/supplier.md")), false);

    // 2. neev-tool CLI bridge invokes task_create over loopback HTTP cleanly
    const { stdout: cliOut } = await execFileAsync(
      neevToolBin,
      ["task_create", JSON.stringify({ title: "Call Rajkot Steel", priority: "high" })],
      {
        encoding: "utf8",
        env: { ...process.env, NEEV_API_URL: url, NEEV_ORIGIN: "interactive" },
      },
    );
    const cliParsed = JSON.parse(cliOut);
    assert.equal(cliParsed.ok, true);
    const tasks = await fetchJson(`${url}/api/tasks`);
    assert.equal(tasks.tasks.length, 1);
    assert.equal(tasks.tasks[0].title, "Call Rajkot Steel");

    // 3. Action Gate holds `outbound_send` until founder explicitly approves, then logs Outbound Audit
    const sendAttempt = await fetchJson(`${url}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "outbound_send",
        args: { channel: "email", target: "vendor@rajkot.in", subject: "Quote", body: "Please share updated sheet" },
        waitForApproval: false,
      }),
    });
    assert.equal(sendAttempt.status, "waiting_approval");
    assert.ok(sendAttempt.approvalId);

    const approveRes = await fetchJson(`${url}/api/approvals/${sendAttempt.approvalId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approve: true }),
    });
    assert.equal(approveRes.ok, true);
    assert.equal(approveRes.card.status, "approved");

    const bootAfterApprove = await fetchJson(`${url}/api/bootstrap`);
    assert.equal(bootAfterApprove.outboundAudit.length, 1);
    assert.equal(bootAfterApprove.outboundAudit[0].target, "vendor@rajkot.in");

    // 4. Know-How blocks secrets and saves clean operational lessons
    const badKh = await fetch(`${url}/api/knowhow`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "rules", lesson: "Use key sk-or-v1-abcdefghijklmnopqrstuvwxyz12345" }),
    });
    assert.equal(badKh.status, 400);

    const goodKh = await fetchJson(`${url}/api/knowhow`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "pitfalls", lesson: "Always verify MOQ before wiring supplier deposit." }),
    });
    assert.equal(goodKh.ok, true);
    assert.ok(readFileSync(join(home, "knowhow/pitfalls.md"), "utf8").includes("MOQ"));

    // 5. Durable Non-Blocking Async Job executes and posts result back to timeline
    const jobRes = await fetchJson(`${url}/api/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Margin Check", prompt: "Verify D2C margin math", runnerId: "replay", model: "replay-deterministic" }),
    });
    assert.equal(jobRes.ok, true);
    for (let i = 0; i < 40; i++) {
      const jobs = await fetchJson(`${url}/api/jobs`);
      if (jobs.jobs[0]?.status === "done") break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const finalJobs = await fetchJson(`${url}/api/jobs`);
    assert.equal(finalJobs.jobs[0].status, "done");

    // 6. High-Trust Nightly Sleep Consolidation extracts founder statements & supports 1-click Undo
    await fetchJson(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Remember: my name is Sai and we always ship orders within 24 hours.", runnerId: "replay" }),
    });
    for (let i = 0; i < 60; i++) {
      const ev = await fetchJson(`${url}/api/events?origin=interactive`);
      if (ev.activeTurn === null && ev.events.some((e: { content: string }) => e.content.includes("ship orders within 24 hours"))) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const sleepRes = await fetchJson(`${url}/api/sleep/run`, { method: "POST" });
    assert.equal(sleepRes.ok, true);
    assert.ok(sleepRes.run.factsAdded >= 1);
    assert.ok(readFileSync(join(home, "MEMORY.md"), "utf8").includes("ship orders within 24 hours"));

    const undoSleep = await fetchJson(`${url}/api/sleep/${sleepRes.run.id}/undo`, { method: "POST" });
    assert.equal(undoSleep.ok, true);
    assert.ok(undoSleep.removed >= 1);

    // 7. Atomic Purge removes matching memories and timeline hits
    await fetchJson(`${url}/api/memory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "SecretProjectX launches next quarter", permanence: "long" }),
    });
    const purged = await fetchJson(`${url}/api/memory/purge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword: "SecretProjectX" }),
    });
    assert.equal(purged.memoriesDeleted, 1);
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
