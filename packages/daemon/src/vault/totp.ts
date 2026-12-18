/**
 * Zero-dependency RFC 6238 TOTP (Time-Based One-Time Password) & RFC 4648 Base32.
 *
 * Uses only Node's built-in `node:crypto` HMAC implementation.
 * Used strictly inside `neevd` for Auto-Login (`trustTier === "auto"`) credentials.
 */
import { createHmac } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const BASE32_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE32_ALPHABET.length; i++) {
  BASE32_LOOKUP[BASE32_ALPHABET.charCodeAt(i)] = i;
}

export interface TotpOptions {
  timeMs?: number;
  period?: number;
  digits?: number;
  algorithm?: "sha1" | "sha256";
}

export interface TotpResult {
  code: string;
  remainingSec: number;
  period: number;
}

/**
 * Decode an RFC 4648 Base32 secret into raw key bytes.
 *
 * Tolerates spaces, hyphens, lowercase input, and optional trailing `=` padding.
 * Throws on empty input or invalid Base32 characters.
 */
export function decodeBase32(secret: string): Buffer {
  if (typeof secret !== "string") {
    throw new Error("Base32 secret must be a string.");
  }

  // Strip spaces and hyphens, normalize to uppercase
  const stripped = secret.replace(/[\s-]+/g, "").toUpperCase();
  if (!stripped) {
    throw new Error("Base32 secret cannot be empty.");
  }

  // Strip optional trailing '=' padding only (reject '=' in middle)
  const cleaned = stripped.replace(/=+$/, "");
  if (!cleaned) {
    throw new Error("Base32 secret cannot consist solely of padding.");
  }
  if (cleaned.includes("=")) {
    throw new Error("Invalid Base32 padding: '=' is only allowed at the end.");
  }

  const out: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const chCode = cleaned.charCodeAt(i);
    const val = chCode < 128 ? (BASE32_LOOKUP[chCode] ?? -1) : -1;
    if (val === -1) {
      throw new Error(`Invalid Base32 character "${cleaned[i]}" at position ${i}.`);
    }
    bitBuffer = (bitBuffer << 5) | val;
    bitCount += 5;
    if (bitCount >= 8) {
      bitCount -= 8;
      out.push((bitBuffer >>> bitCount) & 0xff);
      bitBuffer &= (1 << bitCount) - 1;
    }
  }

  if (out.length === 0) {
    throw new Error("Base32 secret decoded to zero bytes.");
  }

  return Buffer.from(out);
}

/**
 * Generate an RFC 6238 TOTP code for the given Base32 secret.
 */
export function generateTotp(secret: string, opts: TotpOptions = {}): TotpResult {
  const timeMs = opts.timeMs ?? Date.now();
  const period = opts.period ?? 30;
  const digits = opts.digits ?? 6;
  const algorithm = opts.algorithm ?? "sha1";

  if (!Number.isFinite(timeMs) || timeMs < 0) {
    throw new Error("Invalid timeMs for TOTP generation.");
  }
  if (!Number.isInteger(period) || period <= 0) {
    throw new Error("TOTP period must be a positive integer.");
  }
  if (!Number.isInteger(digits) || digits < 4 || digits > 10) {
    throw new Error("TOTP digits must be an integer between 4 and 10.");
  }
  if (algorithm !== "sha1" && algorithm !== "sha256") {
    throw new Error(`Unsupported TOTP algorithm: ${String(algorithm)}`);
  }

  const key = decodeBase32(secret);
  const epochSec = Math.floor(timeMs / 1000);
  const counter = BigInt(Math.floor(epochSec / period));

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(counter, 0);

  const digest = createHmac(algorithm, key).update(counterBuf).digest();
  const lastByte = digest[digest.length - 1]!;
  const offset = lastByte & 0x0f;

  const binary =
    (((digest[offset]! & 0x7f) << 24) |
      ((digest[offset + 1]! & 0xff) << 16) |
      ((digest[offset + 2]! & 0xff) << 8) |
      (digest[offset + 3]! & 0xff)) >>>
    0;

  const modulo = 10 ** digits;
  const code = String(binary % modulo).padStart(digits, "0");

  const elapsed = ((epochSec % period) + period) % period;
  const remainingSec = period - elapsed;

  return { code, remainingSec, period };
}
