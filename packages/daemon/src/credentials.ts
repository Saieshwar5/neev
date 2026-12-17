/**
 * Write-Only Local Credential Store (`perpetual-v1` / `ocean-v1` credentials.ts).
 *
 * Stored in `~/neev/secrets.json` with mode `0600`.
 * The UI can set or delete a key and check whether one is configured (plus last-4 hint),
 * but raw secret values are NEVER sent back over HTTP or injected into LLM prompts.
 */
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { atomicWriteText } from "./paths.ts";

export interface CredentialStatus {
  key: string;
  configured: boolean;
  hint: string | null;
  source: "vault" | "env" | "none";
}

export class CredentialStore {
  private filePath: string;
  private cache: Record<string, string> | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private load(): Record<string, string> {
    if (this.cache) return this.cache;
    if (!existsSync(this.filePath)) {
      this.cache = {};
      return this.cache;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Record<string, unknown>;
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && v.trim()) clean[k] = v.trim();
      }
      this.cache = clean;
    } catch {
      this.cache = {};
    }
    return this.cache;
  }

  private save(data: Record<string, string>): void {
    this.cache = data;
    atomicWriteText(this.filePath, JSON.stringify(data, null, 2) + "\n", 0o600);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // ignore on non-POSIX filesystems
    }
  }

  set(key: string, value: string): void {
    const cleanKey = key.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    const cleanVal = value.trim();
    if (!cleanKey) throw new Error("Invalid credential key");
    const data = { ...this.load() };
    if (!cleanVal) {
      delete data[cleanKey];
    } else {
      data[cleanKey] = cleanVal;
    }
    this.save(data);
  }

  /** Internal daemon-only secret lookup (never exposed over HTTP). */
  getSecret(key: string): string | null {
    const fromVault = this.load()[key];
    if (fromVault) return fromVault;
    const fromEnv = process.env[key];
    return fromEnv && fromEnv.trim() ? fromEnv.trim() : null;
  }

  status(keys: readonly string[]): CredentialStatus[] {
    const vault = this.load();
    return keys.map((key) => {
      const v = vault[key];
      if (v) {
        return { key, configured: true, hint: `••••${v.slice(-4)}`, source: "vault" };
      }
      const env = process.env[key]?.trim();
      if (env) {
        return { key, configured: true, hint: `••••${env.slice(-4)}`, source: "env" };
      }
      return { key, configured: false, hint: null, source: "none" };
    });
  }
}
