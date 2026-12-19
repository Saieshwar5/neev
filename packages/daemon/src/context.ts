/**
 * Prompt-Cache-Breakpoint Context Builder (`perpetual-v1` context.ts + Pattern #20 & #24).
 *
 * Keeps immutable/slow-changing blocks FIRST (Identity → Profile → Company → Memory)
 * so LLM prompt caches hit cleanly across turns, and appends dynamic timeline history
 * + active steering notes AFTER the cache breakpoint.
 */
import type { AgentIdentity, ContextCompaction, ContextSlice, LockedUiElement, MemoryFact, MemoryRecallResult, RightWingContext, TimelineEvent, UiFeedbackChip } from "@neev/core";
import { formatFeedbackChipsForPrompt } from "@neev/browser";
import { formatCompactionForPrompt, formatEventForContext } from "./memory/compaction.ts";
import { renderKnowHowForPrompt } from "./memory/knowhow.ts";
import { readOptionalText, readUserProfileText, type NeevPaths } from "./paths.ts";
import { FIXED_SYSTEM_KERNEL, getRolePreset, renderRoleBlock, resolveActiveRoleId } from "./roles.ts";

/**
 * Hermes-style Frozen System Prefix Snapshot Cache.
 *
 * Keeps the compiled system prefix (`FIXED_SYSTEM_KERNEL + ROLE.md + USER.md + Curated Memory + Checkpoint`)
 * byte-identical within an active session even when memories are written to disk mid-turn,
 * preserving LLM KV prompt caches for 90% faster/cheaper follow-up turns.
 * Refreshed automatically on compaction, role/identity change, or session reset.
 */
interface FrozenPrefixEntry {
  prefix: string;
  slices: ContextSlice[];
  epoch: number;
}
const frozenPrefixes = new Map<string, FrozenPrefixEntry>();
let frozenSnapshotEpoch = 1;

export function invalidateFrozenSnapshots(): void {
  frozenSnapshotEpoch += 1;
  frozenPrefixes.clear();
}

export function getFrozenSnapshotEpoch(): number {
  return frozenSnapshotEpoch;
}

export interface AssembledPrompt {
  /** Stable cache-friendly system prefix. */
  systemPrefix: string;
  /** Per-turn dynamic context (recalled memories + turn note) kept out of cached systemPrefix. */
  dynamicContext?: string;
  /** Full flattened prompt for CLI runners that take a single turn prompt. */
  cliPrompt: string;
  /** Structured messages for API runners (`pi-ai`). */
  messages: { role: "user" | "assistant"; content: string }[];
  /** Exact token slice telemetry for the `RAW CLI` Budget Inspector. */
  slices: ContextSlice[];
}

const approxTokens = (chars: number) => Math.ceil(chars / 4);

export function assembleContext(opts: {
  paths: NeevPaths;
  identity: AgentIdentity;
  recentEvents: TimelineEvent[];
  userMessage: string;
  offRecord: boolean;
  steers?: string[];
  toolsGuide?: string;
  memories?: MemoryFact[];
  recalled?: MemoryRecallResult | null;
  compaction?: ContextCompaction | null;
  maxRawTokens?: number;
  /** Curated memory hard budget in tokens (default 8,000; configurable 6k–10k). */
  memoryBudgetTokens?: number;
  /** Optional session key to freeze the cached system prefix across turns (Hermes pattern). */
  frozenSessionKey?: string | null;
  turnNote?: string;
  rightWingContext?: RightWingContext | null;
  lockedUiElements?: LockedUiElement[];
  feedbackChips?: UiFeedbackChip[];
}): AssembledPrompt {
  const roleId = resolveActiveRoleId(opts.identity);
  const rolePreset = getRolePreset(roleId);
  const userSpeaker = roleId === "cofounder" ? "Founder" : "User";

  // Allocate proportional character slices inside the configured Curated Memory budget (default 8,000 tokens ≈ 32,000 chars)
  const memBudgetTok = Math.max(4_000, Math.min(16_000, opts.memoryBudgetTokens ?? 8_000));
  const totalMemChars = memBudgetTok * 4;
  const userBudgetChars = Math.floor(totalMemChars * 0.18);
  const roleCtxBudgetChars = Math.floor(totalMemChars * 0.17);
  const decisionsBudgetChars = Math.floor(totalMemChars * 0.10);
  const memoryBudgetChars = Math.floor(totalMemChars * 0.39);
  const lessonsBudgetChars = Math.floor(totalMemChars * 0.16);

  const cacheKey = opts.frozenSessionKey
    ? `${opts.frozenSessionKey}|${roleId}|${opts.identity.name}|${opts.compaction?.id ?? "none"}|${opts.toolsGuide ? "tools" : "notools"}|${memBudgetTok}`
    : null;
  const cachedPrefix = cacheKey ? frozenPrefixes.get(cacheKey) : undefined;

  let systemPrefix: string;
  let prefixSlices: ContextSlice[];
  let memoryBlockLower = "";
  let knowhowBlockLower = "";
  const liveMemoryIds = new Set((opts.memories ?? []).slice(0, 18).map((m) => m.id));

  if (cachedPrefix && cachedPrefix.epoch === frozenSnapshotEpoch) {
    systemPrefix = cachedPrefix.prefix;
    prefixSlices = cachedPrefix.slices;
    memoryBlockLower = systemPrefix.toLowerCase();
    knowhowBlockLower = memoryBlockLower;
  } else {
    const roleBlock = renderRoleBlock(opts.identity);
    const userBlock = readUserProfileText(opts.paths, userBudgetChars).trim();
    const roleContextBlock = readOptionalText(opts.paths.companyMdPath, roleCtxBudgetChars).trim();
    const decisionsRaw = readOptionalText(opts.paths.decisionsMdPath, decisionsBudgetChars).trim();
    const decisionsBlock = decisionsRaw.split("\n").some((l) => l.trim().startsWith("- ") || l.trim().startsWith("### "))
      ? decisionsRaw
      : "";
    const memoryBlock = readOptionalText(opts.paths.memoryMdPath, memoryBudgetChars).trim();
    const knowhowBlock = renderKnowHowForPrompt(opts.paths, lessonsBudgetChars).trim();
    memoryBlockLower = memoryBlock.toLowerCase();
    knowhowBlockLower = knowhowBlock.toLowerCase();
    const liveMemoryList = (opts.memories ?? [])
      .slice(0, 18)
      .filter((m) => !memoryBlockLower.includes(m.content.toLowerCase().slice(0, 48)));
    const liveMemories = liveMemoryList
      .map((m) => `- [${m.category}/${m.permanence}] ${m.content}`)
      .join("\n");
    const compactionBlock = opts.compaction ? formatCompactionForPrompt(opts.compaction) : "";

    // Stable cache-friendly FROZEN system prefix — per-turn recalled hints & turn notes go AFTER the cache breakpoint!
    const systemSections = [
      FIXED_SYSTEM_KERNEL,
      roleBlock,
      opts.toolsGuide ? `--- AVAILABLE TOOLS ---\n${opts.toolsGuide}` : "",
      userBlock ? `--- USER PROFILE (USER.md) ---\n${userBlock}` : "",
      roleContextBlock ? `--- ${rolePreset.contextLabel.toUpperCase()} ---\n${roleContextBlock}` : "",
      decisionsBlock ? `--- KEY DECISIONS (DECISIONS.md) ---\n${decisionsBlock}` : "",
      knowhowBlock ? `--- LESSONS & OPERATING PLAYBOOK ---\n${knowhowBlock}` : "",
      memoryBlock ? `--- CURATED MEMORY (MEMORY.md) ---\n${memoryBlock}` : "",
      liveMemories ? `--- ACTIVE SHORT-TERM & RECENT NOTES ---\n${liveMemories}` : "",
      compactionBlock ? `--- ROLLING CONVERSATION CHECKPOINT ---\n${compactionBlock}` : "",
    ].filter(Boolean);

    systemPrefix = systemSections.join("\n\n");
    prefixSlices = [
      { label: "SYSTEM KERNEL", chars: FIXED_SYSTEM_KERNEL.length, approxTokens: approxTokens(FIXED_SYSTEM_KERNEL.length), cachedPrefix: true },
      { label: `ROLE (${rolePreset.name})`, chars: roleBlock.length, approxTokens: approxTokens(roleBlock.length), cachedPrefix: true },
      { label: "USER.md", chars: userBlock.length, approxTokens: approxTokens(userBlock.length), cachedPrefix: true },
      { label: rolePreset.contextLabel, chars: roleContextBlock.length + decisionsBlock.length, approxTokens: approxTokens(roleContextBlock.length + decisionsBlock.length), cachedPrefix: true },
      { label: "MEMORY + LESSONS", chars: memoryBlock.length + knowhowBlock.length, approxTokens: approxTokens(memoryBlock.length + knowhowBlock.length), cachedPrefix: true },
    ];
    if (cacheKey) {
      if (frozenPrefixes.size > 32) frozenPrefixes.clear();
      frozenPrefixes.set(cacheKey, { prefix: systemPrefix, slices: prefixSlices, epoch: frozenSnapshotEpoch });
    }
  }

  const recalledParts: string[] = [];
  if (opts.recalled) {
    const extraFacts = opts.recalled.facts.filter(
      (f) => !liveMemoryIds.has(f.id) && !memoryBlockLower.includes(f.content.toLowerCase().slice(0, 48)),
    );
    if (extraFacts.length > 0) {
      recalledParts.push(
        "Relevant facts:\n" + extraFacts.map((f) => `- [${f.category}] ${f.content}`).join("\n"),
      );
    }
    if (opts.recalled.episodes.length > 0) {
      recalledParts.push(
        "Relevant past chapters:\n" +
          opts.recalled.episodes
            .map((ep) => `- ${ep.title} (${new Date(ep.createdAt).toISOString().slice(0, 10)}): ${ep.summary}`)
            .join("\n"),
      );
    }
    const extraKnowhow = opts.recalled.knowhow.filter(
      (k) => !knowhowBlockLower.includes(k.toLowerCase().slice(0, 48)),
    );
    if (extraKnowhow.length > 0) {
      recalledParts.push(
        "Relevant lessons:\n" + extraKnowhow.map((k) => `- ${k}`).join("\n"),
      );
    }
  }
  const recalledBlock = recalledParts.join("\n\n");

  // Dynamic raw history (after cache breakpoint) — context-length driven!
  // Keeps ALL raw turns since the last compaction checkpoint up to `maxRawTokens` (default 96k).
  const eligibleEvents = opts.recentEvents.filter(
    (e) => (e.role === "user" || e.role === "assistant") && (!e.offRecord || opts.offRecord),
  );
  const maxRawTokens = opts.maxRawTokens ?? 96_000;
  const historyEvents: { role: "user" | "assistant"; content: string }[] = [];
  let rawTokenSum = 0;
  for (let i = eligibleEvents.length - 1; i >= 0; i--) {
    const ev = eligibleEvents[i]!;
    const turnsFromEnd = eligibleEvents.length - 1 - i;
    const formatted = formatEventForContext(ev, turnsFromEnd);
    const est = approxTokens(formatted.length) + 8;
    if (historyEvents.length >= 6 && rawTokenSum + est > maxRawTokens) break;
    rawTokenSum += est;
    historyEvents.unshift({
      role: ev.role === "user" ? "user" : "assistant",
      content: formatted,
    });
  }

  const messages: { role: "user" | "assistant"; content: string }[] = [...historyEvents];

  const dynamicTurnBlocks = [
    opts.turnNote ? `--- PINNED TURN NOTE ---\n${opts.turnNote}` : "",
    recalledBlock ? `--- RECALLED FOR THIS MESSAGE ---\n${recalledBlock}` : "",
  ].filter(Boolean);
  const dynamicContext = dynamicTurnBlocks.join("\n\n");

  let finalUserText = opts.userMessage;
  const rwBlock = formatRightWingContext(opts.rightWingContext);
  if (rwBlock) {
    finalUserText = `${rwBlock}\n\n${finalUserText}`;
  }
  const coDesignBlock = formatFeedbackChipsForPrompt(opts.feedbackChips ?? [], opts.lockedUiElements ?? []);
  if (coDesignBlock) {
    finalUserText = `${coDesignBlock}\n\n${finalUserText}`;
  }
  if (opts.steers && opts.steers.length > 0) {
    finalUserText += `\n\n[Founder mid-turn steering notes:\n${opts.steers.map((s) => `- ${s}`).join("\n")}\n]`;
  }
  messages.push({ role: "user", content: finalUserText });

  const historyText = historyEvents
    .map((e) => `${e.role === "user" ? userSpeaker : opts.identity.name}: ${e.content}`)
    .join("\n\n");

  const cliPrompt = [
    systemPrefix,
    "=== CACHE BREAKPOINT / DYNAMIC CONVERSATION ===",
    opts.offRecord ? "(Mode: OFF-RECORD ephemeral turn — do not treat as permanent memory.)" : "",
    ...dynamicTurnBlocks,
    historyText ? `Recent conversation:\n${historyText}` : "",
    `${userSpeaker}: ${finalUserText}`,
    `\nRespond directly as ${opts.identity.name}:`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const slices: ContextSlice[] = [
    ...prefixSlices,
    { label: `Working History (${historyEvents.length} msgs)`, chars: historyText.length, approxTokens: approxTokens(historyText.length), cachedPrefix: false },
    { label: "Current Prompt", chars: finalUserText.length, approxTokens: approxTokens(finalUserText.length), cachedPrefix: false },
  ];

  return { systemPrefix, dynamicContext, cliPrompt, messages, slices };
}

export function formatRightWingContext(ctx?: RightWingContext | null): string {
  if (!ctx || !ctx.eyeSync) return "";
  const lines: string[] = [`[ACTIVE RIGHT-WING VIEW · Eye Sync ON · Surface: ${ctx.activeApp.toUpperCase()}]`];
  if (ctx.activeApp === "browser" && ctx.web) {
    if (ctx.web.private) {
      lines.push("- Shared Browser tab is protected by Private Tab Shield (URL and content hidden).");
    } else {
      lines.push(`- Active URL: ${ctx.web.url}`);
      if (ctx.web.title) lines.push(`- Page Title: ${ctx.web.title}`);
      lines.push(`- Open Tabs: ${ctx.web.tabCount}`);
    }
  } else if (ctx.activeApp === "studio" && ctx.studio) {
    lines.push(`- Active File: ~/neev/files/${ctx.studio.path} (${ctx.studio.ext || "text"})`);
    if (ctx.studio.page) {
      lines.push(`- PDF Page: ${ctx.studio.page}${ctx.studio.totalPages ? ` / ${ctx.studio.totalPages}` : ""}`);
    }
    if (ctx.studio.selectedRows && ctx.studio.selectedRows.length > 0) {
      lines.push(`- Selected Spreadsheet Rows: ${ctx.studio.selectedRows.join(", ")}`);
    }
    if (ctx.studio.selectionSnippet) {
      lines.push(`- Highlighted Snippet: ${ctx.studio.selectionSnippet.slice(0, 400)}`);
    }
  } else if (ctx.activeApp === "apps" && ctx.apps) {
    lines.push(`- Active Custom App: ${ctx.apps.name} (id: ${ctx.apps.appId})`);
    if (ctx.apps.stateSummary) lines.push(`- Current App State: ${ctx.apps.stateSummary.slice(0, 400)}`);
  }
  if (ctx.pins && ctx.pins.length > 0) {
    lines.push("- Founder Spatial Pins:");
    for (const p of ctx.pins.slice(0, 8)) {
      const loc =
        p.kind === "box"
          ? `box(${Math.round(p.x * 100)}%,${Math.round(p.y * 100)}% ${Math.round((p.w ?? 0) * 100)}%x${Math.round((p.h ?? 0) * 100)}%)`
          : `point(${Math.round(p.x * 100)}%,${Math.round(p.y * 100)}%)`;
      const extra = [
        p.page ? `page ${p.page}` : "",
        p.elementSelector ? `el=${p.elementSelector}` : "",
        p.elementText ? `"${p.elementText.slice(0, 60)}"` : "",
        p.note ? `note="${p.note}"` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      lines.push(`  #${p.index} ${loc}${extra ? ` · ${extra}` : ""}`);
    }
  }
  return lines.length > 1 ? lines.join("\n") : "";
}
