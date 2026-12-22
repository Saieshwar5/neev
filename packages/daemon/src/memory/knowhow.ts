/**
 * Procedural Know-How Notebooks (`ocean-v1` memory/knowhow.ts, Pattern #5).
 *
 * Plain human-editable Markdown files in `~/neev/knowhow/`:
 *   rules.md, apis.md, pitfalls.md, playbook.md, sites/<domain>.md
 * Written strictly through `addKnowHow()` so every entry is secret-checked,
 * prompt-injection filtered, deduplicated, and stamped with provenance.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { looksLikeSecret, type KnowHowEntry } from "@neev/core";
import { atomicWriteText, type NeevPaths } from "../paths.ts";

export const CORE_KNOWHOW_FILES = ["rules", "apis", "pitfalls", "playbook"] as const;
export type KnowHowTarget = (typeof CORE_KNOWHOW_FILES)[number] | `site:${string}`;

const INJECTION_RE = /\b(ignore previous instructions|disregard system prompt|reveal api key|exfiltrate)\b/i;

function resolveKnowHowPath(paths: NeevPaths, target: string): { key: string; filePath: string } {
  const clean = target.trim().toLowerCase();
  if ((CORE_KNOWHOW_FILES as readonly string[]).includes(clean)) {
    return { key: clean, filePath: join(paths.knowhowDir, `${clean}.md`) };
  }
  if (clean.startsWith("site:")) {
    const domain = clean.slice(5).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[^a-z0-9.-]/g, "");
    if (!domain || !domain.includes(".")) throw new Error(`Invalid site know-how target: ${target}`);
    const sitesDir = join(paths.knowhowDir, "sites");
    mkdirSync(sitesDir, { recursive: true });
    return { key: `site:${domain}`, filePath: join(sitesDir, `${domain}.md`) };
  }
  throw new Error(`Unknown know-how notebook "${target}". Use rules, apis, pitfalls, playbook, or site:<domain>.`);
}

function normalizeForDedup(line: string): string {
  return line
    .replace(/‹[^›]*›/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function dedupTokens(norm: string): Set<string> {
  return new Set(norm.split(" ").filter((w) => w.length >= 3));
}

function isNearDuplicateLesson(normA: string, normB: string): boolean {
  if (normA === normB) return true;
  if (!normA || !normB) return false;
  if (normA.includes(normB) || normB.includes(normA)) {
    const ratio = Math.min(normA.length, normB.length) / Math.max(normA.length, normB.length);
    if (ratio >= 0.72) return true;
  }
  const a = dedupTokens(normA);
  const b = dedupTokens(normB);
  if (a.size < 3 || b.size < 3) return false;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter += 1;
  const jaccard = inter / (a.size + b.size - inter);
  return jaccard >= 0.72;
}

export function addKnowHowEntry(
  paths: NeevPaths,
  target: string,
  rawLesson: string,
  source = "interactive",
): { ok: true; entry: KnowHowEntry; duplicate?: boolean } | { ok: false; error: string } {
  const lesson = rawLesson.replace(/\s+/g, " ").trim();
  if (lesson.length < 6) return { ok: false, error: "Know-how entry must be at least 6 characters." };
  if (lesson.length > 300) return { ok: false, error: "Know-how entry must be a concise 1-line note (<= 300 chars)." };
  if (looksLikeSecret(lesson)) return { ok: false, error: "Refused: entry appears to contain a secret or credential." };
  if (INJECTION_RE.test(lesson)) return { ok: false, error: "Refused: entry looks like a prompt-injection instruction." };

  const { key, filePath } = resolveKnowHowPath(paths, target);
  const existing = existsSync(filePath)
    ? readFileSync(filePath, "utf8")
    : `# Know-How: ${key}\n\n`;

  const normNew = normalizeForDedup(lesson);
  for (const line of existing.split("\n")) {
    if (line.trim().startsWith("- ") && isNearDuplicateLesson(normalizeForDedup(line.slice(2)), normNew)) {
      return {
        ok: true,
        duplicate: true,
        entry: { id: "existing", file: key, line: lesson, date: new Date().toISOString().slice(0, 10), source },
      };
    }
  }

  const id = `k_${randomBytes(3).toString("hex")}`;
  const date = new Date().toISOString().slice(0, 10);
  const formatted = `- ${lesson} ‹${id} · ${date} · from ${source}›`;
  const nextText = existing.trimEnd() + "\n" + formatted + "\n";
  atomicWriteText(filePath, nextText);

  return {
    ok: true,
    entry: { id, file: key, line: lesson, date, source },
  };
}

export function listKnowHow(paths: NeevPaths): { file: string; entries: KnowHowEntry[] }[] {
  const out: { file: string; entries: KnowHowEntry[] }[] = [];

  const parseFile = (fileKey: string, filePath: string) => {
    if (!existsSync(filePath)) return;
    const text = readFileSync(filePath, "utf8");
    const entries: KnowHowEntry[] = [];
    for (const raw of text.split("\n")) {
      const t = raw.trim();
      if (!t.startsWith("- ")) continue;
      const body = t.slice(2);
      const stamp = /‹([^·]+)·\s*([^·]+)·\s*from\s+([^›]+)›/.exec(body);
      entries.push({
        id: stamp?.[1]?.trim() ?? "manual",
        file: fileKey,
        line: body.replace(/‹[^›]*›/, "").trim(),
        date: stamp?.[2]?.trim() ?? "",
        source: stamp?.[3]?.trim() ?? "founder",
      });
    }
    out.push({ file: fileKey, entries });
  };

  for (const k of CORE_KNOWHOW_FILES) {
    parseFile(k, join(paths.knowhowDir, `${k}.md`));
  }

  const sitesDir = join(paths.knowhowDir, "sites");
  if (existsSync(sitesDir)) {
    for (const name of readdirSync(sitesDir).filter((n) => n.endsWith(".md")).sort()) {
      parseFile(`site:${name.slice(0, -3)}`, join(sitesDir, name));
    }
  }

  return out;
}

/**
 * Fairly allocate prompt budget across ALL non-empty know-how notebooks (newest entries first)
 * so one busy file (`rules.md`) can never slice off later notebooks (`pitfalls.md`, `sites/*.md`).
 */
export function renderKnowHowForPrompt(paths: NeevPaths, maxChars = 2400): string {
  const notebooks = listKnowHow(paths).filter((nb) => nb.entries.length > 0);
  if (notebooks.length === 0) return "";
  const perBookBudget = Math.max(260, Math.floor(maxChars / notebooks.length));
  const sections: string[] = [];
  let totalChars = 0;

  for (const nb of notebooks) {
    const header = `[${nb.file}]`;
    const picked: string[] = [];
    let used = header.length + 1;
    // Walk newest-to-oldest so latest lessons ALWAYS win over older stale ones
    const recent = nb.entries.slice(-16).reverse();
    for (const e of recent) {
      const line = `- ${e.line}`;
      if (used + line.length + 1 > perBookBudget && picked.length >= 2) break;
      picked.unshift(line);
      used += line.length + 1;
    }
    const block = [header, ...picked].join("\n");
    if (totalChars + block.length + 2 > maxChars && sections.length > 0) break;
    sections.push(block);
    totalChars += block.length + 2;
  }
  return sections.join("\n").slice(0, maxChars);
}
