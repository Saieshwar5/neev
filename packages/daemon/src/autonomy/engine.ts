/**
 * 24/7 Proactive Autonomy Engine for `@neev/daemon`.
 *
 * Orchestrates:
 *   1. Cron-based recurring Schedules (including $0 local Nightly Sleep Consolidation)
 *   2. Real-time Connector Event Triggers (subscribed to EventBroker `connector_event`)
 *   3. Zero-token Proactive Heartbeat (inspects SQLite tasks, topics & live signals)
 *   4. Hard Safety Guardrails (Safe Mode, Red Button, Quiet Hours, Daily API Spend Cap)
 */
import type {
  AutonomySnapshot,
  EventTriggerRule,
  LiveConnectorEvent,
  NeevConfig,
  ScheduleRule,
  SleepRunSummary,
  TriggerSource,
} from "@neev/core";
import type { EventBroker } from "../events-bus.ts";
import type { JobManager } from "../jobs.ts";
import { runSleepConsolidation } from "../memory/sleep.ts";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import { computeNextRunAt, isWithinQuietHours } from "./cron.ts";

export interface AutonomyEngineDeps {
  paths: NeevPaths;
  store: NeevStore;
  broker: EventBroker;
  jobs: JobManager;
  getConfig: () => NeevConfig;
  safeMode: boolean;
  /** Optional smart sleep runner (LLM consolidation + daily topic organizer + embeddings). */
  onRunSleep?: () => Promise<SleepRunSummary>;
}

export interface GuardrailDecision {
  allowed: boolean;
  reason?: string;
}

export interface ScheduleRunResult {
  ok: boolean;
  jobId?: string;
  /** AgentTask created for this run (schedules run as tasks through the shared queue). */
  taskId?: string;
  note: string;
  schedule?: ScheduleRule;
}

export type ScheduleTaskSink = (schedule: ScheduleRule) => { id: string; number: number };

export interface TriggerTestSample {
  title?: string;
  summary?: string;
  source?: TriggerSource;
  force?: boolean;
}

export interface TriggerFireResult {
  ok: boolean;
  jobId?: string;
  note: string;
  trigger?: EventTriggerRule;
}

export interface HeartbeatRunResult {
  ok: boolean;
  summary: string;
  suggestionsRaised: number;
}

const TICK_INTERVAL_MS = 30_000;
const STALE_TASK_MS = 48 * 60 * 60_000;

const HEARTBEAT_STOP_WORDS = new Set([
  "about", "after", "again", "also", "always", "another", "around", "because", "before",
  "being", "between", "build", "check", "could", "create", "daily", "doing", "draft",
  "every", "first", "follow", "founder", "from", "general", "have", "help", "into",
  "just", "keep", "kiran", "latest", "make", "more", "most", "need", "neev", "next",
  "note", "notes", "only", "open", "other", "over", "plan", "please", "quick", "really",
  "review", "send", "should", "some", "start", "still", "summary", "take", "task",
  "tasks", "that", "their", "them", "then", "there", "these", "they", "thing", "things",
  "this", "those", "through", "time", "today", "tomorrow", "update", "using", "very",
  "want", "week", "weekly", "what", "when", "where", "which", "while", "with", "work",
  "would", "your",
]);

function extractThemeTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/);
  for (const w of words) {
    if (w.length >= 4 && !/^\d+$/.test(w) && !HEARTBEAT_STOP_WORDS.has(w)) {
      tokens.add(w);
    }
  }
  return tokens;
}

function isTaskOverdue(dueDate: string | null, nowMs: number): boolean {
  if (!dueDate || !dueDate.trim()) return false;
  const trimmed = dueDate.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T23:59:59`)
    : Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return false;
  return parsed < nowMs;
}

function formatHour(hour: number): string {
  const norm = ((Math.floor(hour) % 24) + 24) % 24;
  return `${String(norm).padStart(2, "0")}:00`;
}

export class AutonomyEngine {
  private deps: AutonomyEngineDeps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubBroker: (() => void) | null = null;
  private ticking = false;
  private taskSink: ScheduleTaskSink | null = null;

  constructor(deps: AutonomyEngineDeps) {
    this.deps = deps;
  }

  /** Route schedule runs into the Async Agent Engine task queue instead of legacy jobs. */
  setTaskSink(sink: ScheduleTaskSink | null): void {
    this.taskSink = sink;
  }

  start(): void {
    const now = Date.now();
    this.refreshMissingNextRuns(now);

    if (!this.unsubBroker) {
      this.unsubBroker = this.deps.broker.onNotice((notice) => {
        if (notice.type === "connector_event") {
          void this.handleConnectorEvent(notice.event);
        }
      });
    }

    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.tick();
      }, TICK_INTERVAL_MS);
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.unsubBroker) {
      this.unsubBroker();
      this.unsubBroker = null;
    }
  }

  private refreshMissingNextRuns(now: number): void {
    const schedules = this.deps.store.listSchedules();
    for (const s of schedules) {
      if (s.nextRunAt === null) {
        const nextRunAt = computeNextRunAt(s.cronExpr, now);
        if (nextRunAt !== null) {
          this.deps.store.updateSchedule(s.id, { nextRunAt });
        }
      }
    }
  }

  getSnapshot(): AutonomySnapshot {
    const now = Date.now();
    const heartbeat = this.deps.store.getHeartbeatConfig();
    const inQuietHours = isWithinQuietHours(new Date(now), heartbeat.quietStartHour, heartbeat.quietEndHour);

    const schedules = this.deps.store.listSchedules().map((s) => {
      if (s.enabled && (s.nextRunAt === null || !Number.isFinite(s.nextRunAt))) {
        const nextRunAt = computeNextRunAt(s.cronExpr, now);
        if (nextRunAt !== null) {
          return this.deps.store.updateSchedule(s.id, { nextRunAt }) ?? { ...s, nextRunAt };
        }
      }
      return s;
    });

    const triggers = this.deps.store.listTriggers();
    return { schedules, triggers, heartbeat, inQuietHours };
  }

  /**
   * Hard Safety Guardrails checked before any autonomous work executes.
   */
  canRunAutonomous(respectQuietHours: boolean): GuardrailDecision {
    if (this.deps.safeMode) {
      return {
        allowed: false,
        reason: "Blocked by Safe Mode (autonomous actions are disabled).",
      };
    }

    const config = this.deps.getConfig();
    if (config.autonomousPaused) {
      return {
        allowed: false,
        reason: "Paused by Red Button (autonomous work is paused).",
      };
    }

    if (respectQuietHours) {
      const hb = this.deps.store.getHeartbeatConfig();
      if (isWithinQuietHours(new Date(), hb.quietStartHour, hb.quietEndHour)) {
        return {
          allowed: false,
          reason: `Skipped during quiet hours (${formatHour(hb.quietStartHour)}–${formatHour(hb.quietEndHour)}).`,
        };
      }
    }

    const dailySpend = this.deps.store.getDailySpend(config.dailyApiSpendCapUsd);
    if (dailySpend.apiSpendUsd >= config.dailyApiSpendCapUsd) {
      return {
        allowed: false,
        reason: `Blocked by daily API spend cap ($${dailySpend.apiSpendUsd.toFixed(2)} / $${config.dailyApiSpendCapUsd.toFixed(2)}).`,
      };
    }

    return { allowed: true };
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = Date.now();
      const schedules = this.deps.store.listSchedules();
      for (const s of schedules) {
        if (!s.enabled) continue;
        if (s.nextRunAt === null) {
          const nextRunAt = computeNextRunAt(s.cronExpr, now);
          if (nextRunAt !== null) {
            this.deps.store.updateSchedule(s.id, { nextRunAt });
          }
          continue;
        }
        if (s.nextRunAt <= now) {
          await this.runScheduleNow(s.id);
        }
      }

      const hb = this.deps.store.getHeartbeatConfig();
      if (hb.enabled) {
        const intervalMs = Math.max(1, hb.intervalMinutes) * 60_000;
        const due = hb.lastCheckedAt === null || now - hb.lastCheckedAt >= intervalMs;
        if (due) {
          this.runHeartbeatNow();
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  async runScheduleNow(id: string, opts?: { force?: boolean }): Promise<ScheduleRunResult> {
    const schedule = this.deps.store.getSchedule(id);
    if (!schedule) {
      return { ok: false, note: `Schedule "${id}" not found.` };
    }

    const now = Date.now();
    const nextRunAt = computeNextRunAt(schedule.cronExpr, now);

    if (!opts?.force) {
      const gate = this.canRunAutonomous(schedule.respectQuietHours);
      if (!gate.allowed) {
        const reason = gate.reason ?? "Blocked by autonomy guardrail.";
        const updated = this.deps.store.updateSchedule(schedule.id, {
          lastStatus: "skipped",
          lastNote: reason,
          nextRunAt,
        });
        this.deps.broker.publish({ type: "autonomy_changed" });
        return { ok: false, note: reason, schedule: updated ?? schedule };
      }
    }

    if (schedule.builtinAction === "sleep") {
      try {
        const summary = this.deps.onRunSleep
          ? await this.deps.onRunSleep()
          : runSleepConsolidation(this.deps.paths, this.deps.store);
        this.deps.store.appendEvent({
          origin: "autonomous",
          role: "system",
          content: `[Schedule] ${schedule.name}: ${summary.notes}`,
          meta: {
            scheduleId: schedule.id,
            sleepRunId: summary.id,
            factsAdded: summary.factsAdded,
            factsDecayed: summary.factsDecayed,
          },
        });
        const updated = this.deps.store.updateSchedule(schedule.id, {
          runCount: schedule.runCount + 1,
          lastRunAt: now,
          lastStatus: "ok",
          lastJobId: null,
          lastNote: summary.notes,
          nextRunAt,
        });
        this.deps.broker.publish({ type: "memory_changed" });
        this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
        this.deps.broker.publish({ type: "autonomy_changed" });
        return { ok: true, note: summary.notes, schedule: updated ?? schedule };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const updated = this.deps.store.updateSchedule(schedule.id, {
          lastRunAt: now,
          lastStatus: "error",
          lastNote: `Sleep consolidation failed: ${errMsg}`,
          nextRunAt,
        });
        this.deps.broker.publish({ type: "autonomy_changed" });
        return { ok: false, note: `Sleep consolidation failed: ${errMsg}`, schedule: updated ?? schedule };
      }
    }

    const config = this.deps.getConfig();
    const runnerId = schedule.runnerId ?? config.activeRunner;
    if (this.taskSink) {
      const task = this.taskSink(schedule);
      const note = `Started Task #${task.number} (${runnerId}).`;
      const updated = this.deps.store.updateSchedule(schedule.id, {
        runCount: schedule.runCount + 1,
        lastRunAt: now,
        lastStatus: "ok",
        lastJobId: null,
        lastTaskId: task.id,
        lastNote: note,
        nextRunAt,
      });
      this.deps.broker.publish({ type: "autonomy_changed" });
      return { ok: true, taskId: task.id, note, schedule: updated ?? schedule };
    }
    const job = this.deps.jobs.enqueue({
      title: `[Schedule] ${schedule.name}`,
      prompt: schedule.prompt,
      origin: "autonomous",
      runnerId,
      model: config.activeModel,
      maxSteps: 16,
      maxSpendUsd: 0.25,
    });

    const note = `Queued bounded autonomous job ${job.id} (${runnerId} / ${config.activeModel}).`;
    const updated = this.deps.store.updateSchedule(schedule.id, {
      runCount: schedule.runCount + 1,
      lastRunAt: now,
      lastStatus: "ok",
      lastJobId: job.id,
      lastNote: note,
      nextRunAt,
    });
    this.deps.broker.publish({ type: "autonomy_changed" });
    return { ok: true, jobId: job.id, note, schedule: updated ?? schedule };
  }

  private matchesTriggerSource(triggerSource: TriggerSource, eventSource: string, kind?: string, resourceUri?: string): boolean {
    if (triggerSource === "any") return true;
    if (triggerSource === eventSource) return true;
    if (triggerSource === "mcp") {
      return (
        eventSource === "mcp" ||
        Boolean(resourceUri && resourceUri.startsWith("mcp://")) ||
        Boolean(kind && kind.toLowerCase().includes("mcp"))
      );
    }
    return false;
  }

  private matchesTriggerQuery(matchQuery: string, title: string, summary: string): boolean {
    const trimmed = matchQuery.trim();
    if (!trimmed) return true;
    const tokens = trimmed
      .split("|")
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return true;
    const haystack = `${title} ${summary}`.toLowerCase();
    return tokens.some((tok) => haystack.includes(tok));
  }

  private interpolatePrompt(template: string, fields: { title: string; summary: string; source: string }): string {
    return template
      .replace(/\{\{\s*title\s*\}\}/gi, fields.title)
      .replace(/\{\{\s*summary\s*\}\}/gi, fields.summary)
      .replace(/\{\{\s*source\s*\}\}/gi, fields.source);
  }

  handleConnectorEvent(ev: LiveConnectorEvent): {
    fired: Array<{ triggerId: string; jobId: string }>;
    skipped: Array<{ triggerId: string; reason: string }>;
  } {
    const fired: Array<{ triggerId: string; jobId: string }> = [];
    const skipped: Array<{ triggerId: string; reason: string }> = [];
    const now = Date.now();
    const triggers = this.deps.store.listTriggers();

    for (const trigger of triggers) {
      if (!trigger.enabled) continue;
      if (!this.matchesTriggerSource(trigger.source, ev.source, ev.kind, ev.resourceUri)) continue;
      if (!this.matchesTriggerQuery(trigger.matchQuery, ev.title, ev.summary)) continue;

      const cooldownMs = Math.max(0, trigger.cooldownMinutes) * 60_000;
      if (trigger.lastFiredAt !== null && now - trigger.lastFiredAt < cooldownMs) {
        const remainingMin = Math.ceil((cooldownMs - (now - trigger.lastFiredAt)) / 60_000);
        skipped.push({ triggerId: trigger.id, reason: `In cooldown (${remainingMin}m remaining).` });
        continue;
      }

      const gate = this.canRunAutonomous(true);
      if (!gate.allowed) {
        const reason = gate.reason ?? "Blocked by autonomy guardrail.";
        this.deps.store.updateTrigger(trigger.id, { lastNote: reason });
        this.deps.broker.publish({ type: "autonomy_changed" });
        skipped.push({ triggerId: trigger.id, reason });
        continue;
      }

      const config = this.deps.getConfig();
      const prompt = this.interpolatePrompt(trigger.promptTemplate, {
        title: ev.title,
        summary: ev.summary,
        source: ev.source,
      });

      const job = this.deps.jobs.enqueue({
        title: `[Trigger] ${trigger.name}`,
        prompt,
        origin: "autonomous",
        runnerId: config.activeRunner,
        model: config.activeModel,
        maxSteps: 16,
        maxSpendUsd: 0.25,
      });

      const note = `Fired on ${ev.source} event "${ev.title.slice(0, 64)}" → job ${job.id}.`;
      this.deps.store.updateTrigger(trigger.id, {
        fireCount: trigger.fireCount + 1,
        lastFiredAt: now,
        lastJobId: job.id,
        lastNote: note,
      });
      this.deps.broker.publish({ type: "autonomy_changed" });
      fired.push({ triggerId: trigger.id, jobId: job.id });
    }

    return { fired, skipped };
  }

  testTrigger(
    id: string,
    sample?: TriggerTestSample,
    opts?: { force?: boolean },
  ): TriggerFireResult {
    const trigger = this.deps.store.getTrigger(id);
    if (!trigger) {
      return { ok: false, note: `Trigger "${id}" not found.` };
    }

    const firstToken = trigger.matchQuery
      .split("|")
      .map((t) => t.trim())
      .find((t) => t.length > 0);

    const source: TriggerSource = sample?.source ?? (trigger.source === "any" ? "gmail" : trigger.source);
    const title = sample?.title ?? `Sample ${source} event${firstToken ? `: ${firstToken}` : ""}`;
    const summary = sample?.summary ?? `Manual test event for "${trigger.name}".`;

    if (!this.matchesTriggerSource(trigger.source, source)) {
      return {
        ok: false,
        note: `Sample source "${source}" does not match trigger source "${trigger.source}".`,
        trigger,
      };
    }

    if (!this.matchesTriggerQuery(trigger.matchQuery, title, summary)) {
      return {
        ok: false,
        note: `Sample event did not match trigger query "${trigger.matchQuery}".`,
        trigger,
      };
    }

    const force = Boolean(sample?.force || opts?.force);
    if (!force) {
      const gate = this.canRunAutonomous(false);
      if (!gate.allowed) {
        const reason = gate.reason ?? "Blocked by autonomy guardrail.";
        const updated = this.deps.store.updateTrigger(trigger.id, { lastNote: reason });
        this.deps.broker.publish({ type: "autonomy_changed" });
        return { ok: false, note: reason, trigger: updated ?? trigger };
      }
    }

    const now = Date.now();
    const config = this.deps.getConfig();
    const prompt = this.interpolatePrompt(trigger.promptTemplate, { title, summary, source });

    const job = this.deps.jobs.enqueue({
      title: `[Trigger] ${trigger.name}`,
      prompt,
      origin: "autonomous",
      runnerId: config.activeRunner,
      model: config.activeModel,
      maxSteps: 16,
      maxSpendUsd: 0.25,
    });

    const note = `Test-fired on ${source} "${title.slice(0, 64)}" → job ${job.id}.`;
    const updated = this.deps.store.updateTrigger(trigger.id, {
      fireCount: trigger.fireCount + 1,
      lastFiredAt: now,
      lastJobId: job.id,
      lastNote: note,
    });
    this.deps.broker.publish({ type: "autonomy_changed" });
    return { ok: true, jobId: job.id, note, trigger: updated ?? trigger };
  }

  /**
   * Zero-LLM-token proactive heartbeat: inspects local SQLite state for overdue/stale
   * high-priority tasks and repeated founder operational asks, raising deduplicated
   * `proactive_move` suggestions into Needs Me when genuinely useful.
   */
  runHeartbeatNow(opts?: { force?: boolean }): HeartbeatRunResult {
    const now = Date.now();
    const hb = this.deps.store.getHeartbeatConfig();

    if (!opts?.force) {
      if (this.deps.safeMode) {
        return { ok: false, summary: "Blocked by Safe Mode (autonomous actions are disabled).", suggestionsRaised: 0 };
      }
      if (this.deps.getConfig().autonomousPaused) {
        return { ok: false, summary: "Paused by Red Button (autonomous work is paused).", suggestionsRaised: 0 };
      }
      if (isWithinQuietHours(new Date(now), hb.quietStartHour, hb.quietEndHour)) {
        return {
          ok: false,
          summary: `Skipped during quiet hours (${formatHour(hb.quietStartHour)}–${formatHour(hb.quietEndHour)}).`,
          suggestionsRaised: 0,
        };
      }
    }

    const openTasks = this.deps.store.listTasks("open");
    const topics = this.deps.store.listTopics(20);
    const connectorEvents = this.deps.store.listConnectorEvents(15);
    const existingNeedsMe = this.deps.store.listNeedsMeItems();
    const schedules = this.deps.store.listSchedules();

    const existingTitles = new Set(existingNeedsMe.map((item) => item.title.trim().toLowerCase()));
    let suggestionsRaised = 0;

    // 1. Detect overdue or stale high-priority open tasks, or high-priority pileup (>= 3)
    const highPriorityTasks = openTasks.filter((t) => t.priority === "high");
    const overdueHigh = highPriorityTasks.filter((t) => isTaskOverdue(t.dueDate, now));
    const staleHigh = highPriorityTasks.filter((t) => !isTaskOverdue(t.dueDate, now) && now - t.updatedAt >= STALE_TASK_MS);
    const urgentHigh = [...overdueHigh, ...staleHigh];

    if (urgentHigh.length > 0) {
      const title = "High-priority tasks need founder triage";
      if (!existingTitles.has(title.toLowerCase())) {
        const sampleTitles = urgentHigh
          .slice(0, 3)
          .map((t) => `"${t.title}"`)
          .join(", ");
        this.deps.store.createNeedsMeItem({
          category: "proactive_move",
          severity: "high",
          title,
          impact: `${overdueHigh.length} overdue and ${staleHigh.length} stale (>48h) high-priority task(s): ${sampleTitles}.`,
          recommendation: "Reprioritize, delegate to a background job, or close stale items so urgent commitments do not slip.",
          primaryLabel: "Review Tasks",
          secondaryLabel: "Dismiss",
          rightTarget: { app: "home", label: "Company Tasks Ledger" },
        });
        existingTitles.add(title.toLowerCase());
        suggestionsRaised += 1;
      }
    } else if (highPriorityTasks.length >= 3) {
      const title = "Queue a focus sprint for high-priority tasks";
      if (!existingTitles.has(title.toLowerCase())) {
        const sampleTitles = highPriorityTasks
          .slice(0, 3)
          .map((t) => `"${t.title}"`)
          .join(", ");
        this.deps.store.createNeedsMeItem({
          category: "proactive_move",
          severity: "medium",
          title,
          impact: `${highPriorityTasks.length} high-priority tasks are open simultaneously (${sampleTitles}).`,
          recommendation: "Pick the top 1–2 priorities to execute now and let Kiran queue background prep for the rest.",
          primaryLabel: "Open Tasks",
          secondaryLabel: "Dismiss",
          rightTarget: { app: "home", label: "Company Tasks Ledger" },
        });
        existingTitles.add(title.toLowerCase());
        suggestionsRaised += 1;
      }
    }

    // 2. Detect repeated founder asks (>= 3 topics or >= 2 open tasks sharing a theme without a schedule)
    const topicCounts = new Map<string, number>();
    for (const topic of topics) {
      const toks = extractThemeTokens(`${topic.title} ${topic.summary}`);
      for (const tok of toks) {
        topicCounts.set(tok, (topicCounts.get(tok) ?? 0) + 1);
      }
    }

    const taskCounts = new Map<string, number>();
    for (const task of openTasks) {
      const toks = extractThemeTokens(task.title);
      for (const tok of toks) {
        taskCounts.set(tok, (taskCounts.get(tok) ?? 0) + 1);
      }
    }

    const candidates: Array<{ token: string; score: number; detail: string }> = [];
    const allTokens = new Set([...topicCounts.keys(), ...taskCounts.keys()]);
    for (const tok of allTokens) {
      const tCount = topicCounts.get(tok) ?? 0;
      const kCount = taskCounts.get(tok) ?? 0;
      if (tCount < 3 && kCount < 2) continue;
      const alreadyScheduled = schedules.some((s) =>
        `${s.name} ${s.description} ${s.prompt}`.toLowerCase().includes(tok),
      );
      if (alreadyScheduled) continue;
      const parts: string[] = [];
      if (tCount >= 3) parts.push(`${tCount} recent topics`);
      if (kCount >= 2) parts.push(`${kCount} open tasks`);
      candidates.push({
        token: tok,
        score: tCount * 2 + kCount * 3,
        detail: parts.join(" & "),
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    const topTheme = candidates[0];
    if (topTheme) {
      const pretty = topTheme.token[0]!.toUpperCase() + topTheme.token.slice(1);
      const title = `Automate recurring "${pretty}" workflow`;
      if (!existingTitles.has(title.toLowerCase())) {
        this.deps.store.createNeedsMeItem({
          category: "proactive_move",
          severity: "low",
          title,
          impact: `Detected repeated focus on "${topTheme.token}" across ${topTheme.detail}, with no matching Schedule rule yet.`,
          recommendation: `Add a recurring Schedule rule for "${pretty}" so Kiran prepares updates automatically.`,
          primaryLabel: "Set Up Schedule",
          secondaryLabel: "Dismiss",
          rightTarget: { app: "home", label: "Autonomy Schedules" },
        });
        existingTitles.add(title.toLowerCase());
        suggestionsRaised += 1;
      }
    }

    const parts: string[] = [
      `Checked ${openTasks.length} open task(s) (${highPriorityTasks.length} high-priority)`,
      `${topics.length} topic(s)`,
      `${connectorEvents.length} live signal(s)`,
    ];
    if (urgentHigh.length > 0) {
      parts.push(`${urgentHigh.length} overdue/stale high-priority`);
    }
    const summary =
      suggestionsRaised > 0
        ? `${parts.join(" · ")} — raised ${suggestionsRaised} proactive move(s).`
        : `${parts.join(" · ")} — all clear.`;

    this.deps.store.saveHeartbeatConfig({
      lastCheckedAt: now,
      lastSummary: summary,
    });
    this.deps.broker.publish({ type: "autonomy_changed" });
    if (suggestionsRaised > 0) {
      this.deps.broker.publish({ type: "needs_me_changed" });
    }

    return { ok: true, summary, suggestionsRaised };
  }
}
