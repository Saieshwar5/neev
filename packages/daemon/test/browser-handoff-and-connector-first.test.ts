import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";

describe("Browser Handoff Blocking Wait & Connector-First Guardrail", () => {
  it("blocks browser handoff until founder clicks Done — Hand Back, resumes waiting_on_you browser tasks, and blocks mail.google.com when Gmail connector is active", async () => {
    const dir = mkdtempSync(join(tmpdir(), "neev-handoff-guard-"));
    const daemon = new NeevDaemon({
      neevHome: dir,
      replayMode: true,
      browserHandoffWaitMs: 4000,
    });
    try {
      const { url } = await daemon.start({ port: 0 });

      // 1) Connector-First Guardrail: seed active Gmail connector cache
      daemon.store.setKv(
        "connector_cache:gmail",
        JSON.stringify({
          messages: [{ id: "m1", subject: "Test", from: "a@b.com" }],
          updatedAt: Date.now(),
        }),
      );
      const blockedRes = await fetch(`${url}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          verb: "open",
          caller: "agent",
          args: { url: "https://mail.google.com/mail/u/0/#inbox" },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean; text?: string; error?: string }>);
      assert.equal(blockedRes.ok, false);
      assert.match(blockedRes.text ?? "", /native Gmail connector/i);
      assert.match(blockedRes.text ?? "", /gmail_list/);

      // 2) Blocking Browser Handoff: monkey-patch stub browser.execCommand to return a challenge
      (daemon.browser as { execCommand: typeof daemon.browser.execCommand }).execCommand = async () => ({
        ok: true,
        verb: "request-auth",
        tabId: "tab_oauth_1",
        text: "Paused for Google OAuth sign-in",
        challenge: {
          detected: true,
          wall: "oauth",
          oauthProvider: "google",
          reason: "Sign in to Talent500 with Google",
          handoffPrompt: "Complete Google sign-in, then click Done — Hand Back.",
          canOpenCleanChrome: true,
        },
        data: { appName: "Talent500" },
      });

      const startedAt = Date.now();
      const handoffPromise = fetch(`${url}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          verb: "request-auth",
          caller: "agent",
          args: { reason: "Sign in to Talent500" },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean; text?: string; data?: Record<string, unknown> }>);

      // Give server 120ms to register activeHandoff and enter blocking wait
      await new Promise((r) => setTimeout(r, 120));
      const statusRes = await fetch(`${url}/api/browser/status`).then(
        (r) => r.json() as Promise<{ ok: boolean; browser: { activeHandoff?: { tabId: string | null; reason: string } | null } }>,
      );
      assert.ok(statusRes.browser.activeHandoff, "expected activeHandoff on /api/browser/status while waiting");
      assert.match(statusRes.browser.activeHandoff.reason, /Complete Google sign-in/i);

      // Founder clicks "Done — Hand Back"
      const completeRes = await fetch(`${url}/api/browser/handoff-complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: "tab_oauth_1", note: "Signed in!" }),
      }).then((r) => r.json() as Promise<{ ok: boolean; resolvedCount: number }>);
      assert.equal(completeRes.ok, true);
      assert.equal(completeRes.resolvedCount, 1);

      const woke = await handoffPromise;
      const elapsedMs = Date.now() - startedAt;
      assert.ok(elapsedMs >= 100 && elapsedMs < 3500, `expected prompt wake after hand-back, elapsed=${elapsedMs}ms`);
      assert.equal(woke.ok, true);
      assert.equal(woke.data?.handoffCompleted, true);
      assert.match(woke.text ?? "", /Signed in!/);

      // 3) Fallback resume of manually taken-over waiting_on_you browser task (Task #49 scenario)
      const waitingTask = daemon.store.createAgentTask({
        title: "Submit LinkedIn Easy Apply",
        prompt: "Finish LinkedIn Easy Apply",
        origin: "interactive",
        providerId: "replay",
        model: "replay",
      });
      daemon.store.updateAgentTask(waitingTask.id, {
        status: "waiting_on_you",
        question: 'Click "Hand Back" in the browser so I can finish submitting Adept Global.',
        lastProgress: 'Waiting on you: Click "Hand Back" in the browser',
      });

      const fallbackRes = await fetch(`${url}/api/browser/handoff-complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: "All yours!" }),
      }).then((r) => r.json() as Promise<{ ok: boolean; resumedTaskIds: string[] }>);
      assert.equal(fallbackRes.ok, true);
      assert.ok(fallbackRes.resumedTaskIds.includes(waitingTask.id), "expected waiting_on_you browser task to resume");
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
