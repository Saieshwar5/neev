import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { CredentialStore } from "../src/credentials.ts";
import { bootstrapNeevHome, loadConfig, loadIdentity, resolvePaths } from "../src/paths.ts";
import { NeevDaemon } from "../src/server.ts";
import { applySetupCompletion } from "../src/setup/apply.ts";
import { scanSystemReadiness } from "../src/setup/readiness.ts";
import { looksAuthExpired, type RunnerAdapter } from "../src/runners/types.ts";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "neev-setup-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function stubRunner(
  id: "agy" | "codex" | "claude" | "pi",
  installed: boolean,
  authenticated: boolean,
  models = [{ id: `${id}-model-1`, label: `${id} Model 1` }],
): RunnerAdapter {
  return {
    id,
    label: id,
    billingKind: id === "pi" ? "api" : "subscription",
    probe: async () => ({
      id,
      label: id,
      billingKind: id === "pi" ? "api" : "subscription",
      installed,
      authenticated,
      binaryPath: installed ? `/usr/bin/${id}` : null,
      version: installed ? "1.0.0" : null,
      latencyMs: 1,
      models,
      cooldownUntil: null,
    }),
    run: async () => ({
      text: "READY",
      inputTokens: 1,
      outputTokens: 1,
      costUsd: 0,
      durationMs: 1,
      rawCli: "READY",
    }),
  };
}

describe("First-Run Setup & Readiness Engine", () => {
  it("reports needsSetup=true on a fresh workspace and false after completion with a ready brain", async () => {
    const home = makeTempHome();
    const paths = resolvePaths(home);
    bootstrapNeevHome(paths);
    const creds = new CredentialStore(paths.secretsPath);
    const runners = new Map<string, RunnerAdapter>([
      ["agy", stubRunner("agy", true, true)],
      ["codex", stubRunner("codex", false, false)],
      ["claude", stubRunner("claude", true, false)],
      ["pi", stubRunner("pi", true, false)],
    ]);

    const before = await scanSystemReadiness({
      paths,
      config: loadConfig(paths),
      creds,
      runners,
      inDaemon: true,
      hasExistingHistory: false,
    });

    assert.equal(before.setupCompleted, false);
    assert.equal(before.needsSetup, true);
    assert.equal(before.readyBrainCount, 1);
    assert.equal(before.recommendedRunner, "agy");
    assert.equal(before.providers.find((p) => p.id === "claude")?.authenticated, false);

    const applied = applySetupCompletion(paths, {
      activeRunner: "agy",
      activeModel: "agy-model-1",
      failoverChain: ["agy"],
      autoFailover: false,
      founderName: "Asha",
      companyFocus: "Building an autonomous hardware studio",
      agentName: "Nova",
      agentAvatar: "T",
    });

    assert.equal(applied.config.setupCompleted, true);
    assert.equal(applied.config.activeRunner, "agy");
    assert.equal(applied.config.activeModel, "agy-model-1");
    assert.equal(applied.identity.name, "Nova");
    assert.equal(applied.identity.avatar, "T");
    assert.match(readFileSync(paths.profileMdPath, "utf8"), /Asha/);
    assert.match(readFileSync(paths.companyMdPath, "utf8"), /autonomous hardware studio/);

    const after = await scanSystemReadiness({
      paths,
      config: loadConfig(paths),
      creds,
      runners,
      inDaemon: true,
      hasExistingHistory: false,
    });
    assert.equal(after.setupCompleted, true);
    assert.equal(after.needsSetup, false);
    assert.equal(loadIdentity(paths).name, "Nova");
  });

  it("treats an existing workspace with user history as setupCompleted when config flag is absent", async () => {
    const home = makeTempHome();
    const paths = resolvePaths(home);
    bootstrapNeevHome(paths);
    const creds = new CredentialStore(paths.secretsPath);
    const runners = new Map<string, RunnerAdapter>([
      ["agy", stubRunner("agy", true, true)],
      ["codex", stubRunner("codex", false, false)],
      ["claude", stubRunner("claude", false, false)],
      ["pi", stubRunner("pi", true, false)],
    ]);

    const report = await scanSystemReadiness({
      paths,
      config: loadConfig(paths),
      creds,
      runners,
      inDaemon: true,
      hasExistingHistory: true,
    });

    assert.equal(report.setupCompleted, true);
    assert.equal(report.needsSetup, false);
  });

  it("exposes /api/setup/status and /api/setup/complete on NeevDaemon", async () => {
    const home = makeTempHome();
    const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
    const { url } = await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      const bootRes = await fetch(`${url}/api/bootstrap`);
      assert.equal(bootRes.ok, true);
      const boot = (await bootRes.json()) as {
        setup?: { setupCompleted: boolean; needsSetup: boolean; readyBrainCount: number };
      };
      assert.equal(boot.setup?.setupCompleted, false);

      const statusRes = await fetch(`${url}/api/setup/status`);
      assert.equal(statusRes.ok, true);
      const status = (await statusRes.json()) as { providers: { id: string }[]; capabilities: { id: string }[] };
      assert.deepEqual(
        status.providers.map((p) => p.id),
        ["agy", "codex", "claude", "pi"],
      );
      assert.equal(
        status.capabilities.some((c) => c.id === "node"),
        true,
      );

      const completeRes = await fetch(`${url}/api/setup/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activeRunner: "codex",
          activeModel: "gpt-5.6-luna",
          founderName: "Founder",
          companyFocus: "Shipping Neev",
          agentName: "Tony",
        }),
      });
      assert.equal(completeRes.ok, true);
      const completed = (await completeRes.json()) as {
        ok: boolean;
        config: { setupCompleted?: boolean; activeRunner: string };
      };
      assert.equal(completed.ok, true);
      assert.equal(completed.config.setupCompleted, true);
      assert.equal(completed.config.activeRunner, "codex");

      // Refresh-auth endpoint hot-reloads cleanly without daemon restart
      const refreshRes = await fetch(`${url}/api/setup/refresh-auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runnerId: "codex", reloadConfig: true }),
      });
      assert.equal(refreshRes.ok, true);
      const refreshed = (await refreshRes.json()) as { ok: boolean; runners: { id: string }[] };
      assert.equal(refreshed.ok, true);
      assert.equal(Array.isArray(refreshed.runners), true);
    } finally {
      await daemon.stop();
    }
  });

  it("detects auth expiration and raises one deduplicated Needs Me reconnect card", async () => {
    assert.equal(looksAuthExpired("HTTP 401 Unauthorized: token expired"), true);
    assert.equal(looksAuthExpired("Please login using `claude auth login`"), true);
    assert.equal(looksAuthExpired("invalid_grant: OAuth session expired"), true);
    assert.equal(looksAuthExpired("HTTP 429 rate limit exceeded"), false);
    assert.equal(looksAuthExpired("Everything succeeded cleanly."), false);

    const home = makeTempHome();
    const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
    await daemon.start({ host: "127.0.0.1", port: 0 });
    try {
      await daemon.handleProviderAuthExpired("claude", "HTTP 401 Unauthorized");
      await daemon.handleProviderAuthExpired("claude", "HTTP 401 Unauthorized");
      const openReconnect = daemon.store
        .listNeedsMeItems()
        .filter((item) => item.status === "open" && item.rightTarget?.pathOrUrl === "neev://reconnect/claude");
      assert.equal(openReconnect.length, 1);
      assert.equal(openReconnect[0]!.primaryLabel, "Reconnect");
    } finally {
      await daemon.stop();
    }
  });
});
