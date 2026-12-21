import { readdirSync, readFileSync } from "node:fs";
import type { BrowserDevice } from "@neev/browser";

export type MemoryPressureLevel = "normal" | "soft" | "high";

export interface SystemMemInfo {
  totalMb: number;
  availableMb: number;
  availablePct: number;
}

export interface MemoryWatchdogSnapshot {
  daemonRssMb: number;
  browserRssMb: number;
  systemAvailableMb: number | null;
  systemAvailablePct: number | null;
  pressure: MemoryPressureLevel;
  lastCheckedAt: number;
  lastAction: string | null;
}

export interface MemoryWatchdogDeps {
  browser: BrowserDevice;
  clearBeforeAfter: () => void;
  sleepIdleSessions: () => number;
  /** Interval between silent pressure checks (default 30s). */
  intervalMs?: number;
  /** Soft pressure cap for Chromium process tree RSS in MB (default 900 MB). */
  softBrowserMb?: number;
  /** High pressure cap for Chromium process tree RSS in MB (default 1500 MB). */
  highBrowserMb?: number;
  /** Optional custom readers for deterministic unit testing. */
  readBrowserRssMb?: (pid: number | null) => number;
  readSystemMem?: () => SystemMemInfo | null;
  log?: (msg: string) => void;
}

/**
 * Reads total VmRSS (in MB) of `rootPid` plus all descendant child processes on Linux
 * via `/proc/<pid>/status` (zero subprocess spawns, ~1–2ms).
 * Returns 0 on non-Linux or when `rootPid` is null/gone.
 */
export function readProcessTreeRssMb(rootPid: number | null): number {
  if (!rootPid || rootPid <= 0 || process.platform !== "linux") return 0;
  try {
    const entries = readdirSync("/proc");
    const childrenByPpid = new Map<number, number[]>();
    const rssKbByPid = new Map<number, number>();
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8");
        const ppidMatch = /^PPid:\s+(\d+)/m.exec(status);
        const rssMatch = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
        if (ppidMatch) {
          const ppid = Number(ppidMatch[1]);
          let list = childrenByPpid.get(ppid);
          if (!list) {
            list = [];
            childrenByPpid.set(ppid, list);
          }
          list.push(pid);
        }
        if (rssMatch) {
          rssKbByPid.set(pid, Number(rssMatch[1]));
        }
      } catch {
        // Process may exit mid-scan
      }
    }
    if (!rssKbByPid.has(rootPid) && !childrenByPpid.has(rootPid)) return 0;
    const visited = new Set<number>();
    const stack = [rootPid];
    let totalKb = 0;
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      totalKb += rssKbByPid.get(cur) ?? 0;
      const kids = childrenByPpid.get(cur);
      if (kids) {
        for (const k of kids) stack.push(k);
      }
    }
    return Math.round(totalKb / 1024);
  } catch {
    return 0;
  }
}

/** Reads Linux `/proc/meminfo` for available system RAM (returns null on non-Linux). */
export function readSystemMemInfo(): SystemMemInfo | null {
  if (process.platform !== "linux") return null;
  try {
    const raw = readFileSync("/proc/meminfo", "utf8");
    const totalMatch = /^MemTotal:\s+(\d+)\s+kB/m.exec(raw);
    const availMatch = /^MemAvailable:\s+(\d+)\s+kB/m.exec(raw);
    if (!totalMatch || !availMatch) return null;
    const totalMb = Math.round(Number(totalMatch[1]) / 1024);
    const availableMb = Math.round(Number(availMatch[1]) / 1024);
    if (totalMb <= 0) return null;
    return {
      totalMb,
      availableMb,
      availablePct: Math.round((availableMb / totalMb) * 100),
    };
  } catch {
    return null;
  }
}

/**
 * Silent, zero-UI autonomous RAM watchdog.
 *
 * Monitors `neevd`, the Chromium child process tree, and laptop available RAM every 30s:
 * - Soft pressure (Browser >= 900 MB or laptop free RAM < 25%):
 *   evicts inactive agent tabs, clears screenshot/BeforeAfter caches, and triggers Chrome GC.
 * - High pressure (Browser >= 1500 MB or laptop free RAM < 15%):
 *   triggers critical Chrome GC, sleeps idle LLM CLI hosts immediately, and recycles Chromium
 *   cleanly whenever idle (preserving active URL & login cookies).
 */
export class MemoryWatchdog {
  private deps: MemoryWatchdogDeps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  private lastSnap: MemoryWatchdogSnapshot = {
    daemonRssMb: 0,
    browserRssMb: 0,
    systemAvailableMb: null,
    systemAvailablePct: null,
    pressure: "normal",
    lastCheckedAt: 0,
    lastAction: null,
  };

  constructor(deps: MemoryWatchdogDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.timer) return;
    const interval = Math.max(5_000, this.deps.intervalMs ?? 30_000);
    this.timer = setInterval(() => {
      void this.tick();
    }, interval);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  snapshot(): MemoryWatchdogSnapshot {
    const daemonRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    return { ...this.lastSnap, daemonRssMb };
  }

  async tick(): Promise<MemoryWatchdogSnapshot> {
    if (this.checking) return this.snapshot();
    this.checking = true;
    try {
      const daemonRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      const browserPid = this.deps.browser.getChromiumPid?.() ?? null;
      const browserRssMb = (this.deps.readBrowserRssMb ?? readProcessTreeRssMb)(browserPid);
      const sysMem = (this.deps.readSystemMem ?? readSystemMemInfo)();

      const softCap = this.deps.softBrowserMb ?? 900;
      const highCap = this.deps.highBrowserMb ?? 1500;

      let pressure: MemoryPressureLevel = "normal";
      if (browserRssMb >= highCap || (sysMem !== null && sysMem.availablePct < 15 && browserRssMb > 250)) {
        pressure = "high";
      } else if (browserRssMb >= softCap || (sysMem !== null && sysMem.availablePct < 25 && browserRssMb > 250)) {
        pressure = "soft";
      }

      let lastAction: string | null = null;
      if (pressure === "soft") {
        this.deps.clearBeforeAfter();
        const res = await this.deps.browser.relieveMemoryPressure?.("moderate").catch(() => ({ evictedTabs: 0 }));
        lastAction = `soft_relief(evicted=${res?.evictedTabs ?? 0}, browser=${browserRssMb}MB)`;
        this.deps.log?.(`[memory-watchdog] ${lastAction}`);
      } else if (pressure === "high") {
        this.deps.clearBeforeAfter();
        const res = await this.deps.browser.relieveMemoryPressure?.("critical").catch(() => ({ evictedTabs: 0 }));
        const sleptHosts = this.deps.sleepIdleSessions();
        const recycled = await this.deps.browser.recycleIfIdle?.().catch(() => false);
        lastAction = `high_relief(evicted=${res?.evictedTabs ?? 0}, sleptHosts=${sleptHosts}, recycled=${Boolean(recycled)}, browser=${browserRssMb}MB)`;
        this.deps.log?.(`[memory-watchdog] ${lastAction}`);
      }

      this.lastSnap = {
        daemonRssMb,
        browserRssMb,
        systemAvailableMb: sysMem?.availableMb ?? null,
        systemAvailablePct: sysMem?.availablePct ?? null,
        pressure,
        lastCheckedAt: Date.now(),
        lastAction: lastAction ?? this.lastSnap.lastAction,
      };
      return this.lastSnap;
    } finally {
      this.checking = false;
    }
  }
}
