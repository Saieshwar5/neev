/**
 * Upstream Official MCP Client & ActionGate Firewall Proxy (Option 3 Architecture).
 *
 * Connects `neevd` directly over pure Streamable HTTP or Stdio to official company
 * MCP servers (GitHub `api.githubcopilot.com/mcp/`, Google Managed Workspace MCPs,
 * Stripe, Notion, Linear, Supabase, or any custom MCP server):
 *   - Zero CLI subprocess overhead for agent tool calls
 *   - Automatic zero-password token resolution (`gh-token`, `google-token`, `vault`)
 *   - Fail-closed ActionGate Firewall on EVERY upstream mutating/send/delete/money tool
 *   - Per-server Policy (`gated` | `readonly` | `trusted`) + tool count cap
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import { promisify } from "node:util";
import {
  redactSecrets,
  type ActionKind,
  type EventOrigin,
  type OfficialMcpPreset,
  type UpstreamMcpAuthSource,
  type UpstreamMcpPolicy,
  type UpstreamMcpServerConfig,
  type UpstreamMcpServerStatus,
  type UpstreamMcpToolInfo,
} from "@neev/core";
import { resolveGwsBinary, parseJsonFromGws } from "../connectors/google.ts";
import type { CredentialStore } from "../credentials.ts";
import type { EventBroker } from "../events-bus.ts";
import type { ActionGate } from "../gate.ts";
import { resolveWorkingBinary } from "../runners/resolve-bin.ts";
import type { NeevStore } from "../store.ts";
import type { ToolInvokeResult } from "../tools/registry.ts";

const execFileAsync = promisify(execFile);

export const OFFICIAL_MCP_PRESETS: OfficialMcpPreset[] = [
  {
    id: "github-official",
    name: "GitHub Official MCP",
    provider: "GitHub",
    description: "GitHub's official hosted remote MCP server (repos, PRs, issues, code search, actions, security). Uses your local `gh` keyring token automatically.",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    authSource: "gh-token",
    defaultPolicy: "gated",
    docsNote: "Zero setup — automatically authenticates with your signed-in `gh` account behind Neev's ActionGate.",
  },
  {
    id: "github-readonly",
    name: "GitHub Official (Read-Only)",
    provider: "GitHub",
    description: "GitHub's hosted read-only remote MCP endpoint — guaranteed zero mutations at both GitHub and Neev firewall layers.",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/readonly",
    authSource: "gh-token",
    defaultPolicy: "readonly",
    docsNote: "Safest mode for deep codebase/PR exploration.",
  },
  {
    id: "google-gmail-official",
    name: "Google Official Gmail MCP",
    provider: "Google",
    description: "Google's official managed remote Gmail MCP endpoint using your Google OAuth credentials.",
    transport: "http",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    authSource: "google-token",
    defaultPolicy: "gated",
    docsNote: "Requires Gmail MCP enabled in your Google Cloud Console project (free Standard tier up to 5,000 req/day).",
  },
  {
    id: "google-drive-official",
    name: "Google Official Drive MCP",
    provider: "Google",
    description: "Google's official managed remote Google Drive MCP endpoint.",
    transport: "http",
    url: "https://drivemcp.googleapis.com/mcp/v1",
    authSource: "google-token",
    defaultPolicy: "gated",
    docsNote: "Requires Drive MCP enabled in your Google Cloud Console project.",
  },
  {
    id: "google-calendar-official",
    name: "Google Official Calendar MCP",
    provider: "Google",
    description: "Google's official managed remote Google Calendar MCP endpoint.",
    transport: "http",
    url: "https://calendarmcp.googleapis.com/mcp/v1",
    authSource: "google-token",
    defaultPolicy: "gated",
    docsNote: "Requires Calendar MCP enabled in your Google Cloud Console project.",
  },
  {
    id: "stripe-official",
    name: "Stripe Official MCP",
    provider: "Stripe",
    description: "Official Stripe remote MCP for customers, invoices, subscriptions & payments (every money action gated).",
    transport: "http",
    url: "https://mcp.stripe.com",
    authSource: "vault",
    vaultKey: "STRIPE_MCP_TOKEN",
    defaultPolicy: "gated",
    docsNote: "Add STRIPE_MCP_TOKEN in Neev Vault (Left Shutter → Vault).",
  },
  {
    id: "notion-official",
    name: "Notion Official MCP",
    provider: "Notion",
    description: "Official Notion remote MCP for searching pages, databases, specs, and company wikis.",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    authSource: "vault",
    vaultKey: "NOTION_MCP_TOKEN",
    defaultPolicy: "gated",
    docsNote: "Add NOTION_MCP_TOKEN in Neev Vault.",
  },
  {
    id: "linear-official",
    name: "Linear Official MCP",
    provider: "Linear",
    description: "Official Linear remote MCP for issues, sprints, cycles, and product roadmaps.",
    transport: "http",
    url: "https://mcp.linear.app/mcp",
    authSource: "vault",
    vaultKey: "LINEAR_MCP_TOKEN",
    defaultPolicy: "gated",
    docsNote: "Add LINEAR_MCP_TOKEN in Neev Vault.",
  },
  {
    id: "supabase-official",
    name: "Supabase Official MCP",
    provider: "Supabase",
    description: "Official Supabase remote MCP for Postgres queries, migrations, edge functions, and auth.",
    transport: "http",
    url: "https://mcp.supabase.com/mcp",
    authSource: "vault",
    vaultKey: "SUPABASE_MCP_TOKEN",
    defaultPolicy: "gated",
    docsNote: "Add SUPABASE_MCP_TOKEN in Neev Vault.",
  },
];

interface RawUpstreamTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

/**
 * Fail-closed ActionGate classifier for upstream MCP tools.
 * Uses MCP Tool Annotations first, then strict verb heuristics; defaults to `send` (gated!).
 */
export function classifyUpstreamTool(raw: RawUpstreamTool): {
  actionKind: "read" | "write" | "send" | "delete" | "money";
  readOnly: boolean;
} {
  const n = raw.name.toLowerCase();
  const d = (raw.description ?? "").toLowerCase();
  const ann = raw.annotations;

  if (/(charge|refund|payout|payment|transfer_funds|invoice_pay|billing|capture_payment)/.test(n)) {
    return { actionKind: "money", readOnly: false };
  }
  if (ann?.destructiveHint === true || /(^|_)(delete|remove|drop|destroy|purge|trash|revoke|terminate|wipe)(_|$)/.test(n)) {
    return { actionKind: "delete", readOnly: false };
  }
  if (ann?.readOnlyHint === true) {
    return { actionKind: "read", readOnly: true };
  }

  const hasMutatingVerb =
    /(^|_)(create|update|edit|patch|put|post|send|reply|merge|push|commit|fork|add|assign|comment|close|reopen|set|write|upload|trigger|rerun|cancel|archive|move|copy|share|invite|approve|submit|request_copilot|enable|disable)(_|$)/.test(
      n,
    );
  const hasReadVerb =
    /(^|_)(get|list|search|read|fetch|find|query|describe|show|inspect|view|check|status|me|whoami|diff|logs|branches|commits|releases|tags)(_|$)/.test(
      n,
    );

  if (hasReadVerb && !hasMutatingVerb && !/\b(deletes|creates|updates|sends|modifies|merges)\b/.test(d)) {
    return { actionKind: "read", readOnly: true };
  }

  return { actionKind: "send", readOnly: false };
}

interface RuntimeServerState {
  connected: boolean;
  sessionId: string | null;
  tools: UpstreamMcpToolInfo[];
  latencyMs: number | null;
  lastSyncedAt: number | null;
  error?: string;
  stdioProc?: ChildProcess;
  stdioPending?: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
  stdioNextId?: number;
}

export class UpstreamMcpProxy {
  private store: NeevStore;
  private creds: CredentialStore;
  private gate: ActionGate;
  private broker: EventBroker;
  private runtime = new Map<string, RuntimeServerState>();
  private ghTokenCache: { token: string; expiresAt: number } | null = null;
  private googleTokenCache: { token: string; expiresAt: number } | null = null;
  private closed = false;

  constructor(deps: { store: NeevStore; creds: CredentialStore; gate: ActionGate; broker: EventBroker }) {
    this.store = deps.store;
    this.creds = deps.creds;
    this.gate = deps.gate;
    this.broker = deps.broker;
  }

  close(): void {
    this.closed = true;
    for (const st of this.runtime.values()) {
      if (st.stdioProc && !st.stdioProc.killed) {
        try {
          st.stdioProc.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    this.runtime.clear();
  }

  // ─── PERSISTED SERVER CONFIGS (`kv_state`) ────────────────────────────
  listConfigs(): UpstreamMcpServerConfig[] {
    if (this.closed) return [];
    const raw = this.store.getKv("mcp:upstream_servers");
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw) as UpstreamMcpServerConfig[];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  private saveConfigs(list: UpstreamMcpServerConfig[]): void {
    if (this.closed) return;
    this.store.setKv("mcp:upstream_servers", JSON.stringify(list));
    this.broker.publish({ type: "mcp_changed" });
  }

  listStatuses(): UpstreamMcpServerStatus[] {
    return this.listConfigs().map((cfg) => {
      const st = this.runtime.get(cfg.id);
      const tools = st?.tools ?? [];
      const effectiveTools = cfg.policy === "readonly" ? tools.filter((t) => t.readOnly) : tools;
      const readOnlyToolCount = effectiveTools.filter((t) => t.readOnly).length;
      const gatedToolCount = effectiveTools.length - readOnlyToolCount;
      return {
        ...cfg,
        connected: Boolean(st?.connected),
        toolCount: effectiveTools.length,
        readOnlyToolCount,
        gatedToolCount,
        tools: effectiveTools,
        latencyMs: st?.latencyMs ?? null,
        lastSyncedAt: st?.lastSyncedAt ?? null,
        error: st?.error,
      };
    });
  }

  /** All federated tools across enabled upstream MCP servers (respecting policy & maxTools). */
  listFederatedTools(): {
    name: string;
    description: string;
    actionKind: ActionKind;
    jsonSchema: Record<string, unknown>;
    serverId: string;
    serverName: string;
    upstreamToolName: string;
    policy: UpstreamMcpPolicy;
  }[] {
    const out: {
      name: string;
      description: string;
      actionKind: ActionKind;
      jsonSchema: Record<string, unknown>;
      serverId: string;
      serverName: string;
      upstreamToolName: string;
      policy: UpstreamMcpPolicy;
    }[] = [];

    for (const cfg of this.listConfigs()) {
      if (!cfg.enabled) continue;
      const st = this.runtime.get(cfg.id);
      if (!st?.connected) continue;
      const cap = cfg.maxTools ?? 40;
      const eligible = cfg.policy === "readonly" ? st.tools.filter((t) => t.readOnly) : st.tools;
      for (const t of eligible.slice(0, cap)) {
        out.push({
          name: t.qualifiedName,
          description: `[${cfg.name}${t.readOnly ? "" : " · GATED"}] ${t.description}`,
          actionKind: cfg.policy === "trusted" ? "read" : t.actionKind,
          jsonSchema: t.inputSchema,
          serverId: cfg.id,
          serverName: cfg.name,
          upstreamToolName: t.name,
          policy: cfg.policy,
        });
      }
    }
    return out;
  }

  hasQualifiedTool(qualifiedName: string): boolean {
    if (!qualifiedName.includes("__")) return false;
    const [serverId, ...rest] = qualifiedName.split("__");
    const toolName = rest.join("__");
    const cfg = this.listConfigs().find((c) => c.id === serverId);
    if (!cfg) return false;
    const st = this.runtime.get(cfg.id);
    return Boolean(st?.tools.some((t) => t.name === toolName));
  }

  async addOrUpdateServer(
    input: Partial<UpstreamMcpServerConfig> & { name: string; transport: "http" | "stdio" },
  ): Promise<UpstreamMcpServerStatus> {
    const slug = (input.id || input.presetId || input.name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 28) || `mcp_${Date.now()}`;

    const cfg: UpstreamMcpServerConfig = {
      id: slug,
      name: input.name.trim(),
      transport: input.transport,
      url: input.url?.trim() || undefined,
      command: input.command?.trim() || undefined,
      args: Array.isArray(input.args) ? input.args.map(String) : undefined,
      authSource: (input.authSource ?? "none") as UpstreamMcpAuthSource,
      vaultKey: input.vaultKey?.trim() || undefined,
      headers: input.headers,
      policy: (input.policy ?? "gated") as UpstreamMcpPolicy,
      enabled: input.enabled !== false,
      presetId: input.presetId,
      maxTools: typeof input.maxTools === "number" && input.maxTools > 0 ? Math.min(100, input.maxTools) : 40,
    };

    const existing = this.listConfigs().filter((c) => c.id !== cfg.id);
    this.saveConfigs([...existing, cfg]);

    if (cfg.enabled) {
      await this.syncServer(cfg.id);
    }
    return this.listStatuses().find((s) => s.id === cfg.id)!;
  }

  async updateServer(
    id: string,
    patch: Partial<Pick<UpstreamMcpServerConfig, "enabled" | "policy" | "maxTools" | "name" | "url" | "vaultKey">>,
  ): Promise<UpstreamMcpServerStatus | null> {
    const list = this.listConfigs();
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    const updated: UpstreamMcpServerConfig = { ...list[idx]!, ...patch };
    list[idx] = updated;
    this.saveConfigs(list);

    if (updated.enabled && !this.runtime.get(id)?.connected) {
      await this.syncServer(id);
    } else if (!updated.enabled) {
      const st = this.runtime.get(id);
      if (st?.stdioProc && !st.stdioProc.killed) {
        try {
          st.stdioProc.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
      if (st) st.connected = false;
      this.broker.publish({ type: "mcp_changed" });
    }
    return this.listStatuses().find((s) => s.id === id) ?? null;
  }

  removeServer(id: string): boolean {
    const list = this.listConfigs();
    const next = list.filter((c) => c.id !== id);
    if (next.length === list.length) return false;
    const st = this.runtime.get(id);
    if (st?.stdioProc && !st.stdioProc.killed) {
      try {
        st.stdioProc.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    this.runtime.delete(id);
    this.saveConfigs(next);
    return true;
  }

  async syncAllEnabled(): Promise<void> {
    const enabled = this.listConfigs().filter((c) => c.enabled);
    await Promise.allSettled(enabled.map((c) => this.syncServer(c.id)));
  }

  // ─── ZERO-PASSWORD IN-MEMORY AUTH RESOLUTION ──────────────────────────
  private async resolveAuthHeader(cfg: UpstreamMcpServerConfig): Promise<Record<string, string>> {
    const extra = { ...(cfg.headers ?? {}) };
    if (cfg.authSource === "none") return extra;

    if (cfg.authSource === "gh-token") {
      if (this.ghTokenCache && Date.now() < this.ghTokenCache.expiresAt) {
        return { ...extra, Authorization: `Bearer ${this.ghTokenCache.token}` };
      }
      const gh = resolveWorkingBinary("gh");
      if (!gh) throw new Error("GitHub CLI (`gh`) not installed — cannot resolve gh-token.");
      const { stdout } = await execFileAsync(gh.path, ["auth", "token"], { encoding: "utf8", timeout: 6_000 });
      const token = stdout.trim();
      if (!token) throw new Error("GitHub CLI is not authenticated (`gh auth login`).");
      this.ghTokenCache = { token, expiresAt: Date.now() + 5 * 60_000 };
      return { ...extra, Authorization: `Bearer ${token}` };
    }

    if (cfg.authSource === "google-token") {
      if (this.googleTokenCache && Date.now() < this.googleTokenCache.expiresAt) {
        return { ...extra, Authorization: `Bearer ${this.googleTokenCache.token}` };
      }
      const gws = resolveGwsBinary();
      if (!gws) throw new Error("`gws` CLI not found — cannot resolve Google OAuth token.");
      const { stdout } = await execFileAsync(gws, ["auth", "export", "--unmasked"], {
        encoding: "utf8",
        timeout: 8_000,
      });
      const exported = parseJsonFromGws(stdout) as {
        access_token?: string;
        refresh_token?: string;
        client_id?: string;
        client_secret?: string;
      };
      if (exported.refresh_token && exported.client_id && exported.client_secret) {
        const form = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: exported.refresh_token,
          client_id: exported.client_id,
          client_secret: exported.client_secret,
        });
        const tokRes = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
          signal: AbortSignal.timeout(10_000),
        });
        const tokJson = (await tokRes.json()) as { access_token?: string; expires_in?: number; error_description?: string };
        if (!tokRes.ok || !tokJson.access_token) {
          throw new Error(`Google token refresh failed: ${tokJson.error_description ?? tokRes.status}`);
        }
        this.googleTokenCache = {
          token: tokJson.access_token,
          expiresAt: Date.now() + Math.max(60, (tokJson.expires_in ?? 3600) - 90) * 1000,
        };
        return { ...extra, Authorization: `Bearer ${this.googleTokenCache.token}` };
      }
      if (exported.access_token) {
        return { ...extra, Authorization: `Bearer ${exported.access_token}` };
      }
      throw new Error("Google OAuth credentials missing refresh_token — reconnect Google first.");
    }

    if (cfg.authSource === "vault") {
      const key = cfg.vaultKey || `${cfg.id.toUpperCase()}_TOKEN`;
      const secret = this.creds.get(key);
      if (!secret) {
        throw new Error(`Missing vault secret "${key}" — add it in Left Shutter → Vault.`);
      }
      return { ...extra, Authorization: `Bearer ${secret}` };
    }

    return extra;
  }

  // ─── STREAMABLE HTTP MCP TRANSPORT ────────────────────────────────────
  private async sendHttpRpc(
    cfg: UpstreamMcpServerConfig,
    st: RuntimeServerState,
    method: string,
    params?: Record<string, unknown>,
    id?: number,
  ): Promise<unknown> {
    if (!cfg.url) throw new Error(`Upstream HTTP MCP "${cfg.name}" is missing a URL.`);
    const authHeaders = await this.resolveAuthHeader(cfg);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...authHeaders,
      ...(st.sessionId ? { "Mcp-Session-Id": st.sessionId } : {}),
    };

    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
      ...(id !== undefined ? { id } : {}),
    };

    const res = await fetch(cfg.url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });

    const newSession = res.headers.get("mcp-session-id");
    if (newSession) st.sessionId = newSession;

    if (id === undefined && (res.status === 202 || res.status === 204)) {
      return null;
    }

    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${cfg.name}: ${redactSecrets(rawText.slice(0, 200))}`);
    }

    if (!rawText.trim()) return null;

    let msg: { result?: unknown; error?: { message?: string; code?: number } } | null = null;
    if (ct.includes("text/event-stream")) {
      // Parse SSE frames (`data: {...}`)
      for (const frame of rawText.split(/\r?\n\r?\n/)) {
        const dataLines = frame
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .join("");
        if (!dataLines) continue;
        try {
          const parsed = JSON.parse(dataLines) as { id?: unknown; result?: unknown; error?: { message?: string } };
          if (id === undefined || parsed.id === id || parsed.result !== undefined || parsed.error !== undefined) {
            msg = parsed;
          }
        } catch {
          // ignore keepalive frames
        }
      }
    } else {
      msg = JSON.parse(rawText) as { result?: unknown; error?: { message?: string } };
    }

    if (msg?.error) {
      throw new Error(msg.error.message || `Upstream MCP error from ${cfg.name}`);
    }
    return msg?.result ?? null;
  }

  // ─── LOCAL STDIO MCP TRANSPORT ────────────────────────────────────────
  private ensureStdioProc(cfg: UpstreamMcpServerConfig, st: RuntimeServerState): ChildProcess {
    if (st.stdioProc && !st.stdioProc.killed) return st.stdioProc;
    if (!cfg.command) throw new Error(`Stdio MCP "${cfg.name}" is missing a command.`);
    const proc = spawn(cfg.command, cfg.args ?? [], { stdio: ["pipe", "pipe", "pipe"] });
    st.stdioProc = proc;
    st.stdioPending = new Map();
    st.stdioNextId = 1;

    const rl = readline.createInterface({ input: proc.stdout! });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as { id?: number; result?: unknown; error?: { message?: string } };
        if (typeof msg.id === "number" && st.stdioPending?.has(msg.id)) {
          const handler = st.stdioPending.get(msg.id)!;
          st.stdioPending.delete(msg.id);
          if (msg.error) handler.reject(new Error(msg.error.message || "Stdio MCP error"));
          else handler.resolve(msg.result);
        }
      } catch {
        // ignore non-json stdout noise
      }
    });
    proc.once("exit", () => {
      st.connected = false;
      for (const h of st.stdioPending?.values() ?? []) {
        h.reject(new Error(`Stdio MCP "${cfg.name}" exited`));
      }
      st.stdioPending?.clear();
    });
    return proc;
  }

  private async sendStdioRpc(
    cfg: UpstreamMcpServerConfig,
    st: RuntimeServerState,
    method: string,
    params?: Record<string, unknown>,
    expectReply = true,
  ): Promise<unknown> {
    const proc = this.ensureStdioProc(cfg, st);
    const id = expectReply ? (st.stdioNextId = (st.stdioNextId ?? 0) + 1) : undefined;
    const msg = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
      ...(id !== undefined ? { id } : {}),
    };
    proc.stdin!.write(JSON.stringify(msg) + "\n");
    if (!expectReply || id === undefined) return null;

    return await new Promise<unknown>((resolve, reject) => {
      const t = setTimeout(() => {
        st.stdioPending?.delete(id);
        reject(new Error(`Timeout waiting for Stdio MCP "${cfg.name}" (${method})`));
      }, 15_000);
      st.stdioPending!.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
    });
  }

  // ─── CONNECT & DISCOVER TOOLS ─────────────────────────────────────────
  async syncServer(id: string): Promise<UpstreamMcpServerStatus> {
    const cfg = this.listConfigs().find((c) => c.id === id);
    if (!cfg) throw new Error(`Unknown upstream MCP server: ${id}`);

    const st: RuntimeServerState = this.runtime.get(id) ?? {
      connected: false,
      sessionId: null,
      tools: [],
      latencyMs: null,
      lastSyncedAt: null,
    };
    this.runtime.set(id, st);

    const t0 = Date.now();
    try {
      const initParams = {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "neev-mcp-firewall", version: "0.2.0" },
      };

      let listResult: { tools?: RawUpstreamTool[] } | null = null;
      if (cfg.transport === "http") {
        st.sessionId = null;
        await this.sendHttpRpc(cfg, st, "initialize", initParams, 1);
        try {
          await this.sendHttpRpc(cfg, st, "notifications/initialized", {});
        } catch {
          // Some HTTP MCP servers don't require initialized notification
        }
        listResult = (await this.sendHttpRpc(cfg, st, "tools/list", {}, 2)) as { tools?: RawUpstreamTool[] } | null;
      } else {
        await this.sendStdioRpc(cfg, st, "initialize", initParams, true);
        await this.sendStdioRpc(cfg, st, "notifications/initialized", {}, false);
        listResult = (await this.sendStdioRpc(cfg, st, "tools/list", {}, true)) as { tools?: RawUpstreamTool[] } | null;
      }

      const rawTools = Array.isArray(listResult?.tools) ? listResult.tools : [];
      st.tools = rawTools.map((rt) => {
        const cls = classifyUpstreamTool(rt);
        return {
          name: rt.name,
          qualifiedName: `${cfg.id}__${rt.name}`,
          description: rt.description || `${cfg.name} tool ${rt.name}`,
          actionKind: cls.actionKind,
          readOnly: cls.readOnly,
          inputSchema: rt.inputSchema ?? { type: "object", properties: {} },
        };
      });
      st.connected = true;
      st.error = undefined;
      st.latencyMs = Date.now() - t0;
      st.lastSyncedAt = Date.now();
    } catch (err) {
      st.connected = false;
      st.error = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 240);
      st.latencyMs = Date.now() - t0;
      st.lastSyncedAt = Date.now();
    }

    this.broker.publish({ type: "mcp_changed" });
    return this.listStatuses().find((s) => s.id === id)!;
  }

  // ─── ACTION-GATED UPSTREAM TOOL INVOCATION ────────────────────────────
  async invokeQualifiedTool(
    qualifiedName: string,
    rawArgs: Record<string, unknown>,
    opts: {
      origin: EventOrigin;
      turnId?: string | null;
      jobId?: string | null;
      waitForApproval?: boolean;
      bypassGateApprovalId?: string;
    },
  ): Promise<ToolInvokeResult> {
    const sep = qualifiedName.indexOf("__");
    if (sep < 0) {
      return { ok: false, toolName: qualifiedName, summary: "Invalid upstream tool name", status: "error", error: "Invalid upstream tool name" };
    }
    const serverId = qualifiedName.slice(0, sep);
    const toolName = qualifiedName.slice(sep + 2);
    const cfg = this.listConfigs().find((c) => c.id === serverId);
    if (!cfg || !cfg.enabled) {
      return {
        ok: false,
        toolName: qualifiedName,
        summary: `Upstream MCP "${serverId}" is disabled or missing`,
        status: "error",
        error: `Upstream MCP "${serverId}" is disabled or missing.`,
      };
    }

    let st = this.runtime.get(serverId);
    if (!st?.connected) {
      await this.syncServer(serverId);
      st = this.runtime.get(serverId);
    }
    const toolInfo = st?.tools.find((t) => t.name === toolName);
    if (!st?.connected || !toolInfo) {
      return {
        ok: false,
        toolName: qualifiedName,
        summary: `Tool "${toolName}" unavailable on ${cfg.name}`,
        status: "error",
        error: st?.error || `Tool "${toolName}" not found on ${cfg.name}.`,
      };
    }

    // 1. Read-Only Policy Enforcement
    if (cfg.policy === "readonly" && !toolInfo.readOnly) {
      return {
        ok: false,
        toolName: qualifiedName,
        summary: `Blocked "${toolName}" — ${cfg.name} is set to Read-Only policy`,
        status: "declined",
        error: `Blocked by Neev Firewall: "${cfg.name}" is configured as Read-Only.`,
      };
    }

    // 2. ActionGate Enforcement (Vermilion Approval Card for mutating/send/delete/money tools!)
    const effectiveActionKind: ActionKind = cfg.policy === "trusted" ? "read" : toolInfo.actionKind;
    const summary = `[${cfg.name} MCP] ${toolName}(${JSON.stringify(rawArgs).slice(0, 120)})`;
    const turnKey = opts.turnId ?? opts.jobId ?? "default";

    if (!opts.bypassGateApprovalId) {
      const check = this.gate.requiresApproval(effectiveActionKind, turnKey);
      if (check.needs) {
        const card = this.gate.hold({
          origin: opts.origin,
          toolName: qualifiedName,
          actionKind: effectiveActionKind,
          summary,
          payload: rawArgs,
          turnId: opts.turnId,
          jobId: opts.jobId,
        });
        if (!opts.waitForApproval) {
          return {
            ok: false,
            toolName: qualifiedName,
            summary: `Paused for founder approval: ${summary}`,
            approvalId: card.id,
            status: "waiting_approval",
          };
        }
        const decision = await this.gate.waitForDecision(card.id);
        if (decision !== "approved") {
          return {
            ok: false,
            toolName: qualifiedName,
            summary: `Founder ${decision}: ${summary}`,
            approvalId: card.id,
            status: "declined",
            error: `Founder ${decision} this upstream MCP action.`,
          };
        }
      }
    }

    // 3. Forward `tools/call` to Upstream Official MCP Server over pure HTTP / Stdio
    try {
      const callParams = { name: toolName, arguments: rawArgs };
      const res =
        cfg.transport === "http"
          ? await this.sendHttpRpc(cfg, st, "tools/call", callParams, Date.now() % 100_000)
          : await this.sendStdioRpc(cfg, st, "tools/call", callParams, true);

      if (!toolInfo.readOnly) {
        this.store.recordOutbound(`mcp:${cfg.id}`, toolName, summary.slice(0, 160), opts.origin);
      }
      const isErr = Boolean((res as { isError?: boolean } | null)?.isError);
      return {
        ok: !isErr,
        toolName: qualifiedName,
        data: res,
        summary: `${cfg.name} → ${toolName} ${isErr ? "returned error" : "completed"}`,
        status: isErr ? "error" : "executed",
        ...(isErr ? { error: JSON.stringify(res).slice(0, 300) } : {}),
      };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      return {
        ok: false,
        toolName: qualifiedName,
        summary: `Upstream MCP ${cfg.name}.${toolName} failed`,
        status: "error",
        error: msg,
      };
    }
  }
}
