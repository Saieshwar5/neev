/**
 * Google Workspace Connector (Gmail + Google Calendar) via `gws` CLI.
 *
 * Smartly locates a working `gws` binary across PATH AND mise Node installations
 * (`~/.local/share/mise/installs/node/ * /bin/gws`) so switching Node versions
 * never breaks Gmail or Calendar access.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CalendarData, CalendarEventItem, ConnectorStatus, MailData, MailMessage } from "@neev/core";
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

function parseJsonFromGws(stdout: string): unknown {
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

  private findGws(): string | null {
    if (this.gwsPath !== undefined) return this.gwsPath;
    this.gwsPath = resolveGwsBinary();
    return this.gwsPath;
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
        has_refresh_token?: boolean;
      };
      const account = parsed.user_email ?? parsed.email ?? parsed.account ?? (parsed.token_valid ? "Google Account" : null);
      if (parsed.token_valid) {
        return {
          id,
          label,
          connected: true,
          needsReauth: false,
          account,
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
        account,
        authMethod: "gws-oauth",
        binaryPath: gws,
        lastSyncedAt,
        error: parsed.token_error
          ? `Google OAuth token expired (${parsed.token_error}) — click Reconnect Google.`
          : "Sign in to Google to connect Gmail & Calendar.",
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        id,
        label,
        connected: false,
        needsReauth: true,
        account: null,
        authMethod: "gws-oauth",
        binaryPath: gws,
        lastSyncedAt,
        error: msg.slice(0, 160),
      };
    }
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

  async syncMail(max = 20): Promise<MailData> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");

    const { stdout } = await execFileAsync(
      gws,
      ["gmail", "users", "messages", "list", "--params", JSON.stringify({ userId: "me", maxResults: max })],
      { encoding: "utf8", timeout: 15_000 },
    );
    const listObj = parseJsonFromGws(stdout) as { messages?: { id: string; threadId: string }[] };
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
              metadataHeaders: ["From", "To", "Subject", "Date"],
            }),
          ],
          { encoding: "utf8", timeout: 12_000 },
        );
        const obj = parseJsonFromGws(msgOut) as {
          id?: string;
          threadId?: string;
          snippet?: string;
          labelIds?: string[];
          payload?: { headers?: { name: string; value: string }[] };
        };
        const hdr = (name: string) =>
          obj.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
        const labels = obj.labelIds ?? [];
        const msg: MailMessage = {
          id: String(obj.id ?? m.id),
          threadId: String(obj.threadId ?? m.threadId),
          from: hdr("From") || "Unknown sender",
          to: hdr("To"),
          subject: hdr("Subject") || "(no subject)",
          snippet: String(obj.snippet ?? ""),
          date: hdr("Date"),
          unread: labels.includes("UNREAD"),
          labels,
        };
        return msg;
      }),
    );

    const messages = fetched
      .filter((r): r is PromiseFulfilledResult<MailMessage> => r.status === "fulfilled")
      .map((r) => r.value);

    return { messages, syncedAt: Date.now() };
  }

  async readMailBody(messageId: string): Promise<string> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const { stdout } = await execFileAsync(
      gws,
      ["gmail", "users", "messages", "get", "--params", JSON.stringify({ userId: "me", id: messageId, format: "full" })],
      { encoding: "utf8", timeout: 12_000 },
    );
    const obj = parseJsonFromGws(stdout) as {
      snippet?: string;
      payload?: { body?: { data?: string }; parts?: { mimeType?: string; body?: { data?: string } }[] };
    };
    const decodeB64 = (s?: string) =>
      s ? Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8") : "";
    const plainPart = obj.payload?.parts?.find((p) => p.mimeType === "text/plain");
    const body = decodeB64(plainPart?.body?.data ?? obj.payload?.body?.data);
    return body.trim() || String(obj.snippet ?? "");
  }

  async archiveMail(messageId: string): Promise<void> {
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
        JSON.stringify({ removeLabelIds: ["INBOX"] }),
      ],
      { encoding: "utf8", timeout: 12_000 },
    );
  }

  async sendMail(to: string, subject: string, body: string): Promise<{ ok: boolean }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    await execFileAsync(
      gws,
      ["gmail", "+send", "--to", to, "--subject", subject, "--body", body],
      { encoding: "utf8", timeout: 15_000 },
    );
    return { ok: true };
  }

  async syncCalendar(days = 14): Promise<CalendarData> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const endWindow = new Date(now.getTime() + days * 86_400_000).toISOString();

    const { stdout } = await execFileAsync(
      gws,
      [
        "calendar",
        "events",
        "list",
        "--params",
        JSON.stringify({
          calendarId: "primary",
          timeMin: startOfToday,
          timeMax: endWindow,
          singleEvents: true,
          orderBy: "startTime",
          maxResults: 40,
        }),
      ],
      { encoding: "utf8", timeout: 15_000 },
    );

    const parsed = parseJsonFromGws(stdout) as { items?: Record<string, unknown>[] };
    const events: CalendarEventItem[] = (parsed.items ?? []).map((ev) => {
      const startObj = (ev.start as { dateTime?: string; date?: string } | undefined) ?? {};
      const endObj = (ev.end as { dateTime?: string; date?: string } | undefined) ?? {};
      const attendeesRaw = Array.isArray(ev.attendees) ? (ev.attendees as { email?: string }[]) : [];
      const conf = ev.conferenceData as { entryPoints?: { uri?: string; entryPointType?: string }[] } | undefined;
      const meetUri =
        (typeof ev.hangoutLink === "string" ? ev.hangoutLink : null) ??
        conf?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ??
        null;
      return {
        id: String(ev.id ?? ""),
        summary: String(ev.summary ?? "(Untitled event)"),
        description: String(ev.description ?? ""),
        location: String(ev.location ?? ""),
        meetLink: meetUri,
        start: String(startObj.dateTime ?? startObj.date ?? ""),
        end: String(endObj.dateTime ?? endObj.date ?? ""),
        allDay: Boolean(startObj.date && !startObj.dateTime),
        attendees: attendeesRaw.map((a) => String(a.email ?? "")).filter(Boolean),
        status: String(ev.status ?? "confirmed"),
        htmlLink: String(ev.htmlLink ?? ""),
      };
    });

    return { events, syncedAt: Date.now() };
  }

  async createCalendarEvent(input: {
    summary: string;
    start: string;
    end: string;
    description?: string;
    location?: string;
  }): Promise<{ ok: boolean; htmlLink?: string }> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found");
    const { stdout } = await execFileAsync(
      gws,
      [
        "calendar",
        "events",
        "insert",
        "--params",
        JSON.stringify({ calendarId: "primary" }),
        "--json",
        JSON.stringify({
          summary: input.summary,
          description: input.description ?? "",
          location: input.location ?? "",
          start: { dateTime: input.start },
          end: { dateTime: input.end },
        }),
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    try {
      const obj = parseJsonFromGws(stdout) as { htmlLink?: string };
      return { ok: true, htmlLink: obj.htmlLink };
    } catch {
      return { ok: true };
    }
  }
}
