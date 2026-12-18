/**
 * Durable SQLite Async Job Queue & Ephemeral Subagent Pool (Patterns #17 & #26).
 *
 * Offloads heavy or queued tasks into background worker runs so interactive
 * `CHAT` never blocks. Enforces per-job wall-clock, step, and spend budgets,
 * supports Peek / Steer / Pause / Kill / Resume / Continue (+20 steps), and
 * reconciles orphaned runs after daemon restart.
 */
import type { AgentIdentity, AsyncJob, EventOrigin, RunnerId } from "@neev/core";
import { LoopWatch, NoteQueue } from "@neev/core";
import { assembleContext } from "./context.ts";
import type { EventBroker } from "./events-bus.ts";
import type { NeevPaths } from "./paths.ts";
import type { RunnerRegistry } from "./runners/registry.ts";
import type { NeevStore } from "./store.ts";

interface RunningHandle {
  abort: AbortController;
  notes: NoteQueue;
  timer: ReturnType<typeof setTimeout>;
}

export class JobManager {
  private store: NeevStore;
  private broker: EventBroker;
  private runners: RunnerRegistry;
  private paths: NeevPaths;
  private getIdentity: () => AgentIdentity;
  private getToolGuide: () => string;
  private getRuntimeEnv: (origin: EventOrigin, jobId: string) => Record<string, string>;
  private running = new Map<string, RunningHandle>();
  private stopped = false;

  constructor(deps: {
    store: NeevStore;
    broker: EventBroker;
    runners: RunnerRegistry;
    paths: NeevPaths;
    getIdentity: () => AgentIdentity;
    getToolGuide: () => string;
    getRuntimeEnv: (origin: EventOrigin, jobId: string) => Record<string, string>;
  }) {
    this.store = deps.store;
    this.broker = deps.broker;
    this.runners = deps.runners;
    this.paths = deps.paths;
    this.getIdentity = deps.getIdentity;
    this.getToolGuide = deps.getToolGuide;
    this.getRuntimeEnv = deps.getRuntimeEnv;
  }

  enqueue(input: {
    title?: string;
    prompt: string;
    origin: EventOrigin;
    runnerId: RunnerId;
    model: string;
    maxSteps?: number;
    maxDurationMs?: number;
    maxSpendUsd?: number;
    parentTurnId?: string | null;
  }): AsyncJob {
    const title =
      input.title?.trim() ||
      input.prompt.split("\n")[0]?.trim().slice(0, 72) ||
      "Background Task";

    const job = this.store.createJob({
      title,
      prompt: input.prompt,
      origin: input.origin,
      runnerId: input.runnerId,
      model: input.model,
      maxSteps: input.maxSteps,
      maxDurationMs: input.maxDurationMs,
      maxSpendUsd: input.maxSpendUsd,
      parentTurnId: input.parentTurnId,
    });

    this.store.appendEvent({
      origin: input.origin,
      role: "job",
      content: `Queued async job: ${job.title}`,
      runnerId: job.runnerId,
      model: job.model,
      meta: { jobId: job.id, status: job.status },
    });
    this.broker.publish({ type: "jobs_changed", jobId: job.id });
    this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });

    void this.runJob(job.id);
    return job;
  }

  steer(jobId: string, note: string): boolean {
    const handle = this.running.get(jobId);
    const job = this.store.getJob(jobId);
    if (!job) return false;
    this.store.updateJob(jobId, { appendLog: `[Founder Steer] ${note}` });
    if (handle) {
      handle.notes.say(note);
    }
    this.broker.publish({ type: "jobs_changed", jobId });
    return true;
  }

  pause(jobId: string): AsyncJob | null {
    const handle = this.running.get(jobId);
    if (handle) {
      clearTimeout(handle.timer);
      handle.abort.abort();
      this.running.delete(jobId);
    }
    const updated = this.store.updateJob(jobId, {
      status: "paused",
      progressText: "Paused by founder",
      appendLog: "[Paused by founder]",
    });
    this.broker.publish({ type: "jobs_changed", jobId });
    return updated;
  }

  kill(jobId: string): AsyncJob | null {
    const handle = this.running.get(jobId);
    if (handle) {
      clearTimeout(handle.timer);
      handle.abort.abort();
      this.running.delete(jobId);
    }
    const updated = this.store.updateJob(jobId, {
      status: "killed",
      progressText: "Killed by founder",
      finishedAt: Date.now(),
      appendLog: "[Killed by founder]",
    });
    this.broker.publish({ type: "jobs_changed", jobId });
    return updated;
  }

  resume(jobId: string, extraSteps = 0): AsyncJob | null {
    const job = this.store.getJob(jobId);
    if (!job) return null;
    if (this.running.has(jobId)) return job;
    const updated = this.store.updateJob(jobId, {
      status: "queued",
      maxSteps: job.maxSteps + extraSteps,
      progressText: extraSteps > 0 ? `Resuming (+${extraSteps} steps)` : "Resuming…",
      appendLog: extraSteps > 0 ? `[Resumed with +${extraSteps} steps]` : "[Resumed]",
    });
    this.broker.publish({ type: "jobs_changed", jobId });
    void this.runJob(jobId);
    return updated;
  }

  killAll(): void {
    this.stopped = true;
    for (const [id, handle] of this.running) {
      clearTimeout(handle.timer);
      handle.abort.abort();
      try {
        this.store.updateJob(id, { status: "interrupted", progressText: "Interrupted on shutdown" });
      } catch {
        // ignore if store already closing
      }
    }
    this.running.clear();
  }

  private async runJob(jobId: string, steers: string[] = []): Promise<void> {
    if (this.stopped) return;
    const job = this.store.getJob(jobId);
    if (!job || job.status === "killed" || job.status === "paused") return;

    const abort = new AbortController();
    const notes = new NoteQueue();
    const timer = setTimeout(() => {
      this.store.updateJob(jobId, {
        status: "paused",
        progressText: `Paused: reached ${Math.round(job.maxDurationMs / 60_000)}m wall-clock budget`,
        appendLog: "[Budget] Wall-clock ceiling reached; click Resume to continue.",
      });
      abort.abort();
      this.broker.publish({ type: "jobs_changed", jobId });
    }, job.maxDurationMs);
    timer.unref();

    this.running.set(jobId, { abort, notes, timer });
    this.store.updateJob(jobId, {
      status: "running",
      startedAt: job.startedAt ?? Date.now(),
      stepCount: job.stepCount + 1,
      progressText: `Running on ${job.runnerId} (${job.model || "default"})…`,
      leaseOwner: `neevd:${process.pid}`,
      leaseUntil: Date.now() + job.maxDurationMs,
      appendLog: `[Step ${job.stepCount + 1}/${job.maxSteps}] Starting on ${job.runnerId}…`,
    });
    this.broker.publish({ type: "jobs_changed", jobId });

    const recent = this.store.listEvents({ origin: job.origin, limit: 12 });
    const prompt = assembleContext({
      paths: this.paths,
      identity: this.getIdentity(),
      recentEvents: recent,
      userMessage: `[ASYNC BACKGROUND JOB ${job.id}]\n${job.prompt}`,
      offRecord: false,
      steers,
      toolsGuide: this.getToolGuide(),
      memories: this.store.listMemories({ limit: 15 }),
    });

    const adapter = this.runners.get(job.runnerId);
    const loopWatch = new LoopWatch();
    let streamed = "";
    let loopBroken = false;

    const res = await adapter.run(
      {
        prompt,
        model: job.model,
        cwd: this.paths.filesDir,
        signal: abort.signal,
        env: this.getRuntimeEnv(job.origin, job.id),
      },
      {
        onDelta: (d) => {
          streamed += d;
          if (loopWatch.feed(d)) {
            loopBroken = true;
            abort.abort();
          }
        },
        onRaw: (line) => {
          if (!this.stopped && line.length < 220) {
            this.store.updateJob(jobId, { appendLog: line });
          }
        },
      },
    );

    clearTimeout(timer);
    this.running.delete(jobId);
    if (this.stopped) return;

    const latest = this.store.getJob(jobId);
    if (!latest || latest.status === "paused" || latest.status === "killed") return;

    const drained = notes.drain();
    if (!loopBroken && !abort.signal.aborted && !res.error && drained.steers.length > 0 && latest.stepCount < latest.maxSteps) {
      await this.runJob(jobId, drained.steers);
      return;
    }

    const totalSpend = latest.spendUsd + res.costUsd;
    const finalText = res.text || streamed.trim() || "(no output)";

    if (loopBroken) {
      this.store.updateJob(jobId, {
        status: "failed",
        spendUsd: totalSpend,
        progressText: "Stopped by LoopWatch (runaway repetition)",
        resultText: finalText,
        finishedAt: Date.now(),
        appendLog: "[LoopWatch] Broke runaway loop.",
      });
    } else if (res.error) {
      this.store.updateJob(jobId, {
        status: "failed",
        spendUsd: totalSpend,
        progressText: `Failed: ${res.error.slice(0, 100)}`,
        resultText: finalText,
        finishedAt: Date.now(),
        appendLog: `[Error] ${res.error}`,
      });
    } else {
      this.store.updateJob(jobId, {
        status: "done",
        spendUsd: totalSpend,
        progressText: `Done in ${(res.durationMs / 1000).toFixed(1)}s`,
        resultText: finalText,
        finishedAt: Date.now(),
        appendLog: `[Completed] ${(res.durationMs / 1000).toFixed(1)}s · ${res.inputTokens + res.outputTokens} tok`,
      });
      this.store.appendEvent({
        origin: job.origin,
        role: "assistant",
        content: `**Completed background job — ${job.title}**\n\n${finalText}`,
        runnerId: job.runnerId,
        model: job.model,
        costUsd: res.costUsd,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        durationMs: res.durationMs,
        meta: { jobId: job.id, fromAsyncJob: true },
      });
    }

    this.broker.publish({ type: "jobs_changed", jobId });
    this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
  }
}
