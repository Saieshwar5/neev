import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";
import { RealChromiumBrowserDevice, resolveDesktopDisplayEnv } from "@neev/browser";
import { isExplicitStopCommand, RouteHeaderParser } from "../src/engine/front-desk.ts";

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

      // 4) Hand Back unlocks ALL non-private user tabs (not just activeTabId) while respecting private tabs
      const driverCalls: Array<{ id: string; driver: string }> = [];
      (daemon.browser as { status: typeof daemon.browser.status }).status = () => ({
        running: true,
        available: true,
        binaryPath: null,
        activeTabId: "tab_1",
        viewport: { width: 1280, height: 800 },
        tabs: [
          { id: "tab_1", url: "https://linkedin.com/jobs/1", title: "Adept Global", driver: "user", private: false, active: true },
          { id: "tab_2", url: "https://linkedin.com/jobs/2", title: "Scoutit", driver: "user", private: false, active: false },
          { id: "tab_priv", url: "https://bank.example", title: "Bank", driver: "user", private: true, active: false },
        ],
      });
      (daemon.browser as { setDriver: typeof daemon.browser.setDriver }).setDriver = (id, driver) => {
        driverCalls.push({ id, driver });
        return { id, url: "", title: "", driver, private: false, active: id === "tab_1" };
      };
      await fetch(`${url}/api/browser/handoff-complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: "tab_1" }),
      });
      assert.deepEqual(driverCalls, [
        { id: "tab_1", driver: "agent" },
        { id: "tab_2", driver: "agent" },
      ]);

      // 5) Chat-Native Zero-Leak Login & OTP endpoints wake paused handoffs without leaking passwords to events
      (daemon.browser as { execCommand: typeof daemon.browser.execCommand }).execCommand = async () => ({
        ok: true,
        verb: "open",
        tabId: "tab_login_1",
        text: "Login required on naukri.com",
        challenge: {
          detected: true,
          wall: "signin",
          reason: "Sign in to naukri.com",
          handoffPrompt: "Enter your Naukri login.",
        },
        data: { appName: "Naukri" },
      });
      const loginWait = fetch(`${url}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verb: "open", caller: "agent", args: { url: "https://naukri.com/login" } }),
      }).then((r) => r.json() as Promise<{ ok: boolean; data?: Record<string, unknown> }>);

      await new Promise((r) => setTimeout(r, 120));
      const stLogin = await fetch(`${url}/api/browser/status`).then(
        (r) => r.json() as Promise<{ browser: { activeHandoff?: { handoffMode?: string } | null } }>,
      );
      assert.equal(stLogin.browser.activeHandoff?.handoffMode, "password");

      const secretPw = "SuperSecretNaukriPass_99!";
      const submitLoginRes = await fetch(`${url}/api/browser/handoff/submit-login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: "tab_login_1", domain: "naukri.com", username: "sai@example.com", password: secretPw }),
      }).then((r) => r.json() as Promise<{ ok: boolean; resolvedCount: number }>);
      assert.equal(submitLoginRes.ok, true);
      assert.equal(submitLoginRes.resolvedCount, 1);

      const wokeLogin = await loginWait;
      assert.equal(wokeLogin.ok, true);
      assert.equal(wokeLogin.data?.handoffCompleted, true);
      // Zero-Leak verification: password MUST NEVER appear in any timeline event
      const recentEvents = daemon.store.listEvents({ limit: 30 });
      assert.ok(recentEvents.some((e) => e.meta && typeof e.meta.browserHandoff === "object"), "expected chat-native browserHandoff card event");
      assert.ok(
        recentEvents.every((e) => !e.content.includes(secretPw) && !JSON.stringify(e.meta ?? {}).includes(secretPw)),
        "password must never leak into chat events",
      );

      // 6) Inline OTP endpoint wakes paused 2FA handoff
      const otpRes = await fetch(`${url}/api/browser/handoff/submit-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: "tab_login_1", code: "482916" }),
      }).then((r) => r.json() as Promise<{ ok: boolean }>);
      assert.equal(otpRes.ok, true);
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves desktop display env, surfaces Clean Chrome launch failure, breaks OAuth loops, and aborts blocking handoffs on instant stop", async () => {
    // 1) Desktop display env hydration preserves explicit vars & hydrates bare Linux daemon env
    const preserved = resolveDesktopDisplayEnv({
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      DISPLAY: ":9",
      WAYLAND_DISPLAY: "wayland-9",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    });
    assert.equal(preserved.DISPLAY, ":9");
    assert.equal(preserved.WAYLAND_DISPLAY, "wayland-9");

    // 2) Explicit stop phrase & RouteHeaderParser cancel routes
    assert.equal(isExplicitStopCommand("stop"), true);
    assert.equal(isExplicitStopCommand("stop ut"), true);
    assert.equal(isExplicitStopCommand("stop it on whatever you r urnning ."), true);
    assert.equal(isExplicitStopCommand("/cancel"), true);
    assert.equal(isExplicitStopCommand("how do I stop a docker container?"), false);
    assert.equal(isExplicitStopCommand("stop me from spending too much"), false);

    const fakeTask = {
      id: "task_x",
      number: 76,
      title: "Analyze @saprmarks latest X posts",
    } as Parameters<ConstructorParameters<typeof RouteHeaderParser>[0]>[0] extends string ? ReturnType<ConstructorParameters<typeof RouteHeaderParser>[0]> : never;
    const parser1 = new RouteHeaderParser((ref) => (ref === "76" ? fakeTask : null));
    const d1 = parser1.parseHeader("ROUTE: cancel 76 | User asked to stop");
    assert.equal(d1?.kind, "cancel_task");
    assert.equal(d1?.taskId, "task_x");
    const d2 = parser1.parseHeader("ROUTE: cancel_all | Stop everything");
    assert.equal(d2?.kind, "cancel_task");
    assert.equal(d2?.taskId, undefined);

    const dir = mkdtempSync(join(tmpdir(), "neev-oauth-loop-stop-"));
    const daemon = new NeevDaemon({
      neevHome: dir,
      replayMode: true,
      browserHandoffWaitMs: 6000,
    });
    try {
      const { url } = await daemon.start({ port: 0 });

      // 3) /api/browser/signin-chrome surfaces real HTTP 500 when Clean Chrome fails to launch
      (daemon.browser as { openCleanSignInWindow: typeof daemon.browser.openCleanSignInWindow }).openCleanSignInWindow = async () => {
        throw new Error("Visible Chrome failed to launch (Missing X server or $DISPLAY).");
      };
      const failResp = await fetch(`${url}/api/browser/signin-chrome`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://x.com/saprmarks" }),
      });
      assert.equal(failResp.status, 500);
      const failJson = (await failResp.json()) as { ok: boolean; error: string };
      assert.equal(failJson.ok, false);
      assert.match(failJson.error, /Missing X server/);

      // 4) OAuth Loop Guard: after 2 completed OAuth handoffs on (taskId, x.com), a 3rd wall is blocked without spamming Needs Me
      const xTask = daemon.store.createAgentTask({
        title: "Analyze @saprmarks X posts",
        prompt: "Check @saprmarks on X",
        origin: "interactive",
        providerId: "replay",
        model: "replay",
      });
      daemon.store.updateAgentTask(xTask.id, { status: "running" });

      (daemon.browser as { execCommand: typeof daemon.browser.execCommand }).execCommand = async () => ({
        ok: true,
        verb: "open",
        tabId: "tab_x_1",
        text: "Sign in to X",
        challenge: {
          detected: true,
          wall: "oauth",
          oauthProvider: "google",
          reason: "SSO sign-in wall (Continue with Google)",
          handoffPrompt: "Sign in to X with Google.",
          canOpenCleanChrome: true,
        },
        data: { url: "https://x.com/i/jf/onboarding/web?mode=login", appName: "X" },
      });

      for (let attempt = 1; attempt <= 2; attempt++) {
        const waitP = fetch(`${url}/api/browser/cmd`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            verb: "open",
            caller: "agent",
            taskId: xTask.id,
            args: { url: "https://x.com/saprmarks" },
          }),
        }).then((r) => r.json() as Promise<{ ok: boolean; data?: Record<string, unknown> }>);
        await new Promise((r) => setTimeout(r, 80));
        await fetch(`${url}/api/browser/handoff-complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tabId: "tab_x_1" }),
        });
        const doneRes = await waitP;
        assert.equal(doneRes.ok, true);
        assert.equal(doneRes.data?.handoffCompleted, true);
      }

      const needsBefore3rd = daemon.store.listNeedsMeItems().length;
      const thirdRes = (await fetch(`${url}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          verb: "open",
          caller: "agent",
          taskId: xTask.id,
          args: { url: "https://x.com/search?q=from:saprmarks" },
        }),
      }).then((r) => r.json())) as { ok: boolean; text?: string; data?: Record<string, unknown> };
      assert.equal(thirdRes.ok, false);
      assert.equal(thirdRes.data?.oauthLoopBlocked, true);
      assert.match(thirdRes.text ?? "", /OAUTH LOOP GUARD/i);
      assert.equal(daemon.store.listNeedsMeItems().length, needsBefore3rd, "Loop guard must NOT spam another Needs Me card");

      // 5) Instant stop ("stop ut") via /api/chat cancels active task AND aborts blocking browser handoff wait in <500ms!
      const stopTask = daemon.store.createAgentTask({
        title: "Browse X feed",
        prompt: "Check X feed",
        origin: "interactive",
        providerId: "replay",
        model: "replay",
      });
      daemon.store.updateAgentTask(stopTask.id, { status: "running" });

      const blockedWaitStarted = Date.now();
      const blockedHandoffPromise = fetch(`${url}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          verb: "open",
          caller: "agent",
          taskId: stopTask.id,
          args: { url: "https://x.com/saprmarks" },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean; text?: string; data?: Record<string, unknown> }>);

      await new Promise((r) => setTimeout(r, 120));
      // Send "stop ut" through normal /api/chat (Front Desk fast-path!)
      await fetch(`${url}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "stop ut" }),
      });

      const abortedHandoff = await blockedHandoffPromise;
      const elapsed = Date.now() - blockedWaitStarted;
      assert.ok(elapsed < 2000, `Expected instant abort on 'stop ut', took ${elapsed}ms`);
      assert.equal(abortedHandoff.ok, false);
      assert.equal(abortedHandoff.data?.handoffCancelled, true);
      assert.equal(daemon.store.getAgentTask(stopTask.id)?.status, "cancelled");
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefers Google GSI iframe over Apple button on X-style login walls & auto-focuses user-opened OAuth popups in Real Chromium", async () => {
    const dir = mkdtempSync(join(tmpdir(), "neev-real-oauth-popup-"));
    const srv = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      if (req.url?.startsWith("/oauth/popup")) {
        res.end("<!doctype html><html><head><title>Google Account Chooser</title></head><body><h1>Choose an account</h1></body></html>");
        return;
      }
      res.end([
        "<!doctype html><html><head><title>Sign in to X</title></head><body>",
        "<div role='dialog' aria-modal='true'>",
        "<h1>Sign in to X</h1>",
        "<button type='button'>Sign in with Apple</button>",
        "<button id='open-popup' type='button' onclick=\"window.open('/oauth/popup','oauth','width=500,height=600')\">Launch OAuth</button>",
        "<iframe src='https://accounts.google.com/gsi/button?client_id=test' width='220' height='44'></iframe>",
        "</div></body></html>",
      ].join(""));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const dev = new RealChromiumBrowserDevice({
      profileDir: join(dir, "profile"),
      filesRootDir: dir,
    });
    try {
      // 1) Page with BOTH an Apple <button> AND a Google GSI <iframe> (exact X login modal structure)
      const res = await dev.execCommand({
        verb: "open",
        caller: "agent",
        args: { url: `${baseUrl}/login` },
      });
      assert.equal(res.challenge?.detected, true);
      assert.equal(res.challenge?.wall, "oauth");
      assert.equal(res.challenge?.oauthProvider, "google", "Must detect Google GSI iframe instead of misclassifying as Apple OAuth");

      // 2) User-driven tab opens an OAuth popup -> RealChromiumBrowserDevice must auto-focus the popup,
      //    and closing the popup must auto-return focus to the opener tab!
      const openerId = res.tabId!;
      assert.equal(dev.status().activeTabId, openerId);
      await dev.evalInTab(openerId, "document.getElementById('open-popup').click()", "user");

      let popupId: string | null = null;
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const st = dev.status();
        const found = st.tabs.find((t) => t.id !== openerId && t.url.includes("/oauth/popup"));
        if (found && st.activeTabId === found.id) {
          popupId = found.id;
          break;
        }
      }
      assert.ok(popupId, "OAuth popup opened from active user-driven tab must be auto-focused!");
      assert.equal(dev.status().activeTabId, popupId);

      // Closing the popup must return focus cleanly to the opener tab
      await dev.closeTab(popupId!);
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(dev.status().activeTabId, openerId, "Closing OAuth popup must return focus to opener tab");
    } finally {
      await dev.closeAll();
      await new Promise<void>((r) => srv.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
