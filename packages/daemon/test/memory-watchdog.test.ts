import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStubBrowserDevice, findChromium, RealChromiumBrowserDevice, type BrowserDevice } from "@neev/browser";
import { MemoryWatchdog, readProcessTreeRssMb, readSystemMemInfo } from "../src/memory/watchdog.ts";

describe("Autonomous Memory Control & RAM Watchdog", () => {
  it("reads real process-tree RSS and system meminfo on Linux", () => {
    if (process.platform !== "linux") return;
    const rss = readProcessTreeRssMb(process.pid);
    assert.ok(rss > 10, `expected >10 MB RSS for current node process, got ${rss}`);
    assert.equal(readProcessTreeRssMb(null), 0);

    const sys = readSystemMemInfo();
    assert.ok(sys && sys.totalMb > 256);
    assert.ok(sys.availablePct >= 0 && sys.availablePct <= 100);
  });

  it("escalates cleanly from normal -> soft -> high pressure without user intervention", async () => {
    let browserRss = 300;
    let availPct = 60;
    let clearedBeforeAfter = 0;
    let sleptSessions = 0;
    let recycled = 0;
    const reliefLevels: string[] = [];

    const mockBrowser: BrowserDevice = {
      ...createStubBrowserDevice(),
      getChromiumPid: () => 12345,
      relieveMemoryPressure: async (level) => {
        reliefLevels.push(level);
        return { evictedTabs: 2 };
      },
      recycleIfIdle: async () => {
        recycled++;
        return true;
      },
    };

    const wd = new MemoryWatchdog({
      browser: mockBrowser,
      clearBeforeAfter: () => {
        clearedBeforeAfter++;
      },
      sleepIdleSessions: () => {
        sleptSessions++;
        return 1;
      },
      readBrowserRssMb: () => browserRss,
      readSystemMem: () => ({ totalMb: 16384, availableMb: Math.round((16384 * availPct) / 100), availablePct: availPct }),
    });

    // Normal: no relief triggered
    let snap = await wd.tick();
    assert.equal(snap.pressure, "normal");
    assert.equal(reliefLevels.length, 0);
    assert.equal(clearedBeforeAfter, 0);

    // Soft pressure (browser >= 900 MB): clears caches + moderate GC, no recycle
    browserRss = 960;
    snap = await wd.tick();
    assert.equal(snap.pressure, "soft");
    assert.deepEqual(reliefLevels, ["moderate"]);
    assert.equal(clearedBeforeAfter, 1);
    assert.equal(sleptSessions, 0);
    assert.equal(recycled, 0);

    // High pressure (browser >= 1500 MB): critical GC + sleep idle LLM hosts + recycle idle Chromium
    browserRss = 1620;
    snap = await wd.tick();
    assert.equal(snap.pressure, "high");
    assert.deepEqual(reliefLevels, ["moderate", "critical"]);
    assert.equal(clearedBeforeAfter, 2);
    assert.equal(sleptSessions, 1);
    assert.equal(recycled, 1);

    // System-wide low RAM (< 15% free while browser > 250 MB) also triggers high pressure
    browserRss = 400;
    availPct = 12;
    snap = await wd.tick();
    assert.equal(snap.pressure, "high");
    assert.equal(recycled, 2);
  });

  it("enforces RealChromiumBrowserDevice tab cap (LRU eviction) and pressure relief cleanly", async (t) => {
    if (!findChromium()) {
      t.skip("Chromium binary not available");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "neev-browser-mem-"));
    const browser = new RealChromiumBrowserDevice({
      profileDir: join(dir, "profile"),
      filesRootDir: join(dir, "files"),
      maxTabs: 3,
      idleTimeoutMs: 60_000,
    });
    try {
      await browser.openTab("about:blank", { driver: "agent", taskId: "t1" });
      await browser.openTab("about:blank", { driver: "agent", taskId: "t2" });
      await browser.openTab("about:blank", { driver: "agent", taskId: "t3" });
      await browser.openTab("about:blank", { driver: "agent", taskId: "t4" });
      assert.ok(browser.status().tabs.length <= 3, `expected <=3 tabs, got ${browser.status().tabs.length}`);
      assert.ok((browser.getChromiumPid() ?? 0) > 0);

      const relief = await browser.relieveMemoryPressure("moderate");
      assert.ok(relief.evictedTabs >= 1);
      assert.equal(browser.status().tabs.length, 1);

      const recycled = await browser.recycleIfIdle();
      assert.equal(recycled, true);
      assert.equal(browser.status().running, false);
      assert.equal(browser.getChromiumPid(), null);
    } finally {
      await browser.closeAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
