/**
 * Real Chromium Binary Discovery & Hardened Process Launcher.
 *
 * Adapted from `ocean-v1/packages/browser/src/chromium/chromium.ts`:
 * - Resolves the actual Chromium/Chrome binary behind distro shell wrappers
 * - Never leaks API keys into Chromium's environment (while preserving DBUS/keyring)
 * - Uses `--remote-debugging-pipe` + `--disable-blink-features=AutomationControlled`
 * - Uses authentic reduced Chrome User-Agent so Google/GitHub/Cloudflare accept sign-ins
 * - Cleans stale SingletonLock files safely on persistent profile directory
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readlinkSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { PipeConnection } from "./pipe.ts";

const NAMES = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"];

const BEHIND: Record<string, string[]> = {
  chromium: ["usr/lib/chromium/chromium"],
  "chromium-browser": ["usr/lib64/chromium-browser/chromium-browser", "usr/lib/chromium-browser/chromium-browser"],
  "google-chrome-stable": ["opt/google/chrome/chrome"],
  "google-chrome": ["opt/google/chrome/chrome"],
};

const ENV_KEEP = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_TYPE",
  "DESKTOP_SESSION",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
];

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    const st = lstatSync(p);
    return st.isFile() || st.isSymbolicLink();
  } catch {
    return false;
  }
}

let cachedChromiumKey: string | null = null;
let cachedChromiumPath: string | null = null;

export function findChromium(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.NEEV_CHROMIUM;
  const cacheKey = `${override ?? ""}\0${env.PATH ?? ""}`;
  if (cachedChromiumKey === cacheKey) return cachedChromiumPath;

  let found: string | null = null;
  if (override) {
    found = isExecutable(override) ? override : null;
  } else {
    for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
      for (const name of NAMES) {
        const p = join(dir, name);
        if (!isExecutable(p)) continue;
        const realBin = (BEHIND[name] ?? []).map((rel) => join("/", rel)).find(isExecutable);
        found = realBin ?? p;
        break;
      }
      if (found) break;
    }
    if (!found && process.platform === "darwin") {
      const macCandidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      ];
      found = macCandidates.find(isExecutable) ?? null;
    } else if (!found && process.platform === "win32") {
      const winCandidates = [
        join(env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
        join(env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
        join(env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe"),
      ].filter(Boolean);
      found = winCandidates.find(isExecutable) ?? null;
    }
  }
  cachedChromiumKey = cacheKey;
  cachedChromiumPath = found;
  return found;
}

export function detectChromiumMajor(exe: string): number {
  try {
    const out = execFileSync(exe, ["--version"], { timeout: 6_000, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");
    const m = /(\d+)\.\d+\.\d+\.\d+/.exec(out);
    if (m) return Number(m[1]);
  } catch {
    // ignore
  }
  return 136;
}

export function authenticUserAgent(major: number, platform: NodeJS.Platform = process.platform): string {
  const os =
    platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : platform === "win32"
        ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function cleanBrowserEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && (ENV_KEEP.includes(k) || k.startsWith("LC_"))) out[k] = v;
  }
  return out;
}

function cleanStaleProfileLock(profileDir: string): void {
  const lockPath = join(profileDir, "SingletonLock");
  if (!existsSync(lockPath)) return;
  try {
    const target = readlinkSync(lockPath);
    const dash = target.lastIndexOf("-");
    if (dash > 0) {
      const host = target.slice(0, dash);
      const pid = Number(target.slice(dash + 1));
      if (host === hostname() && Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          return; // Still alive
        } catch {
          // Stale lock from dead process — safe to remove
        }
      }
    }
    rmSync(lockPath, { force: true });
    rmSync(join(profileDir, "SingletonSocket"), { force: true });
    rmSync(join(profileDir, "SingletonCookie"), { force: true });
  } catch {
    // ignore
  }
}

export interface LaunchedCleanChrome {
  proc: ChildProcess;
  exe: string;
  close: () => Promise<void>;
}

/**
 * Launch a 100% genuine, visible, un-automated Google Chrome / Chromium window
 * on Neev's shared persistent profile (`~/neev/browser-profile`).
 *
 * Intentionally passes ZERO `--headless`, ZERO `--remote-debugging-pipe`, and ZERO
 * automation flags so Google OAuth (`accounts.google.com`), Apple ID, Microsoft SSO,
 * Passkeys, and 2FA work natively under RFC 8252 with full OS keyring support.
 */
export function launchCleanSignInChrome(profileDir: string, urls: string[] = []): LaunchedCleanChrome {
  const exe = findChromium();
  if (!exe) {
    throw new Error("No Google Chrome or Chromium binary found on PATH. Install Google Chrome or set NEEV_CHROMIUM.");
  }
  mkdirSync(profileDir, { recursive: true });
  cleanStaleProfileLock(profileDir);

  const targets = urls
    .map((u) => u.trim())
    .filter((u) => u.startsWith("http://") || u.startsWith("https://"));
  if (targets.length === 0) {
    targets.push("https://accounts.google.com/");
  }

  const args = [
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--new-window",
    ...targets.slice(0, 4),
  ];

  const proc = spawn(exe, args, {
    env: cleanBrowserEnv(),
    stdio: ["ignore", "ignore", "ignore"],
  });

  const close = async (): Promise<void> => {
    if (proc.killed || proc.exitCode !== null) return;
    await new Promise<void>((resolveClose) => {
      const done = () => {
        clearTimeout(killTimer);
        resolveClose();
      };
      proc.once("exit", done);
      try {
        proc.kill("SIGTERM");
      } catch {
        done();
        return;
      }
      const killTimer = setTimeout(() => {
        if (!proc.killed && proc.exitCode === null) {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
        resolveClose();
      }, 2500);
    });
  };

  return { proc, exe, close };
}

export interface LaunchedChromium {
  proc: ChildProcess;
  cdp: PipeConnection;
  exe: string;
  major: number;
  close: () => Promise<void>;
}

export function launchChromium(profileDir: string, opts: { headless?: boolean } = {}): LaunchedChromium {
  const exe = findChromium();
  if (!exe) {
    throw new Error("No Chromium or Chrome binary found on PATH. Install Chromium or set NEEV_CHROMIUM.");
  }
  mkdirSync(profileDir, { recursive: true });
  cleanStaleProfileLock(profileDir);

  const major = detectChromiumMajor(exe);
  const ua = authenticUserAgent(major);
  const headless = opts.headless !== false;

  const args = [
    "--remote-debugging-pipe",
    "--disable-blink-features=AutomationControlled",
    `--user-agent=${ua}`,
    ...(headless
      ? [
          "--headless=new",
          "--mute-audio",
          "--disable-gpu",
          "--disable-dev-shm-usage",
          "--renderer-process-limit=3",
          "--js-flags=--max-old-space-size=512",
          "--disk-cache-size=52428800",
          "--window-size=1280,800",
          "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
        ]
      : []),
    `--user-data-dir=${profileDir}`,
    "--disable-ipc-flooding-protection",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-search-engine-choice-screen",
    "--disable-default-apps",
    "--disable-hang-monitor",
    "--disable-prompt-on-repost",
    "about:blank",
  ];

  // fd 3 = write to Chromium, fd 4 = read from Chromium
  const proc = spawn(exe, args, {
    env: cleanBrowserEnv(),
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
  });

  const toBrowser = proc.stdio[3] as Writable;
  const fromBrowser = proc.stdio[4] as Readable;
  const cdp = new PipeConnection(toBrowser, fromBrowser, 25_000);

  let stderrTail = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1200);
  });

  proc.once("exit", (code, sig) => {
    cdp.end(`Chromium exited (code=${code}, signal=${sig})${stderrTail ? `: ${stderrTail.slice(-200)}` : ""}`);
  });

  const close = async (): Promise<void> => {
    try {
      await Promise.race([
        cdp.send("Browser.close"),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    } catch {
      // ignore
    }
    if (!proc.killed && proc.exitCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 300));
      if (!proc.killed && proc.exitCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }
    cdp.end("closed");
  };

  return { proc, cdp, exe, major, close };
}
