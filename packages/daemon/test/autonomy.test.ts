import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";
import { classifySignalNoise } from "../src/autonomy/proactive-triage.ts";

describe("Pass 6 24/7 Proactive Autonomy Engine (Schedules, Event Triggers & Heartbeat) E2E", () => {
  const home = mkdtempSync(join(tmpdir(), "neev-autonomy-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  let baseUrl = "";

  after(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  it("seeds starter schedules & triggers, validates cron, and exposes Kiran autonomy tools", async () => {
    const info = await daemon.start({ host: "127.0.0.1", port: 0 });
    baseUrl = info.url;

    const boot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as {
      autonomy: {
        schedules: { id: string; nextRunAt: number | null }[];
        triggers: { id: string }[];
        heartbeat: { enabled: boolean; intervalMinutes: number };
      };
      tools: { name: string }[];
    };
    assert.ok(boot.autonomy.schedules.length >= 2);
    assert.ok(boot.autonomy.triggers.length >= 1);
    assert.equal(boot.autonomy.heartbeat.enabled, true);

    for (const toolName of ["schedule_list", "schedule_create", "schedule_toggle", "trigger_create", "trigger_toggle"]) {
      assert.ok(boot.tools.some((t) => t.name === toolName), `Expected tool ${toolName}`);
    }

    // Reject invalid cron expression
    const badRes = await fetch(`${baseUrl}/api/autonomy/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bad", cronExpr: "not a cron", prompt: "noop" }),
    });
    assert.equal(badRes.status, 400);
  });

  it("runs schedules via Kiran tool, enforces Red Button Kill Switch, and executes built-in $0 Sleep", async () => {
    // 1. Kiran creates a recurring schedule via schedule_create tool
    const created = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "schedule_create",
          args: {
            id: "price_watch",
            name: "Competitor Price Watch",
            cronExpr: "0 */4 * * *",
            prompt: "Check competitor bottle pricing and update HOME panel.",
            enabled: true,
          },
        }),
      })
    ).json()) as { ok: boolean; data: { schedule: { id: string; nextRunAt: number | null } } };
    assert.equal(created.ok, true);
    assert.ok(created.data.schedule.nextRunAt && created.data.schedule.nextRunAt > Date.now());

    // 2. Red Button Kill Switch blocks non-forced autonomous schedule run!
    await fetch(`${baseUrl}/api/kill-switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: true }),
    });
    const blocked = (await (
      await fetch(`${baseUrl}/api/autonomy/schedules/price_watch/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      })
    ).json()) as { ok: boolean; note: string };
    assert.equal(blocked.ok, false);
    assert.match(blocked.note.toLowerCase(), /pause|kill/);

    // Resume autonomous work
    await fetch(`${baseUrl}/api/kill-switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: false }),
    });

    // 3. Built-in Nightly Sleep schedule runs locally at $0
    const sleepRun = (await (
      await fetch(`${baseUrl}/api/autonomy/schedules/sched_nightly_sleep/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; schedule: { runCount: number; lastStatus: string } };
    assert.equal(sleepRun.ok, true);
    assert.equal(sleepRun.schedule.runCount, 1);
    assert.equal(sleepRun.schedule.lastStatus, "ok");

    // 4. Custom schedule runs as an AgentTask (origin "schedule") through the shared task queue
    const jobRun = (await (
      await fetch(`${baseUrl}/api/autonomy/schedules/price_watch/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; jobId?: string; taskId?: string };
    assert.equal(jobRun.ok, true);
    assert.ok(jobRun.taskId, "Expected schedule run to create an AgentTask");
  });

  it("fires real-time Event Triggers and runs 0-token Smart Founder Heartbeat suggesting proactive moves into Needs Me", async () => {
    // 1. Create & test-fire a GitHub trigger via Kiran tool + REST test endpoint
    const createdTrig = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "trigger_create",
          args: {
            id: "gh_ci_watch",
            name: "CI Failure Responder",
            source: "github",
            matchQuery: "failed|error",
            promptTemplate: "Investigate {{source}} alert: {{title}} — {{summary}}",
            cooldownMinutes: 10,
            enabled: true,
          },
        }),
      })
    ).json()) as { ok: boolean };
    assert.equal(createdTrig.ok, true);

    const fired = (await (
      await fetch(`${baseUrl}/api/autonomy/triggers/gh_ci_watch/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Workflow checkout-tests failed on PR #42",
          summary: "GST rounding assertion failed",
        }),
      })
    ).json()) as { ok: boolean; jobId?: string; autonomy: { triggers: { id: string; fireCount: number }[] } };
    assert.equal(fired.ok, true);
    assert.ok(fired.jobId);
    const trig = fired.autonomy.triggers.find((t) => t.id === "gh_ci_watch");
    assert.equal(trig?.fireCount, 1);

    // 2. Create 3 high-priority open tasks, then run Heartbeat -> raises a deduplicated proactive suggestion in Needs Me!
    for (let i = 1; i <= 3; i++) {
      await fetch(`${baseUrl}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: `Urgent launch blocker #${i}`, priority: "high" }),
      });
    }

    const hb1 = (await (
      await fetch(`${baseUrl}/api/autonomy/heartbeat/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; suggestionsRaised: number; summary: string };
    assert.equal(hb1.ok, true);
    assert.ok(hb1.suggestionsRaised >= 1, "Expected Heartbeat to raise a proactive Needs Me suggestion");

    // Second run immediately after must deduplicate (0 new duplicate cards!)
    const hb2 = (await (
      await fetch(`${baseUrl}/api/autonomy/heartbeat/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; suggestionsRaised: number };
    assert.equal(hb2.ok, true);
    assert.equal(hb2.suggestionsRaised, 0, "Heartbeat must deduplicate existing Needs Me suggestions");

    // Snoozing or dismissing a Heartbeat suggestion must NEVER cause it to respawn on the next Heartbeat run!
    const bootAfter = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as {
      needsMe: { id: string; title: string }[];
    };
    const hbItem = bootAfter.needsMe.find((n) => n.title.toLowerCase().includes("high-priority"));
    assert.ok(hbItem, "Expected high-priority Heartbeat Needs Me item");
    await fetch(`${baseUrl}/api/needs-me/${encodeURIComponent(hbItem.id)}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "snooze" }),
    });
    const hb3 = (await (
      await fetch(`${baseUrl}/api/autonomy/heartbeat/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; suggestionsRaised: number };
    assert.equal(hb3.ok, true);
    assert.equal(hb3.suggestionsRaised, 0, "Snoozed Heartbeat suggestion must not respawn a duplicate");

    await fetch(`${baseUrl}/api/needs-me/${encodeURIComponent(hbItem.id)}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "decline" }),
    });
    const hb4 = (await (
      await fetch(`${baseUrl}/api/autonomy/heartbeat/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; suggestionsRaised: number };
    assert.equal(hb4.ok, true);
    assert.equal(hb4.suggestionsRaised, 0, "Dismissed Heartbeat suggestion must not respawn a duplicate");
  });

  it("filters email noise at $0 and coalesces actionable signals into one draft-only proactive wake-up", async () => {
    const mkEv = (id: string, title: string, summary: string) => ({
      id,
      source: "gmail" as const,
      kind: "new_email",
      title,
      summary,
      resourceUri: `neev://gmail/${id}`,
      createdAt: Date.now(),
    });

    // 1. $0 Noise Shield checks against real inbox patterns
    assert.equal(
      classifySignalNoise(
        mkEv("p1", "New email: India’s Best UPI Card – Lifetime Free", "From Paytm AU Bank Credit Card <mail@info.paytm.com> — cashback"),
      ).action,
      "ignore",
    );
    assert.equal(
      classifySignalNoise(
        mkEv("p2", "New email: A physicist quoted the Upanishads", "From Swarajya <newsletters@swarajyamag.com> — weekly essay"),
      ).action,
      "ignore",
    );
    assert.equal(
      classifySignalNoise(
        mkEv("p3", "New email: Sai Eshwar, your application was sent to YMinds.AI", "From LinkedIn <jobs-noreply@linkedin.com>"),
      ).action,
      "ignore",
    );
    assert.equal(
      classifySignalNoise(
        mkEv("p4", "New email: Application for ML Engineer received, Thank you!", "From Convin Hiring team <no-reply@kekamail.com>"),
      ).action,
      "ignore",
    );

    // Actionable signals MUST pass through!
    const t1 = mkEv(
      "t500_1",
      "New email: Sai, Your Senior Engineer application at Albertsons Companies India",
      "From Talent500 Careers <careers@talent500.co> — In order to complete your application, please answer a few simple questions",
    );
    const t2 = mkEv(
      "t500_2",
      "New email: Sai, Your Senior AI Engineer application at Officeworks",
      "From Talent500 Careers <careers@talent500.co> — In order to complete your application, please answer a few simple questions",
    );
    assert.equal(classifySignalNoise(t1).action, "candidate");
    assert.equal(classifySignalNoise(t2).action, "candidate");
    assert.equal(
      classifySignalNoise(
        mkEv("h1", "New email: Quick intro call Thursday?", "From Priya <priya@acme.io> — Are you free Thursday 3 PM?"),
      ).action,
      "candidate",
    );

    // 2. Coalesced E2E wake-up via daemon broker + flush endpoint
    const patchRes = (await (
      await fetch(`${baseUrl}/api/autonomy/heartbeat`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proactiveTriageEnabled: true,
          proactiveSources: ["gmail", "calendar", "github"],
          proactiveCoalesceSeconds: 120,
        }),
      })
    ).json()) as { ok: boolean; heartbeat: { proactiveTriageEnabled?: boolean } };
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.heartbeat.proactiveTriageEnabled, true);

    // Feed 1 promo (ignored) + 2 Talent500 action emails (coalesced into 1 batch!)
    daemon.autonomy.handleConnectorEvent(
      mkEv("promo_99", "New email: Flat 50% off UPI Credit Card", "From Paytm <mail@info.paytm.com>"),
    );
    daemon.autonomy.handleConnectorEvent(t1);
    daemon.autonomy.handleConnectorEvent(t2);

    assert.equal(daemon.autonomy.proactiveTriage.pendingCount, 2, "Only the 2 actionable signals should batch (promo dropped)");

    const flushRes = (await (
      await fetch(`${baseUrl}/api/autonomy/proactive/flush`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json()) as { ok: boolean; woken: boolean; count: number; taskId?: string };
    assert.equal(flushRes.ok, true);
    assert.equal(flushRes.woken, true);
    assert.equal(flushRes.count, 2);
    assert.ok(flushRes.taskId);

    const taskDetail = (await (await fetch(`${baseUrl}/api/agent-tasks/${flushRes.taskId}`)).json()) as {
      task: { title: string; prompt: string };
    };
    assert.match(taskDetail.task.title, /^\[Proactive\]/);
    assert.match(taskDetail.task.prompt, /Albertsons/);
    assert.match(taskDetail.task.prompt, /Officeworks/);
    assert.match(taskDetail.task.prompt, /gmail_create_draft/);
    assert.match(taskDetail.task.prompt, /NO_ACTION/);

    // 3. Quiet Hours holds signals persistently when away (NEVER drops them!) and wakes up immediately once allowed
    const nowHour = new Date().getHours();
    await fetch(`${baseUrl}/api/autonomy/heartbeat`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quietStartHour: nowHour, quietEndHour: (nowHour + 2) % 24 }),
    });
    const heldEv = mkEv(
      "nail_1",
      "New email: Nail cutter design.",
      "From Saieshwar <gandrathsaieshwar209@gmail.com> — Hey Sai what is going on nail cutter design",
    );
    daemon.autonomy.handleConnectorEvent(heldEv);
    assert.equal(daemon.autonomy.proactiveTriage.pendingCount, 1);

    // Non-forced flush during quiet hours when away (0 SSE clients) MUST hold the signal, not drop it!
    const heldFlush = (await (
      await fetch(`${baseUrl}/api/autonomy/proactive/flush`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      })
    ).json()) as { woken: boolean; held?: boolean; count: number };
    assert.equal(heldFlush.woken, false);
    assert.equal(heldFlush.held, true);
    assert.equal(daemon.autonomy.proactiveTriage.pendingCount, 1, "Quiet hours must hold signals instead of dropping them");

    // Disable quiet hours (0 == 0) -> non-forced flush immediately wakes up with the held signal!
    await fetch(`${baseUrl}/api/autonomy/heartbeat`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quietStartHour: 0, quietEndHour: 0 }),
    });
    const wakeFlush = (await (
      await fetch(`${baseUrl}/api/autonomy/proactive/flush`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      })
    ).json()) as { woken: boolean; count: number; taskId?: string };
    assert.equal(wakeFlush.woken, true);
    assert.equal(wakeFlush.count, 1);
    assert.ok(wakeFlush.taskId);
    assert.equal(daemon.autonomy.proactiveTriage.pendingCount, 0);
  });
});
