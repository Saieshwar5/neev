import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";

describe("Pass 3C STUDIO & Living Custom Apps E2E", () => {
  const home = mkdtempSync(join(tmpdir(), "neev-studio-apps-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  let baseUrl = "";

  after(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  it("boots daemon with starter unit-economics custom app in bootstrap & /api/apps", async () => {
    const info = await daemon.start({ host: "127.0.0.1", port: 0 });
    baseUrl = info.url;

    const boot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as {
      customApps: { id: string; name: string }[];
      tools: { name: string }[];
    };
    assert.ok(Array.isArray(boot.customApps));
    assert.ok(boot.customApps.some((a) => a.id === "unit-economics"), "unit-economics starter app should be seeded");
    assert.ok(boot.tools.some((t) => t.name === "app_create_or_update"), "app_create_or_update tool should be registered");
  });

  it("STUDIO API saves, lists, reads, rejects path traversal, and deletes files in ~/neev/files/", async () => {
    // Save a CSV file inside nested folder
    const putRes = await fetch(`${baseUrl}/api/studio/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "reports/q4-metrics.csv",
        content: "SKU,Units,Revenue\nBottle-1L,120,2400\nCup-350ml,85,1275\n",
      }),
    });
    assert.equal(putRes.status, 200);

    // List files
    const list = (await (await fetch(`${baseUrl}/api/studio/files`)).json()) as {
      ok: boolean;
      files: { path: string; ext: string }[];
    };
    assert.equal(list.ok, true);
    assert.ok(list.files.some((f) => f.path === "reports/q4-metrics.csv" && f.ext === ".csv"));

    // Read file
    const read = (await (await fetch(`${baseUrl}/api/studio/file?path=${encodeURIComponent("reports/q4-metrics.csv")}`)).json()) as {
      ok: boolean;
      content: string;
      isBinary: boolean;
    };
    assert.equal(read.ok, true);
    assert.equal(read.isBinary, false);
    assert.match(read.content, /Bottle-1L,120,2400/);

    // Reject path traversal outside ~/neev/files/
    const badRes = await fetch(`${baseUrl}/api/studio/file?path=${encodeURIComponent("../../etc/passwd")}`);
    assert.equal(badRes.status, 500);

    // Delete file
    const delRes = await fetch(`${baseUrl}/api/studio/file?path=${encodeURIComponent("reports/q4-metrics.csv")}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);

    const listAfter = (await (await fetch(`${baseUrl}/api/studio/files`)).json()) as {
      files: { path: string }[];
    };
    assert.equal(listAfter.files.some((f) => f.path === "reports/q4-metrics.csv"), false);
  });

  it("APPS runtime compiles unit-economics via esbuild, persists SQLite state, and creates new custom apps via Kiran tool", async () => {
    // Compile starter app bundle
    const bundleRes = (await (await fetch(`${baseUrl}/api/apps/unit-economics/bundle?theme=limestone`)).json()) as {
      ok: boolean;
      html: string;
    };
    assert.equal(bundleRes.ok, true);
    assert.match(bundleRes.html, /window\.neevBridge/);
    assert.match(bundleRes.html, /Unit Economics &amp; Margin Simulator/);

    // Persist and read back custom app state
    const putState = await fetch(`${baseUrl}/api/apps/unit-economics/state`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: { aov: 1499, cac: 240 } }),
    });
    assert.equal(putState.status, 200);

    const getState = (await (await fetch(`${baseUrl}/api/apps/unit-economics/state`)).json()) as {
      ok: boolean;
      state: { aov: number; cac: number };
    };
    assert.equal(getState.ok, true);
    assert.equal(getState.state.aov, 1499);
    assert.equal(getState.state.cac, 240);

    // Invoke Kiran's `app_create_or_update` tool directly
    const toolRes = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "app_create_or_update",
          args: {
            id: "launch-checklist",
            name: "Launch Checklist",
            icon: "✓",
            description: "Bespoke founder launch checklist",
            entryFile: "App.tsx",
            code: `const root = document.getElementById("root")!;
root.innerHTML = '<h2>Launch Checklist Ready</h2><button id="ask">Ask Kiran</button>';
document.getElementById("ask")!.onclick = () => window.neevBridge.askKiran("Review launch checklist");`,
          },
        }),
      })
    ).json()) as { ok: boolean };
    assert.equal(toolRes.ok, true);

    // Verify new custom app compiles cleanly via esbuild
    const customBundle = (await (await fetch(`${baseUrl}/api/apps/launch-checklist/bundle?theme=basalt`)).json()) as {
      ok: boolean;
      html: string;
    };
    assert.equal(customBundle.ok, true);
    assert.match(customBundle.html, /Launch Checklist Ready/);
    assert.match(customBundle.html, /--bg: #171412/);

    // Clean up custom app via DELETE
    const delApp = await fetch(`${baseUrl}/api/apps/launch-checklist`, { method: "DELETE" });
    assert.equal(delApp.status, 200);
  });
});
