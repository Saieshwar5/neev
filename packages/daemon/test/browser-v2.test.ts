import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findChromium } from "@neev/browser";
import { NeevDaemon } from "../src/server.ts";

const execFileAsync = promisify(execFile);
const NEEV_BROWSER_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/neev-browser");

const FIXTURE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Neev Supplier Portal</title>
<style>
  body { font-family: sans-serif; padding: 20px; }
  #cookie-overlay {
    position: fixed; inset: 0; background: rgba(0,0,0,0.65); z-index: 9999;
    display: flex; align-items: center; justify-content: center;
  }
  .modal-box { background: #fff; padding: 24px; border-radius: 6px; width: 340px; }
</style>
</head>
<body>
  <div id="cookie-overlay" role="dialog" aria-label="Cookie preferences">
    <div class="modal-box">
      <h2>We use cookies</h2>
      <p>Accept cookies to continue using Supplier Portal.</p>
      <button id="btn-accept" onclick="document.getElementById('cookie-overlay').remove()">Accept all</button>
    </div>
  </div>

  <h1>Rajkot Supplier RFQ</h1>
  <form id="rfq-form" onsubmit="event.preventDefault(); submitRfq();">
    <label for="sku">SKU Name</label>
    <input id="sku" name="sku" type="text" placeholder="Enter SKU" />

    <label for="finish">Finish</label>
    <select id="finish" name="finish">
      <option value="brushed">Brushed Steel</option>
      <option value="terracotta">Matte Terracotta</option>
      <option value="basalt">Basalt Black</option>
    </select>

    <button id="btn-quote" type="submit">Fetch Quote</button>
  </form>

  <div id="quote-out" aria-live="polite"></div>

  <table>
    <thead><tr><th>Vendor</th><th>MOQ</th><th>Price</th></tr></thead>
    <tbody>
      <tr><td>Rajkot Steel</td><td>500</td><td>INR 385</td></tr>
      <tr><td>Pune Pack</td><td>1000</td><td>INR 42</td></tr>
    </tbody>
  </table>

  <div id="shadow-host"></div>

  <script>
    const host = document.getElementById("shadow-host");
    const sr = host.attachShadow({ mode: "open" });
    sr.innerHTML = '<button id="shadow-btn">Shadow Confirm</button><span id="shadow-msg"></span>';
    sr.getElementById("shadow-btn").onclick = () => {
      sr.getElementById("shadow-msg").textContent = "Shadow Confirmed!";
    };

    async function submitRfq() {
      const sku = document.getElementById("sku").value;
      const finish = document.getElementById("finish").value;
      const r = await fetch("/api/quote?sku=" + encodeURIComponent(sku) + "&finish=" + encodeURIComponent(finish));
      const d = await r.json();
      document.getElementById("quote-out").textContent = "Quote Ready: " + d.sku + " / " + d.finish + " @ " + d.price;
    }
  </script>
</body>
</html>`;

const LOGIN_WALL_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Sign in to Supplier Portal</title></head>
<body>
  <h1>Sign in to your account</h1>
  <form>
    <input type="email" name="email" placeholder="Work email" />
    <input type="password" name="password" placeholder="Password" />
    <button type="submit">Sign in</button>
  </form>
</body>
</html>`;

describe("Pass 5 Real-Chromium Browser Engine v2 & neev-browser CLI E2E", () => {
  const hasChromium = Boolean(findChromium());
  const home = mkdtempSync(join(tmpdir(), "neev-browser-v2-test-"));
  let fixtureServer: Server | null = null;
  let fixtureUrl = "";
  let daemon: NeevDaemon | null = null;
  let baseUrl = "";

  after(async () => {
    if (daemon) await daemon.stop();
    if (fixtureServer) await new Promise<void>((r) => fixtureServer!.close(() => r()));
    rmSync(home, { recursive: true, force: true });
  });

  async function runCli(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync(process.execPath, [NEEV_BROWSER_BIN, ...args], {
      env: { ...process.env, NEEV_API_URL: baseUrl },
      timeout: 25_000,
    });
  }

  it("drives real Chromium via neev-browser CLI: dismiss overlay, AXTree refs, type/select/click diff, Shadow DOM, extract, Set-of-Marks, NetLog & Challenge->NeedsMe", async (t) => {
    if (!hasChromium) {
      t.skip("No system Chromium binary installed");
      return;
    }

    // 1. Start local fixture server
    fixtureServer = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/api/quote") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            sku: u.searchParams.get("sku") || "unknown",
            finish: u.searchParams.get("finish") || "brushed",
            price: "INR 382",
          }),
        );
        return;
      }
      if (u.pathname === "/login") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(LOGIN_WALL_HTML);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIXTURE_HTML);
    });
    await new Promise<void>((r) => fixtureServer!.listen(0, "127.0.0.1", () => r()));
    const addr = fixtureServer.address();
    assert.ok(addr && typeof addr === "object");
    fixtureUrl = `http://127.0.0.1:${addr.port}`;

    // 2. Start NeevDaemon with real Chromium enabled
    daemon = new NeevDaemon({ neevHome: home, replayMode: true, enableRealBrowser: true });
    const info = await daemon.start({ host: "127.0.0.1", port: 0 });
    baseUrl = info.url;

    // 3. `neev-browser open` -> loads page & assigns stable eN refs
    const openOut = await runCli(["open", `${fixtureUrl}/`]);
    assert.match(openOut.stdout, /Neev Supplier Portal/);
    assert.match(openOut.stdout, /e\d+/);

    // 4. `neev-browser dismiss` -> clears blocking cookie overlay cleanly!
    const disOut = await runCli(["dismiss"]);
    assert.match(disOut.stdout.toLowerCase(), /dismiss|closed|accept|cleared|cookie/);

    // 5. `neev-browser form` -> sees SKU input, Finish select, Fetch Quote button
    const formOut = await runCli(["form"]);
    assert.match(formOut.stdout, /SKU Name|sku/i);
    assert.match(formOut.stdout, /Finish|finish/i);

    // 6. `neev-browser type` + `select` + `click` (using semantic labels or eN refs, with --pace fast)
    const typeOut = await runCli(["type", "SKU Name", "Flask-1L", "--pace", "fast"]);
    assert.match(typeOut.stdout, /Typed 8 char/);

    const selOut = await runCli(["select", "Finish", "Matte Terracotta", "--pace", "fast"]);
    assert.match(selOut.stdout, /Matte Terracotta/);

    const clickOut = await runCli(["click", "Fetch Quote", "--pace", "fast"]);
    assert.match(clickOut.stdout, /Clicked/);

    // Verify quote XHR updated page + NetLog recorded `/api/quote`
    const readAfter = await runCli(["read"]);
    assert.match(readAfter.stdout, /Quote Ready: Flask-1L \/ terracotta @ INR 382/);

    const netOut = await runCli(["net"]);
    assert.match(netOut.stdout, /\/api\/quote/);

    // 7. Shadow DOM button click via `find` + `click`
    const findShadow = await runCli(["find", "Shadow Confirm"]);
    assert.match(findShadow.stdout, /Shadow Confirm/);
    const shadowClick = await runCli(["click", "Shadow Confirm", "--pace", "fast"]);
    assert.match(shadowClick.stdout, /Shadow Confirmed!|Clicked/);

    // 8. Structured table extraction (`neev-browser extract tables`)
    const extOut = await runCli(["extract", "tables"]);
    assert.match(extOut.stdout, /Rajkot Steel/);
    assert.match(extOut.stdout, /INR 385/);

    // 9. Set-of-Marks visual screenshot (`neev-browser see --marks`)
    const seeOut = await runCli(["see", "--marks"]);
    assert.match(seeOut.stdout, /Set-of-Marks/);
    const pathMatch = /~\/neev\/files\/(\.annotations\/see-\d+\.png)/.exec(seeOut.stdout);
    assert.ok(pathMatch, `Expected saved screenshot path in output: ${seeOut.stdout}`);
    assert.ok(existsSync(join(home, "files", pathMatch[1]!)));

    // 10. Sign-In Wall Challenge -> auto-hands off to user & raises `Needs Me` card!
    const loginOut = await runCli(["open", `${fixtureUrl}/login`]);
    assert.match(loginOut.stdout, /HUMAN HANDOFF REQUIRED/);

    const needsRes = (await (await fetch(`${baseUrl}/api/needs-me`)).json()) as {
      items: { title: string; rightTarget?: { app: string } }[];
    };
    assert.ok(
      needsRes.items.some((i) => i.title.includes("Browser needs you") && i.rightTarget?.app === "browser"),
      "Expected Challenge detection to raise a Needs Me card pointing to WEB",
    );
  });
});
