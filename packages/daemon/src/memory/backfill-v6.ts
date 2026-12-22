/**
 * Neev Memory v6 — Idempotent One-Time Backfill for Existing People Cards & Decisions.
 *
 * Upgrades pre-v6 workspaces by turning existing `person` memories and `DECISIONS.md` entries
 * into structured `people_cards` and `decisions_log` records (zero LLM cost, runs once).
 */
import { readOptionalText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import { extractEntities } from "./sleep.ts";

const BACKFILL_KV_KEY = "memory_v6_cards_backfilled_v1";

export function backfillV6StructuredCards(
  store: NeevStore,
  paths: NeevPaths,
  opts: { force?: boolean } = {},
): { peopleCreated: number; decisionsCreated: number; skipped: boolean } {
  if (!opts.force && store.getKv(BACKFILL_KV_KEY) === "1") {
    return { peopleCreated: 0, decisionsCreated: 0, skipped: true };
  }

  let peopleCreated = 0;
  let decisionsCreated = 0;

  // 1. Convert existing `person` memories into rich People/Org cards
  const personMems = store.listMemories({ limit: 150 }).filter(
    (m) => m.memoryType === "person" || m.category === "person",
  );

  for (const m of personMems) {
    // Pattern: "<Name> is the <Role> of/at <Company> (...)" or "<Name> (<Role> at <Company>)"
    const isMatch =
      /^([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+is\s+(?:the\s+|a\s+|an\s+)?([^,.(]+?)(?:\s+(?:of|at)\s+([^,.(]+))?(?:[.,(]|$)/.exec(
        m.content.trim(),
      );
    if (isMatch?.[1]) {
      const name = isMatch[1].trim();
      const role = (isMatch[2] ?? "").trim();
      const company = (isMatch[3] ?? "").trim();
      const already = store.searchPeopleCards(name, 3).some((p) => p.name.toLowerCase() === name.toLowerCase());
      if (!already) {
        store.upsertPersonCard({
          name,
          kind: "person",
          role,
          company,
          relationship: /linkedin|outreach|interview/i.test(m.content) ? "LinkedIn outreach / interview" : "Contact",
          howWeMet: /linkedin/i.test(m.content) ? "LinkedIn" : "",
          status: /interview|preparing/i.test(m.content) ? "interview_prep" : "active",
          notes: m.content.slice(0, 300),
          sourceEventId: m.sourceEventId,
        });
        peopleCreated += 1;
      }
    }
  }

  // 2. Convert existing `DECISIONS.md` bullet points into structured `decisions_log` records
  const decText = readOptionalText(paths.decisionsMdPath, 16_000);
  const existingDecs = new Set(store.listDecisions({ limit: 100 }).map((d) => d.choice.toLowerCase()));
  for (const rawLine of decText.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("- ")) continue;
    const body = trimmed.slice(2).replace(/‹[^›]*›/g, "").trim();
    if (body.length < 14 || existingDecs.has(body.toLowerCase())) continue;

    // Split "Title: Choice (reason)" ONLY on `: ` (never on clock times like `10:00 AM`!)
    const colonIdx = body.indexOf(": ");
    let title = "";
    let choice = body;
    let rationale = "";

    if (colonIdx > 3 && colonIdx < 64) {
      title = body.slice(0, colonIdx).trim();
      choice = body.slice(colonIdx + 2).trim();
    } else {
      const words = body.split(/\s+/).slice(0, 6).join(" ");
      title = words.replace(/[.,;:]+$/, "");
    }

    const whyMatch = /\b(?:because|since|so that|due to)\s+(.+)$/i.exec(choice);
    if (whyMatch?.[1]) {
      rationale = whyMatch[1].trim().replace(/\.$/, "");
    }

    store.addDecisionRecord({
      title: title.slice(0, 120),
      choice: choice.slice(0, 240),
      rationale: rationale.slice(0, 300),
      entities: extractEntities(body),
    });
    existingDecs.add(body.toLowerCase());
    decisionsCreated += 1;
  }

  store.setKv(BACKFILL_KV_KEY, "1");
  return { peopleCreated, decisionsCreated, skipped: false };
}
