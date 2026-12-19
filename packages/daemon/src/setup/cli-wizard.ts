#!/usr/bin/env node
/**
 * Neev (नींव) — CLI-First Setup Wizard & System Doctor
 *
 * Driven by the shared Setup & Readiness Engine (`catalog.ts`, `readiness.ts`, `apply.ts`)
 * so CLI setup and Web/Desktop UI setup stay 100% in sync.
 *
 * Modes:
 *   --mode=check    Fast preflight used by `neev start`: exits 0 if already set up & ready,
 *                   otherwise automatically enters the interactive first-run wizard.
 *   --mode=setup    Full interactive setup wizard (or `--section=brain|profile|service|connectors`).
 *   --mode=doctor   Diagnostic report (`--json` for machine output, `--fix` for guided repairs).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import type { RunnerId, SetupProviderStatus, SetupReadinessReport } from "@neev/core";
import { CredentialStore } from "../credentials.ts";
import {
  bootstrapNeevHome,
  loadConfig,
  loadIdentity,
  resolvePaths,
  type NeevPaths,
} from "../paths.ts";
import { AgyRunner } from "../runners/agy.ts";
import { ClaudeRunner } from "../runners/claude.ts";
import { CodexRunner } from "../runners/codex.ts";
import { PiOpenRouterRunner } from "../runners/pi-openrouter.ts";
import { resolveWorkingBinary } from "../runners/resolve-bin.ts";
import type { RunnerAdapter } from "../runners/types.ts";
import { applySetupCompletion } from "./apply.ts";
import {
  API_KEY_PROVIDERS,
  PROVIDER_CATALOG,
  runProviderInstall,
  runProviderLogin,
  testProviderLive,
  type SetupBrainId,
} from "./catalog.ts";
import { scanSystemReadiness } from "./readiness.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../..");
const NEEV_CLI = join(REPO_ROOT, "packages/daemon/bin/neev");
const PORT = process.env.NEEV_PORT ?? "4747";
const ORIGIN = `http://127.0.0.1:${PORT}`;

const USE_COLOR = Boolean(process.stdout.isTTY && !process.env.NO_COLOR);
const c = {
  reset: USE_COLOR ? "\x1b[0m" : "",
  bold: USE_COLOR ? "\x1b[1m" : "",
  dim: USE_COLOR ? "\x1b[2m" : "",
  terra: USE_COLOR ? "\x1b[38;5;166m" : "",
  green: USE_COLOR ? "\x1b[32m" : "",
  yellow: USE_COLOR ? "\x1b[33m" : "",
  red: USE_COLOR ? "\x1b[31m" : "",
  cyan: USE_COLOR ? "\x1b[36m" : "",
};

function hasExistingChatHistory(paths: NeevPaths): boolean {
  if (!existsSync(paths.dbPath)) return false;
  try {
    const db = new DatabaseSync(paths.dbPath, { open: true, readOnly: true });
    try {
      const row = db
        .prepare("SELECT COUNT(*) as cnt FROM events WHERE role = 'user'")
        .get() as { cnt?: number } | undefined;
      return Number(row?.cnt ?? 0) > 0;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

function defaultFounderName(): string {
  try {
    const gitName = execFileSync("git", ["config", "user.name"], {
      encoding: "utf8",
      timeout: 1_500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (gitName) return gitName;
  } catch {
    // fallback to OS username
  }
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

function buildRunners(creds: CredentialStore): Map<string, RunnerAdapter> {
  return new Map<string, RunnerAdapter>([
    ["agy", new AgyRunner()],
    ["codex", new CodexRunner()],
    ["claude", new ClaudeRunner()],
    ["pi", new PiOpenRouterRunner(creds)],
  ]);
}

// ─── Minimal Zero-Dependency Interactive Prompt Helpers ────────────────────

async function askText(question: string, defaultValue = ""): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const hint = defaultValue ? ` ${c.dim}(${defaultValue})${c.reset}` : "";
    const answer = (await rl.question(`${c.terra}?${c.reset} ${c.bold}${question}${c.reset}${hint}: `)).trim();
    return answer || defaultValue;
  } finally {
    rl.close();
  }
}

async function askConfirm(question: string, defaultYes = true): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const hint = defaultYes ? `${c.dim}[Y/n]${c.reset}` : `${c.dim}[y/N]${c.reset}`;
    const answer = (await rl.question(`${c.terra}?${c.reset} ${c.bold}${question}${c.reset} ${hint} `)).trim().toLowerCase();
    if (!answer) return defaultYes;
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

async function askSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return askText(question);
  }
  return new Promise((resolve) => {
    process.stdout.write(`${c.terra}?${c.reset} ${c.bold}${question}${c.reset} ${c.dim}(hidden)${c.reset}: `);
    let value = "";
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    const onData = (buf: Buffer) => {
      const ch = buf.toString("utf8");
      if (ch === "\r" || ch === "\n") {
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolve(value.trim());
        return;
      }
      if (ch === "\u0003") {
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        process.stdout.write("\n");
        process.exit(130);
      }
      if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) {
          value = value.slice(0, -1);
          process.stdout.write("\b \b");
        }
        return;
      }
      if (ch >= " ") {
        value += ch;
        process.stdout.write("•");
      }
    };
    stdin.on("data", onData);
  });
}

interface SelectChoice<T> {
  value: T;
  label: string;
  hint?: string;
}

async function askSelect<T>(
  question: string,
  choices: SelectChoice<T>[],
  defaultIndex = 0,
): Promise<T> {
  const safeDefault = Math.max(0, Math.min(defaultIndex, choices.length - 1));
  console.log(`\n${c.terra}?${c.reset} ${c.bold}${question}${c.reset}`);

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    for (let i = 0; i < choices.length; i++) {
      const ch = choices[i]!;
      const mark = i === safeDefault ? "*" : " ";
      console.log(`  ${mark} ${i + 1}) ${ch.label}${ch.hint ? ` — ${ch.hint}` : ""}`);
    }
    const raw = await askText(`Choose [1-${choices.length}]`, String(safeDefault + 1));
    const idx = Number.parseInt(raw, 10) - 1;
    return choices[idx >= 0 && idx < choices.length ? idx : safeDefault]!.value;
  }

  return new Promise((resolve) => {
    let idx = safeDefault;
    let rendered = false;

    const render = () => {
      if (rendered) {
        process.stdout.write(`\x1b[${choices.length + 1}A`);
      }
      rendered = true;
      for (let i = 0; i < choices.length; i++) {
        const ch = choices[i]!;
        const active = i === idx;
        const ptr = active ? `${c.terra}❯${c.reset}` : " ";
        const num = `${c.dim}${i + 1}.${c.reset}`;
        const text = active ? `${c.bold}${ch.label}${c.reset}` : ch.label;
        const hint = ch.hint ? ` ${c.dim}${ch.hint}${c.reset}` : "";
        process.stdout.write(`\x1b[2K  ${ptr} ${num} ${text}${hint}\n`);
      }
      process.stdout.write(`\x1b[2K  ${c.dim}Use ↑/↓ or 1-${choices.length}, then Enter${c.reset}\n`);
    };

    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    render();

    const finish = (selectedIdx: number) => {
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      stdin.removeListener("data", onData);
      resolve(choices[selectedIdx]!.value);
    };

    const onData = (buf: Buffer) => {
      const key = buf.toString("utf8");
      if (key === "\u0003") {
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        process.stdout.write("\n");
        process.exit(130);
      }
      if (key === "\r" || key === "\n") {
        finish(idx);
        return;
      }
      if (key === "\x1b[A" || key === "k") {
        idx = (idx - 1 + choices.length) % choices.length;
        render();
        return;
      }
      if (key === "\x1b[B" || key === "j") {
        idx = (idx + 1) % choices.length;
        render();
        return;
      }
      const num = Number.parseInt(key, 10);
      if (num >= 1 && num <= choices.length) {
        idx = num - 1;
        render();
      }
    };

    stdin.on("data", onData);
  });
}

// ─── Display Formatting ────────────────────────────────────────────────────

function printBanner(subtitle: string): void {
  console.log("");
  console.log(`${c.terra}${c.bold}╭─ Neev (नींव) · ${subtitle}${c.reset}`);
  console.log(`${c.dim}│  Local-First Autonomous Personal Co-Founder${c.reset}`);
  console.log(`${c.terra}╰─────────────────────────────────────────────────────────${c.reset}`);
}

function statusIcon(ok: boolean, warn = false): string {
  if (ok) return `${c.green}✓${c.reset}`;
  if (warn) return `${c.yellow}!${c.reset}`;
  return `${c.dim}○${c.reset}`;
}

function printReadinessReport(report: SetupReadinessReport): void {
  console.log(`\n${c.bold}  AI Brains — Subscription CLIs ($0 extra API cost)${c.reset}`);
  for (const p of report.providers.filter((x) => x.billingKind === "subscription")) {
    const icon = statusIcon(p.installed && p.authenticated, p.installed && !p.authenticated);
    const activeBadge = report.activeRunner === p.id ? ` ${c.cyan}[active]${c.reset}` : "";
    const ver = p.version ? `${c.dim}${p.version.slice(0, 22)}${c.reset}  ` : "";
    console.log(`   ${icon} ${c.bold}${p.label.padEnd(26)}${c.reset} ${ver}${p.authDetail}${activeBadge}`);
  }

  console.log(`\n${c.bold}  AI Brains — Direct API Keys (pi-dev · pay-per-use)${c.reset}`);
  const pi = report.providers.find((x) => x.id === "pi");
  if (pi) {
    const icon = statusIcon(pi.authenticated, false);
    const activeBadge = report.activeRunner === "pi" ? ` ${c.cyan}[active]${c.reset}` : "";
    console.log(`   ${icon} ${c.bold}${pi.label.padEnd(26)}${c.reset} ${pi.authDetail}${activeBadge}`);
  }

  console.log(`\n${c.bold}  System & Capabilities${c.reset}`);
  for (const cap of report.capabilities) {
    const icon = statusIcon(cap.status === "ready", cap.status === "attention");
    console.log(`   ${icon} ${cap.label.padEnd(32)} ${c.dim}${cap.detail}${c.reset}`);
  }

  const daemonLine = report.daemonRunning
    ? `${c.green}● Running${c.reset} at ${ORIGIN}${report.daemonServiceManaged ? " (systemd 24/7)" : ""}`
    : `${c.dim}○ Stopped${c.reset} (${ORIGIN})`;
  console.log(`\n  ${c.bold}Daemon:${c.reset}    ${daemonLine}`);
  console.log(`  ${c.bold}Workspace:${c.reset} ${c.dim}${report.neevHome}${c.reset}`);
}

// ─── Brain Setup Step ──────────────────────────────────────────────────────

async function configureApiKeys(creds: CredentialStore): Promise<{ ok: boolean; model?: string; dailyCap?: number }> {
  const choice = await askSelect(
    "Which API provider key would you like to configure?",
    API_KEY_PROVIDERS.map((p) => ({
      value: p,
      label: p.label,
      hint: creds.getSecret(p.envKey) ? "already configured" : p.envKey,
    })),
  );

  const key = await askSecret(`Paste your ${choice.envKey}`);
  if (!key) {
    console.log(`${c.yellow}!${c.reset} No key entered.`);
    return { ok: false };
  }
  creds.set(choice.envKey, key);
  console.log(`${c.green}✓${c.reset} Saved ${choice.envKey} securely.`);

  const capRaw = await askText("Daily API spend safety cap (USD)", "2.00");
  const cap = Number.parseFloat(capRaw);
  return {
    ok: true,
    model: choice.defaultModel,
    dailyCap: Number.isFinite(cap) && cap > 0 ? cap : 2.0,
  };
}

async function setupSingleBrain(
  provider: SetupProviderStatus,
  creds: CredentialStore,
  paths: NeevPaths,
): Promise<{ ready: boolean; model: string; dailyCap?: number }> {
  if (provider.id === "pi") {
    if (provider.authenticated) {
      const addMore = await askConfirm("API key already configured. Add or replace a key?", false);
      if (!addMore) return { ready: true, model: provider.defaultModel };
    }
    const res = await configureApiKeys(creds);
    if (!res.ok) return { ready: false, model: provider.defaultModel };
    return { ready: true, model: res.model ?? provider.defaultModel, dailyCap: res.dailyCap };
  }

  let binaryPath = provider.binaryPath;

  // 1) Install if missing
  if (!provider.installed) {
    const cat = PROVIDER_CATALOG[provider.id];
    if (!cat.installCommand) {
      console.log(`\n${c.yellow}!${c.reset} ${c.bold}${provider.label}${c.reset} cannot be installed automatically.`);
      console.log(`  ${cat.installNote}`);
      return { ready: false, model: provider.defaultModel };
    }

    console.log(`\n  Official install command: ${c.cyan}${cat.installCommand}${c.reset}`);
    const confirmed = await askConfirm(`Install ${provider.label} now?`, true);
    if (!confirmed) {
      return { ready: false, model: provider.defaultModel };
    }
    console.log(`${c.dim}Installing ${provider.label}...${c.reset}\n`);
    const installRes = await runProviderInstall(provider.id, { interactive: true });
    if (!installRes.ok) {
      console.log(`${c.red}✗${c.reset} Install failed: ${installRes.error}`);
      return { ready: false, model: provider.defaultModel };
    }
    const resolved = resolveWorkingBinary(cat.binaryName!);
    if (!resolved) {
      console.log(`${c.yellow}!${c.reset} Installed, but \`${cat.binaryName}\` was not found on PATH yet.`);
      console.log(`  Try opening a new shell or verify your npm/local bin directory is on PATH.`);
      return { ready: false, model: provider.defaultModel };
    }
    binaryPath = resolved.path;
    console.log(`${c.green}✓${c.reset} Installed ${provider.label} (${resolved.version}) at ${resolved.path}`);
  }

  // 2) Authenticate if not signed in
  if (!provider.authenticated && binaryPath) {
    const cat = PROVIDER_CATALOG[provider.id];
    const shouldLogin = await askConfirm(
      `Sign in to ${provider.label} now via \`${cat.loginCommand}\`?`,
      true,
    );
    if (!shouldLogin) {
      return { ready: false, model: provider.defaultModel };
    }
    console.log(`\n${c.dim}Launching \`${cat.loginCommand}\`... follow the browser/terminal instructions.${c.reset}\n`);
    const loginRes = await runProviderLogin(provider.id, binaryPath, { interactive: true });
    if (!loginRes.ok) {
      console.log(`${c.yellow}!${c.reset} Login did not complete cleanly: ${loginRes.error}`);
    }
  }

  // 3) Re-probe to confirm live auth & models
  const runners = buildRunners(creds);
  const adapter = runners.get(provider.id);
  if (!adapter) return { ready: false, model: provider.defaultModel };
  const fresh = await adapter.probe(null);
  if (!fresh.installed || !fresh.authenticated) {
    console.log(`${c.yellow}!${c.reset} ${provider.label} still reports not signed in (${fresh.error ?? "check auth"}).`);
    return { ready: false, model: fresh.models[0]?.id ?? provider.defaultModel };
  }

  console.log(`${c.green}✓${c.reset} ${provider.label} is signed in! (${fresh.models.length} model${fresh.models.length === 1 ? "" : "s"} available)`);

  // 4) Optional quick smoke test
  const chosenModel = fresh.models[0]?.id ?? provider.defaultModel;
  const runPing = await askConfirm(`Run a quick 1-sentence live check with ${chosenModel}?`, true);
  if (runPing) {
    process.stdout.write(`${c.dim}  Pinging ${provider.id} (${chosenModel})...${c.reset}`);
    const ping = await testProviderLive(adapter, chosenModel, paths.workspaceDir);
    if (ping.ok) {
      console.log(` ${c.green}✓ READY${c.reset} ${c.dim}(${(ping.latencyMs / 1000).toFixed(1)}s)${c.reset}`);
    } else {
      console.log(` ${c.yellow}! Warning:${c.reset} ${ping.error ?? "no response"}`);
    }
  }

  return { ready: true, model: chosenModel };
}

async function runBrainStep(
  initialReport: SetupReadinessReport,
  creds: CredentialStore,
  paths: NeevPaths,
): Promise<{
  activeRunner: SetupBrainId;
  activeModel: string;
  failoverChain: RunnerId[];
  autoFailover: boolean;
  dailyApiSpendCapUsd?: number;
}> {
  let report = initialReport;
  let dailyApiSpendCapUsd: number | undefined;

  while (true) {
    const ready = report.providers.filter((p) => p.installed && p.authenticated);
    const needAuth = report.providers.filter((p) => p.installed && !p.authenticated && p.billingKind === "subscription");
    const notInstalled = report.providers.filter((p) => !p.installed && p.billingKind === "subscription");
    const pi = report.providers.find((p) => p.id === "pi")!;

    type BrainAction =
      | { kind: "use"; provider: SetupProviderStatus }
      | { kind: "setup"; provider: SetupProviderStatus };

    const choices: SelectChoice<BrainAction>[] = [];

    for (const p of ready) {
      choices.push({
        value: { kind: "use", provider: p },
        label: `Use ${p.label}`,
        hint: `✓ Ready · ${p.authDetail}`,
      });
    }
    for (const p of needAuth) {
      choices.push({
        value: { kind: "setup", provider: p },
        label: `Sign in to ${p.label}`,
        hint: `! Installed · run \`${p.loginCommand}\``,
      });
    }
    for (const p of notInstalled) {
      choices.push({
        value: { kind: "setup", provider: p },
        label: `Install & connect ${p.label}`,
        hint: p.installCommand ? `runs \`${p.installCommand}\`` : "manual install",
      });
    }
    if (!pi.authenticated) {
      choices.push({
        value: { kind: "setup", provider: pi },
        label: "Use Direct API Keys (pi-dev)",
        hint: "Gemini / Anthropic / OpenAI / OpenRouter · no subscription needed",
      });
    } else {
      choices.push({
        value: { kind: "setup", provider: pi },
        label: "Add / update Direct API Key (pi-dev)",
        hint: pi.authDetail,
      });
    }

    const picked = await askSelect("Step 1/4 · Choose your primary AI brain:", choices, 0);

    if (picked.kind === "use") {
      const p = picked.provider;
      let model = p.defaultModel;
      if (p.models.length > 1) {
        const topModels = p.models.slice(0, 6);
        const currentIdx = Math.max(
          0,
          topModels.findIndex((m) => m.id === (report.activeRunner === p.id ? report.activeModel : p.defaultModel)),
        );
        model = await askSelect(
          `Choose default model for ${p.label}:`,
          topModels.map((m) => ({ value: m.id, label: m.label, hint: m.id })),
          currentIdx,
        );
      }

      const otherReady = ready.filter((x) => x.id !== p.id).map((x) => x.id);
      let autoFailover = false;
      const failoverChain: RunnerId[] = [p.id, ...otherReady];
      if (otherReady.length > 0) {
        autoFailover = await askConfirm(
          `Enable automatic failover to backup brain (${otherReady.join(" → ")}) if rate-limited?`,
          true,
        );
      }
      return {
        activeRunner: p.id,
        activeModel: model,
        failoverChain,
        autoFailover,
        dailyApiSpendCapUsd,
      };
    }

    // Install / login / API key setup path
    const outcome = await setupSingleBrain(picked.provider, creds, paths);
    if (outcome.dailyCap) dailyApiSpendCapUsd = outcome.dailyCap;

    // Re-scan after setup
    const cfg = loadConfig(paths);
    report = await scanSystemReadiness({
      paths,
      config: cfg,
      creds,
      hasExistingHistory: hasExistingChatHistory(paths),
    });

    if (outcome.ready) {
      const readyNow = report.providers.filter((x) => x.installed && x.authenticated);
      const otherReady = readyNow.filter((x) => x.id !== picked.provider.id).map((x) => x.id);
      return {
        activeRunner: picked.provider.id,
        activeModel: outcome.model,
        failoverChain: [picked.provider.id, ...otherReady],
        autoFailover: otherReady.length > 0,
        dailyApiSpendCapUsd,
      };
    }

    const tryAgain = await askConfirm("Choose a different AI brain or try again?", true);
    if (!tryAgain) {
      // Allow completing setup in fallback mode so user isn't trapped
      return {
        activeRunner: report.recommendedRunner ?? "agy",
        activeModel: report.activeModel,
        failoverChain: ["agy", "codex", "claude", "pi"],
        autoFailover: false,
        dailyApiSpendCapUsd,
      };
    }
  }
}

// ─── Service & Optional Superpowers Helpers ────────────────────────────────

function runNeevBin(args: string[]): boolean {
  const res = spawnSync(process.execPath, [NEEV_CLI, ...args], {
    stdio: "inherit",
    env: { ...process.env, NEEV_PORT: PORT },
  });
  return res.status === 0;
}

async function triggerDaemonOptionalBackground(path: string, label: string): Promise<void> {
  try {
    const res = await fetch(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(4_000),
    });
    if (res.ok) {
      console.log(`  ${c.green}✓${c.reset} Queued ${label} in background (check progress in UI)`);
    } else {
      console.log(`  ${c.dim}○${c.reset} ${label} can be triggered anytime in Preferences`);
    }
  } catch {
    console.log(`  ${c.dim}○${c.reset} ${label} can be triggered anytime in Preferences`);
  }
}

// ─── Wizard Entry Points ───────────────────────────────────────────────────

async function runDoctor(paths: NeevPaths, fixMode: boolean, jsonMode: boolean): Promise<void> {
  bootstrapNeevHome(paths);
  const config = loadConfig(paths);
  const creds = new CredentialStore(paths.secretsPath);
  const report = await scanSystemReadiness({
    paths,
    config,
    creds,
    hasExistingHistory: hasExistingChatHistory(paths),
  });

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  printBanner("System Doctor");
  printReadinessReport(report);

  const issues: string[] = [];
  if (report.readyBrainCount === 0) {
    issues.push("No AI brain is authenticated yet. Run `neev setup brain` to connect Antigravity, Codex, Claude, or an API key.");
  }
  const activeProv = report.providers.find((p) => p.id === report.activeRunner);
  if (activeProv && (!activeProv.installed || !activeProv.authenticated)) {
    issues.push(`Active brain \`${activeProv.id}\` is not ready (${activeProv.authDetail}). Run \`neev setup brain\`.`);
  }
  for (const p of report.providers) {
    if (p.billingKind === "subscription" && p.installed && !p.authenticated) {
      issues.push(`${p.label} is installed but signed out — run \`${p.loginCommand}\` (or \`neev doctor --fix\`).`);
    }
  }
  if (!report.daemonRunning) {
    issues.push("Daemon `neevd` is stopped. Run `neev start` or `neev service install`.");
  }

  if (issues.length === 0) {
    console.log(`\n${c.green}${c.bold}✓ Everything looks healthy!${c.reset} Ready to roll.\n`);
    return;
  }

  console.log(`\n${c.yellow}${c.bold}Suggested fixes:${c.reset}`);
  for (const line of issues) {
    console.log(`  • ${line}`);
  }

  if (fixMode && process.stdin.isTTY) {
    console.log("");
    for (const p of report.providers) {
      if (p.billingKind === "subscription" && p.installed && !p.authenticated && p.binaryPath) {
        const doSignIn = await askConfirm(`Sign in to ${p.label} now?`, false);
        if (doSignIn) {
          await runProviderLogin(p.id, p.binaryPath, { interactive: true });
        }
      }
    }
    if (!report.daemonRunning) {
      const doStart = await askConfirm("Start neevd daemon now?", true);
      if (doStart) runNeevBin(["start", "--skip-setup"]);
    }
  }
  console.log("");
}

async function runWizard(paths: NeevPaths, section?: string): Promise<void> {
  bootstrapNeevHome(paths);
  const config = loadConfig(paths);
  const identity = loadIdentity(paths);
  const creds = new CredentialStore(paths.secretsPath);

  printBanner(section ? `Setup · ${section}` : "First-Time Setup");
  console.log(`${c.dim}Scanning your machine...${c.reset}`);

  const report = await scanSystemReadiness({
    paths,
    config,
    creds,
    hasExistingHistory: hasExistingChatHistory(paths),
  });
  printReadinessReport(report);

  // Step 1: Brain
  let brainSelection: {
    activeRunner: SetupBrainId;
    activeModel: string;
    failoverChain: RunnerId[];
    autoFailover: boolean;
    dailyApiSpendCapUsd?: number;
  } = {
    activeRunner: (report.recommendedRunner ?? "agy") as SetupBrainId,
    activeModel: config.activeModel,
    failoverChain: config.failoverChain,
    autoFailover: config.autoFailover,
  };

  if (!section || section === "brain") {
    brainSelection = await runBrainStep(report, creds, paths);
  }

  // Step 2: Co-Founder Profile
  let founderName = "";
  let companyFocus = "";
  let agentName = identity.name;
  let agentAvatar = identity.avatar;

  if (!section || section === "profile") {
    console.log(`\n${c.bold}Step 2/4 · Quick Co-Founder Intro${c.reset} ${c.dim}(press Enter to keep defaults)${c.reset}`);
    founderName = await askText("What should your agent call you?", defaultFounderName());
    companyFocus = await askText(
      "What are you building or focusing on? (1 line, optional)",
      "",
    );
    agentName = await askText("Name your AI co-founder", identity.name || "tony");
    const avatarChoice = await askSelect(
      "Pick a 3D companion avatar:",
      [
        { value: "K", label: "Kiran", hint: "Calm, focused modern founder co-pilot" },
        { value: "T", label: "Tara", hint: "Expressive 3D anime strategist" },
        { value: "O", label: "Orion", hint: "Futuristic studio architect" },
        { value: "B", label: "Kibo", hint: "Playful terracotta-and-sage lucky 3D cat" },
        { value: "N", label: "Noa", hint: "Friendly ceramic & visor companion bot" },
      ],
      Math.max(0, ["K", "T", "O", "B", "N"].indexOf(identity.avatar)),
    );
    agentAvatar = avatarChoice;
  }

  // Persist config + identity immediately
  const applied = applySetupCompletion(paths, {
    activeRunner: brainSelection.activeRunner,
    activeModel: brainSelection.activeModel,
    failoverChain: brainSelection.failoverChain,
    autoFailover: brainSelection.autoFailover,
    dailyApiSpendCapUsd: brainSelection.dailyApiSpendCapUsd,
    founderName,
    companyFocus,
    agentName,
    agentAvatar,
  });

  // Step 3: 24/7 Background Daemon Service
  const systemdCap = report.capabilities.find((x) => x.id === "systemd");
  let installedService = report.daemonServiceManaged;
  if (!section || section === "service") {
    console.log(`\n${c.bold}Step 3/4 · Always-On 24/7 Background Mode${c.reset}`);
    if (process.platform === "linux" && systemdCap) {
      const wantService = await askConfirm(
        "Run Neev 24/7 as a systemd --user service (autostart on login + auto-restart)?",
        true,
      );
      if (wantService) {
        installedService = runNeevBin(["service", "install"]);
      } else {
        runNeevBin(["start", "--skip-setup"]);
      }
    } else {
      runNeevBin(["start", "--skip-setup"]);
    }
  } else if (report.daemonRunning) {
    // Restart daemon so newly saved config/brain takes effect cleanly
    runNeevBin(["restart"]);
  }

  // Step 4: Optional Superpowers (non-blocking!)
  if (!section || section === "connectors") {
    const ghCap = report.capabilities.find((x) => x.id === "github");
    const voiceCap = report.capabilities.find((x) => x.id === "voice");
    const embCap = report.capabilities.find((x) => x.id === "embeddings");

    const optionalItems: { id: string; label: string }[] = [];
    if (ghCap && ghCap.status !== "ready" && resolveWorkingBinary("gh")) {
      optionalItems.push({ id: "gh", label: "Sign in to GitHub (`gh auth login`)" });
    }
    if (voiceCap && voiceCap.status !== "ready") {
      optionalItems.push({ id: "voice", label: "Download local Voice Dictation (Parakeet v3, runs in background)" });
    }
    if (embCap && embCap.status !== "ready") {
      optionalItems.push({ id: "embeddings", label: "Warm up local Semantic Memory embeddings (runs in background)" });
    }

    if (optionalItems.length > 0) {
      console.log(`\n${c.bold}Step 4/4 · Optional Superpowers${c.reset} ${c.dim}(skippable — all configurable in UI anytime)${c.reset}`);
      for (const item of optionalItems) {
        const yes = await askConfirm(`Enable: ${item.label}?`, false);
        if (!yes) continue;
        if (item.id === "gh") {
          spawnSync("gh", ["auth", "login"], { stdio: "inherit" });
        } else if (item.id === "voice") {
          await triggerDaemonOptionalBackground("/api/voice/setup", "Parakeet v3 voice model");
        } else if (item.id === "embeddings") {
          await triggerDaemonOptionalBackground("/api/memory/embeddings/setup", "local embeddings model");
        }
      }
    }
  }

  // Ready summary card
  console.log("");
  console.log(`${c.green}${c.bold}✓ Neev is ready!${c.reset}`);
  console.log(`  ${c.bold}Co-Founder:${c.reset} ${applied.identity.name}`);
  console.log(`  ${c.bold}Brain:${c.reset}      ${applied.config.activeRunner} · ${applied.config.activeModel}`);
  if (applied.config.autoFailover && applied.config.failoverChain.length > 1) {
    console.log(`  ${c.bold}Failover:${c.reset}   ${applied.config.failoverChain.join(" → ")}`);
  }
  console.log(
    `  ${c.bold}Daemon:${c.reset}     ${c.green}● Running${c.reset} at ${ORIGIN}${installedService ? " (systemd 24/7)" : ""}`,
  );
  console.log(`  ${c.bold}Workspace:${c.reset}  ${paths.home}`);

  // Offer UI handoff when a display is present and running full setup
  const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY || process.platform === "darwin");
  if (!section && hasDisplay && process.stdin.isTTY) {
    const nextAction = await askSelect(
      "How would you like to open Neev?",
      [
        { value: "desktop", label: "Open Desktop App", hint: "Recommended" },
        { value: "web", label: `Open in Browser (${ORIGIN})` },
        { value: "stay", label: "Stay in terminal", hint: "daemon keeps running in background" },
      ],
      0,
    );
    if (nextAction === "desktop") runNeevBin(["open", "--desktop"]);
    else if (nextAction === "web") runNeevBin(["open", "--web"]);
  }
  console.log("");
}

async function notifyDaemonAuthRefresh(runnerId?: RunnerId, reloadConfig = false): Promise<boolean> {
  try {
    const res = await fetch(`${ORIGIN}/api/setup/refresh-auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(runnerId ? { runnerId } : {}), reloadConfig }),
      signal: AbortSignal.timeout(8_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function runAuthCommand(
  paths: NeevPaths,
  action: string,
  targetArg: string | undefined,
  opts: { deviceAuth: boolean; noBrowser: boolean; json: boolean },
): Promise<void> {
  bootstrapNeevHome(paths);
  const config = loadConfig(paths);
  const creds = new CredentialStore(paths.secretsPath);
  const report = await scanSystemReadiness({
    paths,
    config,
    creds,
    hasExistingHistory: hasExistingChatHistory(paths),
  });

  if (action === "status" || !action) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            activeRunner: report.activeRunner,
            activeModel: report.activeModel,
            readyBrainCount: report.readyBrainCount,
            providers: report.providers,
          },
          null,
          2,
        ),
      );
      return;
    }
    printBanner("AI Provider Auth Status");
    console.log("");
    for (const p of report.providers) {
      const isWarn = p.billingKind === "subscription" && p.installed && !p.authenticated;
      const icon = statusIcon(p.installed && p.authenticated, isWarn);
      const activeBadge = report.activeRunner === p.id ? ` ${c.cyan}[active]${c.reset}` : "";
      const exp = p.authExpiresAt ? ` ${c.dim}(expires ${p.authExpiresAt})${c.reset}` : "";
      console.log(`  ${icon} ${c.bold}${p.label.padEnd(28)}${c.reset} ${p.authDetail}${exp}${activeBadge}`);
    }
    console.log("");
    console.log(`${c.dim}  Reconnect or add a brain:  neev auth login <agy|codex|claude|pi>${c.reset}`);
    console.log(`${c.dim}  Switch active brain:       neev auth switch <agy|codex|claude|pi>${c.reset}\n`);
    return;
  }

  const validIds = new Set<SetupBrainId>(["agy", "codex", "claude", "pi"]);
  let target: SetupBrainId | undefined =
    targetArg && validIds.has(targetArg as SetupBrainId) ? (targetArg as SetupBrainId) : undefined;

  if (action === "login") {
    if (!target) {
      target = await askSelect(
        "Which AI provider would you like to sign in or reconnect?",
        report.providers.map((p) => ({
          value: p.id,
          label: p.label,
          hint: p.installed && p.authenticated ? `✓ Signed in (${p.accountLabel ?? "ready"}) · re-auth` : p.authDetail,
        })),
        Math.max(0, report.providers.findIndex((p) => p.installed && !p.authenticated)),
      );
    }

    const prov = report.providers.find((p) => p.id === target)!;
    if (prov.id === "pi") {
      const res = await configureApiKeys(creds);
      if (!res.ok) return;
      const synced = await notifyDaemonAuthRefresh("pi", false);
      console.log(
        synced
          ? `${c.green}✓${c.reset} Live daemon refreshed — API key is ready immediately!`
          : `${c.green}✓${c.reset} API key saved.`,
      );
      return;
    }

    let binPath = prov.binaryPath;
    const cat = PROVIDER_CATALOG[prov.id];
    if (!prov.installed) {
      if (!cat.installCommand) {
        console.log(`${c.yellow}!${c.reset} ${prov.label} is not installed. ${cat.installNote}`);
        return;
      }
      console.log(`  Official install command: ${c.cyan}${cat.installCommand}${c.reset}`);
      const doInstall = await askConfirm(`Install ${prov.label} now?`, true);
      if (!doInstall) return;
      const ins = await runProviderInstall(prov.id, { interactive: true });
      if (!ins.ok) {
        console.log(`${c.red}✗${c.reset} Install failed: ${ins.error}`);
        process.exit(1);
      }
      const resolved = resolveWorkingBinary(cat.binaryName!);
      if (!resolved) {
        console.log(`${c.yellow}!${c.reset} Installed, but \`${cat.binaryName}\` was not found on PATH yet.`);
        process.exit(1);
      }
      binPath = resolved.path;
    }

    const extraArgs: string[] = [];
    if (prov.id === "codex" && opts.deviceAuth) extraArgs.push("--device-auth");
    if (prov.id === "agy" && opts.noBrowser) extraArgs.push("--no-browser");

    console.log(
      `\n${c.dim}Launching \`${cat.loginCommand}${extraArgs.length ? ` ${extraArgs.join(" ")}` : ""}\`...${c.reset}\n`,
    );
    const loginRes = await runProviderLogin(prov.id, binPath!, { interactive: true, extraArgs });
    if (!loginRes.ok) {
      console.log(`${c.yellow}!${c.reset} Login exited with a notice: ${loginRes.error}`);
    }

    const runners = buildRunners(creds);
    const adapter = runners.get(prov.id);
    const fresh = adapter ? await adapter.probe(null) : null;
    if (fresh?.installed && fresh.authenticated) {
      const acct = fresh.accountLabel ? ` (${fresh.accountLabel})` : "";
      console.log(`${c.green}✓${c.reset} ${prov.label} authenticated${acct} · ${fresh.models.length} model(s) ready!`);
      const synced = await notifyDaemonAuthRefresh(prov.id, false);
      if (synced) {
        console.log(`${c.green}✓${c.reset} Live daemon & UI updated (warm sessions refreshed — no restart needed).`);
      }
    } else {
      console.log(`${c.yellow}!${c.reset} ${prov.label} still reports unauthenticated (${fresh?.error ?? "check login"}).`);
      process.exit(1);
    }
    return;
  }

  if (action === "switch") {
    if (!target) {
      const ready = report.providers.filter((p) => p.installed && p.authenticated);
      const list = ready.length > 0 ? ready : report.providers;
      target = await askSelect(
        "Switch active AI brain to:",
        list.map((p) => ({
          value: p.id,
          label: p.label,
          hint: p.id === report.activeRunner ? "current" : p.authDetail,
        })),
        0,
      );
    }
    const prov = report.providers.find((p) => p.id === target)!;
    if (!prov.installed || !prov.authenticated) {
      console.log(`${c.yellow}!${c.reset} ${prov.label} is not signed in yet (${prov.authDetail}).`);
      const doLogin = process.stdin.isTTY ? await askConfirm(`Sign in to ${prov.label} now?`, true) : false;
      if (!doLogin) process.exit(1);
      await runAuthCommand(paths, "login", prov.id, opts);
    }
    const refreshed = await scanSystemReadiness({
      paths,
      config,
      creds,
      hasExistingHistory: hasExistingChatHistory(paths),
    });
    const freshProv = refreshed.providers.find((p) => p.id === target)!;
    if (!freshProv.installed || !freshProv.authenticated) process.exit(1);

    const applied = applySetupCompletion(paths, {
      activeRunner: freshProv.id,
      activeModel: freshProv.defaultModel,
    });
    const synced = await notifyDaemonAuthRefresh(freshProv.id, true);
    console.log(
      `${c.green}✓${c.reset} Active brain switched to ${c.bold}${freshProv.label}${c.reset} (${applied.config.activeModel})${
        synced ? " · live daemon updated!" : ""
      }`,
    );
    return;
  }

  console.log("Usage: neev auth <status | login [agy|codex|claude|pi] | switch [agy|codex|claude|pi]>");
}

// ─── Main Dispatcher ───────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const modeArg = argv.find((a) => a.startsWith("--mode="))?.split("=")[1] ?? "setup";
const sectionArg = argv.find((a) => a.startsWith("--section="))?.split("=")[1];
const authActionArg = argv.find((a) => a.startsWith("--auth-action="))?.split("=")[1] ?? "status";
const authTargetArg = argv.find((a) => a.startsWith("--auth-target="))?.split("=")[1];
const fixFlag = argv.includes("--fix");
const jsonFlag = argv.includes("--json");
const deviceAuthFlag = argv.includes("--device-auth");
const noBrowserFlag = argv.includes("--no-browser");

const paths = resolvePaths();

if (modeArg === "auth") {
  await runAuthCommand(paths, authActionArg, authTargetArg, {
    deviceAuth: deviceAuthFlag,
    noBrowser: noBrowserFlag,
    json: jsonFlag,
  });
} else if (modeArg === "doctor") {
  await runDoctor(paths, fixFlag, jsonFlag);
} else if (modeArg === "check") {
  // Fast preflight used by `neev start`:
  // Only trigger the interactive wizard if first-run or no brain is ready (and stdin is a TTY).
  const hasConfig = existsSync(paths.configPath);
  const hasHistory = hasExistingChatHistory(paths);
  const config = hasConfig ? loadConfig(paths) : null;
  const creds = new CredentialStore(paths.secretsPath);

  const alreadyMarkedDone = config?.setupCompleted === true || (config?.setupCompleted === undefined && hasHistory);

  if (alreadyMarkedDone) {
    // Quick check: is the active runner ready?
    const runners = buildRunners(creds);
    const active = runners.get(config?.activeRunner ?? "agy");
    const activeHealth = active ? await active.probe(null) : null;
    if (activeHealth?.installed && activeHealth?.authenticated) {
      process.exit(0);
    }
    // Check if any fallback brain is ready
    const report = await scanSystemReadiness({
      paths,
      config: config ?? loadConfig(paths),
      creds,
      runners,
      hasExistingHistory: hasHistory,
    });
    if (report.readyBrainCount > 0) {
      process.exit(0);
    }
    // Zero brains ready!
    if (process.stdin.isTTY) {
      console.log(`${c.yellow}!${c.reset} No authenticated AI brain detected — launching setup wizard...`);
      await runWizard(paths, "brain");
      process.exit(10); // signal to `neev start` that wizard already started/restarted daemon
    }
    process.exit(0);
  }

  // First-time user!
  if (process.stdin.isTTY) {
    await runWizard(paths);
    process.exit(10); // wizard handled starting daemon & opening UI
  }
  // Non-interactive shell: bootstrap defaults cleanly and let daemon boot into UI-second setup mode
  bootstrapNeevHome(paths);
  process.exit(0);
} else {
  await runWizard(paths, sectionArg);
}
