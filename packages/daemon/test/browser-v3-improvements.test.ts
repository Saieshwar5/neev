import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyRiskyClick,
  findChromium,
  isSensitivePaymentUrl,
  isStrictOAuthUrl,
  parseOAuthContext,
} from "@neev/browser";
import { NeevDaemon } from "../src/server.ts";

const execFileAsync = promisify(execFile);
const NEEV_BROWSER_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/neev-browser");

const RICH_FIXTURE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Neev v3 Test App</title>
<style>
  body { font-family: sans-serif; padding: 20px; }
  #hover-tip { display: none; padding: 6px; background: #eef; }
  #hover-zone:hover + #hover-tip, #hover-tip.shown { display: block; }
  #esc-modal { position: fixed; top: 10px; right: 10px; padding: 12px; background: #ffd; border: 1px solid #990; }
</style>
</head>
<body>
  <h1>Neev v3 Browser Fixture</h1>
  <div id="esc-modal" role="dialog">Press Escape to close me</div>

  <form id="batch-form" onsubmit="event.preventDefault(); saveForm();">
    <input id="f-name" name="name" placeholder="Full Name" />
    <input id="f-city" name="city" placeholder="City" />
    <button id="btn-save" type="submit">Save Profile</button>
  </form>
  <div id="save-status"></div>

  <button id="hover-zone" onmouseenter="document.getElementById('hover-tip').classList.add('shown')">Hover Info</button>
  <div id="hover-tip">Secret Hover Tooltip Revealed</div>

  <button id="btn-async" onclick="setTimeout(() => { document.getElementById('async-out').textContent = 'ASYNC_READY_42'; }, 350)">Load Async</button>
  <div id="async-out"></div>

  <button id="btn-confirm" onclick="document.getElementById('confirm-out').textContent = window.confirm('Confirm ship?') ? 'CONFIRMED_YES' : 'CONFIRMED_NO'">Ship Confirm</button>
  <div id="confirm-out"></div>

  <button id="btn-popup" onclick="window.open('/popup', '_blank')">Open Popup Tab</button>

  <button id="btn-pay" onclick="window.__paid = true; document.getElementById('pay-out').textContent = 'PAID_EXECUTED'">Pay ₹500 Now</button>
  <div id="pay-out"></div>

  <button id="btn-google" onclick="window.__googleClicked = true; document.getElementById('google-out').textContent = 'GOOGLE_CLICKED'">Continue with Google</button>
  <div id="google-out"></div>

  <script>
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        const m = document.getElementById("esc-modal");
        if (m) m.remove();
      }
    });
    async function saveForm() {
      const name = document.getElementById("f-name").value;
      const city = document.getElementById("f-city").value;
      const r = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, city }),
      });
      const d = await r.json();
      document.getElementById("save-status").textContent = "Saved: " + d.name + " in " + d.city;
    }
  </script>
</body>
</html>`;

const SHADOW_LOGIN_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Shadow Login</title></head>
<body>
  <h1>Shadow DOM Login</h1>
  <div id="host"></div>
  <p id="result"></p>
  <script>
    const sr = document.getElementById("host").attachShadow({ mode: "open" });
    sr.innerHTML = \`
      <form id="sf">
        <input id="su" type="email" autocomplete="username" placeholder="Email" />
        <input id="sp" type="password" autocomplete="current-password" placeholder="Password" />
        <button id="sb" type="submit">Sign In</button>
      </form>
    \`;
    sr.getElementById("sf").addEventListener("submit", (e) => {
      e.preventDefault();
      document.getElementById("result").textContent =
        "SHADOW_OK:" + sr.getElementById("su").value + ":" + (sr.getElementById("sp").value.length);
    });
  </script>
</body>
</html>`;

const TWO_STEP_LOGIN_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Two Step Login</title></head>
<body>
  <h1>Two Step Login</h1>
  <form id="step1" onsubmit="event.preventDefault(); showStep2();">
    <input id="email" type="email" autocomplete="email" placeholder="Work Email" />
    <button id="next-btn" type="submit">Next</button>
  </form>
  <form id="step2" style="display:none" onsubmit="event.preventDefault(); finishLogin();">
    <input id="pw" type="password" autocomplete="current-password" placeholder="Password" />
    <button id="signin-btn" type="submit">Sign In</button>
  </form>
  <p id="two-step-out"></p>
  <script>
    function showStep2() {
      document.getElementById("step1").style.display = "none";
      setTimeout(() => {
        document.getElementById("step2").style.display = "block";
      }, 200);
    }
    function finishLogin() {
      document.getElementById("two-step-out").textContent =
        "TWO_STEP_OK:" + document.getElementById("email").value + ":" + document.getElementById("pw").value.length;
    }
  </script>
</body>
</html>`;

describe("Browser v3 Improvements: Safety, Smart Waits, Tab Leases, OAuth Handoff & Vault Hardening", () => {
  const hasChromium = Boolean(findChromium());
  const home = mkdtempSync(join(tmpdir(), "neev-browser-v3-test-"));
  let fixtureServer: Server | null = null;
  let fixtureUrl = "";
  let daemon: NeevDaemon | null = null;
  let apiUrl = "";

  after(async () => {
    try {
      await daemon?.stop();
    } catch {
      // ignore
    }
    try {
      await new Promise<void>((res) => (fixtureServer ? fixtureServer.close(() => res()) : res()));
    } catch {
      // ignore
    }
    try {
      rmSync(home, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("classifies strict OAuth URLs, scopes, sensitive payment URLs, and risky clicks accurately", () => {
    assert.equal(isStrictOAuthUrl("https://accounts.google.com/o/oauth2/v2/auth?client_id=123&scope=openid+email+https://www.googleapis.com/auth/drive.readonly&redirect_uri=https://linear.app/callback"), true);
    assert.equal(isStrictOAuthUrl("https://linear.app/inbox"), false);

    const ctx = parseOAuthContext(
      "https://accounts.google.com/o/oauth2/v2/auth?scope=openid%20email%20https://www.googleapis.com/auth/calendar.events&redirect_uri=https://cal.example.com/cb",
    );
    assert.equal(ctx?.provider, "google");
    assert.equal(ctx?.canOpenCleanChrome, true);
    assert.ok(ctx?.scopes.includes("email"));
    assert.ok(ctx?.scopes.includes("calendar.events"));
    assert.equal(ctx?.appDomain, "cal.example.com");

    assert.equal(isSensitivePaymentUrl("https://checkout.stripe.com/c/pay/cs_test_123"), true);
    assert.equal(isSensitivePaymentUrl("https://api.razorpay.com/v1/checkout"), true);
    assert.equal(isSensitivePaymentUrl("https://example.com/pricing"), false);

    const payRisk = classifyRiskyClick("Pay ₹4,500 Now", "https://shop.example.com/cart", "tab1", "e1");
    assert.equal(payRisk.risky?.kind, "money");

    const delRisk = classifyRiskyClick("Delete Account Permanently", "https://app.example.com/settings", "tab1", "e2");
    assert.equal(delRisk.risky?.kind, "delete");

    const ssoRisk = classifyRiskyClick("Continue with Google", "https://linear.app/login", "tab1", "e3");
    assert.equal(ssoRisk.oauthHandoff?.wall, "oauth");
    assert.equal(ssoRisk.oauthHandoff?.oauthProvider, "google");

    const consentRisk = classifyRiskyClick("Allow", "https://accounts.google.com/signin/oauth/consent", "tab1", "e4");
    assert.equal(consentRisk.oauthHandoff?.wall, "oauth");

    const safeClick = classifyRiskyClick("Save Draft", "https://docs.example.com/edit", "tab1", "e5");
    assert.equal(safeClick.risky, undefined);
    assert.equal(safeClick.oauthHandoff, undefined);
  });

  it("hides legacy browser tools from LLM listings, exposes vault_check_domain, and updates CLI guide", async () => {
    fixtureServer = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/api/profile" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(raw || "{}");
        });
        return;
      }
      if (u.pathname === "/popup") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><head><title>Popup Window</title></head><body><h1>Popup Content OK</h1></body></html>");
        return;
      }
      if (u.pathname === "/page-a") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><head><title>Lease Page A</title></head><body><h1>ALPHA_LEASE_PAGE</h1></body></html>");
        return;
      }
      if (u.pathname === "/page-b") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><head><title>Lease Page B</title></head><body><h1>BETA_LEASE_PAGE</h1></body></html>");
        return;
      }
      if (u.pathname === "/shadow-login") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(SHADOW_LOGIN_HTML);
        return;
      }
      if (u.pathname === "/two-step-login") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(TWO_STEP_LOGIN_HTML);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(RICH_FIXTURE_HTML);
    });
    await new Promise<void>((res) => fixtureServer!.listen(0, "127.0.0.1", () => res()));
    const addr = fixtureServer.address() as { port: number };
    fixtureUrl = `http://127.0.0.1:${addr.port}`;

    daemon = new NeevDaemon({
      neevHome: home,
      replayMode: true,
      enableRealBrowser: hasChromium,
    });
    const started = await daemon.start({ port: 0 });
    apiUrl = started.url;

    const defs = daemon.tools.listDefinitions();
    const names = new Set(defs.map((d) => d.name));
    assert.equal(names.has("browser_cmd"), true);
    assert.equal(names.has("vault_check_domain"), true);
    assert.equal(names.has("vault_blind_fill"), true);
    assert.equal(names.has("browser_open_url"), false, "Legacy browser_open_url should be hidden from LLM");
    assert.equal(names.has("browser_read_page"), false, "Legacy browser_read_page should be hidden from LLM");
    assert.equal(names.has("browser_click"), false, "Legacy browser_click should be hidden from LLM");
    assert.equal(names.has("browser_type"), false, "Legacy browser_type should be hidden from LLM");

    const guide = daemon.tools.renderCliGuide();
    assert.ok(guide.includes("request-auth"));
    assert.ok(guide.includes("check-login"));
    assert.ok(guide.includes("BROWSER & AUTHENTICATION PLAYBOOK"));
  });

  it("supports Vault OAuth metadata, safe /api/vault/check, and unlock rate limiting", async () => {
    // 1. Check before init: safe metadata, no 423
    const preCheck = await (await fetch(`${apiUrl}/api/vault/check?url=${encodeURIComponent("https://linear.app")}`)).json() as {
      ok: boolean;
      initialized: boolean;
      unlocked: boolean;
      matches: unknown[];
    };
    assert.equal(preCheck.ok, true);
    assert.equal(preCheck.initialized, false);
    assert.equal(preCheck.unlocked, false);
    assert.deepEqual(preCheck.matches, []);

    // 2. Init vault & add a metadata-only Google OAuth entry (no password!)
    const initRes = await fetch(`${apiUrl}/api/vault/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masterPassword: "Master-V3-Password!" }),
    });
    assert.equal(initRes.status, 201);

    const addOAuthRes = await fetch(`${apiUrl}/api/vault/credentials`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        domain: "linear.app",
        label: "Linear",
        authMethod: "google_oauth",
        linkedAccount: "founder@neev.dev",
      }),
    });
    assert.equal(addOAuthRes.status, 201);
    const addOAuthJson = await addOAuthRes.json() as { credential: { authMethod: string; linkedAccount: string; trustTier: string } };
    assert.equal(addOAuthJson.credential.authMethod, "google_oauth");
    assert.equal(addOAuthJson.credential.linkedAccount, "founder@neev.dev");
    assert.equal(addOAuthJson.credential.trustTier, "human_only");

    // 3. Safe metadata check via vault_check_domain tool & REST
    const checkRes = await (await fetch(`${apiUrl}/api/vault/check?url=${encodeURIComponent("https://linear.app/inbox")}`)).json() as {
      ok: boolean;
      unlocked: boolean;
      matches: { authMethod?: string; domain: string }[];
    };
    assert.equal(checkRes.ok, true);
    assert.equal(checkRes.unlocked, true);
    assert.equal(checkRes.matches.length, 1);
    assert.equal(checkRes.matches[0]?.authMethod, "google_oauth");

    const toolCheck = await daemon!.tools.invoke("vault_check_domain", { url: "https://linear.app/inbox" }, { origin: "interactive" });
    assert.equal(toolCheck.ok, true);
    assert.ok(toolCheck.summary.includes("google_oauth"));

    // 4. Rate limit after 5 failed unlocks -> 6th returns 429
    await fetch(`${apiUrl}/api/vault/lock`, { method: "POST" });
    for (let i = 0; i < 5; i++) {
      const bad = await fetch(`${apiUrl}/api/vault/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ masterPassword: "wrong-password" }),
      });
      assert.equal(bad.status, 401);
    }
    const throttled = await fetch(`${apiUrl}/api/vault/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masterPassword: "Master-V3-Password!" }),
    });
    assert.equal(throttled.status, 429);

    // Unlock directly on vault instance for subsequent E2E tests
    daemon!.vault.unlock("Master-V3-Password!");
  });

  it("runs smart waits, atomic fill, press, hover, --dialog accept, popup tracking, tab leases, risk guards, and Shadow/2-step blind-fill on Real Chromium", async (t) => {
    if (!hasChromium) {
      t.skip("No Chrome/Chromium binary installed");
      return;
    }

    const runCli = async (args: string[], extraEnv: Record<string, string> = {}) => {
      const { stdout } = await execFileAsync(process.execPath, [NEEV_BROWSER_BIN, ...args], {
        env: { ...process.env, NEEV_API_URL: apiUrl, ...extraEnv },
        timeout: 25_000,
      });
      return stdout.trim();
    };

    // 1. Open fixture & verify <untrusted_data> quarantine on read/extract
    await runCli(["open", fixtureUrl]);
    const readOut = await runCli(["read"]);
    assert.ok(readOut.includes("<untrusted_data source=\"browser:"), "Agent read output must be wrapped in <untrusted_data>");
    assert.ok(readOut.includes("Press Escape to close me"));

    // 2. Press Escape -> closes modal!
    const pressOut = await runCli(["press", "Escape"]);
    assert.ok(pressOut.includes("Pressed Escape"));
    const afterEsc = await runCli(["read"]);
    assert.equal(afterEsc.includes("Press Escape to close me"), false, "Escape key should dismiss modal");

    // 3. Atomic multi-field fill + submit -> fires POST /api/profile & reports mutating NetLog!
    const fillOut = await runCli([
      "fill",
      JSON.stringify({ "Full Name": "Saieshwar", City: "Hyderabad" }),
      "--submit-target",
      "Save Profile",
    ]);
    assert.ok(/batch-filled 2 field\(s\)/i.test(fillOut), `Expected batch fill confirmation, got: ${fillOut}`);
    assert.ok(fillOut.includes("Saved: Saieshwar in Hyderabad") || (await runCli(["read"])).includes("Saved: Saieshwar in Hyderabad"));
    assert.ok(fillOut.includes("POST") && fillOut.includes("/api/profile"), `Expected mutating NetLog in output, got: ${fillOut}`);

    // 4. Hover reveals hover-only tooltip
    const hoverOut = await runCli(["hover", "Hover Info"]);
    assert.ok(hoverOut.includes("Hovered"));
    const afterHover = await runCli(["read"]);
    assert.ok(afterHover.includes("Secret Hover Tooltip Revealed"));

    // 5. Smart condition-based wait --for-text
    await runCli(["click", "Load Async"]);
    const waitOut = await runCli(["wait", "--for-text", "ASYNC_READY_42", "--timeout", "4000"]);
    assert.ok(waitOut.includes("Condition met") && waitOut.includes("ASYNC_READY_42"), `wait --for-text failed: ${waitOut}`);

    // 6. Pre-armed --dialog accept on window.confirm()
    const confirmOut = await runCli(["click", "Ship Confirm", "--dialog", "accept"]);
    assert.ok(confirmOut.includes("CONFIRMED_YES") || (await runCli(["read"])).includes("CONFIRMED_YES"));
    assert.ok(confirmOut.includes("Dialog:") || confirmOut.includes("confirm"));

    // 7. Auto-tracking newly spawned popup tabs (`window.open`) + `close-tab`
    const popupClick = await runCli(["click", "Open Popup Tab"]);
    assert.ok(popupClick.includes("New tab(s) opened") || (await runCli(["tabs"])).includes("/popup"), `Popup should be auto-tracked: ${popupClick}`);
    const tabsBeforeClose = JSON.parse(await runCli(["tabs", "--json"])) as { data: { tabs: { id: string; url: string }[] } };
    const popupTab = tabsBeforeClose.data.tabs.find((tb) => tb.url.includes("/popup"));
    assert.ok(popupTab, "Popup tab must be attached in browser tab list");
    await runCli(["close-tab", popupTab!.id]);

    // 8. Per-task tab leases: task_a and task_b don't clobber each other!
    await runCli(["open", `${fixtureUrl}/page-a`, "--new-tab"], { NEEV_TASK_ID: "task_a" });
    await runCli(["open", `${fixtureUrl}/page-b`, "--new-tab"], { NEEV_TASK_ID: "task_b" });
    const readA = await runCli(["read"], { NEEV_TASK_ID: "task_a" });
    const readB = await runCli(["read"], { NEEV_TASK_ID: "task_b" });
    assert.ok(readA.includes("ALPHA_LEASE_PAGE"), `Task A should stay leased to Page A, got: ${readA}`);
    assert.ok(readB.includes("BETA_LEASE_PAGE"), `Task B should stay leased to Page B, got: ${readB}`);

    // Return to main fixture tab for safety & vault tests
    const allTabs = JSON.parse(await runCli(["tabs", "--json"])) as { data: { tabs: { id: string; url: string }[] } };
    const mainTab = allTabs.data.tabs.find((tb) => tb.url === `${fixtureUrl}/` || tb.url === fixtureUrl);
    assert.ok(mainTab);
    await runCli(["tab", mainTab!.id]);

    // 9. Pre-click safety guard on Pay button + forged `confirmed: true` rejected + Needs Me approval executes click!
    const forgedPay = await (
      await fetch(`${apiUrl}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-Caller": "agent" },
        body: JSON.stringify({ verb: "click", args: { target: "Pay ₹500 Now", confirmed: true }, tabId: mainTab!.id }),
      })
    ).json() as { ok: boolean; riskyAction?: { kind: string }; data?: { needsMeId?: string } };
    assert.equal(forgedPay.ok, false, "Agent must NOT bypass pre-click money guard with forged confirmed: true");
    assert.equal(forgedPay.riskyAction?.kind, "money");
    assert.ok(forgedPay.data?.needsMeId, "Risky click must create an actionable Needs Me card");
    const beforeApprove = await runCli(["read", "--tab", mainTab!.id]);
    assert.equal(beforeApprove.includes("PAID_EXECUTED"), false, "Payment button must not have been clicked before approval");

    // Approve Needs Me card -> executes click cleanly!
    const approvePayRes = await (
      await fetch(`${apiUrl}/api/needs-me/${encodeURIComponent(forgedPay.data!.needsMeId!)}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-UI": "1" },
        body: JSON.stringify({ action: "approve" }),
      })
    ).json() as { ok: boolean; toolResult?: { ok: boolean } };
    assert.equal(approvePayRes.ok, true);
    assert.equal(approvePayRes.toolResult?.ok, true);
    const afterApprove = await runCli(["read", "--tab", mainTab!.id]);
    assert.ok(afterApprove.includes("PAID_EXECUTED"), "Approving Needs Me card must execute the held click");

    // 10. Pre-click Google SSO guard intercepts "Continue with Google" BEFORE clicking -> raises OAuth handoff!
    const googleRes = await (
      await fetch(`${apiUrl}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-Caller": "agent" },
        body: JSON.stringify({ verb: "click", args: { target: "Continue with Google" }, tabId: mainTab!.id }),
      })
    ).json() as { ok: boolean; challenge?: { detected: boolean; wall?: string; oauthProvider?: string; canOpenCleanChrome?: boolean }; data?: { needsMeId?: string } };
    assert.equal(googleRes.challenge?.detected, true);
    assert.equal(googleRes.challenge?.wall, "oauth");
    assert.equal(googleRes.challenge?.oauthProvider, "google");
    assert.equal(googleRes.challenge?.canOpenCleanChrome, true);
    assert.ok(googleRes.data?.needsMeId);
    const needsMeList = await (await fetch(`${apiUrl}/api/needs-me`)).json() as {
      items: { id: string; kind?: string; payload?: { handoff?: { canOpenCleanChrome?: boolean; authMethod?: string } } }[];
    };
    const oauthCard = needsMeList.items.find((i) => i.id === googleRes.data!.needsMeId);
    assert.equal(oauthCard?.kind, "human_handoff");
    assert.equal(oauthCard?.payload?.handoff?.canOpenCleanChrome, true);
    assert.equal(oauthCard?.payload?.handoff?.authMethod, "google_oauth");

    // Hand control back before vault tests
    await fetch(`${apiUrl}/api/browser/handoff-complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Neev-UI": "1" },
      body: JSON.stringify({ tabId: mainTab!.id }),
    });

    // 11. Vault security & multi-step / Shadow DOM blind-fill!
    const askCred = daemon!.vault.addCredential({
      domain: "127.0.0.1",
      label: "Local Test Portal",
      username: "ops@neev.dev",
      password: "SuperSecret-V3-Password!",
      trustTier: "ask",
    });

    // 11a. Shadow DOM login + forged `approvedByHuman: true` from agent MUST be rejected -> creates executable Needs Me card!
    await runCli(["open", `${fixtureUrl}/shadow-login`]);
    const forgedFill = await (
      await fetch(`${apiUrl}/api/vault/blind-fill`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-Caller": "agent" },
        body: JSON.stringify({ credentialId: askCred.id, submit: true, approvedByHuman: true }),
      })
    ).json() as { ok: boolean; action: string; needsMeId?: string };
    assert.equal(forgedFill.ok, false);
    assert.equal(forgedFill.action, "needs_approval", "Forged approvedByHuman: true from agent must be rejected!");
    assert.ok(forgedFill.needsMeId, "Ask-tier blind-fill must raise an executable Needs Me approval card");

    // Approve Needs Me card -> executes blind-fill into Shadow DOM form!
    const approveFill = await (
      await fetch(`${apiUrl}/api/needs-me/${encodeURIComponent(forgedFill.needsMeId!)}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-UI": "1" },
        body: JSON.stringify({ action: "approve" }),
      })
    ).json() as { ok: boolean; toolResult?: { ok: boolean; summary?: string } };
    assert.equal(approveFill.ok, true);
    assert.equal(approveFill.toolResult?.ok, true);
    assert.ok(
      approveFill.toolResult?.summary?.includes("Blind-filled username, password"),
      `Expected blind-fill summary with username & password, got: ${JSON.stringify(approveFill)}`,
    );
    const shadowText = await runCli(["extract", "text"]);
    assert.ok(shadowText.includes("SHADOW_OK:ops@neev.dev:24"), `Shadow DOM blind-fill should fill & submit, got: ${shadowText}`);

    // 11b. Human Autofill works EVEN WHEN tab is `driver: "user"` + 2-step login flow (Email -> Next -> Password)!
    await runCli(["open", `${fixtureUrl}/two-step-login`]);
    const twoStepTabId = daemon!.browser.status().activeTabId!;
    daemon!.browser.setDriver(twoStepTabId, "user"); // Simulate human driving!

    const humanFill = await (
      await fetch(`${apiUrl}/api/vault/blind-fill`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-UI": "1" },
        body: JSON.stringify({ credentialId: askCred.id, tabId: twoStepTabId, submit: true, approvedByHuman: true }),
      })
    ).json() as { ok: boolean; action: string; filledFields?: string[] };
    assert.equal(humanFill.ok, true, `Human blind-fill during driver="user" should succeed, got: ${JSON.stringify(humanFill)}`);
    assert.equal(humanFill.action, "filled");
    assert.ok(humanFill.filledFields?.includes("username"));
    assert.ok(humanFill.filledFields?.includes("password"), `2-step login must fill password after clicking Next, got: ${JSON.stringify(humanFill.filledFields)}`);

    daemon!.browser.setDriver(twoStepTabId, "agent");
    const twoStepOut = await runCli(["extract", "text"]);
    assert.ok(twoStepOut.includes("TWO_STEP_OK:ops@neev.dev:24"), `2-step login form should submit both steps, got: ${twoStepOut}`);

    // 12. Explicit `request-auth` + `handoff-complete` resolves Needs Me card & wakes paused AgentTask!
    const pausedTask = daemon!.store.createAgentTask({
      title: "Connect Notion via Google OAuth",
      prompt: "Open Notion and check team roadmap",
      origin: "interactive",
      providerId: "replay",
      model: "replay-deterministic",
    });
    daemon!.store.updateAgentTask(pausedTask.id, { status: "waiting_on_you", lastProgress: "Waiting for sign-in" });

    const reqAuthOut = await (
      await fetch(`${apiUrl}/api/browser/cmd`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-Caller": "agent", "X-Neev-Task-Id": pausedTask.id },
        body: JSON.stringify({
          verb: "request-auth",
          args: { reason: "Sign in to Notion with Google", authMethod: "google_oauth", appName: "Notion" },
          tabId: twoStepTabId,
        }),
      })
    ).json() as { challenge?: { detected: boolean; wall?: string }; data?: { needsMeId?: string } };
    assert.equal(reqAuthOut.challenge?.detected, true);
    assert.equal(reqAuthOut.challenge?.wall, "oauth");
    assert.ok(reqAuthOut.data?.needsMeId);

    // Tab should now be driver="user"
    const tabWhilePaused = daemon!.browser.status().tabs.find((tb) => tb.id === twoStepTabId);
    assert.equal(tabWhilePaused?.driver, "user");

    // Founder clicks "Done — Hand Back" -> POST /api/browser/handoff-complete
    const doneRes = await (
      await fetch(`${apiUrl}/api/browser/handoff-complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neev-UI": "1" },
        body: JSON.stringify({ tabId: twoStepTabId, note: "Signed in to Notion" }),
      })
    ).json() as { ok: boolean; resolvedCount: number; resumedTaskIds: string[] };
    assert.equal(doneRes.ok, true);
    assert.ok(doneRes.resolvedCount >= 1);
    assert.ok(doneRes.resumedTaskIds.includes(pausedTask.id), "Handoff completion must resume linked paused task");

    const tabAfterDone = daemon!.browser.status().tabs.find((tb) => tb.id === twoStepTabId);
    assert.equal(tabAfterDone?.driver, "agent");
    const resolvedCard = daemon!.store.getNeedsMeItem(reqAuthOut.data!.needsMeId!);
    assert.equal(resolvedCard?.status, "resolved");
  });
});
