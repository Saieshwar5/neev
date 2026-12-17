/**
 * Single Zod-Validated Tool Registry + 1-Click Undo Executor.
 *
 * Exposes one unified set of tools across:
 *   1. Local `neev-tool` CLI (on PATH for `agy`, `claude`, `codex`)
 *   2. Local JSON-RPC 2.0 MCP stdio server (`packages/daemon/src/mcp/neev-mcp-stdio.ts`)
 *   3. Native `pi` OpenRouter function calls & REST `/api/tools/invoke`
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { z } from "zod";
import {
  redactSecrets,
  wrapUntrustedData,
  type ActionKind,
  type EventOrigin,
  type NodeTransport,
} from "@neev/core";
import type { ConnectorHub } from "../connectors/hub.ts";
import type { EventBroker } from "../events-bus.ts";
import type { ActionGate } from "../gate.ts";
import { addKnowHowEntry } from "../memory/knowhow.ts";
import { atomicWriteText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";

export interface ToolContext {
  paths: NeevPaths;
  store: NeevStore;
  gate: ActionGate;
  broker: EventBroker;
  nodeTransport: NodeTransport;
  connectors?: ConnectorHub;
  origin: EventOrigin;
  turnId?: string | null;
  jobId?: string | null;
  /** If true, wait synchronously for founder approval when gated (used by neev-tool & MCP). */
  waitForApproval?: boolean;
}

export interface ToolInvokeResult {
  ok: boolean;
  toolName: string;
  data?: unknown;
  summary: string;
  undoId?: string;
  approvalId?: string;
  status?: "executed" | "waiting_approval" | "declined" | "error";
  error?: string;
}

interface ToolDef<T extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  actionKind: ActionKind;
  schema: T;
  jsonSchema: Record<string, unknown>;
  summarize: (args: z.infer<T>) => string;
  execute: (args: z.infer<T>, ctx: ToolContext) => Promise<{ data: unknown; summary: string; undoId?: string }>;
}

/** Resolve a workspace-relative path safely inside `~/neev/files/` (prevents path traversal). */
function resolveSafeFile(paths: NeevPaths, relPath: string): { abs: string; rel: string } {
  const cleaned = relPath.replace(/^\/+/, "").trim();
  if (!cleaned) throw new Error("Path cannot be empty");
  const abs = resolve(paths.filesDir, cleaned);
  const root = resolve(paths.filesDir);
  if (abs !== root && !abs.startsWith(root + "/")) {
    throw new Error(`Path "${relPath}" escapes ~/neev/files/ workspace`);
  }
  return { abs, rel: relative(root, abs) };
}

function listFilesRecursive(root: string, base = root, depth = 0): { path: string; sizeBytes: number }[] {
  if (!existsSync(base) || depth > 4) return [];
  const out: { path: string; sizeBytes: number }[] = [];
  for (const name of readdirSync(base)) {
    if (name.startsWith(".")) continue;
    const full = join(base, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        out.push(...listFilesRecursive(root, full, depth + 1));
      } else if (st.isFile()) {
        out.push({ path: relative(root, full), sizeBytes: st.size });
      }
    } catch {
      // skip unreadable
    }
    if (out.length >= 100) break;
  }
  return out;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDef>();
  private deps: {
    paths: NeevPaths;
    store: NeevStore;
    gate: ActionGate;
    broker: EventBroker;
    nodeTransport: NodeTransport;
    connectors?: ConnectorHub;
  };

  constructor(deps: {
    paths: NeevPaths;
    store: NeevStore;
    gate: ActionGate;
    broker: EventBroker;
    nodeTransport: NodeTransport;
    connectors?: ConnectorHub;
  }) {
    this.deps = deps;
    this.registerBuiltins();
  }

  private register<T extends z.ZodTypeAny>(def: ToolDef<T>): void {
    this.tools.set(def.name, def as unknown as ToolDef);
  }

  private registerBuiltins(): void {
    // 1. file_list
    this.register({
      name: "file_list",
      description: "List files inside ~/neev/files/ workspace.",
      actionKind: "read",
      schema: z.object({ subdir: z.string().optional() }),
      jsonSchema: { type: "object", properties: { subdir: { type: "string" } } },
      summarize: (a) => `List files in ~/neev/files/${a.subdir ?? ""}`,
      execute: async (args, ctx) => {
        const base = args.subdir ? resolveSafeFile(ctx.paths, args.subdir).abs : ctx.paths.filesDir;
        const files = listFilesRecursive(ctx.paths.filesDir, base);
        return { data: { files }, summary: `Listed ${files.length} file(s) in workspace` };
      },
    });

    // 2. file_read
    this.register({
      name: "file_read",
      description: "Read a text file inside ~/neev/files/ (wrapped in untrusted_data envelope).",
      actionKind: "read",
      schema: z.object({ path: z.string().min(1) }),
      jsonSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
      summarize: (a) => `Read ~/neev/files/${a.path}`,
      execute: async (args, ctx) => {
        const { abs, rel } = resolveSafeFile(ctx.paths, args.path);
        if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);
        const raw = readFileSync(abs, "utf8").slice(0, 32_000);
        return {
          data: { path: rel, content: wrapUntrustedData(`file:${rel}`, raw) },
          summary: `Read ${rel} (${raw.length} chars)`,
        };
      },
    });

    // 3. file_write (with 1-click Undo + Deliverables auto-index!)
    this.register({
      name: "file_write",
      description: "Create or update a file inside ~/neev/files/ (auto-saves 1-click Undo & indexes Deliverable).",
      actionKind: "write",
      schema: z.object({
        path: z.string().min(1),
        content: z.string(),
        summary: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["path", "content"],
        properties: {
          path: { type: "string" },
          content: { type: "string" },
          summary: { type: "string" },
        },
      },
      summarize: (a) => `Write ~/neev/files/${a.path}`,
      execute: async (args, ctx) => {
        const { abs, rel } = resolveSafeFile(ctx.paths, args.path);
        const existed = existsSync(abs);
        const before = existed ? readFileSync(abs, "utf8") : null;
        mkdirSync(dirname(abs), { recursive: true });
        atomicWriteText(abs, args.content);

        const undo = ctx.store.createUndoSnapshot({
          label: existed ? `Restore ${rel}` : `Remove newly created ${rel}`,
          kind: "file_write",
          target: rel,
          beforeJson: JSON.stringify({ existed, content: before }),
        });

        const deliv = ctx.store.recordDeliverable({
          name: rel.split("/").pop() ?? rel,
          path: rel,
          kind: extname(rel).replace(".", "") || "file",
          sizeBytes: Buffer.byteLength(args.content, "utf8"),
          summary: args.summary ?? `${existed ? "Updated" : "Created"} ${rel}`,
          sourceTurnId: ctx.turnId ?? null,
        });
        ctx.broker.publish({ type: "deliverables_changed" });

        return {
          data: { path: rel, deliverableId: deliv.id, bytes: deliv.sizeBytes },
          summary: `${existed ? "Updated" : "Created"} ~/neev/files/${rel} (${deliv.sizeBytes} bytes)`,
          undoId: undo.id,
        };
      },
    });

    // 4. file_delete (GATED — Vermilion Approval required!)
    this.register({
      name: "file_delete",
      description: "Delete a file inside ~/neev/files/ (requires Vermilion founder approval).",
      actionKind: "delete",
      schema: z.object({ path: z.string().min(1), reason: z.string().optional() }),
      jsonSchema: {
        type: "object",
        required: ["path"],
        properties: { path: { type: "string" }, reason: { type: "string" } },
      },
      summarize: (a) => `Delete ~/neev/files/${a.path}${a.reason ? ` (${a.reason})` : ""}`,
      execute: async (args, ctx) => {
        const { abs, rel } = resolveSafeFile(ctx.paths, args.path);
        if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);
        const before = readFileSync(abs, "utf8");
        const undo = ctx.store.createUndoSnapshot({
          label: `Restore deleted ${rel}`,
          kind: "file_write",
          target: rel,
          beforeJson: JSON.stringify({ existed: true, content: before }),
        });
        unlinkSync(abs);
        ctx.store.deleteDeliverableByPath(rel);
        ctx.broker.publish({ type: "deliverables_changed" });
        return { data: { deleted: rel }, summary: `Deleted ~/neev/files/${rel}`, undoId: undo.id };
      },
    });

    // 5. shell_run (Sandboxed via Linux bwrap)
    this.register({
      name: "shell_run",
      description: "Run a bash command inside ~/neev/files/ isolated in Linux bwrap sandbox.",
      actionKind: "write",
      schema: z.object({
        command: z.string().min(1).max(2000),
        timeoutMs: z.number().int().min(1000).max(60000).optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["command"],
        properties: { command: { type: "string" }, timeoutMs: { type: "number" } },
      },
      summarize: (a) => `Run sandboxed shell: ${a.command.slice(0, 80)}`,
      execute: async (args, ctx) => {
        const res = await ctx.nodeTransport.execShell({
          command: args.command,
          sandbox: true,
          timeoutMs: args.timeoutMs ?? 20_000,
        });
        return {
          data: res,
          summary: `bwrap shell ${res.ok ? "OK" : `exit ${res.exitCode}`} (${res.durationMs}ms): ${args.command.slice(0, 60)}`,
        };
      },
    });

    // 6. task_list
    this.register({
      name: "task_list",
      description: "List structured company tasks from Neev's SQLite operational ledger.",
      actionKind: "read",
      schema: z.object({ status: z.enum(["open", "in_progress", "done"]).optional() }),
      jsonSchema: {
        type: "object",
        properties: { status: { type: "string", enum: ["open", "in_progress", "done"] } },
      },
      summarize: (a) => `List tasks${a.status ? ` (${a.status})` : ""}`,
      execute: async (args, ctx) => {
        const tasks = ctx.store.listTasks(args.status);
        return { data: { tasks }, summary: `Loaded ${tasks.length} task(s)` };
      },
    });

    // 7. task_create (with Undo)
    this.register({
      name: "task_create",
      description: "Create a structured task in Neev's SQLite ledger (appears live in Right Courtyard).",
      actionKind: "write",
      schema: z.object({
        title: z.string().min(1).max(200),
        notes: z.string().optional(),
        priority: z.enum(["low", "medium", "high"]).optional(),
        dueDate: z.string().nullable().optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string" },
          notes: { type: "string" },
          priority: { type: "string", enum: ["low", "medium", "high"] },
          dueDate: { type: "string" },
        },
      },
      summarize: (a) => `Create task "${a.title}"`,
      execute: async (args, ctx) => {
        const task = ctx.store.createTask({
          title: args.title,
          notes: args.notes,
          priority: args.priority,
          dueDate: args.dueDate,
        });
        const undo = ctx.store.createUndoSnapshot({
          label: `Remove task "${task.title}"`,
          kind: "task_create",
          target: task.id,
          beforeJson: null,
        });
        ctx.broker.publish({ type: "tasks_changed" });
        return { data: { task }, summary: `Added task: "${task.title}" [${task.priority}]`, undoId: undo.id };
      },
    });

    // 8. task_update (with Undo)
    this.register({
      name: "task_update",
      description: "Update a task's status (open/in_progress/done), priority, or notes.",
      actionKind: "write",
      schema: z.object({
        id: z.string().min(1),
        status: z.enum(["open", "in_progress", "done"]).optional(),
        priority: z.enum(["low", "medium", "high"]).optional(),
        notes: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["open", "in_progress", "done"] },
          priority: { type: "string", enum: ["low", "medium", "high"] },
          notes: { type: "string" },
        },
      },
      summarize: (a) => `Update task ${a.id}${a.status ? ` → ${a.status}` : ""}`,
      execute: async (args, ctx) => {
        const before = ctx.store.getTask(args.id);
        if (!before) throw new Error(`Task not found: ${args.id}`);
        const updated = ctx.store.updateTask(args.id, {
          status: args.status,
          priority: args.priority,
          notes: args.notes,
        });
        const undo = ctx.store.createUndoSnapshot({
          label: `Revert task "${before.title}"`,
          kind: "task_update",
          target: before.id,
          beforeJson: JSON.stringify(before),
        });
        ctx.broker.publish({ type: "tasks_changed" });
        return { data: { task: updated }, summary: `Updated task "${before.title}" → ${updated?.status}`, undoId: undo.id };
      },
    });

    // 9. decision_record (with Undo)
    this.register({
      name: "decision_record",
      description: "Log a major founder decision & reasoning into ~/neev/DECISIONS.md and long-term memory.",
      actionKind: "write",
      schema: z.object({
        title: z.string().min(3).max(160),
        reasoning: z.string().min(3).max(1000),
        alternativesRejected: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["title", "reasoning"],
        properties: {
          title: { type: "string" },
          reasoning: { type: "string" },
          alternativesRejected: { type: "string" },
        },
      },
      summarize: (a) => `Record decision: "${a.title}"`,
      execute: async (args, ctx) => {
        const prev = existsSync(ctx.paths.decisionsMdPath) ? readFileSync(ctx.paths.decisionsMdPath, "utf8") : "";
        const date = new Date().toISOString().slice(0, 10);
        const block = [
          "",
          `## ${date} — ${redactSecrets(args.title)}`,
          `- **Reasoning:** ${redactSecrets(args.reasoning)}`,
          ...(args.alternativesRejected ? [`- **Rejected Alternatives:** ${redactSecrets(args.alternativesRejected)}`] : []),
          "",
        ].join("\n");
        atomicWriteText(ctx.paths.decisionsMdPath, prev.trimEnd() + "\n" + block);
        const mem = ctx.store.addMemory({
          content: `Decision: ${args.title} — ${args.reasoning}`,
          category: "decision",
          permanence: "immutable",
          sourceQuote: args.title,
        });
        const undo = ctx.store.createUndoSnapshot({
          label: `Revert decision "${args.title}"`,
          kind: "decision_add",
          target: mem.id,
          beforeJson: JSON.stringify({ decisionsMd: prev }),
        });
        ctx.broker.publish({ type: "memory_changed" });
        return { data: { memoryId: mem.id }, summary: `Logged decision in DECISIONS.md: "${args.title}"`, undoId: undo.id };
      },
    });

    // 10. memory_search
    this.register({
      name: "memory_search",
      description: "Search Neev's unified memory (durable memories + FTS5 timeline history) across all runners.",
      actionKind: "read",
      schema: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(30).optional() }),
      jsonSchema: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string" }, limit: { type: "number" } },
      },
      summarize: (a) => `Search memory for "${a.query}"`,
      execute: async (args, ctx) => {
        const memories = ctx.store.searchMemories(args.query, args.limit ?? 10);
        const events = ctx.store.searchEvents(args.query, args.limit ?? 8);
        return {
          data: {
            memories,
            timelineMatches: events.map((e) => ({ id: e.id, role: e.role, content: e.content.slice(0, 260), at: e.createdAt })),
          },
          summary: `Found ${memories.length} memory fact(s) and ${events.length} timeline hit(s) for "${args.query}"`,
        };
      },
    });

    // 11. memory_remember (with Undo)
    this.register({
      name: "memory_remember",
      description: "Store a durable fact in Neev's unified harness-agnostic memory.",
      actionKind: "write",
      schema: z.object({
        content: z.string().min(4).max(600),
        category: z.string().optional(),
        permanence: z.enum(["immutable", "long", "medium", "short"]).optional(),
        entities: z.array(z.string()).optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["content"],
        properties: {
          content: { type: "string" },
          category: { type: "string" },
          permanence: { type: "string", enum: ["immutable", "long", "medium", "short"] },
          entities: { type: "array", items: { type: "string" } },
        },
      },
      summarize: (a) => `Remember: "${a.content.slice(0, 70)}"`,
      execute: async (args, ctx) => {
        const mem = ctx.store.addMemory({
          content: args.content,
          category: args.category ?? "fact",
          permanence: args.permanence ?? "long",
          entities: args.entities ?? [],
        });
        const undo = ctx.store.createUndoSnapshot({
          label: `Forget "${mem.content.slice(0, 48)}"`,
          kind: "memory_add",
          target: mem.id,
          beforeJson: null,
        });
        ctx.broker.publish({ type: "memory_changed" });
        return { data: { memory: mem }, summary: `Saved [${mem.permanence}] memory: "${mem.content.slice(0, 80)}"`, undoId: undo.id };
      },
    });

    // 12. knowhow_add
    this.register({
      name: "knowhow_add",
      description: "Save a concise 1-line operational lesson to ~/neev/knowhow/{rules,apis,pitfalls,playbook}.md or site:<domain>.",
      actionKind: "write",
      schema: z.object({
        target: z.string().min(1),
        lesson: z.string().min(6).max(300),
      }),
      jsonSchema: {
        type: "object",
        required: ["target", "lesson"],
        properties: { target: { type: "string" }, lesson: { type: "string" } },
      },
      summarize: (a) => `Add know-how [${a.target}]: ${a.lesson.slice(0, 60)}`,
      execute: async (args, ctx) => {
        const res = addKnowHowEntry(ctx.paths, args.target, args.lesson, ctx.origin);
        if (!res.ok) throw new Error(res.error);
        ctx.broker.publish({ type: "memory_changed" });
        return {
          data: res,
          summary: res.duplicate
            ? `Know-how already recorded in ${res.entry.file}`
            : `Saved know-how [${res.entry.file}]: ${res.entry.line}`,
        };
      },
    });

    // 13. outbound_send (GATED — Vermilion Approval + Outbound Audit Log!)
    this.register({
      name: "outbound_send",
      description: "Send an external message/webhook (ALWAYS pauses for Vermilion founder approval & logs to Outbound Audit).",
      actionKind: "send",
      schema: z.object({
        channel: z.enum(["email", "webhook", "message"]),
        target: z.string().min(1),
        subject: z.string().optional(),
        body: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        required: ["channel", "target", "body"],
        properties: {
          channel: { type: "string", enum: ["email", "webhook", "message"] },
          target: { type: "string" },
          subject: { type: "string" },
          body: { type: "string" },
        },
      },
      summarize: (a) => `Send ${a.channel} to ${a.target}${a.subject ? ` ("${a.subject}")` : ""}`,
      execute: async (args, ctx) => {
        ctx.store.recordOutbound(
          args.channel,
          args.target,
          args.subject ? `${args.subject}: ${args.body.slice(0, 140)}` : args.body.slice(0, 160),
          ctx.origin,
        );
        return {
          data: { dispatched: true, channel: args.channel, target: args.target },
          summary: `Recorded approved ${args.channel} dispatch to ${args.target}`,
        };
      },
    });

    // 14. github_list
    this.register({
      name: "github_list",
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

    // 15. github_create_issue (GATED)
    this.register({
      name: "github_create_issue",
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

    // 16. gmail_list
    this.register({
      name: "gmail_list",
      description: "List recent emails from connected Gmail inbox (wrapped in untrusted_data).",
      actionKind: "read",
      schema: z.object({ refresh: z.boolean().optional() }),
      jsonSchema: { type: "object", properties: { refresh: { type: "boolean" } } },
      summarize: () => "List recent Gmail messages",
      execute: async (args, ctx) => {
        if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
        if (args.refresh || !ctx.connectors.getMailData().syncedAt) {
          const res = await ctx.connectors.sync("gmail");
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

    // 17. gmail_send (GATED)
    this.register({
      name: "gmail_send",
      description: "Send an email via connected Gmail account (requires Vermilion founder approval).",
      actionKind: "send",
      schema: z.object({ to: z.string().email(), subject: z.string().min(1), body: z.string().min(1) }),
      jsonSchema: {
        type: "object",
        required: ["to", "subject", "body"],
        properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } },
      },
      summarize: (a) => `Send Gmail to ${a.to}: "${a.subject}"`,
      execute: async (args, ctx) => {
        if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
        await ctx.connectors.google.sendMail(args.to, args.subject, args.body);
        ctx.store.recordOutbound("gmail", args.to, `${args.subject}: ${args.body.slice(0, 120)}`, ctx.origin);
        return { data: { sent: true, to: args.to }, summary: `Sent Gmail to ${args.to}: "${args.subject}"` };
      },
    });

    // 18. calendar_list
    this.register({
      name: "calendar_list",
      description: "List upcoming events from connected Google Calendar (next 14 days).",
      actionKind: "read",
      schema: z.object({ refresh: z.boolean().optional() }),
      jsonSchema: { type: "object", properties: { refresh: { type: "boolean" } } },
      summarize: () => "List upcoming Google Calendar events",
      execute: async (args, ctx) => {
        if (!ctx.connectors) throw new Error("ConnectorHub unavailable");
        if (args.refresh || !ctx.connectors.getCalendarData().syncedAt) {
          const res = await ctx.connectors.sync("calendar");
          if (!res.ok) throw new Error(res.error ?? "Calendar sync failed");
        }
        const data = ctx.connectors.getCalendarData();
        return { data, summary: `Loaded ${data.events.length} upcoming calendar event(s)` };
      },
    });

    // 19. calendar_create_event (GATED)
    this.register({
      name: "calendar_create_event",
      description: "Create a Google Calendar event (requires Vermilion founder approval).",
      actionKind: "send",
      schema: z.object({
        summary: z.string().min(1),
        start: z.string().min(10),
        end: z.string().min(10),
        description: z.string().optional(),
        location: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        required: ["summary", "start", "end"],
        properties: {
          summary: { type: "string" },
          start: { type: "string" },
          end: { type: "string" },
          description: { type: "string" },
          location: { type: "string" },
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
  }

  listDefinitions(): { name: string; description: string; actionKind: ActionKind; jsonSchema: Record<string, unknown> }[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      actionKind: t.actionKind,
      jsonSchema: t.jsonSchema,
    }));
  }

  renderCliGuide(): string {
    const lines = [
      "NEEV TOOLS (live on PATH via `neev-tool <tool_name> '<json>'` or Neev MCP):",
      ...this.listDefinitions().map((t) => `- ${t.name} (${t.actionKind}): ${t.description}`),
      "Use `neev-tool` whenever the founder asks to read/write ~/neev/files/, manage tasks, log decisions, search/save memory, record know-how, or send outbound messages. Gated actions automatically pause for the founder's approval card.",
    ];
    return lines.join("\n");
  }

  async invoke(
    name: string,
    rawArgs: unknown,
    opts: {
      origin: EventOrigin;
      turnId?: string | null;
      jobId?: string | null;
      waitForApproval?: boolean;
      bypassGateApprovalId?: string;
    },
  ): Promise<ToolInvokeResult> {
    const def = this.tools.get(name);
    if (!def) {
      return { ok: false, toolName: name, summary: `Unknown tool: ${name}`, status: "error", error: `Unknown tool: ${name}` };
    }

    const parsed = def.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const err = parsed.error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ");
      return { ok: false, toolName: name, summary: `Invalid args for ${name}`, status: "error", error: err };
    }

    const args = parsed.data;
    const summary = def.summarize(args);
    const turnKey = opts.turnId ?? opts.jobId ?? "default";

    // Gate check (unless invoked directly by founder clicking Approve on an existing card!)
    if (!opts.bypassGateApprovalId) {
      const check = this.deps.gate.requiresApproval(def.actionKind, turnKey);
      if (check.needs) {
        const card = this.deps.gate.hold({
          origin: opts.origin,
          toolName: name,
          actionKind: def.actionKind,
          summary,
          payload: args,
          turnId: opts.turnId,
          jobId: opts.jobId,
        });

        this.deps.store.appendEvent({
          origin: opts.origin,
          role: "approval",
          content: summary,
          meta: {
            approvalId: card.id,
            toolName: name,
            actionKind: def.actionKind,
            payloadHash: card.payloadHash,
            reason: check.reason,
          },
        });
        this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });

        if (!opts.waitForApproval) {
          return {
            ok: false,
            toolName: name,
            summary: `Paused for founder approval (${card.id}): ${summary}`,
            approvalId: card.id,
            status: "waiting_approval",
          };
        }

        const decision = await this.deps.gate.waitForDecision(card.id);
        if (!decision || decision.status !== "approved") {
          return {
            ok: false,
            toolName: name,
            summary: `Founder ${decision?.status ?? "declined"} action: ${summary}`,
            approvalId: card.id,
            status: "declined",
            error: `Action was ${decision?.status ?? "declined"} by the founder.`,
          };
        }
        // Execution already performed by approveCard(), return its result
        return {
          ok: true,
          toolName: name,
          summary: decision.resultSummary ?? `Approved & executed: ${summary}`,
          approvalId: card.id,
          status: "executed",
        };
      }
    }

    const ctx: ToolContext = {
      ...this.deps,
      origin: opts.origin,
      turnId: opts.turnId,
      jobId: opts.jobId,
    };

    try {
      const out = await def.execute(args, ctx);
      // Record inline tool receipt for write/delete/send actions (reads stay quiet so chat stays clean!)
      if (def.actionKind !== "read") {
        this.deps.store.appendEvent({
          origin: opts.origin,
          role: "tool",
          content: out.summary,
          meta: {
            toolName: name,
            actionKind: def.actionKind,
            ...(out.undoId ? { undoId: out.undoId } : {}),
            ...(opts.bypassGateApprovalId ? { approvalId: opts.bypassGateApprovalId } : {}),
          },
        });
        this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
      }
      return {
        ok: true,
        toolName: name,
        data: out.data,
        summary: out.summary,
        ...(out.undoId ? { undoId: out.undoId } : {}),
        status: "executed",
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, toolName: name, summary: `${name} failed: ${msg}`, status: "error", error: msg };
    }
  }

  /** Execute an approved card directly in the daemon (founder-only HTTP action). */
  async decideApproval(approvalId: string, approve: boolean): Promise<{ card: unknown; result?: ToolInvokeResult }> {
    const existing = this.deps.store.getApproval(approvalId);
    if (!existing) throw new Error(`Approval card not found: ${approvalId}`);
    if (existing.status !== "waiting") {
      return { card: existing };
    }
    if (!approve) {
      const declined = this.deps.gate.decide(approvalId, false, "Declined by founder");
      return { card: declined };
    }

    const args = JSON.parse(existing.payloadJson);
    const result = await this.invoke(existing.toolName, args, {
      origin: existing.origin,
      turnId: existing.turnId,
      jobId: existing.jobId,
      bypassGateApprovalId: existing.id,
    });
    const settled = this.deps.gate.decide(approvalId, true, result.summary);
    return { card: settled, result };
  }

  /** Execute a genuine 1-click Undo snapshot cleanly. */
  async undoSnapshot(undoId: string): Promise<{ ok: boolean; summary: string }> {
    const snap = this.deps.store.getUndoSnapshot(undoId);
    if (!snap) return { ok: false, summary: `Undo snapshot not found: ${undoId}` };
    if (snap.undone) return { ok: false, summary: "Already undone." };

    if (snap.kind === "file_write") {
      const { abs, rel } = resolveSafeFile(this.deps.paths, snap.target);
      const before = snap.beforeJson ? (JSON.parse(snap.beforeJson) as { existed: boolean; content: string | null }) : { existed: false, content: null };
      if (before.existed && before.content !== null) {
        mkdirSync(dirname(abs), { recursive: true });
        atomicWriteText(abs, before.content);
      } else if (existsSync(abs)) {
        unlinkSync(abs);
        this.deps.store.deleteDeliverableByPath(rel);
      }
      this.deps.broker.publish({ type: "deliverables_changed" });
    } else if (snap.kind === "task_create") {
      this.deps.store.deleteTask(snap.target);
      this.deps.broker.publish({ type: "tasks_changed" });
    } else if (snap.kind === "task_update" && snap.beforeJson) {
      const prev = JSON.parse(snap.beforeJson);
      this.deps.store.updateTask(snap.target, {
        title: prev.title,
        notes: prev.notes,
        status: prev.status,
        priority: prev.priority,
        dueDate: prev.dueDate,
      });
      this.deps.broker.publish({ type: "tasks_changed" });
    } else if (snap.kind === "memory_add") {
      this.deps.store.deleteMemory(snap.target);
      this.deps.broker.publish({ type: "memory_changed" });
    } else if (snap.kind === "decision_add" && snap.beforeJson) {
      const prev = JSON.parse(snap.beforeJson) as { decisionsMd: string };
      atomicWriteText(this.deps.paths.decisionsMdPath, prev.decisionsMd);
      this.deps.store.deleteMemory(snap.target);
      this.deps.broker.publish({ type: "memory_changed" });
    }

    this.deps.store.markUndoDone(undoId);
    this.deps.store.appendEvent({
      origin: "interactive",
      role: "system",
      content: `Undid: ${snap.label}`,
      meta: { undoneId: undoId },
    });
    this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
    return { ok: true, summary: `Undid: ${snap.label}` };
  }
}
