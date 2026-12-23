/**
 * Front Desk runtime: FIFO message intake → warm Front Desk session → route / answer.
 * Never blocks the HTTP request; streams over SSE (`turn_*` + `frontdesk_delta`).
 */
import { randomBytes } from "node:crypto";
import {
  LoopWatch,
  NoteQueue,
  type ActiveTurnState,
  type AgentIdentity,
  type AgentTask,
  type EventOrigin,
  type LockedUiElement,
  type MemoryAttribution,
  type MemoryFact,
  type NeevConfig,
  type RightWingContext,
  type RunnerHealth,
  type RunnerId,
  type TaskRouteDecision,
  type TimelineEvent,
  type UiFeedbackChip,
} from "@neev/core";
import { formatFeedbackChipsForPrompt } from "@neev/browser";
import { assembleContext, formatRightWingContext } from "../context.ts";
import { getTargetRawBudget } from "../memory/compaction.ts";
import { buildNowBoard } from "../memory/now-board.ts";
import type { GeminiDecisionClient } from "../memory/decision-model.ts";
import type { NeevEmbeddingEngine } from "../memory/embeddings.ts";
import { detectProspectiveIntent } from "../memory/prospective.ts";
import { recallForMessage, recallForMessageHybrid } from "../memory/recall.ts";
import { resolveActiveRoleId } from "../roles.ts";
import type { EventBroker } from "../events-bus.ts";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import {
  FRONT_DESK_PROTOCOL,
  isExplicitStopCommand,
  parseExplicitRoute,
  renderOpenTasks,
  RouteHeaderParser,
} from "./front-desk.ts";
import type { AgentSession, SessionManager } from "./sessions.ts";
import type { TaskEngine } from "./task-engine.ts";

export interface FrontDeskMessage {
  userEvent: TimelineEvent;
  text: string;
  origin: EventOrigin;
  offRecord: boolean;
  runnerId: RunnerId;
  model: string;
  feedbackChips: UiFeedbackChip[];
}

export interface FrontDeskDeps {
  store: NeevStore;
  broker: EventBroker;
  sessions: SessionManager;
  tasks: TaskEngine;
  paths: NeevPaths;
  getConfig: () => NeevConfig;
  getIdentity: () => AgentIdentity;
  getToolGuide: () => string;
  getMemories: () => MemoryFact[];
  getRightWingContext: () => RightWingContext | null;
  getLockedUi: () => LockedUiElement[];
  getDoctor: () => RunnerHealth[];
  onRateLimited: (providerId: RunnerId) => void;
  onAuthExpired?: (providerId: RunnerId, error?: string) => void;
  embeddings?: NeevEmbeddingEngine;
  decisionClient?: GeminiDecisionClient;
  onCheckCompaction?: () => void;
  onTurnFinished?: (userEvent: TimelineEvent, assistantReply: string) => void;
}

interface ActiveFrontDeskTurn {
  state: ActiveTurnState;
  abort: AbortController;
  notes: NoteQueue;
  msg: FrontDeskMessage;
}

interface CachedSession {
  session: AgentSession;
  key: string;
  createdAt: number;
}

const RECYCLE_TURNS = 40;
const RECYCLE_AGE_MS = 60 * 60_000;

export class FrontDeskRuntime {
  private deps: FrontDeskDeps;
  private queue: FrontDeskMessage[] = [];
  private active: ActiveFrontDeskTurn | null = null;
  private processing = false;
  private sessionsByProvider = new Map<RunnerId, CachedSession>();
  private stopped = false;
  readonly firstTokenMs: { transport: string; ms: number; at: number }[] = [];

  constructor(deps: FrontDeskDeps) {
    this.deps = deps;
  }

  get activeState(): ActiveTurnState | null {
    return this.active?.state ?? null;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  get busy(): boolean {
    return Boolean(this.active && this.active.state.status === "running");
  }

  stop(): void {
    this.stopped = true;
    this.active?.abort.abort();
    this.queue = [];
    this.invalidateSessions();
  }

  /** Close and clear all warm Front Desk sessions so the next turn reloads fresh memory/compaction/identity. */
  invalidateSessions(): void {
    for (const c of this.sessionsByProvider.values()) c.session.close();
    this.sessionsByProvider.clear();
  }

  abort(): string | null {
    if (!this.active) return null;
    this.active.abort.abort();
    return this.active.state.turnId;
  }

  steer(text: string): { turnId: string; pending: number } | null {
    if (!this.active || this.active.state.status !== "running") return null;
    this.active.notes.say(text);
    this.active.state.steersQueued = this.active.notes.pendingCount;
    return { turnId: this.active.state.turnId, pending: this.active.notes.pendingCount };
  }

  /** Accept a message. Returns immediately; work happens asynchronously. */
  submit(msg: FrontDeskMessage): { queued: boolean; position: number } {
    this.queue.push(msg);
    const position = this.queue.length - (this.processing ? 0 : 1);
    if (this.active) this.active.state.queuedMessages = this.queue.length;
    void this.drain();
    return { queued: this.processing && position > 0, position: Math.max(0, position) };
  }

  /** Warm the front desk session ahead of the first message. */
  async prewarm(): Promise<void> {
    const cfg = this.deps.getConfig();
    try {
      await this.getSession(cfg.activeRunner, this.frontDeskModel(cfg.activeRunner, ""));
    } catch {
      // best-effort
    }
  }

  private frontDeskModel(runnerId: RunnerId, requested: string): string {
    const cfg = this.deps.getConfig();
    // Respect explicit frontDeskModel if configured; otherwise run the exact model the user selected
    // (no silent surprise fallback to a different tier model).
    if (!requested || (runnerId === cfg.activeRunner && requested === cfg.activeModel)) {
      if (cfg.frontDeskModel && cfg.frontDeskModel.trim() && runnerId === cfg.activeRunner) {
        return cfg.frontDeskModel.trim();
      }
      return runnerId === cfg.activeRunner ? cfg.activeModel : "";
    }
    return requested;
  }

  private buildFrontDeskSystemAppend(runnerId: RunnerId, model: string): string {
    const cfg = this.deps.getConfig();
    const chatModelLabel = model || cfg.activeModel || runnerId;
    const workerModelLabel = cfg.activeModel || cfg.activeRunner;
    return [
      FRONT_DESK_PROTOCOL,
      `ACTIVE MODELS: Quick Chat (Front Desk) is running on ${runnerId}/${chatModelLabel}; Background Workers are running on ${cfg.activeRunner}/${workerModelLabel}. If the founder asks which model you are using, report this accurately.`,
    ].join("\n");
  }

  private async getSession(runnerId: RunnerId, model: string): Promise<AgentSession> {
    const id = this.deps.getIdentity();
    const cfg = this.deps.getConfig();
    const key = `${runnerId}|${model}|${cfg.activeRunner}|${cfg.activeModel}|${id.name}|${resolveActiveRoleId(id)}`;
    const cached = this.sessionsByProvider.get(runnerId);
    if (
      cached &&
      cached.key === key &&
      cached.session.isAlive() &&
      cached.session.turns < RECYCLE_TURNS &&
      Date.now() - cached.createdAt < RECYCLE_AGE_MS
    ) {
      return cached.session;
    }
    cached?.session.close();
    const session = await this.deps.sessions.acquire(runnerId, {
      origin: "interactive",
      model,
      noTools: true,
      systemPromptAppend: this.buildFrontDeskSystemAppend(runnerId, model),
    });
    this.sessionsByProvider.set(runnerId, { session, key, createdAt: Date.now() });
    return session;
  }

  private async drain(): Promise<void> {
    if (this.processing || this.stopped) return;
    this.processing = true;
    try {
      while (this.queue.length > 0 && !this.stopped) {
        const msg = this.queue.shift()!;
        try {
          await this.handle(msg);
        } catch (e) {
          if (this.stopped) return;
          this.deps.store.appendEvent({
            origin: msg.origin,
            role: "system",
            content: `[Front Desk error: ${e instanceof Error ? e.message : String(e)}]`,
            topicId: msg.userEvent.topicId,
            offRecord: msg.offRecord,
            meta: { status: "error" },
          });
          this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private findTask = (ref: string): AgentTask | null => this.deps.store.getAgentTask(ref);

  private recordRoute(msg: FrontDeskMessage, decision: TaskRouteDecision, previousTaskId?: string | null): void {
    this.deps.store.patchEventMeta(msg.userEvent.id, { taskId: decision.taskId ?? null, route: decision });
    if (decision.taskId) {
      this.deps.broker.publish({
        type: "task_routed",
        taskId: decision.taskId,
        eventId: msg.userEvent.id,
        decision,
        ...(previousTaskId !== undefined ? { previousTaskId } : {}),
      });
    }
    this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
    if (!msg.offRecord) {
      this.deps.onCheckCompaction?.();
      this.deps.onTurnFinished?.(msg.userEvent, "");
    }
  }

  /** Apply a non-answer routing decision immediately (zero deterministic chat prose). */
  private applyDecision(msg: FrontDeskMessage, decision: TaskRouteDecision, body: string): { decision: TaskRouteDecision } {
    if (decision.kind === "new_task") {
      const task = this.deps.tasks.create({
        prompt: body,
        ...(decision.title ? { title: decision.title } : {}),
        origin: msg.origin === "interactive" ? "interactive" : "autonomous",
        topicId: msg.userEvent.topicId,
        sourceEventId: msg.userEvent.id,
        announce: false,
        feedbackChips: msg.feedbackChips,
      });
      const d: TaskRouteDecision = { ...decision, taskId: task.id, title: task.title };
      this.recordRoute(msg, d);
      return { decision: d };
    }
    if (decision.kind === "route_to_task" && decision.taskId) {
      const task = this.deps.tasks.deliverNote(decision.taskId, body, msg.userEvent.id, msg.feedbackChips);
      if (task) {
        const d: TaskRouteDecision = { ...decision, title: task.title };
        this.recordRoute(msg, d);
        return { decision: d };
      }
    }
    if (decision.kind === "cancel_task") {
      const cancelledTasks: AgentTask[] = [];
      if (decision.taskId) {
        const c = this.deps.tasks.cancel(decision.taskId);
        if (c) cancelledTasks.push(c);
      } else {
        const active = this.deps.store.listAgentTasks({
          statuses: ["running", "queued", "waiting_on_you"],
          limit: 12,
        });
        const interactiveActive = active.filter((t) => t.origin === "interactive");
        const targets = interactiveActive.length > 0 ? interactiveActive : active;
        for (const t of targets) {
          const c = this.deps.tasks.cancel(t.id);
          if (c) cancelledTasks.push(c);
        }
      }
      if (cancelledTasks.length > 0) {
        const first = cancelledTasks[0]!;
        const d: TaskRouteDecision = {
          ...decision,
          taskId: first.id,
          title: cancelledTasks.length === 1 ? first.title : `${cancelledTasks.length} active tasks`,
        };
        this.recordRoute(msg, d);
        return { decision: d };
      }
    }
    return { decision: { kind: "answer", reason: decision.reason, via: "fallback" } };
  }

  private async handle(msg: FrontDeskMessage): Promise<void> {
    const explicit = parseExplicitRoute(msg.text, this.findTask);
    if (explicit && explicit.decision.kind === "cancel_task") {
      const applied = this.applyDecision(msg, explicit.decision, explicit.body);
      if (applied.decision.kind === "cancel_task") {
        this.deps.store.appendEvent({
          origin: msg.origin,
          role: "assistant",
          content: `Stopped ${applied.decision.title ? `**${applied.decision.title}**` : "active work"} immediately 🛑`,
          topicId: msg.userEvent.topicId,
          offRecord: msg.offRecord,
          meta: { status: "done", frontDesk: true, route: applied.decision, ...(applied.decision.taskId ? { taskId: applied.decision.taskId } : {}) },
        });
        this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
        return;
      }
    }
    if (explicit && explicit.decision.kind !== "answer") {
      // Explicit `/task` or `#N` routes immediately with zero canned deterministic bubble.
      this.applyDecision(msg, explicit.decision, explicit.body);
      return;
    }

    // Fast-path imperative stop ("stop", "stop it", "stop ut", "cancel everything"):
    // Immediately abort active background task(s) & unblock any waiting browser handoffs in <20ms!
    if (isExplicitStopCommand(msg.text)) {
      const openTasks = this.deps.store.listAgentTasks({
        statuses: ["running", "queued", "waiting_on_you"],
        limit: 12,
      });
      if (openTasks.length > 0) {
        const applied = this.applyDecision(
          msg,
          {
            kind: "cancel_task",
            reason: "Founder issued explicit stop command",
            via: "explicit",
          },
          msg.text,
        );
        if (applied.decision.kind === "cancel_task") {
          this.deps.store.appendEvent({
            origin: msg.origin,
            role: "assistant",
            content: `Stopped ${applied.decision.title ? `**${applied.decision.title}**` : "everything"} right away 🛑 Nothing else is running.`,
            topicId: msg.userEvent.topicId,
            offRecord: msg.offRecord,
            meta: {
              status: "done",
              frontDesk: true,
              route: applied.decision,
              ...(applied.decision.taskId ? { taskId: applied.decision.taskId } : {}),
            },
          });
          this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
          return;
        }
      }
    }

    // Always route interactive chat through the warm Front Desk LLM so every assistant reply
    // is a genuine, natural, pure-LLM response (never a canned deterministic template).
    await this.runLlmTurn(msg, explicit?.decision.kind === "answer" ? explicit.body : null);
  }

  private async runLlmTurn(msg: FrontDeskMessage, forcedAnswerText: string | null, steers: string[] = [], attempt = 0): Promise<void> {
    const cfg = this.deps.getConfig();
    const runnerId = msg.runnerId;
    const model = this.frontDeskModel(runnerId, msg.model);
    const turnId = `turn_${randomBytes(5).toString("hex")}`;
    const abort = new AbortController();
    const notes = new NoteQueue();
    const state: ActiveTurnState = {
      turnId,
      runnerId,
      model,
      origin: msg.origin,
      startedAt: Date.now(),
      text: "",
      status: "running",
      steersQueued: 0,
      rawLines: [],
      kind: "frontdesk",
      queuedMessages: this.queue.length,
    };
    this.active = { state, abort, notes, msg };
    this.deps.broker.publish({ type: "turn_started", turn: state });

    const userText = forcedAnswerText ?? msg.text;
    const openTasks = this.deps.tasks.listOpen();
    const recentDone = this.deps.store
      .listAgentTasks({ statuses: ["done", "failed"], limit: 3 })
      .filter((t) => (t.finishedAt ?? 0) > Date.now() - 30 * 60_000);
    const tasksBlock = [
      renderOpenTasks(openTasks),
      recentDone.length
        ? `RECENTLY FINISHED:\n${recentDone.map((t) => `- #${t.number} [${t.status}] ${t.title}: ${(t.resultSummary ?? t.error ?? "").slice(0, 160).replace(/\n/g, " ")}`).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    const steerText = steers.length ? `\n\n[Founder mid-turn steering notes:\n${steers.map((s) => `- ${s}`).join("\n")}\n]` : "";
    const protocol = forcedAnswerText !== null || steers.length > 0
      ? `${FRONT_DESK_PROTOCOL}\n(This turn: the founder asked for a direct answer — use ROUTE: answer.)`
      : FRONT_DESK_PROTOCOL;

    // Off-record turns NEVER reuse the persistent Front Desk session so private context cannot leak into future turns.
    let session: AgentSession;
    const isEphemeralSession = msg.offRecord;
    try {
      session = isEphemeralSession
        ? await this.deps.sessions.acquire(runnerId, {
            origin: "interactive",
            model,
            noTools: true,
            systemPromptAppend: FRONT_DESK_PROTOCOL,
          })
        : await this.getSession(runnerId, model);
    } catch (e) {
      this.finishTurn(state, msg, `[Front Desk unavailable: ${(e as Error).message}]`, "error", {
        error: (e as Error).message,
        role: "system",
      });
      return;
    }

    const parser = new RouteHeaderParser(this.findTask);
    const loopWatch = new LoopWatch();
    let loopBroken = false;
    let loopSample = "";
    let visible = "";
    let routed: { decision: TaskRouteDecision } | null = null;
    let routedSoftCapTimer: ReturnType<typeof setTimeout> | null = null;
    const forceAnswer = forcedAnswerText !== null || steers.length > 0;

    const emit = (text: string) => {
      if (!text) return;
      visible += text;
      state.text = visible;
      this.deps.broker.publish({ type: "turn_delta", turnId, delta: text });
      this.deps.broker.publish({ type: "frontdesk_delta", turnId, delta: text, ...(parser.decision ? { decision: parser.decision } : {}) });
      if (routed && visible.length >= 420) {
        // Safety cap so a routed 1-line reaction never rambles into an essay while worker runs.
        abort.abort();
        return;
      }
      if (loopWatch.feed(text)) {
        loopBroken = true;
        loopSample = loopWatch.sample();
        state.status = "loop_broken";
        abort.abort();
      }
    };
    const onDecision = () => {
      const d = parser.decision!;
      state.decision = d;
      if (forceAnswer || d.kind === "answer") return;
      // Immediately start/route the worker task in parallel (0ms delay),
      // while letting the Front Desk LLM finish streaming its natural 1-line reaction!
      routed = this.applyDecision(msg, d, userText);
      state.decision = routed.decision;
      if (routed.decision.kind === "answer") {
        routed = null;
      } else {
        routedSoftCapTimer = setTimeout(() => {
          abort.abort();
        }, 5000);
        routedSoftCapTimer.unref?.();
      }
    };

    // Auto-capture explicit Prospective Memory intent ("next time we talk about X, remind me Y")
    let newlySetProspectiveNote = "";
    if (!msg.offRecord) {
      const detectedPm = detectProspectiveIntent(userText);
      if (detectedPm) {
        const pm = this.deps.store.addProspectiveMemory({
          triggerText: detectedPm.triggerText,
          actionNote: detectedPm.actionNote,
          sourceEventId: msg.userEvent.id,
          expiresAt: detectedPm.expiresAt,
        });
        if (this.deps.embeddings) {
          void this.deps.embeddings
            .indexOne(this.deps.store, "prospective", pm.id, `${pm.triggerText} ${pm.actionNote}`)
            .catch(() => {});
        }
        this.deps.broker.publish({ type: "memory_changed" });
        newlySetProspectiveNote = `\n\n[PROSPECTIVE TRIGGER SAVED: When "${pm.triggerText}" comes up in the future, you will automatically remember to: ${pm.actionNote}. Confirm briefly and naturally.]`;
      }
    }

    const recalled = this.deps.embeddings
      ? await recallForMessageHybrid(this.deps.store, this.deps.paths, this.deps.embeddings, userText, {
          maxFacts: 5,
          maxEpisodes: 3,
          maxKnowhow: 2,
          maxArchiveHits: 2,
          excludeEventId: msg.userEvent.id,
        })
      : recallForMessage(this.deps.store, this.deps.paths, userText, {
          maxFacts: 5,
          maxEpisodes: 3,
          maxKnowhow: 2,
          maxArchiveHits: 2,
          excludeEventId: msg.userEvent.id,
        });

    const recallHintLines: string[] = [];
    // Surface triggered Prospective Memories FIRST so the agent naturally reminds the user!
    const triggeredProspective = recalled.prospective ?? [];
    for (const pm of triggeredProspective) {
      recallHintLines.push(
        `- [PROSPECTIVE REMINDER TRIGGERED · topic "${pm.triggerText}"] ${pm.actionNote} (Weave this helpful reminder naturally into your reply!)`,
      );
      if (!msg.offRecord) {
        this.deps.store.markProspectiveTriggered(pm.id, msg.userEvent.id);
      }
    }
    if (triggeredProspective.length > 0 && !msg.offRecord) {
      this.deps.broker.publish({ type: "memory_changed" });
    }
    // Surface matched active Living Missions so founder decisions/answers in normal chat auto-close or update loops!
    const matchedMissions = this.deps.store.matchMissionsByText(userText, 2);
    for (const m of matchedMissions) {
      recallHintLines.push(
        `- [ACTIVE MISSION MATCHED · id="${m.id}" · "${m.name}" (${m.kind ?? "recurring"})]${m.stopCondition ? ` Stop condition: ${m.stopCondition}.` : ""}${m.stateJson ? ` State: ${JSON.stringify(m.stateJson).slice(0, 140)}.` : ""} (If the user's message decides, resolves, updates, or snoozes this mission, route to ROUTE: new_task so the worker can call mission_manage!)`,
      );
    }
    if (recalled.facts.length > 0) {
      recallHintLines.push(...recalled.facts.map((f) => `- [fact] ${f.content}`));
    }
    if (recalled.episodes.length > 0) {
      recallHintLines.push(...recalled.episodes.map((ep) => `- [past] ${ep.title}: ${ep.summary.slice(0, 160)}`));
    }
    if (recalled.knowhow.length > 0) {
      recallHintLines.push(...recalled.knowhow.map((k) => `- [lesson] ${k}`));
    }
    for (const hit of recalled.archiveHits ?? []) {
      const dStr = new Date(hit.createdAt).toISOString().slice(0, 10);
      recallHintLines.push(
        `- [archive ${dStr} #${hit.seq} ${hit.role}] ${hit.content.replace(/\s+/g, " ").trim().slice(0, 200)}`,
      );
    }
    const recallHint =
      (recallHintLines.length > 0 ? `\n\nRECALLED MEMORY & ARCHIVE${recalled.temporalLabel ? ` (window: ${recalled.temporalLabel})` : ""}:\n${recallHintLines.join("\n")}` : "") +
      newlySetProspectiveNote;

    const attr = recalled.attribution;
    const memoryAttribution: MemoryAttribution | undefined =
      attr && (attr.memories.length > 0 || attr.episodes.length > 0 || attr.prospective.length > 0 || attr.archiveSeqs.length > 0)
        ? attr
        : undefined;

    const rwBlock = formatRightWingContext(this.deps.getRightWingContext());
    const coDesignBlock = formatFeedbackChipsForPrompt(msg.feedbackChips ?? [], this.deps.getLockedUi());
    const spatialHint = [rwBlock, coDesignBlock].filter(Boolean).join("\n\n");

    const latestCompaction = this.deps.store.getLatestCompaction();
    const incremental = `${tasksBlock}${recallHint}${spatialHint ? `\n\n${spatialHint}` : ""}\n\nUser: ${userText}${steerText}\n\n(Start with the ROUTE header.)`;
    let result: Awaited<ReturnType<AgentSession["send"]>>;
    try {
      result = await session.send(
        {
          text: forceAnswer ? `${incremental}\n(Answer directly: ROUTE: answer.)` : incremental,
          buildFullPrompt: () => {
            // Shared Checkpoint + Warm Seed: seed up to 56 recent clean turns (strictly above
            // compaction's 48-turn ceiling) so NO uncompacted turn ever falls into a blind spot!
            const recent = this.deps.store
              .getEventsSinceSeq(latestCompaction?.toSeq ?? 0, {
                origin: msg.origin,
                includeOffRecord: msg.offRecord,
                limit: 56,
              })
              .filter((e) => e.role !== "steer" && e.id !== msg.userEvent.id);
            const dynamicCap = getTargetRawBudget(model);
            const warmSeedCap = Math.min(Math.max(8_000, Math.floor(dynamicCap * 0.25)), 28_000);
            return assembleContext({
              paths: this.deps.paths,
              identity: this.deps.getIdentity(),
              recentEvents: recent,
              userMessage: userText,
              offRecord: msg.offRecord,
              steers,
              toolsGuide: "",
              memories: this.deps.getMemories(),
              recalled,
              compaction: latestCompaction,
              nowBoard: buildNowBoard(this.deps.store),
              maxRawTokens: warmSeedCap,
              memoryBudgetTokens: cfg.memoryBudgetTokens ?? 8_000,
              frozenSessionKey: msg.offRecord ? null : `frontdesk:${runnerId}`,
              turnNote: `${protocol}\n\n${tasksBlock}`,
              rightWingContext: this.deps.getRightWingContext(),
              lockedUiElements: this.deps.getLockedUi(),
              feedbackChips: msg.feedbackChips,
            });
          },
          model,
          signal: abort.signal,
        },
        {
          onFirstToken: (ms) => {
            this.firstTokenMs.push({ transport: session.transport, ms, at: Date.now() });
            if (this.firstTokenMs.length > 50) this.firstTokenMs.shift();
          },
          onDelta: (d) => {
            if (loopBroken) return;
            const hadDecision = parser.hasDecision;
            const out = parser.feed(d);
            if (!hadDecision && parser.hasDecision) onDecision();
            emit(out);
          },
          onRaw: (line) => {
            if (state.rawLines.length < 300) state.rawLines.push(line);
          },
        },
      );
    } finally {
      if (routedSoftCapTimer) clearTimeout(routedSoftCapTimer);
      if (isEphemeralSession) session.close();
    }
    if (this.stopped) return;
    if (!parser.hasDecision) {
      const rest = parser.end();
      onDecision();
      emit(rest);
    }
    // Spawn transports return text without streaming deltas in some error paths.
    if (!visible && !routed && result.text && !parser.hasDecision) emit(result.text);

    if (result.authExpired && !routed) {
      this.deps.onAuthExpired?.(runnerId, result.error);
      this.invalidateSessions();
      const next = this.nextProvider(runnerId);
      if (next && attempt === 0) {
        state.status = "error";
        this.active = null;
        this.deps.broker.publish({
          type: "turn_finished",
          turnId,
          status: "error",
          error: result.error ?? `${runnerId} session expired — failing over to ${next}`,
        });
        await this.runLlmTurn({ ...msg, runnerId: next, model: "" }, forcedAnswerText, steers, attempt + 1);
        return;
      }
    }

    if (result.rateLimited && !routed) {
      this.deps.onRateLimited(runnerId);
      const next = this.nextProvider(runnerId);
      if (next && attempt === 0) {
        state.status = "error";
        this.active = null;
        this.deps.broker.publish({ type: "turn_finished", turnId, status: "error", error: result.error ?? "rate limited", rateLimited: true });
        await this.runLlmTurn({ ...msg, runnerId: next, model: "" }, forcedAnswerText, steers, attempt + 1);
        return;
      }
    }

    // Steering notes dropped mid-turn → seamless follow-up answer turn.
    const drained = notes.drain();
    if (!routed && !loopBroken && !abort.signal.aborted && !result.error && drained.steers.length > 0) {
      const partial = visible.trim();
      if (partial) {
        this.deps.store.appendEvent({
          origin: msg.origin,
          role: "assistant",
          content: partial,
          topicId: msg.userEvent.topicId,
          runnerId,
          model,
          offRecord: msg.offRecord,
          meta: { frontDesk: true, status: "steered" },
        });
      }
      this.active = null;
      this.deps.broker.publish({ type: "turn_finished", turnId, status: "steered" });
      await this.runLlmTurn(msg, "Continue and revise based on the founder's steering notes.", drained.steers, attempt);
      return;
    }

    if (routed) {
      const r = routed as { decision: TaskRouteDecision };
      // Use ONLY the LLM's actual natural reaction (if any); NEVER stamp a hardcoded canned string.
      const naturalReaction = visible.trim();
      this.finishTurn(state, msg, naturalReaction, "done", {
        decision: r.decision,
        result,
        model,
        memoryAttribution,
        skipEventIfEmpty: true,
      });
      return;
    }
    let status: ActiveTurnState["status"] = "done";
    let content = visible.trim() || result.text.trim();
    let eventRole: "assistant" | "system" = "assistant";
    if (loopBroken) {
      status = "loop_broken";
      content += `\n\n[Neev LoopWatch] Stopped runaway repetition ("${loopSample}").`;
    } else if (abort.signal.aborted) {
      status = "aborted";
      if (!content) {
        eventRole = "system";
        content = "[Stopped by founder]";
      } else {
        content = `${content}\n\n[Stopped by founder]`;
      }
    } else if (result.error) {
      status = "error";
      if (!content) {
        eventRole = "system";
        content = `[Runner error: ${result.error}]`;
      } else {
        content = `${content}\n\n[Runner error: ${result.error}]`;
      }
    }
    void cfg;
    this.finishTurn(state, msg, content, status, {
      decision: parser.decision ?? undefined,
      result,
      model,
      role: eventRole,
      memoryAttribution,
      skipEventIfEmpty: true,
      ...(result.error ? { error: result.error } : {}),
    });
  }

  private nextProvider(current: RunnerId): RunnerId | null {
    const cfg = this.deps.getConfig();
    const order: RunnerId[] = cfg.providerFallbackOrder?.length ? cfg.providerFallbackOrder : ["agy", "claude", "codex"];
    const now = Date.now();
    for (const id of order) {
      if (id === current) continue;
      const h = this.deps.getDoctor().find((d) => d.id === id);
      if (!h?.installed || !h.authenticated || h.billingKind === "api") continue;
      const cd = this.deps.store.getRunnerCooldown(id);
      if (cd && cd > now) continue;
      return id;
    }
    return null;
  }

  private finishTurn(
    state: ActiveTurnState,
    msg: FrontDeskMessage,
    content: string,
    status: ActiveTurnState["status"],
    extra: {
      decision?: TaskRouteDecision;
      result?: { costUsd: number; inputTokens: number; outputTokens: number; durationMs: number; rawCli: string; rateLimited?: boolean };
      model?: string;
      error?: string;
      role?: "assistant" | "system";
      memoryAttribution?: MemoryAttribution;
      skipEventIfEmpty?: boolean;
    },
  ): void {
    if (this.stopped) return;
    const r = extra.result;
    const trimmed = content.trim();
    let eventId: string | undefined;
    if (trimmed || !extra.skipEventIfEmpty) {
      const ev = this.deps.store.appendEvent({
        origin: msg.origin,
        role: extra.role ?? "assistant",
        content: trimmed,
        topicId: msg.userEvent.topicId,
        runnerId: state.runnerId,
        model: extra.model ?? state.model,
        offRecord: msg.offRecord,
        costUsd: r?.costUsd ?? 0,
        inputTokens: r?.inputTokens ?? 0,
        outputTokens: r?.outputTokens ?? 0,
        durationMs: r?.durationMs ?? 0,
        rawCli: r?.rawCli ?? null,
        meta: {
          status,
          frontDesk: true,
          ...(extra.decision ? { route: extra.decision } : {}),
          ...(extra.decision?.taskId ? { taskId: extra.decision.taskId } : {}),
          ...(extra.memoryAttribution ? { memoryAttribution: extra.memoryAttribution } : {}),
          ...(r?.rateLimited ? { rateLimited: true } : {}),
          ...(extra.error ? { error: extra.error } : {}),
        },
      });
      eventId = ev.id;
      // Incrementally index this dialogue round into local vectors for semantic archive search!
      if (!msg.offRecord && this.deps.embeddings && (extra.role ?? "assistant") === "assistant" && msg.text.trim().length >= 14) {
        const roundText = `User: ${msg.text.replace(/\s+/g, " ").trim().slice(0, 220)} | Agent: ${trimmed.replace(/\s+/g, " ").slice(0, 220)}`;
        void this.deps.embeddings.indexOne(this.deps.store, "round", `rnd_${msg.userEvent.id}`, roundText).catch(() => {});
      }
    }
    state.status = status;
    if (this.active?.state.turnId === state.turnId) this.active = null;
    this.deps.broker.publish({
      type: "turn_finished",
      turnId: state.turnId,
      ...(eventId ? { eventId } : {}),
      status,
      ...(extra.error ? { error: extra.error } : {}),
      ...(r?.rateLimited ? { rateLimited: true } : {}),
    });
    this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
    if (!msg.offRecord) {
      this.deps.onCheckCompaction?.();
      if (status === "done" && (extra.role ?? "assistant") === "assistant") {
        this.deps.onTurnFinished?.(msg.userEvent, trimmed);
      }
    }
  }
}
