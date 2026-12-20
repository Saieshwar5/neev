/**
 * Google Workspace Connector (Gmail + Google Calendar) via `gws` CLI.
 *
 * Smartly locates a working `gws` binary across PATH AND mise Node installations
 * (`~/.local/share/mise/installs/node/ * /bin/gws`) so switching Node versions
 * never breaks Gmail or Calendar access.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import type {
  CalendarAttendee,
  CalendarData,
  CalendarEventItem,
  CalendarSource,
  ConnectorStatus,
  MailAttachment,
  MailData,
  MailDetail,
  MailFolder,
  MailMessage,
  MailThreadMessage,
} from "@neev/core";
import { resolveWorkingBinary } from "../runners/resolve-bin.ts";

const execFileAsync = promisify(execFile);

function isExec(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveGwsBinary(): string | null {
  const fromPath = resolveWorkingBinary("gws");
  if (fromPath) return fromPath.path;

  // Fallback: scan mise installed node versions (e.g. node@26.2.0)
  const miseNodeDir = join(homedir(), ".local", "share", "mise", "installs", "node");
  if (existsSync(miseNodeDir)) {
    const versions = readdirSync(miseNodeDir).sort().reverse();
    for (const v of versions) {
      const candidate = join(miseNodeDir, v, "bin", "gws");
      if (isExec(candidate)) return candidate;
    }
  }
  return null;
}

export function parseJsonFromGws(stdout: string): unknown {
  const start = stdout.indexOf("{");
  const arrStart = stdout.indexOf("[");
  const idx =
    start >= 0 && arrStart >= 0 ? Math.min(start, arrStart) : start >= 0 ? start : arrStart;
  if (idx < 0) throw new Error(stdout.trim() || "Empty gws response");
  return JSON.parse(stdout.slice(idx));
}

export class GoogleWorkspaceConnector {
  private gwsPath: string | null | undefined;
  private pendingLoginProc: ChildProcess | null = null;
  private pendingLoginTimer: NodeJS.Timeout | null = null;
  private authProbeInFlight: Promise<{
    ok: boolean;
    tokenValid: boolean;
    account: string | null;
    tokenError?: string;
    scopes: string[];
    error?: string;
  }> | null = null;
  private authProbeCache: {
    at: number;
    data: {
      ok: boolean;
      tokenValid: boolean;
      account: string | null;
      tokenError?: string;
      scopes: string[];
      error?: string;
    };
  } | null = null;

  private findGws(): string | null {
    if (this.gwsPath !== undefined) return this.gwsPath;
    this.gwsPath = resolveGwsBinary();
    return this.gwsPath;
  }

  /** Shared single-flight `gws auth status` probe (3s TTL) so Gmail, Calendar & Scopes never spawn 3× concurrently. */
  async probeAuthStatus(): Promise<{
    ok: boolean;
    tokenValid: boolean;
    account: string | null;
    tokenError?: string;
    scopes: string[];
    error?: string;
  }> {
    const gws = this.findGws();
    if (!gws) {
      return { ok: false, tokenValid: false, account: null, scopes: [], error: "gws not installed" };
    }
    if (this.authProbeCache && Date.now() - this.authProbeCache.at < 3_000) {
      return this.authProbeCache.data;
    }
    if (this.authProbeInFlight) return this.authProbeInFlight;

    this.authProbeInFlight = (async () => {
      try {
        const { stdout } = await execFileAsync(gws, ["auth", "status"], {
          encoding: "utf8",
          timeout: 8_000,
        });
        const parsed = parseJsonFromGws(stdout) as {
          token_valid?: boolean;
          token_error?: string;
          user_email?: string;
          email?: string;
          account?: string;
          scopes?: string[];
          scope?: string;
        };
        const account = parsed.user_email ?? parsed.email ?? parsed.account ?? (parsed.token_valid ? "Google Account" : null);
        const scopes = Array.isArray(parsed.scopes)
          ? parsed.scopes.map(String)
          : typeof parsed.scope === "string"
            ? parsed.scope.split(/\s+/).filter(Boolean)
            : [];
        const data = {
          ok: true,
          tokenValid: Boolean(parsed.token_valid),
          account,
          ...(parsed.token_error ? { tokenError: parsed.token_error } : {}),
          scopes,
        };
        this.authProbeCache = { at: Date.now(), data };
        return data;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const data = { ok: false, tokenValid: false, account: null, scopes: [], error: msg.slice(0, 160) };
        this.authProbeCache = { at: Date.now(), data };
        return data;
      } finally {
        this.authProbeInFlight = null;
      }
    })();
    return this.authProbeInFlight;
  }

  async status(id: "gmail" | "calendar", lastSyncedAt: number | null): Promise<ConnectorStatus> {
    const label = id === "gmail" ? "Gmail" : "Google Calendar";
    const gws = this.findGws();
    if (!gws) {
      return {
        id,
        label,
        connected: false,
        needsReauth: false,
        account: null,
        authMethod: "none",
        binaryPath: null,
        lastSyncedAt,
        error: "Install Google Workspace CLI (`gws`) to connect.",
      };
    }

    const probe = await this.probeAuthStatus();
    if (!probe.ok) {
      return {
        id,
        label,
        connected: false,
        needsReauth: true,
        account: null,
        authMethod: "gws-oauth",
        binaryPath: gws,
        lastSyncedAt,
        error: probe.error ?? "Failed to check Google OAuth status.",
      };
    }
    if (probe.tokenValid) {
      return {
        id,
        label,
        connected: true,
        needsReauth: false,
        account: probe.account,
        authMethod: "gws-oauth",
        binaryPath: gws,
        lastSyncedAt,
      };
    }
    return {
      id,
      label,
      connected: false,
      needsReauth: true,
      account: probe.account,
      authMethod: "gws-oauth",
      binaryPath: gws,
      lastSyncedAt,
      error: probe.tokenError
        ? `Google OAuth token expired (${probe.tokenError}) — click Reconnect Google.`
        : "Sign in to Google to connect Gmail & Calendar.",
    };
  }

  async triggerLogin(onComplete?: () => void): Promise<{
    started: boolean;
    authUrl?: string;
    message: string;
    command: string;
  }> {
    const gws = this.findGws();
    if (!gws) {
      return { started: false, message: "gws CLI not found on this machine.", command: "" };
    }

    // Cancel any stale prior OAuth listener so ports don't pile up
    if (this.pendingLoginTimer) {
      clearTimeout(this.pendingLoginTimer);
      this.pendingLoginTimer = null;
    }
    if (this.pendingLoginProc && !this.pendingLoginProc.killed) {
      try {
        this.pendingLoginProc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.pendingLoginProc = null;
    }

    const args = ["auth", "login", "--services", "gmail,calendar"];
    const command = `${gws} ${args.join(" ")}`;
    const child = spawn(gws, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.pendingLoginProc = child;

    // Auto-cleanup if user abandons sign-in after 5 minutes
    this.pendingLoginTimer = setTimeout(() => {
      if (this.pendingLoginProc === child && !child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        this.pendingLoginProc = null;
      }
    }, 5 * 60 * 1000);
    this.pendingLoginTimer.unref?.();

    const authUrl = await new Promise<string | undefined>((resolve) => {
      let buf = "";
      let resolved = false;
      const done = (url?: string) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(waitTimer);
        resolve(url);
      };
      const inspect = (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const m = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/.exec(buf);
        if (m) done(m[0]);
      };
      child.stdout?.on("data", inspect);
      child.stderr?.on("data", inspect);
      child.once("error", () => done(undefined));
      child.once("exit", () => done(undefined));
      const waitTimer = setTimeout(() => done(undefined), 4_000);
    });

    child.once("exit", (code) => {
      if (this.pendingLoginProc === child) {
        this.pendingLoginProc = null;
      }
      if (this.pendingLoginTimer) {
        clearTimeout(this.pendingLoginTimer);
        this.pendingLoginTimer = null;
      }
      if (code === 0) {
        onComplete?.();
      }
    });

    if (authUrl) {
      return {
        started: true,
        authUrl,
        message: "Google sign-in link ready! Complete sign-in in the new tab (or click 'Open Google Sign-In Page ↗' below) — Neev will auto-sync both Gmail & Calendar as soon as you approve.",
        command,
      };
    }

    return {
      started: false,
      message: "Could not obtain Google OAuth URL from gws. Try running the CLI command manually or check ~/.config/gws/client_secret.json.",
      command,
    };
  }

  async syncMail(opts: number | { max?: number; folder?: MailFolder; query?: string; pageToken?: string } = 25): Promise<MailData> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");

    const max = typeof opts === "number" ? opts : opts.max ?? 25;
    const folder: MailFolder = typeof opts === "number" ? "inbox" : opts.folder ?? "inbox";
    const query = typeof opts === "number" ? "" : (opts.query ?? "").trim();
    const pageToken = typeof opts === "number" ? "" : (opts.pageToken ?? "").trim();

    const listParams: Record<string, unknown> = { userId: "me", maxResults: max };
    if (folder === "inbox") listParams.labelIds = ["INBOX"];
    else if (folder === "unread") listParams.labelIds = ["INBOX", "UNREAD"];
    else if (folder === "starred") listParams.labelIds = ["STARRED"];
    else if (folder === "sent") listParams.labelIds = ["SENT"];
    if (query) listParams.q = query;
    if (pageToken) listParams.pageToken = pageToken;

    const { stdout } = await execFileAsync(
      gws,
      ["gmail", "users", "messages", "list", "--params", JSON.stringify(listParams)],
      { encoding: "utf8", timeout: 15_000 },
    );
    const listObj = parseJsonFromGws(stdout) as {
      messages?: { id: string; threadId: string }[];
      nextPageToken?: string;
    };
    const ids = (listObj.messages ?? []).slice(0, max);

    const fetched = await Promise.allSettled(
      ids.map(async (m) => {
        const { stdout: msgOut } = await execFileAsync(
          gws,
          [
            "gmail",
            "users",
            "messages",
            "get",
            "--params",
            JSON.stringify({
              userId: "me",
              id: m.id,
              format: "metadata",
              metadataHeaders: ["From", "To", "Cc", "Subject", "Date"],
            }),
          ],
          { encoding: "utf8", timeout: 12_000 },
        );
        const obj = parseJsonFromGws(msgOut) as {
          id?: string;
          threadId?: string;
          snippet?: string;
          internalDate?: string;
          labelIds?: string[];
          payload?: {
            headers?: { name: string; value: string }[];
            parts?: { filename?: string }[];
          };
        };
        const hdr = (name: string) =>
          obj.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
        const labels = obj.labelIds ?? [];
        const hasAttachments = Boolean(obj.payload?.parts?.some((p) => Boolean(p.filename)));
        const msg: MailMessage = {
          id: String(obj.id ?? m.id),
          threadId: String(obj.threadId ?? m.threadId),
          from: hdr("From") || "Unknown sender",
          to: hdr("To"),
          cc: hdr("Cc") || undefined,
          subject: hdr("Subject") || "(no subject)",
          snippet: decodeHtmlEntities(String(obj.snippet ?? "")),
          date: hdr("Date"),
          internalDateMs: obj.internalDate ? Number(obj.internalDate) : undefined,
          unread: labels.includes("UNREAD"),
          starred: labels.includes("STARRED"),
          hasAttachments,
          labels,
        };
        return msg;
      }),
    );

    const messages = fetched
      .filter((r): r is PromiseFulfilledResult<MailMessage> => r.status === "fulfilled")
      .map((r) => r.value);

    return {
      messages,
      folder,
      query: query || undefined,
      nextPageToken: listObj.nextPageToken ?? null,
      syncedAt: Date.now(),
    };
  }

  async readMailDetail(messageId: string, threadId?: string): Promise<MailDetail> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");

    // Fetch full thread when threadId is available (otherwise fetch message first to discover threadId)
    let resolvedThreadId = threadId;
    let fallbackRawMsg: RawGmailMessage | null = null;
    if (!resolvedThreadId) {
      const { stdout } = await execFileAsync(
        gws,
        ["gmail", "users", "messages", "get", "--params", JSON.stringify({ userId: "me", id: messageId, format: "full" })],
        { encoding: "utf8", timeout: 15_000 },
      );
      fallbackRawMsg = parseJsonFromGws(stdout) as RawGmailMessage;
      resolvedThreadId = fallbackRawMsg.threadId;
    }

    let rawMessages: RawGmailMessage[] = [];
    if (resolvedThreadId) {
      try {
        const { stdout } = await execFileAsync(
          gws,
          [
            "gmail",
            "users",
            "threads",
            "get",
            "--params",
            JSON.stringify({ userId: "me", id: resolvedThreadId, format: "full" }),
          ],
          { encoding: "utf8", timeout: 15_000 },
        );
        const threadObj = parseJsonFromGws(stdout) as { messages?: RawGmailMessage[] };
        rawMessages = threadObj.messages ?? [];
      } catch {
        if (fallbackRawMsg) rawMessages = [fallbackRawMsg];
      }
    } else if (fallbackRawMsg) {
      rawMessages = [fallbackRawMsg];
    }

    if (rawMessages.length === 0) {
      const { stdout } = await execFileAsync(
        gws,
        ["gmail", "users", "messages", "get", "--params", JSON.stringify({ userId: "me", id: messageId, format: "full" })],
        { encoding: "utf8", timeout: 15_000 },
      );
      rawMessages = [parseJsonFromGws(stdout) as RawGmailMessage];
    }

    const parsedMessages: MailThreadMessage[] = rawMessages.map((m) => parseFullGmailMessage(m));
    const focus = parsedMessages.find((m) => m.id === messageId) ?? parsedMessages[parsedMessages.length - 1]!;
    return {
      id: focus.id,
      threadId: focus.threadId,
      subject: focus.subject,
      messages: parsedMessages,
      html: focus.html,
      text: focus.text,
      cleanText: focus.cleanText,
      attachments: focus.attachments,
    };
  }

  async readMailBody(messageId: string): Promise<string> {
    const detail = await this.readMailDetail(messageId);
    return detail.cleanText || detail.text || "";
  }

  async modifyMailLabels(
    messageId: string,
    input: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ): Promise<void> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    await execFileAsync(
      gws,
      [
        "gmail",
        "users",
        "messages",
        "modify",
        "--params",
        JSON.stringify({ userId: "me", id: messageId }),
        "--json",
        JSON.stringify({
          ...(input.addLabelIds?.length ? { addLabelIds: input.addLabelIds } : {}),
          ...(input.removeLabelIds?.length ? { removeLabelIds: input.removeLabelIds } : {}),
        }),
      ],
      { encoding: "utf8", timeout: 12_000 },
    );
  }

  async archiveMail(messageId: string): Promise<void> {
    await this.modifyMailLabels(messageId, { removeLabelIds: ["INBOX"] });
  }

  async trashMail(messageId: string): Promise<void> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    await execFileAsync(
      gws,
      ["gmail", "users", "messages", "trash", "--params", JSON.stringify({ userId: "me", id: messageId })],
      { encoding: "utf8", timeout: 12_000 },
    );
  }

  async sendMail(
    to: string,
    subject: string,
    body: string,
    opts?: {
      cc?: string;
      threadId?: string;
      inReplyTo?: string;
      references?: string;
      attachments?: GmailAttachmentInput[];
    },
  ): Promise<{ ok: boolean; attachmentCount?: number }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const attachments = opts?.attachments ?? [];
    const rfc2822 = buildRfc2822Message({
      to,
      subject,
      body,
      cc: opts?.cc,
      inReplyTo: opts?.inReplyTo,
      references: opts?.references,
      attachments,
    });

    // Use native `gws --upload` multipart upload whenever attachments are present (supports up to 25 MB, avoids argv limits!)
    if (attachments.length > 0 || Buffer.byteLength(rfc2822, "utf8") > 48_000) {
      const tmpDir = mkdtempSync(join(tmpdir(), "neev-mail-"));
      try {
        writeFileSync(join(tmpDir, "msg.eml"), rfc2822, "utf8");
        const args = [
          "gmail",
          "users",
          "messages",
          "send",
          "--params",
          JSON.stringify({ userId: "me" }),
          ...(opts?.threadId ? ["--json", JSON.stringify({ threadId: opts.threadId })] : []),
          "--upload",
          "msg.eml",
          "--upload-content-type",
          "message/rfc822",
        ];
        await execFileAsync(gws, args, { cwd: tmpDir, encoding: "utf8", timeout: 60_000 });
        return { ok: true, attachmentCount: attachments.length };
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const raw = Buffer.from(rfc2822, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    const payload: Record<string, unknown> = { raw };
    if (opts?.threadId) payload.threadId = opts.threadId;

    await execFileAsync(
      gws,
      [
        "gmail",
        "users",
        "messages",
        "send",
        "--params",
        JSON.stringify({ userId: "me" }),
        "--json",
        JSON.stringify(payload),
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    return { ok: true, attachmentCount: 0 };
  }

  /** Save a draft email in Gmail without sending it (supports real MIME file attachments up to 25 MB). */
  async createDraft(
    to: string,
    subject: string,
    body: string,
    opts?: {
      cc?: string;
      threadId?: string;
      inReplyTo?: string;
      references?: string;
      attachments?: GmailAttachmentInput[];
    },
  ): Promise<{ ok: true; draftId: string | null; threadId: string | null; attachmentCount?: number }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const attachments = opts?.attachments ?? [];
    const rfc2822 = buildRfc2822Message({
      to,
      subject,
      body,
      cc: opts?.cc,
      inReplyTo: opts?.inReplyTo,
      references: opts?.references,
      attachments,
    });

    if (attachments.length > 0 || Buffer.byteLength(rfc2822, "utf8") > 48_000) {
      const tmpDir = mkdtempSync(join(tmpdir(), "neev-draft-"));
      try {
        writeFileSync(join(tmpDir, "msg.eml"), rfc2822, "utf8");
        const args = [
          "gmail",
          "users",
          "drafts",
          "create",
          "--params",
          JSON.stringify({ userId: "me" }),
          ...(opts?.threadId ? ["--json", JSON.stringify({ message: { threadId: opts.threadId } })] : []),
          "--upload",
          "msg.eml",
          "--upload-content-type",
          "message/rfc822",
        ];
        const { stdout } = await execFileAsync(gws, args, { cwd: tmpDir, encoding: "utf8", timeout: 60_000 });
        const parsed = parseJsonFromGws(stdout) as { id?: string; message?: { threadId?: string } } | null;
        return {
          ok: true,
          draftId: typeof parsed?.id === "string" ? parsed.id : null,
          threadId: typeof parsed?.message?.threadId === "string" ? parsed.message.threadId : opts?.threadId ?? null,
          attachmentCount: attachments.length,
        };
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const raw = Buffer.from(rfc2822, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    const message: Record<string, unknown> = { raw };
    if (opts?.threadId) message.threadId = opts.threadId;

    const { stdout } = await execFileAsync(
      gws,
      [
        "gmail",
        "users",
        "drafts",
        "create",
        "--params",
        JSON.stringify({ userId: "me" }),
        "--json",
        JSON.stringify({ message }),
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    const parsed = parseJsonFromGws(stdout) as { id?: string; message?: { threadId?: string } } | null;
    return {
      ok: true,
      draftId: typeof parsed?.id === "string" ? parsed.id : null,
      threadId: typeof parsed?.message?.threadId === "string" ? parsed.message.threadId : opts?.threadId ?? null,
      attachmentCount: 0,
    };
  }

  async listCalendars(): Promise<CalendarSource[]> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const { stdout } = await execFileAsync(
      gws,
      ["calendar", "calendarList", "list", "--params", JSON.stringify({ maxResults: 30 })],
      { encoding: "utf8", timeout: 12_000 },
    );
    const parsed = parseJsonFromGws(stdout) as { items?: Record<string, unknown>[] };
    return (parsed.items ?? []).map((c) => ({
      id: String(c.id ?? "primary"),
      summary: String(c.summaryOverride ?? c.summary ?? c.id ?? "Calendar"),
      backgroundColor: String(c.backgroundColor ?? "#E85D04"),
      primary: Boolean(c.primary),
      accessRole: String(c.accessRole ?? "reader"),
      selected: c.selected !== false,
    }));
  }

  async syncCalendar(
    opts: number | { pastDays?: number; futureDays?: number; timeMin?: string; timeMax?: string } = {},
  ): Promise<CalendarData> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");

    const now = new Date();
    const pastDays = typeof opts === "number" ? 35 : opts.pastDays ?? 35;
    const futureDays = typeof opts === "number" ? Math.max(opts, 95) : opts.futureDays ?? 95;
    const rangeStart =
      typeof opts === "object" && opts.timeMin
        ? opts.timeMin
        : new Date(now.getFullYear(), now.getMonth(), now.getDate() - pastDays).toISOString();
    const rangeEnd =
      typeof opts === "object" && opts.timeMax
        ? opts.timeMax
        : new Date(now.getFullYear(), now.getMonth(), now.getDate() + futureDays).toISOString();

    let calendars: CalendarSource[] = [];
    try {
      calendars = await this.listCalendars();
    } catch {
      calendars = [
        {
          id: "primary",
          summary: "Primary",
          backgroundColor: "#E85D04",
          primary: true,
          accessRole: "owner",
          selected: true,
        },
      ];
    }

    const activeCalendars = calendars.filter((c) => c.selected);
    const toFetch = activeCalendars.length > 0 ? activeCalendars : calendars.slice(0, 1);

    const perCal = await Promise.allSettled(
      toFetch.map(async (cal) => {
        const { stdout } = await execFileAsync(
          gws,
          [
            "calendar",
            "events",
            "list",
            "--params",
            JSON.stringify({
              calendarId: cal.id,
              timeMin: rangeStart,
              timeMax: rangeEnd,
              singleEvents: true,
              orderBy: "startTime",
              maxResults: 120,
            }),
          ],
          { encoding: "utf8", timeout: 15_000 },
        );
        const parsed = parseJsonFromGws(stdout) as { items?: Record<string, unknown>[] };
        const canEdit = cal.accessRole === "owner" || cal.accessRole === "writer";
        return (parsed.items ?? []).map((ev): CalendarEventItem => {
          const startObj = (ev.start as { dateTime?: string; date?: string } | undefined) ?? {};
          const endObj = (ev.end as { dateTime?: string; date?: string } | undefined) ?? {};
          const attendeesRaw = Array.isArray(ev.attendees)
            ? (ev.attendees as {
                email?: string;
                displayName?: string;
                responseStatus?: string;
                self?: boolean;
                organizer?: boolean;
              }[])
            : [];
          const attendeeDetails: CalendarAttendee[] = attendeesRaw
            .filter((a) => Boolean(a.email))
            .map((a) => ({
              email: String(a.email),
              displayName: a.displayName ? String(a.displayName) : undefined,
              responseStatus: a.responseStatus ? String(a.responseStatus) : undefined,
              self: Boolean(a.self),
              organizer: Boolean(a.organizer),
            }));
          const conf = ev.conferenceData as { entryPoints?: { uri?: string; entryPointType?: string }[] } | undefined;
          const meetUri =
            (typeof ev.hangoutLink === "string" ? ev.hangoutLink : null) ??
            conf?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ??
            null;
          return {
            id: String(ev.id ?? ""),
            calendarId: cal.id,
            calendarName: cal.summary,
            calendarColor: cal.backgroundColor,
            summary: String(ev.summary ?? "(Untitled event)"),
            description: String(ev.description ?? ""),
            location: String(ev.location ?? ""),
            meetLink: meetUri,
            start: String(startObj.dateTime ?? startObj.date ?? ""),
            end: String(endObj.dateTime ?? endObj.date ?? ""),
            allDay: Boolean(startObj.date && !startObj.dateTime),
            attendees: attendeeDetails.map((a) => a.email),
            attendeeDetails,
            status: String(ev.status ?? "confirmed"),
            htmlLink: String(ev.htmlLink ?? ""),
            canEdit,
          };
        });
      }),
    );

    const events = perCal
      .filter((r): r is PromiseFulfilledResult<CalendarEventItem[]> => r.status === "fulfilled")
      .flatMap((r) => r.value)
      .sort((a, b) => a.start.localeCompare(b.start));

    return {
      events,
      calendars,
      rangeStart,
      rangeEnd,
      syncedAt: Date.now(),
    };
  }

  async createCalendarEvent(input: {
    summary: string;
    start: string;
    end: string;
    allDay?: boolean;
    description?: string;
    location?: string;
    calendarId?: string;
    addMeet?: boolean;
    attendees?: string[];
  }): Promise<{ ok: boolean; id?: string; htmlLink?: string; meetLink?: string }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const calendarId = input.calendarId || "primary";
    const params: Record<string, unknown> = { calendarId };
    const body: Record<string, unknown> = {
      summary: input.summary,
      description: input.description ?? "",
      location: input.location ?? "",
      start: input.allDay ? { date: input.start.slice(0, 10) } : { dateTime: input.start },
      end: input.allDay ? { date: input.end.slice(0, 10) } : { dateTime: input.end },
    };
    if (input.attendees?.length) {
      body.attendees = input.attendees.map((email) => ({ email }));
    }
    if (input.addMeet) {
      params.conferenceDataVersion = 1;
      body.conferenceData = {
        createRequest: {
          requestId: `neev-${Date.now()}`,
          conferenceSolutionKey: { type: "hangoutsMeet" },
        },
      };
    }
    const { stdout } = await execFileAsync(
      gws,
      ["calendar", "events", "insert", "--params", JSON.stringify(params), "--json", JSON.stringify(body)],
      { encoding: "utf8", timeout: 15_000 },
    );
    try {
      const obj = parseJsonFromGws(stdout) as { id?: string; htmlLink?: string; hangoutLink?: string };
      return { ok: true, id: obj.id, htmlLink: obj.htmlLink, meetLink: obj.hangoutLink };
    } catch {
      return { ok: true };
    }
  }

  async updateCalendarEvent(
    eventId: string,
    patch: {
      calendarId?: string;
      summary?: string;
      start?: string;
      end?: string;
      allDay?: boolean;
      description?: string;
      location?: string;
    },
  ): Promise<{ ok: boolean }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const calendarId = patch.calendarId || "primary";
    const body: Record<string, unknown> = {};
    if (patch.summary !== undefined) body.summary = patch.summary;
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.location !== undefined) body.location = patch.location;
    if (patch.start) body.start = patch.allDay ? { date: patch.start.slice(0, 10) } : { dateTime: patch.start };
    if (patch.end) body.end = patch.allDay ? { date: patch.end.slice(0, 10) } : { dateTime: patch.end };
    await execFileAsync(
      gws,
      [
        "calendar",
        "events",
        "patch",
        "--params",
        JSON.stringify({ calendarId, eventId }),
        "--json",
        JSON.stringify(body),
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    return { ok: true };
  }

  async deleteCalendarEvent(eventId: string, calendarId = "primary"): Promise<{ ok: boolean }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    await execFileAsync(
      gws,
      ["calendar", "events", "delete", "--params", JSON.stringify({ calendarId, eventId })],
      { encoding: "utf8", timeout: 12_000 },
    );
    return { ok: true };
  }
}

interface RawMimePart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: RawMimePart[];
}

interface RawGmailMessage {
  id?: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: RawMimePart;
}

function decodeBase64Url(data?: string): string {
  if (!data) return "";
  try {
    return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function encodeMimeSubject(subject: string): string {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject;
  return `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
}

export interface GmailAttachmentInput {
  filename: string;
  path: string;
  mimeType?: string;
  sizeBytes?: number;
}

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".csv": "text/csv",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".html": "text/html",
  ".htm": "text/html",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".step": "application/step",
  ".stp": "application/step",
  ".stl": "model/stl",
  ".obj": "model/obj",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
};

export function guessAttachmentMimeType(filename: string): string {
  const ext = extname(filename).toLowerCase();
  return ATTACHMENT_MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function wrapBase6476(b64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

function sanitizeAttachmentFilename(raw: string): string {
  return basename(raw).replace(/[\r\n"\\]/g, "_").trim() || "attachment";
}

const MAX_GMAIL_RAW_ATTACHMENT_BYTES = 18 * 1024 * 1024; // ~18 MB raw -> ~24 MB Base64 (safely under Gmail's 25 MB limit)

/**
 * Builds an RFC 2822 email string — plain `text/plain` when no attachments are given,
 * or full `multipart/mixed` MIME with Base64-encoded file attachments when attachments exist.
 */
export function buildRfc2822Message(input: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: GmailAttachmentInput[];
}): string {
  const attachments = input.attachments ?? [];
  const baseHeaders: string[] = [
    `To: ${input.to}`,
    ...(input.cc ? [`Cc: ${input.cc}`] : []),
    `Subject: ${encodeMimeSubject(input.subject)}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${input.inReplyTo}`] : []),
    ...(input.references ? [`References: ${input.references}`] : []),
    "MIME-Version: 1.0",
  ];

  if (attachments.length === 0) {
    return `${[...baseHeaders, "Content-Type: text/plain; charset=UTF-8"].join("\r\n")}\r\n\r\n${input.body}`;
  }

  let totalBytes = 0;
  const loadedParts: { filename: string; mimeType: string; b64: string }[] = [];
  for (const att of attachments) {
    if (!existsSync(att.path)) {
      throw new Error(`Attachment file not found: ${att.filename || att.path}`);
    }
    const st = statSync(att.path);
    if (!st.isFile()) {
      throw new Error(`Attachment path is not a file: ${att.filename || att.path}`);
    }
    totalBytes += st.size;
    if (totalBytes > MAX_GMAIL_RAW_ATTACHMENT_BYTES) {
      throw new Error(
        `Total email attachments exceed Gmail's safe ~18 MB raw limit (${(totalBytes / (1024 * 1024)).toFixed(1)} MB). Upload the files to Google Drive and email the link instead.`,
      );
    }
    const safeName = sanitizeAttachmentFilename(att.filename || att.path);
    const mimeType = att.mimeType || guessAttachmentMimeType(safeName);
    const b64 = wrapBase6476(readFileSync(att.path).toString("base64"));
    loadedParts.push({ filename: safeName, mimeType, b64 });
  }

  const boundary = `----neev_mime_${randomBytes(12).toString("hex")}`;
  const headers = [...baseHeaders, `Content-Type: multipart/mixed; boundary="${boundary}"`];
  const parts: string[] = [
    [
      `--${boundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      input.body,
    ].join("\r\n"),
    ...loadedParts.map((p) =>
      [
        `--${boundary}`,
        `Content-Type: ${p.mimeType}; name="${p.filename}"`,
        `Content-Disposition: attachment; filename="${p.filename}"`,
        "Content-Transfer-Encoding: base64",
        "",
        p.b64,
      ].join("\r\n"),
    ),
    `--${boundary}--`,
  ];

  return `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n`;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[\u200b-\u200d\ufeff\u00ad]/g, "");
}

function walkMimeParts(
  part: RawMimePart | undefined,
  acc: { html: string[]; text: string[]; attachments: MailAttachment[] },
): void {
  if (!part) return;
  const mime = (part.mimeType ?? "").toLowerCase();
  if (part.filename && part.filename.trim().length > 0) {
    acc.attachments.push({
      filename: part.filename,
      mimeType: part.mimeType ?? "application/octet-stream",
      size: Number(part.body?.size ?? 0),
      attachmentId: part.body?.attachmentId,
    });
  }
  if (mime === "text/html" && part.body?.data) {
    acc.html.push(decodeBase64Url(part.body.data));
  } else if (mime === "text/plain" && part.body?.data) {
    acc.text.push(decodeBase64Url(part.body.data));
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      walkMimeParts(child, acc);
    }
  }
}

function stripHtmlToCleanText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<head[\s\S]*?<\/head>/gi, "")
      .replace(/<(br|hr)\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h[1-6]|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function cleanTrackingPlainText(raw: string): string {
  return raw
    .replace(/[\u200b-\u200d\ufeff\u00ad]/g, "")
    .replace(/https?:\/\/[^\s)>"']+/g, (url) => {
      if (url.length <= 68) return url;
      try {
        const u = new URL(url);
        return `[${u.hostname.replace(/^www\./, "")} link]`;
      } catch {
        return "[link]";
      }
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseFullGmailMessage(m: RawGmailMessage): MailThreadMessage {
  const hdr = (name: string) =>
    m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
  const labels = m.labelIds ?? [];
  const acc = { html: [] as string[], text: [] as string[], attachments: [] as MailAttachment[] };
  walkMimeParts(m.payload, acc);

  const html = acc.html.join("\n").trim() || null;
  const rawText = acc.text.join("\n").trim();
  const text = rawText || (html ? stripHtmlToCleanText(html) : decodeHtmlEntities(String(m.snippet ?? "")));
  const cleanText = rawText ? cleanTrackingPlainText(rawText) : text;

  return {
    id: String(m.id ?? ""),
    threadId: String(m.threadId ?? ""),
    from: hdr("From") || "Unknown sender",
    to: hdr("To"),
    cc: hdr("Cc") || undefined,
    subject: hdr("Subject") || "(no subject)",
    date: hdr("Date"),
    internalDateMs: m.internalDate ? Number(m.internalDate) : undefined,
    snippet: decodeHtmlEntities(String(m.snippet ?? "")),
    unread: labels.includes("UNREAD"),
    starred: labels.includes("STARRED"),
    messageIdHeader: hdr("Message-ID") || hdr("Message-Id") || undefined,
    referencesHeader: hdr("References") || undefined,
    html,
    text,
    cleanText,
    attachments: acc.attachments,
  };
}
