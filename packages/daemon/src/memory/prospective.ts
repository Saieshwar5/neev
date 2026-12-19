/**
 * Prospective Memory ("Remember-to-Trigger" Cognitive Intent Gates).
 *
 * Unlike retrospective memory (recalling what happened in the past), prospective memory
 * remembers conditional FUTURE intentions:
 *   - "Next time we talk about LinkedIn, remind me to update my portfolio URL"
 *   - "Whenever I mention Rahul, remind me to ask about the bottle sample"
 *   - "When an email from Stripe mentions payout, flag it immediately"
 *
 * Fast (<5ms) matching runs over active prospective triggers via local ONNX/lexical cosine
 * similarity + keyword/entity overlap on every chat turn and live connector event!
 */
import type { ProspectiveMemory } from "@neev/core";
import type { NeevStore } from "../store.ts";
import type { NeevEmbeddingEngine } from "./embeddings.ts";

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "about", "when", "whenever",
  "next", "time", "talk", "mention", "mentions", "comes", "remind", "remember", "please",
  "tell", "ask", "check", "email", "message", "into", "your", "have", "will", "just",
]);

function triggerTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );
}

/**
 * Detect explicit prospective memory instructions right inside natural chat messages.
 * Returns `{ triggerText, actionNote, expiresAt }` if matched, else `null`.
 */
export function detectProspectiveIntent(
  text: string,
  now = Date.now(),
): { triggerText: string; actionNote: string; expiresAt: number | null } | null {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 18 || clean.length > 480) return null;

  const patterns: RegExp[] = [
    /\b(?:next time|the next time)\s+(?:we\s+(?:talk|discuss|work)\s+(?:about|on)|i\s+(?:mention|bring up|talk about|ask about))\s+([^,.;!?]{2,110})[,;:\s]+(?:please\s+)?(?:remind me(?:\s+to)?|don't let me forget(?:\s+to)?|flag|tell me(?:\s+to)?|note(?:\s+that)?)\s+(.{4,260})/i,
    /\b(?:whenever|when)\s+(?:we\s+(?:talk|discuss|work)\s+(?:about|on)|i\s+(?:mention|bring up|talk about)|an?\s+email\s+from|[^,.;!?]{2,60}\s+comes up)\s*([^,.;!?]{2,110})[,;:\s]+(?:please\s+)?(?:remind me(?:\s+to)?|flag|tell me(?:\s+to)?|check|make sure(?:\s+to)?)\s+(.{4,260})/i,
    /\bremind me(?:\s+to)?\s+(.{4,200}?)\s+(?:next time|whenever|when)\s+(?:we\s+(?:talk|discuss|work)\s+(?:about|on)|i\s+(?:mention|bring up|talk about))\s+([^.!?]{2,110})/i,
  ];

  for (let idx = 0; idx < patterns.length; idx++) {
    const m = patterns[idx]!.exec(clean);
    if (!m) continue;
    const rawTrigger = (idx === 2 ? m[2] : m[1])?.trim() ?? "";
    const rawAction = (idx === 2 ? m[1] : m[2])?.trim() ?? "";
    if (rawTrigger.length < 2 || rawAction.length < 4) continue;
    // Optional expiry hint ("this month", "next 30 days", "this week")
    let expiresAt: number | null = null;
    if (/\bthis week\b/i.test(clean)) expiresAt = now + 7 * 24 * 60 * 60_000;
    else if (/\bthis month\b/i.test(clean)) expiresAt = now + 30 * 24 * 60 * 60_000;
    return {
      triggerText: rawTrigger.replace(/[.!?]+$/, "").trim(),
      actionNote: rawAction.replace(/[.!?]+$/, "").trim(),
      expiresAt,
    };
  }
  return null;
}

/**
 * Match incoming user text or live connector events against active prospective memories.
 * Uses local ONNX/lexical cosine similarity + exact trigger-token coverage so triggers fire
 * reliably with near-zero false positives.
 */
export async function matchProspectiveMemories(
  store: NeevStore,
  text: string,
  opts: {
    embeddings?: NeevEmbeddingEngine;
    excludeEventId?: string | null;
    limit?: number;
  } = {},
): Promise<ProspectiveMemory[]> {
  const clean = text.trim();
  if (clean.length < 3) return [];

  const active = store
    .listProspectiveMemories({ status: "active", limit: 40 })
    .filter((pm) => !opts.excludeEventId || pm.sourceEventId !== opts.excludeEventId);
  if (active.length === 0) return [];

  const textLower = clean.toLowerCase();
  const inputToks = triggerTokens(clean);
  const vecScores = opts.embeddings
    ? await opts.embeddings.searchVectorsAsync(store, "prospective", clean, 8).catch(() => new Map<string, number>())
    : new Map<string, number>();

  const hits: { pm: ProspectiveMemory; score: number }[] = [];
  for (const pm of active) {
    const trigLower = pm.triggerText.toLowerCase().trim();
    const trigToks = triggerTokens(pm.triggerText);
    const vecSim = vecScores.get(pm.id) ?? 0;

    // 1. Exact phrase match on triggerText (e.g. "LinkedIn" or "Rahul")
    const exactPhrase = trigLower.length >= 3 && textLower.includes(trigLower);

    // 2. Meaningful token overlap ratio
    let shared = 0;
    for (const t of trigToks) {
      if (inputToks.has(t) || textLower.includes(t)) shared += 1;
    }
    const coverage = trigToks.size > 0 ? shared / trigToks.size : 0;

    // Trigger fires when: exact trigger phrase appears, OR strong token coverage (>=65%), OR strong semantic cosine (>=0.58)
    const matched =
      exactPhrase ||
      (trigToks.size >= 1 && coverage >= 0.65 && (shared >= 2 || trigToks.size === 1)) ||
      vecSim >= 0.58;

    if (matched) {
      const score = (exactPhrase ? 2.0 : 0) + coverage * 1.2 + vecSim * 1.5;
      hits.push({ pm, score });
    }
  }

  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit ?? 3)
    .map((h) => h.pm);
}
