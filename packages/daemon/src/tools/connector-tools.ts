/**
 * Curated MCP & Agent Connector Tools for ALL Google Workspace products + Full GitHub.
 *
 * Every read tool executes cleanly with <untrusted_data> quarantine where appropriate.
 * Every write/send/create/delete tool is protected by Neev's ActionGate (approval + audit).
 * Tools are grouped by `ConnectorPackId` so founders can enable/disable packs anytime.
 */
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { wrapUntrustedData, type ActionKind, type ConnectorPackId } from "@neev/core";
import type { GmailAttachmentInput } from "../connectors/google.ts";
import type { ToolContext } from "./registry.ts";

function resolveGmailAttachments(rawPaths: string[] | undefined, ctx: ToolContext): GmailAttachmentInput[] {
  if (!rawPaths || rawPaths.length === 0) return [];
  const out: GmailAttachmentInput[] = [];
  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (ctx.drive) {
      const ref = ctx.drive.resolveLocalReference(trimmed);
      if (ref.kind !== "file") {
        throw new Error(`Attachment "${trimmed}" is not a file.`);
      }
      const resolved = ctx.drive.resolvePath(ref.rootId, ref.relPath, false);
      out.push({
        filename: ref.name,
        path: resolved.abs,
        sizeBytes: ref.sizeBytes,
      });
    } else {
      const candidate = join(ctx.paths.filesDir, trimmed.replace(/^\/+/, ""));
      if (!existsSync(candidate)) throw new Error(`Attachment file not found: ${trimmed}`);
      const st = statSync(candidate);
      out.push({ filename: basename(candidate), path: candidate, sizeBytes: st.size });
    }
  }
  return out;
}

export interface RegisterableTool<T extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  actionKind: ActionKind;
  pack?: ConnectorPackId;
  schema: T;
  jsonSchema: Record<string, unknown>;
  summarize: (args: z.infer<T>) => string;
  execute: (args: z.infer<T>, ctx: ToolContext) => Promise<{ data: unknown; summary: string; undoId?: string }>;
}

export function buildConnectorTools(): RegisterableTool[] {
  const tools: RegisterableTool[] = [];
  const add = <T extends z.ZodTypeAny>(t: RegisterableTool<T>) => tools.push(t as unknown as RegisterableTool);

  // ═════════════════════════════════════════════════════════════════════
  // PACK 1: GOOGLE MAIL (`google-mail`)
  // ═════════════════════════════════════════════════════════════════════
  add({
    name: "gmail_list",
    pack: "google-mail",
    description: "List or search emails in connected Gmail (folder: inbox|unread|starred|sent|all, optional Gmail query `q`).",
    actionKind: "read",
    schema: z.object({
      folder: z.enum(["inbox", "unread", "starred", "sent", "all"]).optional(),
      query: z.string().optional(),
      refresh: z.boolean().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        folder: { type: "string", enum: ["inbox", "unread", "starred", "sent", "all"] },
        query: { type: "string" },
        refresh: { type: "boolean" },
      },
    },
    summarize: (a) => `Search/list Gmail (${a.folder ?? "inbox"}${a.query ? `, q="${a.query}"` : ""})`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      if (args.refresh || args.query || args.folder || !ctx.connectors.getMailData().syncedAt) {
        const res = await ctx.connectors.sync("gmail", { folder: args.folder ?? "inbox", query: args.query ?? "" });
        if (!res.ok) throw new Error(res.error ?? "Gmail sync failed");
      }
      const data = ctx.connectors.getMailData();
      return {
        data: {
          syncedAt: data.syncedAt,
          messages: data.messages.map((m) => ({
            ...m,
            subject: wrapUntrustedData(`gmail:${m.id}`, m.subject),
            snippet: wrapUntrustedData(`gmail:${m.id}`, m.snippet),
          })),
        },
        summary: `Loaded ${data.messages.length} Gmail message(s)`,
      };
    },
  });

  add({
    name: "gmail_read_thread",
    pack: "google-mail",
    description: "Read the full cleaned conversation thread & attachment metadata for a Gmail message ID.",
    actionKind: "read",
    schema: z.object({ messageId: z.string().min(2), threadId: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["messageId"],
      properties: { messageId: { type: "string" }, threadId: { type: "string" } },
    },
    summarize: (a) => `Read Gmail thread ${a.messageId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const detail = await ctx.connectors.google.readMailDetail(args.messageId, args.threadId);
      return {
        data: {
          id: detail.id,
          threadId: detail.threadId,
          subject: wrapUntrustedData(`gmail:${detail.id}`, detail.subject),
          attachments: detail.attachments,
          messages: detail.messages.map((m) => ({
            id: m.id,
            from: m.from,
            to: m.to,
            date: m.date,
            cleanText: wrapUntrustedData(`gmail:${m.id}`, m.cleanText.slice(0, 6000)),
          })),
        },
        summary: `Read Gmail thread "${detail.subject}" (${detail.messages.length} msg(s))`,
      };
    },
  });

  add({
    name: "gmail_send",
    pack: "google-mail",
    description:
      "Send or reply to an email via connected Gmail (supports real MIME file attachments up to ~18 MB raw via `attachments` paths from Neev Drive/workspace; requires founder approval).",
    actionKind: "send",
    schema: z.object({
      to: z.string().email(),
      subject: z.string().min(1),
      body: z.string().min(1),
      cc: z.string().optional(),
      threadId: z.string().optional(),
      attachments: z.array(z.string().min(1)).max(15).optional(),
    }),
    jsonSchema: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string" },
        subject: { type: "string" },
        body: { type: "string" },
        cc: { type: "string" },
        threadId: { type: "string" },
        attachments: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of local file paths from Neev Drive/workspace or bare filenames to attach directly to the email (e.g. ['products/vessel-750/render.jpg', 'vessel-750.step']).",
        },
      },
    },
    summarize: (a) => {
      const attCount = a.attachments?.length ?? 0;
      const attNote = attCount > 0 ? ` (+ ${attCount} attachment${attCount === 1 ? "" : "s"})` : "";
      return `Send Gmail to ${a.to}: "${a.subject}"${attNote}`;
    },
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const attachments = resolveGmailAttachments(args.attachments, ctx);
      await ctx.connectors.google.sendMail(args.to, args.subject, args.body, {
        cc: args.cc,
        threadId: args.threadId,
        attachments,
      });
      const attNames = attachments.map((a) => a.filename);
      const attSummary = attNames.length > 0 ? ` with ${attNames.length} attachment(s): ${attNames.join(", ")}` : "";
      ctx.store.recordOutbound("gmail", args.to, `${args.subject}${attSummary}: ${args.body.slice(0, 120)}`, ctx.origin);
      return {
        data: { sent: true, to: args.to, attachments: attNames },
        summary: `Sent Gmail to ${args.to}: "${args.subject}"${attSummary}`,
      };
    },
  });

  add({
    name: "gmail_create_draft",
    pack: "google-mail",
    description:
      "Save a draft email or reply in Gmail WITHOUT sending it (supports real MIME file attachments via `attachments` paths from Neev Drive/workspace). Ideal for preparing replies proactively so the founder can review and approve with 1 click.",
    actionKind: "write",
    schema: z.object({
      to: z.string().email(),
      subject: z.string().min(1),
      body: z.string().min(1),
      cc: z.string().optional(),
      threadId: z.string().optional(),
      attachments: z.array(z.string().min(1)).max(15).optional(),
    }),
    jsonSchema: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string" },
        subject: { type: "string" },
        body: { type: "string" },
        cc: { type: "string" },
        threadId: { type: "string" },
        attachments: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of file paths from Neev Drive/workspace to attach to the Gmail draft.",
        },
      },
    },
    summarize: (a) => {
      const attCount = a.attachments?.length ?? 0;
      const attNote = attCount > 0 ? ` (+ ${attCount} attachment${attCount === 1 ? "" : "s"})` : "";
      return `Save Gmail draft to ${a.to}: "${a.subject}"${attNote}`;
    },
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const attachments = resolveGmailAttachments(args.attachments, ctx);
      const out = await ctx.connectors.google.createDraft(args.to, args.subject, args.body, {
        cc: args.cc,
        threadId: args.threadId,
        attachments,
      });
      const attNames = attachments.map((a) => a.filename);
      const attSummary = attNames.length > 0 ? ` with ${attNames.length} attachment(s)` : "";
      return {
        data: { drafted: true, draftId: out.draftId, threadId: out.threadId, to: args.to, subject: args.subject, attachments: attNames },
        summary: `Saved Gmail draft to ${args.to}: "${args.subject}"${attSummary}`,
      };
    },
  });

  add({
    name: "gmail_archive",
    pack: "google-mail",
    description: "Archive a Gmail message out of Inbox (requires approval).",
    actionKind: "send",
    schema: z.object({ messageId: z.string().min(2) }),
    jsonSchema: { type: "object", required: ["messageId"], properties: { messageId: { type: "string" } } },
    summarize: (a) => `Archive Gmail message ${a.messageId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      await ctx.connectors.google.archiveMail(args.messageId);
      ctx.connectors.patchMailCache((cur) => ({
        ...cur,
        messages: cur.messages.filter((m) => m.id !== args.messageId),
      }));
      return { data: { archived: true, id: args.messageId }, summary: `Archived Gmail message ${args.messageId}` };
    },
  });

  // ═════════════════════════════════════════════════════════════════════
  // PACK 2: GOOGLE CALENDAR (`google-calendar`)
  // ═════════════════════════════════════════════════════════════════════
  add({
    name: "calendar_list",
    pack: "google-calendar",
    description: "List events across all selected Google Calendars (Primary, Holidays, Shared) with Meet links & attendees.",
    actionKind: "read",
    schema: z.object({ refresh: z.boolean().optional() }),
    jsonSchema: { type: "object", properties: { refresh: { type: "boolean" } } },
    summarize: () => "List multi-calendar Google Calendar events",
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      if (args.refresh || !ctx.connectors.getCalendarData().syncedAt) {
        const res = await ctx.connectors.sync("calendar");
        if (!res.ok) throw new Error(res.error ?? "Calendar sync failed");
      }
      const data = ctx.connectors.getCalendarData();
      return { data, summary: `Loaded ${data.events.length} calendar event(s) across ${(data.calendars ?? []).length} calendar(s)` };
    },
  });

  add({
    name: "calendar_create_event",
    pack: "google-calendar",
    description: "Schedule a Google Calendar event with optional attendees and Google Meet link (requires approval).",
    actionKind: "send",
    schema: z.object({
      summary: z.string().min(1),
      start: z.string().min(10),
      end: z.string().min(10),
      allDay: z.boolean().optional(),
      description: z.string().optional(),
      location: z.string().optional(),
      addMeet: z.boolean().optional(),
      attendees: z.array(z.string().email()).optional(),
    }),
    jsonSchema: {
      type: "object",
      required: ["summary", "start", "end"],
      properties: {
        summary: { type: "string" },
        start: { type: "string" },
        end: { type: "string" },
        allDay: { type: "boolean" },
        description: { type: "string" },
        location: { type: "string" },
        addMeet: { type: "boolean" },
        attendees: { type: "array", items: { type: "string" } },
      },
    },
    summarize: (a) => `Schedule Calendar event "${a.summary}" (${a.start})`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.google.createCalendarEvent(args);
      ctx.store.recordOutbound("calendar", "primary", `Scheduled: ${args.summary} (${args.start})`, ctx.origin);
      void ctx.connectors.sync("calendar");
      return { data: out, summary: `Scheduled "${args.summary}" on Google Calendar` };
    },
  });

  add({
    name: "calendar_delete_event",
    pack: "google-calendar",
    description: "Delete a Google Calendar event by ID (requires approval).",
    actionKind: "delete",
    schema: z.object({ eventId: z.string().min(2), calendarId: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["eventId"],
      properties: { eventId: { type: "string" }, calendarId: { type: "string" } },
    },
    summarize: (a) => `Delete Calendar event ${a.eventId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      await ctx.connectors.google.deleteCalendarEvent(args.eventId, args.calendarId ?? "primary");
      void ctx.connectors.sync("calendar");
      return { data: { deleted: true, eventId: args.eventId }, summary: `Deleted Calendar event ${args.eventId}` };
    },
  });

  // ═════════════════════════════════════════════════════════════════════
  // PACK 3: GOOGLE DRIVE (`google-drive`)
  // ═════════════════════════════════════════════════════════════════════
  add({
    name: "gdrive_search",
    pack: "google-drive",
    description: "Search or list recent files and folders in Google Drive.",
    actionKind: "read",
    schema: z.object({ query: z.string().optional(), limit: z.number().int().min(1).max(50).optional() }),
    jsonSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "number" } },
    },
    summarize: (a) => `Search Google Drive${a.query ? `: "${a.query}"` : " (recent files)"}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const files = await ctx.connectors.googleSuite.driveSearch(args.query ?? "", args.limit ?? 20);
      return { data: { files }, summary: `Found ${files.length} Google Drive file(s)` };
    },
  });

  add({
    name: "gdrive_read",
    pack: "google-drive",
    description: "Read or export a Google Drive file (Docs→text, Sheets→CSV, Slides→text, or plain text file) by fileId.",
    actionKind: "read",
    schema: z.object({ fileId: z.string().min(4) }),
    jsonSchema: { type: "object", required: ["fileId"], properties: { fileId: { type: "string" } } },
    summarize: (a) => `Read Google Drive file ${a.fileId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.driveReadFileText(args.fileId);
      return {
        data: { ...out, content: wrapUntrustedData(`gdrive:${args.fileId}`, out.content) },
        summary: `Read Drive file "${out.name}" (${out.content.length} chars)`,
      };
    },
  });

  add({
    name: "gdrive_create_folder",
    pack: "google-drive",
    description: "Create a new folder in Google Drive (requires approval).",
    actionKind: "send",
    schema: z.object({ name: z.string().min(1), parentId: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["name"],
      properties: { name: { type: "string" }, parentId: { type: "string" } },
    },
    summarize: (a) => `Create Google Drive folder "${a.name}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.driveCreateFolder(args.name, args.parentId);
      ctx.store.recordOutbound("gdrive", args.name, `Created folder ${out.id}`, ctx.origin);
      return { data: out, summary: `Created Google Drive folder "${args.name}"` };
    },
  });

  // ═════════════════════════════════════════════════════════════════════
  // PACK 4: GOOGLE DOCS, SHEETS & SLIDES (`google-docs`)
  // ═════════════════════════════════════════════════════════════════════
  add({
    name: "gdocs_read",
    pack: "google-docs",
    description: "Read full structured text and tables from a Google Doc by documentId.",
    actionKind: "read",
    schema: z.object({ documentId: z.string().min(4) }),
    jsonSchema: { type: "object", required: ["documentId"], properties: { documentId: { type: "string" } } },
    summarize: (a) => `Read Google Doc ${a.documentId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.docsRead(args.documentId);
      return {
        data: { ...out, text: wrapUntrustedData(`gdocs:${args.documentId}`, out.text) },
        summary: `Read Google Doc "${out.title}" (${out.text.length} chars)`,
      };
    },
  });

  add({
    name: "gdocs_create",
    pack: "google-docs",
    description: "Create a new Google Doc with optional initial text (requires approval).",
    actionKind: "send",
    schema: z.object({ title: z.string().min(1), initialText: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["title"],
      properties: { title: { type: "string" }, initialText: { type: "string" } },
    },
    summarize: (a) => `Create Google Doc "${a.title}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.docsCreate(args.title, args.initialText ?? "");
      ctx.store.recordOutbound("gdocs", args.title, `Created doc ${out.url}`, ctx.origin);
      return { data: out, summary: `Created Google Doc "${out.title}": ${out.url}` };
    },
  });

  add({
    name: "gdocs_append",
    pack: "google-docs",
    description: "Append text to the end of an existing Google Doc (requires approval).",
    actionKind: "send",
    schema: z.object({ documentId: z.string().min(4), text: z.string().min(1) }),
    jsonSchema: {
      type: "object",
      required: ["documentId", "text"],
      properties: { documentId: { type: "string" }, text: { type: "string" } },
    },
    summarize: (a) => `Append text to Google Doc ${a.documentId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      await ctx.connectors.googleSuite.docsAppend(args.documentId, args.text);
      return { data: { ok: true, documentId: args.documentId }, summary: `Appended ${args.text.length} chars to Doc ${args.documentId}` };
    },
  });

  add({
    name: "gsheets_read",
    pack: "google-docs",
    description: "Read cell values from a Google Sheet range (e.g. 'Sheet1!A1:F50').",
    actionKind: "read",
    schema: z.object({ spreadsheetId: z.string().min(4), range: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["spreadsheetId"],
      properties: { spreadsheetId: { type: "string" }, range: { type: "string" } },
    },
    summarize: (a) => `Read Google Sheet ${a.spreadsheetId} (${a.range ?? "A1:Z50"})`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.sheetsRead(args.spreadsheetId, args.range ?? "A1:Z50");
      return { data: out, summary: `Read ${out.values.length} row(s) from Sheet ${out.range}` };
    },
  });

  add({
    name: "gsheets_append",
    pack: "google-docs",
    description: "Append one or more rows to a Google Sheet (requires approval).",
    actionKind: "send",
    schema: z.object({
      spreadsheetId: z.string().min(4),
      range: z.string().min(1),
      rows: z.array(z.array(z.unknown())).min(1),
    }),
    jsonSchema: {
      type: "object",
      required: ["spreadsheetId", "range", "rows"],
      properties: {
        spreadsheetId: { type: "string" },
        range: { type: "string" },
        rows: { type: "array", items: { type: "array" } },
      },
    },
    summarize: (a) => `Append ${a.rows.length} row(s) to Google Sheet ${a.spreadsheetId} (${a.range})`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.sheetsAppend(args.spreadsheetId, args.range, args.rows);
      return { data: out, summary: `Appended ${args.rows.length} row(s) to ${out.updatedRange ?? args.range}` };
    },
  });

  add({
    name: "gsheets_create",
    pack: "google-docs",
    description: "Create a new Google Sheets spreadsheet (requires approval).",
    actionKind: "send",
    schema: z.object({ title: z.string().min(1) }),
    jsonSchema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
    summarize: (a) => `Create Google Sheet "${a.title}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.sheetsCreate(args.title);
      return { data: out, summary: `Created Google Sheet "${args.title}": ${out.url}` };
    },
  });

  add({
    name: "gslides_read",
    pack: "google-docs",
    description: "Read slide-by-slide text from a Google Slides presentation by presentationId.",
    actionKind: "read",
    schema: z.object({ presentationId: z.string().min(4) }),
    jsonSchema: { type: "object", required: ["presentationId"], properties: { presentationId: { type: "string" } } },
    summarize: (a) => `Read Google Slides ${a.presentationId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.slidesRead(args.presentationId);
      return { data: out, summary: `Read "${out.title}" (${out.slides.length} slides)` };
    },
  });

  add({
    name: "gslides_create",
    pack: "google-docs",
    description: "Create a new Google Slides presentation (requires approval).",
    actionKind: "send",
    schema: z.object({ title: z.string().min(1) }),
    jsonSchema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
    summarize: (a) => `Create Google Slides "${a.title}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.slidesCreate(args.title);
      return { data: out, summary: `Created Google Slides "${args.title}": ${out.url}` };
    },
  });

  // ═════════════════════════════════════════════════════════════════════
  // PACK 5: GOOGLE TASKS, CONTACTS, FORMS & MEET (`google-tasks-people`)
  // ═════════════════════════════════════════════════════════════════════
  add({
    name: "gtasks_list",
    pack: "google-tasks-people",
    description: "List all open Google Tasks across your Google Task lists.",
    actionKind: "read",
    schema: z.object({}),
    jsonSchema: { type: "object", properties: {} },
    summarize: () => "List open Google Tasks",
    execute: async (_args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const tasks = await ctx.connectors.refreshTasksCache();
      return { data: { tasks }, summary: `Loaded ${tasks.length} open Google Task(s)` };
    },
  });

  add({
    name: "gtasks_create",
    pack: "google-tasks-people",
    description: "Create a new task in Google Tasks (requires approval).",
    actionKind: "send",
    schema: z.object({
      title: z.string().min(1),
      notes: z.string().optional(),
      due: z.string().optional(),
      listId: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      required: ["title"],
      properties: { title: { type: "string" }, notes: { type: "string" }, due: { type: "string" }, listId: { type: "string" } },
    },
    summarize: (a) => `Create Google Task "${a.title}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.tasksCreate(args.title, args.notes ?? "", args.due, args.listId);
      void ctx.connectors.refreshTasksCache();
      return { data: out, summary: `Created Google Task "${out.title}"` };
    },
  });

  add({
    name: "gtasks_complete",
    pack: "google-tasks-people",
    description: "Mark a Google Task completed (requires approval).",
    actionKind: "send",
    schema: z.object({ taskId: z.string().min(2), listId: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["taskId"],
      properties: { taskId: { type: "string" }, listId: { type: "string" } },
    },
    summarize: (a) => `Complete Google Task ${a.taskId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      await ctx.connectors.googleSuite.tasksComplete(args.taskId, args.listId);
      void ctx.connectors.refreshTasksCache();
      return { data: { ok: true }, summary: `Completed Google Task ${args.taskId}` };
    },
  });

  add({
    name: "gcontacts_search",
    pack: "google-tasks-people",
    description: "Search Google Contacts (People API) by name, email, or organization.",
    actionKind: "read",
    schema: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(30).optional() }),
    jsonSchema: {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string" }, limit: { type: "number" } },
    },
    summarize: (a) => `Search Google Contacts: "${a.query}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const contacts = await ctx.connectors.googleSuite.contactsSearch(args.query, args.limit ?? 15);
      return { data: { contacts }, summary: `Found ${contacts.length} matching Google Contact(s)` };
    },
  });

  add({
    name: "gforms_responses",
    pack: "google-tasks-people",
    description: "Fetch metadata and responses for a Google Form by formId.",
    actionKind: "read",
    schema: z.object({ formId: z.string().min(4) }),
    jsonSchema: { type: "object", required: ["formId"], properties: { formId: { type: "string" } } },
    summarize: (a) => `Read Google Form responses (${a.formId})`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.googleSuite.formsGetResponses(args.formId);
      return { data: out, summary: `Loaded ${out.responseCount} response(s) for "${out.formTitle}"` };
    },
  });

  add({
    name: "gmeet_conferences",
    pack: "google-tasks-people",
    description: "List recent Google Meet conference records.",
    actionKind: "read",
    schema: z.object({ limit: z.number().int().min(1).max(25).optional() }),
    jsonSchema: { type: "object", properties: { limit: { type: "number" } } },
    summarize: () => "List recent Google Meet conferences",
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const conferences = await ctx.connectors.googleSuite.meetListConferences(args.limit ?? 10);
      return { data: { conferences }, summary: `Loaded ${conferences.length} Meet conference record(s)` };
    },
  });

  // ═════════════════════════════════════════════════════════════════════
  // PACK 6: GITHUB (`github`)
  // ═════════════════════════════════════════════════════════════════════
  add({
    name: "github_list",
    pack: "github",
    description: "List connected GitHub repositories, open PRs, issues, and notifications.",
    actionKind: "read",
    schema: z.object({ refresh: z.boolean().optional() }),
    jsonSchema: { type: "object", properties: { refresh: { type: "boolean" } } },
    summarize: () => "List GitHub repos, PRs & issues",
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      if (args.refresh || !ctx.connectors.getGitHubData().syncedAt) {
        await ctx.connectors.sync("github");
      }
      const data = ctx.connectors.getGitHubData();
      return {
        data,
        summary: `Loaded ${data.repos.length} GitHub repos, ${data.items.length} open PRs/issues`,
      };
    },
  });

  add({
    name: "github_pr_details",
    pack: "github",
    description: "Inspect a GitHub Pull Request including changed files, diff preview, and review comments.",
    actionKind: "read",
    schema: z.object({ repo: z.string().min(3), number: z.number().int().positive() }),
    jsonSchema: {
      type: "object",
      required: ["repo", "number"],
      properties: { repo: { type: "string" }, number: { type: "number" } },
    },
    summarize: (a) => `Inspect GitHub PR ${a.repo}#${a.number}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const pr = await ctx.connectors.github.getPrDetails(args.repo, args.number);
      return { data: pr, summary: `Loaded PR ${args.repo}#${args.number}: ${pr.title} (${pr.filesChanged.length} files)` };
    },
  });

  add({
    name: "github_read_file",
    pack: "github",
    description: "Read a file directly from any accessible GitHub repository.",
    actionKind: "read",
    schema: z.object({ repo: z.string().min(3), path: z.string().min(1), ref: z.string().optional() }),
    jsonSchema: {
      type: "object",
      required: ["repo", "path"],
      properties: { repo: { type: "string" }, path: { type: "string" }, ref: { type: "string" } },
    },
    summarize: (a) => `Read ${a.repo}/${a.path}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.github.getRepoFile(args.repo, args.path, args.ref);
      return { data: out, summary: `Read ${args.repo}/${out.path} (${out.content.length} chars)` };
    },
  });

  add({
    name: "github_search_code",
    pack: "github",
    description: "Search code across GitHub repositories.",
    actionKind: "read",
    schema: z.object({ query: z.string().min(2), repo: z.string().optional(), limit: z.number().int().min(1).max(30).optional() }),
    jsonSchema: {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string" }, repo: { type: "string" }, limit: { type: "number" } },
    },
    summarize: (a) => `Search GitHub code: "${a.query}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const matches = await ctx.connectors.github.searchCode(args.query, args.repo, args.limit ?? 15);
      return { data: { matches }, summary: `Found ${matches.length} GitHub code match(es)` };
    },
  });

  add({
    name: "github_workflow_runs",
    pack: "github",
    description: "List recent GitHub Actions CI workflow runs for a repository.",
    actionKind: "read",
    schema: z.object({ repo: z.string().min(3), limit: z.number().int().min(1).max(20).optional() }),
    jsonSchema: {
      type: "object",
      required: ["repo"],
      properties: { repo: { type: "string" }, limit: { type: "number" } },
    },
    summarize: (a) => `List CI workflow runs for ${a.repo}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const runs = await ctx.connectors.github.listWorkflowRuns(args.repo, args.limit ?? 10);
      return { data: { runs }, summary: `Loaded ${runs.length} workflow run(s) for ${args.repo}` };
    },
  });

  add({
    name: "github_workflow_logs",
    pack: "github",
    description: "Fetch the failed step logs for a GitHub Actions workflow run ID.",
    actionKind: "read",
    schema: z.object({ repo: z.string().min(3), runId: z.number().int().positive() }),
    jsonSchema: {
      type: "object",
      required: ["repo", "runId"],
      properties: { repo: { type: "string" }, runId: { type: "number" } },
    },
    summarize: (a) => `Fetch failed CI logs for ${a.repo} run #${a.runId}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const logs = await ctx.connectors.github.getWorkflowFailureLogs(args.repo, args.runId);
      return { data: { repo: args.repo, runId: args.runId, logs }, summary: `Fetched failed CI logs (${logs.length} chars)` };
    },
  });

  add({
    name: "github_create_issue",
    pack: "github",
    description: "Open a new GitHub issue on a repository (requires Vermilion founder approval).",
    actionKind: "send",
    schema: z.object({ repo: z.string().min(3), title: z.string().min(2), body: z.string().default("") }),
    jsonSchema: {
      type: "object",
      required: ["repo", "title"],
      properties: { repo: { type: "string" }, title: { type: "string" }, body: { type: "string" } },
    },
    summarize: (a) => `Create GitHub issue in ${a.repo}: "${a.title}"`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      const out = await ctx.connectors.github.createIssue(args.repo, args.title, args.body);
      ctx.store.recordOutbound("github", args.repo, `Created issue: ${args.title}`, ctx.origin);
      void ctx.connectors.sync("github");
      return { data: out, summary: `Created GitHub issue in ${args.repo}: ${out.url}` };
    },
  });

  add({
    name: "github_comment",
    pack: "github",
    description: "Post a comment on a GitHub issue or pull request (requires Vermilion founder approval).",
    actionKind: "send",
    schema: z.object({ repo: z.string().min(3), number: z.number().int().positive(), body: z.string().min(1) }),
    jsonSchema: {
      type: "object",
      required: ["repo", "number", "body"],
      properties: { repo: { type: "string" }, number: { type: "number" }, body: { type: "string" } },
    },
    summarize: (a) => `Comment on GitHub ${a.repo}#${a.number}`,
    execute: async (args, ctx) => {
      if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
      await ctx.connectors.github.commentOnIssueOrPr(args.repo, args.number, args.body);
      ctx.store.recordOutbound("github", `${args.repo}#${args.number}`, `Commented: ${args.body.slice(0, 120)}`, ctx.origin);
      return { data: { ok: true }, summary: `Posted comment on ${args.repo}#${args.number}` };
    },
  });

  return tools;
}
