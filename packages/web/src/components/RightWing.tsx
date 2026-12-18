import React, { useState } from "react";
import type {
  AgentIdentity,
  AsyncJob,
  CalendarData,
  ConnectorStatus,
  DailySpendSummary,
  DeliverableItem,
  GitHubData,
  LiveConnectorEvent,
  MailData,
  McpStatusSnapshot,
  NeevConfig,
  NodeDescriptor,
  RunnerHealth,
  RunnerId,
  ShellExecResult,
  TaskItem,
} from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, type BrowserStatusPayload } from "../api.ts";
import { McpHubApp } from "./apps/McpHubApp.tsx";
import { WebBrowserApp } from "./apps/WebBrowserApp.tsx";
import type { LayoutMode } from "./RightShutter.tsx";

export type RightAppId = "home" | "browser" | "apps" | "mcp" | "runners";

interface Props {
  activeApp: RightAppId;
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  tasks: TaskItem[];
  deliverables: DeliverableItem[];
  jobs: AsyncJob[];
  toolCount: number;
  memoryCount: number;
  connectors: ConnectorStatus[];
  mcp: McpStatusSnapshot;
  liveEvents: LiveConnectorEvent[];
  browser: BrowserStatusPayload;
  pendingBrowserUrl: { id: number; url: string } | null;
  spend: DailySpendSummary;
  node: NodeDescriptor;
  neevHome: string;
  safeMode: boolean;
  layout: LayoutMode;
  onLayoutChange: (m: LayoutMode) => void;
  onSelectApp: (app: RightAppId) => void;
  onOpenInBrowser: (url: string) => void;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

export function RightWing(props: Props) {
  const [sandboxCmd, setSandboxCmd] = useState("pwd && uname -s && echo 'isolated in bwrap'");
  const [sandboxOut, setSandboxOut] = useState<ShellExecResult | null>(null);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");

  async function runSandboxTest() {
    setSandboxBusy(true);
    try {
      const res = await api.testSandbox(sandboxCmd);
      setSandboxOut(res);
    } finally {
      setSandboxBusy(false);
    }
  }

  async function activateRunner(id: RunnerId, model?: string) {
    const r = props.runners.find((x) => x.id === id);
    await api.updateConfig({
      activeRunner: id,
      activeModel: model ?? r?.models[0]?.id ?? "",
    });
    props.onRefresh();
  }

  if (props.activeApp === "mcp") {
    return (
      <McpHubApp
        mcp={props.mcp}
        liveEvents={props.liveEvents}
        toolCount={props.toolCount}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  if (props.activeApp === "runners") {
    return (
      <div className="right-viewport">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <SectionLabel>Hybrid BYOS + API Matrix</SectionLabel>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Runners & Model Adapters</h2>
          </div>
          <button className="neev-btn" onClick={async () => { await api.runDoctor(); props.onRefresh(); }}>
            Re-Run Doctor
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {props.runners.map((r) => {
            const isActive = props.config.activeRunner === r.id;
            return (
              <div
                key={r.id}
                className="neev-card-quiet"
                style={{
                  padding: 14,
                  borderColor: isActive ? "var(--agent-accent)" : undefined,
                  borderLeftWidth: isActive ? 3 : 1,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <StatusDot tone={!r.installed ? "muted" : r.authenticated ? "emerald" : "turmeric"} />
                    <span style={{ fontWeight: 800, fontSize: 14 }}>{r.label}</span>
                    <span className="neev-badge tabular">{r.billingKind.toUpperCase()}</span>
                    {r.version && <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>{r.version}</span>}
                  </div>
                  <button
                    className={`neev-btn ${isActive ? "neev-btn-accent" : ""}`}
                    onClick={() => activateRunner(r.id)}
                  >
                    {isActive ? "Active Runner" : `Activate ${r.id}`}
                  </button>
                </div>

                <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 6 }}>
                  Path: {r.binaryPath ?? "not installed"} · Probe: {r.latencyMs ?? 0}ms
                  {r.error ? ` · ${r.error}` : ""}
                </div>

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                  {r.models.slice(0, 10).map((m) => {
                    const selected = isActive && props.config.activeModel === m.id;
                    return (
                      <button
                        key={m.id}
                        className={`neev-btn ${selected ? "neev-btn-accent" : "neev-btn-ghost"}`}
                        style={{ padding: "4px 8px", fontSize: 11 }}
                        onClick={() => activateRunner(r.id, m.id)}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (props.activeApp === "browser") {
    return (
      <WebBrowserApp
        browser={props.browser}
        pendingUrl={props.pendingBrowserUrl}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  if (props.activeApp === "apps") {
    return (
      <div className="right-viewport">
        <div>
          <SectionLabel>Bespoke Living Software Platform · Built by Kiran for Your Company</SectionLabel>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Custom Company Apps &amp; Deliverables</h2>
        </div>
        <div className="neev-card-quiet" style={{ padding: 16, lineHeight: 1.6, fontSize: 13 }}>
          Instead of cloning commodity SaaS tools (use the <b>Real Shared Browser (`WEB`)</b> for Gmail, Calendar, Drive,
          GitHub, Notion &amp; Figma), <b>APPS</b> is dedicated to bespoke software that doesn’t exist off-the-shelf —
          custom unit-economics calculators, manufacturing/inventory trackers, hiring scorecards, and interactive
          deliverable viewers stored in <code className="tabular">{props.neevHome}/apps/</code>.
        </div>
      </div>
    );
  }

  // HOME — Founder Courtyard
  const readyRunners = props.runners.filter((r) => r.installed && r.authenticated).length;

  return (
    <div className="right-viewport">
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Founder Courtyard · Neev v0.1 (Native Apps Live · {props.toolCount} Tools · {props.memoryCount} Memories)</SectionLabel>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, letterSpacing: "-0.02em" }}>
            {props.identity.name} is ready.
          </h1>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            className="neev-btn"
            onClick={() => props.onLayoutChange(props.layout === "max-right" ? "split" : "max-right")}
          >
            {props.layout === "max-right" ? "◧ Restore Split" : "⤢ Maximize Right"}
          </button>
          <button
            className={`neev-btn ${props.config.autonomousPaused ? "neev-btn-danger" : ""}`}
            onClick={async () => {
              await api.setKillSwitch(!props.config.autonomousPaused);
              props.onRefresh();
            }}
          >
            {props.config.autonomousPaused ? "● Autonomous Paused" : "Red Button"}
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <SectionLabel>Active Brain</SectionLabel>
          <div style={{ fontWeight: 800, fontSize: 15 }}>{props.config.activeRunner.toUpperCase()}</div>
          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
            {props.config.activeModel || "default"}
          </div>
        </div>

        <div className="kpi-card">
          <SectionLabel>Ready Runners</SectionLabel>
          <div className="tabular" style={{ fontWeight: 800, fontSize: 18 }}>
            {readyRunners} / {props.runners.length}
          </div>
          <div style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
            BYOS CLIs + OpenRouter + Replay
          </div>
        </div>

        <div className="kpi-card">
          <SectionLabel>Hybrid Spend Today</SectionLabel>
          <div className="tabular" style={{ fontWeight: 800, fontSize: 15 }}>
            {props.spend.cliTurns} CLI ($0) · {props.spend.apiTurns} API
          </div>
          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
            ${props.spend.apiSpendUsd.toFixed(4)} / ${props.spend.dailyCapUsd.toFixed(2)} cap
          </div>
        </div>

        <div className="kpi-card">
          <SectionLabel>Local Capability Node</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 800, fontSize: 14 }}>
            <StatusDot tone="emerald" />
            <span>In-Process</span>
          </div>
          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
            {props.node.capabilities.join(" · ")}
          </div>
        </div>
      </div>

      <div className="neev-card-quiet" style={{ padding: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <SectionLabel>Real Web Apps (Shared Browser) &amp; MCP Gateway</SectionLabel>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)" }}
            onClick={() => props.onSelectApp("mcp")}
          >
            MCP Gateway ({props.toolCount} tools) →
          </button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
          {[
            { id: "gmail", label: "Gmail", url: "https://mail.google.com" },
            { id: "calendar", label: "Calendar", url: "https://calendar.google.com" },
            { id: "drive", label: "Google Drive", url: "https://drive.google.com" },
            { id: "github", label: "GitHub", url: "https://github.com" },
          ].map((item) => {
            const conn = props.connectors.find((c) => c.id === item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => props.onOpenInBrowser(item.url)}
                style={{
                  textAlign: "left",
                  padding: "9px 11px",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 3,
                  cursor: "pointer",
                  color: "var(--ink-primary)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontWeight: 800, fontSize: 12.5 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <StatusDot tone={conn ? (conn.connected ? "emerald" : "turmeric") : "emerald"} />
                    {item.label}
                  </span>
                  <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>WEB ↗</span>
                </div>
                <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 4 }}>
                  {conn ? (conn.connected ? `MCP: ${conn.account ?? "Live"}` : "Open real web app") : "Open in Shared Browser"}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="neev-card-quiet" style={{ padding: 14 }}>
        <SectionLabel>Company Tasks Ledger ({props.tasks.filter((t) => t.status !== "done").length} open)</SectionLabel>
        <form
          style={{ display: "flex", gap: 8, marginBottom: 10 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newTaskTitle.trim()) return;
            await api.createTask(newTaskTitle.trim(), "medium");
            setNewTaskTitle("");
            props.onRefresh();
          }}
        >
          <input
            className="neev-input"
            placeholder="Add a company task (or ask Kiran in CHAT)…"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
          />
          <button type="submit" className="neev-btn neev-btn-accent" disabled={!newTaskTitle.trim()}>
            Add Task
          </button>
        </form>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {props.tasks.slice(0, 8).map((t) => (
            <div
              key={t.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "6px 8px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <button
                type="button"
                style={{
                  border: "none",
                  background: "transparent",
                  color: t.status === "done" ? "var(--ink-muted)" : "var(--ink-primary)",
                  textDecoration: t.status === "done" ? "line-through" : "none",
                  fontFamily: "var(--font-sans)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: "pointer",
                  textAlign: "left",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
                onClick={async () => {
                  const next = t.status === "done" ? "open" : "done";
                  await api.updateTask(t.id, { status: next });
                  props.onRefresh();
                }}
              >
                <span>{t.status === "done" ? "☑" : "☐"}</span>
                <span>{t.title}</span>
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>{t.priority}</span>
                <button
                  type="button"
                  className="micro-action-btn"
                  onClick={async () => {
                    await api.deleteTask(t.id);
                    props.onRefresh();
                  }}
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
          {props.tasks.length === 0 && (
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              No tasks yet — add one above or ask Kiran to create tasks for your week.
            </div>
          )}
        </div>
      </div>

      {props.deliverables.length > 0 && (
        <div className="neev-card-quiet" style={{ padding: 14 }}>
          <SectionLabel>Deliverables Shelf ({props.deliverables.length} files in ~/neev/files/)</SectionLabel>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {props.deliverables.slice(0, 6).map((d) => (
              <div
                key={d.id}
                className="tabular"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 11.5,
                  padding: "5px 8px",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 3,
                }}
              >
                <span><b>{d.name}</b> — {d.summary}</span>
                <span style={{ color: "var(--ink-muted)" }}>{d.sizeBytes} B</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="neev-card-quiet" style={{ padding: 14 }}>
        <SectionLabel>bwrap Command Sandbox Live Verification</SectionLabel>
        <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
          <input
            className="neev-input tabular"
            value={sandboxCmd}
            onChange={(e) => setSandboxCmd(e.target.value)}
          />
          <button className="neev-btn neev-btn-accent" disabled={sandboxBusy} onClick={runSandboxTest}>
            {sandboxBusy ? "Running…" : "Run in bwrap"}
          </button>
        </div>
        {sandboxOut && (
          <div className="raw-drawer" style={{ marginTop: 0 }}>
            <div>
              <b>{sandboxOut.ok ? "OK" : "FAILED"}</b> · sandboxed={String(sandboxOut.sandboxed)} · {sandboxOut.durationMs}ms
            </div>
            {sandboxOut.stdout && <div style={{ marginTop: 4 }}>{sandboxOut.stdout}</div>}
            {sandboxOut.stderr && <div style={{ marginTop: 4, color: "var(--pigment-vermilion)" }}>{sandboxOut.stderr}</div>}
          </div>
        )}
      </div>

      <div className="neev-card-quiet" style={{ padding: 14 }}>
        <SectionLabel>Workspace Root & Bootstrapped Truth Files</SectionLabel>
        <div className="tabular" style={{ fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.7 }}>
          <div><b>Home:</b> {props.neevHome}</div>
          <div><b>SQLite WAL:</b> {props.neevHome}/index.sqlite (FTS5 + Auto-Topics + Spend Ledger)</div>
          <div><b>Markdown Truth:</b> IDENTITY.md · PROFILE.md · COMPANY.md · DECISIONS.md · MEMORY.md · knowhow/</div>
          <div><b>Tailscale Remote:</b> Run <code>tailscale serve --bg 4747</code> for encrypted remote HTTPS access.</div>
        </div>
      </div>
    </div>
  );
}
