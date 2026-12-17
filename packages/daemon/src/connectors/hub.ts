/**
 * Central Connector Hub (GitHub, Gmail, Google Calendar).
 *
 * Coordinates authentication, SQLite caching (0ms UI reads, 0 LLM tokens),
 * deterministic sync, and exposes unified operations to BOTH Native Right-Wing
 * Apps AND Kiran's ToolRegistry.
 */
import type { CalendarData, ConnectorId, ConnectorStatus, GitHubData, MailData } from "@neev/core";
import type { EventBroker } from "../events-bus.ts";
import type { NeevStore } from "../store.ts";
import { GitHubConnector } from "./github.ts";
import { GoogleWorkspaceConnector } from "./google.ts";

export class ConnectorHub {
  readonly github = new GitHubConnector();
  readonly google = new GoogleWorkspaceConnector();
  private store: NeevStore;
  private broker: EventBroker;
  private cachedStatuses: ConnectorStatus[] = [];

  constructor(store: NeevStore, broker: EventBroker) {
    this.store = store;
    this.broker = broker;
  }

  private readCache<T>(key: string, fallback: T): T {
    const raw = this.store.getKv(`connector_cache:${key}`);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private writeCache(key: string, value: unknown): void {
    this.store.setKv(`connector_cache:${key}`, JSON.stringify(value));
  }

  getGitHubData(): GitHubData {
    return this.readCache<GitHubData>("github", { repos: [], items: [], notifications: [], syncedAt: null });
  }

  getMailData(): MailData {
    return this.readCache<MailData>("gmail", { messages: [], syncedAt: null });
  }

  getCalendarData(): CalendarData {
    return this.readCache<CalendarData>("calendar", { events: [], syncedAt: null });
  }

  get lastStatuses(): ConnectorStatus[] {
    return this.cachedStatuses;
  }

  async refreshStatuses(): Promise<ConnectorStatus[]> {
    const ghData = this.getGitHubData();
    const mailData = this.getMailData();
    const calData = this.getCalendarData();
    const [gh, gmail, cal] = await Promise.all([
      this.github.status(ghData.syncedAt),
      this.google.status("gmail", mailData.syncedAt),
      this.google.status("calendar", calData.syncedAt),
    ]);
    this.cachedStatuses = [gh, gmail, cal];
    this.broker.publish({ type: "connectors_changed" });
    return this.cachedStatuses;
  }

  async sync(id: ConnectorId): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    try {
      if (id === "github") {
        const data = await this.github.sync();
        this.writeCache("github", data);
        await this.refreshStatuses();
        return { ok: true, data };
      }
      if (id === "gmail") {
        const data = await this.google.syncMail(20);
        this.writeCache("gmail", data);
        await this.refreshStatuses();
        return { ok: true, data };
      }
      if (id === "calendar") {
        const data = await this.google.syncCalendar(14);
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
}
