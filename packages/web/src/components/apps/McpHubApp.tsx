import React, { useState } from "react";
import type {
  ConnectorPackId,
  LiveConnectorEvent,
  McpRegistryEntry,
  McpStatusSnapshot,
  UpstreamMcpAuthSource,
  UpstreamMcpPolicy,
  UpstreamMcpTransport,
} from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  mcp: McpStatusSnapshot;
  liveEvents: LiveConnectorEvent[];
  toolCount: number;
  embedded?: boolean;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

function formatAgo(ts: number | null): string {
  if (!ts) return "never";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

export function McpHubApp(props: Props) {
  const [subTab, setSubTab] = useState<"official" | "packs" | "live" | "config">("official");
  const [polling, setPolling] = useState(false);
  const [expandingAuth, setExpandingAuth] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authLabel, setAuthLabel] = useState<string>("Sign-In");
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null);
  const [tokenInputForId, setTokenInputForId] = useState<string | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");

  // Live Free Official MCP Registry search
  const [registryQuery, setRegistryQuery] = useState("");
  const [registryResults, setRegistryResults] = useState<McpRegistryEntry[]>([]);
  const [searchingRegistry, setSearchingRegistry] = useState(false);

  // Custom Upstream MCP form
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customTransport, setCustomTransport] = useState<UpstreamMcpTransport>("http");
  const [customUrl, setCustomUrl] = useState("");
  const [customCmd, setCustomCmd] = useState("");
  const [customArgs, setCustomArgs] = useState("");
  const [customAuth, setCustomAuth] = useState<UpstreamMcpAuthSource>("mcp-oauth");
  const [customVaultKey, setCustomVaultKey] = useState("");
  const [customPolicy, setCustomPolicy] = useState<UpstreamMcpPolicy>("gated");

  // Live Resource inspector
  const [selectedResourceUri, setSelectedResourceUri] = useState<string | null>(null);
  const [resourceText, setResourceText] = useState<string | null>(null);
  const [loadingResource, setLoadingResource] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const missingGoogleScopes = props.mcp.packs.some((p) => p.provider === "google" && !p.scopeGranted);
  const upstreamServers = props.mcp.upstreamServers ?? [];
  const officialPresets = props.mcp.officialPresets ?? [];
  const connectedUpstreamCount = upstreamServers.filter((s) => s.connected && s.enabled).length;

  async function handleExpandGoogle() {
    setExpandingAuth(true);
    setAuthLabel("Google");
    setNotice("Starting expanded Google OAuth (Drive, Docs, Sheets, Slides, Tasks, Contacts, Forms, Meet, Gmail, Calendar)…");
    try {
      const res = await api.expandGoogleScopes();
      setNotice(res.message);
      if (res.authUrl) {
        setAuthUrl(res.authUrl);
        window.open(res.authUrl, "_blank", "noopener,noreferrer");
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setExpandingAuth(false);
    }
  }

  async function triggerMcpOAuth(serverId: string, serverName: string) {
    setBusyId(serverId);
    setAuthLabel(serverName);
    setNotice(`Discovering OAuth 2.1 endpoints for ${serverName}…`);
    try {
      const res = await api.startUpstreamOAuth(serverId);
      setNotice(res.message);
      setAuthUrl(res.authUrl);
      window.open(res.authUrl, "_blank", "noopener,noreferrer");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
      setTokenInputForId(serverId);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSearchRegistry(e?: React.FormEvent) {
    e?.preventDefault();
    setSearchingRegistry(true);
    setNotice(null);
    try {
      const res = await api.searchMcpRegistry(registryQuery.trim(), 18);
      setRegistryResults(res.entries);
      if (res.entries.length === 0) {
        setNotice(`No remote HTTP MCP servers found in the Official MCP Registry for "${registryQuery}".`);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSearchingRegistry(false);
    }
  }

  async function handleConnectRegistryEntry(entry: McpRegistryEntry) {
    setBusyId(entry.id);
    setNotice(null);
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
        setNotice(`Connected ${res.server.name} (${res.server.toolCount} tools behind Neev ActionGate).`);
      } else if (res.server.needsAuth) {
        await triggerMcpOAuth(res.server.id, res.server.name);
      } else {
        setNotice(`${res.server.name} added: ${res.server.error ?? "check status"}`);
      }
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handlePollNow() {
    setPolling(true);
    setNotice(null);
    try {
      const res = await api.pollLiveConnectors();
      setNotice(
        `Live delta check complete (${res.checked.join(", ") || "no active sources"}) · ${res.emittedCount} new event(s).`,
      );
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setPolling(false);
    }
  }

  async function handleConnectPreset(presetId: string) {
    setBusyId(presetId);
    setNotice(null);
    try {
      const res = await api.addUpstreamMcp({ presetId });
      if (res.server.connected) {
        setNotice(
          `Connected ${res.server.name} (${res.server.toolCount} tools discovered in ${res.server.latencyMs ?? 0}ms · ${res.server.gatedToolCount} gated by ActionGate).`,
        );
      } else if (res.server.needsAuth && res.server.oauthSupported) {
        props.onRefresh();
        await triggerMcpOAuth(res.server.id, res.server.name);
        return;
      } else {
        setNotice(`${res.server.name} added, but connection reported: ${res.server.error ?? "check auth/network"}`);
      }
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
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
      setCustomOpen(false);
      setCustomName("");
      setCustomUrl("");
      setCustomCmd("");
      setCustomArgs("");
      setCustomVaultKey("");
      setNotice(
        res.server.connected
          ? `Connected ${res.server.name} (${res.server.toolCount} tools behind Neev Firewall).`
          : `Saved ${res.server.name} — ${res.server.error ?? "not connected yet"}.`,
      );
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleTogglePack(packId: ConnectorPackId, enabled: boolean) {
    try {
      await api.toggleMcpPack(packId, enabled);
      setNotice(`${enabled ? "Enabled" : "Disabled"} connector pack (${packId}) — MCP clients notified.`);
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleInspectResource(uri: string) {
    setSelectedResourceUri(uri);
    setLoadingResource(true);
    setResourceText(null);
    try {
      const res = await api.readMcpResource(uri);
      setResourceText(res.content.text);
    } catch (e) {
      setResourceText(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingResource(false);
    }
  }

  function copySnippet(id: string, text: string) {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
  }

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
          env: {
            NEEV_API_URL: props.mcp.httpEndpoint.replace(/\/mcp$/, ""),
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <div className={props.embedded ? "" : "right-viewport"} style={props.embedded ? { display: "flex", flexDirection: "column", gap: 12 } : undefined}>
      {/* HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Option 3 MCP Firewall · Official Remote MCPs + Live Sync</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>MCP Gateway</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={props.mcp.liveEngineRunning ? "emerald" : "turmeric"} />
              {props.toolCount} Tools · {connectedUpstreamCount} Official Proxy
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="neev-btn" onClick={() => { setSubTab("official"); setCustomOpen((v) => !v); }}>
            + Custom MCP
          </button>
          <button
            className={`neev-btn ${missingGoogleScopes ? "neev-btn-accent" : ""}`}
            disabled={expandingAuth}
            onClick={handleExpandGoogle}
          >
            {expandingAuth ? "Opening…" : missingGoogleScopes ? "Enable All Google" : "Google Scopes"}
          </button>
          <button className="neev-btn" disabled={polling} onClick={handlePollNow}>
            {polling ? "Checking…" : "Poll Live"}
          </button>
        </div>
      </div>

      {/* NOTICE / EXPANDED OAUTH BANNER */}
      {notice && (
        <div
          className="neev-card-quiet"
          style={{ padding: "10px 12px", fontSize: 12, fontWeight: 600, display: "flex", flexDirection: "column", gap: 8 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span>{notice}</span>
            <button className="micro-action-btn" onClick={() => setNotice(null)}>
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
                style={{ textDecoration: "none" }}
              >
                Open {authLabel} Sign-In Page ↗
              </a>
              <button type="button" className="neev-btn" onClick={() => copySnippet("oauth", authUrl)}>
                {copiedId === "oauth" ? "Copied ✓" : "Copy OAuth Link"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* SUB-TABS (Compact — never clips in split mode) */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div className="segmented">
          <button className={subTab === "official" ? "active" : ""} onClick={() => setSubTab("official")}>
            Official MCPs ({upstreamServers.length})
          </button>
          <button className={subTab === "packs" ? "active" : ""} onClick={() => setSubTab("packs")}>
            Packs ({props.mcp.packs.length})
          </button>
          <button className={subTab === "live" ? "active" : ""} onClick={() => setSubTab("live")}>
            Live ({props.liveEvents.length})
          </button>
          <button className={subTab === "config" ? "active" : ""} onClick={() => setSubTab("config")}>
            Connect
          </button>
        </div>
        <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
          {props.mcp.httpEndpoint}
        </span>
      </div>

      {/* TAB 1: OFFICIAL UPSTREAM MCP PROXY & FIREWALL (OPTION 3!) */}
      {subTab === "official" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {customOpen && (
            <form
              className="neev-card"
              style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
              onSubmit={handleAddCustom}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <SectionLabel>Add Any Official or Custom MCP Server (Behind Neev ActionGate)</SectionLabel>
                <button type="button" className="micro-action-btn" onClick={() => setCustomOpen(false)}>
                  ✕
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 140px", gap: 8 }}>
                <input
                  className="neev-input"
                  placeholder="Server name (e.g., Figma Official MCP)"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                />
                <select
                  className="neev-select"
                  value={customTransport}
                  onChange={(e) => setCustomTransport(e.target.value as UpstreamMcpTransport)}
                >
                  <option value="http">Remote HTTP</option>
                  <option value="stdio">Local Stdio</option>
                </select>
              </div>
              {customTransport === "http" ? (
                <input
                  className="neev-input"
                  placeholder="Remote MCP URL (e.g., https://api.githubcopilot.com/mcp/)"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                />
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <input
                    className="neev-input"
                    placeholder="Command (e.g., npx)"
                    value={customCmd}
                    onChange={(e) => setCustomCmd(e.target.value)}
                  />
                  <input
                    className="neev-input"
                    placeholder="Args (space-separated)"
                    value={customArgs}
                    onChange={(e) => setCustomArgs(e.target.value)}
                  />
                </div>
              )}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                <select
                  className="neev-select"
                  value={customAuth}
                  onChange={(e) => setCustomAuth(e.target.value as UpstreamMcpAuthSource)}
                >
                  <option value="mcp-oauth">Browser OAuth 2.1 (Auto)</option>
                  <option value="none">No Auth (Public/Local)</option>
                  <option value="gh-token">GitHub Keyring (gh)</option>
                  <option value="google-token">Google OAuth (gws)</option>
                  <option value="vault">Neev Vault API Key</option>
                </select>
                {customAuth === "vault" ? (
                  <input
                    className="neev-input"
                    placeholder="Vault Key (e.g., STRIPE_MCP_TOKEN)"
                    value={customVaultKey}
                    onChange={(e) => setCustomVaultKey(e.target.value)}
                  />
                ) : (
                  <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", alignSelf: "center" }}>
                    Zero-password in-memory auth
                  </div>
                )}
                <select
                  className="neev-select"
                  value={customPolicy}
                  onChange={(e) => setCustomPolicy(e.target.value as UpstreamMcpPolicy)}
                >
                  <option value="gated">Action-Gated (Recommended)</option>
                  <option value="readonly">Read-Only Firewall</option>
                  <option value="trusted">Trusted (Audit Only)</option>
                </select>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setCustomOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="neev-btn neev-btn-accent" disabled={busyId === "custom" || !customName.trim()}>
                  {busyId === "custom" ? "Connecting…" : "Connect & Discover Tools"}
                </button>
              </div>
            </form>
          )}

          {/* CONNECTED UPSTREAM SERVERS */}
          {upstreamServers.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <SectionLabel>Federated Upstream Official MCP Servers ({upstreamServers.length})</SectionLabel>
              {upstreamServers.map((srv) => {
                const isExpanded = expandedToolsId === srv.id;
                return (
                  <div
                    key={srv.id}
                    className="neev-card-quiet"
                    style={{ padding: "12px 14px", opacity: srv.enabled ? 1 : 0.6, display: "flex", flexDirection: "column", gap: 8 }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <StatusDot tone={srv.connected ? "emerald" : "vermilion"} />
                          <span style={{ fontWeight: 800, fontSize: 13.5 }}>{srv.name}</span>
                          <span className="neev-badge tabular" style={{ fontSize: 10 }}>
                            {srv.transport.toUpperCase()} · {srv.authSource}
                          </span>
                        </div>
                        <div
                          className="tabular"
                          style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 3, overflowWrap: "anywhere" }}
                        >
                          {srv.url || `${srv.command} ${(srv.args ?? []).join(" ")}`}
                        </div>
                        <div className="tabular" style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 4 }}>
                          {srv.connected
                            ? `${srv.toolCount} tools (${srv.readOnlyToolCount} read · ${srv.gatedToolCount} Action-Gated) · ${srv.latencyMs ?? 0}ms`
                            : `Disconnected: ${srv.error ?? "click Sign in to authorize"}`}
                        </div>
                      </div>
                      <button
                        className="micro-action-btn"
                        style={{ color: "var(--danger-crimson)", flexShrink: 0 }}
                        onClick={async () => {
                          await api.removeUpstreamMcp(srv.id);
                          props.onRefresh();
                        }}
                        title="Remove server"
                      >
                        ✕
                      </button>
                    </div>

                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      {!srv.connected && srv.transport === "http" && (
                        <button
                          className="neev-btn neev-btn-accent"
                          style={{ padding: "3px 10px", fontSize: 11 }}
                          disabled={busyId === srv.id}
                          onClick={() => triggerMcpOAuth(srv.id, srv.name)}
                        >
                          {busyId === srv.id ? "Opening…" : `Sign in with ${srv.name.split(" ")[0]} ↗`}
                        </button>
                      )}
                      {!srv.connected && srv.transport === "http" && (
                        <button
                          className="micro-action-btn"
                          style={{ border: "1px solid var(--border-subtle)" }}
                          onClick={() => {
                            setTokenInputForId(tokenInputForId === srv.id ? null : srv.id);
                            setTokenDraft("");
                          }}
                        >
                          Paste Key
                        </button>
                      )}
                      <select
                        className="neev-select"
                        style={{ padding: "3px 6px", fontSize: 11, width: "auto" }}
                        value={srv.policy}
                        onChange={async (e) => {
                          await api.updateUpstreamMcp(srv.id, { policy: e.target.value as UpstreamMcpPolicy });
                          props.onRefresh();
                        }}
                        title="Firewall Policy"
                      >
                        <option value="gated">Action-Gated</option>
                        <option value="readonly">Read-Only</option>
                        <option value="trusted">Trusted</option>
                      </select>
                      <button
                        className="micro-action-btn"
                        style={{ border: "1px solid var(--border-subtle)" }}
                        disabled={busyId === srv.id}
                        onClick={async () => {
                          setBusyId(srv.id);
                          await api.syncUpstreamMcp(srv.id);
                          setBusyId(null);
                          props.onRefresh();
                        }}
                      >
                        {busyId === srv.id ? "Syncing…" : "Sync"}
                      </button>
                      <button
                        className={`neev-btn ${srv.enabled ? "neev-btn-accent" : ""}`}
                        style={{ padding: "3px 8px", fontSize: 11 }}
                        onClick={async () => {
                          await api.updateUpstreamMcp(srv.id, { enabled: !srv.enabled });
                          props.onRefresh();
                        }}
                      >
                        {srv.enabled ? "ON" : "OFF"}
                      </button>
                    </div>

                    {tokenInputForId === srv.id && (
                      <form
                        style={{ display: "flex", gap: 6, marginTop: 8 }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!tokenDraft.trim()) return;
                          setBusyId(srv.id);
                          try {
                            const out = await api.saveUpstreamToken(srv.id, tokenDraft.trim());
                            setTokenInputForId(null);
                            setTokenDraft("");
                            setNotice(
                              out.server.connected
                                ? `Saved API key in Vault & connected ${out.server.name} (${out.server.toolCount} tools).`
                                : `Saved key, but ${out.server.name} reported: ${out.server.error ?? "check token"}`,
                            );
                            props.onRefresh();
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        <input
                          className="neev-input"
                          type="password"
                          style={{ padding: "4px 8px", fontSize: 12 }}
                          placeholder={`Paste Bearer API key for ${srv.name} (stored 0600 in Vault)…`}
                          value={tokenDraft}
                          onChange={(e) => setTokenDraft(e.target.value)}
                        />
                        <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "4px 10px", fontSize: 11.5 }}>
                          Save &amp; Connect
                        </button>
                      </form>
                    )}

                    {srv.tools.length > 0 && (
                      <div style={{ marginTop: 8 }}>
                        <button
                          className="micro-action-btn"
                          style={{ border: "1px solid var(--border-subtle)" }}
                          onClick={() => setExpandedToolsId(isExpanded ? null : srv.id)}
                        >
                          {isExpanded ? "Hide Tools ▴" : `Inspect ${srv.tools.length} Discovered Tools ▾`}
                        </button>
                        {isExpanded && (
                          <div
                            style={{
                              marginTop: 8,
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                              maxHeight: 200,
                              overflowY: "auto",
                              padding: 8,
                              borderRadius: 6,
                              background: "var(--surface-raised)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            {srv.tools.map((t) => (
                              <div key={t.qualifiedName} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 11, minWidth: 0 }}>
                                <span
                                  className="tabular"
                                  style={{
                                    fontWeight: 700,
                                    minWidth: 0,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                  title={t.qualifiedName}
                                >
                                  {t.qualifiedName}
                                </span>
                                <span
                                  className="tabular"
                                  style={{
                                    color: t.readOnly ? "var(--emerald-deep)" : "var(--agent-accent)",
                                    fontWeight: 700,
                                    flexShrink: 0,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {t.readOnly ? "READ" : `GATED (${t.actionKind.toUpperCase()})`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* FREE OPEN-SOURCE MCP REGISTRY LIVE SEARCH (1,000+ CONNECTORS) */}
          <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
            <SectionLabel>Free Open-Source Connector Store (Official MCP Registry · registry.modelcontextprotocol.io)</SectionLabel>
            <form style={{ display: "flex", gap: 6, marginTop: 6 }} onSubmit={handleSearchRegistry}>
              <input
                className="neev-input"
                style={{ padding: "6px 10px", fontSize: 12.5 }}
                placeholder="Search 1,000+ free official MCP connectors (e.g., slack, hubspot, shopify, cloudflare, aws)…"
                value={registryQuery}
                onChange={(e) => setRegistryQuery(e.target.value)}
              />
              <button type="submit" className="neev-btn neev-btn-accent" disabled={searchingRegistry} style={{ flexShrink: 0 }}>
                {searchingRegistry ? "Searching…" : "Search Registry"}
              </button>
            </form>
            {registryResults.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 8, marginTop: 10 }}>
                {registryResults.map((entry) => (
                  <div
                    key={entry.name}
                    style={{
                      padding: "9px 11px",
                      borderRadius: 6,
                      border: "1px solid var(--border-subtle)",
                      background: "var(--surface-raised)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 12.5, overflowWrap: "anywhere" }}>{entry.title}</div>
                        <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", overflowWrap: "anywhere" }}>
                          {entry.remoteUrl}
                        </div>
                      </div>
                      <button
                        className="neev-btn neev-btn-accent"
                        style={{ padding: "2px 8px", fontSize: 11, flexShrink: 0 }}
                        disabled={busyId === entry.id}
                        onClick={() => handleConnectRegistryEntry(entry)}
                      >
                        {busyId === entry.id ? "…" : "+ Connect"}
                      </button>
                    </div>
                    {entry.description && (
                      <div style={{ fontSize: 11, color: "var(--ink-secondary)", lineHeight: 1.35 }}>
                        {entry.description.slice(0, 120)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 1-CLICK OFFICIAL COMPANY MCP PRESETS CATALOG */}
          <div>
            <SectionLabel>Official Company Remote MCP Catalog (1-Click Connect Behind Neev ActionGate)</SectionLabel>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 8, marginTop: 6 }}>
              {officialPresets.map((preset) => {
                const alreadyAdded = upstreamServers.some((s) => s.id === preset.id || s.presetId === preset.id);
                return (
                  <div
                    key={preset.id}
                    className="neev-card-quiet"
                    style={{ padding: "11px 13px", display: "flex", flexDirection: "column", gap: 6 }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 13 }}>{preset.name}</div>
                        <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                          {preset.provider} · {preset.authSource} · {preset.defaultPolicy}
                        </div>
                      </div>
                      <button
                        className={`neev-btn ${alreadyAdded ? "" : "neev-btn-accent"}`}
                        style={{ padding: "3px 9px", fontSize: 11, flexShrink: 0 }}
                        disabled={busyId === preset.id}
                        onClick={() => handleConnectPreset(preset.id)}
                      >
                        {busyId === preset.id ? "Connecting…" : alreadyAdded ? "Reconnect" : "+ Connect"}
                      </button>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", lineHeight: 1.4 }}>{preset.description}</div>
                    <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", marginTop: "auto" }}>
                      {preset.docsNote}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: BUILT-IN CONNECTOR PACKS */}
      {subTab === "packs" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
            {props.mcp.packs.map((pack) => {
              const tone = pack.connected ? "emerald" : "turmeric";
              return (
                <div
                  key={pack.id}
                  className="neev-card-quiet"
                  style={{
                    padding: "12px 14px",
                    opacity: pack.enabled ? 1 : 0.58,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <StatusDot tone={tone} />
                        <span style={{ fontWeight: 800, fontSize: 13.5 }}>{pack.label}</span>
                      </div>
                      <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
                        {pack.toolCount} tools · {pack.connected ? "Connected" : "Needs Google Scope"}
                        {pack.lastPolledAt ? ` · checked ${formatAgo(pack.lastPolledAt)}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`neev-btn ${pack.enabled ? "neev-btn-accent" : ""}`}
                      style={{ padding: "3px 9px", fontSize: 11, flexShrink: 0 }}
                      onClick={() => handleTogglePack(pack.id, !pack.enabled)}
                    >
                      {pack.enabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {pack.products.map((prod) => (
                      <span
                        key={prod}
                        className="tabular"
                        style={{
                          fontSize: 10.5,
                          padding: "2px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border-subtle)",
                          background: "var(--surface-raised)",
                        }}
                      >
                        {prod}
                      </span>
                    ))}
                  </div>

                  <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-secondary)" }}>
                    <strong>Live:</strong> {pack.liveMode}
                  </div>

                  {pack.note && <div style={{ fontSize: 11, color: "var(--ink-muted)", lineHeight: 1.4 }}>{pack.note}</div>}

                  <div style={{ display: "flex", gap: 6, marginTop: "auto" }}>
                    <button
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)" }}
                      onClick={() =>
                        props.onDraftToChat(
                          `Use your ${pack.label} MCP tools to check my latest activity and summarize anything that needs my attention.`,
                        )
                      }
                    >
                      Test with Kiran ↳
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="neev-card-quiet" style={{ padding: "10px 14px" }}>
            <SectionLabel>Granted Google OAuth Scopes ({props.mcp.googleScopes.length})</SectionLabel>
            {props.mcp.googleScopes.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                No active Google OAuth scopes detected yet. Click <strong>Enable All Google</strong> above.
              </div>
            ) : (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {props.mcp.googleScopes.map((sc) => (
                  <span key={sc} className="tabular" style={{ fontSize: 10.5, color: "var(--ink-secondary)" }}>
                    {sc.replace("https://www.googleapis.com/auth/", "")}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: LIVE FEED & MCP RESOURCES */}
      {subTab === "live" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
            <SectionLabel>Live Subscribable MCP Resources (`resources/subscribe` → `notifications/resources/updated`)</SectionLabel>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
              {props.mcp.resources.map((r) => (
                <button
                  key={r.uri}
                  className={`neev-btn ${selectedResourceUri === r.uri ? "neev-btn-accent" : ""}`}
                  style={{ padding: "4px 9px", fontSize: 11.5 }}
                  onClick={() => handleInspectResource(r.uri)}
                  title={r.description}
                >
                  {r.uri}
                </button>
              ))}
            </div>
            {selectedResourceUri && (
              <div style={{ marginTop: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <span className="tabular" style={{ fontSize: 11, fontWeight: 700 }}>{selectedResourceUri}</span>
                  <button className="micro-action-btn" onClick={() => setSelectedResourceUri(null)}>
                    Close ✕
                  </button>
                </div>
                <pre
                  style={{
                    margin: 0,
                    padding: 10,
                    borderRadius: 6,
                    border: "1px solid var(--border-subtle)",
                    background: "var(--surface-raised)",
                    fontSize: 11,
                    maxHeight: 240,
                    overflow: "auto",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {loadingResource ? "Reading live MCP resource…" : (resourceText ?? "").slice(0, 6000)}
                </pre>
              </div>
            )}
          </div>

          <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
            <SectionLabel>Live Connector Event Stream ({props.liveEvents.length})</SectionLabel>
            {props.liveEvents.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--ink-muted)", padding: "8px 0" }}>
                Listening for real-time deltas from Gmail (`historyId`), Calendar, Drive (`changes.list`), and GitHub (`If-Modified-Since` 0-quota). New events appear here automatically and push live notifications to subscribed MCP agents.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 6 }}>
                {props.liveEvents.map((ev) => (
                  <div
                    key={ev.id}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span className="neev-badge tabular" style={{ fontSize: 10 }}>
                          {ev.source.toUpperCase()} · {ev.kind}
                        </span>
                        <span style={{ fontWeight: 700, fontSize: 12.5 }}>{ev.title}</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>{ev.summary}</div>
                    </div>
                    <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", flexShrink: 0 }}>
                      {formatAgo(ev.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: CONNECT EXTERNAL AGENTS */}
      {subTab === "config" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <SectionLabel>Option 1 — Streamable HTTP + Live SSE MCP (Recommended)</SectionLabel>
              <button className="neev-btn" style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => copySnippet("http", httpConfigJson)}>
                {copiedId === "http" ? "Copied ✓" : "Copy JSON"}
              </button>
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 8 }}>
              Exposes BOTH Neev’s native tools AND every connected Official Upstream MCP server behind Neev’s ActionGate.
            </div>
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 6,
                border: "1px solid var(--border-subtle)",
                background: "var(--surface-raised)",
                fontSize: 11.5,
                overflowX: "auto",
              }}
            >
              {httpConfigJson}
            </pre>
          </div>

          <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <SectionLabel>Option 2 — Local Stdio MCP Bridge (Claude Code · Codex · Antigravity · Cursor)</SectionLabel>
              <button className="neev-btn" style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => copySnippet("stdio", stdioConfigJson)}>
                {copiedId === "stdio" ? "Copied ✓" : "Copy JSON"}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 6,
                border: "1px solid var(--border-subtle)",
                background: "var(--surface-raised)",
                fontSize: 11.5,
                overflowX: "auto",
              }}
            >
              {stdioConfigJson}
            </pre>
          </div>

          <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
            <SectionLabel>Instant Push Webhook Endpoints (Cloud / Tailscale Funnel)</SectionLabel>
            <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-secondary)", lineHeight: 1.7 }}>
              <div>• GitHub Webhook: <code>POST {props.mcp.httpEndpoint.replace(/\/mcp$/, "")}/api/webhooks/github</code></div>
              <div>• Google Pub/Sub / Watch: <code>POST {props.mcp.httpEndpoint.replace(/\/mcp$/, "")}/api/webhooks/google</code></div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
