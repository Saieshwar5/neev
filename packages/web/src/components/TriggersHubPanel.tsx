import React, { useState } from "react";
import type {
  AutonomySnapshot,
  EventTriggerRule,
  McpStatusSnapshot,
  McpWatcherRule,
  TriggerActionMode,
  WebhookAuthMode,
  WebhookEndpointRule,
} from "@neev/core";
import { api } from "../api.ts";

export interface TriggersHubPanelProps {
  agentName: string;
  autonomy: AutonomySnapshot;
  mcp: McpStatusSnapshot;
  onFlash: (msg: string) => Promise<void> | void;
  onRefresh: () => void;
}

const STARTER_RECIPES: {
  id: string;
  label: string;
  name: string;
  source: string;
  eventKind: string;
  matchQuery: string;
  actionMode: TriggerActionMode;
  promptTemplate: string;
}[] = [
  {
    id: "gmail_draft",
    label: "📧 Gmail Draft & Ask",
    name: "Client Email Draft & Review",
    source: "gmail",
    eventKind: "gmail.message.received",
    matchQuery: "quote|invoice|partnership|proposal|support",
    actionMode: "draft_and_ask",
    promptTemplate:
      "Read the full Gmail thread for {{title}}, check our Memory & workspace docs for relevant context, create a crisp Gmail draft reply, and raise a `needs_me_raise` card (`kind: 'draft_review'`) with an `onApprove` callback so the founder can review/edit before sending.",
  },
  {
    id: "shopify_care",
    label: "🛍 Shopify Customer Care",
    source: "shopify",
    name: "Shopify Support Ticket Desk",
    eventKind: "orders/cancelled|refund|ticket",
    matchQuery: "refund|damaged|missing|delay|help|order",
    actionMode: "draft_and_ask",
    promptTemplate:
      "Inspect the Shopify customer issue in {{title}} / {{summary}}, check order & return policy context, draft a warm empathetic customer reply, and raise a `needs_me_raise` card (`kind: 'draft_review'` or `'money_approval'` if refund needed) so the founder can approve in 1 click.",
  },
  {
    id: "content_review",
    label: "📱 Social Post Review",
    name: "Post & Community Review Desk",
    source: "webhook",
    eventKind: "post.ready|review.posted",
    matchQuery: "",
    actionMode: "draft_and_ask",
    promptTemplate:
      "Inspect the incoming post/review ({{title}}), check brand tone in Memory, prepare polished copy or response, and raise a `needs_me_raise` card (`kind: 'content_review'`) with preview and `onApprove` callback.",
  },
  {
    id: "custom_ops",
    label: "🔗 Custom System Alert",
    name: "Custom App Ops Handler",
    source: "custom_app",
    eventKind: "",
    matchQuery: "error|failed|spike|alert",
    actionMode: "draft_and_ask",
    promptTemplate:
      "Analyze incoming custom system event {{title}} ({{payload}}), diagnose likely root cause, log findings, and raise a `needs_me_raise` card (`kind: 'alert_escalation'`) with recommended action if founder judgment is needed.",
  },
];

export function TriggersHubPanel(props: TriggersHubPanelProps) {
  const triggers = props.autonomy.triggers ?? [];
  const webhooks = props.autonomy.webhooks ?? [];
  const watchers = props.autonomy.mcpWatchers ?? [];
  const upstreamServers = props.mcp.upstreamServers ?? [];
  const defaultBaseUrl = props.autonomy.publicWebhookBaseUrl || window.location.origin;

  // Trigger creator state
  const [trigName, setTrigName] = useState("");
  const [trigSource, setTrigSource] = useState("gmail");
  const [trigCustomSource, setTrigCustomSource] = useState("");
  const [trigEventKind, setTrigEventKind] = useState("");
  const [trigKeywords, setTrigKeywords] = useState("");
  const [trigMode, setTrigMode] = useState<TriggerActionMode>("draft_and_ask");
  const [trigPrompt, setTrigPrompt] = useState("");
  const [trigBusy, setTrigBusy] = useState(false);

  // Inbound webhook creator state
  const [whName, setWhName] = useState("");
  const [whSource, setWhSource] = useState("shopify");
  const [whAuth, setWhAuth] = useState<WebhookAuthMode>("bearer");
  const [whBusy, setWhBusy] = useState(false);
  const [publicBaseDraft, setPublicBaseDraft] = useState(props.autonomy.publicWebhookBaseUrl ?? "");

  // MCP Watcher creator state
  const [mwName, setMwName] = useState("");
  const [mwServerId, setMwServerId] = useState(upstreamServers[0]?.id ?? "");
  const [mwToolName, setMwToolName] = useState("");
  const [mwSource, setMwSource] = useState("");
  const [mwInterval, setMwInterval] = useState(5);
  const [mwIdField, setMwIdField] = useState("id");
  const [mwTitleField, setMwTitleField] = useState("title");
  const [mwBusy, setMwBusy] = useState(false);

  const effectiveSource = trigSource === "custom" ? trigCustomSource.trim() || "custom_app" : trigSource;

  function applyRecipe(r: (typeof STARTER_RECIPES)[number]) {
    setTrigName(r.name);
    if (["gmail", "calendar", "github", "shopify", "stripe", "mcp", "webhook", "any"].includes(r.source)) {
      setTrigSource(r.source);
    } else {
      setTrigSource("custom");
      setTrigCustomSource(r.source);
    }
    setTrigEventKind(r.eventKind);
    setTrigKeywords(r.matchQuery);
    setTrigMode(r.actionMode);
    setTrigPrompt(r.promptTemplate);
  }

  async function handleCreateTrigger(e: React.FormEvent) {
    e.preventDefault();
    if (!trigName.trim() || !trigPrompt.trim() || trigBusy) return;
    setTrigBusy(true);
    try {
      await api.createTrigger({
        name: trigName.trim(),
        source: effectiveSource,
        ...(trigEventKind.trim() ? { eventKind: trigEventKind.trim() } : {}),
        matchQuery: trigKeywords.trim(),
        actionMode: trigMode,
        promptTemplate: trigPrompt.trim(),
        cooldownMinutes: 5,
        enabled: true,
      });
      setTrigName("");
      setTrigEventKind("");
      setTrigKeywords("");
      setTrigPrompt("");
      await props.onFlash(`Created trigger "${trigName.trim()}" on ${effectiveSource}.`);
    } finally {
      setTrigBusy(false);
    }
  }

  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!whName.trim() || whBusy) return;
    setWhBusy(true);
    try {
      const res = await api.createWebhook({
        name: whName.trim(),
        source: whSource.trim() || whName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        authMode: whAuth,
      });
      setWhName("");
      await props.onFlash(`Created webhook "${res.webhook.name}" → /api/webhooks/in/${res.webhook.id}`);
    } finally {
      setWhBusy(false);
    }
  }

  async function handleCreateWatcher(e: React.FormEvent) {
    e.preventDefault();
    if (!mwName.trim() || !mwServerId.trim() || !mwToolName.trim() || mwBusy) return;
    setMwBusy(true);
    try {
      await api.createMcpWatcher({
        name: mwName.trim(),
        serverId: mwServerId.trim(),
        toolName: mwToolName.trim(),
        source: mwSource.trim() || `mcp:${mwServerId.trim()}`,
        idField: mwIdField.trim() || "id",
        titleField: mwTitleField.trim() || "title",
        intervalMinutes: Math.max(1, mwInterval),
      });
      setMwName("");
      setMwToolName("");
      await props.onFlash(`Created $0 MCP watcher "${mwName.trim()}".`);
    } finally {
      setMwBusy(false);
    }
  }

  function copyText(text: string, label: string) {
    void navigator.clipboard?.writeText(text);
    void props.onFlash(`Copied ${label}.`);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* 1. VISUAL EVENT TRIGGER BUILDER + STARTER RECIPES */}
      <form className="os-card" style={{ display: "flex", flexDirection: "column", gap: 10 }} onSubmit={(e) => void handleCreateTrigger(e)}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 680 }}>Create an event trigger (IF event arrives → wake {props.agentName})</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
              React to Gmail, GitHub, Shopify, Stripe, any connected MCP watcher, or your own custom webhook.
            </div>
          </div>
        </div>

        {/* Starter Recipes */}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {STARTER_RECIPES.map((r) => (
            <button
              key={r.id}
              type="button"
              className="studio-pill"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={() => applyRecipe(r)}
            >
              {r.label}
            </button>
          ))}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
          <input
            className="neev-input"
            placeholder="Trigger name (e.g. Shopify Refund Desk)"
            value={trigName}
            onChange={(e) => setTrigName(e.target.value)}
          />
          <select
            className="neev-input"
            value={trigSource}
            onChange={(e) => setTrigSource(e.target.value)}
          >
            <option value="gmail">Source: Gmail</option>
            <option value="calendar">Source: Calendar</option>
            <option value="github">Source: GitHub</option>
            <option value="shopify">Source: Shopify</option>
            <option value="stripe">Source: Stripe</option>
            <option value="mcp">Source: Any Connected MCP</option>
            <option value="webhook">Source: Any Custom Webhook</option>
            <option value="any">Source: Any Event</option>
            <option value="custom">Source: Custom Tag…</option>
          </select>
          {trigSource === "custom" && (
            <input
              className="neev-input"
              placeholder="Custom source (e.g. custom_erp)"
              value={trigCustomSource}
              onChange={(e) => setTrigCustomSource(e.target.value)}
            />
          )}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
          <input
            className="neev-input"
            style={{ fontSize: 12 }}
            placeholder="Optional event kind (e.g. orders/cancelled|refund)"
            value={trigEventKind}
            onChange={(e) => setTrigEventKind(e.target.value)}
          />
          <input
            className="neev-input"
            style={{ fontSize: 12 }}
            placeholder="Keywords (pipe-separated, e.g. refund|damaged|urgent)"
            value={trigKeywords}
            onChange={(e) => setTrigKeywords(e.target.value)}
          />
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-muted)", textTransform: "uppercase" }}>Playbook:</span>
          {(
            [
              { id: "draft_and_ask", label: "✉️ Draft & Ask (Safe)" },
              { id: "auto_safe", label: "⚡ Auto-Safe" },
              { id: "notify_only", label: "🔔 Notify Only ($0)" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              className={`studio-pill ${trigMode === m.id ? "is-active" : ""}`}
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={() => setTrigMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        <textarea
          className="neev-input"
          rows={2}
          style={{ resize: "vertical", fontSize: 12.5 }}
          placeholder={`Instructions for ${props.agentName} when matched (supports {{title}}, {{summary}}, {{payload}} — automatically wrapped in <untrusted_data>)`}
          value={trigPrompt}
          onChange={(e) => setTrigPrompt(e.target.value)}
        />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            External event text is wrapped in <code>&lt;untrusted_data&gt;</code> against prompt injection.
          </span>
          <button type="submit" className="neev-btn neev-btn-accent" disabled={trigBusy || !trigName.trim() || !trigPrompt.trim()}>
            {trigBusy ? "Saving…" : "Create Trigger"}
          </button>
        </div>
      </form>

      {/* ACTIVE TRIGGERS LIST */}
      <section className="os-section">
        <h3 className="os-section-title">Event triggers ({triggers.length})</h3>
        {triggers.length === 0 ? (
          <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            No event triggers yet. Pick a starter recipe above or ask {props.agentName} in chat.
          </div>
        ) : (
          triggers.map((t: EventTriggerRule) => {
            const runs = t.recentRuns ?? [];
            return (
              <div key={t.id} className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13.5, fontWeight: 660 }}>{t.name}</span>
                      <span className="neev-badge" style={{ fontSize: 10.5 }}>{t.source}</span>
                      <span className="neev-badge" style={{ fontSize: 10.5 }}>
                        {t.actionMode === "notify_only" ? "🔔 $0 Notify" : t.actionMode === "auto_safe" ? "⚡ Auto-Safe" : "✉️ Draft & Ask"}
                      </span>
                      {t.eventKind && <span className="neev-badge" style={{ fontSize: 10.5 }}>{t.eventKind}</span>}
                      {t.fireCount > 0 && <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>{t.fireCount} fired</span>}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                      {t.matchQuery ? `Matches: "${t.matchQuery}"` : "Matches all events on source"}
                      {t.lastNote ? ` · ${t.lastNote}` : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="neev-btn"
                      style={{ padding: "4px 9px", fontSize: 11.5 }}
                      onClick={async () => {
                        const res = await api.testTrigger(t.id);
                        await props.onFlash(res.note || `Tested "${t.name}".`);
                      }}
                    >
                      Test
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={t.enabled}
                      className={`os-switch ${t.enabled ? "is-on" : ""}`}
                      onClick={async () => {
                        await api.updateTrigger(t.id, { enabled: !t.enabled });
                        props.onRefresh();
                      }}
                    >
                      <i />
                    </button>
                    <button
                      type="button"
                      className="neev-btn"
                      style={{ padding: "4px 8px", fontSize: 11.5, color: "var(--ink-muted)" }}
                      title="Delete trigger"
                      onClick={async () => {
                        await api.deleteTrigger(t.id);
                        await props.onFlash(`Deleted trigger "${t.name}".`);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {runs.length > 0 && (
                  <details style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    <summary style={{ cursor: "pointer" }}>Recent trigger runs ({runs.length})</summary>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                      {runs.slice(0, 5).map((r) => (
                        <div key={r.id} className="tabular" style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                          <span style={{ opacity: 0.7 }}>{new Date(r.ranAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                          <span className="neev-badge" style={{ fontSize: 10 }}>{r.outcome}</span>
                          <span>{r.note}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            );
          })
        )}
      </section>

      {/* 2. UNIVERSAL INBOUND WEBHOOKS (Shopify, Stripe, Custom User Systems) */}
      <section className="os-section">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          <h3 className="os-section-title" style={{ marginBottom: 0 }}>Universal inbound webhooks ({webhooks.length})</h3>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              className="neev-input"
              style={{ width: 220, padding: "4px 8px", fontSize: 11.5 }}
              placeholder="Optional tunnel URL (e.g. https://neev.ts.net)"
              value={publicBaseDraft}
              onChange={(e) => setPublicBaseDraft(e.target.value)}
            />
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={async () => {
                await api.updateConfig({ publicWebhookBaseUrl: publicBaseDraft.trim() });
                await props.onFlash("Saved webhook base URL.");
              }}
            >
              Save URL
            </button>
          </div>
        </div>

        <form className="os-card" style={{ display: "flex", gap: 7, flexWrap: "wrap", alignItems: "center" }} onSubmit={(e) => void handleCreateWebhook(e)}>
          <input
            className="neev-input"
            style={{ flex: 2, minWidth: 160, fontSize: 12 }}
            placeholder='Webhook name (e.g. "Shopify Store" or "My Order System")'
            value={whName}
            onChange={(e) => setWhName(e.target.value)}
          />
          <input
            className="neev-input"
            style={{ flex: 1, minWidth: 110, fontSize: 12 }}
            placeholder="Source tag (shopify)"
            value={whSource}
            onChange={(e) => setWhSource(e.target.value)}
          />
          <select
            className="neev-input"
            style={{ width: "auto", fontSize: 12, padding: "6px 9px" }}
            value={whAuth}
            onChange={(e) => setWhAuth(e.target.value as WebhookAuthMode)}
          >
            <option value="bearer">Auth: Bearer Secret</option>
            <option value="shopify_hmac">Auth: Shopify HMAC</option>
            <option value="stripe_hmac">Auth: Stripe HMAC</option>
            <option value="github_hmac">Auth: GitHub HMAC</option>
            <option value="none">Auth: Local Open</option>
          </select>
          <button type="submit" className="neev-btn neev-btn-accent" style={{ fontSize: 12 }} disabled={whBusy || !whName.trim()}>
            {whBusy ? "Creating…" : "+ Add Webhook"}
          </button>
        </form>

        {webhooks.map((w: WebhookEndpointRule) => {
          const endpointUrl = `${defaultBaseUrl}/api/webhooks/in/${w.id}`;
          const curlCmd =
            w.authMode === "bearer"
              ? `curl -X POST "${endpointUrl}" -H "Authorization: Bearer ${w.secret}" -H "Content-Type: application/json" -d '{"event":"order.issue","title":"Customer refund request","summary":"Order #402 arrived damaged"}'`
              : `curl -X POST "${endpointUrl}" -H "Content-Type: application/json" -d '{"event":"test","title":"Hello from ${w.source}"}'`;
          return (
            <div key={w.id} className="os-card" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13 }}>{w.name}</strong>
                    <span className="neev-badge" style={{ fontSize: 10.5 }}>{w.source}</span>
                    <span className="neev-badge" style={{ fontSize: 10.5 }}>{w.authMode}</span>
                    <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>{w.hitCount} hits</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                    <code>POST {endpointUrl}</code>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button type="button" className="neev-btn" style={{ padding: "4px 8px", fontSize: 11.5 }} onClick={() => copyText(endpointUrl, "URL")}>
                    Copy URL
                  </button>
                  <button type="button" className="neev-btn" style={{ padding: "4px 8px", fontSize: 11.5 }} onClick={() => copyText(curlCmd, "curl command")}>
                    Copy curl
                  </button>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 8px", fontSize: 11.5 }}
                    onClick={async () => {
                      await api.testWebhook(w.id);
                      await props.onFlash(`Sent test webhook event through "${w.name}".`);
                    }}
                  >
                    Send Test
                  </button>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 8px", fontSize: 11.5, color: "var(--ink-muted)" }}
                    onClick={async () => {
                      await api.deleteWebhook(w.id);
                      await props.onFlash(`Deleted webhook "${w.name}".`);
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </section>

      {/* 3. $0 MCP DELTA WATCHERS */}
      <section className="os-section">
        <h3 className="os-section-title">$0 MCP delta watchers ({watchers.length})</h3>
        <form className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }} onSubmit={(e) => void handleCreateWatcher(e)}>
          <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            Poll any connected MCP read-only tool on a timer (zero LLM tokens!) — emits trigger events ONLY when brand-new item IDs appear.
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 7 }}>
            <input
              className="neev-input"
              style={{ fontSize: 12 }}
              placeholder="Watcher name (Shopify Tickets)"
              value={mwName}
              onChange={(e) => setMwName(e.target.value)}
            />
            {upstreamServers.length > 0 ? (
              <select className="neev-input" style={{ fontSize: 12 }} value={mwServerId} onChange={(e) => setMwServerId(e.target.value)}>
                <option value="">Select MCP server…</option>
                {upstreamServers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.id})</option>
                ))}
              </select>
            ) : (
              <input
                className="neev-input"
                style={{ fontSize: 12 }}
                placeholder="MCP server ID (e.g. shopify)"
                value={mwServerId}
                onChange={(e) => setMwServerId(e.target.value)}
              />
            )}
            <input
              className="neev-input"
              style={{ fontSize: 12 }}
              placeholder="Read tool (e.g. list_orders)"
              value={mwToolName}
              onChange={(e) => setMwToolName(e.target.value)}
            />
            <input
              className="neev-input"
              style={{ fontSize: 12 }}
              placeholder="Source tag (e.g. shopify)"
              value={mwSource}
              onChange={(e) => setMwSource(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 11.5 }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <span style={{ color: "var(--ink-muted)" }}>Every</span>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  className="neev-input"
                  style={{ width: 58, padding: "3px 6px", fontSize: 12 }}
                  value={mwInterval}
                  onChange={(e) => setMwInterval(Math.max(1, Number(e.target.value) || 5))}
                />
                <span style={{ color: "var(--ink-muted)" }}>min</span>
              </label>
              <input
                className="neev-input"
                style={{ width: 88, padding: "3px 7px", fontSize: 11.5 }}
                placeholder="ID field"
                value={mwIdField}
                onChange={(e) => setMwIdField(e.target.value)}
                title="JSON field for item ID"
              />
              <input
                className="neev-input"
                style={{ width: 96, padding: "3px 7px", fontSize: 11.5 }}
                placeholder="Title field"
                value={mwTitleField}
                onChange={(e) => setMwTitleField(e.target.value)}
                title="JSON field for item title"
              />
            </div>
            <button type="submit" className="neev-btn neev-btn-accent" style={{ fontSize: 12 }} disabled={mwBusy || !mwName.trim() || !mwServerId.trim() || !mwToolName.trim()}>
              {mwBusy ? "Adding…" : "+ Add Watcher"}
            </button>
          </div>
        </form>

        {watchers.map((mw: McpWatcherRule) => (
          <div key={mw.id} className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13 }}>{mw.name}</strong>
                <span className="neev-badge" style={{ fontSize: 10.5 }}>{mw.serverId}.{mw.toolName}</span>
                <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>every {mw.intervalMinutes}m</span>
                <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>{mw.seenIdsCount ?? 0} tracked</span>
              </div>
              {mw.lastError && <div style={{ fontSize: 11.5, color: "var(--pigment-crimson)", marginTop: 2 }}>{mw.lastError}</div>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="neev-btn"
                style={{ padding: "4px 9px", fontSize: 11.5 }}
                onClick={async () => {
                  const res = await api.pollMcpWatcher(mw.id);
                  await props.onFlash(
                    res.ok
                      ? res.seededBaseline
                        ? `Seeded baseline (${res.scanned} items) for "${mw.name}".`
                        : `Polled "${mw.name}": ${res.emitted.length} new item(s) emitted.`
                      : res.error || "Poll failed.",
                  );
                }}
              >
                Poll now
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={mw.enabled}
                className={`os-switch ${mw.enabled ? "is-on" : ""}`}
                onClick={async () => {
                  await api.updateMcpWatcher(mw.id, { enabled: !mw.enabled });
                  props.onRefresh();
                }}
              >
                <i />
              </button>
              <button
                type="button"
                className="neev-btn"
                style={{ padding: "4px 8px", fontSize: 11.5, color: "var(--ink-muted)" }}
                onClick={async () => {
                  await api.deleteMcpWatcher(mw.id);
                  await props.onFlash(`Deleted MCP watcher "${mw.name}".`);
                }}
              >
                ✕
              </button>
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
