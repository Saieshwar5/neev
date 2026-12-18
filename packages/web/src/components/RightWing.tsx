import React, { useState } from "react";
import type {
  AgentIdentity,
  AsyncJob,
  BrowserAgentAction,
  ConnectorStatus,
  DailySpendSummary,
  DeliverableItem,
  NeevConfig,
  NodeDescriptor,
  RightWingContext,
  RunnerHealth,
  ShellExecResult,
  TaskItem,
  VisualPin,
} from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, type BrowserStatusPayload, type CustomAppManifestPayload } from "../api.ts";
import { AppsPlatformView } from "./apps/AppsPlatformView.tsx";
import { StudioApp } from "./apps/StudioApp.tsx";
import { WebBrowserApp } from "./apps/WebBrowserApp.tsx";
import type { LeftShutterTab } from "./LeftShutter.tsx";
import type { LayoutMode } from "./RightShutter.tsx";

export type RightAppId = "home" | "browser" | "studio" | "apps";

interface Props {
  activeApp: RightAppId;
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  tasks: TaskItem[];
  deliverables: DeliverableItem[];
  customApps: CustomAppManifestPayload[];
  jobs: AsyncJob[];
  toolCount: number;
  memoryCount: number;
  connectors: ConnectorStatus[];
  browser: BrowserStatusPayload;
  lastBrowserAction: BrowserAgentAction | null;
  pendingBrowserUrl: { id: number; url: string } | null;
  pendingStudioFile: { id: number; path: string } | null;
  spend: DailySpendSummary;
  node: NodeDescriptor;
  neevHome: string;
  safeMode: boolean;
  layout: LayoutMode;
  onLayoutChange: (m: LayoutMode) => void;
  onSelectApp: (app: RightAppId) => void;
  onOpenLeftShutter: (tab: LeftShutterTab) => void;
  onOpenInBrowser: (url: string) => void;
  onOpenInStudio: (path: string) => void;
  onStudioContextChange: (studio: RightWingContext["studio"], pins?: VisualPin[]) => void;
  onWebPinsChange: (pins: VisualPin[]) => void;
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

  if (props.activeApp === "browser") {
    return (
      <WebBrowserApp
        browser={props.browser}
        pendingUrl={props.pendingBrowserUrl}
        lastAgentAction={props.lastBrowserAction}
        onSyncPins={props.onWebPinsChange}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  if (props.activeApp === "studio") {
    return (
      <StudioApp
        neevHome={props.neevHome}
        deliverableCount={props.deliverables.length}
        initialFilePath={props.pendingStudioFile}
        onStudioContextChange={props.onStudioContextChange}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  if (props.activeApp === "apps") {
    return (
      <AppsPlatformView
        apps={props.customApps}
        theme={props.config.theme}
        neevHome={props.neevHome}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  // HOME — Founder Courtyard
  const readyRunners = props.runners.filter((r) => r.installed && r.authenticated).length;

  return (
    <div className="right-viewport">
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>
            Founder Courtyard · {props.toolCount} MCP Tools · {props.customApps.length} Custom Apps · {props.memoryCount} Memories
          </SectionLabel>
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
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <SectionLabel>Real Web Apps (Shared Browser) &amp; Agent Config</SectionLabel>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)" }}
              onClick={() => props.onOpenLeftShutter("runners")}
            >
              Brain ({props.config.activeRunner.toUpperCase()}) ▾
            </button>
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)" }}
              onClick={() => props.onOpenLeftShutter("mcp")}
            >
              MCP Gateway ({props.toolCount} tools) ▾
            </button>
          </div>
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <SectionLabel>Deliverables Shelf ({props.deliverables.length} files in ~/neev/files/)</SectionLabel>
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)" }}
              onClick={() => props.onSelectApp("studio")}
            >
              Open Studio →
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {props.deliverables.slice(0, 6).map((d) => (
              <button
                key={d.id}
                type="button"
                className="tabular"
                onClick={() => {
                  const filesPrefix = `${props.neevHome}/files/`;
                  const rel = d.path.startsWith(filesPrefix) ? d.path.slice(filesPrefix.length) : d.path || d.name;
                  props.onOpenInStudio(rel);
                }}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: 11.5,
                  padding: "6px 9px",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 3,
                  cursor: "pointer",
                  color: "var(--ink-primary)",
                  textAlign: "left",
                }}
              >
                <span><b>{d.name}</b> — {d.summary}</span>
                <span style={{ color: "var(--ink-muted)" }}>{d.sizeBytes} B · STUDIO ↗</span>
              </button>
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
