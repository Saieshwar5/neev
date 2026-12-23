import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  PRESENCE_FOCUSED_IDLE_MS,
  PRESENCE_HEARTBEAT_TTL_MS,
  PresenceTracker,
} from "../src/presence.ts";
import { NeevDaemon } from "../src/server.ts";

describe("PresenceTracker & Multi-Device Active/Away Rules", () => {
  it("tracks active vs away transitions across desktop, web, and mobile clients with idle & leave detection", () => {
    const t0 = 1_700_000_000_000;
    const transitions: string[] = [];
    const tracker = new PresenceTracker({
      initialAwaySince: t0 - 2 * 3_600_000,
      onChange: (snap) => transitions.push(`${snap.presence}:${snap.activeClientCount}`),
    });

    assert.equal(tracker.isActive(t0), false);
    assert.equal(tracker.deliverySurface(t0), "away_desk");

    // 1. Desktop opens & focuses -> transitions to active, captures 2h away duration
    const s1 = tracker.reportHeartbeat({
      clientId: "desktop-1",
      surface: "desktop",
      focused: true,
      visible: true,
      lastInteractionAt: t0,
      now: t0,
    });
    assert.equal(s1.presence, "active");
    assert.equal(s1.activeClientCount, 1);
    assert.equal(s1.awaySince, null);
    assert.equal(s1.lastAwayDurationMs, 2 * 3_600_000);
    assert.equal(tracker.deliverySurface(t0), "chat");

    // 2. Mobile also opens while desktop minimizes -> stays active because mobile is active!
    tracker.reportHeartbeat({
      clientId: "mobile-1",
      surface: "mobile",
      focused: true,
      visible: true,
      lastInteractionAt: t0 + 10_000,
      now: t0 + 10_000,
    });
    const s2 = tracker.reportHeartbeat({
      clientId: "desktop-1",
      surface: "desktop",
      focused: false,
      visible: false,
      lastInteractionAt: t0,
      now: t0 + 12_000,
    });
    assert.equal(s2.presence, "active");
    assert.equal(s2.activeClientCount, 1);

    // 3. Mobile leaves -> zero active clients -> immediately transitions to away
    const s3 = tracker.reportLeave("mobile-1", t0 + 15_000);
    assert.equal(s3.presence, "away");
    assert.equal(s3.activeClientCount, 0);
    assert.equal(s3.awaySince, t0 + 15_000);
    assert.equal(tracker.deliverySurface(t0 + 15_000), "away_desk");

    // 4. Desktop re-focuses, then goes idle past PRESENCE_FOCUSED_IDLE_MS -> automatically transitions to away
    tracker.reportHeartbeat({
      clientId: "desktop-1",
      surface: "desktop",
      focused: true,
      visible: true,
      lastInteractionAt: t0 + 120_000,
      now: t0 + 120_000,
    });
    assert.equal(tracker.isActive(t0 + 120_000), true);

    const idleTime = t0 + 120_000 + PRESENCE_FOCUSED_IDLE_MS + 10_000;
    const sIdle = tracker.reportHeartbeat({
      clientId: "desktop-1",
      surface: "desktop",
      focused: true,
      visible: true,
      lastInteractionAt: t0 + 120_000,
      now: idleTime,
    });
    assert.equal(sIdle.presence, "away");
    assert.equal(tracker.deliverySurface(idleTime), "away_desk");

    // 5. Stale heartbeat past TTL expires cleanly
    const tFresh = idleTime + 5_000;
    tracker.reportHeartbeat({
      clientId: "web-1",
      surface: "web",
      focused: true,
      visible: true,
      lastInteractionAt: tFresh,
      now: tFresh,
    });
    assert.equal(tracker.isActive(tFresh), true);
    assert.equal(tracker.isActive(tFresh + PRESENCE_HEARTBEAT_TTL_MS + 1_000), false);
    assert.ok(transitions.length >= 4);
  });
});

describe("Neev v8 Presence-Aware Away Desk & Move-to-Chat E2E", () => {
  it("routes away items to Left Away Desk without polluting Chat, routes active parallel items inline to Chat, and supports Move-to-Chat", async () => {
    const home = mkdtempSync(join(tmpdir(), "neev-presence-e2e-"));
    const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
    const started = await daemon.start({ port: 0 });
    const baseUrl = started.url;
    const fetchJson = async (path: string, init?: RequestInit): Promise<Record<string, any>> => {
      const r = await fetch(`${baseUrl}${path}`, init);
      return (await r.json()) as Record<string, any>;
    };

    try {
      // 1. Daemon starts with 0 active clients -> presence is "away"
      const awayRes = await fetchJson("/api/away-brief");
      assert.equal(awayRes.awayBrief.presence, "away");
      assert.equal(awayRes.awayBrief.awayItems.length, 0);

      // 2. While AWAY: a background worker calls needs_me_raise AND hits ActionGate
      const awayDraft = await daemon.tools.invoke(
        "needs_me_raise",
        {
          kind: "draft_review",
          title: "Overnight draft reply to Priya",
          impact: "Priya asked about Nov 15 delivery while you were away.",
          draft: {
            channel: "gmail",
            recipient: "priya@acme.io",
            subject: "Re: Phase 1 Timeline",
            body: "Hi Priya, Nov 15 works!",
          },
        },
        { origin: "autonomous" },
      );
      assert.equal(awayDraft.ok, true);
      const awayDraftId = (awayDraft.data as { item: { id: string; surface: string } }).item.id;
      assert.equal((awayDraft.data as { item: { surface: string } }).item.surface, "away_desk");

      // ActionGate approval while AWAY (e.g. file_delete)
      const awayGate = await daemon.tools.invoke(
        "file_delete",
        { path: "old-temp.txt" },
        { origin: "autonomous", waitForApproval: false },
      );
      assert.equal(awayGate.status, "waiting_approval");
      assert.ok(awayGate.approvalId);

      // Verify Chat timeline was NOT polluted while away!
      const chatWhileAway = daemon.store.listEvents({ origin: "interactive", limit: 40 });
      assert.equal(chatWhileAway.filter((e) => e.role === "needs_me" || e.role === "approval").length, 0);

      // Verify Away Brief contains BOTH away items!
      const brief1 = await fetchJson("/api/away-brief");
      assert.equal(brief1.awayBrief.awayItems.length, 2);

      // 3. Founder returns & becomes ACTIVE on Desktop
      const hbRes = await fetchJson("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: "desktop-main",
          surface: "desktop",
          focused: true,
          visible: true,
          lastInteractionAt: Date.now(),
        }),
      });
      assert.equal(hbRes.presence, "active");
      assert.equal(hbRes.awayBrief.awayItems.length, 2);

      // 4. While ACTIVE: even a PARALLEL autonomous worker raising Needs Me OR hitting ActionGate goes straight to CHAT!
      const activeParallelNeed = await daemon.tools.invoke(
        "needs_me_raise",
        {
          kind: "decision_choice",
          title: "Parallel worker asks: pick vendor quote",
          impact: "Arrived while founder is actively present in Neev.",
          choices: [
            { id: "a", label: "PackCraft", recommended: true },
            { id: "b", label: "EcoBox" },
          ],
        },
        { origin: "autonomous" },
      );
      assert.equal(activeParallelNeed.ok, true);
      const activeNeedItem = (activeParallelNeed.data as { item: { id: string; surface: string } }).item;
      assert.equal(activeNeedItem.surface, "chat");

      const activeParallelGate = await daemon.tools.invoke(
        "file_delete",
        { path: "active-parallel-delete.txt" },
        { origin: "autonomous", waitForApproval: false },
      );
      assert.equal(activeParallelGate.status, "waiting_approval");
      assert.ok(activeParallelGate.approvalId);

      // Away Desk count MUST still be 2 (active parallel work stayed OUT of Left Away Desk!)
      const brief2 = await fetchJson("/api/away-brief");
      assert.equal(brief2.awayBrief.awayItems.length, 2);

      // Interactive Chat timeline now has BOTH active parallel items inline!
      const chatActive = daemon.store.listEvents({ origin: "interactive", limit: 40 });
      assert.ok(chatActive.some((e) => e.role === "needs_me" && e.meta?.needsMeId === activeNeedItem.id));
      assert.ok(chatActive.some((e) => e.role === "approval" && e.meta?.approvalId === activeParallelGate.approvalId));

      // 5. Move-to-Chat: founder clicks "Move to Chat" on Priya's away draft -> leaves Away Desk, lands in Chat!
      const moveRes = await fetchJson(`/api/needs-me/${encodeURIComponent(awayDraftId)}/move-to-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(moveRes.ok, true);
      assert.equal(moveRes.awayBrief.awayItems.length, 1);

      const chatAfterMove = daemon.store.listEvents({ origin: "interactive", limit: 40 });
      assert.ok(
        chatAfterMove.some(
          (e) => e.role === "needs_me" && e.meta?.needsMeId === awayDraftId && e.meta?.movedFromAway === true,
        ),
      );

      // 6. Move-to-Chat also works seamlessly for an Away ActionGate approval!
      const moveAprRes = await fetchJson(`/api/needs-me/${encodeURIComponent(awayGate.approvalId!)}/move-to-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(moveAprRes.ok, true);
      assert.equal(moveAprRes.awayBrief.awayItems.length, 0);

      const chatAfterAprMove = daemon.store.listEvents({ origin: "interactive", limit: 40 });
      assert.ok(
        chatAfterAprMove.some(
          (e) => e.role === "approval" && e.meta?.approvalId === awayGate.approvalId && e.meta?.movedFromAway === true,
        ),
      );

      // 7. Bootstrap includes awayBrief cleanly
      const boot = await fetchJson("/api/bootstrap");
      assert.ok(boot.awayBrief);
      assert.equal(boot.awayBrief.presence, "active");
      assert.equal(boot.awayBrief.awayItems.length, 0);

      // 8. Leave endpoint cleanly marks user away again
      const leaveRes = await fetchJson("/api/presence/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "desktop-main" }),
      });
      assert.equal(leaveRes.presence, "away");
    } finally {
      await daemon.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
