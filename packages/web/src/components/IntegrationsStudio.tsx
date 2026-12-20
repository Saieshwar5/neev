import React, { useEffect, useState } from "react";
import type {
  AutonomySnapshot,
  ConnectorPackId,
  LiveConnectorEvent,
  McpRegistryEntry,
  McpStatusSnapshot,
  OfficialMcpPreset,
  UpstreamMcpAuthSource,
  UpstreamMcpPolicy,
  UpstreamMcpServerStatus,
  UpstreamMcpTransport,
  VaultStatus,
  WebhookAuthMode,
  WebhookEndpointRule,
} from "@neev/core";
import { api } from "../api.ts";
import { VaultDrawer } from "./VaultDrawer.tsx";

export interface IntegrationsStudioProps {
  agentName: string;
  mcp: McpStatusSnapshot;
  autonomy?: AutonomySnapshot;
  liveEvents: LiveConnectorEvent[];
  toolCount: number;
  vaultStatus?: VaultStatus;
  vaultRefreshSeq: number;
  initialExpandWebhooks?: boolean;
  onConsumedExpandWebhooks?: () => void;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

type StudioSubTab = "connected" | "browse" | "vault";
type StoreCategory = "all" | "work" | "dev" | "design";

interface BrandMeta {
  title: string;
  shortDesc: string;
  icon: string;
  bg: string;
  fg: string;
  cat: Exclude<StoreCategory, "all">;
}

const BRAND_CATALOG: Record<string, BrandMeta> = {
  "notion-official": {
    title: "Notion",
    shortDesc: "Pages, databases, specs & company wikis",
    icon: "N",
    bg: "rgba(34, 31, 28, 0.09)",
    fg: "var(--ink-primary)",
    cat: "work",
  },
  "linear-official": {
    title: "Linear",
    shortDesc: "Issues, sprints, cycles & roadmaps",
    icon: "L",
    bg: "rgba(94, 106, 210, 0.15)",
    fg: "#5e6ad2",
    cat: "work",
  },
  "figma-official": {
    title: "Figma",
    shortDesc: "Inspect design frames, tokens & specs",
    icon: "F",
    bg: "rgba(162, 89, 255, 0.14)",
    fg: "#9333ea",
    cat: "design",
  },
  "stripe-official": {
    title: "Stripe",
    shortDesc: "Customers, invoices & payments (approval gated)",
    icon: "S",
    bg: "rgba(99, 91, 255, 0.14)",
    fg: "#635bff",
    cat: "design",
  },
  "supabase-official": {
    title: "Supabase",
    shortDesc: "Postgres queries, migrations & edge functions",
    icon: "⚡",
    bg: "rgba(47, 111, 86, 0.16)",
    fg: "var(--pigment-emerald)",
    cat: "dev",
  },
  "vercel-official": {
    title: "Vercel",
    shortDesc: "Deployments, build logs & domains",
    icon: "▲",
    bg: "#1f1d1b",
    fg: "#faf7f2",
    cat: "dev",
  },
  "github-official": {
    title: "GitHub",
    shortDesc: "Repos, pull requests, issues & CI actions",
    icon: "GH",
    bg: "rgba(34, 31, 28, 0.10)",
    fg: "var(--ink-primary)",
    cat: "dev",
  },
  "cloudflare-official": {
    title: "Cloudflare",
    shortDesc: "Workers, D1, R2 storage & DNS docs",
    icon: "☁",
    bg: "rgba(234, 88, 12, 0.14)",
    fg: "#d9621c",
    cat: "dev",
  },
  "sentry-official": {
    title: "Sentry",
    shortDesc: "Live crash traces & release issues",
    icon: "◎",
    bg: "rgba(108, 95, 199, 0.15)",
    fg: "#6c5fc7",
    cat: "dev",
  },
  "atlassian-official": {
    title: "Jira & Confluence",
    shortDesc: "Tickets, sprints & team documentation",
    icon: "A",
    bg: "rgba(0, 82, 204, 0.14)",
    fg: "#2563eb",
    cat: "work",
  },
};

/** Hidden from Browse Apps because they are already unified inside Connected (Google Workspace / GitHub permissions). */
const HIDDEN_DUPLICATE_PRESET_IDS = new Set([
  "github-readonly",
  "google-gmail-official",
  "google-drive-official",
  "google-calendar-official",
]);

const PACK_SHORT_LABELS: Record<ConnectorPackId, string> = {
  "google-mail": "Gmail",
  "google-calendar": "Calendar & Meet",
  "google-drive": "Drive",
  "google-docs": "Docs & Sheets",
  "google-tasks-people": "Tasks & Contacts",
  github: "GitHub",
};

function cleanDisplayName(rawName: string, presetId?: string): string {
  if (presetId && BRAND_CATALOG[presetId]) return BRAND_CATALOG[presetId]!.title;
  return rawName
    .replace(/\s+Official\s+MCP$/i, "")
    .replace(/\s+MCP$/i, "")
    .trim() || rawName;
}

function getBrandForServer(srv: UpstreamMcpServerStatus): { title: string; icon: string; bg: string; fg: string; desc: string } {
  if (srv.presetId && BRAND_CATALOG[srv.presetId]) {
    const b = BRAND_CATALOG[srv.presetId]!;
    return { title: b.title, icon: b.icon, bg: b.bg, fg: b.fg, desc: b.shortDesc };
  }
  const lower = srv.name.toLowerCase();
  const matched = Object.values(BRAND_CATALOG).find((b) => lower.includes(b.title.toLowerCase()));
  const title = cleanDisplayName(srv.name, srv.presetId);
  if (matched) {
    return { title, icon: matched.icon, bg: matched.bg, fg: matched.fg, desc: matched.shortDesc };
  }
  const initials = title
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return {
    title,
    icon: initials || "M",
    bg: "var(--agent-accent-soft)",
    fg: "var(--agent-accent)",
    desc: srv.url ? srv.url.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : "Local app",
  };
}

function getBrandForPreset(preset: OfficialMcpPreset): BrandMeta {
  if (BRAND_CATALOG[preset.id]) return BRAND_CATALOG[preset.id]!;
  const title = cleanDisplayName(preset.name, preset.id);
  return {
    title,
    shortDesc: preset.description.replace(/\s+/g, " ").slice(0, 74),
    icon: title.slice(0, 2).toUpperCase(),
    bg: "var(--agent-accent-soft)",
    fg: "var(--agent-accent)",
    cat: "dev",
  };
}

function policyLabel(policy: UpstreamMcpPolicy): string {
  if (policy === "readonly") return "Read-only";
  if (policy === "trusted") return "Auto";
  return "Ask first";
}

function humanizeMcpError(err?: string): string {
  if (!err) return "Sign in to connect";
  const s = err.toLowerCase();
  if (s.includes("401") || s.includes("invalid_token") || s.includes("expired") || s.includes("unauthorized")) {
    return "Sign-in expired";
  }
  if (s.includes("403") || s.includes("forbidden") || s.includes("scope") || s.includes("permission")) {
    return "Needs permission";
  }
  if (s.includes("econnrefused") || s.includes("enotfound") || s.includes("fetch failed") || s.includes("timeout")) {
    return "Couldn't reach server";
  }
  if (s.includes("token") || s.includes("auth") || s.includes("login") || s.includes("oauth")) {
    return "Sign in required";
  }
  return "Connection interrupted";
}

function formatAgo(ts: number | null): string {
  if (!ts) return "never";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

export function IntegrationsStudio(props: IntegrationsStudioProps) {
  const [subTab, setSubTab] = useState<StudioSubTab>("connected");
  const [notice, setNotice] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authLabel, setAuthLabel] = useState("Sign-In");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Per-app interaction state
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openManageId, setOpenManageId] = useState<string | null>(null);
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null);
  const [tokenDrafts, setTokenDrafts] = useState<Record<string, string>>({});

  // Browse Apps state
  const [storeQuery, setStoreQuery] = useState("");
  const [storeCat, setStoreCat] = useState<StoreCategory>("all");
  const [registryResults, setRegistryResults] = useState<McpRegistryEntry[]>([]);
  const [searchingRegistry, setSearchingRegistry] = useState(false);

  // Custom MCP server form state
  const [customName, setCustomName] = useState("");
  const [customTransport, setCustomTransport] = useState<UpstreamMcpTransport>("http");
  const [customUrl, setCustomUrl] = useState("");
  const [customCmd, setCustomCmd] = useState("");
  const [customArgs, setCustomArgs] = useState("");
  const [customAuth, setCustomAuth] = useState<UpstreamMcpAuthSource>("mcp-oauth");
  const [customVaultKey, setCustomVaultKey] = useState("");
  const [customPolicy, setCustomPolicy] = useState<UpstreamMcpPolicy>("gated");

  // Developer disclosure & Custom Inbound Webhooks state
  const [polling, setPolling] = useState(false);
  const [expandingAuth, setExpandingAuth] = useState(false);
  const [selectedResourceUri, setSelectedResourceUri] = useState<string | null>(null);
  const [resourceText, setResourceText] = useState<string | null>(null);
  const [loadingResource, setLoadingResource] = useState(false);
  const [webhooksOpen, setWebhooksOpen] = useState(Boolean(props.initialExpandWebhooks));
  const [whName, setWhName] = useState("");
  const [whAuth, setWhAuth] = useState<WebhookAuthMode>("bearer");
  const [whBusy, setWhBusy] = useState(false);
  const [publicBaseDraft, setPublicBaseDraft] = useState(props.autonomy?.publicWebhookBaseUrl ?? "");

  useEffect(() => {
    if (!props.initialExpandWebhooks) return;
    setSubTab("connected");
    setWebhooksOpen(true);
    props.onConsumedExpandWebhooks?.();
  }, [props.initialExpandWebhooks]);

  const webhooks = props.autonomy?.webhooks ?? [];
  const defaultWebhookBase = props.autonomy?.publicWebhookBaseUrl || window.location.origin;

  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!whName.trim() || whBusy) return;
    setWhBusy(true);
    try {
      const slug = whName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "custom_app";
      const res = await api.createWebhook({
        name: whName.trim(),
        source: slug,
        authMode: whAuth,
      });
      setWhName("");
      setNotice(`Generated webhook "${res.webhook.name}" → /api/webhooks/in/${res.webhook.id}`);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not create webhook.");
    } finally {
      setWhBusy(false);
    }
  }

  const upstreamServers = props.mcp.upstreamServers ?? [];
  const officialPresets = props.mcp.officialPresets ?? [];
  const googlePacks = props.mcp.packs.filter((p) => p.provider === "google");
  const githubPack = props.mcp.packs.find((p) => p.provider === "github");

  const needsReconnectServers = upstreamServers.filter((s) => s.enabled && !s.connected);
  const activeUpstreamServers = upstreamServers.filter((s) => s.connected || !s.enabled);

  const googleConnectedAny = googlePacks.some((p) => p.connected);
  const googleEnabledCount = googlePacks.filter((p) => p.enabled && p.connected).length;
  const missingGoogleScopes = googlePacks.some((p) => !p.scopeGranted);
  const hasUpstreamGithub = upstreamServers.some((s) => s.presetId?.startsWith("github") || s.name.toLowerCase().includes("github"));

  const totalConnectedCount =
    upstreamServers.length +
    (googleConnectedAny ? 1 : 0) +
    (githubPack?.connected && !hasUpstreamGithub ? 1 : 0);

  // Debounced live Official MCP Registry search when typing in Browse Apps
  useEffect(() => {
    const q = storeQuery.trim();
    if (subTab !== "browse" || q.length < 2) {
      setRegistryResults([]);
      setSearchingRegistry(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchingRegistry(true);
      try {
        const res = await api.searchMcpRegistry(q, 10);
        if (!cancelled) setRegistryResults(res.entries);
      } catch {
        if (!cancelled) setRegistryResults([]);
      } finally {
        if (!cancelled) setSearchingRegistry(false);
      }
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [subTab, storeQuery]);

  function copyText(id: string, text: string, message?: string) {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    if (message) setNotice(message);
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
  }

  async function startOAuth(serverId: string, displayName: string) {
    setBusyId(serverId);
    setAuthLabel(displayName);
    setAuthUrl(null);
    setNotice(`Opening ${displayName} sign-in…`);
    try {
      const res = await api.startUpstreamOAuth(serverId);
      setNotice(res.message || `Complete ${displayName} sign-in in your browser.`);
      setAuthUrl(res.authUrl);
      window.open(res.authUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : `Could not start ${displayName} sign-in — you can paste an API token under ⋯.`);
      setOpenManageId(serverId);
    } finally {
      setBusyId(null);
    }
  }

  async function handleReconnectServer(srv: UpstreamMcpServerStatus) {
    const title = cleanDisplayName(srv.name, srv.presetId);
    if (srv.transport === "http" && (srv.authSource === "mcp-oauth" || srv.oauthSupported)) {
      await startOAuth(srv.id, title);
      return;
    }
    setBusyId(srv.id);
    setNotice(null);
    try {
      const res = await api.syncUpstreamMcp(srv.id);
      setNotice(
        res.server.connected
          ? `${title} reconnected (${res.server.toolCount} tools ready).`
          : `${title}: ${humanizeMcpError(res.server.error)}.`,
      );
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleExpandGoogle() {
    setExpandingAuth(true);
    setAuthLabel("Google");
    setAuthUrl(null);
    setNotice("Opening Google sign-in to connect Gmail, Calendar, Drive & Docs…");
    try {
      const res = await api.expandGoogleScopes();
      setNotice(res.message);
      if (res.authUrl) {
        setAuthUrl(res.authUrl);
        window.open(res.authUrl, "_blank", "noopener,noreferrer");
      }
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setExpandingAuth(false);
    }
  }

  async function handleTogglePack(packId: ConnectorPackId, enabled: boolean, needsScope?: boolean) {
    if (enabled && needsScope) {
      await handleExpandGoogle();
      return;
    }
    setBusyId(packId);
    try {
      await api.toggleMcpPack(packId, enabled);
      setNotice(`${enabled ? "Enabled" : "Paused"} ${PACK_SHORT_LABELS[packId] ?? packId}.`);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleConnectPreset(preset: OfficialMcpPreset) {
    const title = cleanDisplayName(preset.name, preset.id);
    setBusyId(preset.id);
    setNotice(null);
    setAuthUrl(null);
    try {
      const res = await api.addUpstreamMcp({ presetId: preset.id });
      if (res.server.connected) {
        setNotice(`Connected ${title} (${res.server.toolCount} tools ready).`);
        setSubTab("connected");
      } else if (res.server.needsAuth && (res.server.oauthSupported || preset.authSource === "mcp-oauth")) {
        props.onRefresh();
        setSubTab("connected");
        await startOAuth(res.server.id, title);
        return;
      } else {
        setNotice(`${title} added — ${humanizeMcpError(res.server.error)}.`);
        setSubTab("connected");
      }
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleConnectRegistry(entry: McpRegistryEntry) {
    const title = cleanDisplayName(entry.title);
    setBusyId(entry.id);
    setNotice(null);
    setAuthUrl(null);
    try {
      const res = await api.addUpstreamMcp({
        presetId: entry.id,
        name: entry.title,
        transport: "http",
        url: entry.remoteUrl,
        authSource: "mcp-oauth",
        policy: "gated",
      });
      if (res.server.connected) {
        setNotice(`Connected ${title} (${res.server.toolCount} tools ready).`);
        setSubTab("connected");
      } else if (res.server.needsAuth) {
        props.onRefresh();
        setSubTab("connected");
        await startOAuth(res.server.id, title);
        return;
      } else {
        setNotice(`${title} added — ${humanizeMcpError(res.server.error)}.`);
        setSubTab("connected");
      }
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddCustom(e: React.FormEvent) {
    e.preventDefault();
    if (!customName.trim()) return;
    setBusyId("custom");
    setNotice(null);
    try {
      const res = await api.addUpstreamMcp({
        name: customName.trim(),
        transport: customTransport,
        url: customTransport === "http" ? customUrl.trim() : undefined,
        command: customTransport === "stdio" ? customCmd.trim() : undefined,
        args:
          customTransport === "stdio"
            ? customArgs
                .split(/\s+/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
        authSource: customAuth,
        vaultKey: customAuth === "vault" ? customVaultKey.trim() : undefined,
        policy: customPolicy,
      });
      setCustomName("");
      setCustomUrl("");
      setCustomCmd("");
      setCustomArgs("");
      setCustomVaultKey("");
      setSubTab("connected");
      setNotice(
        res.server.connected
          ? `Connected ${res.server.name} (${res.server.toolCount} tools ready).`
          : `Added ${res.server.name} — ${humanizeMcpError(res.server.error)}.`,
      );
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handlePollNow() {
    setPolling(true);
    try {
      const res = await api.pollLiveConnectors();
      setNotice(
        res.emittedCount > 0
          ? `Found ${res.emittedCount} new update${res.emittedCount === 1 ? "" : "s"} across your apps.`
          : "All connected apps are up to date.",
      );
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setPolling(false);
    }
  }

  async function handleInspectResource(uri: string) {
    if (selectedResourceUri === uri) {
      setSelectedResourceUri(null);
      return;
    }
    setSelectedResourceUri(uri);
    setLoadingResource(true);
    setResourceText(null);
    try {
      const res = await api.readMcpResource(uri);
      setResourceText(res.content.text);
    } catch (err) {
      setResourceText(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingResource(false);
    }
  }

  // Curated deduplicated catalog for Browse Apps
  const curatedPresets = officialPresets.filter((p) => !HIDDEN_DUPLICATE_PRESET_IDS.has(p.id));
  const qLower = storeQuery.trim().toLowerCase();
  const filteredPresets = curatedPresets.filter((p) => {
    const brand = getBrandForPreset(p);
    if (!qLower && storeCat !== "all" && brand.cat !== storeCat) return false;
    if (
      qLower &&
      !brand.title.toLowerCase().includes(qLower) &&
      !brand.shortDesc.toLowerCase().includes(qLower) &&
      !p.provider.toLowerCase().includes(qLower)
    ) {
      return false;
    }
    return true;
  });

  const httpConfigJson = JSON.stringify(
    {
      mcpServers: {
        "neev-connectors": {
          url: props.mcp.httpEndpoint,
          transport: "streamable-http",
        },
      },
    },
    null,
    2,
  );

  const stdioConfigJson = JSON.stringify(
    {
      mcpServers: {
        "neev-connectors": {
          command: props.mcp.stdioCommand,
          args: props.mcp.stdioArgs,
          env: { NEEV_API_URL: props.mcp.httpEndpoint.replace(/\/mcp$/, "") },
        },
      },
    },
    null,
    2,
  );

  function renderUpstreamRow(srv: UpstreamMcpServerStatus, warn: boolean) {
    const brand = getBrandForServer(srv);
    const manageOpen = openManageId === srv.id;
    const toolsOpen = expandedToolsId === srv.id;
    const isBusy = busyId === srv.id;
    const tokenVal = tokenDrafts[srv.id] ?? "";

    return (
      <div key={srv.id} className={`studio-app-row ${warn ? "is-warn" : ""}`} style={{ opacity: srv.enabled ? 1 : 0.68 }}>
        <div className="studio-app-row-head">
          <div className="studio-app-meta">
            <div className="studio-app-icon" style={{ background: brand.bg, color: brand.fg }}>
              {brand.icon}
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="studio-app-title">{brand.title}</div>
              <div className="studio-app-sub">
                <span className={`studio-dot ${srv.connected ? "is-on" : warn ? "is-warn" : ""}`} />
                {warn ? (
                  <span style={{ color: "var(--pigment-turmeric)", fontWeight: 620 }}>{humanizeMcpError(srv.error)}</span>
                ) : !srv.enabled ? (
                  <span>Paused</span>
                ) : (
                  <span>Connected{srv.toolCount > 0 ? ` · ${srv.toolCount} tools` : ""}</span>
                )}
                <span>· {brand.desc}</span>
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {warn ? (
              <button
                type="button"
                className="neev-btn neev-btn-accent"
                style={{ padding: "5px 12px", fontSize: 12 }}
                disabled={isBusy}
                onClick={() => void handleReconnectServer(srv)}
              >
                {isBusy ? "Opening…" : "Reconnect ↗"}
              </button>
            ) : (
              <span className="studio-perm-tag">{srv.enabled ? policyLabel(srv.policy) : "Paused"}</span>
            )}
            <button
              type="button"
              className={`studio-icon-btn ${manageOpen ? "is-open" : ""}`}
              title={`Manage ${brand.title}`}
              aria-label={`Manage ${brand.title}`}
              onClick={() => setOpenManageId(manageOpen ? null : srv.id)}
            >
              ⋯
            </button>
          </div>
        </div>

        {manageOpen && (
          <div className="studio-manage-drawer">
            <div className="studio-manage-row">
              <div>
                <div className="studio-manage-label">What {props.agentName} is allowed to do</div>
                <div className="studio-manage-hint">Controls whether changes ask your approval first</div>
              </div>
              <div className="studio-seg" role="group" aria-label="Permission level">
                {(
                  [
                    { id: "readonly", label: "Read-only" },
                    { id: "gated", label: "Ask first" },
                    { id: "trusted", label: "Auto" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={srv.policy === opt.id ? "is-on" : ""}
                    onClick={async () => {
                      await api.updateUpstreamMcp(srv.id, { policy: opt.id });
                      setNotice(`${brand.title} permission set to "${opt.label}".`);
                      props.onRefresh();
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {srv.transport === "http" && (
              <form
                className="studio-manage-row"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!tokenVal.trim()) return;
                  setBusyId(srv.id);
                  try {
                    const out = await api.saveUpstreamToken(srv.id, tokenVal.trim());
                    setTokenDrafts((prev) => ({ ...prev, [srv.id]: "" }));
                    setNotice(
                      out.server.connected
                        ? `Connected ${brand.title} (${out.server.toolCount} tools ready).`
                        : `Saved token, but ${brand.title} reported: ${humanizeMcpError(out.server.error)}.`,
                    );
                    props.onRefresh();
                  } finally {
                    setBusyId(null);
                  }
                }}
              >
                <div style={{ minWidth: 160 }}>
                  <div className="studio-manage-label">Or connect with an API token</div>
                  <div className="studio-manage-hint">Stored encrypted locally — never shown in chat</div>
                </div>
                <div style={{ display: "flex", gap: 6, flex: 1, minWidth: 200, maxWidth: 320 }}>
                  <input
                    className="neev-input"
                    type="password"
                    style={{ padding: "5px 10px", fontSize: 12 }}
                    placeholder={`Paste ${brand.title} token…`}
                    value={tokenVal}
                    onChange={(e) => setTokenDrafts((prev) => ({ ...prev, [srv.id]: e.target.value }))}
                  />
                  <button
                    type="submit"
                    className="neev-btn"
                    style={{ padding: "5px 11px", fontSize: 11.5 }}
                    disabled={isBusy || !tokenVal.trim()}
                  >
                    Save
                  </button>
                </div>
              </form>
            )}

            {srv.tools.length > 0 && (
              <div>
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{ fontSize: 11.5, color: "var(--ink-secondary)", padding: "3px 8px", border: "1px solid var(--border-subtle)" }}
                  onClick={() => setExpandedToolsId(toolsOpen ? null : srv.id)}
                >
                  {toolsOpen ? "Hide tools ▴" : `Inspect ${srv.tools.length} tools ▾`}
                </button>
                {toolsOpen && (
                  <div className="studio-tools-box">
                    {srv.tools.map((t) => (
                      <div key={t.qualifiedName} className="studio-tools-item">
                        <span className="tabular" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {t.name}
                        </span>
                        <span
                          className="tabular"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: t.readOnly ? "var(--pigment-emerald)" : "var(--agent-accent)",
                            flexShrink: 0,
                          }}
                        >
                          {t.readOnly ? "READ" : "ASK FIRST"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="studio-manage-row" style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
              <span
                className="tabular"
                style={{ fontSize: 11, color: "var(--ink-muted)", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "56%" }}
                title={srv.error || srv.url || srv.command}
              >
                {srv.error ? `Detail: ${srv.error.slice(0, 72)}${srv.error.length > 72 ? "…" : ""}` : srv.url || `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`}
              </span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="neev-btn neev-btn-ghost"
                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                  disabled={isBusy}
                  onClick={async () => {
                    setBusyId(srv.id);
                    try {
                      await api.syncUpstreamMcp(srv.id);
                      setNotice(`Refreshed ${brand.title}.`);
                      props.onRefresh();
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  {isBusy ? "Syncing…" : "Refresh"}
                </button>
                <button
                  type="button"
                  className="neev-btn neev-btn-ghost"
                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                  onClick={async () => {
                    await api.updateUpstreamMcp(srv.id, { enabled: !srv.enabled });
                    setNotice(srv.enabled ? `Paused ${brand.title}.` : `Resumed ${brand.title}.`);
                    props.onRefresh();
                  }}
                >
                  {srv.enabled ? "Pause" : "Resume"}
                </button>
                <button
                  type="button"
                  className="neev-btn"
                  style={{ padding: "4px 10px", fontSize: 11.5, color: "var(--pigment-vermilion)" }}
                  onClick={async () => {
                    await api.removeUpstreamMcp(srv.id);
                    setOpenManageId(null);
                    setNotice(`Disconnected ${brand.title}.`);
                    props.onRefresh();
                  }}
                >
                  Disconnect
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Clean 3-pill studio switcher */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div className="studio-pill-bar">
          <button
            type="button"
            className={`studio-pill ${subTab === "connected" ? "is-active" : ""}`}
            onClick={() => setSubTab("connected")}
          >
            Connected{totalConnectedCount > 0 ? ` (${totalConnectedCount})` : ""}
          </button>
          <button
            type="button"
            className={`studio-pill ${subTab === "browse" ? "is-active" : ""}`}
            onClick={() => setSubTab("browse")}
          >
            Browse Apps
          </button>
          <button
            type="button"
            className={`studio-pill ${subTab === "vault" ? "is-active" : ""}`}
            onClick={() => setSubTab("vault")}
          >
            Password Vault
          </button>
        </div>
        {subTab === "connected" && (
          <button type="button" className="neev-btn" style={{ padding: "5px 12px", fontSize: 12 }} onClick={() => setSubTab("browse")}>
            + Add app
          </button>
        )}
      </div>

      {/* Inline status / OAuth sign-in banner */}
      {notice && (
        <div className="studio-toast-bar" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span>{notice}</span>
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => {
                setNotice(null);
                setAuthUrl(null);
              }}
            >
              ✕
            </button>
          </div>
          {authUrl && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a
                href={authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="neev-btn neev-btn-accent"
                style={{ textDecoration: "none", padding: "5px 12px", fontSize: 12 }}
              >
                Open {authLabel} Sign-In ↗
              </a>
              <button
                type="button"
                className="neev-btn"
                style={{ padding: "5px 11px", fontSize: 12 }}
                onClick={() => copyText("oauth", authUrl)}
              >
                {copiedId === "oauth" ? "Copied ✓" : "Copy sign-in link"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* ═══ TAB 1: CONNECTED APPS ═══ */}
      {subTab === "connected" && (
        <>
          {needsReconnectServers.length > 0 && (
            <section className="os-section">
              <h3 className="os-section-title">Needs reconnect</h3>
              {needsReconnectServers.map((srv) => renderUpstreamRow(srv, true))}
            </section>
          )}

          <section className="os-section">
            <h3 className="os-section-title">Active</h3>

            {/* Unified Google Workspace Suite Card */}
            {googlePacks.length > 0 && (
              <div className="studio-app-row">
                <div className="studio-app-row-head">
                  <div className="studio-app-meta">
                    <div className="studio-app-icon" style={{ background: "rgba(59, 94, 134, 0.14)", color: "var(--pigment-cobalt)" }}>
                      G
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="studio-app-title">Google Workspace</div>
                      <div className="studio-app-sub">
                        <span className={`studio-dot ${googleConnectedAny ? "is-on" : ""}`} />
                        <span>
                          {googleConnectedAny
                            ? `Connected · ${googleEnabledCount} of ${googlePacks.length} apps enabled`
                            : "Not connected yet · Gmail, Calendar, Drive & Docs"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {missingGoogleScopes && (
                      <button
                        type="button"
                        className={`neev-btn ${googleConnectedAny ? "" : "neev-btn-accent"}`}
                        style={{ padding: "5px 12px", fontSize: 12 }}
                        disabled={expandingAuth}
                        onClick={() => void handleExpandGoogle()}
                      >
                        {expandingAuth ? "Opening…" : googleConnectedAny ? "Grant Drive & Docs" : "Connect Google"}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`studio-icon-btn ${openManageId === "google-suite" ? "is-open" : ""}`}
                      title="Manage Google Workspace"
                      onClick={() => setOpenManageId(openManageId === "google-suite" ? null : "google-suite")}
                    >
                      ⋯
                    </button>
                  </div>
                </div>

                <div className="studio-suite-chips">
                  {googlePacks.map((pack) => {
                    const isOn = pack.enabled && pack.connected;
                    const label = PACK_SHORT_LABELS[pack.id] ?? pack.label;
                    return (
                      <button
                        key={pack.id}
                        type="button"
                        className={`studio-suite-chip ${isOn ? "is-on" : ""}`}
                        disabled={busyId === pack.id}
                        title={pack.note || `${pack.products.join(", ")} (${pack.toolCount} tools)`}
                        onClick={() => void handleTogglePack(pack.id, !pack.enabled, !pack.scopeGranted)}
                      >
                        {isOn ? `✓ ${label}` : pack.scopeGranted ? `+ ${label}` : `🔒 ${label}`}
                      </button>
                    );
                  })}
                </div>

                {openManageId === "google-suite" && (
                  <div className="studio-manage-drawer">
                    <div className="studio-manage-row">
                      <div>
                        <div className="studio-manage-label">Live sync</div>
                        <div className="studio-manage-hint">Quietly checks Gmail &amp; Calendar updates in the background</div>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          disabled={polling}
                          onClick={() => void handlePollNow()}
                        >
                          {polling ? "Checking…" : "Check now"}
                        </button>
                        <button
                          type="button"
                          className="neev-btn neev-btn-ghost"
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={() =>
                            props.onDraftToChat("Check my latest Gmail and Calendar updates and summarize anything important.")
                          }
                        >
                          Test in chat ↳
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Built-in GitHub Card (only shown when user hasn't added a separate upstream GitHub server) */}
            {githubPack && !hasUpstreamGithub && (
              <div className="studio-app-row" style={{ opacity: githubPack.enabled ? 1 : 0.68 }}>
                <div className="studio-app-row-head">
                  <div className="studio-app-meta">
                    <div className="studio-app-icon" style={{ background: "rgba(34, 31, 28, 0.10)", color: "var(--ink-primary)" }}>
                      GH
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="studio-app-title">GitHub</div>
                      <div className="studio-app-sub">
                        <span className={`studio-dot ${githubPack.connected && githubPack.enabled ? "is-on" : ""}`} />
                        <span>
                          {githubPack.connected
                            ? githubPack.enabled
                              ? `Connected · Repos, PRs, Issues & Actions`
                              : "Paused"
                            : "Sign in with `gh auth login` to enable"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    {githubPack.connected && <span className="studio-perm-tag">Built-in</span>}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={githubPack.enabled}
                      className={`os-switch ${githubPack.enabled ? "is-on" : ""}`}
                      onClick={() => void handleTogglePack(githubPack.id, !githubPack.enabled)}
                      title={githubPack.enabled ? "Pause GitHub" : "Enable GitHub"}
                    >
                      <i />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Healthy / Paused Upstream MCP Apps */}
            {activeUpstreamServers.map((srv) => renderUpstreamRow(srv, false))}

            {!googleConnectedAny && !githubPack?.connected && upstreamServers.length === 0 && (
              <div className="os-card studio-calm-empty">
                <div style={{ fontSize: 13.5, fontWeight: 620 }}>No apps connected yet</div>
                <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                  Switch to Browse Apps to connect Notion, Linear, Figma, Stripe, Supabase, or 1,000+ tools in one click.
                </div>
              </div>
            )}
          </section>

          {/* Custom Inbound Webhooks (For Shopify, Stripe, or custom user systems) */}
          {props.autonomy && (
            <details
              className="studio-disclosure"
              open={webhooksOpen}
              onToggle={(e) => setWebhooksOpen((e.currentTarget as HTMLDetailsElement).open)}
            >
              <summary>
                🔗 Custom Inbound Webhooks ({webhooks.length}) · Shopify, Stripe &amp; custom apps
              </summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
                <div style={{ fontSize: 12, color: "var(--ink-muted)", lineHeight: 1.45 }}>
                  Generate a webhook URL + secret here to connect an external app. Once connected, just tell {props.agentName} in chat how you want those events handled.
                </div>

                <form
                  style={{ display: "flex", gap: 7, flexWrap: "wrap", alignItems: "center" }}
                  onSubmit={(e) => void handleCreateWebhook(e)}
                >
                  <input
                    className="neev-input"
                    style={{ flex: "2 1 180px", fontSize: 12 }}
                    placeholder='App name (e.g. "Shopify Store" or "My Order System")'
                    value={whName}
                    onChange={(e) => setWhName(e.target.value)}
                  />
                  <select
                    className="neev-input"
                    style={{ width: "auto", fontSize: 12, padding: "6px 9px" }}
                    value={whAuth}
                    onChange={(e) => setWhAuth(e.target.value as WebhookAuthMode)}
                  >
                    <option value="bearer">Bearer Secret</option>
                    <option value="shopify_hmac">Shopify HMAC</option>
                    <option value="stripe_hmac">Stripe HMAC</option>
                    <option value="github_hmac">GitHub HMAC</option>
                    <option value="none">Local Open</option>
                  </select>
                  <button
                    type="submit"
                    className="neev-btn neev-btn-accent"
                    style={{ fontSize: 12, padding: "6px 12px" }}
                    disabled={whBusy || !whName.trim()}
                  >
                    {whBusy ? "Creating…" : "+ Generate URL"}
                  </button>
                </form>

                {webhooks.map((w: WebhookEndpointRule) => {
                  const endpointUrl = `${defaultWebhookBase}/api/webhooks/in/${w.id}`;
                  const curlCmd =
                    w.authMode === "bearer"
                      ? `curl -X POST "${endpointUrl}" -H "Authorization: Bearer ${w.secret}" -H "Content-Type: application/json" -d '{"event":"order.issue","title":"Customer request","summary":"Details here"}'`
                      : `curl -X POST "${endpointUrl}" -H "Content-Type: application/json" -d '{"event":"test","title":"Hello from ${w.source}"}'`;
                  return (
                    <div
                      key={w.id}
                      className="os-card"
                      style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", padding: "10px 12px" }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong style={{ fontSize: 13 }}>{w.name}</strong>
                          <span className="neev-badge" style={{ fontSize: 10.5 }}>{w.authMode}</span>
                          <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>{w.hitCount} hits</span>
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2, wordBreak: "break-all" }}>
                          <code>POST {endpointUrl}</code>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => copyText(`wh-url-${w.id}`, endpointUrl, `Copied ${w.name} URL.`)}
                        >
                          {copiedId === `wh-url-${w.id}` ? "Copied ✓" : "Copy URL"}
                        </button>
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => copyText(`wh-curl-${w.id}`, curlCmd, "Copied curl command.")}
                        >
                          {copiedId === `wh-curl-${w.id}` ? "Copied ✓" : "Copy curl"}
                        </button>
                        <button
                          type="button"
                          className="neev-btn"
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={async () => {
                            await api.testWebhook(w.id);
                            setNotice(`Sent test event to "${w.name}".`);
                            props.onRefresh();
                          }}
                        >
                          Test
                        </button>
                        <button
                          type="button"
                          className="micro-action-btn"
                          title="Delete webhook"
                          onClick={async () => {
                            await api.deleteWebhook(w.id);
                            setNotice(`Deleted webhook "${w.name}".`);
                            props.onRefresh();
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  );
                })}

                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", paddingTop: 4 }}>
                  <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>Public tunnel URL (optional):</span>
                  <input
                    className="neev-input"
                    style={{ width: 220, padding: "4px 8px", fontSize: 11.5 }}
                    placeholder="https://neev.ts.net"
                    value={publicBaseDraft}
                    onChange={(e) => setPublicBaseDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 9px", fontSize: 11.5 }}
                    onClick={async () => {
                      await api.updateConfig({ publicWebhookBaseUrl: publicBaseDraft.trim() });
                      setNotice("Saved webhook base URL.");
                      props.onRefresh();
                    }}
                  >
                    Save URL
                  </button>
                </div>
              </div>
            </details>
          )}

          {/* Quiet Developer Disclosure — preserves MCP Gateway JSON, live stream & resources without clutter */}
          <details className="studio-disclosure">
            <summary>
              Developer · Local MCP gateway ({props.toolCount} tools), live stream &amp; external clients
            </summary>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
              <div className="studio-manage-row">
                <span className="tabular">
                  Endpoint: <strong>{props.mcp.httpEndpoint}</strong>
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 10px", fontSize: 11.5 }}
                    onClick={() => copyText("http", httpConfigJson, "Copied HTTP MCP config JSON.")}
                  >
                    {copiedId === "http" ? "Copied ✓" : "Copy HTTP JSON"}
                  </button>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 10px", fontSize: 11.5 }}
                    onClick={() => copyText("stdio", stdioConfigJson, "Copied Stdio MCP config JSON.")}
                  >
                    {copiedId === "stdio" ? "Copied ✓" : "Copy Stdio JSON"}
                  </button>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 10px", fontSize: 11.5 }}
                    disabled={polling}
                    onClick={() => void handlePollNow()}
                  >
                    {polling ? "Checking…" : "Poll live"}
                  </button>
                </div>
              </div>

              {props.mcp.resources.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="os-section-title">Live MCP resources</div>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {props.mcp.resources.map((r) => (
                      <button
                        key={r.uri}
                        type="button"
                        className={`studio-pill ${selectedResourceUri === r.uri ? "is-active" : ""}`}
                        style={{ fontSize: 11, padding: "3px 9px" }}
                        onClick={() => void handleInspectResource(r.uri)}
                      >
                        {r.uri}
                      </button>
                    ))}
                  </div>
                  {selectedResourceUri && (
                    <pre className="studio-code-box">
                      {loadingResource ? "Reading live resource…" : (resourceText ?? "").slice(0, 4000)}
                    </pre>
                  )}
                </div>
              )}

              {props.liveEvents.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 5, borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                  <div className="os-section-title">Recent live events ({props.liveEvents.length})</div>
                  {props.liveEvents.slice(0, 6).map((ev) => (
                    <div key={ev.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 11.5 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--ink-secondary)" }}>
                        <strong>{ev.source.toUpperCase()}</strong> · {ev.title}
                      </span>
                      <span className="tabular" style={{ flexShrink: 0 }}>{formatAgo(ev.createdAt)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>
        </>
      )}

      {/* ═══ TAB 2: BROWSE APPS (CLEAN APP STORE + LIVE REGISTRY) ═══ */}
      {subTab === "browse" && (
        <>
          <input
            className="neev-input"
            placeholder="Search apps or 1,000+ open MCP connectors (Notion, Slack, Shopify, AWS…)"
            value={storeQuery}
            onChange={(e) => setStoreQuery(e.target.value)}
          />

          <div className="studio-pill-bar">
            {(
              [
                { id: "all", label: "Popular" },
                { id: "work", label: "Productivity" },
                { id: "dev", label: "Code & Cloud" },
                { id: "design", label: "Design & Payments" },
              ] as const
            ).map((c) => (
              <button
                key={c.id}
                type="button"
                className={`studio-pill ${storeCat === c.id && !qLower ? "is-active" : ""}`}
                onClick={() => {
                  setStoreQuery("");
                  setStoreCat(c.id);
                }}
              >
                {c.label}
              </button>
            ))}
          </div>

          {filteredPresets.length > 0 && (
            <div className="studio-store-grid">
              {filteredPresets.map((preset) => {
                const brand = getBrandForPreset(preset);
                const alreadyAdded =
                  upstreamServers.some((s) => s.id === preset.id || s.presetId === preset.id) ||
                  (preset.id === "github-official" && Boolean(githubPack?.connected));
                return (
                  <div key={preset.id} className="studio-store-card">
                    <div className="studio-app-meta">
                      <div className="studio-app-icon" style={{ background: brand.bg, color: brand.fg }}>
                        {brand.icon}
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="studio-app-title" style={{ fontSize: 13.5 }}>{brand.title}</div>
                        <div className="studio-store-desc">{brand.shortDesc}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`neev-btn ${alreadyAdded ? "" : "neev-btn-accent"}`}
                      style={{ padding: "5px 11px", fontSize: 12 }}
                      disabled={busyId === preset.id}
                      onClick={() => {
                        if (alreadyAdded) {
                          setSubTab("connected");
                        } else {
                          void handleConnectPreset(preset);
                        }
                      }}
                    >
                      {busyId === preset.id ? "…" : alreadyAdded ? "✓ Added" : "+ Connect"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {qLower.length >= 2 && (
            <section className="os-section">
              <h3 className="os-section-title">
                {searchingRegistry
                  ? "Searching Official MCP Registry…"
                  : `From Official MCP Registry (${registryResults.length})`}
              </h3>
              {!searchingRegistry && registryResults.length === 0 && filteredPresets.length === 0 ? (
                <div className="os-card studio-calm-empty">
                  <div style={{ fontSize: 13, fontWeight: 600 }}>No matching apps found for "{storeQuery.trim()}"</div>
                  <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                    You can connect any remote URL or local command below under Custom MCP Server.
                  </div>
                </div>
              ) : (
                <div className="studio-store-grid">
                  {registryResults.map((entry) => {
                    const title = cleanDisplayName(entry.title);
                    const initials = title
                      .split(/\s+/)
                      .map((w) => w[0] ?? "")
                      .join("")
                      .slice(0, 2)
                      .toUpperCase();
                    return (
                      <div key={entry.name} className="studio-store-card">
                        <div className="studio-app-meta">
                          <div className="studio-app-icon" style={{ background: "var(--agent-accent-soft)", color: "var(--agent-accent)" }}>
                            {initials || "M"}
                          </div>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="studio-app-title" style={{ fontSize: 13.5 }}>{title}</div>
                            <div className="studio-store-desc">
                              {entry.description || entry.remoteUrl.replace(/^https?:\/\//, "")}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="neev-btn neev-btn-accent"
                          style={{ padding: "5px 11px", fontSize: 12 }}
                          disabled={busyId === entry.id}
                          onClick={() => void handleConnectRegistry(entry)}
                        >
                          {busyId === entry.id ? "…" : "+ Connect"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Clean Custom Server Disclosure */}
          <details className="studio-disclosure">
            <summary>+ Add a custom MCP server (URL or local command)</summary>
            <form style={{ display: "flex", flexDirection: "column", gap: 9, marginTop: 12 }} onSubmit={(e) => void handleAddCustom(e)}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 140px", gap: 8 }}>
                <input
                  className="neev-input"
                  style={{ padding: "7px 11px", fontSize: 12.5 }}
                  placeholder="App name (e.g. Internal CRM)"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  required
                />
                <select
                  className="neev-select"
                  style={{ padding: "7px 10px", fontSize: 12.5 }}
                  value={customTransport}
                  onChange={(e) => setCustomTransport(e.target.value as UpstreamMcpTransport)}
                >
                  <option value="http">Remote URL</option>
                  <option value="stdio">Local command</option>
                </select>
              </div>
              {customTransport === "http" ? (
                <input
                  className="neev-input"
                  style={{ padding: "7px 11px", fontSize: 12.5 }}
                  placeholder="https://mcp.example.com/mcp"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  required
                />
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <input
                    className="neev-input"
                    style={{ padding: "7px 11px", fontSize: 12.5 }}
                    placeholder="Command (e.g. npx)"
                    value={customCmd}
                    onChange={(e) => setCustomCmd(e.target.value)}
                    required
                  />
                  <input
                    className="neev-input"
                    style={{ padding: "7px 11px", fontSize: 12.5 }}
                    placeholder="Args (space-separated)"
                    value={customArgs}
                    onChange={(e) => setCustomArgs(e.target.value)}
                  />
                </div>
              )}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <select
                  className="neev-select"
                  style={{ padding: "6px 10px", fontSize: 12 }}
                  value={customAuth}
                  onChange={(e) => setCustomAuth(e.target.value as UpstreamMcpAuthSource)}
                >
                  <option value="mcp-oauth">Browser Sign-In (OAuth 2.1)</option>
                  <option value="none">No Sign-In (Public/Local)</option>
                  <option value="vault">Saved Vault API Key</option>
                  <option value="gh-token">GitHub CLI Token</option>
                  <option value="google-token">Google OAuth Token</option>
                </select>
                <select
                  className="neev-select"
                  style={{ padding: "6px 10px", fontSize: 12 }}
                  value={customPolicy}
                  onChange={(e) => setCustomPolicy(e.target.value as UpstreamMcpPolicy)}
                >
                  <option value="gated">Ask before acting (Recommended)</option>
                  <option value="readonly">Read-only</option>
                  <option value="trusted">Automatic</option>
                </select>
              </div>
              {customAuth === "vault" && (
                <input
                  className="neev-input"
                  style={{ padding: "7px 11px", fontSize: 12.5 }}
                  placeholder="Vault credential name (e.g. STRIPE_MCP_TOKEN)"
                  value={customVaultKey}
                  onChange={(e) => setCustomVaultKey(e.target.value)}
                />
              )}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 11.5 }}>Write actions ask your approval automatically.</span>
                <button
                  type="submit"
                  className="neev-btn neev-btn-accent"
                  style={{ padding: "6px 14px", fontSize: 12 }}
                  disabled={busyId === "custom" || !customName.trim()}
                >
                  {busyId === "custom" ? "Connecting…" : "Connect"}
                </button>
              </div>
            </form>
          </details>
        </>
      )}

      {/* ═══ TAB 3: PASSWORD VAULT ═══ */}
      {subTab === "vault" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="os-card" style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div className="studio-app-icon" style={{ background: "var(--emerald-soft)", color: "var(--pigment-emerald)" }}>
              🔐
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 680 }}>
                {props.vaultStatus?.unlocked ? "Password vault unlocked" : "Encrypted local browser logins"}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                AES-256 encrypted on your laptop · {props.agentName} fills login forms blindly without ever seeing your passwords
              </div>
            </div>
          </div>
          <VaultDrawer
            open
            embedded
            sidebarCollapsed={false}
            vaultStatus={props.vaultStatus}
            refreshSeq={props.vaultRefreshSeq}
            onClose={() => setSubTab("connected")}
            onRefreshBootstrap={props.onRefresh}
          />
        </div>
      )}
    </div>
  );
}
