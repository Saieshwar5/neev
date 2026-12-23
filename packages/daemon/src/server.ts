import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import {
  deleteArticleFile,
  detectHighlights,
  estimateReadMinutes,
  makeArticleId,
  readArticleHtml,
  renderArticleDocument,
  saveArticleHtml,
} from "./articles.ts";
import {
  AgentIdentitySchema,
  AgentRoleIdSchema,
  RunnerIdSchema,
  inferViewportKindFromUrl,
  type AgentIdentity,
  type AgentRoleId,
  type AwayBriefSnapshot,
  type ViewportKind,
  type BrowserAutoOpenMode,
  type ConnectorPackId,
  type EventOrigin,
  type LockedUiElement,
  type MemoryOverviewSnapshot,
  type NeedsMeCallbackSpec,
  type NeedsMeDeliverySurface,
  type NeedsMeKind,
  type NeedsMePayload,
  type NeedsMeResponsePayload,
  type NeedsMeUrgency,
  type NeevConfig,
  type NodeCapability,
  type PresenceClientSurface,
  type RightWingContext,
  type RunnerId,
  type ScheduleDeliveryMode,
  type ScheduleEscalationPolicy,
  type ScheduleIntervalSpec,
  type ScheduleKind,
  type ScheduleRule,
  type TriggerActionMode,
  type TriggerCondition,
  type TriggerSource,
  type UiFeedbackChip,
  type VoiceClipMeta,
  type VoiceModelId,
  type WebhookAuthMode,
} from "@neev/core";
import { NeevVoiceEngine } from "./voice.ts";
import { PresenceTracker } from "./presence.ts";
import {
  BeforeAfterStore,
  buildMoveGhostDescriptor,
  createStubBrowserDevice,
  RealChromiumBrowserDevice,
  type BrowserCommandRequest,
  type BrowserCommandResult,
  type BrowserDevice,
} from "@neev/browser";
import { CustomAppPlatform } from "./apps/runtime.ts";
import {
  computeNextRunAt,
  computeNextRunFromSpec,
  describeIntervalSpec,
  intervalSpecToCron,
  validateCronExpr,
} from "./autonomy/cron.ts";
import { AutonomyEngine } from "./autonomy/engine.ts";
import { McpWatcherEngine } from "./autonomy/mcp-watchers.ts";
import { NeedsMeEngine } from "./autonomy/needs-me-engine.ts";
import { normalizeWebhookPayload, verifyWebhookAuth } from "./autonomy/webhooks.ts";
import { ConnectorHub } from "./connectors/hub.ts";
import { LiveConnectorEngine } from "./connectors/live-engine.ts";
import { CredentialStore } from "./credentials.ts";
import { EventBroker } from "./events-bus.ts";
import { NeevDrive } from "./files/drive.ts";
import { NeevFileIndexer } from "./files/indexer.ts";
import { handleDriveRoutes } from "./files/routes.ts";
import { sendDesktopNotification } from "./notify.ts";
import { applySetupCompletion, type CompleteSetupPayload } from "./setup/apply.ts";
import {
  PROVIDER_CATALOG,
  runProviderInstall,
  runProviderLogin,
  testProviderLive,
  type SetupBrainId,
} from "./setup/catalog.ts";
import { scanSystemReadiness } from "./setup/readiness.ts";
import { resolveWorkingBinary } from "./runners/resolve-bin.ts";
import { ActionGate } from "./gate.ts";
import { JobManager } from "./jobs.ts";
import { NeevMcpGateway, type JsonRpcRequest } from "./mcp/mcp-protocol.ts";
import { OFFICIAL_MCP_PRESETS, UpstreamMcpProxy } from "./mcp/upstream-proxy.ts";
import {
  commitBrainSnapshot,
  getBrainCommitDiff,
  listBrainHistory,
  restoreBrainSnapshot,
} from "./memory/brain-git.ts";
import { getClassifierHealthSnapshot } from "./memory/classifier.ts";
import { computeContextBudget, runContextCompaction } from "./memory/compaction.ts";
import { upsertMemorySmart } from "./memory/contradiction.ts";
import { GeminiDecisionClient } from "./memory/decision-model.ts";
import { NeevEmbeddingEngine } from "./memory/embeddings.ts";
import { addKnowHowEntry, listKnowHow } from "./memory/knowhow.ts";
import { matchProspectiveMemories } from "./memory/prospective.ts";
import {
  computeCuratedMemoryBudget,
  extractEntities,
  runSleepConsolidation,
  runSmartSleepConsolidation,
  syncMemoryMarkdown,
} from "./memory/sleep.ts";
import { backfillV6StructuredCards } from "./memory/backfill-v6.ts";
import { runInstantTurnCapture } from "./memory/instant-capture.ts";
import { buildNowBoard } from "./memory/now-board.ts";
import { runMemoryQuiz } from "./memory/quiz.ts";
import { runWeeklyReflection } from "./memory/weekly-reflection.ts";
import { parseTemporalQuery } from "./memory/temporal.ts";
import { runDailyTopicOrganization } from "./memory/topics.ts";
import { MemoryWatchdog } from "./memory/watchdog.ts";
import { invalidateFrozenSnapshots } from "./context.ts";
import { getRolePreset, resolveActiveRoleId, ROLE_PRESETS } from "./roles.ts";
import {
  atomicWriteText,
  bootstrapNeevHome,
  loadConfig,
  loadIdentity,
  resolvePaths,
  saveConfig,
  saveIdentity,
  type NeevPaths,
} from "./paths.ts";
import { RunnerRegistry } from "./runners/registry.ts";
import { FrontDeskRuntime } from "./engine/front-desk-runtime.ts";
import { naturalLanguageToCron, parseNaturalMission } from "./engine/nl-cron.ts";
import { PiAgentSession, pickFastPiModelId } from "./engine/pi-session.ts";
import { SessionManager } from "./engine/sessions.ts";
import { TaskEngine } from "./engine/task-engine.ts";
import { InProcessNodeTransport } from "./sandbox.ts";
import { NeevStore } from "./store.ts";
import { ToolRegistry } from "./tools/registry.ts";
import { blindFillActiveTab, createTrustedCdpBlindInjector, type BlindFillDeps } from "./vault/blind-fill.ts";
import { handleVaultRoutes } from "./vault/routes.ts";
import { NeevPasswordVault } from "./vault/vault.ts";

export interface NeevDaemonOptions {
  host?: string;
  port?: number;
  neevHome?: string;
  webDistDir?: string;
  safeMode?: boolean;
  replayMode?: boolean;
  enableRealBrowser?: boolean;
  /** Blocking wait duration (ms) when browser hands off to user (default 5 min live, 0 in replayMode). */
  browserHandoffWaitMs?: number;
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
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".vrm": "model/gltf-binary",
  ".glb": "model/gltf-binary",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

const KNOWN_SECRET_KEYS = [
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
] as const;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isAllowedLocalOrigin(origin: string): boolean {
  if (origin === "null") return true; // Electron file:// renderer
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readRawBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += b.length;
    if (size > maxBytes) throw new HttpError(413, "Request body too large");
    chunks.push(b);
  }
  return chunks.length === 0 ? "" : Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 2 * 1024 * 1024,
): Promise<Record<string, unknown>> {
  const text = (await readRawBody(req, maxBytes)).trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid JSON request body");
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export class NeevDaemon {
  readonly paths: NeevPaths;
  readonly store: NeevStore;
  readonly creds: CredentialStore;
  readonly broker: EventBroker;
  readonly presence: PresenceTracker;
  readonly connectors: ConnectorHub;
  readonly liveEngine: LiveConnectorEngine;
  readonly gate: ActionGate;
  readonly tools: ToolRegistry;
  readonly upstreamMcp: UpstreamMcpProxy;
  readonly mcp: NeevMcpGateway;
  readonly jobs: JobManager;
  readonly autonomy: AutonomyEngine;
  readonly mcpWatchers: McpWatcherEngine;
  readonly needsMe: NeedsMeEngine;
  readonly runners: RunnerRegistry;
  readonly nodeTransport: InProcessNodeTransport;
  readonly browser: BrowserDevice;
  readonly apps: CustomAppPlatform;
  readonly drive: NeevDrive;
  readonly fileIndex: NeevFileIndexer;
  readonly vault: NeevPasswordVault;
  readonly beforeAfter = new BeforeAfterStore();
  readonly memoryWatchdog: MemoryWatchdog;
  private lockedUiElements: LockedUiElement[] = [];
  readonly safeMode: boolean;
  readonly replayMode: boolean;
  private webDistDir: string | null;
  private binDir: string;
  private listenUrl = "http://127.0.0.1:4747";
  private config: NeevConfig;
  private identity: AgentIdentity;
  private server: Server | null = null;
  private socketServer: Server | null = null;
  private socketPath: string | null = null;
  private stopDriveWatcher: (() => void) | null = null;
  private wakeMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private fastTopicTimer: ReturnType<typeof setInterval> | null = null;
  private sleepRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubNotifyBroker: (() => void) | null = null;
  private setupJobs = new Map<
    string,
    {
      id: string;
      kind: "install" | "login";
      runnerId: SetupBrainId;
      status: "running" | "done" | "error";
      logs: string[];
      urls: string[];
      deviceCode?: string;
      awaitingInput?: boolean;
      inputPrompt?: string;
      error?: string;
      startedAt: number;
      abort?: AbortController;
      sendInput?: (value: string) => boolean;
    }
  >();
  private startedAtMs = Date.now();
  private compactingInFlight = false;
  private memoryJobTail: Promise<void> = Promise.resolve();
  private stopping = false;
  private rightWingContext: RightWingContext = {
    eyeSync: true,
    activeApp: "home",
    updatedAt: Date.now(),
  };
  private lastInteractiveAt = Date.now();
  private browserHandoffWaitMs: number;
  private activeBrowserHandoffs = new Map<
    string,
    {
      needsMeId: string;
      taskId?: string | null;
      tabId?: string;
      url: string;
      reason: string;
      handoffMode: "oauth" | "password" | "otp" | "guided";
      authMethod?: string;
      appName?: string;
      startedAt: number;
      expiresAt: number;
      autoWatcher?: ReturnType<typeof setInterval>;
      waiters: Array<
        (res: { completed: boolean; note?: string; viaCleanChrome?: boolean; timedOut?: boolean; cancelled?: boolean }) => void
      >;
    }
  >();
  /** Per-(taskId, domain) OAuth handoff loop guard: stops runaway re-auth spam when cookies don't stick. */
  private recentOAuthHandoffs = new Map<string, { count: number; lastAt: number }>();
  readonly sessions: SessionManager;
  readonly tasks: TaskEngine;
  readonly frontDesk: FrontDeskRuntime;
  readonly voice: NeevVoiceEngine;
  readonly embeddings: NeevEmbeddingEngine;
  readonly decisionModel: GeminiDecisionClient;

  constructor(opts: NeevDaemonOptions = {}) {
    this.paths = resolvePaths(opts.neevHome);
    bootstrapNeevHome(this.paths);
    this.safeMode = Boolean(opts.safeMode);
    this.replayMode = Boolean(opts.replayMode || process.env.NEEV_REPLAY === "1");
    this.browserHandoffWaitMs = opts.browserHandoffWaitMs ?? (this.replayMode ? 0 : 5 * 60_000);
    this.webDistDir = opts.webDistDir ?? null;
    this.binDir = resolve(dirname(fileURLToPath(import.meta.url)), "../bin");
    this.store = new NeevStore(this.paths.dbPath);
    this.store.reconcileOrphanedJobs();
    this.store.backfillEventEntities(2000);
    commitBrainSnapshot(this.paths, "brain init");
    this.creds = new CredentialStore(this.paths.secretsPath);
    this.broker = new EventBroker();
    const persistedAwayRaw = this.store.getKv("presence_away_since");
    const persistedAwaySince = persistedAwayRaw ? Number(persistedAwayRaw) : null;
    this.presence = new PresenceTracker({
      initialAwaySince:
        persistedAwaySince && Number.isFinite(persistedAwaySince) ? persistedAwaySince : Date.now(),
      onChange: (snap) => {
        try {
          this.store.setKv("presence_away_since", snap.awaySince !== null ? String(snap.awaySince) : "");
        } catch {
          // non-fatal kv update
        }
        this.broker.publish({
          type: "presence_changed",
          presence: snap.presence,
          activeClientCount: snap.activeClientCount,
        });
      },
    });
    this.connectors = new ConnectorHub(this.store, this.broker);
    this.liveEngine = new LiveConnectorEngine(this.store, this.broker, this.connectors);
    this.gate = new ActionGate(this.store, this.broker);
    this.runners = new RunnerRegistry(this.store, this.creds);
    this.nodeTransport = new InProcessNodeTransport(this.paths.filesDir);
    this.browser =
      this.replayMode && !opts.enableRealBrowser
        ? createStubBrowserDevice()
        : new RealChromiumBrowserDevice({
          profileDir: join(this.paths.home, "browser-profile"),
          filesRootDir: this.paths.filesDir,
          downloadDir: this.paths.downloadsDir,
          onStateChange: () => this.broker.publish({ type: "browser_changed" }),
          onTabClosed: (tabId) => this.beforeAfter.clear(tabId),
          onSignInResumed: (info) => this.handleCleanSignInResumed(info),
          onAgentAction: (ev) =>
            this.broker.publish({
              type: "browser_action",
              action: {
                id: `bact_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                ...ev,
                timestamp: Date.now(),
              },
            }),
        });
    this.apps = new CustomAppPlatform(this.paths, this.store);
    this.drive = new NeevDrive(this.paths);
    this.fileIndex = new NeevFileIndexer(this.drive, this.store);
    this.vault = new NeevPasswordVault(this.paths.vaultPath);
    this.tools = new ToolRegistry({
      paths: this.paths,
      store: this.store,
      gate: this.gate,
      broker: this.broker,
      nodeTransport: this.nodeTransport,
      connectors: this.connectors,
      browser: this.browser,
      runBrowserCommand: (req) => this.runAgentBrowserCommand(req),
      apps: this.apps,
      drive: this.drive,
      searchDriveContent: (q, opts) => this.fileIndex.search(q, opts),
      vault: this.vault,
      blindFill: (opts) => blindFillActiveTab(this.buildBlindFillDeps(), opts),
      getListenUrl: () => this.listenUrl,
      getDeliverySurface: () => this.presence.deliverySurface(),
    });
    this.upstreamMcp = new UpstreamMcpProxy({
      store: this.store,
      creds: this.creds,
      gate: this.gate,
      broker: this.broker,
    });
    this.tools.setUpstreamProxy(this.upstreamMcp);
    const mcpStdioPath = resolve(dirname(fileURLToPath(import.meta.url)), "mcp/neev-mcp-stdio.ts");
    this.mcp = new NeevMcpGateway({
      tools: this.tools,
      connectors: this.connectors,
      liveEngine: this.liveEngine,
      upstream: this.upstreamMcp,
      store: this.store,
      broker: this.broker,
      stdioScriptPath: mcpStdioPath,
      getBaseUrl: () => this.listenUrl,
    });
    this.jobs = new JobManager({
      store: this.store,
      broker: this.broker,
      runners: this.runners,
      paths: this.paths,
      getIdentity: () => this.identity,
      getToolGuide: () => this.tools.renderCliGuide(),
      getRuntimeEnv: (origin, jobId) => this.runnerEnv(origin, null, jobId),
    });
    this.config = loadConfig(this.paths);
    this.identity = loadIdentity(this.paths);
    try {
      backfillV6StructuredCards(this.store, this.paths);
    } catch {
      // non-fatal one-time backfill
    }
    this.voice = new NeevVoiceEngine({
      modelsDir: this.paths.voiceModelsDir,
      activeModelId: this.config.voiceModel ?? "parakeet-tdt-0.6b-v3",
      onStatusChange: () => {
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
      },
    });
    this.embeddings = new NeevEmbeddingEngine(this.paths.embeddingModelsDir);
    if (!this.replayMode) {
      // Auto-enable lightweight local ONNX semantic embeddings (~23 MB) quietly in background on startup
      void this.embeddings
        .enableOnnx(this.store)
        .then(() => this.broker.publish({ type: "memory_changed" }))
        .catch(() => this.embeddings.syncIndex(this.store).catch(() => {}));
    } else {
      void this.embeddings.syncIndex(this.store).catch(() => {});
    }
    this.decisionModel = new GeminiDecisionClient(
      this.creds,
      () => this.config.decisionModelEnabled === true || (this.config.decisionModelEnabled !== false && this.config.activeRunner === "pi"),
    );
    this.autonomy = new AutonomyEngine({
      paths: this.paths,
      store: this.store,
      broker: this.broker,
      jobs: this.jobs,
      getConfig: () => this.config,
      getAgentName: () => this.identity.name,
      isUserAway: () => !this.presence.isActive(),
      decisionClient: this.decisionModel,
      embeddings: this.embeddings,
      safeMode: this.safeMode,
      onRunSleep: async () => {
        if (this.sleepRetryTimer) {
          clearTimeout(this.sleepRetryTimer);
          this.sleepRetryTimer = null;
        }
        const run = await this.enqueueMemoryJob("nightly_sleep", () =>
          runSmartSleepConsolidation(this.paths, this.store, {
            runLlm: this.makeFastLlmRunner({ tier: "active", timeoutMs: 90_000 }),
            topicRunLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 60_000 }),
            embeddings: this.embeddings,
            decisionClient: this.decisionModel,
            memoryBudgetTokens: this.config.memoryBudgetTokens ?? 8_000,
          }),
        );
        this.frontDesk?.invalidateSessions();
        this.publishPostSleepAlerts();
        if (run.notes.startsWith("LLM consolidation failed") && !this.stopping && !this.replayMode) {
          this.scheduleSleepRecoveryRetry();
        }
        return run;
      },
    });
    this.tools.setAutonomy(this.autonomy);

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

    // ─── Async Agent Engine: warm sessions + task queue + Front Desk ───
    this.sessions = new SessionManager({
      runners: this.runners,
      cwd: this.paths.workspaceDir,
      addDirs: () => [this.paths.home, this.binDir],
      env: (origin) => this.runnerEnv(origin, null, null),
      permissionMode: "auto",
      warmEnabled: () => this.config.warmSessions !== false && !this.replayMode,
      getApiBaseUrl: () => this.listenUrl,
      mcpStdioScript: mcpStdioPath,
      piSessionFactory: (opts) =>
        new PiAgentSession({
          creds: this.creds,
          tools: this.tools,
          store: this.store,
          drive: this.drive,
          getConfig: () => this.config,
          origin: opts.origin,
          model: opts.model,
          noTools: opts.noTools,
        }),
      log: (line) => {
        if (process.env.NEEV_ENGINE_DEBUG === "1") console.error(line);
      },
    });
    const doctor = () => this.runners.cachedDoctor;
    this.tasks = new TaskEngine({
      store: this.store,
      broker: this.broker,
      sessions: this.sessions,
      paths: this.paths,
      getConfig: () => this.config,
      getIdentity: () => this.identity,
      getToolGuide: () => this.tools.renderCliGuide(),
      getMemories: () => this.store.listMemories({ limit: 14 }),
      getRightWingContext: () => this.rightWingContext,
      getLockedUi: () => this.lockedUiElements,
      getDoctor: doctor,
      isUserAway: () => !this.presence.isActive(),
      raiseNeedsMe: (input) => {
        try {
          const item = this.createPresenceNeedsMe({
            category: "blocked_job",
            severity: "high",
            kind: "alert_escalation",
            title: input.title,
            impact: input.impact,
            recommendation: input.recommendation,
            primaryLabel: "Answer in chat",
            secondaryLabel: "Dismiss",
            rightTarget: { app: "home", label: "Open chat" },
            taskId: input.taskId,
            dedupeKey: `chat_catchup:${input.taskId}`,
            expiresAt: Date.now() + 6 * 3_600_000,
          });
          return item.id;
        } catch {
          return null;
        }
      },
      onRateLimited: (id) => {
        this.store.setRunnerCooldown(id, Date.now() + 10 * 60_000);
        void this.refreshNodeCapabilities();
      },
      onAuthExpired: (id, err) => {
        void this.handleProviderAuthExpired(id, err);
      },
      safeMode: this.safeMode,
      isAutonomousPaused: () => this.config.autonomousPaused,
      embeddings: this.embeddings,
      onCheckCompaction: () => void this.maybeAutoCompact(),
      onScheduleTaskFinished: (scheduleId, info) => this.autonomy.recordMissionTaskOutcome(scheduleId, info),
      onTaskSettled: (taskId) => {
        this.cancelBrowserHandoffsForTask(taskId);
        this.clearOAuthLoopTracker(taskId);
        this.browser.releaseTaskTab?.(taskId);
      },
    });
    this.memoryWatchdog = new MemoryWatchdog({
      browser: this.browser,
      clearBeforeAfter: () => this.beforeAfter.clear(),
      sleepIdleSessions: () => this.sessions.sleepIdleNow(),
    });
    this.frontDesk = new FrontDeskRuntime({
      store: this.store,
      broker: this.broker,
      sessions: this.sessions,
      tasks: this.tasks,
      paths: this.paths,
      getConfig: () => this.config,
      getIdentity: () => this.identity,
      getToolGuide: () => this.tools.renderCliGuide(),
      getMemories: () => this.store.listMemories({ limit: 14 }),
      getRightWingContext: () => this.rightWingContext,
      getLockedUi: () => this.lockedUiElements,
      getDoctor: doctor,
      onRateLimited: (id) => {
        this.store.setRunnerCooldown(id, Date.now() + 10 * 60_000);
        void this.refreshNodeCapabilities();
      },
      onAuthExpired: (id, err) => {
        void this.handleProviderAuthExpired(id, err);
      },
      embeddings: this.embeddings,
      decisionClient: this.decisionModel,
      onCheckCompaction: () => void this.maybeAutoCompact(),
      onTurnFinished: (userEvent, assistantReply) => {
        if (this.stopping || this.replayMode) return;
        void this.enqueueMemoryJob("instant_capture", async () => {
          const out = await runInstantTurnCapture(this.store, this.paths, userEvent, assistantReply, {
            runLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 35_000 }),
            embeddings: this.embeddings,
            decisionClient: this.decisionModel,
          });
          if (out.memoriesSaved > 0 || out.decisionsSaved > 0 || out.commitmentsSaved > 0 || out.peopleUpdated > 0) {
            this.frontDesk?.invalidateSessions();
            this.broker.publish({ type: "memory_changed" });
          }
        }).catch(() => {});
      },
    });
    this.autonomy.setTaskSink((schedule) => {
      const prompt = this.buildMissionWakeUpPrompt(schedule);
      const task = this.tasks.create({
        prompt,
        title: `[Schedule] ${schedule.name}`,
        origin: "schedule",
        ...(schedule.runnerId ? { providerId: schedule.runnerId } : {}),
        scheduleId: schedule.id,
      });
      return task;
    });
    this.autonomy.setProactiveSink(({ title, prompt }) => {
      return this.tasks.create({
        prompt,
        title,
        origin: "autonomous",
        announce: false,
      });
    });
    this.autonomy.setTriggerTaskSink(({ title, prompt }) => {
      return this.tasks.create({
        prompt,
        title,
        origin: "autonomous",
        announce: false,
      });
    });
    this.mcpWatchers = new McpWatcherEngine({
      store: this.store,
      invokeMcpTool: async (serverId, toolName, args) => {
        if (serverId === "builtin") {
          const out = await this.tools.invoke(toolName, args, { origin: "autonomous", waitForApproval: false });
          return { ok: out.ok, data: out.data, error: out.error };
        }
        const out = await this.upstreamMcp.invokeQualifiedTool(`${serverId}__${toolName}`, args, {
          origin: "autonomous",
          waitForApproval: false,
        });
        return { ok: out.ok, data: out.data, error: out.error };
      },
      onEvent: (ev) => this.liveEngine.emitEvent(ev),
      onChanged: () => this.broker.publish({ type: "autonomy_changed" }),
    });
    this.autonomy.setMcpWatchers(this.mcpWatchers);
    this.needsMe = new NeedsMeEngine({
      paths: this.paths,
      store: this.store,
      broker: this.broker,
      tools: this.tools,
      tasks: this.tasks,
      autonomy: this.autonomy,
      embeddings: this.embeddings,
      decisionClient: this.decisionModel,
    });
  }

  /** Builds a stateful Living Mission Wake-Up Brief injected into scheduled worker runs. */
  private buildMissionWakeUpPrompt(schedule: ScheduleRule): string {
    const runs = this.store.listScheduleRuns(schedule.id, 3);
    const kind = schedule.kind ?? "recurring";
    const deliveryMode = schedule.deliveryMode ?? "always_chat";
    const lines: string[] = [
      "[LIVING AUTONOMOUS MISSION WAKE-UP]",
      `MISSION ID: ${schedule.id}`,
      `TITLE: ${schedule.name}`,
      `KIND: ${kind} · CADENCE: ${describeIntervalSpec(schedule.intervalSpec, schedule.cronExpr)} · RUN #${schedule.runCount + 1}${schedule.maxRuns ? ` of ${schedule.maxRuns}` : ""}`,
    ];
    if (schedule.expiresAt) {
      lines.push(`DEADLINE: ${new Date(schedule.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC`);
    }
    if (schedule.stopCondition) {
      lines.push(`STOP CONDITION: ${schedule.stopCondition}`);
    }
    lines.push(`DELIVERY MODE: ${deliveryMode}`);
    if (deliveryMode === "diff_only") {
      lines.push(
        `SILENCE RULE (diff_only): Compare your fresh findings against PREVIOUS STATE below. If NOTHING materially changed, call mission_manage(action="update_state", id="${schedule.id}", statePatch={...}, summary="No change", diffDetected=false) (and optionally action="reschedule" to tune wakeInHours) and reply with EXACTLY: NO_ACTION`,
      );
    } else if (deliveryMode === "draft_and_ask") {
      lines.push(
        "DRAFT & ASK RULE: Prepare clear drafts or proposals and ask the user for approval before sending anything externally.",
      );
    }
    if (schedule.stateJson && Object.keys(schedule.stateJson).length > 0) {
      lines.push(`PREVIOUS STATE (stateJson): ${JSON.stringify(schedule.stateJson).slice(0, 2200)}`);
    }
    if (runs.length > 0) {
      const recentText = runs
        .map((r) => `- ${new Date(r.ranAt).toISOString().slice(0, 16).replace("T", " ")} [${r.outcome}] ${r.summary.slice(0, 140)}`)
        .join("\n");
      lines.push(`RECENT RUN HISTORY:\n${recentText}`);
    }
    lines.push(
      `MISSION CONTROLS: Use mission_manage with id="${schedule.id}" to update_state (save new baseline/progress), reschedule (adapt wakeInHours), resolve (if the stop condition is now satisfied!), or escalate (if blocked and needs user decision).`,
      "",
      "--- MISSION INSTRUCTIONS ---",
      schedule.prompt,
    );
    return lines.join("\n");
  }

  private runnerEnv(origin: EventOrigin, turnId: string | null, jobId: string | null): Record<string, string> {
    return {
      PATH: `${this.binDir}${delimiter}${process.env.PATH ?? ""}`,
      NEEV_HOME: this.paths.home,
      NEEV_BIN_DIR: this.binDir,
      NEEV_API_URL: this.listenUrl,
      NEEV_MCP_URL: `${this.listenUrl}/mcp`,
      ...(this.socketPath ? { NEEV_SOCKET_PATH: this.socketPath } : {}),
      NEEV_ORIGIN: origin,
      ...(turnId ? { NEEV_TURN_ID: turnId } : {}),
      ...(jobId ? { NEEV_JOB_ID: jobId, NEEV_TASK_ID: jobId } : {}),
    };
  }

  private async refreshNodeCapabilities(): Promise<void> {
    if (this.stopping) return;
    try {
      const doctor = await this.runners.runDoctor();
      if (this.stopping) return;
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
      this.autoResolveRestoredAuthNeedsMe(doctor);
    } catch {
      // ignore if daemon is shutting down
    }
  }

  private autoResolveRestoredAuthNeedsMe(doctor: { id: RunnerId; installed: boolean; authenticated: boolean }[]): void {
    const restoredIds = new Set(
      doctor.filter((r) => r.installed && r.authenticated).map((r) => `neev://reconnect/${r.id}`),
    );
    if (restoredIds.size === 0) return;
    let resolvedAny = false;
    for (const item of this.store.listNeedsMeItems()) {
      if (item.source === "custom" && item.status === "open" && item.rightTarget?.pathOrUrl && restoredIds.has(item.rightTarget.pathOrUrl)) {
        this.store.decideNeedsMeItem(item.id, "resolved");
        resolvedAny = true;
      }
    }
    if (resolvedAny) {
      this.broker.publish({ type: "needs_me_changed" });
    }
  }

  /**
   * Unified presence-aware NeedsMe creator:
   * - Active in Neev (web / desktop / mobile) -> `surface: "chat"` + inline `role: "needs_me"` chat card
   *   (unless `skipChatEvent: true`, e.g. browser handoff which posts its own ChatBrowserHandoffCard).
   * - Away from Neev -> `surface: "away_desk"` so Chat stays clean and the Left Catch-Up Desk greets the founder on return.
   */
  private createPresenceNeedsMe(
    input: Parameters<NeevStore["createNeedsMeItem"]>[0],
    opts?: { skipChatEvent?: boolean },
  ) {
    const surface: NeedsMeDeliverySurface = input.surface ?? this.presence.deliverySurface();
    const item = this.store.createNeedsMeItem({ ...input, surface });
    if (surface === "chat" && !opts?.skipChatEvent) {
      this.store.appendEvent({
        origin: "interactive",
        role: "needs_me",
        content: item.title,
        meta: {
          needsMeId: item.id,
          needsMeKind: item.kind,
          title: item.title,
          ...(item.taskId ? { taskId: item.taskId } : {}),
        },
      });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
    }
    this.broker.publish({ type: "needs_me_changed", itemId: item.id });
    return item;
  }

  /**
   * Builds the live "While You Were Away" briefing snapshot served on `/api/bootstrap` and `/api/away-brief`.
   * Contains ONLY open items created while away (`surface === "away_desk"`), plus quietly handled receipts.
   */
  buildAwayBrief(): AwayBriefSnapshot {
    const snap = this.presence.getSnapshot();
    const allOpen = this.store.listNeedsMeItems();
    const awayItems = allOpen.filter((item) => item.surface === "away_desk");

    const dismissedAtRaw = this.store.getKv("away_quiet_dismissed_at");
    const dismissedAt = dismissedAtRaw ? Number(dismissedAtRaw) : 0;
    const lookbackStart =
      snap.awaySince !== null
        ? snap.awaySince
        : snap.lastAwayDurationMs > 0
          ? Date.now() - Math.max(snap.lastAwayDurationMs, 30 * 60_000)
          : awayItems.length > 0
            ? Math.min(...awayItems.map((i) => i.createdAt)) - 30 * 60_000
            : Date.now() - 12 * 3_600_000;
    const quietSince = Math.max(lookbackStart, Number.isFinite(dismissedAt) ? dismissedAt : 0);
    const quietHandled = awayItems.length > 0 || snap.lastAwayDurationMs > 0
      ? this.store.listQuietHandledSince(quietSince, 10)
      : [];

    const summaryParts: string[] = [];
    if (quietHandled.length > 0) {
      summaryParts.push(`Handled ${quietHandled.length} update${quietHandled.length === 1 ? "" : "s"} quietly.`);
    }
    if (awayItems.length > 0) {
      summaryParts.push(
        `${awayItems.length} ${awayItems.length === 1 ? "item needs" : "items need"} your call.`,
      );
    } else if (quietHandled.length === 0) {
      summaryParts.push("All clear — nothing queued while you were away.");
    }

    return {
      presence: snap.presence,
      activeClientCount: snap.activeClientCount,
      awaySince: snap.awaySince,
      lastAwayDurationMs: snap.lastAwayDurationMs,
      awayItems,
      quietHandled,
      summaryLine: summaryParts.join(" "),
    };
  }

  async handleProviderAuthExpired(runnerId: RunnerId, reason?: string): Promise<void> {
    if (this.stopping || runnerId === "replay") return;
    // 1) Drop any stale warm ACP/CLI process holding expired credentials
    this.sessions.resetProvider(runnerId);
    this.frontDesk.invalidateSessions();
    // 2) Refresh live doctor status so UI badges flip immediately
    void this.refreshNodeCapabilities();
    // 3) Raise ONE deduplicated Needs Me reconnect card
    const targetUrl = `neev://reconnect/${runnerId}`;
    const existing = this.store
      .listNeedsMeItems()
      .find((item) => item.source === "custom" && item.status === "open" && item.rightTarget?.pathOrUrl === targetUrl);
    const label =
      runnerId in PROVIDER_CATALOG
        ? PROVIDER_CATALOG[runnerId as SetupBrainId].label
        : runnerId;
    if (!existing) {
      this.createPresenceNeedsMe({
        category: "ops_exception",
        severity: "high",
        title: `Reconnect ${label} session`,
        impact: reason
          ? `${label} authentication expired (${reason.slice(0, 140)}).`
          : `${label} authentication expired — re-sign in so ${this.identity.name} can keep using it.`,
        recommendation: `Click Reconnect to sign back in directly, or run \`neev auth login ${runnerId}\` in terminal.`,
        primaryLabel: "Reconnect",
        secondaryLabel: "Dismiss",
        rightTarget: { app: "home", label: `Reconnect ${runnerId}`, pathOrUrl: targetUrl },
      });
    }
    if (!this.presence.isActive() && !this.replayMode) {
      sendDesktopNotification({
        title: `${this.identity.name} · Reconnect ${label}`,
        body: `Your ${label} session expired. Click Reconnect in Neev or run \`neev auth login ${runnerId}\`.`,
        urgency: "normal",
        dedupeKey: `auth-expired:${runnerId}`,
      });
    }
  }

  async handleProviderAuthRestored(runnerId?: RunnerId) {
    if (runnerId) {
      this.sessions.resetProvider(runnerId);
    } else {
      for (const id of ["agy", "codex", "claude", "pi"] as const) {
        this.sessions.resetProvider(id);
      }
    }
    this.frontDesk.invalidateSessions();
    const doctor = await this.runners.runDoctor();
    this.broker.publish({ type: "doctor_updated", runners: doctor });
    this.autoResolveRestoredAuthNeedsMe(doctor);
    return doctor;
  }

  private voiceExtForMime(mimeType: string): string {
    const lower = mimeType.toLowerCase();
    if (lower.includes("wav")) return "wav";
    if (lower.includes("ogg")) return "ogg";
    if (lower.includes("mp4") || lower.includes("m4a")) return "m4a";
    return "webm";
  }

  private voiceMimeForExt(ext: string): string {
    const lower = ext.toLowerCase();
    if (lower === ".wav") return "audio/wav";
    if (lower === ".ogg") return "audio/ogg";
    if (lower === ".m4a" || lower === ".mp4") return "audio/mp4";
    return "audio/webm";
  }

  private findVoiceClipPath(voiceId: string): string | null {
    if (!/^vc_[a-f0-9]+$/.test(voiceId)) return null;
    for (const ext of ["webm", "wav", "ogg", "m4a"]) {
      const p = join(this.paths.voiceClipsDir, `${voiceId}.${ext}`);
      if (existsSync(p)) return p;
    }
    return null;
  }

  private async handleVoiceChatTurn(body: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
    if (!audioBase64) {
      sendJson(res, 400, { error: "audioBase64 is required." });
      return;
    }
    const mimeType = typeof body.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "audio/webm";
    const durationMs = typeof body.durationMs === "number" && Number.isFinite(body.durationMs) ? Math.max(0, Math.round(body.durationMs)) : 0;
    const peaks = Array.isArray(body.peaks)
      ? body.peaks.slice(0, 48).map((n) => (typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0.05, Number(n.toFixed(2)))) : 0.15))
      : [];
    const offRecord = body.offRecord === true;
    const targetTaskId = typeof body.targetTaskId === "string" && body.targetTaskId.trim() ? body.targetTaskId.trim() : null;
    const parsedRunner = RunnerIdSchema.safeParse(body.runnerId ?? this.config.activeRunner);
    const runnerId: RunnerId = parsedRunner.success ? parsedRunner.data : this.config.activeRunner;
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const feedbackChips = Array.isArray(body.feedbackChips) ? (body.feedbackChips as UiFeedbackChip[]) : [];
    const attachedPrefix = typeof body.attachedPrefix === "string" ? body.attachedPrefix : "";

    const rawBytes = Buffer.from(audioBase64, "base64");
    if (rawBytes.length < 100) {
      sendJson(res, 400, { error: "Voice recording is too short or empty." });
      return;
    }

    const voiceId = `vc_${randomBytes(6).toString("hex")}`;
    const ext = this.voiceExtForMime(mimeType);
    const clipPath = join(this.paths.voiceClipsDir, `${voiceId}.${ext}`);
    mkdirSync(this.paths.voiceClipsDir, { recursive: true });
    writeFileSync(clipPath, rawBytes);

    this.lastInteractiveAt = Date.now();
    if (this.store.resolveChatCatchupNeedsMe(this.lastInteractiveAt) > 0) {
      this.broker.publish({ type: "needs_me_changed" });
    }
    const modelReady = this.voice.isModelInstalled();
    const voiceMeta: VoiceClipMeta = {
      id: voiceId,
      audioUrl: `/api/voice/clips/${voiceId}`,
      mimeType,
      durationMs,
      peaks,
      status: modelReady ? "transcribing" : "needs_setup",
      transcript: null,
      modelId: this.voice.getActiveModelId(),
    };

    const userEvent = this.store.appendEvent({
      origin: "interactive",
      role: "user",
      content: "Voice message",
      runnerId,
      model: model || this.config.activeModel,
      offRecord,
      meta: {
        voice: voiceMeta,
        ...(targetTaskId ? { targetTaskId } : {}),
        ...(attachedPrefix ? { attachedPrefix } : {}),
      },
    });
    this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });

    sendJson(res, 202, {
      ok: true,
      userEvent,
      voiceId,
      status: voiceMeta.status,
    });

    if (modelReady) {
      void this.transcribeAndRouteVoiceEvent(userEvent.id, clipPath, {
        offRecord,
        runnerId,
        model,
        feedbackChips,
        targetTaskId,
        attachedPrefix,
      });
    }
  }

  private async transcribeAndRouteVoiceEvent(
    eventId: string,
    clipPath: string,
    opts: {
      offRecord: boolean;
      runnerId: RunnerId;
      model: string;
      feedbackChips: UiFeedbackChip[];
      targetTaskId: string | null;
      attachedPrefix: string;
    },
  ): Promise<void> {
    const existing = this.store.getEvent(eventId);
    if (!existing) return;
    const prevMeta = (existing.meta ?? {}) as Record<string, unknown>;
    const prevVoice = (prevMeta.voice ?? {}) as VoiceClipMeta;

    try {
      const result = await this.voice.transcribeFile(clipPath);
      if (!result.speechDetected || !result.text) {
        this.store.updateEvent(eventId, {
          meta: {
            ...prevMeta,
            voice: {
              ...prevVoice,
              status: "error",
              error: "No speech detected — check your microphone or tap Retry.",
              modelId: result.modelId,
              transcribeMs: result.transcribeMs,
            },
          },
        });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        return;
      }

      const transcript = result.text;
      const updated = this.store.updateEvent(eventId, {
        content: transcript,
        meta: {
          ...prevMeta,
          voice: {
            ...prevVoice,
            status: "ready",
            transcript,
            modelId: result.modelId,
            transcribeMs: result.transcribeMs,
            error: undefined,
          },
        },
      });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });

      const outgoingText = opts.attachedPrefix ? `${opts.attachedPrefix}${transcript}` : transcript;
      if (opts.targetTaskId && opts.feedbackChips.length === 0 && !opts.offRecord) {
        const task = this.tasks.deliverNote(opts.targetTaskId, outgoingText, eventId);
        if (task) {
          this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
          return;
        }
      }

      if (updated) {
        this.frontDesk.submit({
          userEvent: updated,
          text: outgoingText,
          origin: "interactive",
          offRecord: opts.offRecord,
          runnerId: opts.runnerId,
          model: opts.model,
          feedbackChips: opts.feedbackChips,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.updateEvent(eventId, {
        meta: {
          ...prevMeta,
          voice: {
            ...prevVoice,
            status: this.voice.isModelInstalled() ? "error" : "needs_setup",
            error: message,
          },
        },
      });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
    } finally {
      // Guarantee off-record voice audio is deleted on ALL paths (success, silence, or error).
      if (opts.offRecord && existsSync(clipPath)) {
        try {
          unlinkSync(clipPath);
        } catch {
          // ignore
        }
      }
    }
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
    if (origin === "interactive") {
      this.lastInteractiveAt = Date.now();
      if (this.store.resolveChatCatchupNeedsMe(this.lastInteractiveAt) > 0) {
        this.broker.publish({ type: "needs_me_changed" });
      }
    }

    // Explicit mid-turn steering of the running Front Desk answer.
    if (body.steer === true) {
      const active = this.frontDesk.activeState;
      const steered = this.frontDesk.steer(text);
      if (active && steered) {
        this.store.appendEvent({ origin, role: "steer", content: text, topicId: null, offRecord: body.offRecord === true });
        this.broker.publish({ type: "turn_steered", turnId: steered.turnId, note: text });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 202, { ok: true, steered: true, turnId: steered.turnId });
        return;
      }
      // Nothing running → treat as a normal message below.
    }

    const parsedRunner = RunnerIdSchema.safeParse(body.runnerId ?? this.config.activeRunner);
    const runnerId: RunnerId = parsedRunner.success ? parsedRunner.data : this.config.activeRunner;
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const offRecord = body.offRecord === true;

    const userEvent = this.store.appendEvent({
      origin,
      role: "user",
      content: text,
      runnerId,
      model: model || this.config.activeModel,
      offRecord,
    });
    this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });

    const feedbackChips = Array.isArray(body.feedbackChips) ? (body.feedbackChips as UiFeedbackChip[]) : [];
    // Never block: the Front Desk routes (answer / new task / note to task) asynchronously over SSE.
    const intake = this.frontDesk.submit({ userEvent, text, origin, offRecord, runnerId, model, feedbackChips });
    sendJson(res, 202, {
      ok: true,
      userEvent,
      queued: intake.queued,
      position: intake.position,
      turnId: this.frontDesk.activeState?.turnId ?? null,
    });
  }
  private resolveActiveTaskId(explicitTaskId?: string | null): string | null {
    if (explicitTaskId && explicitTaskId.trim()) return explicitTaskId.trim();
    try {
      const running = this.store.listAgentTasks({ statuses: ["running"], limit: 2 });
      if (running.length === 1) return running[0]!.id;
    } catch {
      // ignore
    }
    return null;
  }

  private verifyHumanRequest(req: IncomingMessage): boolean {
    const callerHdr = String(req.headers["x-neev-caller"] ?? "").toLowerCase();
    if (callerHdr === "agent") return false;
    if (String(req.headers["x-neev-ui"] ?? "") === "1") return true;
    const origin = String(req.headers.origin ?? "");
    const referer = String(req.headers.referer ?? "");
    const check = origin || referer;
    if (!check) return false;
    return (
      check.startsWith(this.listenUrl) ||
      check.startsWith("http://127.0.0.1:") ||
      check.startsWith("http://localhost:") ||
      check.startsWith("app://") ||
      check.startsWith("file://")
    );
  }

  private extractSafeDomain(rawUrl?: string): string | undefined {
    if (!rawUrl) return undefined;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
      return u.hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }

  private getBrowserStatusWithHandoff() {
    const base = this.browser.status();
    const first = [...this.activeBrowserHandoffs.values()][0];
    return {
      ...base,
      activeHandoff: first
        ? {
            needsMeId: first.needsMeId,
            tabId: first.tabId ?? null,
            reason: first.reason,
            url: first.url,
            handoffMode: first.handoffMode,
            authMethod: first.authMethod ?? null,
            appName: first.appName ?? null,
            startedAt: first.startedAt,
            expiresAt: first.expiresAt,
          }
        : null,
    };
  }

  private classifyHandoffMode(
    wall: string | undefined,
    authMethod: string | undefined,
    canOpenCleanChrome: boolean,
  ): "oauth" | "password" | "otp" | "guided" {
    if (canOpenCleanChrome || wall === "oauth" || (authMethod && /_oauth$/i.test(authMethod))) return "oauth";
    if (wall === "2fa") return "otp";
    if (wall === "signin" || wall === "login") return "password";
    return "guided";
  }

  private startGuidedAutoCloseWatcher(handoffKey: string, tabId: string | undefined, initialUrl: string): ReturnType<typeof setInterval> | undefined {
    if (!tabId || this.replayMode) return undefined;
    let cleanStreak = 0;
    const timer = setInterval(() => {
      const entry = this.activeBrowserHandoffs.get(handoffKey);
      if (!entry) {
        clearInterval(timer);
        return;
      }
      const tab = this.browser.status().tabs.find((t) => t.id === tabId);
      if (!tab) return;
      // Fast check: did URL navigate away from a challenge/login/captcha screen, OR did captcha/challenge clear?
      void this.browser
        .evalInTab<{ cleared: boolean }>(
          tabId,
          `(() => {
            const href = location.href || "";
            const text = (document.body?.innerText || "").slice(0, 2500);
            const hasCaptcha = Boolean(
              document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], #cf-challenge-running, .g-recaptcha')
            ) || /verify you are human|i'm not a robot|security check|just a moment/i.test(text);
            const urlChanged = ${JSON.stringify(initialUrl)} && href !== ${JSON.stringify(initialUrl)} && !/captcha|challenge|checkpoint|verify/i.test(href);
            return { cleared: Boolean(urlChanged || !hasCaptcha) };
          })()`,
          "vault",
        )
        .then((res) => {
          if (res?.cleared) {
            cleanStreak++;
            if (cleanStreak >= 2 && this.activeBrowserHandoffs.has(handoffKey)) {
              clearInterval(timer);
              this.completeBrowserHandoff(tabId, { note: "Verification passed — auto-closed cleanly" });
            }
          } else {
            cleanStreak = 0;
          }
        })
        .catch(() => {});
    }, 1500);
    timer.unref?.();
    return timer;
  }

  private checkConnectorFirstBlock(
    req: BrowserCommandRequest,
    safeArgs: Record<string, unknown>,
  ): BrowserCommandResult | null {
    if (req.verb !== "open" || safeArgs.forceBrowser === true) return null;
    const rawUrl = String(safeArgs.url ?? safeArgs.target ?? "").trim();
    const domain = this.extractSafeDomain(rawUrl);
    if (!domain) return null;

    if (domain === "mail.google.com" || domain === "inbox.google.com") {
      const enabled = this.connectors.isPackEnabled("google-mail");
      const connected =
        this.connectors.hasGoogleScope("gmail") ||
        (this.connectors.getMailData().messages?.length ?? 0) > 0;
      if (enabled && connected) {
        return {
          ok: false,
          verb: req.verb,
          error: "Blocked: Gmail is connected via native connector.",
          text: "Blocked: Gmail is already connected via Neev's native Gmail connector. Use `gmail_list`, `gmail_read`, `gmail_send` (supports native MIME attachments), `gmail_create_draft`, or `gmail_modify` instead of opening mail.google.com in the browser.",
        };
      }
    }

    if (domain === "calendar.google.com") {
      const enabled = this.connectors.isPackEnabled("google-calendar");
      const connected =
        this.connectors.hasGoogleScope("calendar") ||
        (this.connectors.getCalendarData().events?.length ?? 0) > 0;
      if (enabled && connected) {
        return {
          ok: false,
          verb: req.verb,
          error: "Blocked: Google Calendar is connected via native connector.",
          text: "Blocked: Google Calendar is already connected via Neev's native Calendar connector. Use `calendar_list`, `calendar_create`, or `calendar_update` instead of opening calendar.google.com in the browser.",
        };
      }
    }

    return null;
  }

  private async runAgentBrowserCommand(
    req: BrowserCommandRequest & { bypassRiskGuard?: boolean },
  ): Promise<BrowserCommandResult> {
    const taskId = this.resolveActiveTaskId(req.taskId) ?? undefined;
    const caller = req.caller === "user" ? "user" : "agent";
    let safeArgs = req.args ? { ...req.args } : {};
    // Prevent untrusted agent callers from forging `confirmed: true` to bypass pre-click risk gates
    if (caller !== "user" && !req.bypassRiskGuard && safeArgs.confirmed === true) {
      delete safeArgs.confirmed;
    }

    // 0. Connector-First Guardrail: block agents from opening Gmail/Calendar in Chromium when native connectors are active
    if (caller === "agent") {
      const blocked = this.checkConnectorFirstBlock(req, safeArgs);
      if (blocked) return blocked;
    }

    const out = await this.browser.execCommand({
      verb: req.verb,
      args: safeArgs,
      tabId: req.tabId,
      taskId,
      caller,
    });

    const activeTabObj = this.browser.status().tabs.find((t) => t.id === out.tabId);

    // 1. Pre-click safety guard (money/checkout/delete/send) -> Needs Me action_approval with executable onApprove
    if (out.riskyAction) {
      const item = this.store.createNeedsMeItem({
        category: out.riskyAction.kind === "money" ? "money_commitment" : "blocked_job",
        severity: "high",
        kind: "action_approval",
        surface: this.presence.deliverySurface(),
        title: `Approve browser action: ${out.riskyAction.label}`,
        impact: out.riskyAction.reason,
        recommendation:
          "Review the highlighted page in WEB. Click Approve to perform this single click, or Decline to cancel.",
        primaryLabel: "Approve & Click",
        secondaryLabel: "Decline",
        taskId: taskId ?? null,
        onApprove: {
          mode: "invoke_tool",
          toolName: "browser_cmd",
          args: {
            verb: req.verb,
            args: { ...safeArgs, confirmed: true },
            ...(out.tabId ? { tabId: out.tabId } : {}),
          },
        },
        rightTarget: {
          app: "browser",
          label: "Inspect in Browser",
          ...(out.riskyAction.url ? { pathOrUrl: out.riskyAction.url } : {}),
        },
      });
      this.broker.publish({ type: "needs_me_changed", itemId: item.id });
      this.broker.publish({
        type: "browser_open_requested",
        reason: out.riskyAction.reason,
        ...(out.riskyAction.url ? { url: out.riskyAction.url } : {}),
        tabId: out.tabId,
        handoffToUser: false,
        interactive: true,
        viewportKind: "handoff",
        title: activeTabObj?.title || undefined,
        needsMeId: item.id,
      });
      out.data = { ...(out.data ?? {}), needsMeId: item.id };
      return out;
    }

    // 2. Automatic Human Handoff (CAPTCHA / 2FA / Sign-in / Google OAuth / request-auth)
    if (out.challenge?.detected) {
      const authMethod =
        out.challenge.oauthProvider === "google"
          ? "google_oauth"
          : out.challenge.oauthProvider === "microsoft"
            ? "microsoft_oauth"
            : out.challenge.oauthProvider === "apple"
              ? "apple_oauth"
              : out.challenge.oauthProvider === "github"
                ? "github_oauth"
                : out.challenge.wall === "oauth"
                  ? "google_oauth"
                  : out.challenge.wall ?? "login";
      const dataUrl = typeof out.data?.url === "string" && /^https?:\/\//i.test(out.data.url.trim()) ? out.data.url.trim() : "";
      const activeUrl = activeTabObj?.url && activeTabObj.url !== "about:blank" ? activeTabObj.url : "";
      const pageUrl = dataUrl || activeUrl || activeTabObj?.url || "";
      const domain = this.extractSafeDomain(pageUrl);
      const appName =
        (typeof out.data?.appName === "string" && out.data.appName.trim()) ||
        (activeTabObj?.title && activeTabObj.title !== "about:blank" ? activeTabObj.title : "") ||
        domain ||
        "Website";
      const canOpenCleanChrome = Boolean(
        out.challenge.canOpenCleanChrome ||
          authMethod === "google_oauth" ||
          authMethod === "microsoft_oauth" ||
          authMethod === "apple_oauth",
      );
      const handoffMode = this.classifyHandoffMode(out.challenge.wall, authMethod, canOpenCleanChrome);

      // OAuth Loop Breaker: if the founder ALREADY completed OAuth handoff on this (taskId, domain)
      // 2+ times within 3 minutes and the site is STILL showing a login wall, break the loop immediately
      // instead of spamming endless chat cards & Needs Me prompts!
      if (handoffMode === "oauth" && domain) {
        const loopKey = `${taskId || "global"}:${domain}`;
        const prevLoop = this.recentOAuthHandoffs.get(loopKey);
        if (prevLoop && prevLoop.count >= 2 && Date.now() - prevLoop.lastAt < 3 * 60_000) {
          out.ok = false;
          out.challenge = undefined;
          out.error = `OAuth loop guard triggered for ${domain} after ${prevLoop.count} sign-in attempts.`;
          out.data = { ...(out.data ?? {}), oauthLoopBlocked: true, domain, attempts: prevLoop.count };
          out.text = `[OAUTH LOOP GUARD] Already completed ${prevLoop.count} sign-in handoff(s) for ${domain} in this task, but ${domain} is still showing a login wall (session cookies did not stick). STOP opening ${domain} login pages or calling request-auth again. Use an alternative public source/web search or report clearly to the founder that ${domain} sign-in did not persist.`;
          return out;
        }
      }

      const item = this.store.createNeedsMeItem({
        category: "blocked_job",
        severity: "high",
        kind: "human_handoff",
        surface: this.presence.deliverySurface(),
        title: `Browser needs you (${(out.challenge.wall ?? "verification").toUpperCase()}): ${out.challenge.reason}`,
        impact: "Kiran paused browser automation and switched the tab to You Driving.",
        recommendation:
          out.challenge.handoffPrompt ||
          "Complete sign-in or verification in the Right Browser, then click Done — Hand Back.",
        primaryLabel: "Done — Resume Kiran",
        secondaryLabel: "Dismiss",
        taskId: taskId ?? null,
        payload: {
          handoff: {
            wall: out.challenge.wall ?? "verification",
            url: pageUrl,
            instructions: out.challenge.handoffPrompt || out.challenge.reason,
            authMethod,
            appName,
            ...(domain ? { domain } : {}),
            ...(out.challenge.scopes?.length ? { scopes: out.challenge.scopes } : {}),
            ...(out.tabId ? { tabId: out.tabId } : {}),
            canOpenCleanChrome,
          },
        },
        onApprove: taskId ? { mode: "resume_task", taskId } : { mode: "notify_only" },
        rightTarget: {
          app: "browser",
          label: "Open Browser",
          ...(pageUrl ? { pathOrUrl: pageUrl } : {}),
        },
      });
      const waitMs =
        safeArgs.noWait === true
          ? 0
          : typeof safeArgs.waitMs === "number" && Number.isFinite(safeArgs.waitMs)
            ? Math.max(0, Math.min(10 * 60_000, safeArgs.waitMs))
            : this.browserHandoffWaitMs;
      const startedAt = Date.now();
      const handoffKey = out.tabId || "active";
      const existingHandoff = this.activeBrowserHandoffs.get(handoffKey);
      if (existingHandoff?.autoWatcher) clearInterval(existingHandoff.autoWatcher);
      const handoffReason = out.challenge.handoffPrompt || out.challenge.reason || "Quick human step needed";
      const handoffEntry = {
        needsMeId: item.id,
        taskId,
        tabId: out.tabId,
        url: pageUrl,
        reason: handoffReason,
        handoffMode,
        authMethod,
        appName,
        startedAt,
        expiresAt: startedAt + Math.max(waitMs, 60_000),
        autoWatcher: handoffMode === "guided" ? this.startGuidedAutoCloseWatcher(handoffKey, out.tabId, pageUrl) : undefined,
        waiters: existingHandoff?.waiters ?? [],
      };
      this.activeBrowserHandoffs.set(handoffKey, handoffEntry);

      // Post a compact Chat-Native Handoff Card right into the timeline (Zero-Leak Password / OTP / 1-Click OAuth / Guided)
      const chatCardCopy =
        handoffMode === "password"
          ? `Need a quick sign-in on ${domain || appName} — drop your login below (encrypted straight to Vault, browser stays hidden).`
          : handoffMode === "otp"
            ? `Need the verification code for ${domain || appName} — enter it below and I'll continue in the background.`
            : handoffMode === "oauth"
              ? `${appName} uses quick sign-in — tap below to authenticate in 1 click (browser stays hidden).`
              : `Quick human check on ${domain || appName} — opened a focused action sheet on the right (auto-closes when done).`;
      this.store.appendEvent({
        origin: "interactive",
        role: "assistant",
        content: chatCardCopy,
        offRecord: false,
        meta: {
          browserHandoff: {
            needsMeId: item.id,
            mode: handoffMode,
            tabId: out.tabId ?? null,
            domain: domain ?? appName,
            appName,
            url: pageUrl,
            reason: handoffReason,
            authMethod,
            canOpenCleanChrome,
          },
        },
      });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
      this.broker.publish({ type: "needs_me_changed", itemId: item.id });
      this.broker.publish({ type: "browser_changed" });

      // Invisible-Browser Principle: ONLY open the right Guided Action Sheet for visual human-only steps ("guided").
      // Password, OTP, and 1-Click Google OAuth are handled cleanly right inside Chat without opening the heavy browser!
      if (handoffMode === "guided") {
        this.broker.publish({
          type: "browser_open_requested",
          reason: handoffReason,
          ...(pageUrl ? { url: pageUrl } : {}),
          tabId: out.tabId,
          handoffToUser: true,
          interactive: true,
          viewportKind: "handoff",
          title: activeTabObj?.title || undefined,
          needsMeId: item.id,
          authMethod,
        });
      }
      out.data = { ...(out.data ?? {}), needsMeId: item.id, authMethod, handoffMode };

      // True server-side blocking pause: freeze the agent tool call while the founder drives
      // so the agent cannot fight for control, and resume immediately inside this same turn
      // once the founder clicks "Done — Hand Back" (or closes Clean Chrome Sign-In).
      if (waitMs > 0) {
        const waited = await new Promise<{
          completed: boolean;
          note?: string;
          viaCleanChrome?: boolean;
          timedOut?: boolean;
          cancelled?: boolean;
        }>((resolveWait) => {
          const timer = setTimeout(() => {
            const idx = handoffEntry.waiters.indexOf(onDone);
            if (idx >= 0) handoffEntry.waiters.splice(idx, 1);
            resolveWait({ completed: false, timedOut: true });
          }, waitMs);
          timer.unref?.();
          const onDone = (res: {
            completed: boolean;
            note?: string;
            viaCleanChrome?: boolean;
            timedOut?: boolean;
            cancelled?: boolean;
          }) => {
            clearTimeout(timer);
            resolveWait(res);
          };
          handoffEntry.waiters.push(onDone);
        });
        if (waited.cancelled) {
          out.ok = false;
          out.challenge = undefined;
          out.error = "Task cancelled by founder";
          out.data = { ...(out.data ?? {}), handoffCancelled: true };
          out.text = "[Browser Handoff Cancelled] Founder cancelled this task — stop all further browser or tool calls immediately.";
          return out;
        }
        if (waited.completed) {
          out.ok = true;
          out.challenge = undefined;
          out.data = { ...(out.data ?? {}), handoffCompleted: true, viaCleanChrome: Boolean(waited.viaCleanChrome) };
          out.text = waited.viaCleanChrome
            ? `[Browser Sign-In Complete] Founder finished signing in via Clean Chrome and handed browser control back to you. Run \`neev-browser read\` now and continue your task immediately.`
            : `[Browser Handoff Complete] Founder completed the requested step and handed browser control back to you.${waited.note ? ` Founder note: "${waited.note}".` : ""} Run \`neev-browser read\` now and continue your task immediately.`;
          return out;
        }
        out.data = { ...(out.data ?? {}), handoffTimedOut: true };
        out.text = `${out.text}\n\n[Handoff wait timed out after ${Math.round(waitMs / 1000)}s — founder has not handed back yet. Stop making browser calls and end your reply with NEEDS_INPUT: explaining what you need so you resume cleanly when they return.]`;
      }
      return out;
    }

    // 3. Normal agent browsing runs silently in background unless `show: true` was requested
    if (
      out.ok &&
      ["open", "click", "type", "fill", "press", "hover", "select", "scroll", "upload", "dismiss", "back", "forward", "reload"].includes(
        req.verb,
      )
    ) {
      this.broker.publish({
        type: "browser_open_requested",
        reason: `${activeTabObj?.title ? activeTabObj.title.slice(0, 48) : `Browsing (${req.verb})`}`,
        ...(activeTabObj?.url ? { url: activeTabObj.url } : {}),
        tabId: out.tabId,
        interactive: safeArgs.show === true,
        viewportKind: "peek",
        title: activeTabObj?.title || undefined,
      });
    }

    return out;
  }

  private completeBrowserHandoff(
    tabId?: string,
    opts: { note?: string; viaCleanChrome?: boolean; restoredUrl?: string } = {},
  ): { resolvedCount: number; resumedTaskIds: string[] } {
    const matchedKeys: string[] = [];
    for (const [key] of this.activeBrowserHandoffs) {
      if (!tabId || opts.viaCleanChrome || key === tabId || key === "active") {
        matchedKeys.push(key);
      }
    }

    // Hand control back to agent on ALL non-private tabs (not just activeTabId) so no background
    // or task-leased tab remains silently locked in "user" mode after the founder clicks Hand Back.
    const openTabs = this.browser.status().tabs;
    for (const t of openTabs) {
      if (t.private) continue;
      if (t.driver === "user" || (tabId && t.id === tabId)) {
        try {
          this.browser.setDriver(t.id, "agent");
        } catch {
          // tab may already be closed or restarted
        }
      }
    }

    let resolvedCount = 0;
    const resumedTaskIds: string[] = [];

    for (const key of matchedKeys) {
      const entry = this.activeBrowserHandoffs.get(key);
      this.activeBrowserHandoffs.delete(key);
      if (!entry) continue;
      if (entry.autoWatcher) {
        clearInterval(entry.autoWatcher);
        entry.autoWatcher = undefined;
      }

      // Immediately wake any in-flight blocking handoff waiter(s) so the paused agent continues in-place!
      const hadLiveWaiters = entry.waiters.length > 0;
      while (entry.waiters.length > 0) {
        const wake = entry.waiters.shift()!;
        try {
          wake({ completed: true, note: opts.note, viaCleanChrome: opts.viaCleanChrome });
        } catch {
          // ignore
        }
      }

      try {
        this.store.decideNeedsMeItem(entry.needsMeId, "resolved", 0, {
          action: "handoff_done",
          ...(opts.note ? { note: opts.note } : {}),
        });
        this.broker.publish({ type: "needs_me_changed", itemId: entry.needsMeId });
        resolvedCount += 1;
      } catch {
        // already decided
      }

      // Record OAuth app metadata quietly in Vault if unlocked so future turns know it's an OAuth app
      const oauthMethods = new Set(["google_oauth", "github_oauth", "microsoft_oauth", "apple_oauth", "passkey"]);
      const effectiveUrl = opts.restoredUrl || entry.url;
      const domain = this.extractSafeDomain(effectiveUrl);
      if (domain && (opts.viaCleanChrome || entry.handoffMode === "oauth")) {
        const loopKey = `${entry.taskId || "global"}:${domain}`;
        const prev = this.recentOAuthHandoffs.get(loopKey);
        const withinWindow = prev && Date.now() - prev.lastAt < 3 * 60_000;
        this.recentOAuthHandoffs.set(loopKey, {
          count: (withinWindow ? prev.count : 0) + 1,
          lastAt: Date.now(),
        });
      }
      if (
        domain &&
        domain !== "accounts.google.com" &&
        domain !== "login.microsoftonline.com" &&
        domain !== "appleid.apple.com" &&
        (opts.viaCleanChrome || (entry.authMethod && oauthMethods.has(entry.authMethod)))
      ) {
        try {
          const method = (entry.authMethod && oauthMethods.has(entry.authMethod)
            ? entry.authMethod
            : "google_oauth") as "google_oauth" | "github_oauth" | "microsoft_oauth" | "apple_oauth" | "passkey";
          this.vault.recordOAuthApp({
            domain,
            label: entry.appName || domain,
            authMethod: method,
          });
          this.broker.publish({ type: "vault_changed" });
        } catch {
          // non-fatal if vault is locked or domain invalid
        }
      }

      // Only deliver a separate resume note if there was NO live in-flight waiter (e.g. wait timed out into waiting_on_you)
      if (entry.taskId && !hadLiveWaiters) {
        const task = this.store.getAgentTask(entry.taskId);
        if (task && (task.status === "waiting_on_you" || task.status === "running" || task.status === "queued")) {
          const resumeMsg = opts.viaCleanChrome
            ? `[Browser Sign-In Complete] Founder finished signing in via Clean Chrome${effectiveUrl ? ` (${effectiveUrl})` : ""} and returned browser control to you. Run \`neev-browser read\` and continue your task.`
            : `[Browser Handoff Complete] Founder completed the requested browser action${effectiveUrl ? ` on ${effectiveUrl}` : ""} and handed control back to you.${opts.note ? ` Note: ${opts.note}` : ""} Run \`neev-browser read\` and continue.`;
          const delivered = this.tasks.deliverNote(entry.taskId, resumeMsg, null);
          if (delivered) resumedTaskIds.push(delivered.id);
        }
      } else if (entry.taskId && hadLiveWaiters) {
        resumedTaskIds.push(entry.taskId);
      }
    }

    // Fallback: if the founder manually took over a tab and a task paused in `waiting_on_you`
    // waiting for "Hand Back" / browser control (without an activeBrowserHandoffs entry), resume it too!
    if (resumedTaskIds.length === 0) {
      const waitingTasks = this.store.listAgentTasks({ statuses: ["waiting_on_you"], limit: 5 });
      for (const wt of waitingTasks) {
        const hint = `${wt.question ?? ""} ${wt.lastProgress ?? ""}`;
        if (/hand\s*back|browser|take\s*over|sign\s*in|captcha|verification|you\s*driving/i.test(hint)) {
          const resumeMsg = `[Browser Handoff Complete] Founder handed browser control back to you.${opts.note ? ` Note: ${opts.note}` : ""} Run \`neev-browser read\` and continue your task.`;
          const delivered = this.tasks.deliverNote(wt.id, resumeMsg, null);
          if (delivered) resumedTaskIds.push(delivered.id);
        }
      }
    }

    this.broker.publish({ type: "browser_changed" });
    return { resolvedCount, resumedTaskIds };
  }

  private cancelBrowserHandoffsForTask(taskId: string): number {
    let cancelled = 0;
    for (const [key, entry] of [...this.activeBrowserHandoffs.entries()]) {
      if (entry.taskId !== taskId) continue;
      this.activeBrowserHandoffs.delete(key);
      if (entry.autoWatcher) {
        clearInterval(entry.autoWatcher);
        entry.autoWatcher = undefined;
      }
      while (entry.waiters.length > 0) {
        const wake = entry.waiters.shift()!;
        try {
          wake({ completed: false, cancelled: true });
        } catch {
          // ignore
        }
      }
      try {
        this.store.decideNeedsMeItem(entry.needsMeId, "resolved", 0, { action: "resolve", note: "Task cancelled by founder" });
        this.broker.publish({ type: "needs_me_changed", itemId: entry.needsMeId });
      } catch {
        // already resolved
      }
      cancelled += 1;
    }
    if (cancelled > 0) {
      this.broker.publish({ type: "browser_changed" });
    }
    return cancelled;
  }

  private clearOAuthLoopTracker(taskId: string): void {
    const prefix = `${taskId}:`;
    for (const k of this.recentOAuthHandoffs.keys()) {
      if (k.startsWith(prefix)) this.recentOAuthHandoffs.delete(k);
    }
  }

  private handleCleanSignInResumed(info: { restoredUrl?: string; activeTabId: string | null }): void {
    this.completeBrowserHandoff(info.activeTabId ?? undefined, {
      viaCleanChrome: true,
      restoredUrl: info.restoredUrl,
    });
  }

  private buildBlindFillDeps(): BlindFillDeps {
    const injectCredentialsIntoTab = createTrustedCdpBlindInjector(async (tabId, method, params) => {
      if (this.browser.sendCdpToTab) {
        return await this.browser.sendCdpToTab(tabId, method, params, "vault");
      }
      if (method === "Runtime.evaluate" && typeof params?.expression === "string") {
        const value = await this.browser.evalInTab(tabId, params.expression, "vault");
        return { result: { value } };
      }
      return {};
    });
    return {
      vault: this.vault,
      getActiveTab: (requestedTabId?: string) => {
        const st = this.browser.status();
        const active =
          (requestedTabId ? st.tabs.find((t) => t.id === requestedTabId) : null) ??
          st.tabs.find((t) => t.active) ??
          st.tabs[0];
        if (!active) return null;
        return { id: active.id, url: active.url, title: active.title, private: active.private };
      },
      injectCredentialsIntoTab,
      switchTabToUser: (tabId) => {
        try {
          this.browser.setDriver(tabId, "user");
          this.broker.publish({ type: "browser_changed" });
        } catch {
          // ignore
        }
      },
      requestBrowserOpen: (opts) => {
        this.broker.publish({
          type: "browser_open_requested",
          reason: opts.reason,
          ...(opts.tabId ? { tabId: opts.tabId } : {}),
          ...(opts.url ? { url: opts.url } : {}),
          handoffToUser: opts.handoffToUser,
          interactive: true,
          viewportKind: opts.handoffToUser
            ? "handoff"
            : inferViewportKindFromUrl(opts.url, { handoffToUser: opts.handoffToUser }),
          ...(opts.needsMeId ? { needsMeId: opts.needsMeId } : {}),
          ...(opts.authMethod ? { authMethod: opts.authMethod } : {}),
        });
      },
      raiseNeedsMe: (input) => {
        const taskId = this.resolveActiveTaskId(input.taskId);
        const isAskApproval = input.kind === "action_approval" && Boolean(input.credentialId);

        const item = this.store.createNeedsMeItem({
          category: input.category,
          severity: input.severity,
          kind: isAskApproval ? "action_approval" : "human_handoff",
          surface: this.presence.deliverySurface(),
          title: input.title,
          impact: input.impact,
          recommendation: input.recommendation,
          primaryLabel: isAskApproval ? "Approve Blind Fill" : "Done — Resume Kiran",
          secondaryLabel: isAskApproval ? "Decline" : "Dismiss",
          taskId,
          ...(isAskApproval
            ? {
                onApprove: {
                  mode: "invoke_tool",
                  toolName: "vault_blind_fill",
                  args: {
                    credentialId: input.credentialId,
                    submit: input.submit === true,
                    ...(input.tabId ? { tabId: input.tabId } : {}),
                  },
                },
              }
            : {
                payload: {
                  handoff: {
                    wall: input.authMethod && input.authMethod !== "password" ? "oauth" : "login",
                    url: input.url ?? "",
                    instructions: input.recommendation,
                    ...(input.authMethod ? { authMethod: input.authMethod } : {}),
                    ...(input.label ? { appName: input.label } : {}),
                    ...(input.domain ? { domain: input.domain } : {}),
                    ...(input.tabId ? { tabId: input.tabId } : {}),
                    ...(input.canOpenCleanChrome ? { canOpenCleanChrome: true } : {}),
                  },
                },
                onApprove: taskId ? { mode: "resume_task", taskId } : { mode: "notify_only" },
              }),
          rightTarget: {
            app: "browser",
            label: "Open Browser",
            ...(input.url ? { pathOrUrl: input.url } : {}),
          },
        });

        if (!isAskApproval) {
          this.activeBrowserHandoffs.set(input.tabId || "active", {
            needsMeId: item.id,
            taskId,
            tabId: input.tabId,
            url: input.url ?? "",
            reason: input.impact || input.title || "Complete sign-in in Browser, then click Done — Hand Back.",
            handoffMode: this.classifyHandoffMode(undefined, input.authMethod, input.authMethod === "google_oauth"),
            authMethod: input.authMethod,
            appName: input.label,
            startedAt: Date.now(),
            expiresAt: Date.now() + 5 * 60_000,
            waiters: [],
          });
        }
        this.broker.publish({ type: "needs_me_changed", itemId: item.id });
        return item.id;
      },
    };
  }

  /**
   * Single-flight serialized queue for all background memory/topic/compaction writers.
   * Prevents the 15-min topic timer, compaction, and nightly Sleep from racing on the
   * same unsorted events or creating duplicate topics/memories.
   */
  private enqueueMemoryJob<T>(_label: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.memoryJobTail;
    let release!: () => void;
    this.memoryJobTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn).finally(() => release());
  }

  private scheduleSleepRecoveryRetry(): void {
    if (this.sleepRetryTimer || this.stopping || this.replayMode) return;
    this.sleepRetryTimer = setTimeout(() => {
      this.sleepRetryTimer = null;
      if (this.stopping || this.replayMode) return;
      console.log("[neevd] Running 30-minute automatic Sleep consolidation recovery retry...");
      void this.enqueueMemoryJob("sleep_recovery_retry", () =>
        runSmartSleepConsolidation(this.paths, this.store, {
          runLlm: this.makeFastLlmRunner({ tier: "active", timeoutMs: 90_000 }),
          topicRunLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 60_000 }),
          embeddings: this.embeddings,
          decisionClient: this.decisionModel,
          memoryBudgetTokens: this.config.memoryBudgetTokens ?? 8_000,
        }),
      )
        .then(() => {
          invalidateFrozenSnapshots();
          this.frontDesk?.invalidateSessions();
          this.broker.publish({ type: "memory_changed" });
          this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        })
        .catch(() => {});
    }, 30 * 60_000);
    this.sleepRetryTimer.unref?.();
  }

  private makeFastLlmRunner(opts?: {
    tier?: "fast" | "active";
    timeoutMs?: number;
  }): ((prompt: string) => Promise<string>) | undefined {
    if (this.replayMode || this.config.activeRunner === "replay") return undefined;
    const tier = opts?.tier ?? "fast";
    const timeoutMs = opts?.timeoutMs ?? (tier === "active" ? 90_000 : 45_000);
    return async (prompt: string) => {
      const isApiMode = this.config.activeRunner === "pi";
      const runnerId = isApiMode
        ? "pi"
        : tier === "active"
          ? this.config.activeRunner
          : (this.config.tiers?.fast?.runner ?? this.config.activeRunner);
      const model = isApiMode
        ? tier === "active"
          ? (this.config.activeModel || pickFastPiModelId(this.creds))
          : pickFastPiModelId(this.creds)
        : tier === "active"
          ? this.config.activeModel
          : (this.config.tiers?.fast?.model ?? this.config.activeModel);
      const sess = await this.sessions.acquire(runnerId, {
        origin: "autonomous",
        model,
        noTools: true,
      });
      try {
        const out = await sess.send(
          {
            text: prompt,
            buildFullPrompt: () => ({
              systemPrefix: "You are a strict JSON-only memory and context classification engine.",
              cliPrompt: prompt,
              messages: [{ role: "user", content: prompt }],
              slices: [],
            }),
            model,
            signal: AbortSignal.timeout(timeoutMs),
          },
          { onDelta: () => {} },
        );
        return (out.text ?? "").trim();
      } finally {
        sess.close();
      }
    };
  }

  /** Phase 4: Surface at most 1 daily Memory Inbox check-in (Needs Me + inline Chat card), Weekly Digest note, and/or low Memory Quiz score alert. */
  private publishPostSleepAlerts(): void {
    const dayKey = new Date().toISOString().slice(0, 10);
    const pending = this.store.listPendingInboxMemories(15);
    if (pending.length > 0) {
      const preview = pending
        .slice(0, 3)
        .map((m) => `• [${m.memoryType ?? m.category}] ${m.content.slice(0, 80)}`)
        .join("\n");
      this.store.createNeedsMeItem({
        category: "proactive_move",
        severity: "low",
        kind: "decision_choice",
        title: `Memory Inbox: ${pending.length} new memory proposal${pending.length === 1 ? "" : "s"} to check`,
        impact: preview,
        recommendation: "Review in Memory Studio to 1-tap Confirm & Pin or Reject.",
        primaryLabel: "Review Memory Inbox",
        secondaryLabel: "Dismiss",
        rightTarget: { app: "home", label: "Memory Studio", pathOrUrl: "neev://memory/inbox" },
        dedupeKey: `memory_inbox:${dayKey}`,
        expiresAt: Date.now() + 24 * 3_600_000,
      });
      this.broker.publish({ type: "needs_me_changed" });

      // At most 1 compact 1-tap Memory Inbox card per calendar day in Chat
      if (this.store.getKv("last_inbox_chat_day") !== dayKey) {
        this.store.setKv("last_inbox_chat_day", dayKey);
        this.store.appendEvent({
          origin: "interactive",
          role: "assistant",
          content: `I learned ${pending.length} thing${pending.length === 1 ? "" : "s"} today — look right?`,
          meta: {
            memoryInbox: {
              items: pending.slice(0, 5).map((m) => ({
                id: m.id,
                content: m.content,
                memoryType: m.memoryType ?? m.category,
                trust: m.trust ?? "inferred",
              })),
            },
          },
        });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
      }
    }

    // Post Weekly Reflection digest note into Chat once per weekly run
    const latestWeekly = this.store.listWeeklyReflections(1)[0];
    if (latestWeekly && this.store.getKv("last_weekly_chat_id") !== latestWeekly.id) {
      this.store.setKv("last_weekly_chat_id", latestWeekly.id);
      this.store.appendEvent({
        origin: "interactive",
        role: "assistant",
        content: `🗓️ **Weekly Memory Reflection**\n\n${latestWeekly.summary}`,
        meta: { weeklyReflectionId: latestWeekly.id },
      });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
    }

    const quiz = this.store.listMemoryQuizRuns(1)[0];
    if (quiz && quiz.totalQuestions >= 4 && quiz.scorePct < 75) {
      this.store.createNeedsMeItem({
        category: "proactive_move",
        severity: "medium",
        kind: "alert_escalation",
        title: `Memory Quiz score dipped to ${quiz.scorePct}% (${quiz.passedCount}/${quiz.totalQuestions})`,
        impact: "Some confirmed facts or people cards weren't recalled in the nightly self-test.",
        recommendation: "Open Memory Studio to inspect missed questions or re-sync embeddings.",
        primaryLabel: "Inspect Memory Quiz",
        secondaryLabel: "Dismiss",
        rightTarget: { app: "home", label: "Memory Studio", pathOrUrl: "neev://memory/quiz" },
        dedupeKey: `memory_quiz_low:${dayKey}`,
        expiresAt: Date.now() + 24 * 3_600_000,
      });
      this.broker.publish({ type: "needs_me_changed" });
    }
  }

  private memoryOverview(): MemoryOverviewSnapshot {
    const sleepRuns = this.store.listSleepRuns(1);
    const lastSleepRun = sleepRuns[0] ?? null;
    const sleepSchedule = this.store
      .listSchedules()
      .find((s) => s.id === "sched_nightly_sleep" || s.builtinAction === "sleep");
    const nextAutoSleepAt =
      sleepSchedule?.enabled && typeof sleepSchedule.nextRunAt === "number" && sleepSchedule.nextRunAt > 0
        ? sleepSchedule.nextRunAt
        : lastSleepRun
          ? lastSleepRun.ranAt + 24 * 60 * 60_000
          : Date.now() + 60 * 60_000;
    const capTokens = this.config.memoryBudgetTokens ?? 8_000;
    return {
      budget: computeContextBudget(this.store, this.paths, this.config.activeModel, capTokens),
      memoryBudget: computeCuratedMemoryBudget(this.paths, this.store, capTokens),
      archiveStats: {
        totalTopics: this.store.listTopics(500).length,
        totalEpisodes: this.store.listEpisodes(200).length,
        totalEntities: this.store.countIndexedEntities(),
        unsortedEvents: this.store.countUnsortedEvents(),
        prospectiveActiveCount: this.store.countActiveProspectiveMemories(),
        entityEdgesCount: this.store.countEntityEdges(),
      },
      embeddings: this.embeddings.status(this.store),
      classifierHealth: getClassifierHealthSnapshot(),
      gitHistoryCount: listBrainHistory(this.paths, 50).length,
      compactions: this.store.listCompactions(10),
      lastSleepRun,
      nextAutoSleepAt,
      nowBoard: buildNowBoard(this.store),
      pendingInboxCount: this.store.listPendingInboxMemories(50).length,
      privateCount: this.store.countPrivateMemories(),
      peopleCount: this.store.listPeopleCards(200).length,
      decisionsCount: this.store.listDecisions({ status: "active", limit: 200 }).length,
      openCommitmentsCount: this.store.listCommitments({ status: "open", limit: 200 }).length,
      latestQuiz: this.store.listMemoryQuizRuns(1)[0] ?? null,
      latestWeeklyReflection: this.store.listWeeklyReflections(1)[0] ?? null,
      byType: this.store.countMemoriesByType(),
    };
  }

  private async maybeAutoCompact(): Promise<void> {
    if (this.compactingInFlight || this.stopping) return;
    const capTokens = this.config.memoryBudgetTokens ?? 8_000;
    const budget = computeContextBudget(this.store, this.paths, this.config.activeModel, capTokens);
    if (!budget.shouldCompact) return;
    this.compactingInFlight = true;
    try {
      await this.enqueueMemoryJob("auto_compact", async () => {
        const res = await runContextCompaction(this.store, this.paths, this.config.activeModel, {
          runLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 90_000 }),
          embeddings: this.embeddings,
          decisionClient: this.decisionModel,
          memoryBudgetTokens: capTokens,
        });
        if (res.compacted) {
          invalidateFrozenSnapshots();
          this.frontDesk.invalidateSessions();
          commitBrainSnapshot(this.paths, `compaction: #${res.compaction?.fromSeq ?? 0}-${res.compaction?.toSeq ?? 0}`);
          // Fast near-real-time topic filing right alongside compaction (inside same serialized job!)
          await runDailyTopicOrganization(this.store, {
            runLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 60_000 }),
            embeddings: this.embeddings,
            decisionClient: this.decisionModel,
            onlyClosedBlocks: false,
          }).catch(() => {});
          this.broker.publish({ type: "memory_changed" });
        }
      });
    } catch {
      // ignore background compaction errors
    } finally {
      this.compactingInFlight = false;
    }
  }

  private engineStatus(): Record<string, unknown> {
    return {
      maxParallel: this.tasks.maxParallel,
      running: this.tasks.runningCount,
      queued: this.store.listQueuedAgentTasks().length,
      frontDeskBusy: this.frontDesk.busy,
      frontDeskQueue: this.frontDesk.queuedCount,
      sessions: this.sessions.status(),
      transports: Object.fromEntries(
        (["agy", "claude", "codex"] as RunnerId[]).map((id) => [id, this.replayMode ? "spawn" : this.sessions.detectTransport(id).transport]),
      ),
      providerFallbackOrder: this.config.providerFallbackOrder ?? ["agy", "claude", "codex"],
      latency: {
        frontDeskFirstTokenMs: this.frontDesk.firstTokenMs.slice(-10),
        taskFirstTokenMs: this.tasks.firstTokenMs.slice(-10),
      },
    };
  }

  private async handleTaskRoutes(req: IncomingMessage, res: ServerResponse, p: string, method: string, url: URL): Promise<boolean> {
    if (p === "/api/articles" && method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      sendJson(res, 200, { articles: this.store.listArticles(limit) });
      return true;
    }
    if (p === "/api/articles" && method === "POST") {
      const body = await readJsonBody(req);
      const title = String(body.title ?? "").trim();
      const html = String(body.html ?? "").trim();
      if (!title || !html) {
        sendJson(res, 400, { error: "title and html are required" });
        return true;
      }
      const id = makeArticleId(title);
      const subtitle = String(body.subtitle ?? "").trim();
      const category = String(body.category ?? "Visual Guide").trim() || "Visual Guide";
      const readMinutes = estimateReadMinutes(html);
      const highlights = String(body.highlights ?? "").trim() || detectHighlights(html);
      const summary = String(body.summary ?? "").trim() || `I wrote an article: **${title}**`;
      const coverSvg = typeof body.coverSvg === "string" && body.coverSvg.trim() ? body.coverSvg.trim() : null;
      const now = Date.now();
      const filePath = saveArticleHtml(this.paths, id, html);
      const ev = this.store.appendEvent({
        origin: "interactive",
        role: "assistant",
        content: summary,
        offRecord: false,
        meta: { articleId: id, title, subtitle, category, readMinutes, highlights, coverSvg },
      });
      const article = this.store.upsertArticle({
        id,
        title,
        subtitle,
        category,
        readMinutes,
        summary,
        highlights,
        coverSvg,
        filePath,
        messageEventId: ev.id,
        taskId: typeof body.taskId === "string" ? body.taskId : null,
        createdAt: now,
        updatedAt: now,
      });
      this.broker.publish({ type: "article_changed", articleId: id });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
      sendJson(res, 201, { ok: true, article, event: ev });
      return true;
    }
    const artRenderMatch = /^\/api\/articles\/([^/]+)\/render$/.exec(p);
    if (artRenderMatch && method === "GET") {
      const id = decodeURIComponent(artRenderMatch[1]!);
      const article = this.store.getArticle(id);
      if (!article) {
        sendJson(res, 404, { error: "Article not found" });
        return true;
      }
      const theme = url.searchParams.get("theme") === "basalt" ? "basalt" : "limestone";
      const download = url.searchParams.get("download") === "1";
      const doc = renderArticleDocument(article, readArticleHtml(article), theme);
      const slug = article.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || article.id;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        ...(download ? { "Content-Disposition": `attachment; filename="${slug}.html"` } : {}),
      });
      res.end(doc);
      return true;
    }
    const artItemMatch = /^\/api\/articles\/([^/]+)$/.exec(p);
    if (artItemMatch) {
      const id = decodeURIComponent(artItemMatch[1]!);
      const article = this.store.getArticle(id);
      if (!article) {
        sendJson(res, 404, { error: "Article not found" });
        return true;
      }
      if (method === "GET") {
        sendJson(res, 200, { article, html: readArticleHtml(article) });
        return true;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        const nextHtml = typeof body.html === "string" && body.html.trim() ? body.html.trim() : readArticleHtml(article);
        const filePath = saveArticleHtml(this.paths, article.id, nextHtml);
        const updated = this.store.upsertArticle({
          ...article,
          title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : article.title,
          subtitle: typeof body.subtitle === "string" ? body.subtitle.trim() : article.subtitle,
          category: typeof body.category === "string" && body.category.trim() ? body.category.trim() : article.category,
          summary: typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : article.summary,
          highlights: typeof body.highlights === "string" && body.highlights.trim() ? body.highlights.trim() : detectHighlights(nextHtml),
          coverSvg: typeof body.coverSvg === "string" ? body.coverSvg.trim() || null : article.coverSvg,
          readMinutes: estimateReadMinutes(nextHtml),
          filePath,
          updatedAt: Date.now(),
        });
        if (updated.messageEventId) {
          this.store.patchEventMeta(updated.messageEventId, {
            articleId: updated.id,
            title: updated.title,
            subtitle: updated.subtitle,
            category: updated.category,
            readMinutes: updated.readMinutes,
            highlights: updated.highlights,
            coverSvg: updated.coverSvg,
          });
        }
        this.broker.publish({ type: "article_changed", articleId: updated.id });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 200, { ok: true, article: updated });
        return true;
      }
      if (method === "DELETE") {
        deleteArticleFile(article);
        this.store.deleteArticle(article.id);
        this.broker.publish({ type: "article_changed", articleId: article.id });
        sendJson(res, 200, { ok: true });
        return true;
      }
    }
    if (p === "/api/agent-tasks" && method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 60);
      sendJson(res, 200, { tasks: this.tasks.list(limit), engine: this.engineStatus() });
      return true;
    }
    if (p === "/api/agent-tasks" && method === "POST") {
      const body = await readJsonBody(req);
      const prompt = String(body.prompt ?? body.text ?? "").trim();
      if (!prompt) {
        sendJson(res, 400, { error: "prompt is required" });
        return true;
      }
      const parsedRunner = RunnerIdSchema.safeParse(body.providerId);
      const task = this.tasks.create({
        prompt,
        ...(typeof body.title === "string" ? { title: body.title } : {}),
        origin: body.origin === "autonomous" ? "autonomous" : "interactive",
        ...(parsedRunner.success ? { providerId: parsedRunner.data } : {}),
        ...(typeof body.model === "string" ? { model: body.model } : {}),
        sourceEventId: typeof body.eventId === "string" ? body.eventId : null,
      });
      if (typeof body.eventId === "string") {
        this.store.patchEventMeta(body.eventId, { taskId: task.id, route: { kind: "new_task", taskId: task.id, title: task.title, reason: "Founder made it a task", via: "explicit" } });
        this.broker.publish({
          type: "task_routed",
          taskId: task.id,
          eventId: body.eventId,
          decision: { kind: "new_task", taskId: task.id, title: task.title, reason: "Founder made it a task", via: "explicit" },
        });
      }
      sendJson(res, 201, { ok: true, task });
      return true;
    }
    if (p === "/api/engine" && method === "GET") {
      sendJson(res, 200, this.engineStatus());
      return true;
    }
    const m = /^\/api\/agent-tasks\/([^/]+)(?:\/(cancel|reroute|note|messages))?$/.exec(p);
    if (!m) return false;
    const id = decodeURIComponent(m[1]!);
    const action = m[2] ?? null;
    const task = this.store.getAgentTask(id);
    if (!task) {
      sendJson(res, 404, { error: "Task not found" });
      return true;
    }
    if (!action && method === "GET") {
      sendJson(res, 200, { task, messages: this.store.listAgentTaskMessages(task.id, 200) });
      return true;
    }
    if (action === "messages" && method === "GET") {
      sendJson(res, 200, { messages: this.store.listAgentTaskMessages(task.id, 500) });
      return true;
    }
    if (action === "cancel" && method === "POST") {
      sendJson(res, 200, { ok: true, task: this.tasks.cancel(task.id) });
      return true;
    }
    if (action === "reroute" && method === "POST") {
      const body = await readJsonBody(req);
      const eventId = String(body.eventId ?? "");
      if (!eventId) {
        sendJson(res, 400, { error: "eventId (the routed user message) is required" });
        return true;
      }
      const out = this.tasks.reroute(task.id, eventId);
      if (!out) {
        sendJson(res, 404, { error: "Event not found" });
        return true;
      }
      sendJson(res, 200, { ok: true, task: out.task, previousTaskId: task.id, removedFromPrevious: out.removedFromPrevious });
      return true;
    }
    if (action === "note" && method === "POST") {
      const body = await readJsonBody(req);
      const text = String(body.text ?? "").trim();
      if (!text) {
        sendJson(res, 400, { error: "text is required" });
        return true;
      }
      const ev = this.store.appendEvent({ origin: "interactive", role: "user", content: text, meta: { taskId: task.id, route: { kind: "route_to_task", taskId: task.id, title: task.title, reason: "Sent directly to task", via: "explicit" } } });
      const updated = this.tasks.deliverNote(task.id, text, ev.id);
      this.broker.publish({ type: "task_routed", taskId: task.id, eventId: ev.id, decision: { kind: "route_to_task", taskId: task.id, title: task.title, reason: "Sent directly to task", via: "explicit" } });
      this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
      sendJson(res, 200, { ok: true, task: updated, event: ev });
      return true;
    }
    if (!action && method === "PATCH") {
      const body = await readJsonBody(req);
      let updated = task;
      if (body.providerId !== undefined) {
        const parsed = RunnerIdSchema.safeParse(body.providerId);
        if (!parsed.success) {
          sendJson(res, 400, { error: "Unknown providerId" });
          return true;
        }
        updated = this.tasks.setProvider(task.id, parsed.data, typeof body.model === "string" ? body.model : undefined) ?? updated;
      } else if (typeof body.model === "string") {
        updated = this.tasks.setProvider(task.id, task.providerId, body.model) ?? updated;
      }
      if (typeof body.title === "string" && body.title.trim()) {
        updated = this.tasks.rename(task.id, body.title.trim()) ?? updated;
      }
      sendJson(res, 200, { ok: true, task: updated });
      return true;
    }
    return false;
  }

  private getWebBuildId(): string | null {
    if (!this.webDistDir) return null;
    try {
      const htmlPath = join(this.webDistDir, "index.html");
      if (!existsSync(htmlPath)) return null;
      const html = readFileSync(htmlPath, "utf8");
      const match = /src="\/assets\/(index-[^"]+\.js)"/.exec(html);
      if (match?.[1]) return match[1];
      return `${html.length}`;
    } catch {
      return null;
    }
  }

  private serveStatic(res: ServerResponse, pathname: string): boolean {
    if (!this.webDistDir || !existsSync(this.webDistDir)) return false;
    const cleanPath = pathname === "/" ? "/index.html" : pathname;
    const rootDir = resolve(this.webDistDir);
    const candidate = resolve(join(rootDir, normalize(cleanPath)));
    if (candidate !== rootDir && !candidate.startsWith(rootDir + sep)) return false;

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

    // Strict local-only Origin policy: prevent arbitrary websites in the user's browser
    // from issuing cross-origin mutations or reading data from localhost:4747.
    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (originHeader) {
      if (isAllowedLocalOrigin(originHeader)) {
        res.setHeader("Access-Control-Allow-Origin", originHeader);
        res.setHeader("Vary", "Origin");
      } else if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        sendJson(res, 403, { error: "Cross-origin mutation blocked by Neev local origin policy" });
        return;
      }
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (method === "OPTIONS") {
      res.writeHead(originHeader && !isAllowedLocalOrigin(originHeader) ? 403 : 204);
      res.end();
      return;
    }

    try {
      if (p === "/api/health" && method === "GET") {
        const mem = process.memoryUsage();
        const wd = this.memoryWatchdog.snapshot();
        sendJson(res, 200, {
          ok: true,
          version: "0.1.0-m1",
          pid: process.pid,
          uptimeSec: Math.round((Date.now() - this.startedAtMs) / 1000),
          rssMb: Math.round(mem.rss / (1024 * 1024)),
          browserRssMb: wd.browserRssMb,
          memoryPressure: wd.pressure,
          clients: this.broker.clientCount,
          runningTasks: this.tasks.runningCount,
          queuedTasks: this.store.listQueuedAgentTasks().length,
          serviceManaged: Boolean(process.env.INVOCATION_ID),
          url: this.listenUrl,
          safeMode: this.safeMode,
          replayMode: this.replayMode,
          autonomousPaused: this.config.autonomousPaused,
          neevHome: this.paths.home,
          node: this.nodeTransport.describe(),
          browser: this.getBrowserStatusWithHandoff(),
          tailscaleUser: req.headers["tailscale-user-login"] ?? null,
        });
        return;
      }

      if (p === "/api/setup/status" && method === "GET") {
        const hasHistory = this.store.listEvents({ origin: "interactive", limit: 20, omitRawCli: true }).some((e) => e.role === "user");
        const report = await scanSystemReadiness({
          paths: this.paths,
          config: this.config,
          creds: this.creds,
          inDaemon: true,
          hasExistingHistory: hasHistory,
        });
        void this.runners.runDoctor().then((r) => this.broker.publish({ type: "doctor_updated", runners: r }));
        sendJson(res, 200, report);
        return;
      }

      if (p === "/api/setup/provider/test" && method === "POST") {
        const body = (await readJsonBody(req)) as { runnerId?: RunnerId; model?: string };
        const runnerId = (body.runnerId ?? this.config.activeRunner) as RunnerId;
        if (!["agy", "codex", "claude", "pi"].includes(runnerId)) {
          sendJson(res, 400, { error: `Unsupported runner: ${runnerId}` });
          return;
        }
        const adapter = this.runners.get(runnerId);
        const health = await adapter.probe(null);
        const chosenModel =
          (typeof body.model === "string" ? body.model.trim() : "") ||
          (runnerId === this.config.activeRunner ? this.config.activeModel : "") ||
          health.models[0]?.id ||
          PROVIDER_CATALOG[runnerId as SetupBrainId].defaultModel();
        const result = await testProviderLive(adapter, chosenModel, this.paths.workspaceDir);
        sendJson(res, 200, result);
        return;
      }

      if (p === "/api/setup/action" && method === "POST") {
        const body = (await readJsonBody(req)) as {
          kind?: "install" | "login";
          runnerId?: SetupBrainId;
          deviceAuth?: boolean;
        };
        const kind = body.kind;
        const runnerId = body.runnerId;
        if ((kind !== "install" && kind !== "login") || typeof runnerId !== "string" || !(runnerId in PROVIDER_CATALOG)) {
          sendJson(res, 400, { error: "Invalid setup action parameters" });
          return;
        }
        const cat = PROVIDER_CATALOG[runnerId];
        let binPath: string | null = null;
        if (kind === "login") {
          if (!cat.binaryName || !cat.loginArgs) {
            sendJson(res, 400, { error: `${cat.label} does not use CLI login` });
            return;
          }
          const resolved = resolveWorkingBinary(cat.binaryName);
          if (!resolved) {
            sendJson(res, 400, { error: `${cat.binaryName} CLI is not installed yet` });
            return;
          }
          binPath = resolved.path;
        } else if (!cat.installCommand) {
          sendJson(res, 400, { error: cat.installNote });
          return;
        }

        const jobId = `setup_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
        const abort = new AbortController();
        const extraArgs = kind === "login" && runnerId === "codex" && body.deviceAuth ? ["--device-auth"] : [];
        const job: {
          id: string;
          kind: "install" | "login";
          runnerId: SetupBrainId;
          status: "running" | "done" | "error";
          logs: string[];
          urls: string[];
          deviceCode?: string;
          awaitingInput?: boolean;
          inputPrompt?: string;
          error?: string;
          startedAt: number;
          abort?: AbortController;
          sendInput?: (value: string) => boolean;
        } = {
          id: jobId,
          kind,
          runnerId,
          status: "running",
          logs: [
            kind === "install"
              ? `$ ${cat.installCommand}`
              : `$ ${cat.loginCommand}${extraArgs.length ? ` ${extraArgs.join(" ")}` : ""}`,
          ],
          urls: [],
          startedAt: Date.now(),
          abort,
        };
        this.setupJobs.set(jobId, job);

        const pushLine = (line: string) => {
          job.logs.push(line);
          if (job.logs.length > 80) job.logs.splice(0, job.logs.length - 80);
        };
        const pushUrl = (u: string) => {
          if (!job.urls.includes(u)) job.urls.push(u);
        };
        const pushDeviceCode = (code: string) => {
          job.deviceCode = code;
        };
        const pushInputPrompt = (promptLine: string) => {
          job.awaitingInput = true;
          job.inputPrompt = promptLine;
        };
        const registerStdin = (fn: (value: string) => boolean) => {
          job.sendInput = fn;
        };

        const runPromise =
          kind === "install"
            ? runProviderInstall(runnerId, {
                interactive: false,
                signal: abort.signal,
                onLine: pushLine,
                onUrl: pushUrl,
                onDeviceCode: pushDeviceCode,
              })
            : runProviderLogin(runnerId, binPath!, {
                interactive: false,
                extraArgs,
                signal: abort.signal,
                onLine: pushLine,
                onUrl: pushUrl,
                onDeviceCode: pushDeviceCode,
                onInputPrompt: pushInputPrompt,
                onStdinReady: registerStdin,
              });

        void runPromise.then(async (outcome) => {
          job.status = outcome.ok ? "done" : "error";
          job.awaitingInput = false;
          if (outcome.error) job.error = outcome.error;
          delete job.abort;
          delete job.sendInput;
          if (outcome.ok) {
            await this.handleProviderAuthRestored(runnerId);
          } else {
            const freshDoctor = await this.runners.runDoctor();
            this.broker.publish({ type: "doctor_updated", runners: freshDoctor });
          }
        });

        await Promise.race([
          runPromise.catch(() => {}),
          new Promise((r) => setTimeout(r, 1_200)),
        ]);

        const { abort: _omitAbort, sendInput: _omitStdin, ...publicJob } = job;
        sendJson(res, 200, { ok: true, job: publicJob });
        return;
      }

      const setupInputMatch = /^\/api\/setup\/action\/([^/]+)\/input$/.exec(p);
      if (setupInputMatch && method === "POST") {
        const job = this.setupJobs.get(decodeURIComponent(setupInputMatch[1]!));
        if (!job) {
          sendJson(res, 404, { error: "Setup job not found" });
          return;
        }
        if (job.status !== "running" || !job.sendInput) {
          sendJson(res, 400, { error: "This sign-in process is no longer waiting for input." });
          return;
        }
        const body = await readJsonBody(req);
        const inputVal = typeof body.input === "string" ? body.input.trim() : "";
        if (!inputVal) {
          sendJson(res, 400, { error: "Please paste the authorization code or callback URL." });
          return;
        }
        const wrote = job.sendInput(inputVal);
        if (!wrote) {
          sendJson(res, 400, { error: "Could not deliver input — the sign-in process already closed." });
          return;
        }
        job.awaitingInput = false;
        job.logs.push("> [Submitted authorization code]");
        const { abort: _omitAbort, sendInput: _omitStdin, ...publicJob } = job;
        sendJson(res, 200, { ok: true, job: publicJob });
        return;
      }

      const setupCancelMatch = /^\/api\/setup\/action\/([^/]+)\/cancel$/.exec(p);
      if (setupCancelMatch && method === "POST") {
        const job = this.setupJobs.get(decodeURIComponent(setupCancelMatch[1]!));
        if (!job) {
          sendJson(res, 404, { error: "Setup job not found" });
          return;
        }
        job.abort?.abort();
        job.status = "error";
        job.awaitingInput = false;
        job.error = "Cancelled by user";
        delete job.abort;
        delete job.sendInput;
        const { abort: _omit, sendInput: _omitStdin, ...publicJob } = job;
        sendJson(res, 200, { ok: true, job: publicJob });
        return;
      }

      const setupActionMatch = /^\/api\/setup\/action\/([^/]+)$/.exec(p);
      if (setupActionMatch && method === "GET") {
        const job = this.setupJobs.get(decodeURIComponent(setupActionMatch[1]!));
        if (!job) {
          sendJson(res, 404, { error: "Setup job not found" });
          return;
        }
        const { abort: _omit, sendInput: _omitStdin, ...publicJob } = job;
        sendJson(res, 200, { ok: true, job: publicJob });
        return;
      }

      if (p === "/api/setup/refresh-auth" && method === "POST") {
        const body = (await readJsonBody(req)) as { runnerId?: RunnerId; reloadConfig?: boolean };
        if (body.reloadConfig) {
          this.config = loadConfig(this.paths);
          this.broker.publish({ type: "config_changed" });
        }
        const runners = await this.handleProviderAuthRestored(body.runnerId);
        sendJson(res, 200, { ok: true, runners, config: this.config });
        return;
      }

      if (p === "/api/setup/complete" && method === "POST") {
        const body = (await readJsonBody(req)) as unknown as CompleteSetupPayload;
        if (typeof body.activeRunner !== "string" || !(body.activeRunner in PROVIDER_CATALOG)) {
          sendJson(res, 400, { error: "Please select a valid activeRunner" });
          return;
        }
        const applied = applySetupCompletion(this.paths, body);
        this.config = applied.config;
        this.identity = applied.identity;
        this.broker.publish({ type: "config_changed" });
        this.broker.publish({ type: "identity_changed" });
        const freshDoctor = await this.runners.runDoctor();
        this.broker.publish({ type: "doctor_updated", runners: freshDoctor });
        sendJson(res, 200, { ok: true, config: applied.config, identity: applied.identity });
        return;
      }

      if (p === "/api/daemon/restart" && method === "POST") {
        if (!process.env.INVOCATION_ID) {
          sendJson(res, 200, {
            ok: false,
            restarting: false,
            error: "Daemon is not managed by systemd — run `neev service install` or `neev restart` in your terminal.",
          });
          return;
        }
        sendJson(res, 200, { ok: true, restarting: true, message: "Restarting always-on neevd service…" });
        setTimeout(() => {
          void this.stop().finally(() => process.exit(0));
        }, 200).unref?.();
        return;
      }

      if (p === "/api/stream" && method === "GET") {
        this.lastInteractiveAt = Date.now();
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
        const chatEvents = this.store.listEvents({ origin: "interactive", limit: 120, omitRawCli: true });
        const hasHistory = chatEvents.some((e) => e.role === "user");
        const readyBrainCount = doctor.filter((r) => r.id !== "replay" && r.installed && r.authenticated).length;
        const setupCompleted =
          this.config.setupCompleted === true
            ? true
            : this.config.setupCompleted === false
              ? false
              : hasHistory;
        sendJson(res, 200, {
          version: "0.1.0-m2",
          webBuildId: this.getWebBuildId(),
          safeMode: this.safeMode,
          replayMode: this.replayMode,
          neevHome: this.paths.home,
          config: this.config,
          identity: this.identity,
          runners: doctor,
          setup: {
            setupCompleted,
            needsSetup: !setupCompleted || readyBrainCount === 0,
            readyBrainCount,
          },
          node: this.nodeTransport.describe(),
          browser: this.getBrowserStatusWithHandoff(),
          spend: this.store.getDailySpend(this.config.dailyApiSpendCapUsd),
          credentials: this.creds.status(KNOWN_SECRET_KEYS),
          topics: this.store.listTopics(500),
          chatEvents,
          activityEvents: this.store.listEvents({ origin: "autonomous", limit: 80, omitRawCli: true }),
          activeTurn: this.frontDesk.activeState,
          outboundAudit: this.store.listOutboundAudit(30),
          tasks: this.store.listTasks(),
          agentTasks: this.tasks.list(60),
          articles: this.store.listArticles(50),
          voice: this.voice.status(),
          decisionModel: this.decisionModel.status(),
          engine: this.engineStatus(),
          approvals: this.store.listApprovals({ limit: 40 }),
          deliverables: this.store.listDeliverables(undefined, 40),
          jobs: this.store.listJobs({ limit: 30 }),
          memories: this.store.listMemories({ limit: 80 }),
          episodes: this.store.listEpisodes(40),
          memoryOverview: this.memoryOverview(),
          knowhow: listKnowHow(this.paths),
          sleepRuns: this.store.listSleepRuns(6),
          tools: this.tools.listDefinitions(),
          connectors: this.connectors.lastStatuses.length
            ? this.connectors.lastStatuses
            : await this.connectors.refreshStatuses(),
          githubData: this.connectors.getGitHubData(),
          mailData: this.connectors.getMailData(),
          calendarData: this.connectors.getCalendarData(),
          mcp: this.mcp.getStatusSnapshot(),
          liveEvents: this.store.listConnectorEvents(30),
          customApps: this.apps.listApps(),
          rightWingContext: this.rightWingContext,
          homePanels: this.store.listHomePanels(),
          needsMe: this.store.listNeedsMeItems(),
          awayBrief: this.buildAwayBrief(),
          autonomy: this.autonomy.getSnapshot(),
          driveRoots: this.drive.listRoots(),
          mounts: this.drive.listMounts(),
          vaultStatus: this.vault.status(),
          lockedUiElements: this.lockedUiElements,
        });
        return;
      }

      if (p === "/api/events" && method === "GET") {
        const originParam = url.searchParams.get("origin");
        const topicId = url.searchParams.get("topicId") ?? undefined;
        const limit = Number(url.searchParams.get("limit") ?? 120);
        const includeRaw = url.searchParams.get("includeRaw") === "1";
        const origin =
          originParam === "interactive" || originParam === "autonomous" ? originParam : undefined;
        sendJson(res, 200, {
          events: this.store.listEvents({ origin, topicId, limit, omitRawCli: !includeRaw }),
          topics: this.store.listTopics(500),
          spend: this.store.getDailySpend(this.config.dailyApiSpendCapUsd),
          activeTurn: this.frontDesk.activeState,
        });
        return;
      }

      const eventRawMatch = /^\/api\/events\/([^/]+)\/raw$/.exec(p);
      if (eventRawMatch && method === "GET") {
        const ev = this.store.getEvent(decodeURIComponent(eventRawMatch[1]!));
        if (!ev) {
          sendJson(res, 404, { error: "Event not found" });
          return;
        }
        sendJson(res, 200, { id: ev.id, rawCli: ev.rawCli ?? null });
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

      if (p === "/api/chat/voice" && method === "POST") {
        const body = await readJsonBody(req, 16 * 1024 * 1024);
        await this.handleVoiceChatTurn(body, res);
        return;
      }

      if (p.startsWith("/api/chat/voice/") && p.endsWith("/retry") && method === "POST") {
        const eventId = decodeURIComponent(p.slice("/api/chat/voice/".length, -"/retry".length));
        const ev = this.store.getEvent(eventId);
        const voiceMeta = (ev?.meta?.voice ?? null) as VoiceClipMeta | null;
        if (!ev || !voiceMeta?.id) {
          sendJson(res, 404, { error: "Voice message not found." });
          return;
        }
        const clipPath = this.findVoiceClipPath(voiceMeta.id);
        if (!clipPath) {
          sendJson(res, 404, { error: "Original audio clip is no longer available." });
          return;
        }
        if (!this.voice.isModelInstalled()) {
          sendJson(res, 409, { error: "Voice model is not installed yet.", voice: this.voice.status() });
          return;
        }
        this.store.updateEvent(eventId, {
          meta: {
            ...(ev.meta ?? {}),
            voice: { ...voiceMeta, status: "transcribing", error: undefined },
          },
        });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 202, { ok: true, eventId });
        void this.transcribeAndRouteVoiceEvent(eventId, clipPath, {
          offRecord: ev.offRecord,
          runnerId: ev.runnerId ?? this.config.activeRunner,
          model: ev.model ?? this.config.activeModel,
          feedbackChips: [],
          targetTaskId: typeof ev.meta?.targetTaskId === "string" ? ev.meta.targetTaskId : null,
          attachedPrefix: typeof ev.meta?.attachedPrefix === "string" ? ev.meta.attachedPrefix : "",
        });
        return;
      }

      if (p === "/api/voice/status" && method === "GET") {
        sendJson(res, 200, this.voice.status());
        return;
      }

      if (p === "/api/voice/setup" && method === "POST") {
        const body = await readJsonBody(req);
        const rawModel = typeof body.modelId === "string" ? body.modelId : this.voice.getActiveModelId();
        const modelId: VoiceModelId =
          rawModel === "whisper-large-v3-turbo" ? "whisper-large-v3-turbo" : "parakeet-tdt-0.6b-v3";
        this.voice.setActiveModel(modelId);
        this.config = { ...this.config, voiceModel: modelId };
        saveConfig(this.paths, this.config);
        void this.voice.ensureModel(modelId).catch(() => {
          // error recorded in voice.status().lastError
        });
        sendJson(res, 202, { ok: true, voice: this.voice.status() });
        return;
      }

      if (p === "/api/voice/model" && method === "POST") {
        const body = await readJsonBody(req);
        const rawModel = typeof body.modelId === "string" ? body.modelId : "";
        if (rawModel !== "parakeet-tdt-0.6b-v3" && rawModel !== "whisper-large-v3-turbo") {
          sendJson(res, 400, { error: "Unsupported voice model." });
          return;
        }
        const status = this.voice.setActiveModel(rawModel);
        this.config = { ...this.config, voiceModel: rawModel };
        saveConfig(this.paths, this.config);
        sendJson(res, 200, { ok: true, voice: status });
        return;
      }

      if (p.startsWith("/api/voice/clips/") && method === "GET") {
        const voiceId = decodeURIComponent(p.slice("/api/voice/clips/".length));
        const clipPath = this.findVoiceClipPath(voiceId);
        if (!clipPath) {
          sendJson(res, 404, { error: "Voice clip not found." });
          return;
        }
        const data = readFileSync(clipPath);
        res.writeHead(200, {
          "Content-Type": this.voiceMimeForExt(extname(clipPath)),
          "Content-Length": String(data.length),
          "Cache-Control": "private, max-age=86400",
        });
        res.end(data);
        return;
      }

      if (p === "/api/chat/steer" && method === "POST") {
        const body = await readJsonBody(req);
        await this.handleChatTurn({ ...body, steer: true }, res);
        return;
      }

      if (p === "/api/chat/abort" && method === "POST") {
        sendJson(res, 200, { ok: true, aborted: this.frontDesk.abort() });
        return;
      }

      // ─── Async Agent Engine: Tasks ───
      if (await this.handleTaskRoutes(req, res, p, method, url)) return;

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
          ...(typeof body.decisionModelEnabled === "boolean"
            ? { decisionModelEnabled: body.decisionModelEnabled }
            : {}),
          ...(body.browserAutoOpen === "smart" || body.browserAutoOpen === "always" || body.browserAutoOpen === "manual"
            ? { browserAutoOpen: body.browserAutoOpen as BrowserAutoOpenMode }
            : {}),
          ...(body.tiers && typeof body.tiers === "object"
            ? { tiers: { ...this.config.tiers, ...(body.tiers as NeevConfig["tiers"]) } }
            : {}),
          ...(Array.isArray(body.providerFallbackOrder)
            ? {
              providerFallbackOrder: (body.providerFallbackOrder as unknown[]).filter(
                (x): x is RunnerId => RunnerIdSchema.safeParse(x).success,
              ),
            }
            : {}),
          ...(typeof body.maxParallelTasks === "number" && body.maxParallelTasks >= 1 && body.maxParallelTasks <= 8
            ? { maxParallelTasks: Math.floor(body.maxParallelTasks) }
            : {}),
          ...(typeof body.frontDeskModel === "string" ? { frontDeskModel: body.frontDeskModel } : {}),
          ...(typeof body.taskTimeoutMs === "number" && body.taskTimeoutMs >= 10_000 ? { taskTimeoutMs: body.taskTimeoutMs } : {}),
          ...(typeof body.warmSessions === "boolean" ? { warmSessions: body.warmSessions } : {}),
          ...(typeof body.memoryBudgetTokens === "number" && body.memoryBudgetTokens >= 4_000 && body.memoryBudgetTokens <= 16_000
            ? { memoryBudgetTokens: Math.floor(body.memoryBudgetTokens) }
            : {}),
          ...(typeof body.publicWebhookBaseUrl === "string"
            ? { publicWebhookBaseUrl: body.publicWebhookBaseUrl.trim().replace(/\/+$/, "") || undefined }
            : {}),
        };
        if (typeof body.warmSessions === "boolean") this.sessions.invalidateDetection();
        if (
          body.activeRunner !== undefined ||
          body.activeModel !== undefined ||
          body.frontDeskModel !== undefined ||
          body.memoryBudgetTokens !== undefined
        ) {
          invalidateFrozenSnapshots();
          this.frontDesk.invalidateSessions();
        }
        saveConfig(this.paths, this.config);
        this.tasks.pump();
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
        invalidateFrozenSnapshots();
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "identity_changed" });
        sendJson(res, 200, { ok: true, identity: this.identity });
        return;
      }

      if (p === "/api/roles" && method === "GET") {
        sendJson(res, 200, {
          presets: ROLE_PRESETS,
          activeRoleId: resolveActiveRoleId(this.identity),
        });
        return;
      }

      if (p === "/api/roles/select" && method === "POST") {
        const body = await readJsonBody(req);
        const parsedRole = AgentRoleIdSchema.safeParse(body.roleId);
        if (!parsedRole.success) {
          sendJson(res, 400, { error: "Invalid roleId" });
          return;
        }
        const roleId: AgentRoleId = parsedRole.data;
        const preset = getRolePreset(roleId);
        const customMd = typeof body.personaMarkdown === "string" && body.personaMarkdown.trim()
          ? body.personaMarkdown.trim()
          : preset.roleMarkdown;
        const nextTitle = typeof body.roleTitle === "string" && body.roleTitle.trim()
          ? body.roleTitle.trim().slice(0, 80)
          : preset.roleTitle;
        this.identity = {
          ...this.identity,
          roleId,
          roleTitle: nextTitle,
          personaMarkdown: customMd,
        };
        saveIdentity(this.paths, this.identity);
        invalidateFrozenSnapshots();
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "identity_changed" });
        sendJson(res, 200, { ok: true, identity: this.identity, activeRoleId: roleId });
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

      // ─── Stage 2: Tools, Action Gate, Undo, Tasks, Deliverables, Jobs, Memory & Sleep ───
      if (p === "/api/tools" && method === "GET") {
        sendJson(res, 200, { tools: this.tools.listDefinitions() });
        return;
      }

      if (p === "/api/tools/invoke" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "");
        const origin: EventOrigin = body.origin === "autonomous" ? "autonomous" : "interactive";
        const out = await this.tools.invoke(name, body.args ?? {}, {
          origin,
          turnId: typeof body.turnId === "string" ? body.turnId : null,
          jobId: typeof body.jobId === "string" ? body.jobId : null,
          waitForApproval: body.waitForApproval === true,
        });
        sendJson(res, out.ok || out.status === "waiting_approval" ? 200 : 400, out);
        return;
      }

      if (p === "/api/approvals" && method === "GET") {
        const originParam = url.searchParams.get("origin");
        const origin = originParam === "interactive" || originParam === "autonomous" ? originParam : undefined;
        sendJson(res, 200, { approvals: this.store.listApprovals({ origin, limit: 50 }) });
        return;
      }

      const approvalMatch = /^\/api\/approvals\/([^/]+)\/decide$/.exec(p);
      if (approvalMatch && method === "POST") {
        const body = await readJsonBody(req);
        const approve = body.approve === true;
        const out = await this.tools.decideApproval(approvalMatch[1]!, approve);
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      const undoDiffMatch = /^\/api\/undo\/([^/]+)\/diff$/.exec(p);
      if (undoDiffMatch && method === "GET") {
        const snap = this.store.getUndoSnapshot(undoDiffMatch[1]!);
        if (!snap) {
          sendJson(res, 404, { ok: false, error: "Undo snapshot not found" });
          return;
        }
        let beforeContent: string | null = null;
        let afterContent: string | null = null;
        let rootId = "workspace";
        let relPath = "";
        try {
          const parsed = JSON.parse(snap.beforeJson ?? "{}") as {
            rootId?: string;
            relPath?: string;
            content?: string | null;
          };
          if (typeof parsed.content === "string") beforeContent = parsed.content;
          if (typeof parsed.rootId === "string") rootId = parsed.rootId;
          if (typeof parsed.relPath === "string") relPath = parsed.relPath;
        } catch {
          // ignore malformed JSON
        }
        if (relPath) {
          try {
            const resolved = this.drive.resolveAnyPath(relPath, rootId, false);
            if (existsSync(resolved.abs)) {
              afterContent = readFileSync(resolved.abs, "utf8");
            }
          } catch {
            // file may have been removed or binary
          }
        }
        sendJson(res, 200, {
          ok: true,
          id: snap.id,
          label: snap.label,
          target: snap.target,
          undone: snap.undone,
          beforeContent,
          afterContent,
        });
        return;
      }

      const undoMatch = /^\/api\/undo\/([^/]+)$/.exec(p);
      if (undoMatch && method === "POST") {
        const out = await this.tools.undoSnapshot(undoMatch[1]!);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      if (p === "/api/tasks" && method === "GET") {
        sendJson(res, 200, { tasks: this.store.listTasks() });
        return;
      }

      if (p === "/api/tasks" && method === "POST") {
        const body = await readJsonBody(req);
        const title = String(body.title ?? "").trim();
        if (!title) {
          sendJson(res, 400, { error: "Task title is required" });
          return;
        }
        const task = this.store.createTask({
          title,
          notes: typeof body.notes === "string" ? body.notes : "",
          priority: body.priority === "high" || body.priority === "low" ? body.priority : "medium",
          dueDate: typeof body.dueDate === "string" ? body.dueDate : null,
        });
        this.broker.publish({ type: "tasks_changed" });
        sendJson(res, 201, { ok: true, task });
        return;
      }

      const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(p);
      if (taskMatch && method === "PATCH") {
        const body = await readJsonBody(req);
        const updated = this.store.updateTask(taskMatch[1]!, {
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
          ...(body.status === "open" || body.status === "in_progress" || body.status === "done"
            ? { status: body.status }
            : {}),
          ...(body.priority === "low" || body.priority === "medium" || body.priority === "high"
            ? { priority: body.priority }
            : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: "Task not found" });
          return;
        }
        this.broker.publish({ type: "tasks_changed" });
        sendJson(res, 200, { ok: true, task: updated });
        return;
      }

      if (taskMatch && method === "DELETE") {
        const deleted = this.store.deleteTask(taskMatch[1]!);
        this.broker.publish({ type: "tasks_changed" });
        sendJson(res, 200, { ok: deleted });
        return;
      }

      if (p === "/api/deliverables" && method === "GET") {
        const q = url.searchParams.get("q") ?? undefined;
        sendJson(res, 200, { deliverables: this.store.listDeliverables(q, 50) });
        return;
      }

      if (p === "/api/jobs" && method === "GET") {
        sendJson(res, 200, { jobs: this.store.listJobs({ limit: 40 }) });
        return;
      }

      if (p === "/api/jobs" && method === "POST") {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt ?? "").trim();
        if (!prompt) {
          sendJson(res, 400, { error: "Job prompt is required" });
          return;
        }
        const origin: EventOrigin = body.origin === "autonomous" ? "autonomous" : "interactive";
        if (origin === "autonomous" && (this.safeMode || this.config.autonomousPaused)) {
          sendJson(res, 423, { error: "Autonomous execution is paused." });
          return;
        }
        const parsedRunner = RunnerIdSchema.safeParse(body.runnerId ?? this.config.activeRunner);
        const runnerId: RunnerId = parsedRunner.success ? parsedRunner.data : this.config.activeRunner;
        const model = String(body.model ?? this.config.activeModel ?? "");
        const job = this.jobs.enqueue({
          title: typeof body.title === "string" ? body.title : undefined,
          prompt,
          origin,
          runnerId,
          model,
          maxSteps: typeof body.maxSteps === "number" ? body.maxSteps : 30,
          maxSpendUsd: typeof body.maxSpendUsd === "number" ? body.maxSpendUsd : 0.5,
        });
        sendJson(res, 202, { ok: true, job });
        return;
      }

      const jobActMatch = /^\/api\/jobs\/([^/]+)\/(steer|pause|kill|resume)$/.exec(p);
      if (jobActMatch && method === "POST") {
        const [, jobId, action] = jobActMatch;
        const body = await readJsonBody(req);
        if (action === "steer") {
          const ok = this.jobs.steer(jobId!, String(body.note ?? ""));
          sendJson(res, ok ? 200 : 404, { ok });
          return;
        }
        if (action === "pause") {
          sendJson(res, 200, { ok: true, job: this.jobs.pause(jobId!) });
          return;
        }
        if (action === "kill") {
          sendJson(res, 200, { ok: true, job: this.jobs.kill(jobId!) });
          return;
        }
        if (action === "resume") {
          const extra = typeof body.extraSteps === "number" ? body.extraSteps : 0;
          sendJson(res, 200, { ok: true, job: this.jobs.resume(jobId!, extra) });
          return;
        }
      }

      // Cross-Runner "Second Opinion" (Pattern #27)
      if (p === "/api/second-opinion" && method === "POST") {
        const body = await readJsonBody(req);
        const content = String(body.content ?? "").trim();
        const originalRunner = String(body.originalRunner ?? this.config.activeRunner);
        if (!content) {
          sendJson(res, 400, { error: "Content to critique is required" });
          return;
        }
        const doctor = this.runners.cachedDoctor.length ? this.runners.cachedDoctor : await this.runners.runDoctor();
        const requested = RunnerIdSchema.safeParse(body.runnerId);
        const alt = requested.success
          ? doctor.find((r) => r.id === requested.data)
          : doctor.find((r) => r.id !== originalRunner && r.id !== "replay" && r.installed && r.authenticated) ??
            doctor.find((r) => r.id !== originalRunner && r.installed && r.authenticated);
        if (!alt) {
          sendJson(res, 400, { error: "No alternative authenticated runner available for Second Opinion." });
          return;
        }
        const job = this.jobs.enqueue({
          title: `Second Opinion (${alt.id} reviewing ${originalRunner})`,
          prompt: [
            `A founder asked for a crisp SECOND OPINION critiquing the following response from ${originalRunner}.`,
            "Do NOT repeat what you agree with. Highlight ONLY:",
            "1. Concrete blind spots, risks, or mistakes",
            "2. Where you would take a different approach and why",
            "Keep it tight (under 12 lines).",
            "",
            "--- ORIGINAL RESPONSE ---",
            content.slice(0, 6000),
          ].join("\n"),
          origin: "interactive",
          runnerId: alt.id,
          model: alt.models[0]?.id ?? "",
          maxSteps: 5,
        });
        sendJson(res, 202, { ok: true, job, reviewer: alt.id });
        return;
      }

      // Harness-Agnostic Memory, Know-How & Nightly Sleep Consolidation
      if (p === "/api/memory" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        sendJson(res, 200, {
          memories: q ? this.store.searchMemories(q, 30) : this.store.listMemories({ limit: 80 }),
          episodes: q ? this.store.searchEpisodes(q, 15) : this.store.listEpisodes(40),
          knowhow: listKnowHow(this.paths),
          sleepRuns: this.store.listSleepRuns(8),
        });
        return;
      }

      if (p === "/api/memory" && method === "POST") {
        const body = await readJsonBody(req);
        const content = String(body.content ?? "").trim();
        if (!content) {
          sendJson(res, 400, { error: "Memory content is required" });
          return;
        }
        const validTypes = new Set([
          "identity",
          "preference",
          "rule",
          "current_state",
          "project",
          "commitment",
          "person",
          "decision",
          "episode",
          "playbook",
          "insight",
        ]);
        const reqType = typeof body.memoryType === "string" && validTypes.has(body.memoryType)
          ? (body.memoryType as import("@neev/core").MemoryType)
          : undefined;
        const upsert = await upsertMemorySmart(
          this.store,
          this.paths,
          {
            content,
            category: typeof body.category === "string" ? body.category : reqType === "rule" ? "constraint" : reqType ?? "fact",
            ...(reqType ? { memoryType: reqType } : {}),
            ...(typeof body.isPrivate === "boolean" ? { isPrivate: body.isPrivate } : {}),
            permanence:
              body.permanence === "immutable" || body.permanence === "long" || body.permanence === "medium" || body.permanence === "short"
                ? body.permanence
                : "long",
            trust: body.permanence === "immutable" ? "pinned" : "stated",
            reviewStatus: "confirmed",
            entities: Array.isArray(body.entities) && body.entities.length > 0 ? body.entities.map(String) : extractEntities(content),
          },
          { embeddings: this.embeddings, decisionClient: this.decisionModel },
        );
        syncMemoryMarkdown(this.paths, this.store);
        invalidateFrozenSnapshots();
        commitBrainSnapshot(this.paths, `memory ${upsert.action}: ${upsert.memory.content.slice(0, 60)}`);
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 201, { ok: true, memory: upsert.memory, action: upsert.action, supersededId: upsert.supersededId });
        return;
      }

      if (p === "/api/memory/purge" && method === "POST") {
        const body = await readJsonBody(req);
        const keyword = String(body.keyword ?? "").trim();
        if (!keyword) {
          sendJson(res, 400, { error: "Keyword is required" });
          return;
        }
        const purged = this.store.purgeEverythingAbout(keyword);
        syncMemoryMarkdown(this.paths, this.store);
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "memory_changed" });
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 200, { ok: true, ...purged });
        return;
      }

      const epMatch = /^\/api\/memory\/episodes\/([^/]+)$/.exec(p);
      if (epMatch && method === "DELETE") {
        const ok = this.store.deleteEpisode(epMatch[1]!);
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok });
        return;
      }

      const memMatch = /^\/api\/memory\/([^/]+)$/.exec(p);
      if (memMatch && method === "PATCH") {
        const body = await readJsonBody(req);
        const updated = this.store.updateMemory(memMatch[1]!, {
          ...(typeof body.content === "string" && body.content.trim() ? { content: body.content } : {}),
          ...(typeof body.category === "string" ? { category: body.category } : {}),
          ...(body.permanence === "immutable" || body.permanence === "long" || body.permanence === "medium" || body.permanence === "short"
            ? { permanence: body.permanence }
            : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: "Memory not found" });
          return;
        }
        syncMemoryMarkdown(this.paths, this.store);
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, memory: updated });
        return;
      }

      if (memMatch && method === "DELETE") {
        const ok = this.store.deleteMemory(memMatch[1]!);
        syncMemoryMarkdown(this.paths, this.store);
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok });
        return;
      }

      if (p === "/api/knowhow" && method === "POST") {
        const body = await readJsonBody(req);
        const out = addKnowHowEntry(this.paths, String(body.target ?? "rules"), String(body.lesson ?? ""), "founder");
        if (!out.ok) {
          sendJson(res, 400, out);
          return;
        }
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 201, out);
        return;
      }

      if (p === "/api/decision/test" && method === "POST") {
        if (!this.decisionModel.isReady()) {
          sendJson(res, 400, {
            ok: false,
            error: "Add GEMINI_API_KEY and enable gemini-decision-2 first.",
            decisionModel: this.decisionModel.status(),
          });
          return;
        }
        const started = Date.now();
        const ans = await this.decisionModel.decide("Always reply casually without mentioning internal task numbers.", {
          contains_preference: { type: "bool", instructions: "Does this express a durable user preference?" },
          kind: {
            type: "choice",
            instructions: "Classify the message.",
            criteria: {
              greeting: "Pure greeting",
              preference: "User preference or rule",
              work: "Task request",
            },
          },
        });
        sendJson(res, 200, {
          ok: Boolean(ans),
          latencyMs: Date.now() - started,
          answers: ans,
          decisionModel: this.decisionModel.status(),
        });
        return;
      }

      if (p === "/api/memory/overview" && method === "GET") {
        sendJson(res, 200, this.memoryOverview());
        return;
      }

      // ─── Neev Memory v6 REST APIs (Now Board, Inbox, People Cards, Decisions, Commitments, Quiz, Weekly) ───

      if (p === "/api/memory/now-board" && method === "GET") {
        sendJson(res, 200, { ok: true, nowBoard: buildNowBoard(this.store) });
        return;
      }

      if (p === "/api/memory/inbox" && method === "GET") {
        sendJson(res, 200, { ok: true, items: this.store.listPendingInboxMemories(40) });
        return;
      }

      const inboxConfirmMatch = /^\/api\/memory\/inbox\/([^/]+)\/confirm$/.exec(p);
      if (inboxConfirmMatch && method === "POST") {
        const memId = decodeURIComponent(inboxConfirmMatch[1]!);
        const confirmed = this.store.confirmInboxMemory(memId);
        if (!confirmed) {
          sendJson(res, 404, { error: "Memory not found" });
          return;
        }
        const eventsUpdated = this.store.syncMemoryInboxEventStatus(memId, "confirmed");
        let needsResolved = 0;
        if (this.store.listPendingInboxMemories(1).length === 0) {
          needsResolved = this.store.resolveNeedsMeByDedupePrefix("memory_inbox:");
        }
        syncMemoryMarkdown(this.paths, this.store);
        invalidateFrozenSnapshots();
        this.frontDesk.invalidateSessions();
        void this.embeddings.indexOne(this.store, "memory", confirmed.id, confirmed.content).catch(() => {});
        this.broker.publish({ type: "memory_changed" });
        if (eventsUpdated > 0) {
          this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        }
        if (needsResolved > 0) {
          this.broker.publish({ type: "needs_me_changed" });
        }
        sendJson(res, 200, { ok: true, memory: confirmed, overview: this.memoryOverview() });
        return;
      }

      const inboxRejectMatch = /^\/api\/memory\/inbox\/([^/]+)\/reject$/.exec(p);
      if (inboxRejectMatch && method === "POST") {
        const memId = decodeURIComponent(inboxRejectMatch[1]!);
        const rejected = this.store.rejectInboxMemory(memId);
        if (!rejected) {
          sendJson(res, 404, { error: "Memory not found" });
          return;
        }
        const eventsUpdated = this.store.syncMemoryInboxEventStatus(memId, "rejected");
        let needsResolved = 0;
        if (this.store.listPendingInboxMemories(1).length === 0) {
          needsResolved = this.store.resolveNeedsMeByDedupePrefix("memory_inbox:");
        }
        syncMemoryMarkdown(this.paths, this.store);
        invalidateFrozenSnapshots();
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "memory_changed" });
        if (eventsUpdated > 0) {
          this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        }
        if (needsResolved > 0) {
          this.broker.publish({ type: "needs_me_changed" });
        }
        sendJson(res, 200, { ok: true, memory: rejected, overview: this.memoryOverview() });
        return;
      }

      if (p === "/api/memory/people" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        const people = q ? this.store.searchPeopleCards(q, 50) : this.store.listPeopleCards(100);
        sendJson(res, 200, { ok: true, people });
        return;
      }

      if (p === "/api/memory/people" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { error: "name is required" });
          return;
        }
        const person = this.store.upsertPersonCard({
          name,
          kind: body.kind === "org" ? "org" : "person",
          role: typeof body.role === "string" ? body.role : undefined,
          company: typeof body.company === "string" ? body.company : undefined,
          relationship: typeof body.relationship === "string" ? body.relationship : undefined,
          howWeMet: typeof body.howWeMet === "string" ? body.howWeMet : undefined,
          status: typeof body.status === "string" ? body.status : undefined,
          tone: typeof body.tone === "string" ? body.tone : undefined,
          openLoop: typeof body.openLoop === "string" ? body.openLoop : undefined,
          contactInfo: typeof body.contactInfo === "string" ? body.contactInfo : undefined,
          notes: typeof body.notes === "string" ? body.notes : undefined,
          isPrivate: Boolean(body.isPrivate),
        });
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 201, { ok: true, person });
        return;
      }

      const personDelMatch = /^\/api\/memory\/people\/([^/]+)$/.exec(p);
      if (personDelMatch && method === "DELETE") {
        const ok = this.store.deletePersonCard(decodeURIComponent(personDelMatch[1]!));
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok });
        return;
      }

      if (p === "/api/memory/decisions" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        const decisions = q ? this.store.searchDecisions(q, 40) : this.store.listDecisions({ limit: 60 });
        sendJson(res, 200, { ok: true, decisions });
        return;
      }

      if (p === "/api/memory/decisions" && method === "POST") {
        const body = await readJsonBody(req);
        const title = String(body.title ?? "").trim();
        const choice = String(body.choice ?? "").trim();
        if (!title || !choice) {
          sendJson(res, 400, { error: "title and choice are required" });
          return;
        }
        const decision = this.store.addDecisionRecord({
          title,
          choice,
          rationale: typeof body.rationale === "string" ? body.rationale : "",
          alternatives: Array.isArray(body.alternatives) ? body.alternatives.map(String) : [],
          revisitAt: typeof body.revisitAt === "number" ? body.revisitAt : null,
          entities: Array.isArray(body.entities) ? body.entities.map(String) : [],
        });
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 201, { ok: true, decision });
        return;
      }

      const decPatchMatch = /^\/api\/memory\/decisions\/([^/]+)$/.exec(p);
      if (decPatchMatch && method === "PATCH") {
        const body = await readJsonBody(req);
        const updated = this.store.updateDecisionRecord(decodeURIComponent(decPatchMatch[1]!), {
          ...(body.status === "active" || body.status === "revisited" || body.status === "superseded" ? { status: body.status } : {}),
          ...(typeof body.rationale === "string" ? { rationale: body.rationale } : {}),
          ...(typeof body.revisitAt === "number" || body.revisitAt === null ? { revisitAt: body.revisitAt } : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: "Decision not found" });
          return;
        }
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, decision: updated });
        return;
      }

      if (p === "/api/memory/commitments" && method === "GET") {
        const status = (url.searchParams.get("status") as "open" | "done" | "cancelled" | "snoozed" | "all") ?? "open";
        sendJson(res, 200, { ok: true, commitments: this.store.listCommitments({ status, limit: 80 }) });
        return;
      }

      if (p === "/api/memory/commitments" && method === "POST") {
        const body = await readJsonBody(req);
        const title = String(body.title ?? "").trim();
        if (!title) {
          sendJson(res, 400, { error: "title is required" });
          return;
        }
        const commitment = this.store.addCommitment({
          owner: body.owner === "agent" || body.owner === "waiting_on" ? body.owner : "user",
          title,
          counterparty: typeof body.counterparty === "string" ? body.counterparty : "",
          dueAt: typeof body.dueAt === "number" ? body.dueAt : null,
          scheduleId: typeof body.scheduleId === "string" ? body.scheduleId : null,
        });
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 201, { ok: true, commitment });
        return;
      }

      const cmtPatchMatch = /^\/api\/memory\/commitments\/([^/]+)$/.exec(p);
      if (cmtPatchMatch && method === "PATCH") {
        const body = await readJsonBody(req);
        const updated = this.store.updateCommitment(decodeURIComponent(cmtPatchMatch[1]!), {
          ...(body.status === "open" || body.status === "done" || body.status === "cancelled" || body.status === "snoozed"
            ? { status: body.status }
            : {}),
          ...(typeof body.dueAt === "number" || body.dueAt === null ? { dueAt: body.dueAt } : {}),
          ...(typeof body.title === "string" ? { title: body.title } : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: "Commitment not found" });
          return;
        }
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, commitment: updated, overview: this.memoryOverview() });
        return;
      }

      if (p === "/api/memory/quiz" && method === "GET") {
        sendJson(res, 200, { ok: true, runs: this.store.listMemoryQuizRuns(14) });
        return;
      }

      if (p === "/api/memory/quiz/run" && method === "POST") {
        const run = await runMemoryQuiz(this.store, this.paths, { embeddings: this.embeddings });
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, run, overview: this.memoryOverview() });
        return;
      }

      if (p === "/api/memory/weekly-reflection" && method === "GET") {
        sendJson(res, 200, { ok: true, runs: this.store.listWeeklyReflections(8) });
        return;
      }

      if (p === "/api/memory/weekly-reflection/run" && method === "POST") {
        const run = await this.enqueueMemoryJob("manual_weekly_reflection", () =>
          runWeeklyReflection(this.paths, this.store, {
            runLlm: this.makeFastLlmRunner({ tier: "active", timeoutMs: 90_000 }),
            embeddings: this.embeddings,
          }),
        );
        this.frontDesk.invalidateSessions();
        this.publishPostSleepAlerts();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, run, overview: this.memoryOverview() });
        return;
      }

      if (p === "/api/memories/archived" && method === "GET") {
        sendJson(res, 200, { memories: this.store.listArchivedMemories(100) });
        return;
      }

      const memRestoreMatch = /^\/api\/memories\/([^/]+)\/restore$/.exec(p);
      if (memRestoreMatch && method === "POST") {
        const restored = this.store.restoreMemory(decodeURIComponent(memRestoreMatch[1]!));
        if (!restored) {
          sendJson(res, 404, { error: "Memory not found" });
          return;
        }
        syncMemoryMarkdown(this.paths, this.store);
        invalidateFrozenSnapshots();
        void this.embeddings.indexOne(this.store, "memory", restored.id, restored.content).catch(() => {});
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, memory: restored, overview: this.memoryOverview() });
        return;
      }

      const memPinMatch = /^\/api\/memories\/([^/]+)\/pin$/.exec(p);
      if (memPinMatch && method === "POST") {
        const pinned = this.store.pinMemoryImmutable(decodeURIComponent(memPinMatch[1]!));
        if (!pinned) {
          sendJson(res, 404, { error: "Memory not found" });
          return;
        }
        syncMemoryMarkdown(this.paths, this.store);
        invalidateFrozenSnapshots();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, memory: pinned, overview: this.memoryOverview() });
        return;
      }

      if (p === "/api/memories/prospective" && method === "GET") {
        sendJson(res, 200, { prospective: this.store.listProspectiveMemories({ status: "all", limit: 60 }) });
        return;
      }

      if (p === "/api/memories/prospective" && method === "POST") {
        const body = await readJsonBody(req);
        const triggerText = String(body.triggerText ?? "").trim();
        const actionNote = String(body.actionNote ?? "").trim();
        if (triggerText.length < 2 || actionNote.length < 3) {
          sendJson(res, 400, { error: "Both triggerText and actionNote are required." });
          return;
        }
        const expiresInDays = typeof body.expiresInDays === "number" && body.expiresInDays > 0 ? body.expiresInDays : null;
        const pm = this.store.addProspectiveMemory({
          triggerText,
          actionNote,
          expiresAt: expiresInDays ? Date.now() + expiresInDays * 24 * 60 * 60_000 : null,
        });
        void this.embeddings
          .indexOne(this.store, "prospective", pm.id, `${pm.triggerText} ${pm.actionNote}`)
          .catch(() => {});
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 201, { ok: true, prospective: pm, overview: this.memoryOverview() });
        return;
      }

      const pmDismissMatch = /^\/api\/memories\/prospective\/([^/]+)\/dismiss$/.exec(p);
      if (pmDismissMatch && method === "POST") {
        const pm = this.store.dismissProspectiveMemory(decodeURIComponent(pmDismissMatch[1]!));
        if (!pm) {
          sendJson(res, 404, { error: "Prospective memory not found" });
          return;
        }
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, prospective: pm, overview: this.memoryOverview() });
        return;
      }

      const pmDelMatch = /^\/api\/memories\/prospective\/([^/]+)$/.exec(p);
      if (pmDelMatch && method === "DELETE") {
        const ok = this.store.deleteProspectiveMemory(decodeURIComponent(pmDelMatch[1]!));
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok });
        return;
      }

      if (p === "/api/memory/entities" && method === "GET") {
        sendJson(res, 200, {
          entities: this.store.listTopEntities(50),
          edges: this.store.listEntityEdges(undefined, 80),
        });
        return;
      }

      const entDossierMatch = /^\/api\/memory\/entities\/([^/]+)$/.exec(p);
      if (entDossierMatch && method === "GET") {
        const entity = decodeURIComponent(entDossierMatch[1]!);
        sendJson(res, 200, { ok: true, dossier: this.store.getEntityDossier(entity) });
        return;
      }

      if (p === "/api/memory/history" && method === "GET") {
        sendJson(res, 200, { commits: listBrainHistory(this.paths, 30) });
        return;
      }

      const histDiffMatch = /^\/api\/memory\/history\/([^/]+)\/diff$/.exec(p);
      if (histDiffMatch && method === "GET") {
        const sha = decodeURIComponent(histDiffMatch[1]!);
        sendJson(res, 200, { ok: true, sha, diff: getBrainCommitDiff(this.paths, sha) });
        return;
      }

      const histRestoreMatch = /^\/api\/memory\/history\/([^/]+)\/restore$/.exec(p);
      if (histRestoreMatch && method === "POST") {
        const sha = decodeURIComponent(histRestoreMatch[1]!);
        const restored = restoreBrainSnapshot(this.paths, sha);
        if (!restored.ok) {
          sendJson(res, 400, restored);
          return;
        }
        invalidateFrozenSnapshots();
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ...restored, overview: this.memoryOverview(), commits: listBrainHistory(this.paths, 30) });
        return;
      }

      if (p === "/api/archive/search" && method === "POST") {
        const body = await readJsonBody(req);
        const parseDate = (v: unknown, endOfDay = false): number | undefined => {
          if (typeof v !== "string" || !v.trim()) return undefined;
          const ms = Date.parse(v.trim());
          if (!Number.isFinite(ms)) return undefined;
          return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? ms + 24 * 60 * 60_000 - 1 : ms;
        };
        const rawQuery = typeof body.query === "string" ? body.query.trim() : undefined;
        const temporal = rawQuery ? parseTemporalQuery(rawQuery) : { cleanedQuery: "" };
        const query = temporal.cleanedQuery || rawQuery;
        const topicId = typeof body.topicId === "string" ? body.topicId.trim() : undefined;
        const entity = typeof body.entity === "string" ? body.entity.trim() : undefined;
        const limit = typeof body.limit === "number" ? Math.min(50, Math.max(1, body.limit)) : 20;
        const messages = this.store.searchEventsFiltered({
          query,
          topicId,
          entity,
          dateFrom: parseDate(body.dateFrom, false) ?? temporal.dateFrom,
          dateTo: parseDate(body.dateTo, true) ?? temporal.dateTo,
          limit,
        });
        const topics = query ? this.store.listTopics(10, { query }) : [];
        const episodes = query ? this.store.searchEpisodes(query, 8) : [];
        const dossier = entity ? this.store.getEntityDossier(entity) : null;
        sendJson(res, 200, {
          ok: true,
          temporalWindow: temporal.label ?? null,
          messages,
          topics,
          episodes,
          ...(dossier ? { dossier } : {}),
        });
        return;
      }

      if (p === "/api/memory/compact" && method === "POST") {
        const resCmp = await this.enqueueMemoryJob("manual_compact", () =>
          runContextCompaction(this.store, this.paths, this.config.activeModel, {
            force: true,
            runLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 90_000 }),
            embeddings: this.embeddings,
            decisionClient: this.decisionModel,
            memoryBudgetTokens: this.config.memoryBudgetTokens ?? 8_000,
          }),
        );
        if (resCmp.compacted) {
          invalidateFrozenSnapshots();
          this.frontDesk.invalidateSessions();
          commitBrainSnapshot(this.paths, `manual compaction: #${resCmp.compaction?.fromSeq ?? 0}-${resCmp.compaction?.toSeq ?? 0}`);
        }
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, ...resCmp, overview: this.memoryOverview() });
        return;
      }

      if (p === "/api/memory/embeddings/setup" && method === "POST") {
        void this.embeddings
          .enableOnnx(this.store)
          .then(() => this.broker.publish({ type: "memory_changed" }))
          .catch(() => this.broker.publish({ type: "memory_changed" }));
        sendJson(res, 202, { ok: true, embeddings: this.embeddings.status(this.store) });
        return;
      }

      if (p === "/api/topics" && method === "GET") {
        const q = url.searchParams.get("q") ?? undefined;
        const daysBack = Number(url.searchParams.get("daysBack") ?? 0);
        const sinceMs = daysBack > 0 ? Date.now() - daysBack * 24 * 60 * 60_000 : undefined;
        const limit = Number(url.searchParams.get("limit") ?? 500);
        sendJson(res, 200, {
          topics: this.store.listTopics(limit, {
            ...(q ? { query: q } : {}),
            ...(sinceMs !== undefined ? { sinceMs } : {}),
          }),
          unsortedCount: this.store.getUnsortedEvents(250).length,
        });
        return;
      }

      if (p === "/api/topics/organize" && method === "POST") {
        const summary = await this.enqueueMemoryJob("manual_topics", () =>
          runDailyTopicOrganization(this.store, {
            runLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 60_000 }),
            embeddings: this.embeddings,
            decisionClient: this.decisionModel,
          }),
        );
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, summary, topics: this.store.listTopics(500) });
        return;
      }

      if (p === "/api/topics/merge" && method === "POST") {
        const body = await readJsonBody(req);
        const ok = this.store.mergeTopics(String(body.sourceId ?? ""), String(body.targetId ?? ""));
        if (!ok) {
          sendJson(res, 400, { error: "Valid sourceId and targetId are required." });
          return;
        }
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 200, { ok: true, topics: this.store.listTopics(500) });
        return;
      }

      const topicMatch = /^\/api\/topics\/([^/]+)$/.exec(p);
      if (topicMatch && method === "PATCH") {
        const body = await readJsonBody(req);
        const updated = this.store.updateTopic(topicMatch[1]!, {
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
          ...(body.kind === "project" || body.kind === "topic" || body.kind === "person" || body.kind === "ops" || body.kind === "general"
            ? { kind: body.kind }
            : {}),
          ...(typeof body.archived === "boolean" ? { archived: body.archived } : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: "Topic not found" });
          return;
        }
        this.broker.publish({ type: "timeline_changed", latestSeq: this.store.getLatestSeq() });
        sendJson(res, 200, { ok: true, topic: updated });
        return;
      }

      if (p === "/api/sleep/run" && method === "POST") {
        if (this.sleepRetryTimer) {
          clearTimeout(this.sleepRetryTimer);
          this.sleepRetryTimer = null;
        }
        const run = await this.enqueueMemoryJob("manual_sleep", () =>
          runSmartSleepConsolidation(this.paths, this.store, {
            runLlm: this.makeFastLlmRunner({ tier: "active", timeoutMs: 90_000 }),
            topicRunLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 60_000 }),
            embeddings: this.embeddings,
            decisionClient: this.decisionModel,
            memoryBudgetTokens: this.config.memoryBudgetTokens ?? 8_000,
          }),
        );
        invalidateFrozenSnapshots();
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, run, overview: this.memoryOverview() });
        return;
      }

      const sleepUndoMatch = /^\/api\/sleep\/([^/]+)\/undo$/.exec(p);
      if (sleepUndoMatch && method === "POST") {
        const removed = this.store.undoSleepRun(sleepUndoMatch[1]!);
        syncMemoryMarkdown(this.paths, this.store);
        this.frontDesk.invalidateSessions();
        this.broker.publish({ type: "memory_changed" });
        sendJson(res, 200, { ok: true, removed });
        return;
      }

      // ─── Stage 3A: Connector Hub & Native Apps (GitHub, Gmail, Google Calendar) ───
      if (p === "/api/connectors" && method === "GET") {
        const statuses = await this.connectors.refreshStatuses();
        sendJson(res, 200, {
          connectors: statuses,
          githubData: this.connectors.getGitHubData(),
          mailData: this.connectors.getMailData(),
          calendarData: this.connectors.getCalendarData(),
          mcp: this.mcp.getStatusSnapshot(),
          liveEvents: this.store.listConnectorEvents(30),
          customApps: this.apps.listApps(),
          rightWingContext: this.rightWingContext,
          homePanels: this.store.listHomePanels(),
          needsMe: this.store.listNeedsMeItems(),
          autonomy: this.autonomy.getSnapshot(),
          driveRoots: this.drive.listRoots(),
          mounts: this.drive.listMounts(),
          vaultStatus: this.vault.status(),
          lockedUiElements: this.lockedUiElements,
        });
        return;
      }

      const connActMatch = /^\/api\/connectors\/(github|gmail|calendar)\/(sync|login)$/.exec(p);
      if (connActMatch && method === "POST") {
        const id = connActMatch[1] as "github" | "gmail" | "calendar";
        const action = connActMatch[2]!;
        if (action === "login") {
          const out = await this.connectors.triggerLogin(id);
          sendJson(res, 200, out);
          return;
        }
        const out = await this.connectors.sync(id);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      if (p === "/api/connectors/github/issue" && method === "POST") {
        const body = await readJsonBody(req);
        const repo = String(body.repo ?? "").trim();
        const title = String(body.title ?? "").trim();
        const issueBody = String(body.body ?? "");
        if (!repo || !title) {
          sendJson(res, 400, { error: "Repository and title are required." });
          return;
        }
        const out = await this.connectors.github.createIssue(repo, title, issueBody);
        this.store.recordOutbound("github", repo, `Founder created issue: ${title}`, "interactive");
        void this.connectors.sync("github");
        sendJson(res, 201, { ok: true, ...out });
        return;
      }

      const gmailMsgMatch = /^\/api\/connectors\/gmail\/message\/([^/]+)$/.exec(p);
      if (gmailMsgMatch && method === "GET") {
        const threadId = url.searchParams.get("threadId") ?? undefined;
        const detail = await this.connectors.google.readMailDetail(gmailMsgMatch[1]!, threadId);
        sendJson(res, 200, { ok: true, ...detail, body: detail.cleanText || detail.text });
        return;
      }

      if (p === "/api/connectors/gmail/list" && method === "POST") {
        const body = await readJsonBody(req);
        const folder =
          body.folder === "inbox" ||
          body.folder === "unread" ||
          body.folder === "starred" ||
          body.folder === "sent" ||
          body.folder === "all"
            ? body.folder
            : "inbox";
        const out = await this.connectors.sync("gmail", {
          folder,
          query: typeof body.query === "string" ? body.query : "",
          pageToken: typeof body.pageToken === "string" ? body.pageToken : "",
          max: typeof body.max === "number" ? body.max : 25,
        });
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      if (p === "/api/connectors/gmail/modify" && method === "POST") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        if (!id) {
          sendJson(res, 400, { error: "Message ID required" });
          return;
        }
        const addLabelIds = Array.isArray(body.addLabelIds) ? body.addLabelIds.map(String) : [];
        const removeLabelIds = Array.isArray(body.removeLabelIds) ? body.removeLabelIds.map(String) : [];
        await this.connectors.google.modifyMailLabels(id, { addLabelIds, removeLabelIds });
        this.connectors.patchMailCache((cur) => ({
          ...cur,
          messages: cur.messages
            .map((m) => {
              if (m.id !== id) return m;
              const nextLabels = Array.from(
                new Set([...m.labels.filter((l) => !removeLabelIds.includes(l)), ...addLabelIds]),
              );
              return {
                ...m,
                labels: nextLabels,
                unread: nextLabels.includes("UNREAD"),
                starred: nextLabels.includes("STARRED"),
              };
            })
            .filter((m) => !(removeLabelIds.includes("INBOX") && (cur.folder ?? "inbox") === "inbox" && m.id === id)),
        }));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (p === "/api/connectors/gmail/archive" && method === "POST") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        if (!id) {
          sendJson(res, 400, { error: "Message ID required" });
          return;
        }
        await this.connectors.google.archiveMail(id);
        this.connectors.patchMailCache((cur) => ({
          ...cur,
          messages: cur.messages.filter((m) => m.id !== id),
        }));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (p === "/api/connectors/gmail/trash" && method === "POST") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        if (!id) {
          sendJson(res, 400, { error: "Message ID required" });
          return;
        }
        await this.connectors.google.trashMail(id);
        this.connectors.patchMailCache((cur) => ({
          ...cur,
          messages: cur.messages.filter((m) => m.id !== id),
        }));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (p === "/api/connectors/gmail/send" && method === "POST") {
        const body = await readJsonBody(req);
        const to = String(body.to ?? "").trim();
        const subject = String(body.subject ?? "").trim();
        const msgBody = String(body.body ?? "").trim();
        if (!to || !subject || !msgBody) {
          sendJson(res, 400, { error: "to, subject, and body are required" });
          return;
        }
        const rawAttachments = Array.isArray(body.attachments) ? body.attachments.map((x: unknown) => String(x).trim()).filter(Boolean) : [];
        const attachments = rawAttachments.map((raw) => {
          const ref = this.drive.resolveLocalReference(raw);
          if (ref.kind !== "file") throw new HttpError(400, `Attachment is not a file: ${raw}`);
          const resolved = this.drive.resolvePath(ref.rootId, ref.relPath, false);
          return { filename: ref.name, path: resolved.abs, sizeBytes: ref.sizeBytes };
        });
        await this.connectors.google.sendMail(to, subject, msgBody, {
          cc: typeof body.cc === "string" && body.cc.trim() ? body.cc.trim() : undefined,
          threadId: typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : undefined,
          inReplyTo: typeof body.inReplyTo === "string" && body.inReplyTo.trim() ? body.inReplyTo.trim() : undefined,
          references: typeof body.references === "string" && body.references.trim() ? body.references.trim() : undefined,
          attachments,
        });
        this.store.recordOutbound("gmail", to, `${subject}: ${msgBody.slice(0, 120)}`, "interactive");
        sendJson(res, 200, { ok: true, attachmentCount: attachments.length });
        return;
      }

      if (p === "/api/connectors/calendar/range" && method === "POST") {
        const body = await readJsonBody(req);
        const out = await this.connectors.sync("calendar", {
          timeMin: typeof body.timeMin === "string" ? body.timeMin : undefined,
          timeMax: typeof body.timeMax === "string" ? body.timeMax : undefined,
        });
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      if (p === "/api/connectors/calendar/event" && method === "POST") {
        const body = await readJsonBody(req);
        const summary = String(body.summary ?? "").trim();
        const start = String(body.start ?? "").trim();
        const end = String(body.end ?? "").trim();
        if (!summary || !start || !end) {
          sendJson(res, 400, { error: "summary, start, and end are required" });
          return;
        }
        const out = await this.connectors.google.createCalendarEvent({
          summary,
          start,
          end,
          allDay: Boolean(body.allDay),
          description: typeof body.description === "string" ? body.description : "",
          location: typeof body.location === "string" ? body.location : "",
          calendarId: typeof body.calendarId === "string" && body.calendarId.trim() ? body.calendarId.trim() : "primary",
          addMeet: Boolean(body.addMeet),
          attendees: Array.isArray(body.attendees) ? body.attendees.map(String).filter(Boolean) : undefined,
        });
        this.store.recordOutbound("calendar", "primary", `Founder scheduled: ${summary} (${start})`, "interactive");
        await this.connectors.sync("calendar");
        sendJson(res, 201, out);
        return;
      }

      const calEventMatch = /^\/api\/connectors\/calendar\/event\/([^/]+)$/.exec(p);
      if (calEventMatch && method === "PATCH") {
        const eventId = decodeURIComponent(calEventMatch[1]!);
        const body = await readJsonBody(req);
        await this.connectors.google.updateCalendarEvent(eventId, {
          calendarId: typeof body.calendarId === "string" ? body.calendarId : "primary",
          summary: typeof body.summary === "string" ? body.summary : undefined,
          start: typeof body.start === "string" ? body.start : undefined,
          end: typeof body.end === "string" ? body.end : undefined,
          allDay: typeof body.allDay === "boolean" ? body.allDay : undefined,
          description: typeof body.description === "string" ? body.description : undefined,
          location: typeof body.location === "string" ? body.location : undefined,
        });
        await this.connectors.sync("calendar");
        sendJson(res, 200, { ok: true });
        return;
      }

      if (calEventMatch && method === "DELETE") {
        const eventId = decodeURIComponent(calEventMatch[1]!);
        const calendarId = url.searchParams.get("calendarId") ?? "primary";
        await this.connectors.google.deleteCalendarEvent(eventId, calendarId);
        await this.connectors.sync("calendar");
        sendJson(res, 200, { ok: true });
        return;
      }

      // ─── MCP Server v2 (Streamable HTTP + Live SSE Subscriptions) ───
      if (p === "/mcp" && method === "GET") {
        const subParam = url.searchParams.get("subscribe") ?? "";
        const uris = subParam ? subParam.split(",").map((s) => s.trim()).filter(Boolean) : [];
        this.mcp.attachSseSession(res, uris);
        return;
      }

      if (p === "/mcp" && method === "POST") {
        const rawBody = await readJsonBody(req);
        const originHdr = req.headers["x-neev-origin"] === "autonomous" ? "autonomous" : "interactive";
        const turnIdHdr = typeof req.headers["x-neev-turn-id"] === "string" ? req.headers["x-neev-turn-id"] : null;
        if (Array.isArray(rawBody)) {
          const out = (
            await Promise.all(
              (rawBody as JsonRpcRequest[]).map((r) =>
                this.mcp.handleJsonRpc(r, { origin: originHdr, turnId: turnIdHdr }),
              ),
            )
          ).filter(Boolean);
          sendJson(res, 200, out);
          return;
        }
        const reply = await this.mcp.handleJsonRpc(rawBody as unknown as JsonRpcRequest, {
          origin: originHdr,
          turnId: turnIdHdr,
        });
        if (!reply) {
          res.writeHead(204);
          res.end();
          return;
        }
        sendJson(res, 200, reply);
        return;
      }

      if (p === "/api/mcp/status" && method === "GET") {
        sendJson(res, 200, {
          mcp: this.mcp.getStatusSnapshot(),
          liveEvents: this.store.listConnectorEvents(40),
        });
        return;
      }

      const mcpPackMatch = /^\/api\/mcp\/packs\/([^/]+)$/.exec(p);
      if (mcpPackMatch && method === "POST") {
        const packId = decodeURIComponent(mcpPackMatch[1]!) as ConnectorPackId;
        const body = await readJsonBody(req);
        const enabled = body.enabled !== false;
        this.connectors.setPackEnabled(packId, enabled);
        sendJson(res, 200, { ok: true, mcp: this.mcp.getStatusSnapshot() });
        return;
      }

      if (p === "/api/mcp/upstream" && method === "GET") {
        sendJson(res, 200, {
          servers: this.upstreamMcp.listStatuses(),
          presets: OFFICIAL_MCP_PRESETS,
        });
        return;
      }

      if (p === "/api/mcp/upstream" && method === "POST") {
        const body = await readJsonBody(req);
        const presetId = typeof body.presetId === "string" ? body.presetId.trim() : "";
        const preset = presetId ? OFFICIAL_MCP_PRESETS.find((pr) => pr.id === presetId) : undefined;
        const name = String(body.name ?? preset?.name ?? "").trim();
        const transport =
          body.transport === "stdio" ? "stdio" : body.transport === "http" ? "http" : (preset?.transport ?? "http");
        if (!name) {
          sendJson(res, 400, { error: "Server name or valid presetId is required." });
          return;
        }
        const serverStatus = await this.upstreamMcp.addOrUpdateServer({
          id: typeof body.id === "string" ? body.id : preset?.id,
          presetId: preset?.id,
          name,
          transport,
          url: typeof body.url === "string" ? body.url : preset?.url,
          command: typeof body.command === "string" ? body.command : preset?.command,
          args: Array.isArray(body.args) ? body.args.map(String) : preset?.args,
          authSource:
            body.authSource === "gh-token" ||
            body.authSource === "google-token" ||
            body.authSource === "mcp-oauth" ||
            body.authSource === "vault" ||
            body.authSource === "none"
              ? body.authSource
              : (preset?.authSource ?? "mcp-oauth"),
          vaultKey: typeof body.vaultKey === "string" ? body.vaultKey : preset?.vaultKey,
          policy:
            body.policy === "readonly" || body.policy === "trusted" || body.policy === "gated"
              ? body.policy
              : (preset?.defaultPolicy ?? "gated"),
          enabled: body.enabled !== false,
          maxTools: typeof body.maxTools === "number" ? body.maxTools : 40,
        });
        sendJson(res, 201, { ok: true, server: serverStatus, mcp: this.mcp.getStatusSnapshot() });
        return;
      }

      const upstreamOAuthStart = /^\/api\/mcp\/upstream\/([^/]+)\/oauth\/start$/.exec(p);
      if (upstreamOAuthStart && method === "POST") {
        const id = decodeURIComponent(upstreamOAuthStart[1]!);
        const out = await this.upstreamMcp.startOAuthLogin(id, this.listenUrl);
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      if (p === "/api/mcp/oauth/callback" && method === "GET") {
        const code = url.searchParams.get("code") ?? "";
        const state = url.searchParams.get("state") ?? "";
        const oauthErr = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "";
        const renderHtml = (ok: boolean, title: string, detail: string) => {
          res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Neev MCP OAuth</title>
            <style>body{font-family:system-ui,-apple-system,sans-serif;background:#F5EFE6;color:#1A1614;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
            .card{max-width:460px;background:#FFFDF9;border:2px solid #1A1614;box-shadow:5px 5px 0 #1A1614;border-radius:10px;padding:24px}
            .tag{font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:${ok ? "#157347" : "#C1121F"};margin-bottom:8px}
            h1{margin:0 0 8px;font-size:20px}p{margin:0 0 16px;font-size:14px;line-height:1.5;color:#4A423C}
            a{display:inline-block;padding:8px 14px;background:#E85D04;color:#fff;font-weight:700;text-decoration:none;border:1.5px solid #1A1614;border-radius:6px}</style>
            </head><body><div class="card"><div class="tag">${ok ? "● Connected to Neev" : "● Authorization Failed"}</div>
            <h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p><a href="${escapeHtml(this.listenUrl)}/">Return to Neev</a></div>
            ${ok ? "<script>setTimeout(()=>window.close(), 1800)</script>" : ""}</body></html>`);
        };
        if (oauthErr) {
          renderHtml(false, "Sign-In Cancelled", oauthErr);
          return;
        }
        const out = await this.upstreamMcp.oauth.handleCallback(code, state);
        if (!out.ok || !out.serverId) {
          renderHtml(false, "Could not complete OAuth", out.error ?? "Invalid callback");
          return;
        }
        const synced = await this.upstreamMcp.completeOAuthAndSync(out.serverId);
        renderHtml(
          true,
          `${out.serverName ?? out.serverId} Connected!`,
          synced.connected
            ? `Discovered ${synced.toolCount} official tools (${synced.gatedToolCount} protected by Neev's ActionGate). This tab will close automatically.`
            : `Token saved! ${synced.error ?? "Syncing tools in Neev…"}`,
        );
        return;
      }

      const upstreamTokenMatch = /^\/api\/mcp\/upstream\/([^/]+)\/token$/.exec(p);
      if (upstreamTokenMatch && method === "POST") {
        const id = decodeURIComponent(upstreamTokenMatch[1]!);
        const body = await readJsonBody(req);
        const token = String(body.token ?? "").trim();
        if (!token) {
          sendJson(res, 400, { error: "Token is required." });
          return;
        }
        const serverStatus = await this.upstreamMcp.saveManualToken(id, token);
        sendJson(res, 200, { ok: true, server: serverStatus, mcp: this.mcp.getStatusSnapshot() });
        return;
      }

      if (p === "/api/mcp/registry" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        const limit = Number(url.searchParams.get("limit") ?? 20);
        const entries = await this.upstreamMcp.searchOfficialRegistry(q, limit);
        sendJson(res, 200, { ok: true, entries });
        return;
      }

      const upstreamSyncMatch = /^\/api\/mcp\/upstream\/([^/]+)\/sync$/.exec(p);
      if (upstreamSyncMatch && method === "POST") {
        const id = decodeURIComponent(upstreamSyncMatch[1]!);
        const serverStatus = await this.upstreamMcp.syncServer(id);
        sendJson(res, 200, { ok: true, server: serverStatus, mcp: this.mcp.getStatusSnapshot() });
        return;
      }

      const upstreamIdMatch = /^\/api\/mcp\/upstream\/([^/]+)$/.exec(p);
      if (upstreamIdMatch && method === "PATCH") {
        const id = decodeURIComponent(upstreamIdMatch[1]!);
        const body = await readJsonBody(req);
        const updated = await this.upstreamMcp.updateServer(id, {
          ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(body.policy === "gated" || body.policy === "readonly" || body.policy === "trusted"
            ? { policy: body.policy }
            : {}),
          ...(typeof body.maxTools === "number" ? { maxTools: body.maxTools } : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: "Upstream MCP server not found." });
          return;
        }
        sendJson(res, 200, { ok: true, server: updated, mcp: this.mcp.getStatusSnapshot() });
        return;
      }

      if (upstreamIdMatch && method === "DELETE") {
        const id = decodeURIComponent(upstreamIdMatch[1]!);
        const removed = this.upstreamMcp.removeServer(id);
        sendJson(res, removed ? 200 : 404, { ok: removed, mcp: this.mcp.getStatusSnapshot() });
        return;
      }

      if (p === "/api/mcp/poll" && method === "POST") {
        const out = await this.liveEngine.pollOnce();
        sendJson(res, 200, {
          ok: true,
          checked: out.checked,
          emittedCount: out.emitted.length,
          emitted: out.emitted,
          mcp: this.mcp.getStatusSnapshot(),
          liveEvents: this.store.listConnectorEvents(40),
        });
        return;
      }

      if (p === "/api/mcp/resource" && method === "GET") {
        const uri = url.searchParams.get("uri") ?? "";
        if (!uri) {
          sendJson(res, 400, { error: "uri query param required" });
          return;
        }
        const content = await this.mcp.readResource(uri);
        sendJson(res, 200, { ok: true, content });
        return;
      }

      if (p === "/api/connectors/google/expand-scopes" && method === "POST") {
        const body = await readJsonBody(req);
        const services = Array.isArray(body.services) ? body.services.map(String).filter(Boolean) : undefined;
        const out = await this.connectors.triggerExpandedGoogleLogin(services);
        sendJson(res, 200, out);
        return;
      }

      // Universal Inbound Webhooks (`POST /api/webhooks/in/:hookId`) — Shopify, Stripe, GitHub & Custom User Systems
      const universalWebhookMatch = /^\/api\/webhooks\/in\/([^/]+)$/.exec(p);
      if (universalWebhookMatch && method === "POST") {
        const hookId = decodeURIComponent(universalWebhookMatch[1]!);
        const hook = this.store.getWebhookEndpoint(hookId);
        if (!hook) {
          sendJson(res, 404, { ok: false, error: `Webhook "${hookId}" not found.` });
          return;
        }
        if (!hook.enabled) {
          sendJson(res, 403, { ok: false, error: `Webhook "${hook.name}" is currently paused.` });
          return;
        }
        const rawBody = await readRawBody(req);
        const authCheck = verifyWebhookAuth(hook, rawBody, req.headers);
        if (!authCheck.ok) {
          sendJson(res, 401, { ok: false, error: authCheck.reason ?? "Webhook authentication failed." });
          return;
        }
        let bodyObj: Record<string, unknown> = {};
        if (rawBody.trim()) {
          try {
            const parsed = JSON.parse(rawBody) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              bodyObj = parsed as Record<string, unknown>;
            } else {
              bodyObj = { value: parsed };
            }
          } catch {
            bodyObj = { text: rawBody.slice(0, 2000) };
          }
        }
        const normalized = normalizeWebhookPayload(hook, bodyObj, req.headers);
        const ev = this.liveEngine.emitEvent({
          source: normalized.source,
          kind: normalized.kind,
          resourceUri: normalized.resourceUri,
          title: normalized.title,
          summary: normalized.summary,
          payload: normalized.payload,
        });
        this.store.touchWebhookEndpoint(hook.id, ev.title);
        this.broker.publish({ type: "autonomy_changed" });
        sendJson(res, 202, { ok: true, event: ev, webhookId: hook.id });
        return;
      }

      const webhookMatch = /^\/api\/webhooks\/(github|google)$/.exec(p);
      if (webhookMatch && method === "POST") {
        const source = webhookMatch[1] as "github" | "google";
        const body = await readJsonBody(req);
        const eventHdr = String(
          req.headers["x-github-event"] ?? req.headers["x-goog-resource-state"] ?? body.event ?? "push",
        );
        const ev = await this.liveEngine.ingestWebhook(source, eventHdr, body);
        sendJson(res, 202, { ok: true, event: ev });
        return;
      }

      // ─── Pass 3B: Shared Real Chromium Browser (`WEB` Tab) ───
      if (p === "/api/browser/status" && method === "GET") {
        sendJson(res, 200, { ok: true, browser: this.getBrowserStatusWithHandoff() });
        return;
      }

      if (p === "/api/browser/start" && method === "POST") {
        const body = await readJsonBody(req);
        const st = await this.browser.ensureStarted();
        try {
          await this.browser.setDownloadDir(this.paths.downloadsDir);
        } catch {
          // ignore if stub or unsupported
        }
        if (typeof body.url === "string" && body.url.trim()) {
          if (st.activeTabId && st.tabs.length === 1 && st.tabs[0]?.url === "about:blank") {
            await this.browser.navigate(st.activeTabId, body.url.trim(), "user");
          } else {
            await this.browser.openTab(body.url.trim(), { driver: "user" });
          }
        }
        sendJson(res, 200, { ok: true, browser: this.browser.status() });
        return;
      }

      if (p === "/api/browser/stream" && method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        const unsub = this.browser.subscribeFrames((frame) => {
          try {
            res.write(`data: ${JSON.stringify(frame)}\n\n`);
          } catch {
            // closed
          }
        });
        const ping = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(ping);
          }
        }, 20_000);
        ping.unref?.();
        res.on("close", () => {
          clearInterval(ping);
          unsub();
        });
        return;
      }

      if (p === "/api/browser/screenshot" && method === "GET") {
        const tabId = url.searchParams.get("tabId") ?? undefined;
        const frame = await this.browser.captureScreenshot(tabId);
        sendJson(res, 200, { ok: true, frame });
        return;
      }

      if (p === "/api/browser/resize" && method === "POST") {
        const body = await readJsonBody(req);
        await this.browser.resize(Number(body.width ?? 1280), Number(body.height ?? 800));
        sendJson(res, 200, { ok: true, browser: this.browser.status() });
        return;
      }

      if (p === "/api/browser/tabs" && method === "POST") {
        const body = await readJsonBody(req);
        const tab = await this.browser.openTab(typeof body.url === "string" ? body.url : "about:blank", {
          driver: body.driver === "agent" ? "agent" : "user",
          private: Boolean(body.private),
        });
        sendJson(res, 201, { ok: true, tab, browser: this.browser.status() });
        return;
      }

      const browserTabMatch = /^\/api\/browser\/tabs\/([^/]+)(?:\/(select|navigate|back|forward|reload|driver|private|mouse|key|text|read))?$/.exec(p);
      if (browserTabMatch) {
        const tabId = decodeURIComponent(browserTabMatch[1]!);
        const action = browserTabMatch[2];
        if (!action && method === "DELETE") {
          await this.browser.closeTab(tabId);
          sendJson(res, 200, { ok: true, browser: this.browser.status() });
          return;
        }
        if (action === "read" && method === "GET") {
          const snap = await this.browser.readPage(tabId, "user");
          sendJson(res, 200, { ok: true, snapshot: snap });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          if (action === "select") {
            const tab = await this.browser.selectTab(tabId);
            sendJson(res, 200, { ok: true, tab, browser: this.getBrowserStatusWithHandoff() });
            return;
          }
          if (action === "navigate") {
            const tab = await this.browser.navigate(tabId, String(body.url ?? ""), "user");
            sendJson(res, 200, { ok: true, tab, browser: this.getBrowserStatusWithHandoff() });
            return;
          }
          if (action === "back") {
            await this.browser.back(tabId);
            sendJson(res, 200, { ok: true });
            return;
          }
          if (action === "forward") {
            await this.browser.forward(tabId);
            sendJson(res, 200, { ok: true });
            return;
          }
          if (action === "reload") {
            await this.browser.reload(tabId);
            sendJson(res, 200, { ok: true });
            return;
          }
          if (action === "driver") {
            const nextDriver = body.driver === "agent" ? "agent" : "user";
            const tab = this.browser.setDriver(tabId, nextDriver);
            if (nextDriver === "agent") {
              this.completeBrowserHandoff(tabId);
            }
            sendJson(res, 200, { ok: true, tab, browser: this.getBrowserStatusWithHandoff() });
            return;
          }
          if (action === "private") {
            const tab = this.browser.setPrivate(tabId, Boolean(body.private));
            sendJson(res, 200, { ok: true, tab, browser: this.getBrowserStatusWithHandoff() });
            return;
          }
          if (action === "mouse") {
            await this.browser.mouseEvent(
              tabId,
              {
                type: (body.type as "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel") ?? "mousePressed",
                x: Number(body.x ?? 0),
                y: Number(body.y ?? 0),
                button: (body.button as "left" | "right" | "middle") ?? "left",
                clickCount: Number(body.clickCount ?? 1),
                deltaX: Number(body.deltaX ?? 0),
                deltaY: Number(body.deltaY ?? 0),
              },
              "user",
            );
            sendJson(res, 200, { ok: true });
            return;
          }
          if (action === "key") {
            await this.browser.keyEvent(
              tabId,
              {
                type: (body.type as "keyDown" | "keyUp" | "char") ?? "keyDown",
                key: typeof body.key === "string" ? body.key : undefined,
                code: typeof body.code === "string" ? body.code : undefined,
                text: typeof body.text === "string" ? body.text : undefined,
                modifiers: typeof body.modifiers === "number" ? body.modifiers : undefined,
                windowsVirtualKeyCode: typeof body.windowsVirtualKeyCode === "number" ? body.windowsVirtualKeyCode : undefined,
              },
              "user",
            );
            sendJson(res, 200, { ok: true });
            return;
          }
          if (action === "text") {
            await this.browser.insertText(tabId, String(body.text ?? ""), "user");
            sendJson(res, 200, { ok: true });
            return;
          }
        }
      }

      // ─── Pass 3C: STUDIO Universal File Workbench (`~/neev/files/`) ───
      const resolveStudioSafe = (rawRel: string): { abs: string; rel: string } => {
        const cleaned = rawRel.replace(/^\/+/, "").trim();
        if (!cleaned) throw new Error("File path is required");
        const root = resolve(this.paths.filesDir);
        const abs = resolve(root, cleaned);
        if (abs !== root && !abs.startsWith(root + "/")) {
          throw new Error("Path escapes ~/neev/files/");
        }
        return { abs, rel: relative(root, abs) };
      };

      if (p === "/api/studio/files" && method === "GET") {
        const root = resolve(this.paths.filesDir);
        mkdirSync(root, { recursive: true });
        const files: { path: string; name: string; ext: string; sizeBytes: number; modifiedAt: number }[] = [];
        const walk = (dir: string, depth = 0) => {
          if (depth > 5 || files.length >= 200) return;
          for (const entry of readdirSync(dir)) {
            if (entry.startsWith(".")) continue;
            const full = join(dir, entry);
            try {
              const st = statSync(full);
              if (st.isDirectory()) walk(full, depth + 1);
              else if (st.isFile()) {
                files.push({
                  path: relative(root, full),
                  name: entry,
                  ext: extname(entry).toLowerCase(),
                  sizeBytes: st.size,
                  modifiedAt: st.mtimeMs,
                });
              }
            } catch {
              // skip unreadable
            }
          }
        };
        walk(root);
        files.sort((a, b) => b.modifiedAt - a.modifiedAt);
        sendJson(res, 200, { ok: true, files, rootDir: root });
        return;
      }

      if (p === "/api/studio/file" && method === "GET") {
        const relParam = url.searchParams.get("path") ?? "";
        const { abs, rel } = resolveStudioSafe(relParam);
        if (!existsSync(abs) || !statSync(abs).isFile()) {
          sendJson(res, 404, { error: `File not found: ${rel}` });
          return;
        }
        const st = statSync(abs);
        const ext = extname(abs).toLowerCase();
        const binaryExts = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".zip", ".stl", ".glb", ".mp4"]);
        const isBinary = binaryExts.has(ext) || st.size > 2 * 1024 * 1024;
        sendJson(res, 200, {
          ok: true,
          path: rel,
          name: rel.split("/").pop() ?? rel,
          ext,
          sizeBytes: st.size,
          modifiedAt: st.mtimeMs,
          isBinary,
          content: isBinary ? null : readFileSync(abs, "utf8"),
        });
        return;
      }

      if (p === "/api/studio/raw" && method === "GET") {
        const relParam = url.searchParams.get("path") ?? "";
        const { abs } = resolveStudioSafe(relParam);
        if (!existsSync(abs) || !statSync(abs).isFile()) {
          sendJson(res, 404, { error: "File not found" });
          return;
        }
        const ext = extname(abs).toLowerCase();
        const ctMap: Record<string, string> = {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".gif": "image/gif",
          ".webp": "image/webp",
          ".svg": "image/svg+xml",
          ".pdf": "application/pdf",
          ".html": "text/html; charset=utf-8",
          ".htm": "text/html; charset=utf-8",
          ".csv": "text/csv; charset=utf-8",
          ".json": "application/json; charset=utf-8",
        };
        res.writeHead(200, { "Content-Type": ctMap[ext] ?? "application/octet-stream" });
        res.end(readFileSync(abs));
        return;
      }

      if (p === "/api/studio/file" && method === "PUT") {
        const body = await readJsonBody(req);
        const { abs, rel } = resolveStudioSafe(String(body.path ?? ""));
        const content = String(body.content ?? "");
        atomicWriteText(abs, content);
        const st = statSync(abs);
        this.store.recordDeliverable({
          name: rel.split("/").pop() ?? rel,
          path: rel,
          kind: extname(rel).slice(1) || "txt",
          sizeBytes: st.size,
          summary: `Edited in STUDIO (${st.size} bytes)`,
        });
        this.broker.publish({ type: "deliverables_changed" });
        sendJson(res, 200, { ok: true, path: rel, sizeBytes: st.size });
        return;
      }

      if (p === "/api/studio/file" && method === "DELETE") {
        const relParam = url.searchParams.get("path") ?? "";
        const { abs } = resolveStudioSafe(relParam);
        if (existsSync(abs) && statSync(abs).isFile()) {
          unlinkSync(abs);
          this.broker.publish({ type: "deliverables_changed" });
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (p === "/api/studio/diff" && method === "GET") {
        const relParam = url.searchParams.get("path") ?? "";
        const { abs, rel } = resolveStudioSafe(relParam);
        const snap = this.store.getLatestUndoForTarget("file_write", rel);
        const current = existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, "utf8") : "";
        let before: string | null = null;
        let existed = false;
        if (snap?.beforeJson) {
          try {
            const parsed = JSON.parse(snap.beforeJson) as { existed?: boolean; content?: string | null };
            existed = Boolean(parsed.existed);
            before = typeof parsed.content === "string" ? parsed.content : "";
          } catch {
            // ignore
          }
        }
        sendJson(res, 200, {
          ok: true,
          path: rel,
          hasDiff: Boolean(snap && before !== null && before !== current),
          undoId: snap?.id ?? null,
          label: snap?.label ?? null,
          createdAt: snap?.createdAt ?? null,
          existed,
          before: before ?? "",
          current,
        });
        return;
      }

      // ─── Pass 4A: Eye Sync Context, CDP Pin Inspector & Visual Annotations ───
      if (p === "/api/workspace/context" && method === "GET") {
        sendJson(res, 200, { ok: true, context: this.rightWingContext });
        return;
      }

      if (p === "/api/workspace/context" && method === "POST") {
        const body = await readJsonBody(req);
        const activeApp =
          body.activeApp === "browser" || body.activeApp === "studio" || body.activeApp === "apps"
            ? body.activeApp
            : "home";
        this.rightWingContext = {
          eyeSync: typeof body.eyeSync === "boolean" ? body.eyeSync : this.rightWingContext.eyeSync,
          activeApp,
          updatedAt: Date.now(),
          web: body.web && typeof body.web === "object" ? (body.web as RightWingContext["web"]) : undefined,
          studio: body.studio && typeof body.studio === "object" ? (body.studio as RightWingContext["studio"]) : undefined,
          apps: body.apps && typeof body.apps === "object" ? (body.apps as RightWingContext["apps"]) : undefined,
          pins: Array.isArray(body.pins) ? (body.pins as RightWingContext["pins"]) : undefined,
        };
        this.broker.publish({ type: "workspace_context_changed", context: this.rightWingContext });
        sendJson(res, 200, { ok: true, context: this.rightWingContext });
        return;
      }

      if (p === "/api/browser/inspect-point" && method === "POST") {
        const body = await readJsonBody(req);
        const x = Number(body.x ?? 0);
        const y = Number(body.y ?? 0);
        const tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const element = await this.browser.inspectPoint(tabId, x, y);
        sendJson(res, 200, { ok: true, element });
        return;
      }

      // ─── Pass 5: Unified `neev-browser` CLI & Agent Driver Endpoint ───
      if (p === "/api/browser/cmd" && method === "POST") {
        const body = await readJsonBody(req);
        const verb = String(body.verb ?? "").trim();
        const args = body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : {};
        const tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const headerTaskId = req.headers["x-neev-task-id"];
        const taskId =
          typeof body.taskId === "string" && body.taskId.trim()
            ? body.taskId.trim()
            : typeof headerTaskId === "string" && headerTaskId.trim()
              ? headerTaskId.trim()
              : undefined;
        const caller = body.caller === "user" && this.verifyHumanRequest(req) ? "user" : "agent";
        const out = await this.runAgentBrowserCommand({
          verb,
          args,
          tabId,
          taskId,
          caller,
          bypassRiskGuard: caller === "user",
        });

        sendJson(res, out.ok || out.challenge?.detected || out.riskyAction ? 200 : 400, out);
        return;
      }

      if (p === "/api/browser/show" && method === "POST") {
        const body = await readJsonBody(req);
        const targetUrl = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
        const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "Showing asset in viewport";
        const handoffToUser = body.handoffToUser === true;
        const rawKind = typeof body.viewportKind === "string" ? body.viewportKind : undefined;
        const validKinds = new Set<ViewportKind>(["product", "image", "document", "preview", "handoff", "peek"]);
        const viewportKind: ViewportKind =
          rawKind && validKinds.has(rawKind as ViewportKind)
            ? (rawKind as ViewportKind)
            : inferViewportKindFromUrl(targetUrl, { handoffToUser, interactive: true });
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
        const beforeUrl = typeof body.beforeUrl === "string" && body.beforeUrl.trim() ? body.beforeUrl.trim() : undefined;
        const undoId = typeof body.undoId === "string" && body.undoId.trim() ? body.undoId.trim() : undefined;
        const isUpdate = body.isUpdate === true;
        let tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const isLocalInteractiveUrl =
          Boolean(targetUrl) &&
          (targetUrl!.startsWith(`${this.listenUrl}/view/`) ||
            targetUrl!.startsWith(`${this.listenUrl}/app/`));
        if (targetUrl && !isLocalInteractiveUrl) {
          try {
            const tab = await this.browser.openTab(targetUrl, { driver: handoffToUser ? "user" : "agent" });
            tabId = tab.id;
          } catch {
            // Electron native stage opens directly via browser_open_requested
          }
        }
        this.broker.publish({
          type: "browser_open_requested",
          reason,
          ...(targetUrl ? { url: targetUrl } : {}),
          ...(tabId ? { tabId } : {}),
          handoffToUser,
          interactive: true,
          viewportKind,
          ...(title ? { title } : {}),
          ...(beforeUrl ? { beforeUrl } : {}),
          ...(undoId ? { undoId } : {}),
          ...(isUpdate ? { isUpdate: true } : {}),
        });
        sendJson(res, 200, { ok: true, text: `Opened Viewport (${viewportKind}): ${reason}`, url: targetUrl, tabId, viewportKind });
        return;
      }

      if (p === "/api/browser/hide" && method === "POST") {
        sendJson(res, 200, { ok: true, text: "Hidden Right Browser (tabs stay alive in background)." });
        return;
      }

      if (p === "/api/browser/signin-chrome" && method === "POST") {
        const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        const targetUrl = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
        try {
          const browser = await this.browser.openCleanSignInWindow(targetUrl);
          this.broker.publish({ type: "browser_changed" });
          sendJson(res, 200, {
            ok: true,
            browser,
            message: "Opened genuine Google Chrome on Neev's shared profile. Close Chrome when finished to resume automatically.",
          });
        } catch (err) {
          this.broker.publish({ type: "browser_changed" });
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : "Could not open visible Chrome sign-in window.",
          });
        }
        return;
      }

      if (p === "/api/browser/signin-resume" && method === "POST") {
        const browser = await this.browser.resumeAfterCleanSignIn();
        this.broker.publish({ type: "browser_changed" });
        sendJson(res, 200, {
          ok: true,
          browser,
          message: "Resumed Neev Browser with your authenticated session.",
        });
        return;
      }

      if (p === "/api/browser/handoff-complete" && method === "POST") {
        const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        const tabId = typeof body.tabId === "string" && body.tabId.trim() ? body.tabId.trim() : undefined;
        const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : undefined;
        const outcome = this.completeBrowserHandoff(tabId, { note });
        sendJson(res, 200, {
          ok: true,
          ...outcome,
          browser: this.getBrowserStatusWithHandoff(),
          message:
            outcome.resumedTaskIds.length > 0
              ? `Handed browser back to Kiran and resumed ${outcome.resumedTaskIds.length} waiting task(s).`
              : "Handed browser back to Kiran.",
        });
        return;
      }

      if (p === "/api/browser/handoff/submit-login" && method === "POST") {
        const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        const tabId = typeof body.tabId === "string" && body.tabId.trim() ? body.tabId.trim() : this.browser.status().activeTabId || undefined;
        const domain = typeof body.domain === "string" ? body.domain.trim() : "";
        const username = typeof body.username === "string" ? body.username.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        const saveToVault = body.saveToVault !== false;
        if (!username || !password) {
          sendJson(res, 400, { ok: false, error: "Username and password are required." });
          return;
        }
        // 1. Optional encrypted save to local AES-256-GCM Vault (never logged or passed to LLM)
        let savedToVault = false;
        if (saveToVault && domain && this.vault.isAvailable()) {
          try {
            this.vault.addCredential({
              label: domain,
              domain,
              username,
              password,
              trustTier: "auto",
              authMethod: "password",
            });
            savedToVault = true;
            this.broker.publish({ type: "vault_changed" });
          } catch {
            // Non-fatal if vault is locked or domain already saved
          }
        }
        // 2. Zero-Leak CDP Blind-Fill directly into the hidden browser tab (LLM never sees password!)
        let injected = false;
        if (tabId) {
          try {
            const deps = this.buildBlindFillDeps();
            const resFill = await deps.injectCredentialsIntoTab(tabId, { username, password, submit: true });
            injected = resFill.filledFields.length > 0;
          } catch {
            // Tab may be stubbed or closed
          }
        }
        const outcome = this.completeBrowserHandoff(tabId, {
          note: "Founder signed in via Zero-Leak Chat Login Card",
        });
        sendJson(res, 200, {
          ok: true,
          injected,
          savedToVault,
          ...outcome,
          browser: this.getBrowserStatusWithHandoff(),
        });
        return;
      }

      if (p === "/api/browser/handoff/submit-otp" && method === "POST") {
        const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        const tabId = typeof body.tabId === "string" && body.tabId.trim() ? body.tabId.trim() : this.browser.status().activeTabId || undefined;
        const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "").trim() : "";
        if (!code || code.length < 4 || code.length > 12) {
          sendJson(res, 400, { ok: false, error: "A valid 4–12 digit verification code is required." });
          return;
        }
        let injected = false;
        if (tabId) {
          try {
            const expr = `((otp) => {
              const setVal = (el, val) => {
                const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
                if (proto) proto.call(el, val); else el.value = val;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
              const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
              const singleCharBoxes = inputs.filter((el) => el.maxLength === 1 && (!el.type || el.type === 'text' || el.type === 'tel' || el.type === 'number'));
              if (singleCharBoxes.length >= otp.length) {
                for (let i = 0; i < otp.length; i++) setVal(singleCharBoxes[i], otp[i]);
              } else {
                const target = inputs.find((el) => /otp|code|verify|token|pin/i.test((el.name || '') + ' ' + (el.id || '') + ' ' + (el.placeholder || '') + ' ' + (el.autocomplete || '')))
                  || inputs.find((el) => el.type === 'tel' || el.type === 'number' || el.type === 'text');
                if (!target) return false;
                target.focus();
                setVal(target, otp);
              }
              const btn = Array.from(document.querySelectorAll('button, input[type="submit"]')).find((b) => visible(b) && /verify|submit|continue|confirm|next/i.test((b.innerText || b.value || '')));
              if (btn) btn.click();
              return true;
            })(${JSON.stringify(code)})`;
            injected = Boolean(await this.browser.evalInTab<boolean>(tabId, expr, "vault"));
          } catch {
            // Non-fatal
          }
        }
        const outcome = this.completeBrowserHandoff(tabId, {
          note: "Founder entered verification code via Chat OTP Card",
        });
        sendJson(res, 200, {
          ok: true,
          injected,
          ...outcome,
          browser: this.getBrowserStatusWithHandoff(),
        });
        return;
      }

      // ─── Agent-First V2: Neev Drive, Vault & 8-Tool Co-Design APIs ───
      if (p === "/api/files/notify-download" && method === "POST") {
        this.broker.publish({ type: "files_changed", rootId: "workspace" });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (
        await handleDriveRoutes(req, res, url, {
          drive: this.drive,
          apps: this.apps,
          store: this.store,
          theme: this.config.theme,
          listenUrl: this.listenUrl,
          searchContent: (q, opts) => this.fileIndex.search(q, opts),
          readJson: readJsonBody,
          sendJson,
          notifyChanged: (rootId, relPath, mtimeMs) => {
            this.broker.publish({
              type: "files_changed",
              ...(rootId ? { rootId } : {}),
              ...(relPath ? { relPath } : {}),
              ...(mtimeMs ? { mtimeMs } : {}),
            });
            if (rootId && relPath) {
              void this.fileIndex.indexSingleFile(rootId, relPath).catch(() => {});
            } else {
              void this.fileIndex.syncAll().catch(() => {});
            }
          },
        })
      ) {
        return;
      }

      if (
        await handleVaultRoutes(req, res, url, {
          vault: this.vault,
          broker: this.broker,
          blindFillDeps: () => {
            const { vault: _v, ...rest } = this.buildBlindFillDeps();
            return rest;
          },
          verifyHumanApproval: (r) => this.verifyHumanRequest(r),
          readJsonBody,
          sendJson,
        })
      ) {
        return;
      }

      if (p === "/api/codesign/inspect" && method === "POST") {
        const body = await readJsonBody(req);
        const tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const x = Number(body.x ?? 0);
        const y = Number(body.y ?? 0);
        const parentSteps = Math.max(0, Math.trunc(Number(body.parentSteps ?? 0)));
        const element = await this.browser.inspectHierarchy(tabId, x, y, parentSteps);
        sendJson(res, 200, { ok: true, element });
        return;
      }

      if (p === "/api/codesign/region" && method === "POST") {
        const body = await readJsonBody(req);
        const tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const rect = (body.rect && typeof body.rect === "object" ? body.rect : {}) as {
          x?: number; y?: number; width?: number; height?: number;
        };
        const outDir = resolve(this.paths.filesDir, ".annotations");
        const result = await this.browser.captureRegion(
          tabId,
          { x: Number(rect.x ?? 0), y: Number(rect.y ?? 0), width: Math.max(10, Number(rect.width ?? 100)), height: Math.max(10, Number(rect.height ?? 100)) },
          outDir,
        );
        sendJson(res, 200, { ok: true, ...result, relPath: `.annotations/${result.fileName}` });
        return;
      }

      if (p === "/api/codesign/style-preview" && method === "POST") {
        const body = await readJsonBody(req);
        const tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const selector = String(body.selector ?? "").trim();
        const styles = (body.styles && typeof body.styles === "object" ? body.styles : {}) as Record<string, string>;
        const result = await this.browser.applyStylePreview(tabId, selector, styles);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (p === "/api/codesign/style-reset" && method === "POST") {
        const body = await readJsonBody(req);
        const tabId = typeof body.tabId === "string" ? body.tabId : undefined;
        const selector = String(body.selector ?? "").trim();
        const result = await this.browser.resetStylePreview(tabId, selector);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (p === "/api/codesign/move-ghost" && method === "POST") {
        const body = await readJsonBody(req);
        const selector = String(body.selector ?? "element").trim();
        const label = String(body.label ?? selector).trim();
        const originRect = (body.originRect ?? { x: 0, y: 0, width: 100, height: 40 }) as { x: number; y: number; width: number; height: number };
        const targetRect = (body.targetRect ?? originRect) as { x: number; y: number; width: number; height: number };
        const viewport = (body.viewport ?? this.browser.status().viewport) as { width: number; height: number };
        const desc = buildMoveGhostDescriptor(selector, label, originRect, targetRect, viewport);
        sendJson(res, 200, { ok: true, descriptor: desc });
        return;
      }

      if (p === "/api/codesign/before-after" && method === "POST") {
        const body = await readJsonBody(req);
        const action = String(body.action ?? "list");
        const tabId = typeof body.tabId === "string" ? body.tabId : (this.browser.status().activeTabId ?? "default");
        const label = typeof body.label === "string" ? body.label : "Visual change";
        if (action === "capture_before") {
          const frame = await this.browser.captureScreenshot(tabId);
          this.beforeAfter.captureBefore(tabId, frame.dataBase64, label);
          sendJson(res, 200, { ok: true, captured: "before", tabId });
          return;
        }
        if (action === "commit_after") {
          const frame = await this.browser.captureScreenshot(tabId);
          const pair = this.beforeAfter.commitAfter(tabId, frame.dataBase64, label);
          sendJson(res, 200, { ok: true, pair, pairs: this.beforeAfter.list(tabId) });
          return;
        }
        sendJson(res, 200, { ok: true, pairs: this.beforeAfter.list(tabId), latest: this.beforeAfter.latest(tabId) ?? null });
        return;
      }

      if (p === "/api/codesign/locks" && method === "GET") {
        sendJson(res, 200, { ok: true, locks: this.lockedUiElements });
        return;
      }

      if (p === "/api/codesign/locks" && method === "POST") {
        const body = await readJsonBody(req);
        const selector = String(body.selector ?? "").trim();
        if (!selector) {
          sendJson(res, 400, { error: "selector is required" });
          return;
        }
        const urlPattern = String(body.urlPattern ?? "*").trim() || "*";
        const label = String(body.label ?? selector).trim();
        const lock: LockedUiElement = {
          id: `lock_${randomBytes(4).toString("hex")}`,
          urlPattern,
          selector,
          label,
          createdAt: Date.now(),
        };
        this.lockedUiElements = [...this.lockedUiElements.filter((l) => l.selector !== selector || l.urlPattern !== urlPattern), lock];
        sendJson(res, 201, { ok: true, lock, locks: this.lockedUiElements });
        return;
      }

      const lockDel = /^\/api\/codesign\/locks\/([^/]+)$/.exec(p);
      if (lockDel && method === "DELETE") {
        const id = decodeURIComponent(lockDel[1]!);
        this.lockedUiElements = this.lockedUiElements.filter((l) => l.id !== id);
        sendJson(res, 200, { ok: true, locks: this.lockedUiElements });
        return;
      }

      if (p === "/api/codesign/chips" && method === "POST") {
        const body = await readJsonBody(req);
        if (body.chip && typeof body.chip === "object") {
          this.broker.publish({ type: "ui_feedback_chip", chip: body.chip as UiFeedbackChip });
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (p === "/api/annotations/save" && method === "POST") {
        const body = await readJsonBody(req);
        const dataUrl = String(body.dataUrl ?? "");
        const match = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(dataUrl);
        if (!match) {
          sendJson(res, 400, { error: "Expected base64 image dataUrl" });
          return;
        }
        const ext = match[1] === "jpeg" ? "jpg" : match[1]!;
        const name = `pin-${Date.now()}.${ext}`;
        const relPath = `.annotations/${name}`;
        const abs = resolve(this.paths.filesDir, relPath);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, Buffer.from(match[2]!, "base64"));
        sendJson(res, 200, { ok: true, relPath, path: abs });
        return;
      }

      // ─── Pass 4B: Customizable HOME Panel Framework & Unified Needs Me Queue ───
      if (p === "/api/panels" && method === "GET") {
        sendJson(res, 200, { ok: true, panels: this.store.listHomePanels() });
        return;
      }

      if (p === "/api/panels" && method === "POST") {
        const body = await readJsonBody(req);
        const title = String(body.title ?? "").trim();
        const kind = String(body.kind ?? "note_brief");
        if (!title) {
          sendJson(res, 400, { error: "Panel title is required" });
          return;
        }
        const panel = this.store.upsertHomePanel({
          id: typeof body.id === "string" ? body.id : undefined,
          kind: kind as never,
          title,
          subtitle: typeof body.subtitle === "string" ? body.subtitle : "",
          size: body.size === 2 ? 2 : 1,
          pinned: body.pinned === true,
          accent: typeof body.accent === "string" ? (body.accent as never) : "terracotta",
          updatedBy: body.updatedBy === "kiran" ? "kiran" : "founder",
          data: body.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : {},
        });
        this.broker.publish({ type: "panels_changed", panelId: panel.id, updatedBy: panel.updatedBy });
        sendJson(res, 201, { ok: true, panel, panels: this.store.listHomePanels() });
        return;
      }

      if (p === "/api/panels/reorder" && method === "POST") {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        const panels = this.store.reorderHomePanels(ids);
        this.broker.publish({ type: "panels_changed", updatedBy: "founder" });
        sendJson(res, 200, { ok: true, panels });
        return;
      }

      if (p === "/api/panels/reset" && method === "POST") {
        const panels = this.store.resetDefaultHomePanels();
        this.broker.publish({ type: "panels_changed", updatedBy: "founder" });
        sendJson(res, 200, { ok: true, panels });
        return;
      }

      const panelMatch = /^\/api\/panels\/([^/]+)$/.exec(p);
      if (panelMatch) {
        const panelId = decodeURIComponent(panelMatch[1]!);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const updated = this.store.updateHomePanel(panelId, {
            ...(typeof body.title === "string" ? { title: body.title } : {}),
            ...(typeof body.subtitle === "string" ? { subtitle: body.subtitle } : {}),
            ...(body.size === 1 || body.size === 2 ? { size: body.size } : {}),
            ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
            ...(typeof body.accent === "string" ? { accent: body.accent as never } : {}),
            ...(body.data && typeof body.data === "object" ? { data: body.data as Record<string, unknown> } : {}),
            replaceData: body.replaceData === true,
            updatedBy: body.updatedBy === "kiran" ? "kiran" : "founder",
          });
          if (!updated) {
            sendJson(res, 404, { error: "Panel not found" });
            return;
          }
          this.broker.publish({ type: "panels_changed", panelId: updated.id, updatedBy: updated.updatedBy });
          sendJson(res, 200, { ok: true, panel: updated, panels: this.store.listHomePanels() });
          return;
        }
        if (method === "DELETE") {
          const ok = this.store.deleteHomePanel(panelId);
          this.broker.publish({ type: "panels_changed", panelId, updatedBy: "founder" });
          sendJson(res, ok ? 200 : 404, { ok, panels: this.store.listHomePanels() });
          return;
        }
      }

      // ─── Multi-Device Presence & "While You Were Away" Brief API ───
      if (p === "/api/presence" && method === "GET") {
        sendJson(res, 200, { ok: true, ...this.presence.getSnapshot(), awayBrief: this.buildAwayBrief() });
        return;
      }

      if (p === "/api/presence" && method === "POST") {
        const body = await readJsonBody(req);
        const clientId = typeof body.clientId === "string" && body.clientId.trim() ? body.clientId.trim() : "web-default";
        const rawSurface = typeof body.surface === "string" ? body.surface : "web";
        const surface: PresenceClientSurface =
          rawSurface === "desktop" || rawSurface === "mobile" || rawSurface === "cli" ? rawSurface : "web";
        const snap = this.presence.reportHeartbeat({
          clientId,
          surface,
          focused: body.focused === true,
          visible: body.visible !== false,
          lastInteractionAt: typeof body.lastInteractionAt === "number" ? body.lastInteractionAt : undefined,
        });
        sendJson(res, 200, { ok: true, ...snap, awayBrief: this.buildAwayBrief() });
        return;
      }

      if (p === "/api/presence/leave" && method === "POST") {
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const clientId = typeof body.clientId === "string" && body.clientId.trim() ? body.clientId.trim() : "web-default";
        const snap = this.presence.reportLeave(clientId);
        sendJson(res, 200, { ok: true, ...snap });
        return;
      }

      if (p === "/api/away-brief" && method === "GET") {
        sendJson(res, 200, { ok: true, awayBrief: this.buildAwayBrief() });
        return;
      }

      if (p === "/api/away-brief/dismiss" && method === "POST") {
        this.presence.resetLastAwayDuration();
        this.store.setKv("away_quiet_dismissed_at", String(Date.now()));
        this.broker.publish({ type: "needs_me_changed" });
        sendJson(res, 200, { ok: true, awayBrief: this.buildAwayBrief() });
        return;
      }

      if (p === "/api/needs-me" && method === "GET") {
        sendJson(res, 200, { ok: true, items: this.store.listNeedsMeItems(), awayBrief: this.buildAwayBrief() });
        return;
      }

      if (p === "/api/needs-me" && method === "POST") {
        const body = await readJsonBody(req);
        const title = String(body.title ?? "").trim();
        if (!title) {
          sendJson(res, 400, { error: "title is required" });
          return;
        }
        const explicitSurface: NeedsMeDeliverySurface | undefined =
          body.surface === "chat" || body.surface === "away_desk" ? body.surface : undefined;
        const item = this.createPresenceNeedsMe({
          category: typeof body.category === "string" ? (body.category as never) : undefined,
          severity: body.severity === "high" || body.severity === "low" ? body.severity : undefined,
          kind: typeof body.kind === "string" ? (body.kind as NeedsMeKind) : undefined,
          urgency: typeof body.urgency === "string" ? (body.urgency as NeedsMeUrgency) : undefined,
          ...(explicitSurface ? { surface: explicitSurface } : {}),
          title,
          impact: typeof body.impact === "string" ? body.impact : "",
          recommendation: typeof body.recommendation === "string" ? body.recommendation : "",
          primaryLabel: typeof body.primaryLabel === "string" ? body.primaryLabel : undefined,
          secondaryLabel: typeof body.secondaryLabel === "string" ? body.secondaryLabel : undefined,
          rightTarget: body.rightTarget && typeof body.rightTarget === "object" ? (body.rightTarget as never) : undefined,
          payload: body.payload && typeof body.payload === "object" ? (body.payload as NeedsMePayload) : null,
          onApprove: body.onApprove && typeof body.onApprove === "object" ? (body.onApprove as NeedsMeCallbackSpec) : null,
          taskId: typeof body.taskId === "string" ? body.taskId : null,
          missionId: typeof body.missionId === "string" ? body.missionId : null,
          triggerId: typeof body.triggerId === "string" ? body.triggerId : null,
          triggerEventId: typeof body.triggerEventId === "string" ? body.triggerEventId : null,
          dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : null,
          expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : null,
        });
        sendJson(res, 201, { ok: true, item, items: this.store.listNeedsMeItems(), awayBrief: this.buildAwayBrief() });
        return;
      }

      const needMoveMatch = /^\/api\/needs-me\/([^/]+)\/move-to-chat$/.exec(p);
      if (needMoveMatch && method === "POST") {
        const itemId = decodeURIComponent(needMoveMatch[1]!);
        const out = this.needsMe.moveToChat(itemId);
        if (!out.ok) {
          sendJson(res, 404, { ok: false, error: out.error ?? "Needs Me item not found" });
          return;
        }
        sendJson(res, 200, { ...out, items: this.store.listNeedsMeItems(), awayBrief: this.buildAwayBrief() });
        return;
      }

      const needRespondMatch = /^\/api\/needs-me\/([^/]+)\/(respond|decide)$/.exec(p);
      if (needRespondMatch && method === "POST") {
        const itemId = decodeURIComponent(needRespondMatch[1]!);
        const body = await readJsonBody(req);
        const rawAction = String(body.action ?? "approve");
        const validActions = new Set([
          "approve",
          "decline",
          "snooze",
          "choose",
          "submit_input",
          "request_changes",
          "handoff_done",
          "resolve",
        ]);
        const action = (validActions.has(rawAction) ? rawAction : "approve") as NeedsMeResponsePayload["action"];
        const out = await this.needsMe.respond(itemId, {
          action,
          choiceId: typeof body.choiceId === "string" ? body.choiceId : undefined,
          choiceLabel: typeof body.choiceLabel === "string" ? body.choiceLabel : undefined,
          editedBody: typeof body.editedBody === "string" ? body.editedBody : undefined,
          answers: body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : undefined,
          rememberDefault: body.rememberDefault === true,
          note: typeof body.note === "string" ? body.note : typeof body.reason === "string" ? body.reason : undefined,
          snoozeMinutes: typeof body.snoozeMinutes === "number" ? body.snoozeMinutes : undefined,
        });
        if (!out.ok) {
          sendJson(res, 404, { ok: false, error: out.error ?? "Needs Me item not found" });
          return;
        }
        sendJson(res, 200, { ...out, items: this.store.listNeedsMeItems(), awayBrief: this.buildAwayBrief() });
        return;
      }

      // ─── Pass 3C: Living Custom Apps Platform (`~/neev/apps/`) ───
      if (p === "/api/apps" && method === "GET") {
        sendJson(res, 200, { ok: true, apps: this.apps.listApps() });
        return;
      }

      if (p === "/api/apps" && method === "POST") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? body.name ?? "").trim();
        const name = String(body.name ?? id).trim();
        const code = String(body.code ?? "");
        if (!id || !code.trim()) {
          sendJson(res, 400, { error: "App id/name and code are required." });
          return;
        }
        const manifest = this.apps.saveApp({
          id,
          name,
          description: typeof body.description === "string" ? body.description : undefined,
          category: typeof body.category === "string" ? body.category : undefined,
          icon: typeof body.icon === "string" ? body.icon : undefined,
          entryFile: body.entryFile === "index.html" ? "index.html" : "App.tsx",
          code,
          syncCode: typeof body.syncCode === "string" ? body.syncCode : undefined,
        });
        this.broker.publish({ type: "deliverables_changed" });
        sendJson(res, 201, { ok: true, app: manifest, apps: this.apps.listApps() });
        return;
      }

      const appSubMatch = /^\/api\/apps\/([^/]+)(?:\/(bundle|source|state|sync))?$/.exec(p);
      if (appSubMatch) {
        const appId = decodeURIComponent(appSubMatch[1]!);
        const sub = appSubMatch[2];
        if (!sub && method === "DELETE") {
          const ok = this.apps.deleteApp(appId);
          this.broker.publish({ type: "deliverables_changed" });
          sendJson(res, ok ? 200 : 404, { ok, apps: this.apps.listApps() });
          return;
        }
        if (sub === "bundle" && method === "GET") {
          const theme = url.searchParams.get("theme") === "basalt" ? "basalt" : "limestone";
          const html = await this.apps.compileAppHtml(appId, theme);
          sendJson(res, 200, { ok: true, html });
          return;
        }
        if (sub === "source" && method === "GET") {
          sendJson(res, 200, { ok: true, ...this.apps.readAppSource(appId) });
          return;
        }
        if (sub === "state" && method === "GET") {
          sendJson(res, 200, { ok: true, state: this.apps.getAppState(appId) });
          return;
        }
        if (sub === "state" && method === "PUT") {
          const body = await readJsonBody(req);
          const stObj = body.state && typeof body.state === "object" ? (body.state as Record<string, unknown>) : {};
          this.apps.setAppState(appId, stObj);
          sendJson(res, 200, { ok: true });
          return;
        }
        if (sub === "sync" && method === "POST") {
          const out = await this.apps.runSync(appId);
          sendJson(res, out.ok ? 200 : 400, out);
          return;
        }
      }

      if (!p.startsWith("/api/") && this.serveStatic(res, p)) {
        return;
      }

      // ─── Pass 6: 24/7 Proactive Autonomy REST APIs (Schedules, Triggers, Heartbeat) ───
      if (p === "/api/autonomy" && method === "GET") {
        sendJson(res, 200, { ok: true, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      if (p === "/api/autonomy/schedules/parse" && method === "POST") {
        const body = await readJsonBody(req);
        const rawText = String(body.when ?? body.text ?? "");
        const parsed = parseNaturalMission(rawText, Date.now());
        if (!parsed) {
          const fallback = naturalLanguageToCron(rawText);
          if (!fallback) {
            sendJson(res, 400, { ok: false, error: "Could not parse schedule" });
            return;
          }
          sendJson(res, 200, { ok: true, ...fallback, nextRunAt: computeNextRunAt(fallback.cronExpr, Date.now()) });
          return;
        }
        sendJson(res, 200, { ok: true, ...parsed });
        return;
      }

      if (p === "/api/autonomy/schedules" && method === "POST") {
        const body = await readJsonBody(req);
        const now = Date.now();
        const name = String(body.name ?? "").trim();
        const prompt = String(body.prompt ?? "").trim();
        const nlParsed = typeof body.when === "string" && body.when.trim() ? parseNaturalMission(body.when, now) : null;

        let intervalSpec: ScheduleIntervalSpec | null =
          body.intervalSpec && typeof body.intervalSpec === "object"
            ? (body.intervalSpec as ScheduleIntervalSpec)
            : nlParsed?.intervalSpec ?? null;

        if (typeof body.runAt === "number" && Number.isFinite(body.runAt)) {
          intervalSpec = { mode: "once", runAt: body.runAt };
        } else if (typeof body.runAt === "string" && Number.isFinite(Date.parse(body.runAt))) {
          intervalSpec = { mode: "once", runAt: Date.parse(body.runAt) };
        }

        let cronExpr = String(body.cronExpr ?? "").trim();
        if (!cronExpr && intervalSpec) cronExpr = intervalSpecToCron(intervalSpec);
        if (!cronExpr && nlParsed) cronExpr = nlParsed.cronExpr;
        if (!cronExpr && typeof body.when === "string" && body.when.trim()) {
          cronExpr = naturalLanguageToCron(body.when)?.cronExpr ?? "";
          if (!cronExpr) {
            sendJson(res, 400, { error: `Could not understand schedule "${body.when}" — try e.g. "weekdays at 9am" or a cron expression.` });
            return;
          }
        }
        if (!name || !cronExpr || !prompt) {
          sendJson(res, 400, { error: "name, cronExpr (or intervalSpec/when), and prompt are required" });
          return;
        }
        const check = validateCronExpr(cronExpr);
        if (!check.valid) {
          sendJson(res, 400, { error: `Invalid cron expression: ${check.error}` });
          return;
        }

        const kind: ScheduleKind =
          body.kind === "recurring" || body.kind === "until_resolved" || body.kind === "strategic_monitor" || body.kind === "once"
            ? body.kind
            : intervalSpec?.mode === "once"
              ? "once"
              : nlParsed?.kind ?? "recurring";

        const parseOptionalTs = (v: unknown): number | null => {
          if (typeof v === "number" && Number.isFinite(v)) return v;
          if (typeof v === "string" && v.trim() && Number.isFinite(Date.parse(v))) return Date.parse(v);
          return null;
        };
        const expiresAt =
          parseOptionalTs(body.expiresAt) ??
          (typeof body.expiresInDays === "number" && Number.isFinite(body.expiresInDays) && body.expiresInDays > 0
            ? now + Math.round(body.expiresInDays * 24 * 3_600_000)
            : nlParsed?.expiresAt ?? null);
        const maxRuns =
          typeof body.maxRuns === "number" && Number.isFinite(body.maxRuns) && body.maxRuns > 0
            ? Math.floor(body.maxRuns)
            : nlParsed?.maxRuns ?? null;
        const stopCondition =
          typeof body.stopCondition === "string" && body.stopCondition.trim()
            ? body.stopCondition.trim()
            : nlParsed?.stopCondition ?? null;
        const deliveryMode: ScheduleDeliveryMode =
          body.deliveryMode === "always_chat" ||
          body.deliveryMode === "diff_only" ||
          body.deliveryMode === "draft_and_ask" ||
          body.deliveryMode === "silent_log"
            ? body.deliveryMode
            : nlParsed?.deliveryMode ?? (kind === "strategic_monitor" ? "diff_only" : "always_chat");
        const escalationPolicy: ScheduleEscalationPolicy =
          body.escalationPolicy === "auto_expire_silent" ||
          body.escalationPolicy === "escalate_needs_me" ||
          body.escalationPolicy === "summary_in_chat"
            ? body.escalationPolicy
            : nlParsed?.escalationPolicy ?? (kind === "until_resolved" && maxRuns !== null ? "escalate_needs_me" : "auto_expire_silent");

        const autoMatchKeywords = Array.isArray(body.autoMatchKeywords)
          ? body.autoMatchKeywords.map((x: unknown) => String(x).trim()).filter(Boolean)
          : undefined;
        const stateJson =
          body.stateJson && typeof body.stateJson === "object" && !Array.isArray(body.stateJson)
            ? (body.stateJson as Record<string, unknown>)
            : undefined;
        const nextRunAt =
          parseOptionalTs(body.nextRunAt) ?? computeNextRunFromSpec(intervalSpec, cronExpr, now);
        const description =
          typeof body.description === "string" && body.description.trim()
            ? body.description.trim()
            : nlParsed?.description ?? describeIntervalSpec(intervalSpec, cronExpr);

        const schedule = this.store.upsertSchedule({
          id: typeof body.id === "string" ? body.id : undefined,
          name,
          description,
          cronExpr,
          prompt,
          enabled: body.enabled !== false,
          status: body.enabled === false ? "paused" : "active",
          respectQuietHours: body.respectQuietHours !== false,
          nextRunAt,
          createdBy: body.createdBy === "agent" ? "agent" : "user",
          kind,
          intervalSpec,
          expiresAt,
          maxRuns,
          stopCondition,
          deliveryMode,
          escalationPolicy,
          stateJson,
          autoMatchKeywords,
        });
        this.broker.publish({ type: "autonomy_changed" });
        sendJson(res, 201, { ok: true, schedule, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const schedRunMatch = /^\/api\/autonomy\/schedules\/([^/]+)\/run$/.exec(p);
      if (schedRunMatch && method === "POST") {
        const id = decodeURIComponent(schedRunMatch[1]!);
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const out = await this.autonomy.runScheduleNow(id, { force: body.force === true });
        sendJson(res, out.ok ? 200 : 400, { ...out, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const schedResolveMatch = /^\/api\/autonomy\/schedules\/([^/]+)\/resolve$/.exec(p);
      if (schedResolveMatch && method === "POST") {
        const id = decodeURIComponent(schedResolveMatch[1]!);
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : "Marked resolved by user.";
        const schedule = await this.autonomy.resolveMission(id, note, { saveToMemory: body.saveToMemory !== false });
        if (!schedule) {
          sendJson(res, 404, { ok: false, error: "Mission not found" });
          return;
        }
        sendJson(res, 200, { ok: true, schedule, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const schedSnoozeMatch = /^\/api\/autonomy\/schedules\/([^/]+)\/snooze$/.exec(p);
      if (schedSnoozeMatch && method === "POST") {
        const id = decodeURIComponent(schedSnoozeMatch[1]!);
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const hours = typeof body.hours === "number" && Number.isFinite(body.hours) && body.hours > 0 ? body.hours : 24;
        const untilMs =
          typeof body.untilMs === "number" && Number.isFinite(body.untilMs)
            ? body.untilMs
            : Date.now() + Math.round(hours * 3_600_000);
        const schedule = this.autonomy.snoozeMission(id, untilMs, typeof body.reason === "string" ? body.reason : undefined);
        if (!schedule) {
          sendJson(res, 404, { ok: false, error: "Mission not found" });
          return;
        }
        sendJson(res, 200, { ok: true, schedule, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const schedRunsMatch = /^\/api\/autonomy\/schedules\/([^/]+)\/runs$/.exec(p);
      if (schedRunsMatch && method === "GET") {
        const id = decodeURIComponent(schedRunsMatch[1]!);
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit") ?? 20) || 20));
        sendJson(res, 200, { ok: true, runs: this.store.listScheduleRuns(id, limit) });
        return;
      }

      const schedMatch = /^\/api\/autonomy\/schedules\/([^/]+)$/.exec(p);
      if (schedMatch) {
        const id = decodeURIComponent(schedMatch[1]!);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const existing = this.store.getSchedule(id);
          if (!existing) {
            sendJson(res, 404, { error: "Schedule not found" });
            return;
          }
          const parseOptionalTs = (v: unknown): number | null => {
            if (v === null || v === "") return null;
            if (typeof v === "number" && Number.isFinite(v)) return v;
            if (typeof v === "string" && v.trim() && Number.isFinite(Date.parse(v))) return Date.parse(v);
            return null;
          };

          let nextSpec: ScheduleIntervalSpec | null =
            body.intervalSpec !== undefined
              ? (body.intervalSpec as ScheduleIntervalSpec | null)
              : existing.intervalSpec ?? null;
          if (body.runAt !== undefined) {
            const parsedRunAt = parseOptionalTs(body.runAt);
            if (parsedRunAt !== null) {
              nextSpec = { mode: "once", runAt: parsedRunAt };
            }
          }
          const nextCron =
            typeof body.cronExpr === "string" && body.cronExpr.trim()
              ? body.cronExpr.trim()
              : (body.intervalSpec !== undefined || body.runAt !== undefined) && nextSpec
                ? intervalSpecToCron(nextSpec)
                : existing.cronExpr;
          const check = validateCronExpr(nextCron);
          if (!check.valid) {
            sendJson(res, 400, { error: `Invalid cron expression: ${check.error}` });
            return;
          }
          const nextEnabled = typeof body.enabled === "boolean" ? body.enabled : existing.enabled;
          const timingChanged =
            body.intervalSpec !== undefined || body.runAt !== undefined || typeof body.cronExpr === "string";
          const schedule = this.store.updateSchedule(id, {
            ...(typeof body.name === "string" ? { name: body.name.trim() || existing.name } : {}),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            cronExpr: nextCron,
            ...(body.intervalSpec !== undefined || body.runAt !== undefined ? { intervalSpec: nextSpec } : {}),
            ...(typeof body.prompt === "string" ? { prompt: body.prompt } : {}),
            enabled: nextEnabled,
            ...(body.status === "active" ||
            body.status === "paused" ||
            body.status === "snoozed" ||
            body.status === "resolved" ||
            body.status === "expired"
              ? { status: body.status }
              : {}),
            ...(body.kind === "recurring" ||
            body.kind === "until_resolved" ||
            body.kind === "strategic_monitor" ||
            body.kind === "once"
              ? { kind: body.kind }
              : {}),
            ...(body.expiresAt !== undefined ? { expiresAt: parseOptionalTs(body.expiresAt) } : {}),
            ...(body.maxRuns !== undefined
              ? {
                  maxRuns:
                    body.maxRuns === null || body.maxRuns === ""
                      ? null
                      : Number.isFinite(Number(body.maxRuns)) && Number(body.maxRuns) > 0
                        ? Math.floor(Number(body.maxRuns))
                        : null,
                }
              : {}),
            ...(body.stopCondition !== undefined
              ? { stopCondition: typeof body.stopCondition === "string" && body.stopCondition.trim() ? body.stopCondition.trim() : null }
              : {}),
            ...(body.deliveryMode === "always_chat" ||
            body.deliveryMode === "diff_only" ||
            body.deliveryMode === "draft_and_ask" ||
            body.deliveryMode === "silent_log"
              ? { deliveryMode: body.deliveryMode }
              : {}),
            ...(body.escalationPolicy === "auto_expire_silent" ||
            body.escalationPolicy === "escalate_needs_me" ||
            body.escalationPolicy === "summary_in_chat"
              ? { escalationPolicy: body.escalationPolicy }
              : {}),
            ...(body.stateJson !== undefined ? { stateJson: body.stateJson as Record<string, unknown> | null } : {}),
            ...(Array.isArray(body.autoMatchKeywords)
              ? { autoMatchKeywords: body.autoMatchKeywords.map((x: unknown) => String(x).trim()).filter(Boolean) }
              : {}),
            ...(typeof body.respectQuietHours === "boolean" ? { respectQuietHours: body.respectQuietHours } : {}),
            ...(nextEnabled || timingChanged ? { snoozedUntil: null } : {}),
            nextRunAt:
              typeof body.nextRunAt === "number"
                ? body.nextRunAt
                : nextEnabled || timingChanged
                  ? computeNextRunFromSpec(nextSpec, nextCron, Date.now())
                  : existing.nextRunAt,
          });
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, 200, { ok: true, schedule, autonomy: this.autonomy.getSnapshot() });
          return;
        }
        if (method === "DELETE") {
          const ok = this.store.deleteSchedule(id);
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, ok ? 200 : 404, { ok, autonomy: this.autonomy.getSnapshot() });
          return;
        }
      }

      if (p === "/api/autonomy/triggers" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const promptTemplate = String(body.promptTemplate ?? "").trim();
        if (!name || !promptTemplate) {
          sendJson(res, 400, { error: "name and promptTemplate are required" });
          return;
        }
        const source = (typeof body.source === "string" && body.source.trim() ? body.source.trim().toLowerCase() : "any") as TriggerSource;
        const actionMode: TriggerActionMode =
          body.actionMode === "auto_safe" || body.actionMode === "notify_only" ? body.actionMode : "draft_and_ask";
        const conditions = Array.isArray(body.conditions) ? (body.conditions as TriggerCondition[]) : undefined;
        const trigger = this.store.upsertTrigger({
          id: typeof body.id === "string" ? body.id : undefined,
          name,
          description: typeof body.description === "string" ? body.description : "",
          source,
          eventKind: typeof body.eventKind === "string" && body.eventKind.trim() ? body.eventKind.trim() : null,
          matchQuery: typeof body.matchQuery === "string" ? body.matchQuery : "",
          conditions,
          actionMode,
          promptTemplate,
          cooldownMinutes: Number(body.cooldownMinutes ?? 5),
          enabled: body.enabled !== false,
        });
        this.broker.publish({ type: "autonomy_changed" });
        sendJson(res, 201, { ok: true, trigger, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const trigRunsMatch = /^\/api\/autonomy\/triggers\/([^/]+)\/runs$/.exec(p);
      if (trigRunsMatch && method === "GET") {
        const id = decodeURIComponent(trigRunsMatch[1]!);
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit") ?? 20) || 20));
        sendJson(res, 200, { ok: true, runs: this.store.listTriggerRuns(id, limit) });
        return;
      }

      const trigTestMatch = /^\/api\/autonomy\/triggers\/([^/]+)\/test$/.exec(p);
      if (trigTestMatch && method === "POST") {
        const id = decodeURIComponent(trigTestMatch[1]!);
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const out = await this.autonomy.testTrigger(
          id,
          {
            title: typeof body.title === "string" ? body.title : undefined,
            summary: typeof body.summary === "string" ? body.summary : undefined,
            source: typeof body.source === "string" ? (body.source as TriggerSource) : undefined,
            kind: typeof body.kind === "string" ? body.kind : undefined,
            payload: body.payload && typeof body.payload === "object" ? (body.payload as Record<string, unknown>) : undefined,
          },
          { force: body.force !== false },
        );
        sendJson(res, out.ok ? 200 : 400, { ...out, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const trigMatch = /^\/api\/autonomy\/triggers\/([^/]+)$/.exec(p);
      if (trigMatch) {
        const id = decodeURIComponent(trigMatch[1]!);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const trigger = this.store.updateTrigger(id, {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.source === "string" && body.source.trim() ? { source: body.source.trim().toLowerCase() } : {}),
            ...(body.eventKind !== undefined ? { eventKind: body.eventKind ? String(body.eventKind).trim() : null } : {}),
            ...(typeof body.matchQuery === "string" ? { matchQuery: body.matchQuery } : {}),
            ...(Array.isArray(body.conditions) ? { conditions: body.conditions as TriggerCondition[] } : {}),
            ...(body.actionMode === "draft_and_ask" || body.actionMode === "auto_safe" || body.actionMode === "notify_only"
              ? { actionMode: body.actionMode }
              : {}),
            ...(typeof body.promptTemplate === "string" ? { promptTemplate: body.promptTemplate } : {}),
            ...(typeof body.cooldownMinutes === "number" ? { cooldownMinutes: body.cooldownMinutes } : {}),
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          });
          if (!trigger) {
            sendJson(res, 404, { error: "Trigger not found" });
            return;
          }
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, 200, { ok: true, trigger, autonomy: this.autonomy.getSnapshot() });
          return;
        }
        if (method === "DELETE") {
          const ok = this.store.deleteTrigger(id);
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, ok ? 200 : 404, { ok, autonomy: this.autonomy.getSnapshot() });
          return;
        }
      }

      // ─── v7 Universal Inbound Webhooks Management ────────────────────────
      if (p === "/api/autonomy/webhooks" && method === "GET") {
        sendJson(res, 200, { ok: true, webhooks: this.store.listWebhookEndpoints(), baseUrl: this.config.publicWebhookBaseUrl || this.listenUrl });
        return;
      }

      if (p === "/api/autonomy/webhooks" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { error: "name is required" });
          return;
        }
        const authMode: WebhookAuthMode =
          body.authMode === "shopify_hmac" || body.authMode === "stripe_hmac" || body.authMode === "github_hmac" || body.authMode === "none"
            ? body.authMode
            : "bearer";
        const source =
          typeof body.source === "string" && body.source.trim()
            ? body.source.trim().toLowerCase()
            : name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
        const webhook = this.store.upsertWebhookEndpoint({
          id: typeof body.id === "string" ? body.id : undefined,
          name,
          description: typeof body.description === "string" ? body.description : "",
          source,
          authMode,
          secret: typeof body.secret === "string" ? body.secret : undefined,
          eventKindPath: typeof body.eventKindPath === "string" && body.eventKindPath.trim() ? body.eventKindPath.trim() : null,
          titlePath: typeof body.titlePath === "string" && body.titlePath.trim() ? body.titlePath.trim() : null,
          summaryPath: typeof body.summaryPath === "string" && body.summaryPath.trim() ? body.summaryPath.trim() : null,
          dedupeKeyPath: typeof body.dedupeKeyPath === "string" && body.dedupeKeyPath.trim() ? body.dedupeKeyPath.trim() : null,
          enabled: body.enabled !== false,
        });
        this.broker.publish({ type: "autonomy_changed" });
        const base = this.config.publicWebhookBaseUrl || this.listenUrl;
        sendJson(res, 201, { ok: true, webhook, endpointUrl: `${base}/api/webhooks/in/${webhook.id}`, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const whTestMatch = /^\/api\/autonomy\/webhooks\/([^/]+)\/test$/.exec(p);
      if (whTestMatch && method === "POST") {
        const id = decodeURIComponent(whTestMatch[1]!);
        const hook = this.store.getWebhookEndpoint(id);
        if (!hook) {
          sendJson(res, 404, { ok: false, error: "Webhook not found" });
          return;
        }
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const sampleBody =
          body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
            ? (body.payload as Record<string, unknown>)
            : {
                event: `${hook.source}.test`,
                title: `Test event from ${hook.name}`,
                summary: `Simulated inbound webhook payload to verify triggers connected to "${hook.source}".`,
              };
        const normalized = normalizeWebhookPayload(hook, sampleBody, {});
        const ev = this.liveEngine.emitEvent({
          source: normalized.source,
          kind: normalized.kind,
          resourceUri: normalized.resourceUri,
          title: normalized.title,
          summary: normalized.summary,
          payload: normalized.payload,
        });
        this.store.touchWebhookEndpoint(hook.id, ev.title);
        this.broker.publish({ type: "autonomy_changed" });
        sendJson(res, 200, { ok: true, event: ev, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const whMatch = /^\/api\/autonomy\/webhooks\/([^/]+)$/.exec(p);
      if (whMatch) {
        const id = decodeURIComponent(whMatch[1]!);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const existing = this.store.getWebhookEndpoint(id);
          if (!existing) {
            sendJson(res, 404, { error: "Webhook not found" });
            return;
          }
          const webhook = this.store.upsertWebhookEndpoint({
            id,
            name: typeof body.name === "string" ? body.name : existing.name,
            description: typeof body.description === "string" ? body.description : existing.description,
            source: typeof body.source === "string" ? body.source : existing.source,
            authMode:
              body.authMode === "bearer" || body.authMode === "shopify_hmac" || body.authMode === "stripe_hmac" || body.authMode === "github_hmac" || body.authMode === "none"
                ? body.authMode
                : existing.authMode,
            secret: typeof body.secret === "string" ? body.secret : existing.secret,
            eventKindPath: body.eventKindPath !== undefined ? (body.eventKindPath ? String(body.eventKindPath) : null) : existing.eventKindPath,
            titlePath: body.titlePath !== undefined ? (body.titlePath ? String(body.titlePath) : null) : existing.titlePath,
            summaryPath: body.summaryPath !== undefined ? (body.summaryPath ? String(body.summaryPath) : null) : existing.summaryPath,
            dedupeKeyPath: body.dedupeKeyPath !== undefined ? (body.dedupeKeyPath ? String(body.dedupeKeyPath) : null) : existing.dedupeKeyPath,
            enabled: typeof body.enabled === "boolean" ? body.enabled : existing.enabled,
          });
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, 200, { ok: true, webhook, autonomy: this.autonomy.getSnapshot() });
          return;
        }
        if (method === "DELETE") {
          const ok = this.store.deleteWebhookEndpoint(id);
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, ok ? 200 : 404, { ok, autonomy: this.autonomy.getSnapshot() });
          return;
        }
      }

      // ─── v7 $0 MCP Delta Watchers Management ─────────────────────────────
      if (p === "/api/autonomy/mcp-watchers" && method === "GET") {
        sendJson(res, 200, { ok: true, watchers: this.store.listMcpWatchers() });
        return;
      }

      if (p === "/api/autonomy/mcp-watchers" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const serverId = String(body.serverId ?? "").trim();
        const toolName = String(body.toolName ?? "").trim();
        if (!name || !serverId || !toolName) {
          sendJson(res, 400, { error: "name, serverId, and toolName are required" });
          return;
        }
        const watcher = this.store.upsertMcpWatcher({
          id: typeof body.id === "string" ? body.id : undefined,
          name,
          description: typeof body.description === "string" ? body.description : "",
          serverId,
          toolName,
          toolArgs: body.toolArgs && typeof body.toolArgs === "object" && !Array.isArray(body.toolArgs) ? (body.toolArgs as Record<string, unknown>) : {},
          source: typeof body.source === "string" && body.source.trim() ? body.source.trim().toLowerCase() : `mcp:${serverId}`,
          eventKind: typeof body.eventKind === "string" && body.eventKind.trim() ? body.eventKind.trim() : `${serverId}.${toolName}.new`,
          itemsPath: typeof body.itemsPath === "string" && body.itemsPath.trim() ? body.itemsPath.trim() : null,
          idField: typeof body.idField === "string" && body.idField.trim() ? body.idField.trim() : "id",
          titleField: typeof body.titleField === "string" && body.titleField.trim() ? body.titleField.trim() : "title",
          summaryField: typeof body.summaryField === "string" && body.summaryField.trim() ? body.summaryField.trim() : null,
          intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : 5,
          enabled: body.enabled !== false,
        });
        this.broker.publish({ type: "autonomy_changed" });
        sendJson(res, 201, { ok: true, watcher, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const mcpwPollMatch = /^\/api\/autonomy\/mcp-watchers\/([^/]+)\/poll$/.exec(p);
      if (mcpwPollMatch && method === "POST") {
        const id = decodeURIComponent(mcpwPollMatch[1]!);
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const out = await this.mcpWatchers.pollWatcher(id, {
          force: true,
          emitOnFirstPoll: body.emitOnFirstPoll === true,
        });
        sendJson(res, out.ok ? 200 : 400, { ...out, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      const mcpwMatch = /^\/api\/autonomy\/mcp-watchers\/([^/]+)$/.exec(p);
      if (mcpwMatch) {
        const id = decodeURIComponent(mcpwMatch[1]!);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const existing = this.store.getMcpWatcherWithCursor(id);
          if (!existing) {
            sendJson(res, 404, { error: "MCP watcher not found" });
            return;
          }
          const watcher = this.store.upsertMcpWatcher({
            id,
            name: typeof body.name === "string" ? body.name : existing.name,
            description: typeof body.description === "string" ? body.description : existing.description,
            serverId: typeof body.serverId === "string" ? body.serverId : existing.serverId,
            toolName: typeof body.toolName === "string" ? body.toolName : existing.toolName,
            toolArgs: body.toolArgs && typeof body.toolArgs === "object" ? (body.toolArgs as Record<string, unknown>) : existing.toolArgs,
            source: typeof body.source === "string" ? body.source : existing.source,
            eventKind: typeof body.eventKind === "string" ? body.eventKind : existing.eventKind,
            itemsPath: body.itemsPath !== undefined ? (body.itemsPath ? String(body.itemsPath) : null) : existing.itemsPath,
            idField: typeof body.idField === "string" ? body.idField : existing.idField,
            titleField: typeof body.titleField === "string" ? body.titleField : existing.titleField,
            summaryField: body.summaryField !== undefined ? (body.summaryField ? String(body.summaryField) : null) : existing.summaryField,
            intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : existing.intervalMinutes,
            enabled: typeof body.enabled === "boolean" ? body.enabled : existing.enabled,
          });
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, 200, { ok: true, watcher, autonomy: this.autonomy.getSnapshot() });
          return;
        }
        if (method === "DELETE") {
          const ok = this.store.deleteMcpWatcher(id);
          this.broker.publish({ type: "autonomy_changed" });
          sendJson(res, ok ? 200 : 404, { ok, autonomy: this.autonomy.getSnapshot() });
          return;
        }
      }

      if (p === "/api/autonomy/heartbeat" && method === "PATCH") {
        const body = await readJsonBody(req);
        const validSources = new Set(["gmail", "github", "calendar", "mcp", "any"]);
        const proactiveSources = Array.isArray(body.proactiveSources)
          ? body.proactiveSources.filter((s): s is TriggerSource => typeof s === "string" && validSources.has(s))
          : undefined;
        const heartbeat = this.store.saveHeartbeatConfig({
          ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(typeof body.intervalMinutes === "number" ? { intervalMinutes: Math.max(5, Math.min(720, body.intervalMinutes)) } : {}),
          ...(typeof body.quietStartHour === "number" ? { quietStartHour: Math.max(0, Math.min(23, body.quietStartHour)) } : {}),
          ...(typeof body.quietEndHour === "number" ? { quietEndHour: Math.max(0, Math.min(23, body.quietEndHour)) } : {}),
          ...(typeof body.proactiveTriageEnabled === "boolean" ? { proactiveTriageEnabled: body.proactiveTriageEnabled } : {}),
          ...(proactiveSources ? { proactiveSources } : {}),
          ...(typeof body.proactiveCoalesceSeconds === "number"
            ? { proactiveCoalesceSeconds: Math.max(0, Math.min(600, Math.floor(body.proactiveCoalesceSeconds))) }
            : {}),
          ...(typeof body.proactiveMaxWakeupsPerDay === "number"
            ? { proactiveMaxWakeupsPerDay: Math.max(1, Math.min(50, Math.floor(body.proactiveMaxWakeupsPerDay))) }
            : {}),
        });
        this.broker.publish({ type: "autonomy_changed" });
        sendJson(res, 200, { ok: true, heartbeat, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      if (p === "/api/autonomy/proactive/flush" && method === "POST") {
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const out = await this.autonomy.proactiveTriage.flushNow({ force: body.force === true });
        sendJson(res, 200, { ok: true, ...out, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      if (p === "/api/autonomy/proactive/check-now" && method === "POST") {
        this.lastInteractiveAt = Date.now();
        const pollOut = await this.liveEngine.pollOnce().catch(() => ({ checked: [] as string[], emitted: [] }));
        if (this.autonomy.proactiveTriage.pendingCount === 0) {
          this.autonomy.proactiveTriage.enqueueRecentActionable(60 * 60_000);
        }
        const out = await this.autonomy.proactiveTriage.flushNow({ force: true });
        sendJson(res, 200, {
          ok: true,
          polled: pollOut.checked,
          ...out,
          autonomy: this.autonomy.getSnapshot(),
        });
        return;
      }

      if (p === "/api/autonomy/heartbeat/run" && method === "POST") {
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
        const out = this.autonomy.runHeartbeatNow({ force: body.force === true });
        sendJson(res, 200, { ...out, autonomy: this.autonomy.getSnapshot() });
        return;
      }

      sendJson(res, 404, { error: `Not found: ${method} ${p}` });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, status, { error: msg });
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

    // Also listen on a local Unix Domain Socket (`~/neev/neevd.sock`) so local CLIs
    // (`neev-browser`, `neev-view`, `neev-tool`) work seamlessly even
    // inside network-sandboxed runner shells where loopback IP access is restricted.
    const candidateSock = join(this.paths.home, "neevd.sock");
    if (process.platform !== "win32" && candidateSock.length < 100 && !this.replayMode) {
      try {
        if (existsSync(candidateSock)) unlinkSync(candidateSock);
        const sockSrv = createServer((req, res) => {
          void this.handleRequest(req, res);
        });
        await new Promise<void>((resolveSock, rejectSock) => {
          sockSrv.once("error", rejectSock);
          sockSrv.listen(candidateSock, () => resolveSock());
        });
        try {
          chmodSync(candidateSock, 0o600);
        } catch {
          // ignore on filesystems without POSIX chmod
        }
        this.socketServer = sockSrv;
        this.socketPath = candidateSock;
      } catch {
        // Non-fatal fallback: HTTP loopback still works
      }
    }

    // Sweep any orphaned waiting ActionGate approvals left from a previous daemon run
    // (their in-memory waiters died on shutdown/restart so they would otherwise linger as zombies).
    this.gate.expireOrphanedOnStartup();

    // Auto-unlock local Password Vault quietly if the master password was saved in the OS keyring
    if (!this.replayMode) {
      try {
        const unlocked = this.vault.tryAutoUnlockFromKeyring();
        if (unlocked?.unlocked) {
          this.broker.publish({ type: "vault_changed" });
        }
      } catch {
        // non-fatal
      }
    }

    // Warm Doctor + Connectors asynchronously after listen so startup is instant
    void this.refreshNodeCapabilities();
    // Async Agent Engine: resume crash-interrupted tasks, then warm the Front Desk + 1 worker session.
    // Nightly smart sleep runs on a single unified schedule via AutonomyEngine (`sched_nightly_sleep`).
    this.tasks.start();
    this.autonomy.startEventListener();
    if (!this.replayMode) {
      this.memoryWatchdog.start();
    }
    if (!this.replayMode && this.config.warmSessions !== false) {
      setTimeout(() => {
        if (this.stopping) return;
        void this.frontDesk.prewarm();
        void this.sessions.prewarm(this.config.activeRunner, "interactive", 1);
      }, 50).unref?.();
    }
    if (!this.replayMode) {
      void this.connectors.refreshStatuses().then((list) => {
        if (this.stopping) return;
        for (const c of list) {
          const needsCalUpgrade =
            c.id === "calendar" && (this.connectors.getCalendarData().calendars?.length ?? 0) === 0;
          if (c.connected && (!c.lastSyncedAt || needsCalUpgrade)) {
            void this.connectors.sync(c.id);
          }
        }
      });
      // Adaptive polling: 45s while founder has Neev open, 3 min when away/idle to protect laptop battery!
      this.liveEngine.start(45_000, () => (this.broker.clientCount > 0 ? 45_000 : 180_000));
      this.autonomy.start();

      // Native desktop notifications (when UI closed) + Proactive Prospective Memory Triggers on live connector events!
      if (!this.unsubNotifyBroker) {
        this.unsubNotifyBroker = this.broker.onNotice((notice) => {
          if (this.stopping) return;
          if (notice.type === "connector_event") {
            const ev = notice.event;
            const hay = `${ev.source} ${ev.title} ${ev.summary}`;
            void matchProspectiveMemories(this.store, hay, { embeddings: this.embeddings, limit: 2 })
              .then((hits) => {
                for (const pm of hits) {
                  this.store.markProspectiveTriggered(pm.id, ev.id);
                  this.createPresenceNeedsMe({
                    category: "proactive_move",
                    severity: "medium",
                    title: `Reminder triggered: ${pm.triggerText}`,
                    impact: `Matched ${ev.source}: "${ev.title.slice(0, 90)}" — ${pm.actionNote}`,
                    recommendation: pm.actionNote,
                    primaryLabel: "Got it",
                    secondaryLabel: "Dismiss",
                  });
                  this.broker.publish({ type: "memory_changed" });
                }
              })
              .catch(() => {});
          }
          if (this.presence.isActive()) return;
          if (notice.type === "approval_changed" && notice.status === "waiting") {
            const card = this.store.getApproval(notice.approvalId);
            sendDesktopNotification({
              title: `${this.identity.name} needs your approval`,
              body: card?.summary || "Open Neev to review and approve.",
              urgency: "critical",
              dedupeKey: `approval:${notice.approvalId}`,
            });
          } else if (notice.type === "task_finished") {
            const t = notice.task;
            if (t.status === "waiting_on_you") {
              sendDesktopNotification({
                title: `${this.identity.name} has a quick question`,
                body: t.question || t.title,
                urgency: "normal",
                dedupeKey: `question:${t.id}`,
              });
            } else if (t.status === "done" && t.origin !== "interactive" && t.lastProgress !== "No action needed") {
              sendDesktopNotification({
                title: `${this.identity.name} · ${t.title.replace(/^\[(?:Proactive|Schedule)\]\s*/i, "")}`,
                body: (t.resultSummary || "Ready for you in Neev.").slice(0, 180),
                urgency: "normal",
                dedupeKey: `done:${t.id}`,
              });
            }
          }
        });
      }

      // Laptop suspend / lid-close wake recovery (detects >60s wall-clock jump)
      if (!this.wakeMonitorTimer) {
        let lastClockMs = Date.now();
        this.wakeMonitorTimer = setInterval(() => {
          const now = Date.now();
          const driftMs = now - lastClockMs;
          lastClockMs = now;
          if (driftMs > 60_000 && !this.stopping) {
            console.log(`[neevd] system wake detected (+${Math.round(driftMs / 1000)}s sleep) — syncing signals & health`);
            void this.liveEngine.pollOnce().catch(() => {});
            void this.sessions.healthCheck().catch(() => {});
            void this.runners
              .runDoctor()
              .then((r) => this.broker.publish({ type: "doctor_updated", runners: r }))
              .catch(() => {});
            if (this.autonomy.proactiveTriage.pendingCount > 0) {
              void this.autonomy.proactiveTriage.flushNow().catch(() => {});
            }
          }
        }, 15_000);
        this.wakeMonitorTimer.unref?.();
      }
      // Two-speed near-real-time topic filing: silently files closed conversation blocks (>12m idle)
      // every 15 minutes so today's earlier conversations are already indexed by topic & entity!
      if (!this.fastTopicTimer) {
        this.fastTopicTimer = setInterval(() => {
          if (this.stopping || this.replayMode) return;
          if (this.store.countUnsortedEvents() === 0) return;
          void this.enqueueMemoryJob("fast_topic_timer", () =>
            runDailyTopicOrganization(this.store, {
              runLlm: this.makeFastLlmRunner({ tier: "fast", timeoutMs: 60_000 }),
              embeddings: this.embeddings,
              decisionClient: this.decisionModel,
              onlyClosedBlocks: true,
            }),
          )
            .then((sum) => {
              if (sum.messagesSorted > 0) {
                this.broker.publish({ type: "memory_changed" });
              }
            })
            .catch(() => {});
        }, 15 * 60_000);
        this.fastTopicTimer.unref?.();
      }
      void this.upstreamMcp.syncAllEnabled();
      void this.fileIndex.syncAll().catch(() => {});
      this.stopDriveWatcher = this.drive.startWatcher((rootId, relPath) => {
        if (this.stopping) return;
        this.broker.publish({ type: "files_changed", rootId });
        if (relPath) {
          void this.fileIndex.indexSingleFile(rootId, relPath).catch(() => {});
        }
      });
    }

    const addr = this.server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    this.listenUrl = `http://${host}:${actualPort}`;
    return { host, port: actualPort, url: this.listenUrl };
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.wakeMonitorTimer) {
      clearInterval(this.wakeMonitorTimer);
      this.wakeMonitorTimer = null;
    }
    if (this.fastTopicTimer) {
      clearInterval(this.fastTopicTimer);
      this.fastTopicTimer = null;
    }
    if (this.sleepRetryTimer) {
      clearTimeout(this.sleepRetryTimer);
      this.sleepRetryTimer = null;
    }
    if (this.unsubNotifyBroker) {
      this.unsubNotifyBroker();
      this.unsubNotifyBroker = null;
    }
    this.autonomy.stop();
    this.liveEngine.stop();
    this.upstreamMcp.close();
    this.connectors.close();
    this.mcp.close();
    if (this.stopDriveWatcher) {
      this.stopDriveWatcher();
      this.stopDriveWatcher = null;
    }
    this.frontDesk.stop();
    this.tasks.stop();
    this.memoryWatchdog.stop();
    this.sessions.stop();
    this.voice.dispose();
    this.jobs.killAll();
    this.nodeTransport.reapAll();
    // Unblock any pending browser handoff waiters & stop auto-close watchers cleanly on shutdown
    for (const entry of this.activeBrowserHandoffs.values()) {
      if (entry.autoWatcher) clearInterval(entry.autoWatcher);
      while (entry.waiters.length > 0) {
        entry.waiters.shift()!({ completed: false, timedOut: true });
      }
    }
    this.activeBrowserHandoffs.clear();
    await this.browser.closeAll();
    this.broker.close();
    if (this.socketServer) {
      await new Promise<void>((r) => this.socketServer!.close(() => r()));
      this.socketServer = null;
    }
    if (this.socketPath && existsSync(this.socketPath)) {
      try {
        unlinkSync(this.socketPath);
      } catch {
        // ignore
      }
      this.socketPath = null;
    }
    if (this.server) {
      await new Promise<void>((r) => this.server!.close(() => r()));
      this.server = null;
    }
    this.store.close();
  }
}
