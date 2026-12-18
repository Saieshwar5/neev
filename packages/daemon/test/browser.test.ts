import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChromium, RealChromiumBrowserDevice } from "@neev/browser";

test("Pass 3B Shared Real Chromium Browser: launches via --remote-debugging-pipe, captures JPEG, enforces Take Over & Private Tab shields", async (t) => {
  if (!findChromium()) {
    t.skip("No Chromium binary available in environment");
    return;
  }

  // Local test webpage with a clickable button that updates heading text
  const pageServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Neev Shared Browser Test</title></head>
      <body style="font-family:sans-serif;padding:32px">
        <h1 id="status">Hello from Neev Test Page</h1>
        <button id="go" onclick="document.getElementById('status').innerText='Button Clicked Live!'">Click Me Now</button>
      </body></html>`);
  });
  await new Promise<void>((r) => pageServer.listen(0, "127.0.0.1", () => r()));
  const pAddr = pageServer.address();
  const testUrl = `http://127.0.0.1:${typeof pAddr === "object" && pAddr ? pAddr.port : 0}/`;

  const profileDir = mkdtempSync(join(tmpdir(), "neev-browser-test-"));
  const browser = new RealChromiumBrowserDevice({ profileDir });

  try {
    const tab = await browser.openTab(testUrl, { driver: "user" });
    await new Promise((r) => setTimeout(r, 900));

    // 1. Capture live JPEG screenshot
    const shot = await browser.captureScreenshot(tab.id);
    assert.ok(shot.dataBase64.length > 500, "Captured real JPEG screenshot from Chromium");

    // 2. Read structured page text & clickable buttons
    const snap = await browser.readPage(tab.id, "agent");
    assert.equal(snap.title, "Neev Shared Browser Test");
    assert.ok(snap.text.includes("Hello from Neev Test Page"));
    assert.ok(snap.elements.some((e) => e.label.includes("Click Me Now")));

    // 3. Take Over shield: while driver === "user", agent click MUST be blocked!
    await assert.rejects(
      () => browser.clickByQuery(tab.id, "Click Me Now", "agent"),
      /Take Over/,
    );

    // 4. Private Tab shield: when private === true, agent read MUST be blocked!
    browser.setPrivate(tab.id, true);
    await assert.rejects(
      () => browser.readPage(tab.id, "agent"),
      /Private/,
    );

    // 5. Hand back to Kiran (private=false, driver="agent") -> agent click succeeds live!
    browser.setPrivate(tab.id, false);
    browser.setDriver(tab.id, "agent");
    const clicked = await browser.clickByQuery(tab.id, "Click Me Now", "agent");
    assert.ok(clicked.clicked.includes("Click Me Now"));
    await new Promise((r) => setTimeout(r, 250));
    const after = await browser.readPage(tab.id, "agent");
    assert.ok(after.text.includes("Button Clicked Live!"), "DOM updated after real CDP click");
  } finally {
    await browser.closeAll();
    await new Promise<void>((r) => pageServer.close(() => r()));
    rmSync(profileDir, { recursive: true, force: true });
  }
});
