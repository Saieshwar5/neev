import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  NeevConfig,
  RunnerHealth,
  SetupCapabilityStatus,
  SetupProviderStatus,
  SetupReadinessReport,
} from "@neev/core";
import type { CredentialStore } from "../credentials.ts";
import type { NeevPaths } from "../paths.ts";
import { AgyRunner } from "../runners/agy.ts";
import { ClaudeRunner } from "../runners/claude.ts";
import { CodexRunner } from "../runners/codex.ts";
import { PiOpenRouterRunner } from "../runners/pi-openrouter.ts";
import { resolveWorkingBinary } from "../runners/resolve-bin.ts";
import type { RunnerAdapter } from "../runners/types.ts";
import { API_KEY_PROVIDERS, PROVIDER_CATALOG, PROVIDER_ORDER, refreshProcessPath, type SetupBrainId } from "./catalog.ts";

export interface ScanReadinessOptions {
  paths: NeevPaths;
  config: NeevConfig;
  creds: CredentialStore;
  runners?: Map<string, RunnerAdapter>;
  /** Set true when called from inside the running neevd HTTP server. */
  inDaemon?: boolean;
  /** Daemon origin for external probes (CLI / doctor). */
  daemonOrigin?: string;
  /** True if the workspace already has user messages (for backward-compatible setupCompleted inference). */
  hasExistingHistory?: boolean;
}

const CHROME_CANDIDATES = [
  "/opt/google/chrome/chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

function detectChromeBinary(): string | null {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  const fromPath = resolveWorkingBinary("google-chrome") ?? resolveWorkingBinary("chromium");
  return fromPath?.path ?? null;
}

function probeSystemdStatus(): { available: boolean; active: boolean; enabled: boolean } {
  if (process.platform !== "linux") return { available: false, active: false, enabled: false };
  try {
    execFileSync("systemctl", ["--user", "--version"], { stdio: "ignore", timeout: 2_000 });
  } catch {
    return { available: false, active: false, enabled: false };
  }
  let active = false;
  let enabled = false;
  try {
    active =
      execFileSync("systemctl", ["--user", "is-active", "neevd.service"], {
        encoding: "utf8",
        timeout: 2_000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() === "active";
  } catch {
    active = false;
  }
  try {
    enabled =
      execFileSync("systemctl", ["--user", "is-enabled", "neevd.service"], {
        encoding: "utf8",
        timeout: 2_000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() === "enabled";
  } catch {
    enabled = false;
  }
  return { available: true, active, enabled };
}

function probeGithubCli(): SetupCapabilityStatus {
  const bin = resolveWorkingBinary("gh");
  if (!bin) {
    return { id: "github", label: "GitHub CLI (gh)", status: "optional", detail: "Not installed (optional)", optional: true };
  }
  try {
    execFileSync(bin.path, ["auth", "status"], { stdio: "ignore", timeout: 3_000 });
    return { id: "github", label: "GitHub CLI (gh)", status: "ready", detail: "Signed in", optional: true };
  } catch {
    return { id: "github", label: "GitHub CLI (gh)", status: "optional", detail: "Installed · run `gh auth login`", optional: true };
  }
}

function probeGwsCli(): SetupCapabilityStatus {
  const bin = resolveWorkingBinary("gws");
  if (!bin) {
    return {
      id: "gws",
      label: "Google Workspace (gws)",
      status: "optional",
      detail: "Not installed (optional · Gmail/Calendar/Drive)",
      optional: true,
    };
  }
  const hasConfig =
    existsSync(join(homedir(), ".config", "gws")) ||
    existsSync(join(homedir(), ".gws"));
  return {
    id: "gws",
    label: "Google Workspace (gws)",
    status: hasConfig ? "ready" : "optional",
    detail: hasConfig ? "Installed & configured" : "Installed · sign in to enable Gmail/Calendar/Drive",
    optional: true,
  };
}

function hasModelFiles(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    return readdirSync(dir).some((entry) => !entry.startsWith("."));
  } catch {
    return false;
  }
}

async function probeDaemonHealth(
  inDaemon: boolean | undefined,
  origin: string,
): Promise<{ running: boolean; serviceManaged: boolean }> {
  if (inDaemon) {
    const serviceManaged = Boolean(process.env.INVOCATION_ID || process.env.JOURNAL_STREAM);
    return { running: true, serviceManaged };
  }
  try {
    const res = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1_200) });
    if (!res.ok) return { running: false, serviceManaged: false };
    const data = (await res.json()) as { ok?: boolean; serviceManaged?: boolean };
    return { running: Boolean(data.ok), serviceManaged: Boolean(data.serviceManaged) };
  } catch {
    return { running: false, serviceManaged: false };
  }
}

function buildDefaultRunners(creds: CredentialStore): Map<string, RunnerAdapter> {
  return new Map<string, RunnerAdapter>([
    ["agy", new AgyRunner()],
    ["codex", new CodexRunner()],
    ["claude", new ClaudeRunner()],
    ["pi", new PiOpenRouterRunner(creds)],
  ]);
}

function formatProviderStatus(
  id: SetupBrainId,
  health: RunnerHealth,
  creds: CredentialStore,
): SetupProviderStatus {
  const cat = PROVIDER_CATALOG[id];
  const models = health.models ?? [];
  const defaultModel = models[0]?.id ?? cat.defaultModel();

  if (id === "pi") {
    const apiKeyProviders = API_KEY_PROVIDERS.map((p) => ({
      id: p.id,
      label: p.label,
      envKey: p.envKey,
      configured: Boolean(creds.getSecret(p.envKey)),
    }));
    const configuredLabels = apiKeyProviders.filter((p) => p.configured).map((p) => p.label.replace(" API", ""));
    return {
      id,
      label: cat.label,
      tagline: cat.tagline,
      billingKind: "api",
      installed: true,
      authenticated: health.authenticated,
      authDetail:
        configuredLabels.length > 0
          ? `Configured: ${configuredLabels.join(", ")}`
          : "No API keys configured yet",
      binaryPath: "built-in",
      version: health.version ?? "pi-ai",
      models,
      defaultModel,
      installCommand: null,
      installNote: cat.installNote,
      loginCommand: null,
      apiKeyProviders,
    };
  }

  let authDetail = "Not installed";
  if (health.installed && health.authenticated) {
    const acct = health.accountLabel ? `${health.accountLabel} · ` : "";
    authDetail = `${acct}${models.length} model${models.length === 1 ? "" : "s"}`;
  } else if (health.installed && !health.authenticated) {
    authDetail = health.error ?? `Installed · sign in with \`${cat.loginCommand}\``;
  }

  return {
    id,
    label: cat.label,
    tagline: cat.tagline,
    billingKind: "subscription",
    installed: health.installed,
    authenticated: health.authenticated,
    authDetail,
    accountLabel: health.accountLabel ?? null,
    authExpiresAt: health.authExpiresAt ?? null,
    binaryPath: health.binaryPath,
    version: health.version,
    models,
    defaultModel,
    installCommand: cat.installCommand,
    installNote: cat.installNote,
    loginCommand: cat.loginCommand,
  };
}

/**
 * Single source of truth for system & AI provider readiness.
 * Used by `neev start`, `neev setup`, `neev doctor`, and `GET /api/setup/status`.
 */
export async function scanSystemReadiness(opts: ScanReadinessOptions): Promise<SetupReadinessReport> {
  refreshProcessPath();
  const runners = opts.runners ?? buildDefaultRunners(opts.creds);
  const origin = opts.daemonOrigin ?? `http://127.0.0.1:${process.env.NEEV_PORT ?? "4747"}`;

  const [healthEntries, daemonHealth] = await Promise.all([
    Promise.all(
      PROVIDER_ORDER.map(async (id) => {
        const adapter = runners.get(id);
        if (!adapter) return null;
        const h = await adapter.probe(null);
        return formatProviderStatus(id, h, opts.creds);
      }),
    ),
    probeDaemonHealth(opts.inDaemon, origin),
  ]);

  const providers = healthEntries.filter((x): x is SetupProviderStatus => x !== null);
  const readyProviders = providers.filter((p) => p.installed && p.authenticated);
  const readyBrainCount = readyProviders.length;

  const activeIsReady = readyProviders.some((p) => p.id === opts.config.activeRunner);
  const recommendedRunner: SetupBrainId | null = activeIsReady
    ? (opts.config.activeRunner as SetupBrainId)
    : readyProviders[0]?.id ?? null;

  // Capabilities
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  const nodeCap: SetupCapabilityStatus = {
    id: "node",
    label: "Node.js Runtime",
    status: nodeMajor >= 22 ? "ready" : "attention",
    detail: `v${process.versions.node}${nodeMajor >= 22 ? "" : " (Node 22.6+ recommended)"}`,
    optional: false,
  };

  const chromeBin = detectChromeBinary();
  const browserCap: SetupCapabilityStatus = {
    id: "browser",
    label: "Browser Hands (Chrome/Chromium)",
    status: chromeBin ? "ready" : "optional",
    detail: chromeBin ? `Detected (${chromeBin})` : "Chrome/Chromium not found (install for browser automation)",
    optional: true,
  };

  const systemd = probeSystemdStatus();
  const systemdCap: SetupCapabilityStatus = {
    id: "systemd",
    label: "24/7 Background Service",
    status: systemd.active && systemd.enabled ? "ready" : systemd.available ? "optional" : "optional",
    detail:
      systemd.active && systemd.enabled
        ? "systemd --user active & autostart enabled"
        : systemd.available
          ? "systemd --user available (run `neev service install`)"
          : process.platform === "darwin"
            ? "macOS background mode available"
            : "Manual background mode",
    optional: true,
  };

  const voiceReady = hasModelFiles(opts.paths.voiceModelsDir);
  const voiceCap: SetupCapabilityStatus = {
    id: "voice",
    label: "Local Voice Dictation",
    status: voiceReady ? "ready" : "optional",
    detail: voiceReady ? "Local ONNX model installed" : "Optional · downloads in background when enabled",
    optional: true,
  };

  const embeddingsReady = hasModelFiles(opts.paths.embeddingModelsDir);
  const embeddingsCap: SetupCapabilityStatus = {
    id: "embeddings",
    label: "Local Semantic Memory",
    status: embeddingsReady ? "ready" : "optional",
    detail: embeddingsReady ? "Local embedding model ready" : "Optional · FTS5 active, vector model downloadable anytime",
    optional: true,
  };

  const capabilities: SetupCapabilityStatus[] = [
    nodeCap,
    browserCap,
    systemdCap,
    probeGithubCli(),
    probeGwsCli(),
    voiceCap,
    embeddingsCap,
  ];

  // Backward-compatible completion inference:
  // If user has explicit config.setupCompleted, obey it;
  // otherwise, existing workspaces with prior messages count as already set up.
  const setupCompleted =
    opts.config.setupCompleted === true
      ? true
      : opts.config.setupCompleted === false
        ? false
        : Boolean(opts.hasExistingHistory);

  const needsSetup = !setupCompleted || readyBrainCount === 0;

  return {
    checkedAt: Date.now(),
    setupCompleted,
    needsSetup,
    neevHome: opts.paths.home,
    activeRunner: opts.config.activeRunner,
    activeModel: opts.config.activeModel,
    readyBrainCount,
    recommendedRunner,
    daemonRunning: daemonHealth.running,
    daemonServiceManaged: daemonHealth.serviceManaged || systemd.active,
    providers,
    capabilities,
  };
}
