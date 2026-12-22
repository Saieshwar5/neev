import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { ProviderTestResult, RunnerId } from "@neev/core";
import type { RunnerAdapter } from "../runners/types.ts";
import { discoverCodexModels } from "../runners/codex.ts";

export type SetupBrainId = Exclude<RunnerId, "replay">;

export interface ProviderCatalogEntry {
  id: SetupBrainId;
  label: string;
  tagline: string;
  billingKind: "subscription" | "api";
  binaryName: string | null;
  installCommand: string | null;
  installNote: string;
  loginArgs: string[] | null;
  loginCommand: string | null;
  defaultModel: () => string;
}

export const API_KEY_PROVIDERS = [
  { id: "google" as const, label: "Google Gemini API", envKey: "GEMINI_API_KEY", defaultModel: "google:gemini-2.5-flash" },
  { id: "anthropic" as const, label: "Anthropic Claude API", envKey: "ANTHROPIC_API_KEY", defaultModel: "anthropic:claude-sonnet-4-5" },
  { id: "openai" as const, label: "OpenAI API", envKey: "OPENAI_API_KEY", defaultModel: "openai:gpt-4.1-mini" },
  { id: "openrouter" as const, label: "OpenRouter API", envKey: "OPENROUTER_API_KEY", defaultModel: "openrouter:google/gemini-2.5-flash" },
] as const;

export const PROVIDER_CATALOG: Record<SetupBrainId, ProviderCatalogEntry> = {
  agy: {
    id: "agy",
    label: "Antigravity CLI (agy)",
    tagline: "Multi-model Google + Claude subscription CLI ($0 extra API cost)",
    billingKind: "subscription",
    binaryName: "agy",
    installCommand: null,
    installNote: "Install Antigravity IDE/CLI from antigravity.google, then run `agy login`.",
    loginArgs: ["login"],
    loginCommand: "agy login",
    defaultModel: () => "gemini-4-carbon-medium",
  },
  codex: {
    id: "codex",
    label: "OpenAI Codex CLI (codex)",
    tagline: "Use your ChatGPT Plus / Pro subscription ($0 extra API cost)",
    billingKind: "subscription",
    binaryName: "codex",
    installCommand: "npm install -g @openai/codex",
    installNote: "Installs the official @openai/codex CLI globally via npm.",
    loginArgs: ["login"],
    loginCommand: "codex login",
    defaultModel: () => discoverCodexModels()[0]?.id ?? "gpt-5.6-luna",
  },
  claude: {
    id: "claude",
    label: "Claude Code CLI (claude)",
    tagline: "Use your Claude Pro / Max subscription ($0 extra API cost)",
    billingKind: "subscription",
    binaryName: "claude",
    installCommand: "curl -fsSL https://claude.ai/install.sh | bash",
    installNote: "Runs Anthropic's official Claude Code installer (or `npm install -g @anthropic-ai/claude-code`).",
    loginArgs: ["auth", "login"],
    loginCommand: "claude auth login",
    defaultModel: () => "sonnet",
  },
  pi: {
    id: "pi",
    label: "Direct API Keys (pi-dev)",
    tagline: "No subscription needed — Gemini, Anthropic, OpenAI, or OpenRouter keys",
    billingKind: "api",
    binaryName: null,
    installCommand: null,
    installNote: "Built into Neev — just paste an API key.",
    loginArgs: null,
    loginCommand: null,
    defaultModel: () => "google:gemini-2.5-flash",
  },
};

export const PROVIDER_ORDER: SetupBrainId[] = ["agy", "codex", "claude", "pi"];

/**
 * Refresh process.env.PATH to include common user-level and npm global bin directories
 * so newly installed CLIs (`codex`, `claude`, `agy`) are discovered immediately in the same session.
 */
export function refreshProcessPath(): string {
  const home = homedir();
  const extraDirs: string[] = [
    join(home, ".local", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".claude", "local", "bin"),
    join(home, ".gemini", "antigravity", "bin"),
    "/usr/local/bin",
    "/usr/bin",
  ];

  try {
    const npmPrefix = execFileSync("npm", ["prefix", "-g"], {
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (npmPrefix) extraDirs.unshift(join(npmPrefix, "bin"));
  } catch {
    // npm not installed or unavailable
  }

  const current = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const seen = new Set(current);
  const merged = [...current];
  for (const dir of extraDirs) {
    if (!seen.has(dir) && existsSync(dir)) {
      seen.add(dir);
      merged.push(dir);
    }
  }
  const next = merged.join(delimiter);
  process.env.PATH = next;
  return next;
}

export interface StreamExecOptions {
  interactive?: boolean;
  timeoutMs?: number;
  extraArgs?: string[];
  signal?: AbortSignal;
  envOverride?: NodeJS.ProcessEnv;
  onLine?: (line: string) => void;
  onUrl?: (url: string) => void;
  onDeviceCode?: (code: string) => void;
  onInputPrompt?: (promptLine: string) => void;
  onStdinReady?: (sendInput: (value: string) => boolean) => void;
}

const URL_RE = /https?:\/\/[^\s"'<>()]+/g;
const DEVICE_CODE_RE = /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/g;
const INPUT_PROMPT_RE =
  /(?:paste\s+the\s+authorization\s+code|paste\s+.*(?:code|callback\s+url)|enter\s+(?:the\s+)?(?:authorization|auth|verification)\s+code|and\s+press\s+enter)/i;

const DESKTOP_ENV_KEYS = [
  "WAYLAND_DISPLAY",
  "DISPLAY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_SESSION_TYPE",
  "XDG_CURRENT_DESKTOP",
  "BROWSER",
] as const;

/**
 * Resolve live graphical desktop variables (`WAYLAND_DISPLAY`, `DISPLAY`, `XDG_RUNTIME_DIR`,
 * `DBUS_SESSION_BUS_ADDRESS`) when `neevd` runs as a background `systemd --user` service.
 * Ensures OAuth CLIs (`agy login`, `claude auth login`, `codex login`) can launch the
 * 1-click localhost browser callback flow instead of assuming a headless terminal.
 */
export function resolveDesktopSessionEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (process.platform !== "linux") return env;

  const hasDisplay = Boolean(env.WAYLAND_DISPLAY || env.DISPLAY);
  const hasDbus = Boolean(env.DBUS_SESSION_BUS_ADDRESS);
  if (hasDisplay && hasDbus && env.XDG_RUNTIME_DIR) return env;

  // 1) Query systemd user manager (Hyprland / GNOME / KDE export live display vars here after login)
  try {
    const out = execFileSync("systemctl", ["--user", "show-environment"], {
      encoding: "utf8",
      timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const wanted = new Set<string>(DESKTOP_ENV_KEYS);
    for (const line of out.split(/\r?\n/)) {
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq);
      const val = line.slice(eq + 1);
      if (wanted.has(key) && val && !env[key]) {
        env[key] = val;
      }
    }
  } catch {
    // systemd user bus not available; fall through to socket scan
  }

  // 2) Zero-subprocess fallback: inspect `/run/user/<uid>` and `/tmp/.X11-unix`
  try {
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    if (uid !== null) {
      const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
      if (existsSync(runtimeDir)) {
        if (!env.XDG_RUNTIME_DIR) env.XDG_RUNTIME_DIR = runtimeDir;
        if (!env.DBUS_SESSION_BUS_ADDRESS && existsSync(join(runtimeDir, "bus"))) {
          env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${join(runtimeDir, "bus")}`;
        }
        if (!env.WAYLAND_DISPLAY) {
          const wl = readdirSync(runtimeDir).find((f) => /^wayland-\d+$/.test(f));
          if (wl) env.WAYLAND_DISPLAY = wl;
        }
      }
    }
    if (!env.DISPLAY && existsSync("/tmp/.X11-unix")) {
      const xSock = readdirSync("/tmp/.X11-unix").find((f) => /^X\d+$/.test(f));
      if (xSock) env.DISPLAY = `:${xSock.slice(1)}`;
    }
  } catch {
    // ignore filesystem permission errors
  }

  return env;
}

function extractAndEmitUrls(
  chunk: string,
  seen: Set<string>,
  onUrl?: (url: string) => void,
  onDeviceCode?: (code: string) => void,
): void {
  if (onUrl) {
    for (const match of chunk.matchAll(URL_RE)) {
      const clean = match[0].replace(/[.,;:!?]+$/, "");
      if (!seen.has(clean)) {
        seen.add(clean);
        onUrl(clean);
      }
    }
  }
  if (onDeviceCode && /code|device|enter/i.test(chunk)) {
    for (const m of chunk.matchAll(DEVICE_CODE_RE)) {
      const code = m[1]!;
      if (/[0-9]/.test(code) || /[A-Z]/.test(code)) {
        onDeviceCode(code);
        break;
      }
    }
  }
}

/**
 * Run an official provider CLI installer (explicitly confirmed by the user).
 */
export async function runProviderInstall(
  id: SetupBrainId,
  opts: StreamExecOptions = {},
): Promise<{ ok: boolean; error?: string }> {
  const entry = PROVIDER_CATALOG[id];
  if (!entry.installCommand) {
    return { ok: false, error: entry.installNote };
  }

  const timeoutMs = opts.timeoutMs ?? 180_000;
  return new Promise((resolve) => {
    const child = spawn("bash", ["-lc", entry.installCommand!], {
      stdio: opts.interactive ? "inherit" : ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });

    const seenUrls = new Set<string>();
    let errTail = "";
    const killChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    };
    const timer = setTimeout(killChild, timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) killChild();
      else opts.signal.addEventListener("abort", killChild, { once: true });
    }

    if (!opts.interactive) {
      const handleChunk = (buf: Buffer, isErr: boolean) => {
        const text = buf.toString("utf8");
        if (isErr) errTail = (errTail + text).slice(-1200);
        extractAndEmitUrls(text, seenUrls, opts.onUrl, opts.onDeviceCode);
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) opts.onLine?.(trimmed);
        }
      };
      child.stdout?.on("data", (b: Buffer) => handleChunk(b, false));
      child.stderr?.on("data", (b: Buffer) => handleChunk(b, true));
    }

    child.once("error", (err) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", killChild);
      resolve({ ok: false, error: err.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", killChild);
      refreshProcessPath();
      if (opts.signal?.aborted) resolve({ ok: false, error: "Cancelled by user" });
      else if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: errTail.trim() || `Installer exited with code ${code}` });
    });
  });
}

/**
 * Run a provider's native interactive OAuth login CLI (`agy login`, `codex login`, `claude auth login`).
 */
export async function runProviderLogin(
  id: SetupBrainId,
  binaryPath: string,
  opts: StreamExecOptions = {},
): Promise<{ ok: boolean; error?: string }> {
  const entry = PROVIDER_CATALOG[id];
  if (!entry.loginArgs) {
    return { ok: false, error: `${entry.label} uses API keys rather than CLI login.` };
  }

  const timeoutMs = opts.timeoutMs ?? 240_000;
  const loginArgs = [...entry.loginArgs, ...(opts.extraArgs ?? [])];
  const childEnv = opts.envOverride ?? resolveDesktopSessionEnv(process.env);
  return new Promise((resolve) => {
    const child = spawn(binaryPath, loginArgs, {
      // Keep stdin piped in non-interactive Web UI mode so CLIs that fall back to manual
      // authorization-code entry wait cleanly for user input instead of getting instant EOF!
      stdio: opts.interactive ? "inherit" : ["pipe", "pipe", "pipe"],
      env: childEnv,
    });

    if (!opts.interactive && child.stdin && opts.onStdinReady) {
      opts.onStdinReady((value: string) => {
        if (child.killed || !child.stdin || child.stdin.destroyed || !child.stdin.writable) {
          return false;
        }
        try {
          child.stdin.write(value.endsWith("\n") ? value : `${value}\n`);
          return true;
        } catch {
          return false;
        }
      });
    }

    const seenUrls = new Set<string>();
    let errTail = "";
    const killChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    };
    const timer = setTimeout(killChild, timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) killChild();
      else opts.signal.addEventListener("abort", killChild, { once: true });
    }

    if (!opts.interactive) {
      const handleChunk = (buf: Buffer, isErr: boolean) => {
        const text = buf.toString("utf8");
        if (isErr) errTail = (errTail + text).slice(-1200);
        extractAndEmitUrls(text, seenUrls, opts.onUrl, opts.onDeviceCode);
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          opts.onLine?.(trimmed);
          if (INPUT_PROMPT_RE.test(trimmed)) {
            opts.onInputPrompt?.(trimmed);
          }
        }
      };
      child.stdout?.on("data", (b: Buffer) => handleChunk(b, false));
      child.stderr?.on("data", (b: Buffer) => handleChunk(b, true));
    }

    child.once("error", (err) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", killChild);
      resolve({ ok: false, error: err.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", killChild);
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      if (opts.signal?.aborted) resolve({ ok: false, error: "Cancelled by user" });
      else if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: errTail.trim() || `Login exited with code ${code}` });
    });
  });
}

/**
 * Send a tiny real 1-sentence ping to prove a provider + model actually answers.
 */
export async function testProviderLive(
  runner: RunnerAdapter,
  model: string,
  cwd: string,
  timeoutMs = 30_000,
): Promise<ProviderTestResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const systemPrefix = "You are running a quick connectivity health check. Reply with exactly: READY";
  const userText = "Ping — reply with READY.";

  try {
    const res = await runner.run(
      {
        model,
        cwd,
        prompt: {
          systemPrefix,
          dynamicContext: "",
          messages: [{ role: "user", content: userText }],
          cliPrompt: `${systemPrefix}\n\nUser: ${userText}`,
          slices: [],
        },
        signal: controller.signal,
      },
      {
        onDelta: () => {},
      },
    );
    clearTimeout(timer);
    const reply = (res.text ?? "").trim();
    const ok = !res.error && reply.length > 0;
    return {
      ok,
      runnerId: runner.id,
      model,
      latencyMs: Date.now() - started,
      reply: reply.slice(0, 160),
      ...(res.error ? { error: res.error } : ok ? {} : { error: "Provider returned an empty response." }),
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      runnerId: runner.id,
      model,
      latencyMs: Date.now() - started,
      reply: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
