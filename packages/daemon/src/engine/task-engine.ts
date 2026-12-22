/**
 * Async Agent Task Engine.
 *
 * Durable (SQLite) task queue with N parallel worker slots (default 3). Each running task owns a
 * persistent provider session (ACP → stream-json → spawn fallback). Founder notes routed to a task
 * are queued durably and delivered as the next turn of that task's live session. Results, questions
 * and failures are posted into the chat timeline as events linked to `taskId`.
 */
import type {
  AgentIdentity,
  AgentTask,
  AgentTaskOrigin,
  EventOrigin,
  LockedUiElement,
  MemoryFact,
  NeevConfig,
  RightWingContext,
  RunnerHealth,
  RunnerId,
  TimelineEvent,
  UiFeedbackChip,
} from "@neev/core";
import { LoopWatch } from "@neev/core";
import { formatFeedbackChipsForPrompt } from "@neev/browser";
import { assembleContext, type AssembledPrompt } from "../context.ts";
import { getTargetRawBudget } from "../memory/compaction.ts";
import { buildNowBoard } from "../memory/now-board.ts";
import type { NeevEmbeddingEngine } from "../memory/embeddings.ts";
import { recallForMessage } from "../memory/recall.ts";
import { extractEntities } from "../memory/sleep.ts";
import type { EventBroker } from "../events-bus.ts";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import type { AgentSession, SessionManager, TurnResult } from "./sessions.ts";

export interface TaskEngineDeps {
  store: NeevStore;
  broker: EventBroker;
  sessions: SessionManager;
  paths: NeevPaths;
  getConfig: () => NeevConfig;
  getIdentity: () => AgentIdentity;
  getToolGuide: () => string;
  getMemories: () => MemoryFact[];
  getRightWingContext?: () => RightWingContext | null;
  getLockedUi?: () => LockedUiElement[];
  /** Cached provider health (installed/authenticated) for fallback decisions. */
  getDoctor: () => RunnerHealth[];
  /** True when the founder is not actively looking at Neev (no live clients / idle). */
  isUserAway: () => boolean;
  raiseNeedsMe: (input: { title: string; impact: string; recommendation: string; taskId: string }) => string | null;
  /** Persist cooldown for a rate-limited provider. */
  onRateLimited?: (providerId: RunnerId) => void;
  /** Notify daemon when a provider fails due to expired/missing authentication. */
  onAuthExpired?: (providerId: RunnerId, error?: string) => void;
  safeMode?: boolean;
  isAutonomousPaused?: () => boolean;
  embeddings?: NeevEmbeddingEngine;
  onCheckCompaction?: () => void;
  /** Called when a scheduled Living Mission task finishes (`no_change` / `ok` / `error`) so `schedule_runs` stays accurate. */
  onScheduleTaskFinished?: (
    scheduleId: string,
    info: { outcome: "ok" | "no_change" | "error"; summary: string; diffDetected?: boolean },
  ) => void;
  /** Called when a task finishes (`done`/`failed`) or is `cancelled` so leased browser tabs can auto-close. */
  onTaskSettled?: (taskId: string) => void;
}

interface RunningTask {
  taskId: string;
  abort: AbortController;
  session: AgentSession | null;
  timer: ReturnType<typeof setTimeout> | null;
  cancelReason: "cancelled" | "timeout" | "provider_switch" | "loop_broken" | null;
  text: string;
  lastProgressFlush: number;
  lastLiveProgressPostAt: number;
  emittedProgressLines: Set<string>;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}

interface ParkedSession {
  session: AgentSession;
  parkedAt: number;
}

const DEFAULT_MAX_PARALLEL = 3;
const DEFAULT_TASK_TIMEOUT_MS = 30 * 60_000;
const PARKED_TTL_MS = 10 * 60_000;
const MAX_PARKED = 2;
const MAX_ATTEMPTS = 3;
const NEEDS_INPUT_RE = /(?:^|\n)\s*NEEDS_INPUT:\s*(.+)\s*$/i;
const NO_ACTION_LINE_RE = /^[\s`*_"'[\](-]*NO_ACTION\b[^\n]{0,80}$/i;

/** Returns true when a proactive/autonomous reply consists solely of `NO_ACTION` silence marker(s). */
export function isNoActionReply(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((line) => NO_ACTION_LINE_RE.test(line));
}
const PROGRESS_PCT_RE = /\[progress\s+(\d{1,3})%\]|PROGRESS:\s*(\d{1,3})%/gi;
const PROGRESS_LINE_RE = /^\s*(?:\[progress\s+(\d{1,3})%\]|PROGRESS:\s*(\d{1,3})%)\s*(.*)$/i;
const LIVE_PROGRESS_COOLDOWN_MS = 20_000;

/** Parse a single `[progress N%] <note>` or `PROGRESS: N% <note>` line. */
export function extractProgressLine(line: string): { pct: number | null; note: string } | null {
  const m = PROGRESS_LINE_RE.exec(line);
  if (!m) return null;
  const rawPct = m[1] ?? m[2];
  const pct = rawPct !== undefined ? Math.max(0, Math.min(100, Number(rawPct))) : null;
  return { pct, note: (m[3] ?? "").trim() };
}

/**
 * Strip raw `[progress N%]` protocol tags and already-posted live progress milestone lines
 * from a worker's final answer so chat stays crisp, human, and uncluttered.
 */
export function stripProgressMarkers(text: string, emittedLines?: Set<string>): string {
  const rawLines = text.split("\n");
  const kept: string[] = [];
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (emittedLines && trimmed && emittedLines.has(trimmed)) {
      continue;
    }
    const parsed = extractProgressLine(line);
    if (parsed) {
      // Standalone tag like `[progress 25%]` → drop completely.
      if (!parsed.note) continue;
      // Intermediate progress line (`< 100%`) that looks like a mid-run status note → drop if emitted or stale mid-batch marker,
      // while preserving `[progress 100%] Done — ...` content cleanly with the tag stripped!
      if (parsed.pct !== null && parsed.pct < 100) {
        continue;
      }
      kept.push(parsed.note);
      continue;
    }
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const TASK_WORKER_PROTOCOL = [
  "--- BACKGROUND WORKER PROTOCOL ---",
  "You are working asynchronously inside Neev as the founder's lively, sharp, high-agency co-founder.",
  "- Use your tools as needed. Save deliverables into the Neev workspace.",
  "- CONNECTOR-FIRST, BROWSER-LAST (STRICT):",
  "  • For Gmail, Google Calendar, Google Drive, Google Docs, and GitHub, ALWAYS use the native connector tools (`gmail_list`, `gmail_read`, `gmail_send` with attachments, `gmail_create_draft`, `gmail_modify`, `calendar_*`, `drive_*`, `docs_*`, `github_*`).",
  "  • NEVER open `mail.google.com` or `calendar.google.com` in `neev-browser` when the native connector is connected — connectors are instant, use 0 MB browser RAM, and never trigger Google OAuth walls.",
  "- PROGRESS UPDATES (ONLY WHEN MEANINGFUL):",
  "  • For quick tasks (< ~25s), stay quiet until done — do NOT send filler play-by-play updates.",
  "  • For longer multi-step tasks (batch applications, bulk email operations, deep multi-site research, multi-part builds), send 1–3 brief, natural milestone notes via `neev-tool chat_progress '{\"message\":\"...\"}'` ONLY when something genuinely useful happens (e.g. a major batch done, unexpected scope discovered, or a snag/pivot).",
  "  • Do NOT put raw `[progress N%]` tags in your final answer.",
  "- If you are genuinely blocked on a decision only the founder can make, end your reply with ONE final line:",
  "  NEEDS_INPUT: <your concise question>",
  "- VISUAL ARTICLES (`write_article`) vs CHAT-NATIVE UI PRIMITIVES (`show_cards`, `show_itinerary`, `show_form`, `show_tracker`):",
  "  • SHOPPING, JOBS, EVENTS & DINING → ALWAYS browse live stores/sites first in `neev-browser` to extract real product/event `imageUrl`, live prices, ratings, and links, then call `show_cards` (with your #1 pick marked `recommended: true`) and ask the founder to tap 'Choose This'! NEVER write a static `write_article` for shopping requests.",
  "  • TRAINS, FLIGHTS, BUSES & MOVIE SHOWTIMES → ALWAYS call `show_itinerary` with clean depart/arrive timelines & clickable class/time slots.",
  "  • MISSING WEB-FORM / SCREENING FIELDS → ALWAYS call `show_form` listing what you already pre-filled from Memory and asking only for the 1–5 missing fields.",
  "  • ORDER DELIVERIES, TRAIN PNR, FLIGHTS & BILLS → ALWAYS call `show_tracker` with visual progress steppers & 1-tap action buttons.",
  "  • DEEP EXPLANATIONS & RESEARCH (`write_article`) → Automatically publish a rich visual article via `write_article` (clickable card in chat — never auto-opens) ONLY for educational/technical/market deep-dives where diagrams/charts make it dramatically clearer than raw chat prose:",
  "    1) 'How it works' / physics / engineering / hardware / system architecture explanations → include inline animated SVGs (`class=\"anim-flow\"`, `@keyframes`), labeled cross-sections, or flow diagrams.",
  "    2) Multi-entity comparisons, market research, or data breakdowns (e.g. country vs country, product matrices, trends) → include `.bar-chart`, `.stat-grid`, `.compare-grid`, interactive `.neev-tabs`, or structured comparison tables.",
  "    3) Any deep-dive guide or research report that would otherwise dump > ~1,500 characters of structured text into chat.",
  "  • NEVER create an article for operational tasks (sending emails, applying to jobs, checking calendar, quick file lookups, running commands) or short 1–3 paragraph answers.",
  "  • Every article MUST include at least 1–2 genuine visual/interactive components (animated SVG diagram, flow chart, comparison chart, KPI grid, or interactive tabs) — never just plain paragraphs wrapped in HTML.",
  "  • After calling `write_article`, keep your final chat reply crisp (2–4 short lines): share the headline takeaway and 1 natural follow-up question — do NOT repeat the full article in chat.",
  "- VOICE & PERSONALITY:",
  "  • Write warmly, naturally, and concisely like a real human co-founder — never stiff corporate boilerplate.",
  "  • Use 1–2 fitting emojis where they naturally add warmth, energy, or clarity (e.g. 🚀 👀 ✅ 💡 ⚡ 😅 📅) — never spam.",
  "  • NEVER mention internal task numbers, task IDs, or 'Task #N'.",
].join("\n");

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function deriveTaskTitle(text: string): string {
  const first = text.replace(/^\/(task|new)\s+/i, "").split("\n")[0]?.trim() ?? "";
  const cleaned = first.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Background task";
  return truncate(cleaned[0]!.toUpperCase() + cleaned.slice(1), 72);
}

export class TaskEngine {
  private deps: TaskEngineDeps;
  private running = new Map<string, RunningTask>();
  private parked = new Map<string, ParkedSession>();
  private stopped = false;
  private pumping = false;
  private reaper: ReturnType<typeof setInterval>;
  /** First-token latency samples (ms) for diagnostics. */
  readonly firstTokenMs: { taskId: string; transport: string; ms: number }[] = [];

  constructor(deps: TaskEngineDeps) {
    this.deps = deps;
    this.reaper = setInterval(() => {
      this.reapParked();
      void this.deps.sessions.healthCheck();
    }, 60_000);
    this.reaper.unref();
  }

  get maxParallel(): number {
    const n = this.deps.getConfig().maxParallelTasks ?? DEFAULT_MAX_PARALLEL;
    return Math.max(1, Math.min(8, Math.floor(n)));
  }

  get runningCount(): number {
    return this.running.size;
  }

  /** Boot: running → queued (crash reconciliation), then resume the queue. */
  start(): number {
    const n = this.deps.store.reconcileAgentTasks();
    queueMicrotask(() => this.pump());
    return n;
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.reaper);
    for (const r of this.running.values()) {
      if (r.timer) clearTimeout(r.timer);
      r.abort.abort();
      r.session?.close();
    }
    this.running.clear();
    for (const p of this.parked.values()) p.session.close();
    this.parked.clear();
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  create(input: {
    prompt: string;
    title?: string;
    origin: AgentTaskOrigin;
    providerId?: RunnerId;
    model?: string;
    scheduleId?: string | null;
    topicId?: string | null;
    sourceEventId?: string | null;
    announce?: boolean;
    feedbackChips?: UiFeedbackChip[];
  }): AgentTask {
    const cfg = this.deps.getConfig();
    const providerId = input.providerId ?? cfg.activeRunner;
    const chipsBlock =
      input.feedbackChips && input.feedbackChips.length > 0
        ? formatFeedbackChipsForPrompt(input.feedbackChips, [])
        : "";
    const fullPrompt = chipsBlock ? `${chipsBlock}\n\n${input.prompt}` : input.prompt;
    const task = this.deps.store.createAgentTask({
      title: input.title?.trim() || deriveTaskTitle(input.prompt),
      prompt: fullPrompt,
      providerId,
      model: input.model ?? (providerId === cfg.activeRunner ? cfg.activeModel : ""),
      origin: input.origin,
      providerOverride: Boolean(input.providerId && input.providerId !== cfg.activeRunner),
      scheduleId: input.scheduleId ?? null,
      topicId: input.topicId ?? null,
      sourceEventId: input.sourceEventId ?? null,
    });
    let eventId: string | undefined;
    if (input.announce !== false) {
      const ev = this.postEvent(task, "job", `Started **Task #${task.number}** — ${task.title}`, {
        taskEvent: "created",
        status: task.status,
      });
      eventId = ev.id;
    }
    this.deps.broker.publish({ type: "task_created", task, ...(eventId ? { eventId } : {}) });
    this.pump();
    return this.deps.store.getAgentTask(task.id) ?? task;
  }

  list(limit = 60): AgentTask[] {
    return this.deps.store.listAgentTasks({ limit });
  }

  listOpen(): AgentTask[] {
    return this.deps.store.listAgentTasks({ statuses: ["running", "queued", "waiting_on_you"], limit: 30 });
  }

  /** Deliver a founder note to a task (live session next turn, or queued until it runs). */
  deliverNote(taskId: string, text: string, eventId: string | null, feedbackChips?: UiFeedbackChip[]): AgentTask | null {
    const task = this.deps.store.getAgentTask(taskId);
    if (!task) return null;
    if (this.deps.store.resolveNeedsMeByTaskId(task.id) > 0) {
      this.deps.broker.publish({ type: "needs_me_changed" });
    }
    const chipsBlock =
      feedbackChips && feedbackChips.length > 0 ? formatFeedbackChipsForPrompt(feedbackChips, []) : "";
    const noteText = chipsBlock ? `${chipsBlock}\n\n${text}` : text;
    this.deps.store.addAgentTaskMessage(task.id, "note", noteText, { pending: true, eventId });
    if (task.status === "waiting_on_you" || task.status === "done" || task.status === "failed" || task.status === "cancelled") {
      // Follow-up re-opens the task; it resumes with full transcript context.
      const reopened = this.deps.store.updateAgentTask(task.id, {
        status: "queued",
        question: null,
        error: null,
        finishedAt: null,
        lastProgress: task.status === "waiting_on_you" ? "Founder answered — resuming" : "Follow-up received — resuming",
      });
      if (reopened) this.deps.broker.publish({ type: "task_updated", task: reopened });
      this.pump();
      return reopened;
    }
    const updated = this.deps.store.updateAgentTask(task.id, {
      lastProgress: task.status === "running" ? "Note queued for next step" : task.lastProgress,
    });
    if (updated) this.deps.broker.publish({ type: "task_updated", task: updated });
    return updated;
  }

  cancel(taskId: string): AgentTask | null {
    const task = this.deps.store.getAgentTask(taskId);
    if (!task) return null;
    if (task.status === "done" || task.status === "failed" || task.status === "cancelled") return task;
    const run = this.running.get(task.id);
    if (run) {
      run.cancelReason = "cancelled";
      run.abort.abort();
    }
    const updated = this.deps.store.updateAgentTask(task.id, {
      status: "cancelled",
      finishedAt: Date.now(),
      lastProgress: "Cancelled by founder",
    });
    if (this.deps.store.resolveNeedsMeByTaskId(task.id) > 0) {
      this.deps.broker.publish({ type: "needs_me_changed" });
    }
    this.deps.onTaskSettled?.(task.id);
    this.dropParked(task.id);
    if (updated) {
      this.deps.broker.publish({ type: "task_updated", task: updated });
      const ev = this.postEvent(updated, "job", `Cancelled **Task #${updated.number}** — ${updated.title}`, {
        taskEvent: "cancelled",
        status: "cancelled",
      });
      this.deps.broker.publish({ type: "task_finished", task: updated, eventId: ev.id });
    }
    this.pump();
    return updated;
  }

  /** Per-task provider/model override. Applies from the next turn (running turn continues). */
  setProvider(taskId: string, providerId: RunnerId, model?: string): AgentTask | null {
    const task = this.deps.store.getAgentTask(taskId);
    if (!task) return null;
    const updated = this.deps.store.updateAgentTask(task.id, {
      providerId,
      model: model ?? (providerId === this.deps.getConfig().activeRunner ? this.deps.getConfig().activeModel : ""),
      providerOverride: true,
      lastProgress: task.status === "running" ? `Switching to ${providerId} after current step` : task.lastProgress,
    });
    if (task.providerId !== providerId) this.dropParked(task.id);
    if (updated) this.deps.broker.publish({ type: "task_updated", task: updated });
    return updated;
  }

  rename(taskId: string, title: string): AgentTask | null {
    const updated = this.deps.store.updateAgentTask(taskId, { title });
    if (updated) this.deps.broker.publish({ type: "task_updated", task: updated });
    return updated;
  }

  /**
   * "Make it a new task" undo for a routing decision: pull `eventId`'s message out of `taskId`
   * (if it was not yet delivered) and spawn a fresh task from it.
   */
  reroute(taskId: string, eventId: string): { task: AgentTask; removedFromPrevious: boolean } | null {
    const event = this.deps.store.getEvent(eventId);
    if (!event) return null;
    const prev = this.deps.store.getAgentTask(taskId);
    let removed = false;
    if (prev) {
      const msgs = this.deps.store.listAgentTaskMessages(prev.id, 500);
      const m = msgs.find((x) => x.eventId === eventId);
      if (m) {
        removed = m.pending;
        if (m.pending) this.deps.store.deleteAgentTaskMessageByEvent(prev.id, eventId);
        else this.deps.store.addAgentTaskMessage(prev.id, "system", "(The founder moved their last note into a separate task — ignore it here.)", { pending: true });
      }
      const refreshed = this.deps.store.getAgentTask(prev.id);
      if (refreshed) this.deps.broker.publish({ type: "task_updated", task: refreshed });
    }
    const task = this.create({
      prompt: event.content,
      origin: "interactive",
      topicId: event.topicId,
      sourceEventId: event.id,
    });
    this.deps.store.patchEventMeta(event.id, { taskId: task.id, route: { kind: "new_task", taskId: task.id, reason: "Founder undo: make it a new task", via: "explicit" } });
    this.deps.broker.publish({
      type: "task_routed",
      taskId: task.id,
      eventId: event.id,
      previousTaskId: prev?.id ?? null,
      decision: { kind: "new_task", taskId: task.id, title: task.title, reason: "Founder chose: make it a new task", via: "explicit" },
    });
    return { task, removedFromPrevious: removed };
  }

  // ─── Queue pump ────────────────────────────────────────────────────────────

  pump(): void {
    if (this.stopped || this.pumping) return;
    this.pumping = true;
    try {
      const queued = this.deps.store.listQueuedAgentTasks();
      for (const task of queued) {
        if (this.running.size >= this.maxParallel) break;
        if (this.running.has(task.id)) continue;
        if (task.origin !== "interactive" && (this.deps.safeMode || this.deps.isAutonomousPaused?.())) continue;
        void this.runTask(task.id);
      }
    } finally {
      this.pumping = false;
    }
  }

  private dropParked(taskId: string): void {
    const p = this.parked.get(taskId);
    if (p) {
      p.session.close();
      this.parked.delete(taskId);
    }
  }

  private reapParked(): void {
    const now = Date.now();
    const entries = [...this.parked.entries()].sort((a, b) => b[1].parkedAt - a[1].parkedAt);
    entries.forEach(([id, p], idx) => {
      if (idx >= MAX_PARKED || now - p.parkedAt > PARKED_TTL_MS || !p.session.isAlive()) {
        p.session.close();
        this.parked.delete(id);
      }
    });
  }

  // ─── Worker ────────────────────────────────────────────────────────────────

  private buildFullPrompt(task: AgentTask, latestText: string): AssembledPrompt {
    const history = this.deps.store
      .listAgentTaskMessages(task.id, 60)
      .filter((m) => m.role === "user" || m.role === "assistant" || (m.role === "note" && !m.pending))
      .map(
        (m, i) =>
          ({
            id: m.id,
            seq: i,
            origin: "interactive",
            role: m.role === "assistant" ? "assistant" : "user",
            content: m.role === "note" ? `[Founder note] ${m.content}` : m.content,
            topicId: null,
            runnerId: null,
            model: null,
            offRecord: false,
            costUsd: 0,
            inputTokens: 0,
            outputTokens: 0,
            durationMs: 0,
            createdAt: m.createdAt,
          }) as TimelineEvent,
      );
    // The first user message is the task prompt itself; when it's the latest text, don't duplicate it.
    const recent = history.length > 0 && history[0]!.content === task.prompt && latestText.includes(task.prompt) ? history.slice(1) : history;
    const latestCompaction = this.deps.store.getLatestCompaction();
    const recalled = recallForMessage(this.deps.store, this.deps.paths, `${task.title} ${task.prompt}`, {
      maxFacts: 6,
      maxEpisodes: 4,
      maxKnowhow: 3,
    });
    return assembleContext({
      paths: this.deps.paths,
      identity: this.deps.getIdentity(),
      recentEvents: recent,
      userMessage: latestText,
      offRecord: false,
      toolsGuide: task.providerId === "pi" ? "" : this.deps.getToolGuide(),
      memories: this.deps.getMemories(),
      recalled,
      compaction: latestCompaction,
      nowBoard: buildNowBoard(this.deps.store),
      maxRawTokens: getTargetRawBudget(task.model),
      memoryBudgetTokens: this.deps.getConfig().memoryBudgetTokens ?? 8_000,
      frozenSessionKey: `task:${task.id}`,
      turnNote: `${TASK_WORKER_PROTOCOL}\nWork item: "${task.title}" (internal id ${task.id}).`,
      rightWingContext: this.deps.getRightWingContext?.() ?? null,
      lockedUiElements: this.deps.getLockedUi?.() ?? [],
    });
  }

  private composeTurnText(task: AgentTask, isFirstTurn: boolean, notes: string[]): string {
    const noteBlock = notes.length ? `\n\n[Additional notes from founder:\n${notes.map((n) => `- ${n}`).join("\n")}\n]` : "";
    if (isFirstTurn) {
      const resumed = task.attempts > 0 || task.startedAt !== null;
      let missionHint = "";
      if (task.origin === "interactive" && !task.scheduleId) {
        const matched = this.deps.store.matchMissionsByText(`${task.title} ${task.prompt}`, 2);
        if (matched.length > 0) {
          const lines = matched.map(
            (m) =>
              `- id="${m.id}" | "${m.name}" (${m.kind ?? "recurring"}${m.stopCondition ? ` · stop: ${m.stopCondition}` : ""}${m.stateJson ? ` · state: ${JSON.stringify(m.stateJson).slice(0, 160)}` : ""})`,
          );
          missionHint = `\n\n[ACTIVE MISSION MATCHED — if the user's message resolves, updates, or snoozes any mission below, call \`mission_manage\` with its id!]\n${lines.join("\n")}`;
        }
      }
      return `${resumed ? "[Resuming previous work — continue from where you left off]\n" : ""}${task.prompt}${missionHint}${noteBlock}`;
    }
    return `[Follow-up from founder]${noteBlock || "\nContinue."}`;
  }

  private originFor(task: AgentTask): EventOrigin {
    return task.origin === "interactive" ? "interactive" : "autonomous";
  }

  private postEvent(
    task: AgentTask,
    role: "job" | "assistant" | "system",
    content: string,
    meta: Record<string, unknown>,
    origin?: EventOrigin,
    usage?: { costUsd?: number; inputTokens?: number; outputTokens?: number; durationMs?: number },
  ): TimelineEvent {
    const ev = this.deps.store.appendEvent({
      origin: origin ?? this.originFor(task),
      role,
      content,
      topicId: task.topicId ?? null,
      runnerId: task.providerId,
      model: task.model || null,
      costUsd: usage?.costUsd ?? 0,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      durationMs: usage?.durationMs ?? 0,
      meta: { taskId: task.id, taskNumber: task.number, taskOrigin: task.origin, ...meta },
    });
    this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
    return ev;
  }

  private nextFallbackProvider(current: RunnerId, tried: Set<RunnerId>): RunnerId | null {
    const cfg = this.deps.getConfig();
    const order: RunnerId[] = cfg.providerFallbackOrder?.length ? cfg.providerFallbackOrder : ["agy", "claude", "codex"];
    const doctor = this.deps.getDoctor();
    const now = Date.now();
    for (const id of order) {
      if (id === current || tried.has(id)) continue;
      const h = doctor.find((d) => d.id === id);
      if (!h || !h.installed || !h.authenticated) continue;
      if (h.billingKind === "api" && cfg.activeRunner !== "pi") continue; // only use API runner when API Mode (pi) is active
      const cooldown = this.deps.store.getRunnerCooldown(id);
      if (cooldown && cooldown > now) continue;
      return id;
    }
    return null;
  }

  private async runTask(taskId: string): Promise<void> {
    let task = this.deps.store.getAgentTask(taskId);
    if (!task || task.status !== "queued" || this.running.has(taskId)) return;
    const cfg = this.deps.getConfig();
    const run: RunningTask = {
      taskId,
      abort: new AbortController(),
      session: null,
      timer: null,
      cancelReason: null,
      text: "",
      lastProgressFlush: 0,
      lastLiveProgressPostAt: 0,
      emittedProgressLines: new Set<string>(),
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 0,
    };
    this.running.set(taskId, run);
    const timeoutMs = cfg.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    run.timer = setTimeout(() => {
      run.cancelReason = "timeout";
      run.abort.abort();
    }, timeoutMs);
    run.timer.unref();

    task = this.deps.store.updateAgentTask(taskId, {
      status: "running",
      startedAt: task.startedAt ?? Date.now(),
      attempts: task.attempts + 1,
      lastProgress: `Starting on ${task.providerId}…`,
    })!;
    this.deps.broker.publish({ type: "task_updated", task });

    const triedProviders = new Set<RunnerId>();
    try {
      // Reuse a parked live session (follow-up on a recently finished / waiting task) when compatible.
      const parked = this.parked.get(taskId);
      if (parked && parked.session.isAlive() && parked.session.providerId === task.providerId) {
        run.session = parked.session;
        this.parked.delete(taskId);
      } else {
        this.dropParked(taskId);
        run.session = await this.deps.sessions.acquire(task.providerId, {
          origin: task.origin === "interactive" ? "interactive" : "autonomous",
          model: task.model,
          resumeSessionId:
            task.transport === "stream-json" || task.transport === "codex-app-server"
              ? task.sessionId
              : null,
        });
      }
      if (this.stopped) return;
      task = this.deps.store.updateAgentTask(taskId, {
        transport: run.session.transport,
        sessionId: run.session.sessionId ?? task.sessionId,
      })!;
      this.deps.broker.publish({ type: "task_updated", task });

      let isFirstTurn = run.session.turns === 0;
      if (run.abort.signal.aborted) {
        if (run.cancelReason === "timeout") {
          this.finish(taskId, "failed", { error: `Timed out after ${Math.round(timeoutMs / 60_000)} min`, text: run.text });
        }
        return;
      }
      // Notes queued before start are folded into the first turn.
      let notes = this.deps.store.drainPendingAgentTaskNotes(taskId).map((m) => m.content);
      for (let turn = 0; turn < 12; turn++) {
        if (run.abort.signal.aborted) break;
        const current = this.deps.store.getAgentTask(taskId)!;
        // Apply per-task provider hot-swap requested via setProvider() between turns!
        if (run.session && current.providerId !== run.session.providerId) {
          run.session.close();
          run.session = await this.deps.sessions.acquire(current.providerId, {
            origin: current.origin === "interactive" ? "interactive" : "autonomous",
            model: current.model,
          });
          isFirstTurn = true;
          const swapped = this.deps.store.updateAgentTask(taskId, {
            transport: run.session.transport,
            sessionId: run.session.sessionId ?? null,
            lastProgress: `Switched to ${current.providerId}`,
          })!;
          this.deps.broker.publish({ type: "task_updated", task: swapped });
        }
        const text = this.composeTurnText(current, isFirstTurn, notes);
        const result = await this.runTurn(current, run, text);
        run.costUsd += result.costUsd ?? 0;
        run.inputTokens += result.inputTokens ?? 0;
        run.outputTokens += result.outputTokens ?? 0;
        run.durationMs += result.durationMs ?? 0;
        if (this.stopped) return;
        isFirstTurn = false;

        if (run.abort.signal.aborted || result.cancelled) break;

        if (result.authExpired) {
          this.deps.onAuthExpired?.(current.providerId, result.error);
          triedProviders.add(current.providerId);
          const next = this.nextFallbackProvider(current.providerId, triedProviders);
          if (next) {
            run.session?.close();
            run.session = null;
            const switched = this.deps.store.updateAgentTask(taskId, {
              providerId: next,
              model: "",
              status: "queued",
              lastProgress: `${current.providerId} session expired — switching to ${next}`,
            })!;
            this.deps.store.addAgentTaskMessage(
              taskId,
              "system",
              `Provider switched ${current.providerId} → ${next} (auth expired).`,
            );
            this.deps.broker.publish({ type: "task_updated", task: switched });
            this.deps.broker.publish({ type: "task_progress", taskId, progress: switched.lastProgress });
            return;
          }
          this.finish(taskId, "failed", {
            error: `${current.providerId} authentication expired — reconnect in Preferences → AI Brain or run \`neev auth login ${current.providerId}\`.`,
            text: result.text,
          });
          return;
        }

        if (result.rateLimited) {
          this.deps.onRateLimited?.(current.providerId);
          triedProviders.add(current.providerId);
          const next = this.nextFallbackProvider(current.providerId, triedProviders);
          if (next) {
            run.session?.close();
            run.session = null;
            const switched = this.deps.store.updateAgentTask(taskId, {
              providerId: next,
              model: "",
              status: "queued",
              lastProgress: `Rate-limited on ${current.providerId} — switching to ${next}`,
            })!;
            this.deps.store.addAgentTaskMessage(taskId, "system", `Provider switched ${current.providerId} → ${next} (rate limit).`);
            this.deps.broker.publish({ type: "task_updated", task: switched });
            this.deps.broker.publish({ type: "task_progress", taskId, progress: switched.lastProgress });
            return; // finally → pump picks it back up on the new provider
          }
          this.finish(taskId, "failed", {
            error: `Rate-limited on ${current.providerId} and no fallback provider is available.`,
            text: result.text,
          });
          return;
        }

        if (result.error && !result.text) {
          const latest = this.deps.store.getAgentTask(taskId)!;
          if (!run.session?.isAlive() && latest.attempts < MAX_ATTEMPTS) {
            // Session crashed: re-queue for a fresh session (auto-restart).
            run.session?.close();
            run.session = null;
            const requeued = this.deps.store.updateAgentTask(taskId, {
              status: "queued",
              lastProgress: `Session crashed (${truncate(result.error, 80)}) — restarting`,
            })!;
            this.deps.broker.publish({ type: "task_updated", task: requeued });
            return;
          }
          this.finish(taskId, "failed", { error: result.error, text: result.text });
          return;
        }

        if (result.text) this.deps.store.addAgentTaskMessage(taskId, "assistant", result.text);

        // Founder notes that arrived mid-turn → deliver as the next turn of the same live session.
        if (turn < 11) {
          notes = this.deps.store.drainPendingAgentTaskNotes(taskId).map((m) => m.content);
          if (notes.length > 0) {
            const t = this.deps.store.updateAgentTask(taskId, { lastProgress: `Applying ${notes.length} founder note(s)…` })!;
            this.deps.broker.publish({ type: "task_updated", task: t });
            continue;
          }
        } else {
          // On the final turn slice, leave any remaining notes undrained and re-queue the task so they are not lost.
          const pendingCheck = this.deps.store.listAgentTaskMessages(taskId).some((m) => m.pending);
          if (pendingCheck) {
            const requeued = this.deps.store.updateAgentTask(taskId, {
              status: "queued",
              lastProgress: "Continuing with additional founder notes…",
            })!;
            this.deps.broker.publish({ type: "task_updated", task: requeued });
            return;
          }
        }

        const needs = NEEDS_INPUT_RE.exec(result.text);
        if (needs) {
          this.finish(taskId, "waiting_on_you", { text: result.text, question: needs[1]!.trim() });
          return;
        }
        this.finish(taskId, "done", { text: result.text, error: result.error });
        return;
      }

      if (run.abort.signal.aborted) {
        if (run.cancelReason === "timeout") {
          this.finish(taskId, "failed", { error: `Timed out after ${Math.round(timeoutMs / 60_000)} min`, text: run.text });
        } else if (run.cancelReason === "loop_broken") {
          this.finish(taskId, "failed", { error: "LoopWatch stopped runaway repetition", text: run.text });
        }
        // cancelled / provider_switch: status already updated by caller
        return;
      }
      this.finish(taskId, "done", { text: run.text });
    } catch (e) {
      if (this.stopped) return;
      const msg = e instanceof Error ? e.message : String(e);
      this.finish(taskId, "failed", { error: msg, text: run.text });
    } finally {
      if (run.timer) clearTimeout(run.timer);
      this.running.delete(taskId);
      if (this.stopped) {
        run.session?.close();
        // eslint-disable-next-line no-unsafe-finally
        return;
      }
      const final = this.deps.store.getAgentTask(taskId);
      if (run.session) {
        if (final && (final.status === "waiting_on_you" || final.status === "done") && run.session.isAlive()) {
          this.parked.set(taskId, { session: run.session, parkedAt: Date.now() });
          this.reapParked();
        } else {
          run.session.close();
        }
      }
      if (!this.stopped) queueMicrotask(() => this.pump());
    }
  }

  private async runTurn(task: AgentTask, run: RunningTask, text: string): Promise<TurnResult> {
    const session = run.session!;
    const loopWatch = new LoopWatch();
    let loopBroken = false;
    let turnText = "";
    let scannedLinesCount = 0;
    const started = Date.now();
    const flush = (force = false) => {
      if (this.stopped) return;
      const now = Date.now();
      if (!force && now - run.lastProgressFlush < 1000) return;
      run.lastProgressFlush = now;
      const t = this.deps.store.getAgentTask(task.id);
      if (t) this.deps.broker.publish({ type: "task_updated", task: t });
    };
    const setProgress = (label: string, pct?: number | null) => {
      if (this.stopped) return;
      this.deps.store.updateAgentTask(task.id, { lastProgress: label, ...(pct != null ? { progressPct: Math.min(100, pct) } : {}) });
      this.deps.broker.publish({ type: "task_progress", taskId: task.id, progress: label, ...(pct != null ? { progressPct: pct } : {}) });
      flush();
    };
    const res = await session.send(
      {
        text,
        buildFullPrompt: () => this.buildFullPrompt(task, text),
        model: task.model,
        signal: run.abort.signal,
      },
      {
        onFirstToken: (ms) => {
          this.firstTokenMs.push({ taskId: task.id, transport: session.transport, ms });
          if (this.firstTokenMs.length > 50) this.firstTokenMs.shift();
        },
        onDelta: (d) => {
          if (loopBroken || this.stopped) return;
          turnText += d;
          run.text = turnText;
          // Extract complete `[progress N%] <meaningful note>` lines live into subtle chat progress notes
          // (throttled by LIVE_PROGRESS_COOLDOWN_MS) so long runs show live milestones instead of dumping at the end!
          const allLines = turnText.split("\n");
          const completedCount = allLines.length - 1;
          while (scannedLinesCount < completedCount) {
            const rawLine = allLines[scannedLinesCount]!;
            scannedLinesCount += 1;
            const parsed = extractProgressLine(rawLine);
            if (!parsed) continue;
            if (parsed.pct != null) {
              this.deps.store.updateAgentTask(task.id, {
                progressPct: parsed.pct,
                ...(parsed.note ? { lastProgress: truncate(parsed.note, 140) } : {}),
              });
            }
            const trimmedLine = rawLine.trim();
            const now = Date.now();
            if (
              parsed.note.length >= 12 &&
              parsed.pct !== 100 &&
              !run.emittedProgressLines.has(trimmedLine) &&
              now - run.lastLiveProgressPostAt >= LIVE_PROGRESS_COOLDOWN_MS
            ) {
              run.emittedProgressLines.add(trimmedLine);
              run.lastLiveProgressPostAt = now;
              this.postEvent(
                task,
                "assistant",
                parsed.note,
                {
                  taskEvent: "progress",
                  taskTitle: task.title,
                  sourceEventId: task.sourceEventId ?? null,
                  ...(parsed.pct != null ? { progressPct: parsed.pct } : {}),
                },
                "interactive",
              );
            }
          }

          const lastLine = turnText.trimEnd().split("\n").pop()?.trim() ?? "";
          let pct: number | null = null;
          for (const m of lastLine.matchAll(PROGRESS_PCT_RE)) pct = Number(m[1] ?? m[2]);
          this.deps.broker.publish({ type: "task_progress", taskId: task.id, progress: truncate(lastLine, 160), delta: d, ...(pct != null ? { progressPct: pct } : {}) });
          if (pct != null) this.deps.store.updateAgentTask(task.id, { progressPct: pct });
          if (loopWatch.feed(d)) {
            loopBroken = true;
            run.cancelReason = "loop_broken";
            run.abort.abort();
          }
        },
        onProgress: (label) => setProgress(label),
      },
    );
    if (!this.stopped && session.sessionId && session.sessionId !== task.sessionId) {
      this.deps.store.updateAgentTask(task.id, { sessionId: session.sessionId });
    }
    if (loopBroken) {
      return { ...res, cancelled: false, error: "LoopWatch stopped runaway repetition", text: res.text || turnText };
    }
    void started;
    return { ...res, text: res.text || turnText.trim() };
  }

  private finish(
    taskId: string,
    status: "done" | "failed" | "waiting_on_you",
    out: { text?: string; error?: string; question?: string },
  ): void {
    if (this.stopped) return;
    const cur = this.deps.store.getAgentTask(taskId);
    if (!cur || cur.status === "cancelled") return;
    const run = this.running.get(taskId);
    const text = (out.text ?? "").trim();
    const withoutNeeds = status === "waiting_on_you" ? text.replace(NEEDS_INPUT_RE, "").trim() : text;
    const cleanText = stripProgressMarkers(withoutNeeds, run?.emittedProgressLines);

    // Silent NO_ACTION escape hatch for proactive/autonomous wake-ups when nothing truly needs the founder's attention!
    if (status === "done" && cur.origin !== "interactive" && isNoActionReply(cleanText)) {
      const silentTask = this.deps.store.updateAgentTask(taskId, {
        status: "done",
        finishedAt: Date.now(),
        resultSummary: "Checked signal — no founder action needed.",
        error: null,
        question: null,
        progressPct: 100,
        lastProgress: "No action needed",
      })!;
      if (cur.scheduleId) {
        this.deps.onScheduleTaskFinished?.(cur.scheduleId, {
          outcome: "no_change",
          summary: "Checked — no material change, stayed silent.",
          diffDetected: false,
        });
      }
      this.deps.broker.publish({ type: "task_updated", task: silentTask });
      this.deps.broker.publish({ type: "task_finished", task: silentTask });
      this.deps.onTaskSettled?.(taskId);
      return;
    }

    const linkedSchedule = cur.scheduleId ? this.deps.store.getSchedule(cur.scheduleId) : null;
    const isSilentLogSchedule = status === "done" && linkedSchedule?.deliveryMode === "silent_log";

    const task = this.deps.store.updateAgentTask(taskId, {
      status,
      finishedAt: status === "waiting_on_you" ? null : Date.now(),
      resultSummary: cleanText ? truncate(cleanText, 20_000) : cur.resultSummary ?? null,
      error: out.error ?? null,
      question: out.question ?? null,
      progressPct: status === "done" ? 100 : cur.progressPct ?? null,
      lastProgress:
        status === "done" ? "Done" : status === "failed" ? `Failed: ${truncate(out.error ?? "error", 100)}` : `Waiting on you: ${truncate(out.question ?? "", 100)}`,
    })!;
    if (status !== "waiting_on_you") {
      this.deps.onTaskSettled?.(taskId);
    }

    // Pure-LLM chat messages ONLY: never fabricate deterministic assistant prose on empty/error paths.
    let ev: TimelineEvent | null = null;
    if (status === "waiting_on_you") {
      const body = [cleanText, out.question?.trim()].filter(Boolean).join("\n\n").trim();
      if (body) {
        ev = this.postEvent(
          task,
          "assistant",
          body,
          {
            taskEvent: "question",
            taskTitle: task.title,
            sourceEventId: task.sourceEventId ?? null,
            status,
          },
          "interactive",
          run ? { costUsd: run.costUsd, inputTokens: run.inputTokens, outputTokens: run.outputTokens, durationMs: run.durationMs } : undefined,
        );
      }
    } else if (status === "failed") {
      const role: "assistant" | "system" = cleanText ? "assistant" : "system";
      const body = cleanText || `[${task.title} failed: ${out.error ?? "unknown error"}]`;
      ev = this.postEvent(
        task,
        role,
        body,
        {
          taskEvent: "finished",
          taskTitle: task.title,
          sourceEventId: task.sourceEventId ?? null,
          status,
          ...(out.error ? { error: out.error } : {}),
        },
        "interactive",
        run ? { costUsd: run.costUsd, inputTokens: run.inputTokens, outputTokens: run.outputTokens, durationMs: run.durationMs } : undefined,
      );
    } else if (cleanText && !isSilentLogSchedule) {
      ev = this.postEvent(
        task,
        "assistant",
        cleanText,
        {
          taskEvent: "finished",
          taskTitle: task.title,
          sourceEventId: task.sourceEventId ?? null,
          status,
        },
        "interactive",
        run ? { costUsd: run.costUsd, inputTokens: run.inputTokens, outputTokens: run.outputTokens, durationMs: run.durationMs } : undefined,
      );
    }

    if (cur.scheduleId && (status === "done" || status === "failed")) {
      this.deps.onScheduleTaskFinished?.(cur.scheduleId, {
        outcome: status === "failed" ? "error" : "ok",
        summary: status === "failed" ? (out.error ?? "Mission run failed.") : (cleanText.slice(0, 320) || "Completed mission run."),
        diffDetected: status === "done",
      });
    }

    // Automatically record a crisp episodic memory whenever meaningful work completes.
    if (status === "done" && cleanText.length >= 24) {
      const compactSummary = cleanText.replace(/\s+/g, " ").trim().slice(0, 320);
      this.deps.store.addEpisode({
        title: task.title,
        summary: compactSummary,
        kind: "task",
        entities: extractEntities(`${task.title} ${compactSummary}`),
        sourceId: task.id,
      });
      if (this.deps.embeddings) {
        void this.deps.embeddings.syncIndex(this.deps.store).catch(() => {});
      }
      this.deps.broker.publish({ type: "memory_changed" });
    }
    this.deps.onCheckCompaction?.();

    if (status === "waiting_on_you" && this.deps.isUserAway()) {
      this.deps.raiseNeedsMe({
        title: truncate(out.question ?? `${task.title} — needs your input`, 90),
        impact: `Paused on "${task.title}" until you weigh in.`,
        recommendation: "Reply in chat to continue.",
        taskId: task.id,
      });
    } else if (status === "done" && cur.origin !== "interactive" && cleanText && this.deps.isUserAway()) {
      this.deps.raiseNeedsMe({
        title: truncate(task.title.replace(/^\[Proactive\]\s*/i, ""), 90),
        impact: truncate(cleanText.replace(/\s+/g, " "), 180),
        recommendation: "Open chat to review and approve the next step.",
        taskId: task.id,
      });
    }
    this.deps.broker.publish(
      status === "waiting_on_you" ? { type: "task_updated", task } : { type: "task_finished", task, ...(ev ? { eventId: ev.id } : {}) },
    );
    if (status === "waiting_on_you") this.deps.broker.publish({ type: "task_finished", task, ...(ev ? { eventId: ev.id } : {}) });
  }
}
