import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import {
  AgentIdentitySchema,
  LoopWatch,
  NoteQueue,
  RunnerIdSchema,
  type ActiveTurnState,
  type AgentIdentity,
  type EventOrigin,
  type NeevConfig,
  type NodeCapability,
  type RunnerId,
} from "@neev/core";
import { createStubBrowserDevice, type BrowserDevice } from "@neev/browser";
import { assembleContext } from "./context.ts";
import { CredentialStore } from "./credentials.ts";
import { EventBroker } from "./events-bus.ts";
import {
  bootstrapNeevHome,
  loadConfig,
  loadIdentity,
  resolvePaths,
  saveConfig,
  saveIdentity,
  type NeevPaths,
} from "./paths.ts";
import { RunnerRegistry } from "./runners/registry.ts";
import { InProcessNodeTransport } from "./sandbox.ts";
import { NeevStore } from "./store.ts";

export interface NeevDaemonOptions {
  host?: string;
  port?: number;
  neevHome?: string;
  webDistDir?: string;
  safeMode?: boolean;
  replayMode?: boolean;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

const KNOWN_SECRET_KEYS = [
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
] as const;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += b.length;
    if (size > 2 * 1024 * 1024) throw new Error("Request body too large");
    chunks.push(b);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export class NeevDaemon {
  readonly paths: NeevPaths;
  readonly store: NeevStore;
  readonly creds: CredentialStore;
  readonly broker: EventBroker;
  readonly runners: RunnerRegistry;
  readonly nodeTransport: InProcessNodeTransport;
  readonly browser: BrowserDevice;
  readonly safeMode: boolean;
  readonly replayMode: boolean;
  private webDistDir: string | null;
  private config: NeevConfig;
  private identity: AgentIdentity;
  private server: Server | null = null;
  private activeTurn: {
    state: ActiveTurnState;
    abort: AbortController;
    notes: NoteQueue;
    offRecord: boolean;
    topicId: string | null;
  } | null = null;

  constructor(opts: NeevDaemonOptions = {}) {
    this.paths = resolvePaths(opts.neevHome);
    bootstrapNeevHome(this.paths);
    this.safeMode = Boolean(opts.safeMode);
    this.replayMode = Boolean(opts.replayMode || process.env.NEEV_REPLAY === "1");
    this.webDistDir = opts.webDistDir ?? null;
    this.store = new NeevStore(this.paths.dbPath);
    this.creds = new CredentialStore(this.paths.secretsPath);
    this.broker = new EventBroker();
    this.runners = new RunnerRegistry(this.store, this.creds);
    this.nodeTransport = new InProcessNodeTransport(this.paths.filesDir);
    this.browser = createStubBrowserDevice();
    this.config = loadConfig(this.paths);
    this.identity = loadIdentity(this.paths);

    // Sync persisted kill-switch state if safeMode is active
    if (this.safeMode) {
      this.config.autonomousPaused = true;
    } else {
      const kvPaused = this.store.getKv("autonomous_paused");
      if (kvPaused === "1") this.config.autonomousPaused = true;
    }
    if (this.replayMode) {
      this.config.activeRunner = "replay";
      this.config.activeModel = "replay-deterministic";
    }
  }

  private async refreshNodeCapabilities(): Promise<void> {
    const doctor = await this.runners.runDoctor();
    const caps: NodeCapability[] = ["local-shell", "home-ip"];
    for (const r of doctor) {
      if (r.installed && r.authenticated) {
        if (r.id === "agy") caps.push("byos-agy");
        if (r.id === "codex") caps.push("byos-codex");
        if (r.id === "claude") caps.push("byos-claude");
      }
    }
    this.nodeTransport.updateCapabilities(caps);
    this.broker.publish({ type: "doctor_updated", runners: doctor });
  }

  private async handleChatTurn(body: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const text = String(body.text ?? "").trim();
    if (!text) {
      sendJson(res, 400, { error: "Message text is required." });
      return;
    }

    const origin: EventOrigin = body.origin === "autonomous" ? "autonomous" : "interactive";
    if (origin === "autonomous" && (this.safeMode || this.config.autonomousPaused)) {
      sendJson(res, 423, { error: "Autonomous execution is paused (Kill Switch / Safe Mode active)." });
      return;
    }

    // If an interactive turn is already running, treat incoming message as mid-turn steering!
    if (this.activeTurn && this.activeTurn.state.status === "running") {
      if (body.steer === true) {
        this.activeTurn.notes.say(text);
        this.activeTurn.state.steersQueued = this.activeTurn.notes.pendingCount;
        this.store.appendEvent({
          origin,
          role: "steer",
          content: text,
          topicId: this.activeTurn.topicId,
          offRecord: this.activeTurn.offRecord,
        });
        this.broker.publish({ type: "turn_steered", turnId: this.activeTurn.state.turnId, note: text });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 202, { ok: true, steered: true, turnId: this.activeTurn.state.turnId });
        return;
      }
      sendJson(res, 409, {
        error: "A turn is currently running. Use Steer to guide it mid-turn or Stop to abort.",
        turnId: this.activeTurn.state.turnId,
      });
      return;
    }

    const parsedRunner = RunnerIdSchema.safeParse(body.runnerId ?? this.config.activeRunner);
    const runnerId: RunnerId = parsedRunner.success ? parsedRunner.data : this.config.activeRunner;
    const model = String(body.model ?? this.config.activeModel ?? "").trim();
    const offRecord = body.offRecord === true;

    const userEvent = this.store.appendEvent({
      origin,
      role: "user",
      content: text,
      runnerId,
      model,
      offRecord,
    });
    this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });

    const turnId = `turn_${randomBytes(5).toString("hex")}`;
    const abort = new AbortController();
    const notes = new NoteQueue();
    const state: ActiveTurnState = {
      turnId,
      runnerId,
      model,
      origin,
      startedAt: Date.now(),
      text: "",
      status: "running",
      steersQueued: 0,
      rawLines: [],
    };
    this.activeTurn = { state, abort, notes, offRecord, topicId: userEvent.topicId };
    this.broker.publish({ type: "turn_started", turn: state });

    // Return immediately so the HTTP request never blocks; stream deltas over SSE!
    sendJson(res, 202, { ok: true, turnId, userEvent });

    void this.executeTurnLoop(turnId, runnerId, model, origin, offRecord, userEvent.topicId, text);
  }

  private async executeTurnLoop(
    turnId: string,
    runnerId: RunnerId,
    model: string,
    origin: EventOrigin,
    offRecord: boolean,
    topicId: string | null,
    userText: string,
    steers: string[] = [],
  ): Promise<void> {
    const active = this.activeTurn;
    if (!active || active.state.turnId !== turnId) return;

    const recent = this.store.listEvents({ origin, limit: 24 }).filter((e) => e.role !== "steer");
    // Drop the just-inserted user message from history list since assembleContext appends current userMessage
    const historyWithoutCurrent = recent.slice(0, -1);
    const prompt = assembleContext({
      paths: this.paths,
      identity: this.identity,
      recentEvents: historyWithoutCurrent,
      userMessage: userText,
      offRecord,
      steers,
    });

    const adapter = this.runners.get(runnerId);
    const loopWatch = new LoopWatch();
    let loopBroken = false;
    let loopSample = "";

    const result = await adapter.run(
      {
        prompt,
        model,
        cwd: this.paths.filesDir,
        signal: active.abort.signal,
      },
      {
        onDelta: (delta) => {
          if (loopBroken) return;
          active.state.text += delta;
          this.broker.publish({ type: "turn_delta", turnId, delta });
          if (loopWatch.feed(delta)) {
            loopBroken = true;
            loopSample = loopWatch.sample();
            active.state.status = "loop_broken";
            active.abort.abort();
          }
        },
        onRaw: (line) => {
          if (active.state.rawLines.length < 300) {
            active.state.rawLines.push(line);
          }
        },
      },
    );

    if (result.rateLimited) {
      // Set a 10-minute cooldown window for the rate-limited runner
      this.store.setRunnerCooldown(runnerId, Date.now() + 10 * 60_000);
      void this.refreshNodeCapabilities();
    }

    // Check if the founder dropped steering notes while the runner was mid-flight!
    const drained = active.notes.drain();
    if (!loopBroken && !active.abort.signal.aborted && !result.error && drained.steers.length > 0) {
      active.state.text += "\n\n---\n*(Applying your steering note…)*\n\n";
      this.broker.publish({
        type: "turn_delta",
        turnId,
        delta: "\n\n---\n*(Applying your steering note…)*\n\n",
      });
      // Save partial assistant reply, then seamlessly run follow-up incorporating steer notes
      if (result.text) {
        this.store.appendEvent({
          origin,
          role: "assistant",
          content: result.text,
          topicId,
          runnerId,
          model,
          offRecord,
          costUsd: result.costUsd,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          durationMs: result.durationMs,
          rawCli: result.rawCli,
          contextSlices: prompt.slices,
        });
      }
      await this.executeTurnLoop(
        turnId,
        runnerId,
        model,
        origin,
        offRecord,
        topicId,
        `Continue and revise based on the founder's steering notes.`,
        drained.steers,
      );
      return;
    }

    let finalStatus: ActiveTurnState["status"] = "done";
    let finalContent = result.text || active.state.text.trim();
    if (loopBroken) {
      finalStatus = "loop_broken";
      finalContent += `\n\n[Neev LoopWatch] Stopped runaway repetition ("${loopSample}").`;
    } else if (active.abort.signal.aborted) {
      finalStatus = "aborted";
      finalContent = finalContent ? `${finalContent}\n\n[Stopped by founder]` : "[Stopped by founder]";
    } else if (result.error) {
      finalStatus = "error";
      finalContent = finalContent
        ? `${finalContent}\n\n[Runner error: ${result.error}]`
        : `[Runner error: ${result.error}]`;
    }

    const assistantEvent = this.store.appendEvent({
      origin,
      role: "assistant",
      content: finalContent || "(empty response)",
      topicId,
      runnerId,
      model,
      offRecord,
      costUsd: result.costUsd,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      durationMs: result.durationMs,
      rawCli: result.rawCli,
      contextSlices: prompt.slices,
      meta: {
        status: finalStatus,
        ...(result.rateLimited ? { rateLimited: true } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
    });

    active.state.status = finalStatus;
    this.activeTurn = null;

    this.broker.publish({
      type: "turn_finished",
      turnId,
      eventId: assistantEvent.id,
      status: finalStatus,
      ...(result.error ? { error: result.error } : {}),
      ...(result.rateLimited ? { rateLimited: true } : {}),
    });
    this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
  }

  private serveStatic(res: ServerResponse, pathname: string): boolean {
    if (!this.webDistDir || !existsSync(this.webDistDir)) return false;
    const cleanPath = pathname === "/" ? "/index.html" : pathname;
    const candidate = resolve(join(this.webDistDir, normalize(cleanPath)));
    if (!candidate.startsWith(resolve(this.webDistDir))) return false;

    let filePath = candidate;
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      // SPA fallback
      filePath = join(this.webDistDir, "index.html");
      if (!existsSync(filePath)) return false;
    }

    const ext = extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
    res.end(readFileSync(filePath));
    return true;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const p = url.pathname;

    // Allow local dev Vite server CORS cleanly
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (p === "/api/health" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          version: "0.1.0-m1",
          safeMode: this.safeMode,
          replayMode: this.replayMode,
          autonomousPaused: this.config.autonomousPaused,
          neevHome: this.paths.home,
          node: this.nodeTransport.describe(),
          browser: this.browser.status(),
          tailscaleUser: req.headers["tailscale-user-login"] ?? null,
        });
        return;
      }

      if (p === "/api/stream" && method === "GET") {
        this.broker.subscribe(res, {
          type: "hello",
          safeMode: this.safeMode,
          autonomousPaused: this.config.autonomousPaused,
          version: "0.1.0-m1",
        });
        return;
      }

      if (p === "/api/bootstrap" && method === "GET") {
        const doctor = this.runners.cachedDoctor.length
          ? this.runners.cachedDoctor
          : await this.runners.runDoctor();
        sendJson(res, 200, {
          version: "0.1.0-m1",
          safeMode: this.safeMode,
          replayMode: this.replayMode,
          neevHome: this.paths.home,
          config: this.config,
          identity: this.identity,
          runners: doctor,
          node: this.nodeTransport.describe(),
          browser: this.browser.status(),
          spend: this.store.getDailySpend(this.config.dailyApiSpendCapUsd),
          credentials: this.creds.status(KNOWN_SECRET_KEYS),
          topics: this.store.listTopics(40),
          chatEvents: this.store.listEvents({ origin: "interactive", limit: 120 }),
          activityEvents: this.store.listEvents({ origin: "autonomous", limit: 80 }),
          activeTurn: this.activeTurn?.state ?? null,
          outboundAudit: this.store.listOutboundAudit(30),
        });
        return;
      }

      if (p === "/api/events" && method === "GET") {
        const originParam = url.searchParams.get("origin");
        const topicId = url.searchParams.get("topicId") ?? undefined;
        const limit = Number(url.searchParams.get("limit") ?? 120);
        const origin =
          originParam === "interactive" || originParam === "autonomous" ? originParam : undefined;
        sendJson(res, 200, {
          events: this.store.listEvents({ origin, topicId, limit }),
          topics: this.store.listTopics(40),
          spend: this.store.getDailySpend(this.config.dailyApiSpendCapUsd),
          activeTurn: this.activeTurn?.state ?? null,
        });
        return;
      }

      if (p === "/api/search" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        sendJson(res, 200, { results: this.store.searchEvents(q, 30) });
        return;
      }

      if (p === "/api/doctor" && (method === "GET" || method === "POST")) {
        await this.refreshNodeCapabilities();
        sendJson(res, 200, {
          runners: this.runners.cachedDoctor,
          node: this.nodeTransport.describe(),
        });
        return;
      }

      if (p === "/api/chat" && method === "POST") {
        const body = await readJsonBody(req);
        await this.handleChatTurn(body, res);
        return;
      }

      if (p === "/api/chat/steer" && method === "POST") {
        const body = await readJsonBody(req);
        await this.handleChatTurn({ ...body, steer: true }, res);
        return;
      }

      if (p === "/api/chat/abort" && method === "POST") {
        if (this.activeTurn) {
          this.activeTurn.abort.abort();
          sendJson(res, 200, { ok: true, aborted: this.activeTurn.state.turnId });
        } else {
          sendJson(res, 200, { ok: true, aborted: null });
        }
        return;
      }

      if (p === "/api/config" && method === "PATCH") {
        const body = await readJsonBody(req);
        this.config = {
          ...this.config,
          ...(body.theme === "limestone" || body.theme === "basalt" ? { theme: body.theme } : {}),
          ...(RunnerIdSchema.safeParse(body.activeRunner).success
            ? { activeRunner: body.activeRunner as RunnerId }
            : {}),
          ...(typeof body.activeModel === "string" ? { activeModel: body.activeModel } : {}),
          ...(typeof body.autoFailover === "boolean" ? { autoFailover: body.autoFailover } : {}),
          ...(typeof body.dailyApiSpendCapUsd === "number" && body.dailyApiSpendCapUsd > 0
            ? { dailyApiSpendCapUsd: body.dailyApiSpendCapUsd }
            : {}),
          ...(body.tiers && typeof body.tiers === "object"
            ? { tiers: { ...this.config.tiers, ...(body.tiers as NeevConfig["tiers"]) } }
            : {}),
        };
        saveConfig(this.paths, this.config);
        this.broker.publish({ type: "config_changed" });
        sendJson(res, 200, { ok: true, config: this.config });
        return;
      }

      if (p === "/api/identity" && method === "PUT") {
        const body = await readJsonBody(req);
        const parsed = AgentIdentitySchema.safeParse({ ...this.identity, ...body });
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues.map((i) => i.message).join("; ") });
          return;
        }
        this.identity = parsed.data;
        saveIdentity(this.paths, this.identity);
        this.broker.publish({ type: "identity_changed" });
        sendJson(res, 200, { ok: true, identity: this.identity });
        return;
      }

      if (p === "/api/credentials" && method === "POST") {
        const body = await readJsonBody(req);
        const key = String(body.key ?? "");
        const value = String(body.value ?? "");
        this.creds.set(key, value);
        await this.refreshNodeCapabilities();
        sendJson(res, 200, { ok: true, credentials: this.creds.status(KNOWN_SECRET_KEYS) });
        return;
      }

      if (p === "/api/kill-switch" && method === "POST") {
        const body = await readJsonBody(req);
        const paused = Boolean(body.paused);
        this.config.autonomousPaused = paused;
        this.store.setKv("autonomous_paused", paused ? "1" : "0");
        saveConfig(this.paths, this.config);
        this.broker.publish({ type: "kill_switch_changed", paused });
        sendJson(res, 200, { ok: true, autonomousPaused: paused });
        return;
      }

      if (p === "/api/off-record/clear" && method === "POST") {
        const deleted = this.store.clearOffRecordEvents();
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 200, { ok: true, deleted });
        return;
      }

      if (p === "/api/shell/test" && method === "POST") {
        const body = await readJsonBody(req);
        const command = String(body.command ?? "echo 'neev bwrap sandbox ok' && pwd").trim();
        const result = await this.nodeTransport.execShell({
          command,
          sandbox: true,
          timeoutMs: 10_000,
        });
        sendJson(res, 200, result);
        return;
      }

      if (!p.startsWith("/api/") && this.serveStatic(res, p)) {
        return;
      }

      sendJson(res, 404, { error: `Not found: ${method} ${p}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: msg });
    }
  }

  async start(opts: { host?: string; port?: number } = {}): Promise<{ host: string; port: number; url: string }> {
    const host = opts.host ?? "127.0.0.1";
    const port = opts.port ?? 4747;
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolveStart, rejectStart) => {
      this.server!.once("error", rejectStart);
      this.server!.listen(port, host, () => resolveStart());
    });

    // Warm Doctor cache asynchronously after listen so startup is instant
    void this.refreshNodeCapabilities();

    const addr = this.server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    return { host, port: actualPort, url: `http://${host}:${actualPort}` };
  }

  async stop(): Promise<void> {
    if (this.activeTurn) {
      this.activeTurn.abort.abort();
      this.activeTurn = null;
    }
    this.nodeTransport.reapAll();
    await this.browser.closeAll();
    this.broker.close();
    if (this.server) {
      await new Promise<void>((r) => this.server!.close(() => r()));
      this.server = null;
    }
    this.store.close();
  }
}
