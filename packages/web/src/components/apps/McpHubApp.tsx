import React, { useState } from "react";
import type { ConnectorPackId, LiveConnectorEvent, McpStatusSnapshot } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  mcp: McpStatusSnapshot;
  liveEvents: LiveConnectorEvent[];
  toolCount: number;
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
  const [subTab, setSubTab] = useState<"packs" | "live" | "config">("packs");
  const [polling, setPolling] = useState(false);
  const [expandingAuth, setExpandingAuth] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedResourceUri, setSelectedResourceUri] = useState<string | null>(null);
  const [resourceText, setResourceText] = useState<string | null>(null);
  const [loadingResource, setLoadingResource] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const missingGoogleScopes = props.mcp.packs.some(
    (p) => p.provider === "google" && !p.scopeGranted,
  );

  async function handleExpandGoogle() {
    setExpandingAuth(true);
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
    <div className="right-viewport">
      {/* HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Neev MCP Server v2 · Live Subscriptions · Action-Gated</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>MCP Connectors</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={props.mcp.liveEngineRunning ? "emerald" : "turmeric"} />
              {props.mcp.liveEngineRunning ? "Live Delta Active" : "Paused"} · {props.toolCount} Tools
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            className={`neev-btn ${missingGoogleScopes ? "neev-btn-accent" : ""}`}
            disabled={expandingAuth}
            onClick={handleExpandGoogle}
          >
            {expandingAuth
              ? "Opening Google…"
              : missingGoogleScopes
                ? "Enable All Google Products"
                : "Re-Authorize Google Suite"}
          </button>
          <button className="neev-btn" disabled={polling} onClick={handlePollNow}>
            {polling ? "Checking…" : "Poll Live Now"}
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
                Open Google Sign-In Page ↗
              </a>
              <button
                type="button"
                className="neev-btn"
                onClick={() => copySnippet("oauth", authUrl)}
              >
                {copiedId === "oauth" ? "Copied ✓" : "Copy OAuth Link"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* SUB-TABS */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div className="segmented">
          <button className={subTab === "packs" ? "active" : ""} onClick={() => setSubTab("packs")}>
            Packs ({props.mcp.packs.length})
          </button>
          <button className={subTab === "live" ? "active" : ""} onClick={() => setSubTab("live")}>
            Live Feed ({props.liveEvents.length})
          </button>
          <button className={subTab === "config" ? "active" : ""} onClick={() => setSubTab("config")}>
            Connect MCP
          </button>
        </div>
        <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
          {props.mcp.httpEndpoint} · {props.mcp.activeHttpSubscribers} live MCP subscriber(s)
        </span>
      </div>

      {/* TAB 1: CONNECTOR PACKS */}
      {subTab === "packs" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 10 }}>
            {props.mcp.packs.map((pack) => {
              const tone = pack.connected ? "emerald" : pack.scopeGranted ? "turmeric" : "turmeric";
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
                        {pack.toolCount} MCP tools · {pack.connected ? "Connected" : "Needs Google Scope"}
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

                  {pack.note && (
                    <div style={{ fontSize: 11, color: "var(--ink-muted)", lineHeight: 1.4 }}>{pack.note}</div>
                  )}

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

          {/* Granted Google OAuth Scopes Summary */}
          <div className="neev-card-quiet" style={{ padding: "10px 14px" }}>
            <SectionLabel>Granted Google OAuth Scopes ({props.mcp.googleScopes.length})</SectionLabel>
            {props.mcp.googleScopes.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                No active Google OAuth scopes detected yet. Click <strong>Enable All Google Products</strong> above.
              </div>
            ) : (
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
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

      {/* TAB 2: LIVE FEED & MCP RESOURCES */}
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

      {/* TAB 3: CONNECT EXTERNAL AGENTS (MCP CONFIG) */}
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
              Supports <code>POST /mcp</code> (JSON-RPC 2.0) and <code>GET /mcp</code> (live SSE push for <code>notifications/resources/updated</code>). All write/send tools remain protected by Neev’s Action Gate.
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
            <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 8 }}>
              Bridges stdin/stdout to <code>neevd</code> and forwards real-time resource update notifications directly to stdout.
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
            <SectionLabel>Instant Push Webhook Endpoints (Optional Cloud / Tailscale Funnel)</SectionLabel>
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
