/**
 * Live Connector Delta & Push Event Engine.
 *
 * Bridges upstream external changes into Neev's unified `LiveConnectorEvent` bus:
 * - Gmail: incremental `users.history.list(startHistoryId)`
 * - Calendar: upcoming meeting alerts (<= 10m) + periodic delta sync
 * - Drive: incremental `drive.changes.list(pageToken)` (when Drive scope granted)
 * - GitHub: conditional `If-Modified-Since` / `304 Not Modified` (0 quota!)
 * - Webhooks: instant push ingestion (`POST /api/webhooks/github` & `/api/webhooks/google`)
 *
 * Every emitted event persists to SQLite (`connector_events`) and fans out to:
 * 1. Neev Right-Wing UI over `/api/stream` SSE
 * 2. Connected MCP clients over `notifications/resources/updated`
 */
import type { LiveConnectorEvent } from "@neev/core";
import type { EventBroker } from "../events-bus.ts";
import type { NeevStore } from "../store.ts";
import type { ConnectorHub } from "./hub.ts";

export class LiveConnectorEngine {
  private store: NeevStore;
  private broker: EventBroker;
  private hub: ConnectorHub;
  private timer: NodeJS.Timeout | null = null;
  private getIntervalMs: (() => number) | null = null;
  private running = false;
  private polling = false;
  private tickCount = 0;
  private lastPolledBySource: Record<string, number> = {};
  private seenGithubNotifIds = new Set<string>();
  private notifiedMeetingIds = new Set<string>();
  private lastCalendarFingerprint = "";

  constructor(store: NeevStore, broker: EventBroker, hub: ConnectorHub) {
    this.store = store;
    this.broker = broker;
    this.hub = hub;
  }

  get isRunning(): boolean {
    return this.running;
  }

  getLastPolled(source: string): number | null {
    return this.lastPolledBySource[source] ?? null;
  }

  start(intervalMs = 45_000, getIntervalMs?: () => number): void {
    if (this.running) return;
    this.running = true;
    this.getIntervalMs = getIntervalMs ?? (() => intervalMs);

    // Seed known GitHub notification IDs from cache so we don't spam old ones on boot
    for (const n of this.hub.getGitHubData().notifications) {
      this.seenGithubNotifIds.add(n.id);
    }

    const scheduleNext = (delayMs: number) => {
      if (!this.running) return;
      this.timer = setTimeout(async () => {
        this.timer = null;
        if (!this.running) return;
        try {
          await this.pollOnce();
        } finally {
          const nextMs = Math.max(15_000, this.getIntervalMs?.() ?? intervalMs);
          scheduleNext(nextMs);
        }
      }, delayMs);
      this.timer.unref?.();
    };

    // First lightweight delta pass 8 seconds after boot, then adaptively paced (45s active, 3m away)
    scheduleNext(8_000);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  emitEvent(input: Omit<LiveConnectorEvent, "id" | "createdAt">): LiveConnectorEvent {
    const ev = this.store.appendConnectorEvent(input);
    this.broker.publish({ type: "connector_event", event: ev });
    return ev;
  }

  async pollOnce(): Promise<{ checked: string[]; emitted: LiveConnectorEvent[] }> {
    if (this.polling) return { checked: [], emitted: [] };
    this.polling = true;
    this.tickCount++;
    const checked: string[] = [];
    const emitted: LiveConnectorEvent[] = [];

    try {
      const statuses = this.hub.lastStatuses.length > 0 ? this.hub.lastStatuses : await this.hub.refreshStatuses();
      const byId = new Map(statuses.map((s) => [s.id, s]));

      // 1. GMAIL INCREMENTAL DELTA (`users.history.list`)
      if (byId.get("gmail")?.connected && this.hub.isPackEnabled("google-mail")) {
        checked.push("gmail");
        this.lastPolledBySource.gmail = Date.now();
        try {
          const savedHistoryId = this.store.getKv("live:gmail_history_id");
          if (!savedHistoryId) {
            const prof = await this.hub.googleSuite.getGmailProfileHistoryId();
            if (prof?.historyId) this.store.setKv("live:gmail_history_id", prof.historyId);
          } else {
            const delta = await this.hub.googleSuite.pollGmailHistory(savedHistoryId);
            if (delta.latestHistoryId && delta.latestHistoryId !== savedHistoryId) {
              this.store.setKv("live:gmail_history_id", delta.latestHistoryId);
            }
            if (delta.addedMessageIds.length > 0) {
              await this.hub.sync("gmail");
              const addedSet = new Set(delta.addedMessageIds);
              const inboxMsgs = this.hub.getMailData().messages;
              const matchedMsgs = inboxMsgs.filter((m) => addedSet.has(m.id));
              // Ignore history ticks whose added messages aren't actually in INBOX (e.g. our own drafts/sent replies)
              if (matchedMsgs.length > 0) {
                const latestMsg = matchedMsgs[0]!;
                emitted.push(
                  this.emitEvent({
                    source: "gmail",
                    kind: "gmail.message.received",
                    resourceUri: "neev://gmail/inbox",
                    title:
                      matchedMsgs.length === 1
                        ? `New email: ${latestMsg.subject}`
                        : `${matchedMsgs.length} new Gmail messages`,
                    summary: `From ${latestMsg.from} — ${latestMsg.snippet.slice(0, 120)}`,
                    payload: { messageIds: matchedMsgs.map((m) => m.id) },
                  }),
                );
              }
            }
          }
        } catch {
          // History ID expired (404) -> re-seed cleanly on next tick
          const prof = await this.hub.googleSuite.getGmailProfileHistoryId();
          if (prof?.historyId) this.store.setKv("live:gmail_history_id", prof.historyId);
        }
      }

      // 2. CALENDAR UPCOMING REMINDER + PERIODIC DELTA
      if (byId.get("calendar")?.connected && this.hub.isPackEnabled("google-calendar")) {
        checked.push("calendar");
        this.lastPolledBySource.calendar = Date.now();
        if (this.tickCount % 3 === 1) {
          await this.hub.sync("calendar");
          const calEvents = this.hub.getCalendarData().events;
          const fp = calEvents.map((e) => `${e.id}:${e.start}:${e.summary}`).join("|");
          if (this.lastCalendarFingerprint && fp !== this.lastCalendarFingerprint) {
            emitted.push(
              this.emitEvent({
                source: "calendar",
                kind: "calendar.event.updated",
                resourceUri: "neev://calendar/upcoming",
                title: "Calendar schedule updated",
                summary: `${calEvents.length} events synced across your active Google calendars.`,
              }),
            );
          }
          this.lastCalendarFingerprint = fp;
        }

        // Check for meetings starting within 10 minutes
        const now = Date.now();
        for (const ev of this.hub.getCalendarData().events) {
          if (ev.allDay || !ev.start) continue;
          const startMs = Date.parse(ev.start);
          const diffMin = (startMs - now) / 60_000;
          if (diffMin > 0 && diffMin <= 10 && !this.notifiedMeetingIds.has(ev.id)) {
            this.notifiedMeetingIds.add(ev.id);
            emitted.push(
              this.emitEvent({
                source: "calendar",
                kind: "calendar.event.starting_soon",
                resourceUri: "neev://calendar/upcoming",
                title: `Starting in ${Math.ceil(diffMin)}m: ${ev.summary}`,
                summary: ev.meetLink ? `Video call ready: ${ev.meetLink}` : ev.location || "Check Calendar app",
                payload: { eventId: ev.id, meetLink: ev.meetLink },
              }),
            );
          }
        }
      }

      // 3. GOOGLE DRIVE CHANGES DELTA (if Drive scope is granted)
      if (this.hub.isPackEnabled("google-drive") && this.hub.hasGoogleScope("drive")) {
        checked.push("drive");
        this.lastPolledBySource.drive = Date.now();
        try {
          const savedToken = this.store.getKv("live:drive_page_token");
          if (!savedToken) {
            const startToken = await this.hub.googleSuite.getDriveStartPageToken();
            if (startToken) this.store.setKv("live:drive_page_token", startToken);
          } else {
            const delta = await this.hub.googleSuite.pollDriveChanges(savedToken);
            if (delta.nextPageToken && delta.nextPageToken !== savedToken) {
              this.store.setKv("live:drive_page_token", delta.nextPageToken);
            }
            if (delta.changedFiles.length > 0) {
              void this.hub.refreshDriveCache();
              const first = delta.changedFiles[0]!;
              emitted.push(
                this.emitEvent({
                  source: "drive",
                  kind: "drive.file.modified",
                  resourceUri: "neev://drive/recent",
                  title:
                    delta.changedFiles.length === 1
                      ? `Drive updated: ${first.name}`
                      : `${delta.changedFiles.length} Drive files changed`,
                  summary: delta.changedFiles
                    .slice(0, 3)
                    .map((f) => f.name)
                    .join(", "),
                  payload: { files: delta.changedFiles.slice(0, 10) },
                }),
              );
            }
          }
        } catch {
          // ignore if Drive scope not yet authorized
        }
      }

      // 4. GITHUB CONDITIONAL `If-Modified-Since` CHECK (0 quota on 304!)
      if (byId.get("github")?.connected && this.hub.isPackEnabled("github")) {
        checked.push("github");
        this.lastPolledBySource.github = Date.now();
        try {
          const lastMod = this.store.getKv("live:github_notif_lastmod") ?? undefined;
          const res = await this.hub.github.checkNotificationsConditional(lastMod);
          if (res.lastModified) this.store.setKv("live:github_notif_lastmod", res.lastModified);
          if (res.changed && res.notifications.length > 0) {
            const fresh = res.notifications.filter((n) => !this.seenGithubNotifIds.has(n.id));
            for (const n of res.notifications) this.seenGithubNotifIds.add(n.id);
            if (fresh.length > 0) {
              void this.hub.sync("github");
              for (const n of fresh.slice(0, 3)) {
                const isCiFail = /workflow run failed|ci.*fail/i.test(n.title);
                emitted.push(
                  this.emitEvent({
                    source: "github",
                    kind: isCiFail ? "github.ci.failed" : "github.notification.new",
                    resourceUri: "neev://github/notifications",
                    title: `${n.repo}: ${n.title}`,
                    summary: `${n.type} (${n.reason})`,
                    payload: { repo: n.repo, url: n.url, notificationId: n.id },
                  }),
                );
              }
            }
          }
        } catch {
          // ignore transient network errors
        }
      }
    } finally {
      this.polling = false;
    }

    return { checked, emitted };
  }

  /**
   * Instant 1-second push ingestion from GitHub Webhooks or Google Pub/Sub / Watch channels.
   */
  async ingestWebhook(
    source: "github" | "google",
    eventHeader: string,
    payload: Record<string, unknown>,
  ): Promise<LiveConnectorEvent> {
    if (source === "github") {
      const repo = String((payload.repository as { full_name?: string } | undefined)?.full_name ?? "github");
      const action = String(payload.action ?? eventHeader ?? "event");
      const title = `${repo}: ${eventHeader || "webhook"} (${action})`;
      if (this.running) void this.hub.sync("github");
      return this.emitEvent({
        source: "github",
        kind: `github.webhook.${eventHeader || "event"}`,
        resourceUri: "neev://github/notifications",
        title,
        summary: `Live GitHub webhook received for ${repo}.`,
        payload,
      });
    }

    // Google Push (Gmail Pub/Sub or Calendar/Drive watch channel)
    const resourceState = eventHeader || String(payload.resourceState ?? "sync");
    if (resourceState.includes("gmail") || payload.emailAddress || payload.historyId) {
      if (this.running) void this.hub.sync("gmail");
      return this.emitEvent({
        source: "gmail",
        kind: "gmail.push.received",
        resourceUri: "neev://gmail/inbox",
        title: "Instant Gmail push notification",
        summary: `Live Google Pub/Sub update (historyId: ${String(payload.historyId ?? "latest")}).`,
        payload,
      });
    }
    if (this.running) void this.hub.sync("calendar");
    return this.emitEvent({
      source: "calendar",
      kind: "google.push.received",
      resourceUri: "neev://calendar/upcoming",
      title: "Instant Google Workspace push notification",
      summary: `Channel state: ${resourceState}`,
      payload,
    });
  }
}
