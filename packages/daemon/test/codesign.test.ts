import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LockedUiElement, UiFeedbackChip } from "@neev/core";
import {
  BeforeAfterStore,
  buildMoveGhostDescriptor,
  findChromium,
  formatFeedbackChipsForPrompt,
  RealChromiumBrowserDevice,
} from "@neev/browser";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("Universal 8-Tool Human-to-Agent UI Co-Design Engine", () => {
  it("buildMoveGhostDescriptor computes exact spatial intent, zones, and deltas", () => {
    const move = buildMoveGhostDescriptor(
      "button#export",
      "Export",
      { x: 24, y: 610, width: 96, height: 36 },
      { x: 910, y: 48, width: 140, height: 36 },
      { width: 1280, height: 800 },
    );

    assert.equal(move.fromZone, "bottom-left");
    assert.equal(move.toZone, "top-right");
    assert.equal(
      move.summary,
      "Moved <button 'Export'> from bottom-left (24, 610) -> top-right (910, 48); width 96px -> 140px",
    );
    assert.deepEqual(move.delta, {
      dx: 886,
      dy: -562,
      dw: 44,
      dh: 0,
      dxPct: 69.2,
      dyPct: -70.3,
    });

    const resizeOnly = buildMoveGhostDescriptor(
      "div.card",
      "Pricing Card",
      { x: 500, y: 320, width: 280, height: 160 },
      { x: 500, y: 320, width: 340, height: 220 },
      { width: 1280, height: 800 },
    );
    assert.equal(resizeOnly.fromZone, "center");
    assert.equal(resizeOnly.toZone, "center");
    assert.match(resizeOnly.summary, /^Resized <div 'Pricing Card'> at center \(500, 320\); width 280px -> 340px, height 160px -> 220px$/);
  });

  it("formatFeedbackChipsForPrompt formats all 8 feedback kinds and hard locked elements", () => {
    assert.equal(formatFeedbackChipsForPrompt([], []), "");

    const now = Date.now();
    // Intentionally supply badges out of order to verify deterministic badge ordering (#1..#8)
    const chips: UiFeedbackChip[] = [
      {
        id: "c8",
        badge: 8,
        kind: "doc_selection",
        label: "Pricing Table · B2:D6",
        source: "document",
        filePath: "workspace/docs/pricing.xlsx",
        rangeLabel: "Sheet1!B2:D6",
        selectionText: "Unit Cost | GST 18% | Margin",
        note: "Add 3 MOQ tier columns with live formulas",
        createdAt: now,
      },
      {
        id: "c1",
        badge: 1,
        kind: "pick",
        label: "Hero Headline",
        source: "browser",
        url: "http://127.0.0.1:4747/",
        selector: "h1.hero-title",
        axRef: "e12",
        tag: "h1",
        rect: { x: 40, y: 80, width: 520, height: 64 },
        note: "Tighten tracking slightly",
        createdAt: now,
      },
      {
        id: "c2",
        badge: 2,
        kind: "pin",
        label: "Primary CTA",
        source: "browser",
        selector: "#cta-start",
        tag: "button",
        rect: { x: 40, y: 180, width: 160, height: 44 },
        note: "Make label say 'Start Free'",
        createdAt: now,
      },
      {
        id: "c3",
        badge: 3,
        kind: "sketch",
        label: "Header Sketch",
        source: "browser",
        rect: { x: 0, y: 0, width: 1280, height: 90 },
        imageRelPath: ".annotations/sketch-3.png",
        note: "Move search bar inline as sketched",
        createdAt: now,
      },
      {
        id: "c4",
        badge: 4,
        kind: "region",
        label: "KPI Strip",
        source: "browser",
        rect: { x: 32, y: 260, width: 900, height: 120 },
        imageRelPath: ".annotations/region-4.png",
        note: "Reduce card gap to 12px across this row",
        createdAt: now,
      },
      {
        id: "c5",
        badge: 5,
        kind: "move_ghost",
        label: "Export Button",
        source: "browser",
        selector: "button#export",
        tag: "button",
        rect: { x: 24, y: 610, width: 96, height: 36 },
        targetRect: { x: 910, y: 48, width: 140, height: 36 },
        note: "Place export next to page title",
        createdAt: now,
      },
      {
        id: "c6",
        badge: 6,
        kind: "style_tweak",
        label: "Summary Card",
        source: "browser",
        selector: ".summary-card",
        tag: "section",
        styleDiff: {
          padding: { before: "12px", after: "20px" },
          borderRadius: { before: "4px", after: "12px" },
        },
        createdAt: now,
      },
      {
        id: "c7",
        badge: 7,
        kind: "lock",
        label: "Brand Wordmark",
        source: "browser",
        selector: "header .brand-logo",
        note: "Approved logo spacing — keep untouched",
        createdAt: now,
      },
    ];

    const locks: LockedUiElement[] = [
      {
        id: "lock-1",
        urlPattern: "http://127.0.0.1:4747/*",
        selector: "header .brand-logo",
        label: "Brand Wordmark",
        createdAt: now,
      },
      {
        id: "lock-2",
        urlPattern: "*",
        selector: "footer.legal-bar",
        label: "Compliance Footer",
        createdAt: now,
      },
    ];

    const prompt = formatFeedbackChipsForPrompt(chips, locks);

    assert.match(prompt, /\[UI CO-DESIGN FEEDBACK\]/);
    assert.match(prompt, /#1 \[PICK\] Hero Headline/);
    assert.match(prompt, /AX ref: e12/);
    assert.match(prompt, /#2 \[PIN\] Primary CTA/);
    assert.match(prompt, /#3 \[SKETCH\] Header Sketch/);
    assert.match(prompt, /\.annotations\/sketch-3\.png/);
    assert.match(prompt, /#4 \[REGION\] KPI Strip/);
    assert.match(prompt, /#5 \[MOVE\/RESIZE\] Export Button/);
    assert.match(prompt, /dx=886, dy=-562, dw=44, dh=0/);
    assert.match(prompt, /#6 \[STYLE TWEAK\] Summary Card/);
    assert.match(prompt, /padding: 12px -> 20px; borderRadius: 4px -> 12px/);
    assert.match(prompt, /#7 \[LOCK\] Brand Wordmark/);
    assert.match(prompt, /#8 \[DOC SELECTION\] Pricing Table · B2:D6 \(source: document\)/);
    assert.match(prompt, /file=workspace\/docs\/pricing\.xlsx, range=Sheet1!B2:D6/);
    assert.match(prompt, /\[LOCKED UI ELEMENTS\]/);
    assert.match(prompt, /DO NOT alter/);
    assert.match(prompt, /`header \.brand-logo`/);
    assert.match(prompt, /`footer\.legal-bar`/);

    // Ensure badge ordering #1 comes before #8
    assert.ok(prompt.indexOf("#1 [PICK]") < prompt.indexOf("#8 [DOC SELECTION]"));
  });

  it("BeforeAfterStore enforces per-tab ring buffer capacity and staged captureBefore/commitAfter", () => {
    const store = new BeforeAfterStore(3);

    for (let i = 1; i <= 5; i++) {
      store.record("tab-1", {
        beforeBase64: `before-${i}`,
        afterBase64: `after-${i}`,
        label: `Step ${i}`,
        timestamp: 1000 + i,
      });
    }

    assert.equal(store.size("tab-1"), 3);
    assert.deepEqual(
      store.list("tab-1").map((p) => p.label),
      ["Step 3", "Step 4", "Step 5"],
    );
    assert.equal(store.latest("tab-1")?.afterBase64, "after-5");

    // Staged workflow on an isolated second tab
    assert.equal(store.commitAfter("tab-2", "orphan-after"), null);
    store.captureBefore("tab-2", "tab2-b1", "Hero Redesign");
    const committed = store.commitAfter("tab-2", "tab2-a1");
    assert.ok(committed);
    assert.equal(committed.label, "Hero Redesign");
    assert.equal(committed.beforeBase64, "tab2-b1");
    assert.equal(committed.afterBase64, "tab2-a1");
    assert.equal(store.get("tab-2", committed.id)?.id, committed.id);
    assert.equal(store.size("tab-1"), 3);

    store.clear("tab-1");
    assert.equal(store.size("tab-1"), 0);
    assert.equal(store.size("tab-2"), 1);

    store.clear();
    assert.equal(store.size("tab-2"), 0);
  });

  it("RealChromiumBrowserDevice executes live Co-Design hierarchy inspection, style preview/reset, region capture & download routing", async (t) => {
    if (!findChromium()) {
      t.skip("No Chromium binary available in environment");
      return;
    }

    const html = `<!doctype html><html><head><title>Co-Design Fixture</title><style>
      body { margin: 0; padding: 24px; font-family: sans-serif; }
      #card-shell { padding: 16px; border: 1px solid #ccc; border-radius: 8px; width: 420px; }
      .card-actions { display: flex; gap: 12px; margin-top: 12px; }
      #export-btn { font-size: 14px; padding: 8px 12px; border-radius: 6px; background: #c85a32; color: #fff; border: none; }
    </style></head><body>
      <section id="card-shell">
        <h2 id="card-title">Quarterly Revenue</h2>
        <div class="card-actions">
          <button id="export-btn">Export CSV</button>
          <input id="sku-input" type="text" placeholder="Filter SKU" />
        </div>
      </section>
    </body></html>`;

    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const url = `http://127.0.0.1:${addr.port}/`;

    const tempRoot = mkdtempSync(join(tmpdir(), "neev-codesign-test-"));
    const profileDir = join(tempRoot, "profile");
    const regionOutDir = join(tempRoot, "regions");
    const downloadsDir = join(tempRoot, "downloads");
    const browser = new RealChromiumBrowserDevice({ profileDir });

    try {
      await browser.setDownloadDir(downloadsDir);
      assert.ok(existsSync(downloadsDir));

      const tab = await browser.openTab(url, { driver: "user" });
      await new Promise((r) => setTimeout(r, 700));

      // 1. evalInTab
      const btnRect = await browser.evalInTab<{ x: number; y: number; width: number; height: number }>(
        tab.id,
        `(() => {
          const r = document.getElementById("export-btn").getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
        })()`,
      );
      assert.ok(btnRect.width > 20 && btnRect.height > 10);

      // 2. inspectHierarchy (depth 0 -> button, depth 1 -> .card-actions, depth 2 -> #card-shell)
      const h0 = await browser.inspectHierarchy(tab.id, btnRect.x, btnRect.y, 0);
      assert.equal(h0.found, true);
      assert.equal(h0.tag, "button");
      assert.equal(h0.selector, "#export-btn");
      assert.equal(h0.depth, 0);
      assert.ok(h0.maxParentSteps >= 2);
      assert.equal(h0.computedStyles?.fontSize, "14px");
      assert.ok(h0.ancestors.length >= 3);

      const h1 = await browser.inspectHierarchy(tab.id, btnRect.x, btnRect.y, 1);
      assert.equal(h1.found, true);
      assert.equal(h1.tag, "div");
      assert.equal(h1.depth, 1);

      const h2 = await browser.inspectHierarchy(tab.id, btnRect.x, btnRect.y, 2);
      assert.equal(h2.found, true);
      assert.equal(h2.selector, "#card-shell");

      // 3. applyStylePreview & resetStylePreview (preserving original baseline across multiple edits)
      const p1 = await browser.applyStylePreview(tab.id, "#export-btn", {
        fontSize: "20px",
        borderRadius: "14px",
      });
      assert.equal(p1.found, true);
      assert.equal(p1.styleDiff.fontSize?.before, "14px");
      assert.equal(p1.styleDiff.fontSize?.after, "20px");
      assert.equal(p1.styleDiff.borderRadius?.before, "6px");
      assert.equal(p1.styleDiff.borderRadius?.after, "14px");

      const p2 = await browser.applyStylePreview(tab.id, "#export-btn", { fontSize: "24px" });
      assert.equal(p2.styleDiff.fontSize?.before, "14px", "Repeated live preview must keep original baseline");
      assert.equal(p2.styleDiff.fontSize?.after, "24px");

      const reset = await browser.resetStylePreview(tab.id, "#export-btn");
      assert.equal(reset.found, true);
      assert.equal(reset.restored, 2);

      const restoredFont = await browser.evalInTab<string>(
        tab.id,
        `window.getComputedStyle(document.getElementById("export-btn")).fontSize`,
      );
      assert.equal(restoredFont, "14px");

      // 4. captureRegion (cropped PNG + intersecting interactive elements)
      const region = await browser.captureRegion(
        tab.id,
        { x: 16, y: 16, width: 460, height: 180 },
        regionOutDir,
      );
      assert.ok(existsSync(region.filePath));
      const pngBytes = readFileSync(region.filePath);
      assert.equal(pngBytes[0], 0x89);
      assert.equal(pngBytes[1], 0x50);
      assert.equal(pngBytes[2], 0x4e);
      assert.equal(pngBytes[3], 0x47);
      assert.ok(region.elements.some((el) => el.selector === "#export-btn"));
      assert.ok(region.elements.some((el) => el.selector === "#sku-input"));
    } finally {
      await browser.closeAll();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("packages/desktop compiles cleanly with pnpm --filter @neev/desktop build and wires CDP + stage IPC", () => {
    execFileSync("pnpm", ["--filter", "@neev/desktop", "build"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
      timeout: 30_000,
    });

    const mainBundlePath = join(REPO_ROOT, "packages/desktop/dist/main.cjs");
    const preloadBundlePath = join(REPO_ROOT, "packages/desktop/dist/preload.cjs");
    assert.ok(existsSync(mainBundlePath), "dist/main.cjs should exist");
    assert.ok(existsSync(preloadBundlePath), "dist/preload.cjs should exist");

    const mainCode = readFileSync(mainBundlePath, "utf8");
    const preloadCode = readFileSync(preloadBundlePath, "utf8");

    assert.match(mainCode, /remote-debugging-port/);
    assert.match(mainCode, /NEEV_ELECTRON_CDP_PORT/);
    assert.match(mainCode, /persist:neev-browser/);
    assert.match(mainCode, /WebContentsView/);

    const requiredChannels = [
      "stage:open-tab",
      "stage:select-tab",
      "stage:close-tab",
      "stage:navigate",
      "stage:back",
      "stage:forward",
      "stage:reload",
      "stage:list-tabs",
      "stage:show",
      "stage:hide",
      "stage:set-bounds",
      "stage:set-suspended",
      "stage:capture-page",
      "stage:eval-codesign",
    ];
    for (const ch of requiredChannels) {
      assert.ok(mainCode.includes(ch), `main.cjs missing IPC handler: ${ch}`);
      assert.ok(preloadCode.includes(ch), `preload.cjs missing IPC bridge: ${ch}`);
    }
    assert.ok(preloadCode.includes("browserStage"), "preload.cjs should expose browserStage");
  });
});
