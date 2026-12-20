/**
 * Full Google Workspace Suite Connector via `gws` CLI:
 * - Drive (search, read/export, create folder, upload, live changes delta)
 * - Docs (read structured text, create, append text)
 * - Sheets (read ranges, append rows, update cells, create)
 * - Slides (read slides, create deck)
 * - Tasks (list lists, list tasks, create, complete)
 * - Contacts / People (search, create)
 * - Forms (inspect structure, list responses)
 * - Meet (list recent conferences)
 * - Progressive Scope Inspector + Expanded Google OAuth
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import type { DriveFileItem, GoogleContactItem, GoogleTaskItem } from "@neev/core";
import { parseJsonFromGws, resolveGwsBinary } from "./google.ts";

const execFileAsync = promisify(execFile);

export const ALL_PERSONAL_GOOGLE_SERVICES = [
  "gmail",
  "calendar",
  "drive",
  "docs",
  "sheets",
  "slides",
  "tasks",
  "people",
  "forms",
  "meet",
];

export class GoogleSuiteConnector {
  private gwsPath: string | null | undefined;
  private pendingLoginProc: ChildProcess | null = null;
  private pendingLoginTimer: NodeJS.Timeout | null = null;

  private findGws(): string | null {
    if (this.gwsPath !== undefined) return this.gwsPath;
    this.gwsPath = resolveGwsBinary();
    return this.gwsPath;
  }

  private async runGws(args: string[], timeout = 15_000): Promise<unknown> {
    const gws = this.findGws();
    if (!gws) throw new Error("gws CLI not found on this machine.");
    const { stdout } = await execFileAsync(gws, args, { encoding: "utf8", timeout, maxBuffer: 6 * 1024 * 1024 });
    return parseJsonFromGws(stdout);
  }

  async getAuthScopes(): Promise<{ valid: boolean; scopes: string[]; account: string | null }> {
    const gws = this.findGws();
    if (!gws) return { valid: false, scopes: [], account: null };
    try {
      const parsed = (await this.runGws(["auth", "status"], 8_000)) as {
        token_valid?: boolean;
        scopes?: string[];
        scope?: string;
        user_email?: string;
        email?: string;
      };
      const scopes = Array.isArray(parsed.scopes)
        ? parsed.scopes.map(String)
        : typeof parsed.scope === "string"
          ? parsed.scope.split(/\s+/).filter(Boolean)
          : [];
      return {
        valid: Boolean(parsed.token_valid),
        scopes,
        account: parsed.user_email ?? parsed.email ?? null,
      };
    } catch {
      return { valid: false, scopes: [], account: null };
    }
  }

  async triggerExpandedLogin(
    services: string[] = ALL_PERSONAL_GOOGLE_SERVICES,
    onComplete?: () => void,
  ): Promise<{ started: boolean; authUrl?: string; message: string; command: string }> {
    const gws = this.findGws();
    if (!gws) return { started: false, message: "gws CLI not found.", command: "" };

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

    const svcArg = services.join(",");
    const args = ["auth", "login", "--services", svcArg];
    const command = `${gws} ${args.join(" ")}`;
    const child = spawn(gws, args, { stdio: ["ignore", "pipe", "pipe"] });
    this.pendingLoginProc = child;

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
        clearTimeout(t);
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
      const t = setTimeout(() => done(undefined), 4_000);
    });

    child.once("exit", (code) => {
      if (this.pendingLoginProc === child) this.pendingLoginProc = null;
      if (this.pendingLoginTimer) {
        clearTimeout(this.pendingLoginTimer);
        this.pendingLoginTimer = null;
      }
      if (code === 0) onComplete?.();
    });

    if (authUrl) {
      return {
        started: true,
        authUrl,
        message: `Google OAuth ready for ${services.join(", ")}. Complete sign-in in the new tab — Neev will auto-refresh all connectors immediately.`,
        command,
      };
    }

    return {
      started: false,
      message: "Could not obtain expanded Google OAuth URL from gws.",
      command,
    };
  }

  // ─── GMAIL LIVE DELTA (`users.history.list`) ──────────────────────────
  async getGmailProfileHistoryId(): Promise<{ historyId: string; emailAddress?: string } | null> {
    try {
      const obj = (await this.runGws(
        ["gmail", "users", "getProfile", "--params", JSON.stringify({ userId: "me" })],
        8_000,
      )) as { historyId?: string; emailAddress?: string };
      return obj.historyId ? { historyId: String(obj.historyId), emailAddress: obj.emailAddress } : null;
    } catch {
      return null;
    }
  }

  async pollGmailHistory(
    startHistoryId: string,
  ): Promise<{ latestHistoryId: string; addedMessageIds: string[]; changed: boolean }> {
    const obj = (await this.runGws(
      [
        "gmail",
        "users",
        "history",
        "list",
        "--params",
        JSON.stringify({ userId: "me", startHistoryId, labelId: "INBOX", historyTypes: ["messageAdded"] }),
      ],
      10_000,
    )) as {
      historyId?: string;
      history?: { messagesAdded?: { message?: { id?: string; labelIds?: string[] } }[] }[];
    };
    const added: string[] = [];
    for (const h of obj.history ?? []) {
      for (const ma of h.messagesAdded ?? []) {
        const msg = ma.message;
        if (!msg?.id) continue;
        const labels = Array.isArray(msg.labelIds) ? msg.labelIds : null;
        // Skip drafts, spam, trash, and pure outbound Sent messages that aren't in INBOX
        if (labels) {
          if (labels.includes("DRAFT") || labels.includes("SPAM") || labels.includes("TRASH")) continue;
          if (labels.includes("SENT") && !labels.includes("INBOX")) continue;
        }
        added.push(String(msg.id));
      }
    }
    const latestHistoryId = String(obj.historyId ?? startHistoryId);
    return {
      latestHistoryId,
      addedMessageIds: Array.from(new Set(added)),
      changed: added.length > 0 || latestHistoryId !== startHistoryId,
    };
  }

  // ─── GOOGLE DRIVE ─────────────────────────────────────────────────────
  async driveSearch(query = "", limit = 20): Promise<DriveFileItem[]> {
    const qParts = ["trashed = false"];
    if (query.trim()) {
      const safe = query.trim().replace(/'/g, "\\'");
      // Support raw Drive query syntax if user passes contains/= else search by name
      if (/\b(name|mimeType|fullText|in parents)\b/.test(safe)) {
        qParts.push(`(${safe})`);
      } else {
        qParts.push(`(name contains '${safe}' or fullText contains '${safe}')`);
      }
    }
    const obj = (await this.runGws([
      "drive",
      "files",
      "list",
      "--params",
      JSON.stringify({
        q: qParts.join(" and "),
        pageSize: Math.min(50, Math.max(1, limit)),
        orderBy: "modifiedTime desc",
        fields: "files(id,name,mimeType,modifiedTime,webViewLink,size,owners(displayName,emailAddress))",
      }),
    ])) as { files?: Record<string, unknown>[] };

    return (obj.files ?? []).map((f) => ({
      id: String(f.id ?? ""),
      name: String(f.name ?? "Untitled"),
      mimeType: String(f.mimeType ?? ""),
      modifiedTime: String(f.modifiedTime ?? ""),
      webViewLink: String(f.webViewLink ?? ""),
      sizeBytes: f.size ? Number(f.size) : undefined,
      owners: Array.isArray(f.owners)
        ? (f.owners as { displayName?: string; emailAddress?: string }[])
            .map((o) => String(o.displayName ?? o.emailAddress ?? ""))
            .filter(Boolean)
        : [],
    }));
  }

  async driveReadFileText(fileId: string): Promise<{ name: string; mimeType: string; content: string; webViewLink: string }> {
    const meta = (await this.runGws([
      "drive",
      "files",
      "get",
      "--params",
      JSON.stringify({ fileId, fields: "id,name,mimeType,webViewLink,size" }),
    ])) as { name?: string; mimeType?: string; webViewLink?: string };
    const mime = String(meta.mimeType ?? "");
    const gws = this.findGws()!;

    let exportMime: string | null = null;
    if (mime === "application/vnd.google-apps.document") exportMime = "text/plain";
    else if (mime === "application/vnd.google-apps.spreadsheet") exportMime = "text/csv";
    else if (mime === "application/vnd.google-apps.presentation") exportMime = "text/plain";

    let content = "";
    if (exportMime) {
      const { stdout } = await execFileAsync(
        gws,
        ["drive", "files", "export", "--params", JSON.stringify({ fileId, mimeType: exportMime })],
        { encoding: "utf8", timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      );
      content = stdout.replace(/^Using keyring backend:.*\n/, "").slice(0, 32_000);
    } else if (mime.startsWith("text/") || mime.includes("json") || mime.includes("xml") || mime.includes("csv")) {
      const { stdout } = await execFileAsync(
        gws,
        ["drive", "files", "get", "--params", JSON.stringify({ fileId, alt: "media" })],
        { encoding: "utf8", timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      );
      content = stdout.replace(/^Using keyring backend:.*\n/, "").slice(0, 32_000);
    } else {
      content = `(Binary file: ${mime}. Open at ${meta.webViewLink ?? fileId})`;
    }

    return {
      name: String(meta.name ?? fileId),
      mimeType: mime,
      content,
      webViewLink: String(meta.webViewLink ?? ""),
    };
  }

  async driveCreateFolder(name: string, parentId?: string): Promise<{ id: string; webViewLink: string }> {
    const body: Record<string, unknown> = {
      name,
      mimeType: "application/vnd.google-apps.folder",
    };
    if (parentId) body.parents = [parentId];
    const obj = (await this.runGws([
      "drive",
      "files",
      "create",
      "--params",
      JSON.stringify({ fields: "id,webViewLink" }),
      "--json",
      JSON.stringify(body),
    ])) as { id?: string; webViewLink?: string };
    return { id: String(obj.id ?? ""), webViewLink: String(obj.webViewLink ?? "") };
  }

  async driveUploadLocalFile(localPath: string, name?: string, parentId?: string): Promise<{ id: string; webViewLink: string }> {
    const meta: Record<string, unknown> = {};
    if (name) meta.name = name;
    if (parentId) meta.parents = [parentId];
    const obj = (await this.runGws([
      "drive",
      "files",
      "create",
      "--params",
      JSON.stringify({ fields: "id,webViewLink" }),
      "--json",
      JSON.stringify(meta),
      "--upload",
      localPath,
    ])) as { id?: string; webViewLink?: string };
    return { id: String(obj.id ?? ""), webViewLink: String(obj.webViewLink ?? "") };
  }

  async getDriveStartPageToken(): Promise<string | null> {
    try {
      const obj = (await this.runGws(["drive", "changes", "getStartPageToken"], 8_000)) as { startPageToken?: string };
      return obj.startPageToken ? String(obj.startPageToken) : null;
    } catch {
      return null;
    }
  }

  async pollDriveChanges(pageToken: string): Promise<{
    nextPageToken: string;
    changedFiles: { fileId: string; name: string; removed: boolean }[];
  }> {
    const obj = (await this.runGws(
      [
        "drive",
        "changes",
        "list",
        "--params",
        JSON.stringify({
          pageToken,
          pageSize: 20,
          fields: "newStartPageToken,nextPageToken,changes(fileId,removed,file(name,trashed))",
        }),
      ],
      10_000,
    )) as {
      newStartPageToken?: string;
      nextPageToken?: string;
      changes?: { fileId?: string; removed?: boolean; file?: { name?: string; trashed?: boolean } }[];
    };
    const changedFiles = (obj.changes ?? [])
      .filter((c) => Boolean(c.fileId))
      .map((c) => ({
        fileId: String(c.fileId),
        name: String(c.file?.name ?? c.fileId),
        removed: Boolean(c.removed || c.file?.trashed),
      }));
    return {
      nextPageToken: String(obj.newStartPageToken ?? obj.nextPageToken ?? pageToken),
      changedFiles,
    };
  }

  // ─── GOOGLE DOCS ──────────────────────────────────────────────────────
  async docsRead(documentId: string): Promise<{ title: string; text: string; documentId: string }> {
    const obj = (await this.runGws([
      "docs",
      "documents",
      "get",
      "--params",
      JSON.stringify({ documentId }),
    ])) as {
      title?: string;
      body?: {
        content?: {
          paragraph?: { elements?: { textRun?: { content?: string } }[] };
          table?: {
            tableRows?: {
              tableCells?: {
                content?: { paragraph?: { elements?: { textRun?: { content?: string } }[] } }[];
              }[];
            }[];
          };
        }[];
      };
    };

    const chunks: string[] = [];
    for (const item of obj.body?.content ?? []) {
      if (item.paragraph?.elements) {
        chunks.push(item.paragraph.elements.map((e) => e.textRun?.content ?? "").join(""));
      }
      if (item.table?.tableRows) {
        for (const row of item.table.tableRows) {
          const cells = (row.tableCells ?? []).map((cell) =>
            (cell.content ?? [])
              .flatMap((c) => c.paragraph?.elements ?? [])
              .map((e) => (e.textRun?.content ?? "").trim())
              .join(" "),
          );
          chunks.push(`| ${cells.join(" | ")} |\n`);
        }
      }
    }
    return {
      documentId,
      title: String(obj.title ?? "Untitled Doc"),
      text: chunks.join("").slice(0, 32_000),
    };
  }

  async docsCreate(title: string, initialText = ""): Promise<{ documentId: string; title: string; url: string }> {
    const obj = (await this.runGws([
      "docs",
      "documents",
      "create",
      "--json",
      JSON.stringify({ title }),
    ])) as { documentId?: string; title?: string };
    const documentId = String(obj.documentId ?? "");
    if (documentId && initialText.trim()) {
      await this.docsAppend(documentId, initialText);
    }
    return {
      documentId,
      title: String(obj.title ?? title),
      url: `https://docs.google.com/document/d/${documentId}/edit`,
    };
  }

  async docsAppend(documentId: string, text: string): Promise<{ ok: boolean }> {
    await this.runGws([
      "docs",
      "documents",
      "batchUpdate",
      "--params",
      JSON.stringify({ documentId }),
      "--json",
      JSON.stringify({
        requests: [
          {
            insertText: {
              endOfSegmentLocation: { segmentId: "" },
              text: text.endsWith("\n") ? text : `${text}\n`,
            },
          },
        ],
      }),
    ]);
    return { ok: true };
  }

  // ─── GOOGLE SHEETS ────────────────────────────────────────────────────
  async sheetsRead(spreadsheetId: string, range = "A1:Z50"): Promise<{ range: string; values: unknown[][] }> {
    const obj = (await this.runGws([
      "sheets",
      "spreadsheets",
      "values",
      "get",
      "--params",
      JSON.stringify({ spreadsheetId, range }),
    ])) as { range?: string; values?: unknown[][] };
    return { range: String(obj.range ?? range), values: obj.values ?? [] };
  }

  async sheetsAppend(spreadsheetId: string, range: string, rows: unknown[][]): Promise<{ ok: boolean; updatedRange?: string }> {
    const obj = (await this.runGws([
      "sheets",
      "spreadsheets",
      "values",
      "append",
      "--params",
      JSON.stringify({ spreadsheetId, range, valueInputOption: "USER_ENTERED" }),
      "--json",
      JSON.stringify({ values: rows }),
    ])) as { updates?: { updatedRange?: string } };
    return { ok: true, updatedRange: obj.updates?.updatedRange };
  }

  async sheetsUpdate(spreadsheetId: string, range: string, rows: unknown[][]): Promise<{ ok: boolean; updatedCells?: number }> {
    const obj = (await this.runGws([
      "sheets",
      "spreadsheets",
      "values",
      "update",
      "--params",
      JSON.stringify({ spreadsheetId, range, valueInputOption: "USER_ENTERED" }),
      "--json",
      JSON.stringify({ values: rows }),
    ])) as { updatedCells?: number };
    return { ok: true, updatedCells: obj.updatedCells };
  }

  async sheetsCreate(title: string): Promise<{ spreadsheetId: string; url: string }> {
    const obj = (await this.runGws([
      "sheets",
      "spreadsheets",
      "create",
      "--json",
      JSON.stringify({ properties: { title } }),
    ])) as { spreadsheetId?: string; spreadsheetUrl?: string };
    return {
      spreadsheetId: String(obj.spreadsheetId ?? ""),
      url: String(obj.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${obj.spreadsheetId ?? ""}/edit`),
    };
  }

  // ─── GOOGLE SLIDES ────────────────────────────────────────────────────
  async slidesRead(presentationId: string): Promise<{ title: string; slides: { index: number; text: string }[] }> {
    const obj = (await this.runGws([
      "slides",
      "presentations",
      "get",
      "--params",
      JSON.stringify({ presentationId }),
    ])) as {
      title?: string;
      slides?: {
        pageElements?: {
          shape?: { text?: { textElements?: { textRun?: { content?: string } }[] } };
        }[];
      }[];
    };
    const slides = (obj.slides ?? []).map((s, idx) => {
      const txt = (s.pageElements ?? [])
        .flatMap((pe) => pe.shape?.text?.textElements ?? [])
        .map((te) => te.textRun?.content ?? "")
        .join("")
        .trim();
      return { index: idx + 1, text: txt };
    });
    return { title: String(obj.title ?? "Untitled Slides"), slides };
  }

  async slidesCreate(title: string): Promise<{ presentationId: string; url: string }> {
    const obj = (await this.runGws([
      "slides",
      "presentations",
      "create",
      "--json",
      JSON.stringify({ title }),
    ])) as { presentationId?: string };
    const id = String(obj.presentationId ?? "");
    return { presentationId: id, url: `https://docs.google.com/presentation/d/${id}/edit` };
  }

  // ─── GOOGLE TASKS ─────────────────────────────────────────────────────
  async tasksListAll(): Promise<GoogleTaskItem[]> {
    const listsObj = (await this.runGws([
      "tasks",
      "tasklists",
      "list",
      "--params",
      JSON.stringify({ maxResults: 10 }),
    ])) as { items?: { id?: string; title?: string }[] };
    const lists = listsObj.items ?? [];
    const results = await Promise.allSettled(
      lists.slice(0, 6).map(async (list) => {
        const listId = String(list.id ?? "@default");
        const listTitle = String(list.title ?? "Tasks");
        const tObj = (await this.runGws([
          "tasks",
          "tasks",
          "list",
          "--params",
          JSON.stringify({ tasklist: listId, showCompleted: false, maxResults: 30 }),
        ])) as { items?: Record<string, unknown>[] };
        return (tObj.items ?? []).map((t): GoogleTaskItem => ({
          id: String(t.id ?? ""),
          listId,
          listTitle,
          title: String(t.title ?? ""),
          notes: t.notes ? String(t.notes) : undefined,
          status: String(t.status ?? "needsAction"),
          due: t.due ? String(t.due) : null,
          updated: t.updated ? String(t.updated) : undefined,
        }));
      }),
    );
    return results
      .filter((r): r is PromiseFulfilledResult<GoogleTaskItem[]> => r.status === "fulfilled")
      .flatMap((r) => r.value);
  }

  async tasksCreate(title: string, notes = "", due?: string, listId = "@default"): Promise<{ id: string; title: string }> {
    const body: Record<string, unknown> = { title };
    if (notes) body.notes = notes;
    if (due) body.due = due.includes("T") ? due : `${due}T00:00:00.000Z`;
    const obj = (await this.runGws([
      "tasks",
      "tasks",
      "insert",
      "--params",
      JSON.stringify({ tasklist: listId }),
      "--json",
      JSON.stringify(body),
    ])) as { id?: string; title?: string };
    return { id: String(obj.id ?? ""), title: String(obj.title ?? title) };
  }

  async tasksComplete(taskId: string, listId = "@default"): Promise<{ ok: boolean }> {
    await this.runGws([
      "tasks",
      "tasks",
      "patch",
      "--params",
      JSON.stringify({ tasklist: listId, task: taskId }),
      "--json",
      JSON.stringify({ status: "completed" }),
    ]);
    return { ok: true };
  }

  // ─── GOOGLE CONTACTS (PEOPLE) ─────────────────────────────────────────
  async contactsSearch(query: string, limit = 15): Promise<GoogleContactItem[]> {
    const obj = (await this.runGws([
      "people",
      "people",
      "searchContacts",
      "--params",
      JSON.stringify({
        query,
        pageSize: Math.min(30, limit),
        readMask: "names,emailAddresses,phoneNumbers,organizations",
      }),
    ])) as {
      results?: {
        person?: {
          resourceName?: string;
          names?: { displayName?: string }[];
          emailAddresses?: { value?: string }[];
          phoneNumbers?: { value?: string }[];
          organizations?: { name?: string }[];
        };
      }[];
    };
    return (obj.results ?? []).map((r) => ({
      resourceName: String(r.person?.resourceName ?? ""),
      name: String(r.person?.names?.[0]?.displayName ?? ""),
      email: String(r.person?.emailAddresses?.[0]?.value ?? ""),
      phone: r.person?.phoneNumbers?.[0]?.value,
      organization: r.person?.organizations?.[0]?.name,
    }));
  }

  // ─── GOOGLE FORMS & MEET ──────────────────────────────────────────────
  async formsGetResponses(formId: string): Promise<{ formTitle: string; responseCount: number; responses: unknown[] }> {
    const [formObj, respObj] = await Promise.all([
      this.runGws(["forms", "forms", "get", "--params", JSON.stringify({ formId })]) as Promise<{
        info?: { title?: string };
      }>,
      this.runGws(["forms", "forms", "responses", "list", "--params", JSON.stringify({ formId })]) as Promise<{
        responses?: unknown[];
      }>,
    ]);
    const responses = respObj.responses ?? [];
    return {
      formTitle: String(formObj.info?.title ?? formId),
      responseCount: responses.length,
      responses: responses.slice(0, 30),
    };
  }

  async meetListConferences(limit = 10): Promise<unknown[]> {
    const obj = (await this.runGws([
      "meet",
      "conferenceRecords",
      "list",
      "--params",
      JSON.stringify({ pageSize: limit }),
    ])) as { conferenceRecords?: unknown[] };
    return obj.conferenceRecords ?? [];
  }
}
