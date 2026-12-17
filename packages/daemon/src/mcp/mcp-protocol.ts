/**
 * Neev MCP Server v2 Protocol Engine (JSON-RPC 2.0).
 *
 * Powers BOTH:
 *   1. Streamable HTTP + SSE endpoint on `neevd` (`POST /mcp` & `GET /mcp`)
 *   2. Stdio MCP bridge (`neev-mcp-stdio.ts`) for Claude Code, Codex, Antigravity, Cursor
 *
 * Supports:
 *   - `tools/list` & `tools/call` (filtered by enabled connector packs, gated via ActionGate)
 *   - `resources/list` & `resources/read` (`neev://events/live`, `neev://gmail/inbox`, etc.)
 *   - `resources/subscribe` & `resources/unsubscribe` with live push notifications
 *     (`notifications/resources/updated` & `notifications/tools/list_changed`)
 */
import type { ServerResponse } from "node:http";
import type {
  ConnectorPackId,
  McpPackSummary,
  McpResourceDescriptor,
  McpStatusSnapshot,
  ServerNotice,
} from "@neev/core";
import type { ConnectorHub } from "../connectors/hub.ts";
import type { LiveConnectorEngine } from "../connectors/live-engine.ts";
import type { EventBroker } from "../events-bus.ts";
import type { NeevStore } from "../store.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { OFFICIAL_MCP_PRESETS, type UpstreamMcpProxy } from "./upstream-proxy.ts";

export const MCP_RESOURCES: McpResourceDescriptor[] = [
  {
    uri: "neev://events/live",
    name: "Live Connector Event Stream",
    description: "Unified real-time feed of incoming events from Gmail, Calendar, Drive, and GitHub.",
    mimeType: "application/json",
    liveSupported: true,
  },
  {
    uri: "neev://gmail/inbox",
    name: "Gmail Inbox",
    description: "Latest synced Gmail messages (updates live via historyId delta / Pub/Sub).",
    mimeType: "application/json",
    liveSupported: true,
  },
  {
    uri: "neev://calendar/upcoming",
    name: "Google Calendar Schedule",
    description: "Multi-calendar events across Primary, Holidays, and shared calendars.",
    mimeType: "application/json",
    liveSupported: true,
  },
  {
    uri: "neev://drive/recent",
    name: "Google Drive Recent Files",
    description: "Recently modified Google Drive files and Docs/Sheets/Slides.",
    mimeType: "application/json",
    liveSupported: true,
  },
  {
    uri: "neev://tasks/open",
    name: "Google Tasks (Open)",
    description: "Open tasks across your Google Task lists.",
    mimeType: "application/json",
    liveSupported: true,
  },
  {
    uri: "neev://github/repos",
    name: "GitHub Repositories & Open PRs/Issues",
    description: "Your active GitHub repositories and open issues/pull requests.",
    mimeType: "application/json",
    liveSupported: true,
  },
  {
    uri: "neev://github/notifications",
    name: "GitHub Notifications & CI Alerts",
    description: "Live GitHub inbox notifications (polled with 0-quota conditional ETag/If-Modified-Since).",
    mimeType: "application/json",
    liveSupported: true,
  },
];

interface SseSession {
  res: ServerResponse;
  subscriptions: Set<string>;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export class NeevMcpGateway {
  private tools: ToolRegistry;
  private connectors: ConnectorHub;
  private liveEngine: LiveConnectorEngine;
  private upstream: UpstreamMcpProxy;
  private store: NeevStore;
  private broker: EventBroker;
  private sessions = new Set<SseSession>();
  private unsubscribeBroker: (() => void) | null = null;
  private stdioScriptPath: string;
  private getBaseUrl: () => string;

  constructor(deps: {
    tools: ToolRegistry;
    connectors: ConnectorHub;
    liveEngine: LiveConnectorEngine;
    upstream: UpstreamMcpProxy;
    store: NeevStore;
    broker: EventBroker;
    stdioScriptPath: string;
    getBaseUrl: () => string;
  }) {
    this.tools = deps.tools;
    this.connectors = deps.connectors;
    this.liveEngine = deps.liveEngine;
    this.upstream = deps.upstream;
    this.store = deps.store;
    this.broker = deps.broker;
    this.stdioScriptPath = deps.stdioScriptPath;
    this.getBaseUrl = deps.getBaseUrl;

    this.unsubscribeBroker = this.broker.onNotice((notice) => this.handleBrokerNotice(notice));
  }

  close(): void {
    this.unsubscribeBroker?.();
    this.unsubscribeBroker = null;
    for (const s of this.sessions) {
      try {
        s.res.end();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
  }

  get activeHttpSubscribers(): number {
    return this.sessions.size;
  }

  private pushJsonRpcNotification(session: SseSession, method: string, params: Record<string, unknown>): void {
    try {
      const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
      session.res.write(`event: message\ndata: ${payload}\n\n`);
    } catch {
      this.sessions.delete(session);
    }
  }

  private handleBrokerNotice(notice: ServerNotice): void {
    if (this.sessions.size === 0) return;

    if (notice.type === "mcp_changed") {
      for (const s of this.sessions) {
        this.pushJsonRpcNotification(s, "notifications/tools/list_changed", {});
      }
      return;
    }

    if (notice.type === "connector_event") {
      const uris = new Set<string>(["neev://events/live", notice.event.resourceUri]);
      for (const s of this.sessions) {
        for (const uri of uris) {
          if (s.subscriptions.size === 0 || s.subscriptions.has(uri)) {
            this.pushJsonRpcNotification(s, "notifications/resources/updated", { uri });
          }
        }
      }
      return;
    }

    if (notice.type === "connectors_changed") {
      const targetUri =
        notice.connectorId === "drive"
          ? "neev://drive/recent"
          : notice.connectorId === "tasks"
            ? "neev://tasks/open"
            : null;
      if (!targetUri) return;
      for (const s of this.sessions) {
        if (s.subscriptions.size === 0 || s.subscriptions.has(targetUri)) {
          this.pushJsonRpcNotification(s, "notifications/resources/updated", { uri: targetUri });
        }
      }
    }
  }

  attachSseSession(res: ServerResponse, subscribeUris: string[] = []): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const session: SseSession = { res, subscriptions: new Set(subscribeUris) };
    this.sessions.add(session);

    // Emit MCP endpoint event (standard SSE MCP handshake hint) + initial hello comment
    res.write(`event: endpoint\ndata: ${this.getBaseUrl()}/mcp\n\n`);
    const keepalive = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(keepalive);
        this.sessions.delete(session);
      }
    }, 25_000);
    keepalive.unref?.();

    res.on("close", () => {
      clearInterval(keepalive);
      this.sessions.delete(session);
    });
  }

  async readResource(uri: string): Promise<{ uri: string; mimeType: string; text: string }> {
    if (uri === "neev://events/live") {
      const events = this.store.listConnectorEvents(40);
      return { uri, mimeType: "application/json", text: JSON.stringify({ events }, null, 2) };
    }
    if (uri === "neev://gmail/inbox") {
      const data = this.connectors.getMailData();
      return { uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) };
    }
    if (uri === "neev://calendar/upcoming") {
      const data = this.connectors.getCalendarData();
      return { uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) };
    }
    if (uri === "neev://drive/recent") {
      let files = this.connectors.getDriveFiles();
      if (files.length === 0 && this.connectors.hasGoogleScope("drive")) {
        files = await this.connectors.refreshDriveCache();
      }
      return { uri, mimeType: "application/json", text: JSON.stringify({ files }, null, 2) };
    }
    if (uri === "neev://tasks/open") {
      let tasks = this.connectors.getGoogleTasks();
      if (tasks.length === 0 && this.connectors.hasGoogleScope("tasks")) {
        tasks = await this.connectors.refreshTasksCache();
      }
      return { uri, mimeType: "application/json", text: JSON.stringify({ tasks }, null, 2) };
    }
    if (uri === "neev://github/repos") {
      const data = this.connectors.getGitHubData();
      return {
        uri,
        mimeType: "application/json",
        text: JSON.stringify({ repos: data.repos, openItems: data.items, syncedAt: data.syncedAt }, null, 2),
      };
    }
    if (uri === "neev://github/notifications") {
      const data = this.connectors.getGitHubData();
      return {
        uri,
        mimeType: "application/json",
        text: JSON.stringify({ notifications: data.notifications, syncedAt: data.syncedAt }, null, 2),
      };
    }
    throw new Error(`Unknown MCP resource URI: ${uri}`);
  }

  async handleJsonRpc(
    req: JsonRpcRequest,
    opts?: { origin?: "interactive" | "autonomous"; turnId?: string | null },
  ): Promise<Record<string, unknown> | null> {
    const id = req.id;
    try {
      if (req.method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: {
              tools: { listChanged: true },
              resources: { subscribe: true, listChanged: true },
            },
            serverInfo: { name: "neev-connector-mcp", version: "0.2.0" },
          },
        };
      }

      if (req.method === "notifications/initialized") {
        return null;
      }

      if (req.method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (req.method === "tools/list") {
        const defs = this.tools.listDefinitions(false);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: defs.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.jsonSchema,
            })),
          },
        };
      }

      if (req.method === "tools/call") {
        const name = String(req.params?.name ?? "");
        const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
        const out = await this.tools.invoke(name, args, {
          origin: opts?.origin ?? "interactive",
          turnId: opts?.turnId ?? null,
          waitForApproval: true,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            isError: !out.ok,
          },
        };
      }

      if (req.method === "resources/list") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: MCP_RESOURCES.map((r) => ({
              uri: r.uri,
              name: r.name,
              description: r.description,
              mimeType: r.mimeType,
            })),
          },
        };
      }

      if (req.method === "resources/read") {
        const uri = String(req.params?.uri ?? "");
        const content = await this.readResource(uri);
        return {
          jsonrpc: "2.0",
          id,
          result: { contents: [content] },
        };
      }

      if (req.method === "resources/subscribe") {
        const uri = String(req.params?.uri ?? "");
        if (uri) {
          for (const s of this.sessions) s.subscriptions.add(uri);
        }
        return { jsonrpc: "2.0", id, result: { subscribed: uri } };
      }

      if (req.method === "resources/unsubscribe") {
        const uri = String(req.params?.uri ?? "");
        if (uri) {
          for (const s of this.sessions) s.subscriptions.delete(uri);
        }
        return { jsonrpc: "2.0", id, result: { unsubscribed: uri } };
      }

      if (id === undefined) return null;
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } };
    } catch (err) {
      if (id === undefined) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  getStatusSnapshot(): McpStatusSnapshot {
    const enabledMap = this.connectors.getPackEnabledMap();
    const statuses = this.connectors.lastStatuses;
    const byId = new Map(statuses.map((s) => [s.id, s]));
    const scopes = this.connectors.googleScopes;
    const googleConnected = Boolean(byId.get("gmail")?.connected || byId.get("calendar")?.connected);
    const ghConnected = Boolean(byId.get("github")?.connected);

    const hasScope = (kw: string) => this.connectors.hasGoogleScope(kw);
    const countPack = (pack: ConnectorPackId) => this.tools.countToolsInPack(pack);

    const packs: McpPackSummary[] = [
      {
        id: "google-mail",
        label: "Google Mail (Gmail)",
        provider: "google",
        products: ["Gmail Inbox", "Threads", "Search", "Send & Archive"],
        enabled: enabledMap["google-mail"],
        connected: Boolean(byId.get("gmail")?.connected),
        scopeGranted: hasScope("gmail") || Boolean(byId.get("gmail")?.connected),
        liveMode: "historyId delta (45s) + Pub/Sub webhook",
        toolCount: countPack("google-mail"),
        lastPolledAt: this.liveEngine.getLastPolled("gmail"),
      },
      {
        id: "google-calendar",
        label: "Google Calendar & Meet",
        provider: "google",
        products: ["Multi-Calendar", "Month/Week/Agenda", "Google Meet Links"],
        enabled: enabledMap["google-calendar"],
        connected: Boolean(byId.get("calendar")?.connected),
        scopeGranted: hasScope("calendar") || Boolean(byId.get("calendar")?.connected),
        liveMode: "Delta sync + 10m meeting-start alerts",
        toolCount: countPack("google-calendar"),
        lastPolledAt: this.liveEngine.getLastPolled("calendar"),
      },
      {
        id: "google-drive",
        label: "Google Drive",
        provider: "google",
        products: ["Drive Search", "Export Docs/Sheets", "Folders"],
        enabled: enabledMap["google-drive"],
        connected: googleConnected && hasScope("drive"),
        scopeGranted: hasScope("drive"),
        liveMode: "drive.changes.list delta (45s)",
        toolCount: countPack("google-drive"),
        lastPolledAt: this.liveEngine.getLastPolled("drive"),
        note: hasScope("drive") ? undefined : "Click 'Enable All Google Products' to grant Drive scope.",
      },
      {
        id: "google-docs",
        label: "Docs, Sheets & Slides",
        provider: "google",
        products: ["Google Docs", "Google Sheets", "Google Slides"],
        enabled: enabledMap["google-docs"],
        connected: googleConnected && (hasScope("documents") || hasScope("spreadsheets") || hasScope("drive")),
        scopeGranted: hasScope("documents") || hasScope("spreadsheets") || hasScope("presentations"),
        liveMode: "Live via Drive changes feed",
        toolCount: countPack("google-docs"),
        lastPolledAt: this.liveEngine.getLastPolled("drive"),
        note:
          hasScope("documents") || hasScope("spreadsheets")
            ? undefined
            : "Click 'Enable All Google Products' to grant Docs/Sheets/Slides scopes.",
      },
      {
        id: "google-tasks-people",
        label: "Tasks, Contacts, Forms & Meet",
        provider: "google",
        products: ["Google Tasks", "Contacts (People)", "Forms", "Meet Records"],
        enabled: enabledMap["google-tasks-people"],
        connected: googleConnected && (hasScope("tasks") || hasScope("contacts") || hasScope("forms")),
        scopeGranted: hasScope("tasks") || hasScope("contacts") || hasScope("forms"),
        liveMode: "On-demand + periodic sync",
        toolCount: countPack("google-tasks-people"),
        lastPolledAt: null,
        note:
          hasScope("tasks") || hasScope("contacts")
            ? "Note: Google Chat & Keep require a paid Workspace org domain."
            : "Click 'Enable All Google Products' to grant Tasks/Contacts/Forms scopes.",
      },
      {
        id: "github",
        label: "GitHub (Full Engineering Suite)",
        provider: "github",
        products: ["Repos & Code", "PR Diffs & Reviews", "Issues", "Actions CI Logs", "Notifications"],
        enabled: enabledMap.github,
        connected: ghConnected,
        scopeGranted: ghConnected,
        liveMode: "0-quota conditional ETag/If-Modified-Since + Webhooks",
        toolCount: countPack("github"),
        lastPolledAt: this.liveEngine.getLastPolled("github"),
      },
    ];

    return {
      httpEndpoint: `${this.getBaseUrl()}/mcp`,
      stdioCommand: "node",
      stdioArgs: ["--experimental-strip-types", this.stdioScriptPath],
      googleScopes: scopes,
      googleWorkspaceOrgDetected: scopes.some((s) => s.includes("chat") || s.includes("admin")),
      packs,
      resources: MCP_RESOURCES,
      upstreamServers: this.upstream.listStatuses(),
      officialPresets: OFFICIAL_MCP_PRESETS,
      liveEngineRunning: this.liveEngine.isRunning,
      liveEventsCount: this.store.listConnectorEvents(50).length,
      activeHttpSubscribers: this.sessions.size,
    };
  }
}
