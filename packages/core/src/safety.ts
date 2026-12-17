/**
 * Core safety & loop-reliability primitives adopted from `ocean-v1`:
 * - Secret redaction filter (prevents credentials leaking to logs/Markdown/Git)
 * - `<untrusted_data>` prompt-injection quarantine envelope (Pattern #24)
 * - `LoopWatch` streaming runaway-loop detector (Pattern #10)
 * - `NoteQueue` mid-turn steering queue (Pattern #9)
 */

const SECRET_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /\bsk-or-v1-[A-Za-z0-9_-]{20,}\b/g, label: "OPENROUTER_KEY" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, label: "ANTHROPIC_KEY" },
  { re: /\bsk-[A-Za-z0-9_-]{24,}\b/g, label: "API_KEY" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, label: "GITHUB_TOKEN" },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, label: "GOOGLE_KEY" },
  { re: /\b(Bearer\s+)[A-Za-z0-9._-]{24,}\b/gi, label: "BEARER_TOKEN" },
  { re: /(-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----)/g, label: "PRIVATE_KEY" },
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const { re, label } of SECRET_PATTERNS) {
    out = out.replace(re, (match, prefix) => {
      if (label === "BEARER_TOKEN" && typeof prefix === "string") {
        return `${prefix}[REDACTED:${label}]`;
      }
      return `[REDACTED:${label}]`;
    });
  }
  return out;
}

export function looksLikeSecret(input: string): boolean {
  return SECRET_PATTERNS.some(({ re }) => {
    re.lastIndex = 0;
    return re.test(input);
  });
}

/**
 * Wrap any external untrusted text (emails, scraped pages, webhook payloads, PDFs)
 * before feeding it into any runner so data cannot masquerade as system instructions.
 */
export function wrapUntrustedData(source: string, content: string): string {
  const safeSource = source.replace(/[^a-zA-Z0-9._:/-]/g, "_").slice(0, 120);
  const safeBody = content.replace(/<\/untrusted_data>/gi, "&lt;/untrusted_data&gt;");
  return [
    `<untrusted_data source="${safeSource}">`,
    safeBody,
    "</untrusted_data>",
  ].join("\n");
}

/**
 * Streaming Runaway-Loop Detector (`ocean-v1` turn/runaway.ts).
 * Catches models repeating the same normalized sentences while streaming.
 */
export const LOOP_WINDOW = 3_000;
export const LOOP_EVERY = 400;
export const LOOP_SHARE = 0.8;
const LOOP_REPEATS = 3;
const LOOP_MIN_SENTENCE = 8;
const SENTENCE_ENDS = /(?<=[.!?])(?=\s)|(?<=[\n}])/;

function normalizeSentence(s: string): string {
  return s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}

export function repeatedSentenceShare(text: string): number {
  const sentences = text
    .split(SENTENCE_ENDS)
    .map(normalizeSentence)
    .filter((s) => s.length >= LOOP_MIN_SENTENCE);

  const counts = new Map<string, number>();
  for (const s of sentences) counts.set(s, (counts.get(s) ?? 0) + 1);

  let repeated = 0;
  let total = 0;
  for (const s of sentences) {
    total += s.length;
    if ((counts.get(s) ?? 0) >= LOOP_REPEATS) repeated += s.length;
  }
  return total > 0 ? repeated / total : 0;
}

export class LoopWatch {
  private buf = "";
  private sinceCheck = 0;

  feed(delta: string): boolean {
    this.buf += delta;
    if (this.buf.length > LOOP_WINDOW * 2) {
      this.buf = this.buf.slice(-LOOP_WINDOW);
    }
    this.sinceCheck += delta.length;
    if (this.sinceCheck < LOOP_EVERY || this.buf.length < LOOP_WINDOW) {
      return false;
    }
    this.sinceCheck = 0;
    return repeatedSentenceShare(this.buf.slice(-LOOP_WINDOW)) >= LOOP_SHARE;
  }

  sample(): string {
    const counts = new Map<string, { n: number; raw: string }>();
    for (const raw of this.buf.slice(-LOOP_WINDOW).split(SENTENCE_ENDS)) {
      const key = normalizeSentence(raw);
      if (key.length < LOOP_MIN_SENTENCE) continue;
      const cur = counts.get(key) ?? { n: 0, raw: raw.replace(/\s+/g, " ").trim() };
      cur.n += 1;
      counts.set(key, cur);
    }
    let best = "";
    let max = 0;
    for (const c of counts.values()) {
      if (c.n > max) {
        max = c.n;
        best = c.raw;
      }
    }
    return best.slice(0, 140);
  }
}

/**
 * Mid-Turn Steering Queue (`ocean-v1` turn/notes.ts).
 * Accepts founder corrections while a turn is running without aborting.
 */
export class NoteQueue {
  private steers: string[] = [];
  private events: string[] = [];

  say(note: string): boolean {
    const clean = note.trim().slice(0, 2000);
    if (!clean || this.steers.length >= 20) return false;
    this.steers.push(clean);
    return true;
  }

  event(fact: string): void {
    const clean = fact.trim().slice(0, 1000);
    if (clean && this.events.length < 30) this.events.push(clean);
  }

  get pendingCount(): number {
    return this.steers.length + this.events.length;
  }

  drain(): { steers: string[]; events: string[] } {
    return {
      steers: this.steers.splice(0),
      events: this.events.splice(0),
    };
  }
}
