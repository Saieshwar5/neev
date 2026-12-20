import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScheduleRule, ScheduleRunRecord } from "@neev/core";
import { computeNextRunFromSpec, describeIntervalSpec, intervalSpecToCron } from "../src/autonomy/cron.ts";
import { parseNaturalMission } from "../src/engine/nl-cron.ts";
import { NeevDaemon } from "../src/server.ts";

describe("Neev v6 Living Autonomous Missions & Self-Scheduling Architecture", () => {
  const home = mkdtempSync(join(tmpdir(), "neev-missions-v6-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  let baseUrl = "";

  after(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  async function invokeTool(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, args }),
    });
    return (await res.json()) as { ok: boolean; data?: Record<string, unknown>; summary: string; error?: string };
  }

  it("1. IntervalSpec engine & Natural-Language Lifespan parser cover all 4 mission archetypes", () => {
    const fixedNow = new Date("2026-12-20T08:00:00").getTime();

    // Multi-day interval (every 3 days = 72h) cannot be expressed in 5-field cron, handled cleanly by computeNextRunFromSpec
    const every3d = { mode: "every_hours" as const, everyN: 72, hour: 10, minute: 0 };
    assert.equal(describeIntervalSpec(every3d, "0 10 * * *"), "Every 3 days");
    const next3d = computeNextRunFromSpec(every3d, "0 10 * * *", fixedNow);
    assert.equal(next3d, fixedNow + 72 * 3_600_000);

    // Weekly subset
    const monThu = { mode: "weekly" as const, weekdays: [1, 4], hour: 18, minute: 30 };
    assert.equal(intervalSpecToCron(monThu), "30 18 * * 1,4");
    assert.equal(describeIntervalSpec(monThu, "30 18 * * 1,4"), "Mon, Thu at 18:30");

    // One-shot exact timestamp
    const runAt = fixedNow + 5 * 3_600_000;
    const onceSpec = { mode: "once" as const, runAt };
    assert.equal(computeNextRunFromSpec(onceSpec, "0 13 * * *", fixedNow), runAt);
    assert.equal(computeNextRunFromSpec(onceSpec, "0 13 * * *", runAt + 1000), null);

    // NL: Instinct bounded daily events follow-up ("until Friday" must NOT turn daily into weekly Friday!)
    const eventsMission = parseNaturalMission("Ask me every day at 10am until Friday about next week events", fixedNow);
    assert.ok(eventsMission);
    assert.equal(eventsMission.kind, "until_resolved");
    assert.equal(eventsMission.intervalSpec.mode, "daily");
    assert.equal(eventsMission.cronExpr, "0 10 * * *");
    assert.ok(eventsMission.expiresAt && eventsMission.expiresAt > fixedNow);
    assert.equal(eventsMission.escalationPolicy, "auto_expire_silent");

    // NL: Invoice chaser ("every 3 days max 4 times until paid")
    const invoiceMission = parseNaturalMission("Remind client every 3 days max 4 times until paid about Invoice #1042", fixedNow);
    assert.ok(invoiceMission);
    assert.equal(invoiceMission.kind, "until_resolved");
    assert.equal(invoiceMission.intervalSpec.mode, "every_hours");
    assert.equal(invoiceMission.intervalSpec.everyN, 72);
    assert.equal(invoiceMission.maxRuns, 4);
    assert.equal(invoiceMission.escalationPolicy, "escalate_needs_me");
    assert.ok(invoiceMission.stopCondition && /paid/i.test(invoiceMission.stopCondition));

    // NL: One-shot deferred wake-up
    const onceMission = parseNaturalMission("Once tomorrow at 4pm review launch checklist", fixedNow);
    assert.ok(onceMission);
    assert.equal(onceMission.kind, "once");
    assert.equal(onceMission.intervalSpec.mode, "once");
    assert.ok(onceMission.nextRunAt && onceMission.nextRunAt > fixedNow);

    // NL: Strategic competitor monitor with diff_only + agent_adaptive
    const monitorMission = parseNaturalMission("Monitor competitor pricing strategy only if changed", fixedNow);
    assert.ok(monitorMission);
    assert.equal(monitorMission.kind, "strategic_monitor");
    assert.equal(monitorMission.deliveryMode, "diff_only");
    assert.equal(monitorMission.intervalSpec.mode, "agent_adaptive");
  });

  it("2. Exposes unified mission_manage tool, hides legacy schedule aliases, and supports full REST parse/create", async () => {
    const info = await daemon.start({ host: "127.0.0.1", port: 0 });
    baseUrl = info.url;

    const boot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as {
      tools: { name: string }[];
    };
    const names = new Set(boot.tools.map((t) => t.name));
    assert.equal(names.has("mission_manage"), true);
    assert.equal(names.has("schedule_create"), false, "Legacy schedule_create should stay hidden from LLM tool list");

    // REST parse endpoint returns rich v6 metadata
    const parsedRes = (await (
      await fetch(`${baseUrl}/api/autonomy/schedules/parse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ when: "every 3 days max 4 times until client pays invoice" }),
      })
    ).json()) as { ok: boolean; kind?: string; maxRuns?: number; escalationPolicy?: string };
    assert.equal(parsedRes.ok, true);
    assert.equal(parsedRes.kind, "until_resolved");
    assert.equal(parsedRes.maxRuns, 4);
    assert.equal(parsedRes.escalationPolicy, "escalate_needs_me");
  });

  it("3. Instinct Bounded Follow-Up: auto-matches chat decision & resolves cleanly into v5 Memory", async () => {
    const createOut = await invokeTool("mission_manage", {
      action: "create",
      id: "events_next_week",
      name: "Next Week Events Decision",
      prompt: "Ask user which networking event next week they want to attend.",
      kind: "until_resolved",
      when: "every day at 10am",
      expiresInDays: 6,
      stopCondition: "User picks an event or skips next week",
      autoMatchKeywords: ["AI Founders Meetup", "SaaS Dinner", "next week events"],
    });
    assert.equal(createOut.ok, true);
    const mission = createOut.data?.mission as ScheduleRule;
    assert.equal(mission.kind, "until_resolved");
    assert.equal(mission.status, "active");

    // Fast (<1ms) chat auto-matching finds this mission when the user decides in normal chat!
    const matched = daemon.store.matchMissionsByText("Let's register for the AI Founders Meetup on Thursday!");
    assert.ok(matched.some((m) => m.id === "events_next_week"));

    // Resolve via mission_manage -> stops future wake-ups AND writes decision to v5 Memory + Episodes!
    const resolveOut = await invokeTool("mission_manage", {
      action: "resolve",
      id: "events_next_week",
      note: "User decided to attend AI Founders Meetup on Thursday at 6pm.",
    });
    assert.equal(resolveOut.ok, true);
    const resolved = daemon.store.getSchedule("events_next_week", true)!;
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.enabled, false);
    assert.equal(resolved.nextRunAt, null);
    assert.ok(resolved.resolvedAt && resolved.resolvedAt > 0);
    assert.ok((resolved.recentRuns ?? []).some((r) => r.outcome === "resolved"));

    // Verify outcome persisted into v5 Memory & Episodes
    const mems = daemon.store.searchMemories("AI Founders Meetup", 5);
    assert.ok(mems.length >= 1, "Expected resolved mission outcome saved to v5 Memory");
    const eps = daemon.store.listEpisodes(10);
    assert.ok(eps.some((e) => e.summary.includes("AI Founders Meetup")), "Expected resolved mission episode");
  });

  it("4. Invoice Chaser: stops nagging at maxRuns and raises ONE deduplicated Needs Me escalation card", async () => {
    const res = await fetch(`${baseUrl}/api/autonomy/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "chase_inv_1042",
        name: "Chase Acme Invoice #1042",
        prompt: "Draft polite payment reminder for Invoice #1042.",
        kind: "until_resolved",
        intervalSpec: { mode: "every_hours", everyN: 72, hour: 10, minute: 0 },
        maxRuns: 2,
        stopCondition: "Invoice #1042 paid",
        deliveryMode: "draft_and_ask",
        escalationPolicy: "escalate_needs_me",
        autoMatchKeywords: ["Invoice #1042", "Acme Corp"],
      }),
    });
    assert.equal(res.status, 201);

    // Live connector auto-matching attaches matching payment/email event onto stateJson!
    daemon.autonomy.handleConnectorEvent({
      id: "ev_acme_1",
      source: "gmail",
      kind: "message",
      resourceUri: "gmail://messages/ev_acme_1",
      title: "Re: Invoice #1042 — Acme Corp Accounts",
      summary: "We will process wire next week.",
      createdAt: Date.now(),
    });
    const afterEv = daemon.store.getSchedule("chase_inv_1042")!;
    assert.ok(afterEv.stateJson && "lastMatchedEvent" in afterEv.stateJson);

    // Simulate 2 nudges completed, then next tick triggers lifespan expiry -> Needs Me escalation
    daemon.store.updateSchedule("chase_inv_1042", {
      runCount: 2,
      nextRunAt: Date.now() - 10_000,
    });
    await daemon.autonomy.tickNow();
    await daemon.autonomy.tickNow(); // Second tick verifies deduplication!

    const expired = daemon.store.getSchedule("chase_inv_1042", true)!;
    assert.equal(expired.status, "expired");
    assert.equal(expired.enabled, false);
    assert.equal(expired.nextRunAt, null);
    assert.ok((expired.recentRuns ?? []).some((r) => r.outcome === "escalated"));

    const escalations = daemon.store
      .listNeedsMeItems()
      .filter((item) => item.title.includes("Chase Acme Invoice #1042"));
    assert.equal(escalations.length, 1, "Expected exactly ONE deduplicated Needs Me escalation card");
  });

  it("5. Strategic Competitor Monitor: persistent stateJson, dynamic self-reschedule, and silent diff_only ledger", async () => {
    const created = await invokeTool("mission_manage", {
      action: "create",
      id: "comp_pricing_radar",
      name: "Competitor Pricing Radar",
      prompt: "Check top 3 competitor pricing pages and alert only on material changes.",
      kind: "strategic_monitor",
      deliveryMode: "diff_only",
    });
    assert.equal(created.ok, true);

    // Save baseline state + log silent no_change check
    const stOut = await invokeTool("mission_manage", {
      action: "update_state",
      id: "comp_pricing_radar",
      statePatch: { competitors: { acme: { proUsd: 29 }, beta: { proUsd: 49 } }, checksWithNoChange: 1 },
      summary: "Baseline captured — no price change since last week.",
      diffDetected: false,
    });
    assert.equal(stOut.ok, true);

    // Agent adapts wake-up cadence dynamically (wakeInHours: 12)
    const beforeResched = Date.now();
    const reschedOut = await invokeTool("mission_manage", {
      action: "reschedule",
      id: "comp_pricing_radar",
      wakeInHours: 12,
      reason: "Competitor teaser banner spotted — tightening check cadence to 12h.",
    });
    assert.equal(reschedOut.ok, true);

    const updated = daemon.store.getSchedule("comp_pricing_radar", true)!;
    assert.ok(updated.stateJson && "competitors" in updated.stateJson);
    assert.ok(updated.nextRunAt && updated.nextRunAt >= beforeResched + 11 * 3_600_000);
    assert.ok(updated.nextRunAt <= beforeResched + 13 * 3_600_000);

    // Verify GET /api/autonomy/schedules/:id/runs returns chronological run ledger
    const runsRes = (await (await fetch(`${baseUrl}/api/autonomy/schedules/comp_pricing_radar/runs`)).json()) as {
      ok: boolean;
      runs: ScheduleRunRecord[];
    };
    assert.equal(runsRes.ok, true);
    assert.ok(runsRes.runs.length >= 2);
    assert.ok(runsRes.runs.some((r) => r.outcome === "no_change"));
    assert.ok(runsRes.runs.some((r) => r.nextWakeReason?.includes("12h")));
  });

  it("6. One-Shot auto-closes after firing & Snoozed mission auto-resumes on tick()", async () => {
    // One-Shot mission
    const onceRes = await fetch(`${baseUrl}/api/autonomy/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "one_shot_launch",
        name: "Launch Checklist Wake-Up",
        prompt: "Review pre-launch checklist.",
        kind: "once",
        runAt: Date.now() + 3_600_000,
      }),
    });
    assert.equal(onceRes.status, 201);

    const runOut = await daemon.autonomy.runScheduleNow("one_shot_launch", { force: true });
    assert.equal(runOut.ok, true);
    const afterOnce = daemon.store.getSchedule("one_shot_launch")!;
    assert.equal(afterOnce.status, "resolved");
    assert.equal(afterOnce.enabled, false);
    assert.equal(afterOnce.nextRunAt, null);

    // Snooze via REST endpoint & verify auto-resume when snoozedUntil passes
    const recRes = await fetch(`${baseUrl}/api/autonomy/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "daily_founder_brief",
        name: "Daily Founder Brief",
        prompt: "Summarize top priorities.",
        intervalSpec: { mode: "daily", hour: 9, minute: 0 },
      }),
    });
    assert.equal(recRes.status, 201);

    const snoozeRes = (await (
      await fetch(`${baseUrl}/api/autonomy/schedules/daily_founder_brief/snooze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hours: 24, reason: "Traveling today" }),
      })
    ).json()) as { ok: boolean; schedule: ScheduleRule };
    assert.equal(snoozeRes.ok, true);
    assert.equal(snoozeRes.schedule.status, "snoozed");
    assert.equal(snoozeRes.schedule.enabled, false);

    // Backdate snoozedUntil into the past and tick -> auto-resumes!
    daemon.store.updateSchedule("daily_founder_brief", {
      snoozedUntil: Date.now() - 5_000,
      nextRunAt: Date.now() + 3_600_000,
    });
    await daemon.autonomy.tickNow();
    const resumed = daemon.store.getSchedule("daily_founder_brief")!;
    assert.equal(resumed.status, "active");
    assert.equal(resumed.enabled, true);
    assert.equal(resumed.snoozedUntil, null);

    // Edit routine visually via PATCH (intervalSpec weekly -> monthly + ISO expiresAt + deliveryMode + stopCondition)
    const patchRes = await fetch(`${baseUrl}/api/autonomy/schedules/daily_founder_brief`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Monthly Founder Brief",
        prompt: "Summarize monthly KPIs and runway.",
        intervalSpec: { mode: "monthly", dayOfMonth: 15, hour: 10, minute: 30 },
        deliveryMode: "diff_only",
        expiresAt: "2027-06-30T23:59:59Z",
        stopCondition: "Series A closed",
        maxRuns: 12,
        respectQuietHours: false,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchedBody = (await patchRes.json()) as { ok: boolean; schedule: ScheduleRule };
    assert.equal(patchedBody.ok, true);
    assert.equal(patchedBody.schedule.name, "Monthly Founder Brief");
    assert.equal(patchedBody.schedule.cronExpr, "30 10 15 * *");
    assert.equal(patchedBody.schedule.intervalSpec?.mode, "monthly");
    assert.equal(patchedBody.schedule.intervalSpec?.dayOfMonth, 15);
    assert.equal(patchedBody.schedule.deliveryMode, "diff_only");
    assert.equal(patchedBody.schedule.stopCondition, "Series A closed");
    assert.equal(patchedBody.schedule.maxRuns, 12);
    assert.equal(patchedBody.schedule.respectQuietHours, false);
    assert.equal(patchedBody.schedule.expiresAt, Date.parse("2027-06-30T23:59:59Z"));
    assert.ok(patchedBody.schedule.nextRunAt && patchedBody.schedule.nextRunAt > Date.now());

    // REST resolve + delete
    const resolveRes = await fetch(`${baseUrl}/api/autonomy/schedules/daily_founder_brief/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "Replaced by new brief", saveToMemory: false }),
    });
    assert.equal(resolveRes.status, 200);
    const delRes = await fetch(`${baseUrl}/api/autonomy/schedules/daily_founder_brief`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    assert.equal(daemon.store.getSchedule("daily_founder_brief"), null);
  });
});
