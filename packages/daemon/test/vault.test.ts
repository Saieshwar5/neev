import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerNotice } from "@neev/core";
import { decodeBase32, generateTotp } from "../src/vault/totp.ts";
import {
  NeevPasswordVault,
  LocalAes256GcmVault,
  domainsMatch,
  normalizeDomain,
  tryLoadKeyringPassword,
  trySaveKeyringPassword,
  VaultLockedError,
  VaultAuthError,
} from "../src/vault/vault.ts";
import {
  blindFillActiveTab,
  createCdpBlindInjector,
  detectSensitiveHandoff,
  type BlindFillDeps,
} from "../src/vault/blind-fill.ts";
import { handleVaultRoutes } from "../src/vault/routes.ts";

// Official RFC 6238 Appendix B 20-byte ASCII test secret ("12345678901234567890")
const RFC6238_SECRET_SHA1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
// Official RFC 6238 Appendix B 32-byte ASCII test secret ("12345678901234567890123456789012")
const RFC6238_SECRET_SHA256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA====";

describe("RFC 6238 TOTP & Base32", () => {
  it("matches official RFC 6238 test vector at T=59s (287082 for 6-digit SHA1)", () => {
    const res6 = generateTotp(RFC6238_SECRET_SHA1, { timeMs: 59_000, period: 30, digits: 6, algorithm: "sha1" });
    assert.equal(res6.code, "287082");
    assert.equal(res6.remainingSec, 1);
    assert.equal(res6.period, 30);

    // 8-digit RFC 6238 vector at T=59s is 94287082
    const res8 = generateTotp(RFC6238_SECRET_SHA1, { timeMs: 59_000, period: 30, digits: 8, algorithm: "sha1" });
    assert.equal(res8.code, "94287082");

    // Additional RFC 6238 vectors (including 64-bit timestamp beyond year 2038)
    assert.equal(generateTotp(RFC6238_SECRET_SHA1, { timeMs: 1_111_111_109_000, digits: 8 }).code, "07081804");
    assert.equal(generateTotp(RFC6238_SECRET_SHA1, { timeMs: 1_234_567_890_000, digits: 8 }).code, "89005924");
    assert.equal(generateTotp(RFC6238_SECRET_SHA1, { timeMs: 2_000_000_000_000, digits: 8 }).code, "69279037");
    assert.equal(generateTotp(RFC6238_SECRET_SHA1, { timeMs: 20_000_000_000_000, digits: 8 }).code, "65353130");

    // RFC 6238 SHA256 vector at T=59s is 46119246
    const resSha256 = generateTotp(RFC6238_SECRET_SHA256, {
      timeMs: 59_000,
      period: 30,
      digits: 8,
      algorithm: "sha256",
    });
    assert.equal(resSha256.code, "46119246");
  });

  it("handles Base32 spaces, hyphens, lowercase, optional padding, and rejects invalid inputs", () => {
    const expected = Buffer.from("12345678901234567890", "utf8");
    assert.deepEqual(decodeBase32(RFC6238_SECRET_SHA1), expected);
    assert.deepEqual(decodeBase32("gezd-gnbv gy3t qojq-gezd gnbv gy3t qojq===="), expected);
    assert.equal(
      generateTotp("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq==", { timeMs: 59_000 }).code,
      "287082",
    );

    // Base32 RFC 4648 "foobar" -> MZXW6YTBOI======
    assert.equal(decodeBase32("mzxw6ytboi").toString("utf8"), "foobar");
    assert.equal(decodeBase32("MZXW 6YTB OI======").toString("utf8"), "foobar");

    assert.throws(() => decodeBase32(""), /empty/i);
    assert.throws(() => decodeBase32("====="), /padding/i);
    assert.throws(() => decodeBase32("MZXW=6YTBOI"), /padding/i);
    assert.throws(() => decodeBase32("INVALID0189!"), /Invalid Base32/i);
  });
});

describe("NeevPasswordVault AES-256-GCM Encryption, Persistence & Anti-Phishing", () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-vault-test-"));
  const vaultPath = join(dir, "vault.enc.json");

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("initializes with 0o600 mode, encrypts with fresh IVs, rejects wrong password, and reloads from disk", () => {
    // Keyring helper is safely disabled under NEEV_DISABLE_KEYRING=1
    assert.equal(tryLoadKeyringPassword(), null);
    assert.equal(trySaveKeyringPassword("ignored"), false);

    assert.equal(LocalAes256GcmVault, NeevPasswordVault);

    const vault = new NeevPasswordVault(vaultPath);
    assert.equal(vault.isAvailable(), true);
    assert.deepEqual(vault.status(), {
      initialized: false,
      unlocked: false,
      count: 0,
      adapter: "local-aes256gcm",
      autoLockMinutes: 30,
    });

    const masterPw = "Founder-Vault-Master!2026";
    const secretPw = "SuperSecretShiprocketPw#9981";
    const secretTotp = RFC6238_SECRET_SHA1;

    const initStatus = vault.init(masterPw, { autoLockMinutes: 15 });
    assert.equal(initStatus.initialized, true);
    assert.equal(initStatus.unlocked, true);
    assert.equal(initStatus.autoLockMinutes, 15);
    assert.equal(initStatus.adapter, "local-aes256gcm");

    // Verify POSIX file mode 0o600
    const mode = statSync(vaultPath).mode & 0o777;
    assert.equal(mode, 0o600, `Expected vault file mode 0o600, got 0o${mode.toString(8)}`);

    // Add credential & inspect encrypted file on disk
    const added = vault.addCredential({
      domain: "https://Portal.Shiprocket.in/login",
      label: "Shiprocket Seller",
      username: "ops@founder.in",
      password: secretPw,
      totpSecret: secretTotp,
      trustTier: "auto",
      notes: "Primary courier portal",
    });

    assert.equal(added.domain, "portal.shiprocket.in");
    assert.equal(added.hasTotp, true);
    assert.equal(added.trustTier, "auto");

    // ZERO-LEAK assertion on addCredential summary and vault.list()
    const summaryJson = JSON.stringify({ added, list: vault.list() });
    assert.equal(summaryJson.includes(secretPw), false, "Plaintext password leaked in summary!");
    assert.equal(summaryJson.includes(secretTotp), false, "Plaintext TOTP secret leaked in summary!");
    assert.equal("password" in added, false);
    assert.equal("totpSecret" in added, false);

    // Raw file on disk must be encrypted and must not contain plaintext secrets
    const rawDisk1 = readFileSync(vaultPath, "utf8");
    assert.equal(rawDisk1.includes(secretPw), false, "Plaintext password appeared in encrypted vault file!");
    assert.equal(rawDisk1.includes(secretTotp), false, "Plaintext TOTP secret appeared in encrypted vault file!");
    const env1 = JSON.parse(rawDisk1) as { cipher: { algo: string; ivBase64: string }; kdf: { algo: string; N: number } };
    assert.equal(env1.cipher.algo, "aes-256-gcm");
    assert.equal(env1.kdf.algo, "scrypt");
    assert.equal(env1.kdf.N, 16384);
    assert.equal(Buffer.from(env1.cipher.ivBase64, "base64").length, 12);

    // Updating writes a fresh random 12-byte IV
    vault.updateCredential(added.id, { notes: "Updated courier note" });
    const env2 = JSON.parse(readFileSync(vaultPath, "utf8")) as { cipher: { ivBase64: string } };
    assert.notEqual(env1.cipher.ivBase64, env2.cipher.ivBase64, "IV must rotate on every write");

    // Lock rejects access
    const lockedStatus = vault.lock();
    assert.equal(lockedStatus.initialized, true);
    assert.equal(lockedStatus.unlocked, false);
    assert.equal(lockedStatus.count, 1);
    assert.throws(() => vault.list(), VaultLockedError);
    assert.equal(vault.resolveSecretForExactUrl("https://portal.shiprocket.in/login"), null);

    // Wrong password rejected clearly
    assert.throws(() => vault.unlock("Wrong-Master-Password"), VaultAuthError);
    assert.equal(vault.status().unlocked, false);

    // Correct unlock succeeds
    const unlockedStatus = vault.unlock(masterPw);
    assert.equal(unlockedStatus.unlocked, true);
    assert.equal(vault.list().length, 1);

    // Persistence reload in a brand-new instance
    const reloaded = new NeevPasswordVault(vaultPath);
    assert.equal(reloaded.status().initialized, true);
    assert.equal(reloaded.status().unlocked, false);
    assert.equal(reloaded.status().count, 1);
    reloaded.unlock(masterPw);
    assert.equal(reloaded.list()[0]?.label, "Shiprocket Seller");
    assert.equal(reloaded.list()[0]?.notes, "Updated courier note");

    // Delete works & persists
    assert.equal(reloaded.deleteCredential(added.id), true);
    assert.equal(reloaded.deleteCredential("cred_missing"), false);
    assert.equal(reloaded.list().length, 0);

    // GCM tamper detection: corrupt ciphertext on disk and verify unlock fails
    const tamperedPath = join(dir, "tampered.enc.json");
    const tamperedRaw = JSON.parse(readFileSync(vaultPath, "utf8")) as {
      cipher: { ciphertextBase64: string };
    };
    const ctBuf = Buffer.from(tamperedRaw.cipher.ciphertextBase64, "base64");
    ctBuf[0] = (ctBuf[0]! ^ 0xff) & 0xff;
    tamperedRaw.cipher.ciphertextBase64 = ctBuf.toString("base64");
    writeFileSync(tamperedPath, JSON.stringify(tamperedRaw), { mode: 0o600 });

    const tamperedVault = new NeevPasswordVault(tamperedPath);
    assert.throws(() => tamperedVault.unlock(masterPw), VaultAuthError);
  });

  it("enforces strict anti-phishing domain normalization and matching", () => {
    assert.equal(normalizeDomain("https://Portal.ShipRocket.IN:443/login?next=/home"), "portal.shiprocket.in");
    assert.equal(normalizeDomain("shiprocket.in."), "shiprocket.in");
    assert.equal(normalizeDomain("localhost:3000/admin"), "localhost");
    assert.throws(() => normalizeDomain("*.shiprocket.in"), /wildcards/i);
    assert.throws(() => normalizeDomain("javascript:alert(1)"), /Invalid domain/i);
    assert.throws(() => normalizeDomain("https://user:pass@evil.com"), /credentials/i);

    // Valid exact match & valid subdomain of registrable domain
    assert.equal(domainsMatch("portal.shiprocket.in", "https://portal.shiprocket.in/login"), true);
    assert.equal(domainsMatch("shiprocket.in", "https://portal.shiprocket.in/login"), true);

    // Phishing / lookalike domains MUST be rejected
    assert.equal(domainsMatch("portal.shiprocket.in", "https://portal.shiprocket.in.evil.com/login"), false);
    assert.equal(domainsMatch("portal.shiprocket.in", "https://evil-shiprocket.in/login"), false);
    assert.equal(domainsMatch("shiprocket.in", "https://evil-shiprocket.in/login"), false);
    assert.equal(domainsMatch("portal.shiprocket.in", "https://other.shiprocket.in/login"), false);
    assert.equal(domainsMatch("portal.shiprocket.in", "https://portal.shiprocket.in@evil.com/login"), false);

    // Public / multi-tenant suffixes MUST NOT wildcard-match unrelated domains
    assert.equal(domainsMatch("co.in", "https://bank.co.in/login"), false);
    assert.equal(domainsMatch("github.io", "https://victim.github.io/"), false);
    assert.equal(domainsMatch("bank.co.in", "https://portal.bank.co.in/login"), true);

    // Plain HTTP MUST be rejected for non-localhost, allowed ONLY for localhost/loopback
    assert.equal(domainsMatch("portal.shiprocket.in", "http://portal.shiprocket.in/login"), false);
    assert.equal(domainsMatch("localhost", "http://localhost:3000/login"), true);
    assert.equal(domainsMatch("127.0.0.1", "http://127.0.0.1:4747/login"), true);
  });
});

describe("Blind Autofill: 3 Trust Tiers, Sensitive Handoff, CDP Injector & Zero-Leak", () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-blindfill-test-"));
  const vaultPath = join(dir, "vault.enc.json");
  const vault = new NeevPasswordVault(vaultPath);

  const AUTO_PW = "AutoLoginSecretPass#42";
  const AUTO_TOTP = RFC6238_SECRET_SHA1;
  const ASK_PW = "AskFirstSecretPass#77";
  const ASK_TOTP = "JBSWY3DPEHPK3PXP";
  const HUMAN_PW = "HumanOnlyBankPass#99";

  vault.init("MasterPass!2026");

  const autoCred = vault.addCredential({
    domain: "portal.shiprocket.in",
    label: "Shiprocket Auto",
    username: "ship@founder.in",
    password: AUTO_PW,
    totpSecret: AUTO_TOTP,
    trustTier: "auto",
  });

  const askCred = vault.addCredential({
    domain: "app.zoho.in",
    label: "Zoho Books",
    username: "finance@founder.in",
    password: ASK_PW,
    totpSecret: ASK_TOTP, // Present on record, but MUST NOT be generated for non-`auto` tiers!
    trustTier: "ask",
  });

  const humanCred = vault.addCredential({
    domain: "vault.founderbank.example",
    label: "Company Treasury",
    username: "founder@founder.in",
    password: HUMAN_PW,
    trustTier: "human_only",
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("enforces Auto-Login (with TOTP), Ask-First (approval gate, NO TOTP), and Human-Only (hard block + handoff)", async () => {
    // Cross-domain credentialId theft check
    assert.equal(vault.resolveSecretForExactUrl("https://evil.example/login", autoCred.id), null);

    // 1. AUTO tier -> fills username, password, AND live 6-digit TOTP; ZERO secrets in result!
    const autoPayloads: { username: string; password: string; totpCode?: string; submit?: boolean }[] = [];
    const autoDeps: BlindFillDeps = {
      vault,
      getActiveTab: () => ({
        id: "tab_auto",
        url: "https://portal.shiprocket.in/login",
        title: "Shiprocket Login",
        private: false,
      }),
      injectCredentialsIntoTab: async (_tabId, payload) => {
        autoPayloads.push(payload);
        return { filledFields: ["username", "password", "totp"] };
      },
    };

    const autoRes = await blindFillActiveTab(autoDeps, { submit: true });
    assert.equal(autoRes.ok, true);
    assert.equal(autoRes.action, "filled");
    assert.deepEqual(autoRes.filledFields, ["username", "password", "totp"]);
    const autoPayload = autoPayloads[0];
    assert.ok(autoPayload);
    assert.equal(autoPayload.username, "ship@founder.in");
    assert.equal(autoPayload.password, AUTO_PW);
    assert.match(autoPayload.totpCode ?? "", /^\d{6}$/, "Expected 6-digit TOTP code for auto tier");
    assert.equal(autoPayload.submit, true);

    // ZERO-LEAK ASSERTION on BlindFillResult & vault.list()
    const autoSerialized = JSON.stringify(autoRes);
    assert.equal(autoSerialized.includes(AUTO_PW), false, "Password leaked in BlindFillResult!");
    assert.equal(autoSerialized.includes(AUTO_TOTP), false, "TOTP secret leaked in BlindFillResult!");
    assert.equal(autoSerialized.includes(autoPayload.totpCode!), false, "Live TOTP code leaked in BlindFillResult!");

    // touchLastUsed updated lastUsedAt
    const refreshedAuto = vault.list().find((c) => c.id === autoCred.id);
    assert.ok(refreshedAuto?.lastUsedAt && refreshedAuto.lastUsedAt > 0);

    // 2. ASK tier -> blocks with needs_approval + Needs Me card first, then fills on approvedByHuman WITHOUT TOTP!
    const askPayloads: { username: string; password: string; totpCode?: string; submit?: boolean }[] = [];
    const askNeedsMeCalls: { title: string; category: string }[] = [];
    const askDeps: BlindFillDeps = {
      vault,
      getActiveTab: () => ({
        id: "tab_ask",
        url: "https://app.zoho.in/signin",
        title: "Zoho Sign In",
        private: false,
      }),
      injectCredentialsIntoTab: async (_tabId, payload) => {
        askPayloads.push(payload);
        return { filledFields: ["username", "password"] };
      },
      raiseNeedsMe: (input) => {
        askNeedsMeCalls.push({ title: input.title, category: input.category });
        return "need_ask_1";
      },
    };

    const askPending = await blindFillActiveTab(askDeps);
    assert.equal(askPending.ok, false);
    assert.equal(askPending.action, "needs_approval");
    assert.equal(askPending.credentialId, askCred.id);
    assert.equal(askPending.needsMeId, "need_ask_1");
    assert.equal(askPayloads.length, 0, "Must NOT inject credentials before human approval");
    assert.equal(askNeedsMeCalls.length, 1);

    const askApproved = await blindFillActiveTab(askDeps, { approvedByHuman: true });
    assert.equal(askApproved.ok, true);
    assert.equal(askApproved.action, "filled");
    const askInjectedPayload = askPayloads[0];
    assert.ok(askInjectedPayload);
    assert.equal(askInjectedPayload.username, "finance@founder.in");
    assert.equal(askInjectedPayload.password, ASK_PW);
    assert.equal(askInjectedPayload.totpCode, undefined, "TOTP MUST only be generated for trustTier === 'auto'");
    assert.equal(JSON.stringify(askApproved).includes(ASK_PW), false);
    assert.equal(JSON.stringify(askApproved).includes(ASK_TOTP), false);

    // 3. HUMAN_ONLY tier -> NEVER injects, switches tab to You Driving, opens browser, raises Needs Me
    let humanInjected = false;
    let switchedToUserTab: string | null = null;
    let browserOpenArg: { handoffToUser: boolean; tabId?: string } | null = null;
    let humanNeedsMeTitle = "";

    const humanDeps: BlindFillDeps = {
      vault,
      getActiveTab: () => ({
        id: "tab_human",
        url: "https://vault.founderbank.example/login",
        title: "Treasury Login",
        private: false,
      }),
      injectCredentialsIntoTab: async () => {
        humanInjected = true;
        return { filledFields: ["username", "password"] };
      },
      switchTabToUser: (tabId) => {
        switchedToUserTab = tabId;
      },
      requestBrowserOpen: (opts) => {
        browserOpenArg = { handoffToUser: opts.handoffToUser, tabId: opts.tabId };
      },
      raiseNeedsMe: (input) => {
        humanNeedsMeTitle = input.title;
        return "need_human_1";
      },
    };

    const humanRes = await blindFillActiveTab(humanDeps, { approvedByHuman: true });
    assert.equal(humanRes.ok, false);
    assert.equal(humanRes.action, "handoff_human_only");
    assert.equal(humanRes.credentialId, humanCred.id);
    assert.equal(humanRes.needsMeId, "need_human_1");
    assert.equal(humanInjected, false, "human_only credentials must NEVER be injected even with approvedByHuman");
    assert.equal(switchedToUserTab, "tab_human");
    assert.deepEqual(browserOpenArg, { handoffToUser: true, tabId: "tab_human" });
    assert.match(humanNeedsMeTitle, /Human-only/i);
    assert.equal(JSON.stringify(humanRes).includes(HUMAN_PW), false);

    // 4. Private tab & insecure HTTP & locked vault handling
    const privateRes = await blindFillActiveTab({
      ...autoDeps,
      getActiveTab: () => ({
        id: "tab_priv",
        url: "https://portal.shiprocket.in/login",
        title: "Private Tab",
        private: true,
      }),
    });
    assert.equal(privateRes.ok, false);
    assert.equal(privateRes.action, "error");
    assert.match(privateRes.message, /Private/i);

    const httpRes = await blindFillActiveTab({
      ...autoDeps,
      getActiveTab: () => ({
        id: "tab_http",
        url: "http://portal.shiprocket.in/login",
        title: "Insecure HTTP",
        private: false,
      }),
    });
    assert.equal(httpRes.ok, false);
    assert.equal(httpRes.action, "no_match");
    assert.match(httpRes.message, /HTTPS/i);
  });

  it("detects banking, payment checkout, SMS OTP, and passkey screens and triggers handoff_challenge", async () => {
    assert.equal(detectSensitiveHandoff("https://portal.shiprocket.in/login", "Sign in to Seller Panel").sensitive, false);
    assert.equal(detectSensitiveHandoff("https://checkout.stripe.com/pay/cs_live_123").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://api.razorpay.com/v1/checkout/embedded").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://netbanking.hdfcbank.com/netbanking/").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://infinity.icicibank.com/corp/Login").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://retail.onlinesbi.sbi/retail/login.htm").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://portal.shiprocket.in/verify", "Please enter SMS OTP sent to your phone").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://accounts.example.com/auth", "Use your passkey or security key to verify it's you").sensitive, true);
    assert.equal(detectSensitiveHandoff("https://shop.example.com/order", "Click below to confirm payment of ₹12,400").sensitive, true);

    let injected = false;
    let switchedTab = "";
    let openedHandoff = false;
    let raisedNeedsMe = "";

    const res = await blindFillActiveTab(
      {
        vault,
        getActiveTab: () => ({
          id: "tab_pay",
          url: "https://stripe.com/pay/cs_test_999",
          title: "Stripe Checkout",
          private: false,
        }),
        injectCredentialsIntoTab: async () => {
          injected = true;
          return { filledFields: ["username", "password"] };
        },
        switchTabToUser: (tid) => {
          switchedTab = tid;
        },
        requestBrowserOpen: (o) => {
          openedHandoff = o.handoffToUser;
        },
        raiseNeedsMe: (input) => {
          raisedNeedsMe = input.category;
          return "need_challenge_1";
        },
      },
      { pageSnippet: "Confirm payment" },
    );

    assert.equal(res.ok, false);
    assert.equal(res.action, "handoff_challenge");
    assert.equal(res.needsMeId, "need_challenge_1");
    assert.equal(injected, false);
    assert.equal(switchedTab, "tab_pay");
    assert.equal(openedHandoff, true);
    assert.equal(raisedNeedsMe, "money_commitment");
  });

  it("createCdpBlindInjector injects via React-safe HTMLInputElement.prototype setter and redacts errors", async () => {
    let capturedMethod = "";
    let capturedExpr = "";
    const injector = createCdpBlindInjector(async (_tabId, method, params) => {
      capturedMethod = method;
      capturedExpr = String(params.expression ?? "");
      return {
        result: {
          value: { filledFields: ["username", "password", "totp"] },
        },
      };
    });

    const out = await injector("tab_1", {
      username: "ops@founder.in",
      password: "MyCdpPassword#123",
      totpCode: "287082",
      submit: true,
    });
    assert.equal(capturedMethod, "Runtime.evaluate");
    assert.ok(capturedExpr.includes("HTMLInputElement.prototype"));
    assert.ok(capturedExpr.includes('new Event("input"'));
    assert.deepEqual(out.filledFields, ["username", "password", "totp"]);

    // Verify error redaction if CDP throws an error mentioning the secret
    const failingInjector = createCdpBlindInjector(async () => {
      throw new Error("CDP failed with MyCdpPassword#123 and 287082");
    });
    await assert.rejects(
      () =>
        failingInjector("tab_1", {
          username: "ops@founder.in",
          password: "MyCdpPassword#123",
          totpCode: "287082",
        }),
      (err: Error) => {
        assert.equal(err.message.includes("MyCdpPassword#123"), false);
        assert.equal(err.message.includes("287082"), false);
        assert.ok(err.message.includes("[REDACTED]"));
        return true;
      },
    );
  });
});

describe("Vault REST Routes (handleVaultRoutes) E2E & Zero-Leak", () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-vault-routes-test-"));
  const vault = new NeevPasswordVault(join(dir, "vault.enc.json"));
  const notices: ServerNotice[] = [];
  let activeTab = {
    id: "tab_route_1",
    url: "https://portal.shiprocket.in/login",
    title: "Shiprocket",
    private: false,
  };
  let lastInjected: { username: string; password: string; totpCode?: string } | null = null;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handled = await handleVaultRoutes(req, res, url, {
      vault,
      broker: { publish: (n) => notices.push(n) },
      blindFillDeps: {
        getActiveTab: () => activeTab,
        injectCredentialsIntoTab: async (_tabId, payload) => {
          lastInjected = payload;
          return { filledFields: payload.totpCode ? ["username", "password", "totp"] : ["username", "password"] };
        },
        raiseNeedsMe: () => "need_route_1",
      },
    });
    if (!handled) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    }
  });

  let baseUrl = "";

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("handles full vault lifecycle + CRUD + blind-fill over HTTP without ever leaking secrets", async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const ROUTE_PW = "RouteSecretPassword!8821";
    const ROUTE_TOTP = RFC6238_SECRET_SHA1;

    // 1. Unmatched path returns false -> 404
    const unmatched = await fetch(`${baseUrl}/api/other`);
    assert.equal(unmatched.status, 404);

    // 2. GET /api/vault/status
    const st0 = (await (await fetch(`${baseUrl}/api/vault/status`)).json()) as {
      ok: boolean;
      status: { initialized: boolean; unlocked: boolean };
    };
    assert.equal(st0.ok, true);
    assert.equal(st0.status.initialized, false);

    // 3. POST /api/vault/init
    const initRes = await fetch(`${baseUrl}/api/vault/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masterPassword: "MasterRoutePassword!1", autoLockMinutes: 20 }),
    });
    assert.equal(initRes.status, 201);
    assert.equal(initRes.headers.get("cache-control"), "no-store");

    // 4. POST /api/vault/credentials
    const createRes = await fetch(`${baseUrl}/api/vault/credentials`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        domain: "portal.shiprocket.in",
        label: "Shiprocket Route",
        username: "seller@founder.in",
        password: ROUTE_PW,
        totpSecret: ROUTE_TOTP,
        trustTier: "auto",
      }),
    });
    assert.equal(createRes.status, 201);
    const createBodyText = await createRes.text();
    assert.equal(createBodyText.includes(ROUTE_PW), false, "Password leaked in POST /api/vault/credentials");
    assert.equal(createBodyText.includes(ROUTE_TOTP), false, "TOTP secret leaked in POST /api/vault/credentials");
    const created = JSON.parse(createBodyText) as { ok: boolean; credential: { id: string; hasTotp: boolean } };
    assert.equal(created.credential.hasTotp, true);

    // 5. GET /api/vault/credentials (summaries only)
    const listText = await (await fetch(`${baseUrl}/api/vault/credentials`)).text();
    assert.equal(listText.includes(ROUTE_PW), false);
    assert.equal(listText.includes(ROUTE_TOTP), false);

    // 6. PATCH /api/vault/credentials/:id
    const patchRes = await fetch(`${baseUrl}/api/vault/credentials/${encodeURIComponent(created.credential.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Shiprocket Updated", notes: "Main seller portal" }),
    });
    assert.equal(patchRes.status, 200);
    const patchText = await patchRes.text();
    assert.equal(patchText.includes(ROUTE_PW), false);
    assert.equal(patchText.includes(ROUTE_TOTP), false);

    // 7. POST /api/vault/blind-fill
    const fillRes = await fetch(`${baseUrl}/api/vault/blind-fill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submit: true }),
    });
    assert.equal(fillRes.status, 200);
    const fillText = await fillRes.text();
    assert.equal(fillText.includes(ROUTE_PW), false, "Password leaked in blind-fill HTTP response");
    assert.equal(fillText.includes(ROUTE_TOTP), false, "TOTP secret leaked in blind-fill HTTP response");
    assert.ok(lastInjected?.totpCode);
    assert.equal(fillText.includes(lastInjected.totpCode), false, "Live TOTP code leaked in blind-fill HTTP response");
    const fillJson = JSON.parse(fillText) as { ok: boolean; action: string; filledFields: string[] };
    assert.equal(fillJson.ok, true);
    assert.equal(fillJson.action, "filled");
    assert.deepEqual(fillJson.filledFields, ["username", "password", "totp"]);

    // 8. POST /api/vault/lock -> GET credentials returns 423, blind-fill returns 423
    const lockRes = await fetch(`${baseUrl}/api/vault/lock`, { method: "POST" });
    assert.equal(lockRes.status, 200);
    const lockedCreds = await fetch(`${baseUrl}/api/vault/credentials`);
    assert.equal(lockedCreds.status, 423);
    const lockedFill = await fetch(`${baseUrl}/api/vault/blind-fill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(lockedFill.status, 423);

    // 9. POST /api/vault/unlock (wrong password -> 401, right password -> 200)
    const badUnlock = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masterPassword: "WrongPassword" }),
    });
    assert.equal(badUnlock.status, 401);

    const goodUnlock = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masterPassword: "MasterRoutePassword!1" }),
    });
    assert.equal(goodUnlock.status, 200);
    const unlockText = await goodUnlock.text();
    assert.equal(unlockText.includes(ROUTE_PW), false);
    assert.equal(unlockText.includes(ROUTE_TOTP), false);

    // 10. DELETE /api/vault/credentials/:id
    const delRes = await fetch(`${baseUrl}/api/vault/credentials/${encodeURIComponent(created.credential.id)}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);

    // Verify broker emitted vault_changed events
    assert.ok(notices.some((n) => n.type === "vault_changed"));
  });
});
