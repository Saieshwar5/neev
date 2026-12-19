/**
 * Central Connector Hub (GitHub + Full Google Workspace Suite).
 *
 * Coordinates authentication, scope detection, toggleable MCP connector packs,
 * SQLite caching (0ms UI reads, 0 LLM tokens), deterministic sync, and exposes
 * unified operations to Native Right-Wing Apps, Kiran's ToolRegistry, and Neev MCP v2.
 */
import type {
  CalendarData,
  ConnectorId,
  ConnectorPackId,
  ConnectorStatus,
  DriveFileItem,
  GitHubData,
  GoogleTaskItem,
  MailData,
  MailFolder,
} from "@neev/core";
import type { EventBroker } from "../events-bus.ts";
import type { NeevStore } from "../store.ts";
import { GitHubConnector } from "./github.ts";
import { GoogleWorkspaceConnector } from "./google.ts";
import { ALL_PERSONAL_GOOGLE_SERVICES, GoogleSuiteConnector } from "./google-suite.ts";

const ALL_PACKS: ConnectorPackId[] = [
  "google-mail",
  "google-calendar",
  "google-drive",
  "google-docs",
  "google-tasks-people",
  "github",
];

export class ConnectorHub {
  readonly github = new GitHubConnector();
  readonly google = new GoogleWorkspaceConnector();
  readonly googleSuite = new GoogleSuiteConnector();
  private store: NeevStore;
  private broker: EventBroker;
  private cachedStatuses: ConnectorStatus[] = [];
  private cachedGoogleScopes: string[] = [];
  private closed = false;

  constructor(store: NeevStore, broker: EventBroker) {
    this.store = store;
    this.broker = broker;
  }

  close(): void {
    this.closed = true;
  }

  private readCache<T>(key: string, fallback: T): T {
    if (this.closed) return fallback;
    const raw = this.store.getKv(`connector_cache:${key}`);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private writeCache(key: string, value: unknown): void {
    if (this.closed) return;
    this.store.setKv(`connector_cache:${key}`, JSON.stringify(value));
  }

  // ─── PACK TOGGLES (Token-Smart MCP Pack Filtering) ─────────────────────
  getPackEnabledMap(): Record<ConnectorPackId, boolean> {
    const raw = this.store.getKv("mcp:packs");
    const defaults: Record<ConnectorPackId, boolean> = {
      "google-mail": true,
      "google-calendar": true,
      "google-drive": true,
      "google-docs": true,
      "google-tasks-people": true,
      github: true,
    };
    if (!raw) return defaults;
    try {
      const parsed = JSON.parse(raw) as Partial<Record<ConnectorPackId, boolean>>;
      for (const id of ALL_PACKS) {
        if (typeof parsed[id] === "boolean") defaults[id] = parsed[id]!;
      }
      return defaults;
    } catch {
      return defaults;
    }
  }

  isPackEnabled(packId: ConnectorPackId): boolean {
    return this.getPackEnabledMap()[packId] !== false;
  }

  setPackEnabled(packId: ConnectorPackId, enabled: boolean): Record<ConnectorPackId, boolean> {
    const map = this.getPackEnabledMap();
    map[packId] = enabled;
    this.store.setKv("mcp:packs", JSON.stringify(map));
    this.broker.publish({ type: "mcp_changed" });
    return map;
  }

  // ─── GOOGLE SCOPE DETECTION ───────────────────────────────────────────
  get googleScopes(): string[] {
    return this.cachedGoogleScopes;
  }

  hasGoogleScope(keyword: string): boolean {
    const k = keyword.toLowerCase();
    return this.cachedGoogleScopes.some((s) => s.toLowerCase().includes(k));
  }

  async refreshGoogleScopes(): Promise<string[]> {
    const probe = await this.google.probeAuthStatus();
    if (probe.ok) {
      this.cachedGoogleScopes = probe.tokenValid ? probe.scopes : [];
      return this.cachedGoogleScopes;
    }
    const info = await this.googleSuite.getAuthScopes();
    this.cachedGoogleScopes = info.valid ? info.scopes : [];
    return this.cachedGoogleScopes;
  }

  // ─── CACHED SNAPSHOTS ─────────────────────────────────────────────────
  getGitHubData(): GitHubData {
    return this.readCache<GitHubData>("github", { repos: [], items: [], notifications: [], syncedAt: null });
  }

  getMailData(): MailData {
    return this.readCache<MailData>("gmail", { messages: [], syncedAt: null });
  }

  getCalendarData(): CalendarData {
    return this.readCache<CalendarData>("calendar", { events: [], calendars: [], syncedAt: null });
  }

  getDriveFiles(): DriveFileItem[] {
    return this.readCache<DriveFileItem[]>("drive_recent", []);
  }

  getGoogleTasks(): GoogleTaskItem[] {
    return this.readCache<GoogleTaskItem[]>("google_tasks", []);
  }

  async refreshDriveCache(): Promise<DriveFileItem[]> {
    try {
      const files = await this.googleSuite.driveSearch("", 20);
      this.writeCache("drive_recent", files);
      this.broker.publish({ type: "connectors_changed", connectorId: "drive" });
      return files;
    } catch {
      return this.getDriveFiles();
    }
  }

  async refreshTasksCache(): Promise<GoogleTaskItem[]> {
    try {
      const tasks = await this.googleSuite.tasksListAll();
      this.writeCache("google_tasks", tasks);
      this.broker.publish({ type: "connectors_changed", connectorId: "tasks" });
      return tasks;
    } catch {
      return this.getGoogleTasks();
    }
  }

  /** Fast local cache mutation so UI updates feel instantaneous before background sync finishes */
  patchMailCache(updater: (cur: MailData) => MailData): void {
    const next = updater(this.getMailData());
    this.writeCache("gmail", next);
    this.broker.publish({ type: "connectors_changed" });
  }

  get lastStatuses(): ConnectorStatus[] {
    return this.cachedStatuses;
  }

  async refreshStatuses(): Promise<ConnectorStatus[]> {
    if (this.closed) return this.cachedStatuses;
    const ghData = this.getGitHubData();
    const mailData = this.getMailData();
    const calData = this.getCalendarData();
    const [gh, gmail, cal] = await Promise.all([
      this.github.status(ghData.syncedAt),
      this.google.status("gmail", mailData.syncedAt),
      this.google.status("calendar", calData.syncedAt),
      this.refreshGoogleScopes(),
    ]);
    if (this.closed) return this.cachedStatuses;
    const nextStatuses = [gh, gmail, cal];
    const changed = JSON.stringify(this.cachedStatuses) !== JSON.stringify(nextStatuses);
    this.cachedStatuses = nextStatuses;
    if (changed) {
      this.broker.publish({ type: "connectors_changed" });
    }
    return this.cachedStatuses;
  }

  async sync(
    id: ConnectorId,
    opts?: { folder?: MailFolder; query?: string; pageToken?: string; max?: number; timeMin?: string; timeMax?: string },
  ): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    try {
      if (id === "github") {
        const data = await this.github.sync();
        this.writeCache("github", data);
        await this.refreshStatuses();
        return { ok: true, data };
      }
      if (id === "gmail") {
        const data = await this.google.syncMail({
          max: opts?.max ?? 25,
          folder: opts?.folder ?? "inbox",
          query: opts?.query ?? "",
          pageToken: opts?.pageToken ?? "",
        });
        if (opts?.pageToken) {
          const prev = this.getMailData();
          const seen = new Set(prev.messages.map((m) => m.id));
          const merged = [...prev.messages, ...data.messages.filter((m) => !seen.has(m.id))];
          const combined: MailData = { ...data, messages: merged };
          this.writeCache("gmail", combined);
          await this.refreshStatuses();
          return { ok: true, data: combined };
        }
        this.writeCache("gmail", data);
        await this.refreshStatuses();
        return { ok: true, data };
      }
      if (id === "calendar") {
        const data = await this.google.syncCalendar({
          pastDays: 35,
          futureDays: 95,
          timeMin: opts?.timeMin,
          timeMax: opts?.timeMax,
        });
        this.writeCache("calendar", data);
        await this.refreshStatuses();
        return { ok: true, data };
      }
      return { ok: false, error: `Unknown connector: ${id}` };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await this.refreshStatuses();
      return { ok: false, error: msg };
    }
  }

  async triggerLogin(id: ConnectorId): Promise<{ started: boolean; authUrl?: string; message: string; command?: string }> {
    if (id === "github") return this.github.triggerLogin();
    return this.google.triggerLogin(() => {
      void (async () => {
        await this.sync("gmail");
        await this.sync("calendar");
      })();
    });
  }

  async triggerExpandedGoogleLogin(
    services: string[] = ALL_PERSONAL_GOOGLE_SERVICES,
  ): Promise<{ started: boolean; authUrl?: string; message: string; command?: string }> {
    return this.googleSuite.triggerExpandedLogin(services, () => {
      void (async () => {
        await this.refreshStatuses();
        await this.sync("gmail");
        await this.sync("calendar");
        await this.refreshDriveCache();
        await this.refreshTasksCache();
        this.broker.publish({ type: "mcp_changed" });
      })();
    });
  }
}
