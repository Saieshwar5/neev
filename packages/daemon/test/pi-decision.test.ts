import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapNeevHome, DEFAULT_CONFIG, resolvePaths } from "../src/paths.ts";
import { CredentialStore } from "../src/credentials.ts";
import { NeevStore } from "../src/store.ts";
import { listConfiguredPiModels, pickFastPiModelId, resolvePiModelAndKey } from "../src/engine/pi-session.ts";
import { GeminiDecisionClient } from "../src/memory/decision-model.ts";

test("pi-dev API Mode & GeminiDecisionClient: multi-provider resolution, fast-tier selection & decision status", () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-pi-api-"));
  try {
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    const creds = new CredentialStore(paths.secretsPath);
    const store = new NeevStore(paths.dbPath);

    // Unconfigured state
    const dm = new GeminiDecisionClient(creds, () => true);
    assert.equal(dm.isReady(), false);
    assert.equal(dm.status().outputCostUsd, 0);
    assert.equal(dm.status().model, "gemini-decision-2");
    assert.equal(resolvePiModelAndKey("google:gemini-2.5-flash", creds), null);

    // Configure GEMINI_API_KEY + ANTHROPIC_API_KEY
    creds.set("GEMINI_API_KEY", "test-gemini-key");
    creds.set("ANTHROPIC_API_KEY", "test-anthropic-key");

    assert.equal(dm.isReady(), true);
    assert.equal(dm.status().configured, true);

    const models = listConfiguredPiModels(creds);
    assert.ok(models.some((m) => m.provider === "google"));
    assert.ok(models.some((m) => m.provider === "anthropic"));
    assert.equal(models.some((m) => m.provider === "openai"), false);

    const fastId = pickFastPiModelId(creds);
    assert.ok(fastId.startsWith("google:") || fastId.startsWith("anthropic:"));

    const resolvedGoogle = resolvePiModelAndKey("google:gemini-2.5-flash", creds);
    assert.ok(resolvedGoogle);
    assert.equal(resolvedGoogle!.apiKey, "test-gemini-key");
    assert.equal(resolvedGoogle!.provider, "google");

    const resolvedAnthropic = resolvePiModelAndKey("anthropic:claude-haiku-4-5", creds);
    assert.ok(resolvedAnthropic);
    assert.equal(resolvedAnthropic!.apiKey, "test-anthropic-key");
    assert.equal(resolvedAnthropic!.provider, "anthropic");

    // Disabled decision model respects toggle
    const dmDisabled = new GeminiDecisionClient(creds, () => false);
    assert.equal(dmDisabled.isReady(), false);

    void DEFAULT_CONFIG;
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
