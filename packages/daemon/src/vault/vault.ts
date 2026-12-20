/**
 * Local-First Encrypted Password Vault (`NeevPasswordVault` / `LocalAes256GcmVault`).
 *
 * Security invariants:
 * - Encrypted at rest at `paths.vaultPath` (mode `0o600`) using scrypt + AES-256-GCM.
 * - Fresh random 12-byte IV on every write; GCM auth tag + AAD verified on unlock.
 * - Public summary methods NEVER return `password` or `totpSecret`.
 * - Anti-phishing domain matching rejects lookalike domains, embedded userinfo,
 *   public suffixes, and non-localhost insecure HTTP.
 * - TOTP codes are generated ONLY inside `neevd` and ONLY for `trustTier === "auto"`.
 */
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import type { VaultAuthMethod, VaultCredentialSummary, VaultStatus, VaultTrustTier } from "@neev/core";
import { atomicWriteText } from "../paths.ts";
import { decodeBase32, generateTotp } from "./totp.ts";

export type VaultAdapterId = VaultStatus["adapter"];

export interface ResolvedVaultSecret {
  id: string;
  domain: string;
  label: string;
  username: string;
  password: string;
  totpCode?: string;
  trustTier: VaultTrustTier;
  authMethod: VaultAuthMethod;
  linkedAccount?: string;
}

/**
 * Pluggable vault provider interface so Bitwarden / 1Password CLI adapters
 * can plug in later without changing callers.
 */
export interface VaultProviderAdapter {
  readonly id: VaultAdapterId;
  isAvailable(): boolean | Promise<boolean>;
  list(): VaultCredentialSummary[] | Promise<VaultCredentialSummary[]>;
  getSecretForDomain(
    url: string,
    credentialId?: string,
  ): ResolvedVaultSecret | null | Promise<ResolvedVaultSecret | null>;
}

export interface AddVaultCredentialInput {
  domain: string;
  label?: string;
  username?: string;
  password?: string;
  totpSecret?: string;
  trustTier?: VaultTrustTier;
  authMethod?: VaultAuthMethod;
  linkedAccount?: string;
  notes?: string;
}

export type UpdateVaultCredentialPatch = Partial<{
  domain: string;
  label: string;
  username: string;
  password: string;
  totpSecret: string;
  trustTier: VaultTrustTier;
  authMethod: VaultAuthMethod;
  linkedAccount: string;
  notes: string;
}>;

export interface VaultInitOptions {
  saveToKeyring?: boolean;
  autoLockMinutes?: number;
}

export class VaultLockedError extends Error {
  constructor(message = "Password vault is locked. Unlock it first.") {
    super(message);
    this.name = "VaultLockedError";
  }
}

export class VaultAlreadyInitializedError extends Error {
  constructor(message = "Password vault is already initialized. Use unlock instead.") {
    super(message);
    this.name = "VaultAlreadyInitializedError";
  }
}

export class VaultAuthError extends Error {
  constructor(message = "Incorrect master password.") {
    super(message);
    this.name = "VaultAuthError";
  }
}

export class VaultNotFoundError extends Error {
  constructor(message = "Vault credential not found.") {
    super(message);
    this.name = "VaultNotFoundError";
  }
}

interface StoredVaultCredential {
  id: string;
  domain: string;
  label: string;
  username: string;
  password: string;
  totpSecret?: string;
  trustTier: VaultTrustTier;
  authMethod?: VaultAuthMethod;
  linkedAccount?: string;
  notes: string;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

interface DecryptedVaultPayload {
  version: 1;
  autoLockMinutes: number;
  credentials: StoredVaultCredential[];
}

interface EncryptedVaultEnvelope {
  version: 1;
  adapter: "local-aes256gcm";
  kdf: {
    algo: "scrypt";
    N: number;
    r: number;
    p: number;
    keyLen: number;
    saltBase64: string;
  };
  cipher: {
    algo: "aes-256-gcm";
    ivBase64: string;
    tagBase64: string;
    ciphertextBase64: string;
  };
  meta: {
    autoLockMinutes: number;
    count: number;
    updatedAt: number;
  };
}

const VAULT_AAD = Buffer.from("neev-vault-v1", "utf8");
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
const DEFAULT_AUTO_LOCK_MINUTES = 30;
const KEYRING_TIMEOUT_MS = 800;

/**
 * Common multi-label public suffixes and multi-tenant hosting suffixes that
 * must NEVER be treated as a single-owner registrable domain for subdomain matching.
 */
const PUBLIC_OR_SHARED_SUFFIXES = new Set([
  "co.in",
  "org.in",
  "net.in",
  "gov.in",
  "ac.in",
  "edu.in",
  "firm.in",
  "gen.in",
  "ind.in",
  "co.uk",
  "org.uk",
  "gov.uk",
  "ac.uk",
  "com.au",
  "net.au",
  "org.au",
  "gov.au",
  "co.nz",
  "co.jp",
  "or.jp",
  "ne.jp",
  "co.za",
  "com.sg",
  "com.br",
  "com.cn",
  "com.mx",
  "com.hk",
  "com.tw",
  "com.my",
  "com.tr",
  "github.io",
  "gitlab.io",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "workers.dev",
  "herokuapp.com",
  "appspot.com",
  "web.app",
  "firebaseapp.com",
  "azurewebsites.net",
  "cloudfront.net",
  "amazonaws.com",
  "s3.amazonaws.com",
  "fly.dev",
  "onrender.com",
  "railway.app",
  "ngrok.io",
  "ngrok-free.app",
]);

const VALID_DNS_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function isLocalhostHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
}

function isIpHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "");
  return IPV4_RE.test(h) || h.includes(":");
}

/**
 * Normalize a domain or URL into a canonical lowercase ASCII/punycode hostname.
 * Throws on invalid domains, wildcards, embedded credentials, or non-HTTP(S) schemes.
 */
export function normalizeDomain(input: string): string {
  const raw = String(input ?? "").trim();
  if (!raw) {
    throw new Error("Domain cannot be empty.");
  }
  if (/[\s*]/.test(raw)) {
    throw new Error("Domain must not contain spaces or wildcards.");
  }

  let parsed: URL;
  if (raw.includes("://")) {
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`Invalid domain URL: "${raw}"`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Unsupported domain scheme "${parsed.protocol}". Use a domain or https:// URL.`);
    }
    if (parsed.username || parsed.password) {
      throw new Error("Domain must not contain embedded credentials.");
    }
  } else {
    if (raw.includes("@")) {
      throw new Error("Domain must not contain embedded credentials.");
    }
    // Reject schemes like javascript: or data: without //
    if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:\/|$))/i.test(raw)) {
      throw new Error(`Invalid domain: "${raw}"`);
    }
    try {
      parsed = new URL(`https://${raw}`);
    } catch {
      throw new Error(`Invalid domain: "${raw}"`);
    }
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253) {
    throw new Error(`Invalid domain hostname: "${raw}"`);
  }

  if (host === "[::1]" || host === "::1") {
    return "::1";
  }

  if (!VALID_DNS_HOST_RE.test(host)) {
    throw new Error(`Invalid domain hostname: "${host}"`);
  }

  return host;
}

export interface UrlSecurityCheck {
  ok: boolean;
  hostname?: string;
  insecureHttp?: boolean;
  reason?: string;
}

/**
 * Verify that a page URL uses HTTPS (or HTTP strictly for localhost/loopback)
 * and has no embedded userinfo phishing payload.
 */
export function checkUrlSecurity(pageUrl: string): UrlSecurityCheck {
  const raw = String(pageUrl ?? "").trim();
  if (!raw) {
    return { ok: false, reason: "Empty URL." };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "Invalid URL." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URLs with embedded credentials are rejected for anti-phishing safety." };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname) {
    return { ok: false, reason: "URL has no hostname." };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, hostname };
  }

  if (parsed.protocol === "http:") {
    if (isLocalhostHostname(hostname)) {
      return { ok: true, hostname };
    }
    return {
      ok: false,
      hostname,
      insecureHttp: true,
      reason: `Insecure HTTP URL rejected for non-localhost host "${hostname}". HTTPS is required.`,
    };
  }

  return { ok: false, hostname, reason: `Unsupported URL protocol "${parsed.protocol}".` };
}

/**
 * Anti-phishing domain matcher.
 *
 * Allows:
 * - Exact hostname match on HTTPS (or HTTP localhost/loopback)
 * - Valid subdomain of a saved registrable domain (e.g. `shiprocket.in` -> `https://portal.shiprocket.in/login`)
 *
 * Rejects:
 * - Lookalike prefix/suffix spoofing (`evil-shiprocket.in`, `portal.shiprocket.in.evil.com`)
 * - Sibling subdomains (`other.shiprocket.in` when saved domain is `portal.shiprocket.in`)
 * - Public / multi-tenant suffixes (`co.in`, `com`, `github.io`)
 * - Embedded userinfo (`https://portal.shiprocket.in@evil.com`)
 * - Insecure `http://` for non-localhost domains
 */
export function domainsMatch(credDomain: string, pageUrl: string): boolean {
  const sec = checkUrlSecurity(pageUrl);
  if (!sec.ok || !sec.hostname) return false;

  let credHost: string;
  try {
    credHost = normalizeDomain(credDomain);
  } catch {
    return false;
  }

  const pageHost = sec.hostname;
  if (pageHost === credHost) {
    return true;
  }

  // Never allow subdomain matching for IPs, localhost, single-label hosts, or public/shared suffixes
  if (isIpHostname(credHost) || isLocalhostHostname(credHost) || !credHost.includes(".")) {
    return false;
  }
  if (PUBLIC_OR_SHARED_SUFFIXES.has(credHost)) {
    return false;
  }

  // Strict label-boundary subdomain match: `<sublabel>.<credHost>`
  return pageHost.endsWith(`.${credHost}`);
}

/**
 * Optional OS keyring lookup via Linux `secret-tool` or macOS `security`.
 * Never throws or hangs; disabled when `NEEV_DISABLE_KEYRING=1`.
 */
export function tryLoadKeyringPassword(service = "neev-password-vault", account = "master"): string | null {
  if (process.env.NEEV_DISABLE_KEYRING === "1") {
    return null;
  }
  try {
    if (process.platform === "linux") {
      const res = spawnSync("secret-tool", ["lookup", "service", service, "account", account], {
        timeout: KEYRING_TIMEOUT_MS,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (res.error || res.status !== 0) return null;
      const secret = String(res.stdout ?? "").replace(/\r?\n$/, "");
      return secret.length > 0 ? secret : null;
    }
    if (process.platform === "darwin") {
      const res = spawnSync("security", ["find-generic-password", "-w", "-s", service, "-a", account], {
        timeout: KEYRING_TIMEOUT_MS,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (res.error || res.status !== 0) return null;
      const secret = String(res.stdout ?? "").replace(/\r?\n$/, "");
      return secret.length > 0 ? secret : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Optional OS keyring storage via Linux `secret-tool` or macOS `security`.
 * Never throws or hangs; disabled when `NEEV_DISABLE_KEYRING=1`.
 */
export function trySaveKeyringPassword(
  password: string,
  service = "neev-password-vault",
  account = "master",
): boolean {
  if (process.env.NEEV_DISABLE_KEYRING === "1" || !password) {
    return false;
  }
  try {
    if (process.platform === "linux") {
      const res = spawnSync(
        "secret-tool",
        ["store", "--label=Neev Password Vault", "service", service, "account", account],
        {
          input: password,
          timeout: KEYRING_TIMEOUT_MS,
          encoding: "utf8",
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      return !res.error && res.status === 0;
    }
    if (process.platform === "darwin") {
      const res = spawnSync(
        "security",
        ["add-generic-password", "-U", "-s", service, "-a", account, "-w", password],
        {
          timeout: KEYRING_TIMEOUT_MS,
          encoding: "utf8",
          stdio: ["ignore", "ignore", "ignore"],
        },
      );
      return !res.error && res.status === 0;
    }
    return false;
  } catch {
    return false;
  }
}

function validateTrustTier(tier: unknown): VaultTrustTier {
  if (tier === "auto" || tier === "ask" || tier === "human_only") {
    return tier;
  }
  throw new Error(`Invalid trustTier "${String(tier)}". Expected "auto", "ask", or "human_only".`);
}

function validateAuthMethod(method: unknown): VaultAuthMethod {
  if (
    method === "password" ||
    method === "google_oauth" ||
    method === "github_oauth" ||
    method === "microsoft_oauth" ||
    method === "apple_oauth" ||
    method === "passkey"
  ) {
    return method;
  }
  throw new Error(
    `Invalid authMethod "${String(method)}". Expected "password", "google_oauth", "github_oauth", "microsoft_oauth", "apple_oauth", or "passkey".`,
  );
}

function toSummary(cred: StoredVaultCredential): VaultCredentialSummary {
  return {
    id: cred.id,
    domain: cred.domain,
    label: cred.label,
    username: cred.username,
    trustTier: cred.trustTier,
    hasTotp: Boolean(cred.totpSecret),
    authMethod: cred.authMethod ?? "password",
    ...(cred.linkedAccount ? { linkedAccount: cred.linkedAccount } : {}),
    notes: cred.notes,
    lastUsedAt: cred.lastUsedAt,
    createdAt: cred.createdAt,
    updatedAt: cred.updatedAt,
  };
}

export class NeevPasswordVault implements VaultProviderAdapter {
  readonly id = "local-aes256gcm" as const;

  private vaultPath: string;
  private defaultAutoLockMinutes: number;
  private autoLockMinutes: number;
  private derivedKey: Buffer | null = null;
  private salt: Buffer | null = null;
  private credentials: StoredVaultCredential[] | null = null;
  private lastActivityAt = 0;
  private lockTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(vaultPath: string, opts: { defaultAutoLockMinutes?: number } = {}) {
    this.vaultPath = vaultPath;
    this.defaultAutoLockMinutes = Math.max(0, Math.round(opts.defaultAutoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES));
    this.autoLockMinutes = this.defaultAutoLockMinutes;
  }

  isAvailable(): boolean {
    return true;
  }

  private readEnvelope(): EncryptedVaultEnvelope | null {
    if (!existsSync(this.vaultPath)) return null;
    const raw = readFileSync(this.vaultPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<EncryptedVaultEnvelope>;
    if (
      parsed.version !== 1 ||
      parsed.adapter !== "local-aes256gcm" ||
      !parsed.kdf ||
      parsed.kdf.algo !== "scrypt" ||
      !parsed.cipher ||
      parsed.cipher.algo !== "aes-256-gcm"
    ) {
      throw new Error("Unsupported or corrupted vault file format.");
    }
    return parsed as EncryptedVaultEnvelope;
  }

  private checkAutoLock(): void {
    if (!this.derivedKey || this.autoLockMinutes <= 0) return;
    const elapsedMs = Date.now() - this.lastActivityAt;
    if (elapsedMs >= this.autoLockMinutes * 60_000) {
      this.lock();
    }
  }

  private resetAutoLockTimer(): void {
    this.lastActivityAt = Date.now();
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    if (this.derivedKey && this.autoLockMinutes > 0) {
      const delayMs = this.autoLockMinutes * 60_000;
      this.lockTimer = setTimeout(() => {
        this.lock();
      }, delayMs);
      this.lockTimer.unref?.();
    }
  }

  private requireUnlocked(): StoredVaultCredential[] {
    this.checkAutoLock();
    if (!this.derivedKey || !this.salt || !this.credentials) {
      throw new VaultLockedError();
    }
    this.resetAutoLockTimer();
    return this.credentials;
  }

  private persist(): void {
    if (!this.derivedKey || !this.salt || !this.credentials) {
      throw new VaultLockedError();
    }

    const payload: DecryptedVaultPayload = {
      version: 1,
      autoLockMinutes: this.autoLockMinutes,
      credentials: this.credentials,
    };

    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.derivedKey, iv);
    cipher.setAAD(VAULT_AAD);
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    const envelope: EncryptedVaultEnvelope = {
      version: 1,
      adapter: "local-aes256gcm",
      kdf: {
        algo: "scrypt",
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        keyLen: KEY_LEN,
        saltBase64: this.salt.toString("base64"),
      },
      cipher: {
        algo: "aes-256-gcm",
        ivBase64: iv.toString("base64"),
        tagBase64: tag.toString("base64"),
        ciphertextBase64: ciphertext.toString("base64"),
      },
      meta: {
        autoLockMinutes: this.autoLockMinutes,
        count: this.credentials.length,
        updatedAt: Date.now(),
      },
    };

    atomicWriteText(this.vaultPath, JSON.stringify(envelope, null, 2) + "\n", 0o600);
    try {
      chmodSync(this.vaultPath, 0o600);
    } catch {
      // ignore on non-POSIX filesystems
    }
  }

  status(): VaultStatus {
    this.checkAutoLock();
    const initialized = existsSync(this.vaultPath);
    const unlocked = Boolean(this.derivedKey && this.credentials);

    if (unlocked && this.credentials) {
      return {
        initialized: true,
        unlocked: true,
        count: this.credentials.length,
        adapter: this.id,
        autoLockMinutes: this.autoLockMinutes,
      };
    }

    if (initialized) {
      try {
        const env = this.readEnvelope();
        return {
          initialized: true,
          unlocked: false,
          count: Number(env?.meta?.count ?? 0),
          adapter: this.id,
          autoLockMinutes: Number(env?.meta?.autoLockMinutes ?? this.defaultAutoLockMinutes),
        };
      } catch {
        return {
          initialized: true,
          unlocked: false,
          count: 0,
          adapter: this.id,
          autoLockMinutes: this.defaultAutoLockMinutes,
        };
      }
    }

    return {
      initialized: false,
      unlocked: false,
      count: 0,
      adapter: this.id,
      autoLockMinutes: this.defaultAutoLockMinutes,
    };
  }

  init(masterPassword: string, opts: VaultInitOptions = {}): VaultStatus {
    if (typeof masterPassword !== "string" || masterPassword.length === 0) {
      throw new Error("Master password is required.");
    }
    if (existsSync(this.vaultPath)) {
      throw new VaultAlreadyInitializedError();
    }

    const autoLockMinutes =
      typeof opts.autoLockMinutes === "number" && Number.isFinite(opts.autoLockMinutes) && opts.autoLockMinutes >= 0
        ? Math.round(opts.autoLockMinutes)
        : this.defaultAutoLockMinutes;

    const salt = randomBytes(32);
    const key = scryptSync(masterPassword, salt, KEY_LEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });

    this.lock();
    this.salt = salt;
    this.derivedKey = key;
    this.autoLockMinutes = autoLockMinutes;
    this.credentials = [];
    this.persist();
    this.resetAutoLockTimer();

    if (opts.saveToKeyring) {
      trySaveKeyringPassword(masterPassword);
    }

    return this.status();
  }

  unlock(masterPassword: string): VaultStatus {
    if (typeof masterPassword !== "string" || masterPassword.length === 0) {
      throw new VaultAuthError("Master password is required.");
    }
    const env = this.readEnvelope();
    if (!env) {
      throw new Error("Password vault is not initialized yet. Initialize it first.");
    }

    const salt = Buffer.from(env.kdf.saltBase64, "base64");
    const iv = Buffer.from(env.cipher.ivBase64, "base64");
    const tag = Buffer.from(env.cipher.tagBase64, "base64");
    const ciphertext = Buffer.from(env.cipher.ciphertextBase64, "base64");

    const key = scryptSync(masterPassword, salt, env.kdf.keyLen || KEY_LEN, {
      N: env.kdf.N || SCRYPT_N,
      r: env.kdf.r || SCRYPT_R,
      p: env.kdf.p || SCRYPT_P,
    });

    let decrypted: Buffer;
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(VAULT_AAD);
      decipher.setAuthTag(tag);
      decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      key.fill(0);
      throw new VaultAuthError("Incorrect master password or tampered vault file.");
    }

    let payload: DecryptedVaultPayload;
    try {
      payload = JSON.parse(decrypted.toString("utf8")) as DecryptedVaultPayload;
      if (!payload || !Array.isArray(payload.credentials)) {
        throw new Error("Invalid decrypted vault payload.");
      }
    } catch {
      key.fill(0);
      throw new VaultAuthError("Vault payload could not be parsed.");
    } finally {
      decrypted.fill(0);
    }

    this.lock();
    this.salt = salt;
    this.derivedKey = key;
    this.autoLockMinutes =
      typeof payload.autoLockMinutes === "number" && payload.autoLockMinutes >= 0
        ? payload.autoLockMinutes
        : Number(env.meta?.autoLockMinutes ?? this.defaultAutoLockMinutes);
    this.credentials = payload.credentials.map((c) => ({ ...c }));
    this.resetAutoLockTimer();

    return this.status();
  }

  tryAutoUnlockFromKeyring(): VaultStatus | null {
    if (!existsSync(this.vaultPath)) return null;
    const saved = tryLoadKeyringPassword();
    if (!saved) return null;
    try {
      return this.unlock(saved);
    } catch {
      return null;
    }
  }

  lock(): VaultStatus {
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    if (this.derivedKey) {
      this.derivedKey.fill(0);
      this.derivedKey = null;
    }
    this.salt = null;
    this.credentials = null;
    this.lastActivityAt = 0;
    return this.status();
  }

  list(): VaultCredentialSummary[] {
    const creds = this.requireUnlocked();
    return creds.map(toSummary);
  }

  addCredential(input: AddVaultCredentialInput): VaultCredentialSummary {
    const creds = this.requireUnlocked();
    const domain = normalizeDomain(input.domain);
    const authMethod = input.authMethod !== undefined ? validateAuthMethod(input.authMethod) : "password";
    const linkedAccount = typeof input.linkedAccount === "string" ? input.linkedAccount.trim() : "";
    const username =
      String(input.username ?? "").trim() ||
      (authMethod !== "password" ? linkedAccount || authMethod : "");
    const password = String(input.password ?? "");

    if (!username) {
      throw new Error("Credential username is required.");
    }
    if (authMethod === "password" && !password) {
      throw new Error("Credential password is required.");
    }

    const trustTier =
      input.trustTier !== undefined
        ? validateTrustTier(input.trustTier)
        : authMethod === "password"
          ? "ask"
          : "human_only";
    let totpSecret: string | undefined;
    if (typeof input.totpSecret === "string" && input.totpSecret.trim()) {
      const cleaned = input.totpSecret.trim();
      decodeBase32(cleaned); // validate eagerly
      totpSecret = cleaned;
    }

    const now = Date.now();
    const record: StoredVaultCredential = {
      id: `cred_${randomBytes(6).toString("hex")}`,
      domain,
      label: String(input.label ?? "").trim() || domain,
      username,
      password,
      ...(totpSecret ? { totpSecret } : {}),
      trustTier,
      authMethod,
      ...(linkedAccount ? { linkedAccount } : {}),
      notes: typeof input.notes === "string" ? input.notes.trim() : "",
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    creds.push(record);
    this.persist();
    return toSummary(record);
  }

  updateCredential(id: string, patch: UpdateVaultCredentialPatch): VaultCredentialSummary {
    const creds = this.requireUnlocked();
    const record = creds.find((c) => c.id === id);
    if (!record) {
      throw new VaultNotFoundError(`Credential "${id}" not found.`);
    }

    if (patch.domain !== undefined) {
      record.domain = normalizeDomain(patch.domain);
    }
    if (patch.label !== undefined) {
      record.label = String(patch.label).trim() || record.domain;
    }
    if (patch.authMethod !== undefined) {
      record.authMethod = validateAuthMethod(patch.authMethod);
    }
    if (patch.linkedAccount !== undefined) {
      const cleaned = String(patch.linkedAccount).trim();
      if (cleaned) record.linkedAccount = cleaned;
      else delete record.linkedAccount;
    }
    if (patch.username !== undefined) {
      const username = String(patch.username).trim();
      if (!username) throw new Error("Credential username cannot be empty.");
      record.username = username;
    }
    if (patch.password !== undefined) {
      const password = String(patch.password);
      const effectiveMethod = record.authMethod ?? "password";
      if (effectiveMethod === "password" && !password) {
        throw new Error("Credential password cannot be empty.");
      }
      record.password = password;
    }
    if (patch.totpSecret !== undefined) {
      const cleaned = String(patch.totpSecret).trim();
      if (!cleaned) {
        delete record.totpSecret;
      } else {
        decodeBase32(cleaned); // validate eagerly
        record.totpSecret = cleaned;
      }
    }
    if (patch.trustTier !== undefined) {
      record.trustTier = validateTrustTier(patch.trustTier);
    }
    if (patch.notes !== undefined) {
      record.notes = String(patch.notes).trim();
    }

    record.updatedAt = Date.now();
    this.persist();
    return toSummary(record);
  }

  deleteCredential(id: string): boolean {
    const creds = this.requireUnlocked();
    const idx = creds.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    creds.splice(idx, 1);
    this.persist();
    return true;
  }

  private rankMatchesForUrl(url: string): StoredVaultCredential[] {
    const creds = this.requireUnlocked();
    const sec = checkUrlSecurity(url);
    if (!sec.ok || !sec.hostname) return [];

    const pageHost = sec.hostname;
    const matched = creds.filter((c) => domainsMatch(c.domain, url));

    matched.sort((a, b) => {
      const aExact = a.domain === pageHost ? 1 : 0;
      const bExact = b.domain === pageHost ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      if (a.domain.length !== b.domain.length) return b.domain.length - a.domain.length;
      const aUsed = a.lastUsedAt ?? 0;
      const bUsed = b.lastUsedAt ?? 0;
      if (aUsed !== bUsed) return bUsed - aUsed;
      return b.updatedAt - a.updatedAt;
    });

    return matched;
  }

  findMatchesForUrl(url: string): VaultCredentialSummary[] {
    return this.rankMatchesForUrl(url).map(toSummary);
  }

  /**
   * Safe read-only domain metadata lookup for agents and UI.
   * Never throws when locked or uninitialized, and never returns secrets.
   */
  checkDomain(url: string): {
    initialized: boolean;
    unlocked: boolean;
    hostname?: string;
    matches: VaultCredentialSummary[];
  } {
    const st = this.status();
    const sec = checkUrlSecurity(url);
    if (!st.initialized || !st.unlocked) {
      return {
        initialized: st.initialized,
        unlocked: st.unlocked,
        ...(sec.hostname ? { hostname: sec.hostname } : {}),
        matches: [],
      };
    }
    return {
      initialized: true,
      unlocked: true,
      ...(sec.hostname ? { hostname: sec.hostname } : {}),
      matches: this.findMatchesForUrl(url),
    };
  }

  /**
   * Record or refresh a metadata-only OAuth/SSO app entry when the vault is unlocked.
   * Returns null quietly if the vault is locked or uninitialized.
   */
  recordOAuthApp(input: {
    domain: string;
    label?: string;
    authMethod: Exclude<VaultAuthMethod, "password">;
    linkedAccount?: string;
    notes?: string;
  }): VaultCredentialSummary | null {
    this.checkAutoLock();
    if (!this.derivedKey || !this.credentials) {
      return null;
    }
    const domain = normalizeDomain(input.domain);
    const authMethod = validateAuthMethod(input.authMethod);
    const now = Date.now();
    const existing = this.credentials.find(
      (c) => c.domain === domain && (c.authMethod ?? "password") === authMethod,
    );
    if (existing) {
      if (input.label?.trim()) existing.label = input.label.trim();
      if (input.linkedAccount?.trim()) {
        existing.linkedAccount = input.linkedAccount.trim();
        existing.username = input.linkedAccount.trim();
      }
      if (input.notes?.trim()) existing.notes = input.notes.trim();
      existing.lastUsedAt = now;
      existing.updatedAt = now;
      this.persist();
      this.resetAutoLockTimer();
      return toSummary(existing);
    }

    const linkedAccount = input.linkedAccount?.trim() || undefined;
    const record: StoredVaultCredential = {
      id: `cred_${randomBytes(6).toString("hex")}`,
      domain,
      label: input.label?.trim() || domain,
      username: linkedAccount || authMethod,
      password: "",
      trustTier: "human_only",
      authMethod,
      ...(linkedAccount ? { linkedAccount } : {}),
      notes: input.notes?.trim() || "Signed in via browser OAuth session.",
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.credentials.push(record);
    this.persist();
    this.resetAutoLockTimer();
    return toSummary(record);
  }

  /**
   * @internal Daemon-only secret resolver — NEVER expose over REST or to LLM prompts.
   *
   * Strictly enforces exact/verified domain matching even when `credentialId` is specified,
   * and generates a live TOTP code ONLY when `trustTier === "auto"` and `totpSecret` is set.
   */
  resolveSecretForExactUrl(url: string, credentialId?: string): ResolvedVaultSecret | null {
    this.checkAutoLock();
    if (!this.derivedKey || !this.credentials) {
      return null;
    }
    this.resetAutoLockTimer();

    let chosen: StoredVaultCredential | undefined;
    if (credentialId) {
      const byId = this.credentials.find((c) => c.id === credentialId);
      if (!byId || !domainsMatch(byId.domain, url)) {
        return null;
      }
      chosen = byId;
    } else {
      chosen = this.rankMatchesForUrl(url)[0];
    }

    if (!chosen) return null;

    // Locked Q10 rule: TOTP auto-generation ONLY for `trustTier === "auto"` work sites
    const totpCode =
      chosen.trustTier === "auto" && chosen.totpSecret ? generateTotp(chosen.totpSecret).code : undefined;

    return {
      id: chosen.id,
      domain: chosen.domain,
      label: chosen.label,
      username: chosen.username,
      password: chosen.password,
      ...(totpCode ? { totpCode } : {}),
      trustTier: chosen.trustTier,
      authMethod: chosen.authMethod ?? "password",
      ...(chosen.linkedAccount ? { linkedAccount: chosen.linkedAccount } : {}),
    };
  }

  /**
   * @internal VaultProviderAdapter compatibility alias for `resolveSecretForExactUrl`.
   */
  getSecretForDomain(url: string, credentialId?: string): ResolvedVaultSecret | null {
    return this.resolveSecretForExactUrl(url, credentialId);
  }

  touchLastUsed(id: string): void {
    this.checkAutoLock();
    if (!this.derivedKey || !this.credentials) return;
    const record = this.credentials.find((c) => c.id === id);
    if (!record) return;
    const now = Date.now();
    record.lastUsedAt = now;
    record.updatedAt = now;
    this.persist();
    this.resetAutoLockTimer();
  }
}

export { NeevPasswordVault as LocalAes256GcmVault };
