import React, { useState } from "react";
import type {
  AgentIdentity,
  AsyncJob,
  AutonomySnapshot,
  ConnectorStatus,
  DailySpendSummary,
  DeliverableItem,
  HomePanel,
  HomePanelKind,
  LiveConnectorEvent,
  NeedsMeItem,
  NeevConfig,
  NodeDescriptor,
  RunnerHealth,
  TaskItem,
  TimelineEvent,
} from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, type CustomAppManifestPayload } from "../../api.ts";
import type { LeftShutterTab } from "../LeftShutter.tsx";
import { MarkdownView } from "../MarkdownView.tsx";
import type { LayoutMode } from "../RightShutter.tsx";
import type { RightAppId } from "../RightWing.tsx";

interface Props {
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  tasks: TaskItem[];
  deliverables: DeliverableItem[];
  customApps: CustomAppManifestPayload[];
  jobs: AsyncJob[];
  activityEvents: TimelineEvent[];
  liveEvents: LiveConnectorEvent[];
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
  homePanels: HomePanel[];
  needsMe: NeedsMeItem[];
  autonomy: AutonomySnapshot;
  lastUpdatedPanelId: string | null;
  toolCount: number;
  memoryCount: number;
  connectors: ConnectorStatus[];
  spend: DailySpendSummary;
  node: NodeDescriptor;
  neevHome: string;
  layout: LayoutMode;
  onLayoutChange: (m: LayoutMode) => void;
  onSelectApp: (app: RightAppId) => void;
  onOpenLeftShutter: (tab: LeftShutterTab) => void;
  onOpenNeedsMe: () => void;
  onOpenInBrowser: (url: string) => void;
  onOpenInStudio: (path: string) => void;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

const PANEL_TEMPLATES: {
  kind: HomePanelKind;
  label: string;
  desc: string;
  icon: string;
  starter: { title: string; subtitle: string; size: 1 | 2; data: Record<string, unknown> };
}[] = [
  {
    kind: "metric_strip",
    label: "KPI Pulse",
    desc: "2–4 live tabular numbers",
    icon: "◈",
    starter: {
      title: "Business Metrics",
      subtitle: "Ask Kiran to update live",
      size: 1,
      data: {
        metrics: [
          { label: "Target Margin", value: "30%", delta: "Q4 goal", tone: "emerald" },
          { label: "Active Quotes", value: "3", delta: "In review", tone: "terracotta" },
        ],
      },
    },
  },
  {
    kind: "table",
    label: "Tracker Table",
    desc: "Quotes, PRs, hiring, leads",
    icon: "▤",
    starter: {
      title: "Project Tracker",
      subtitle: "Rows updated live by Kiran",
      size: 2,
      data: {
        columns: ["Item", "Owner", "Status", "Target"],
        rows: [
          ["Supplier RFQ #1", "Kiran", "Waiting reply", "₹385/unit"],
          ["Storefront Launch", "Founder", "In Progress", "Friday"],
        ],
      },
    },
  },
  {
    kind: "progress",
    label: "Milestone Bars",
    desc: "Goal & sprint progress",
    icon: "▰",
    starter: {
      title: "Sprint Milestones",
      subtitle: "Click +10% or let Kiran advance",
      size: 1,
      data: {
        tracks: [
          { label: "Product Spec & CAD", pct: 70, tone: "emerald" },
          { label: "Packaging & Suppliers", pct: 45, tone: "terracotta" },
          { label: "Launch Campaign", pct: 25, tone: "turmeric" },
        ],
      },
    },
  },
  {
    kind: "checklist",
    label: "Checklist",
    desc: "Shared interactive items",
    icon: "☑",
    starter: {
      title: "Launch Checklist",
      subtitle: "Toggle items live",
      size: 1,
      data: {
        items: [
          { text: "Verify vendor pricing in STUDIO", done: false },
          { text: "Run Unit Economics check in APPS", done: true },
        ],
      },
    },
  },
  {
    kind: "note_brief",
    label: "Living Brief",
    desc: "Markdown digest / watchlist",
    icon: "✎",
    starter: {
      title: "Morning Founder Brief",
      subtitle: "Living Markdown brief",
      size: 1,
      data: {
        markdown:
          "**Focus Today:**\n- Review open vendor agreements in `STUDIO`\n- Keep an eye on `Needs Me` in the Far-Left Sidebar for autonomous approvals",
      },
    },
  },
  {
    kind: "live_feed",
    label: "Activity Feed",
    desc: "Jobs, triggers & Undo",
    icon: "⚡",
    starter: {
      title: "Live Autonomous Activity",
      subtitle: "Background jobs, schedules & MCP triggers",
      size: 1,
      data: { mode: "system_activity" },
    },
  },
  {
    kind: "launcher",
    label: "Quick Launch",
    desc: "WEB apps & STUDIO shelf",
    icon: "↗",
    starter: {
      title: "Real Web Apps & Deliverables",
      subtitle: "1-click launch into WEB & STUDIO",
      size: 1,
      data: { mode: "system_launcher" },
    },
  },
  {
    kind: "micro_app",
    label: "Pinned APP",
    desc: "Link a custom APPS tool",
    icon: "⊞",
    starter: {
      title: "Pinned Custom App",
      subtitle: "Jump straight into APPS",
      size: 1,
      data: { appId: "unit-economics" },
    },
  },
];

function toneColor(tone?: string): string {
  if (tone === "emerald") return "var(--status-emerald)";
  if (tone === "vermilion") return "var(--pigment-vermilion)";
  if (tone === "turmeric") return "var(--pigment-turmeric)";
  if (tone === "ink") return "var(--ink-primary)";
  return "var(--agent-accent)";
}

function formatAge(ms: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

export function HomeBoard(props: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [editingBriefId, setEditingBriefId] = useState<string | null>(null);
  const [briefDraft, setBriefDraft] = useState("");
  const [undoneIds, setUndoneIds] = useState<Set<string>>(() => new Set());

  const readyRunners = props.runners.filter((r) => r.installed && r.authenticated).length;
  const runningJobs = props.jobs.filter((j) => j.status === "running" || j.status === "queued");
  const activeSchedules = props.autonomy.schedules.filter((s) => s.enabled).length;
  const activeTriggers = props.autonomy.triggers.filter((t) => t.enabled).length;

  async function handleAddTemplate(tpl: (typeof PANEL_TEMPLATES)[number]) {
    await api.panelsCreate({
      kind: tpl.kind,
      title: tpl.starter.title,
      subtitle: tpl.starter.subtitle,
      size: tpl.starter.size,
      data: tpl.starter.data,
    });
    setDrawerOpen(false);
    props.onRefresh();
  }

  async function handleMove(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= props.homePanels.length) return;
    const ids = props.homePanels.map((p) => p.id);
    const tmp = ids[idx]!;
    ids[idx] = ids[target]!;
    ids[target] = tmp;
    await api.panelsReorder(ids);
    props.onRefresh();
  }

  function renderPanelBody(panel: HomePanel) {
    const data = panel.data ?? {};

    // 1. LIVE AUTONOMOUS ACTIVITY FEED
    if (panel.kind === "live_feed") {
      if (data.mode === "system_activity") {
        const recentReceipts = props.activityEvents.slice(-6).reverse();
        const recentSignals = props.liveEvents.slice(0, 4);
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {runningJobs.map((j) => (
              <div
                key={j.id}
                style={{
                  padding: "7px 9px",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--agent-accent)",
                  borderRadius: 3,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 800 }}>
                    <StatusDot tone="terracotta" />
                    <span>{j.title}</span>
                  </div>
                  <div className="tabular" style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 2 }}>
                    {j.progressText} · step {j.stepCount}/{j.maxSteps}
                  </div>
                </div>
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{ color: "var(--danger-crimson)", border: "1px solid var(--border-subtle)" }}
                  onClick={() => void api.cancelJob(j.id).then(() => props.onRefresh())}
                >
                  Stop
                </button>
              </div>
            ))}

            {recentReceipts.map((ev) => {
              const undoId = typeof ev.meta?.undoId === "string" ? ev.meta.undoId : null;
              const alreadyUndone = Boolean(undoId && undoneIds.has(undoId));
              return (
                <div
                  key={ev.id}
                  style={{
                    padding: "6px 9px",
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 3,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <span className="tabular" style={{ fontSize: 10, fontWeight: 800, color: "var(--status-emerald)", marginRight: 6 }}>
                      {ev.role.toUpperCase()}
                    </span>
                    <span style={{ color: "var(--ink-primary)" }}>{ev.content.slice(0, 130)}</span>
                  </div>
                  {undoId && (
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", flexShrink: 0 }}
                      disabled={alreadyUndone}
                      onClick={async () => {
                        await api.undo(undoId);
                        setUndoneIds((prev) => new Set(prev).add(undoId));
                        props.onRefresh();
                      }}
                    >
                      {alreadyUndone ? "Undone" : "↺ Undo"}
                    </button>
                  )}
                </div>
              );
            })}

            {recentSignals.map((sig) => (
              <div
                key={sig.id}
                style={{
                  padding: "6px 9px",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 3,
                  fontSize: 11.5,
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  <b className="tabular" style={{ color: "var(--agent-accent)", fontSize: 10, marginRight: 5 }}>
                    {sig.source.toUpperCase()}
                  </b>
                  {sig.title}
                </span>
                <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", flexShrink: 0 }}>
                  {formatAge(sig.createdAt)}
                </span>
              </div>
            ))}

            {runningJobs.length === 0 && recentReceipts.length === 0 && recentSignals.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--ink-muted)", padding: "6px 2px", lineHeight: 1.5 }}>
                Quiet right now — background async jobs (⚡ Queue), scheduled runs, live MCP connector events, and 1-click
                Undo receipts stream here live.
              </div>
            )}

            {props.outboundAudit.length > 0 && (
              <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 6, marginTop: 2 }}>
                <div className="tabular" style={{ fontSize: 10, fontWeight: 800, color: "var(--ink-muted)", marginBottom: 4 }}>
                  OUTBOUND AUDIT ({props.outboundAudit.length})
                </div>
                {props.outboundAudit.slice(0, 2).map((row) => (
                  <div key={row.id} className="tabular" style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                    [{row.channel}] <b>{row.target}</b> — {row.summary}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      }

      const items = Array.isArray(data.items)
        ? (data.items as { status?: string; text?: string; meta?: string; tone?: string }[])
        : [];
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {items.map((it, i) => (
            <div
              key={i}
              style={{
                padding: "6px 9px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
                fontSize: 12,
              }}
            >
              <span className="tabular" style={{ fontSize: 10, fontWeight: 800, color: toneColor(it.tone), marginRight: 6 }}>
                {it.status || "INFO"}
              </span>
              <span>{it.text}</span>
              {it.meta && <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginLeft: 6 }}>· {it.meta}</span>}
            </div>
          ))}
        </div>
      );
    }

    // 2. METRIC STRIP / FOUNDER PULSE
    if (panel.kind === "metric_strip") {
      if (data.mode === "system_pulse") {
        return (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <button
              type="button"
              onClick={() => props.onOpenLeftShutter("runners")}
              style={{
                textAlign: "left",
                padding: "9px 10px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
                cursor: "pointer",
                color: "var(--ink-primary)",
              }}
            >
              <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 700 }}>ACTIVE BRAIN</div>
              <div style={{ fontWeight: 800, fontSize: 14.5, marginTop: 2 }}>{props.config.activeRunner.toUpperCase()}</div>
              <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
                {readyRunners}/{props.runners.length} ready · {props.config.activeModel || "default"}
              </div>
            </button>

            <div
              style={{
                padding: "9px 10px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 700 }}>HYBRID SPEND</div>
              <div className="tabular" style={{ fontWeight: 800, fontSize: 14.5, color: "var(--status-emerald)", marginTop: 2 }}>
                ${props.spend.apiSpendUsd.toFixed(2)} API
              </div>
              <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
                {props.spend.cliTurns} CLI ($0) · cap ${props.spend.dailyCapUsd.toFixed(0)}
              </div>
            </div>

            <button
              type="button"
              onClick={() => props.onOpenLeftShutter("mcp")}
              style={{
                textAlign: "left",
                padding: "9px 10px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
                cursor: "pointer",
                color: "var(--ink-primary)",
              }}
            >
              <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 700 }}>MCP &amp; MEMORY</div>
              <div className="tabular" style={{ fontWeight: 800, fontSize: 14.5, marginTop: 2 }}>{props.toolCount} tools</div>
              <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
                {props.memoryCount} durable memories ▾
              </div>
            </button>

            <div
              style={{
                padding: "9px 10px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 700 }}>LOCAL NODE</div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 800, fontSize: 13.5, marginTop: 2 }}>
                <StatusDot tone="emerald" />
                <span>In-Process</span>
              </div>
              <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
                {props.node.capabilities.slice(0, 3).join(" · ")}
              </div>
            </div>
          </div>
        );
      }

      const metrics = Array.isArray(data.metrics)
        ? (data.metrics as { label: string; value: string; delta?: string; tone?: string }[])
        : [];
      return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
          {metrics.map((m, i) => (
            <div
              key={i}
              style={{
                padding: "9px 10px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
              }}
            >
              <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 700, textTransform: "uppercase" }}>
                {m.label}
              </div>
              <div className="tabular" style={{ fontWeight: 800, fontSize: 17, color: toneColor(m.tone), marginTop: 2 }}>
                {m.value}
              </div>
              {m.delta && <div style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 1 }}>{m.delta}</div>}
            </div>
          ))}
        </div>
      );
    }

    // 3. CHECKLIST (System SQLite Tasks OR Custom Checklist)
    if (panel.kind === "checklist") {
      if (data.mode === "system_tasks") {
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            <form
              style={{ display: "flex", gap: 6 }}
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
                style={{ padding: "5px 9px", fontSize: 12 }}
                placeholder="Add a company task…"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
              />
              <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "4px 10px", fontSize: 11.5 }} disabled={!newTaskTitle.trim()}>
                Add
              </button>
            </form>
            {props.tasks.slice(0, 7).map((t) => (
              <div
                key={t.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  padding: "5px 8px",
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
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                    textAlign: "left",
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                  }}
                  onClick={async () => {
                    await api.updateTask(t.id, { status: t.status === "done" ? "open" : "done" });
                    props.onRefresh();
                  }}
                >
                  <span>{t.status === "done" ? "☑" : "☐"}</span>
                  <span>{t.title}</span>
                </button>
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
            ))}
            {props.tasks.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>No tasks yet — add one above or ask Kiran.</div>
            )}
          </div>
        );
      }

      const items = Array.isArray(data.items) ? (data.items as { text: string; done: boolean }[]) : [];
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {items.map((it, i) => (
            <label
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "5px 8px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 3,
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(it.done)}
                style={{ accentColor: "var(--agent-accent)" }}
                onChange={async () => {
                  const next = items.map((x, idx) => (idx === i ? { ...x, done: !x.done } : x));
                  await api.panelsUpdate(panel.id, { data: { items: next } });
                  props.onRefresh();
                }}
              />
              <span style={{ textDecoration: it.done ? "line-through" : "none", color: it.done ? "var(--ink-muted)" : "var(--ink-primary)", fontWeight: 600 }}>
                {it.text}
              </span>
            </label>
          ))}
        </div>
      );
    }

    // 4. TABLE PANEL
    if (panel.kind === "table") {
      const columns = Array.isArray(data.columns) ? (data.columns as string[]) : [];
      const rows = Array.isArray(data.rows) ? (data.rows as string[][]) : [];
      return (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr>
                {columns.map((c, i) => (
                  <th
                    key={i}
                    className="tabular"
                    style={{ textAlign: "left", padding: "5px 8px", borderBottom: "1.5px solid var(--border-strong)", fontWeight: 800, fontSize: 11, color: "var(--ink-muted)" }}
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {columns.map((_, ci) => (
                    <td
                      key={ci}
                      className={ci === 0 ? undefined : "tabular"}
                      style={{ padding: "6px 8px", borderBottom: "1px solid var(--border-subtle)", fontWeight: ci === 0 ? 700 : 500 }}
                    >
                      {r[ci] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    // 5. PROGRESS MILESTONE BARS
    if (panel.kind === "progress") {
      const tracks = Array.isArray(data.tracks)
        ? (data.tracks as { label: string; pct: number; tone?: string }[])
        : [];
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          {tracks.map((tr, i) => {
            const pct = Math.max(0, Math.min(100, Number(tr.pct) || 0));
            return (
              <div key={i} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                  <span style={{ fontWeight: 700 }}>{tr.label}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="tabular" style={{ fontWeight: 800 }}>{pct}%</span>
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", padding: "0 5px", fontSize: 10 }}
                      onClick={async () => {
                        const next = tracks.map((x, idx) =>
                          idx === i ? { ...x, pct: x.pct >= 100 ? 0 : Math.min(100, x.pct + 10) } : x,
                        );
                        await api.panelsUpdate(panel.id, { data: { tracks: next } });
                        props.onRefresh();
                      }}
                      title="Increment +10%"
                    >
                      +10%
                    </button>
                  </div>
                </div>
                <div style={{ height: 7, background: "var(--bg-elevated)", border: "1px solid var(--border-subtle)", borderRadius: 2, overflow: "hidden" }}>
                  <div style={{ width: `${pct}%`, height: "100%", background: toneColor(tr.tone), transition: "width 240ms ease" }} />
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    // 6. LIVING MARKDOWN BRIEF
    if (panel.kind === "note_brief") {
      const md = typeof data.markdown === "string" ? data.markdown : "";
      const isEditing = editingBriefId === panel.id;
      if (isEditing) {
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <textarea
              className="neev-textarea"
              rows={5}
              value={briefDraft}
              onChange={(e) => setBriefDraft(e.target.value)}
            />
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
              <button type="button" className="micro-action-btn" onClick={() => setEditingBriefId(null)}>Cancel</button>
              <button
                type="button"
                className="neev-btn neev-btn-accent"
                style={{ padding: "3px 10px", fontSize: 11.5 }}
                onClick={async () => {
                  await api.panelsUpdate(panel.id, { data: { markdown: briefDraft } });
                  setEditingBriefId(null);
                  props.onRefresh();
                }}
              >
                Save Brief
              </button>
            </div>
          </div>
        );
      }
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ padding: "8px 10px", background: "var(--bg-elevated)", border: "1px solid var(--border-subtle)", borderRadius: 3, fontSize: 12.5 }}>
            <MarkdownView content={md || "*Empty brief — click Edit or ask Kiran to write your morning digest.*"} />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => {
                setBriefDraft(md);
                setEditingBriefId(panel.id);
              }}
            >
              ✎ Edit Brief
            </button>
          </div>
        </div>
      );
    }

    // 7. QUICK LAUNCHER + DELIVERABLES SHELF
    if (panel.kind === "launcher") {
      const webTargets = [
        { id: "gmail", label: "Gmail", url: "https://mail.google.com" },
        { id: "calendar", label: "Calendar", url: "https://calendar.google.com" },
        { id: "drive", label: "Drive", url: "https://drive.google.com" },
        { id: "github", label: "GitHub", url: "https://github.com" },
      ];
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {webTargets.map((item) => {
              const conn = props.connectors.find((c) => c.id === item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => props.onOpenInBrowser(item.url)}
                  style={{
                    textAlign: "left",
                    padding: "7px 9px",
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 3,
                    cursor: "pointer",
                    color: "var(--ink-primary)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 12 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <StatusDot tone={conn ? (conn.connected ? "emerald" : "turmeric") : "emerald"} />
                      {item.label}
                    </span>
                    <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>WEB ↗</span>
                  </div>
                </button>
              );
            })}
          </div>

          {props.deliverables.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div className="tabular" style={{ fontSize: 10, fontWeight: 800, color: "var(--ink-muted)" }}>
                RECENT DELIVERABLES (STUDIO)
              </div>
              {props.deliverables.slice(0, 4).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="tabular"
                  onClick={() => {
                    const prefix = `${props.neevHome}/files/`;
                    const rel = d.path.startsWith(prefix) ? d.path.slice(prefix.length) : d.path || d.name;
                    props.onOpenInStudio(rel);
                  }}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: 11.5,
                    padding: "5px 8px",
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 3,
                    cursor: "pointer",
                    color: "var(--ink-primary)",
                    textAlign: "left",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <b>{d.name}</b>
                  </span>
                  <span style={{ color: "var(--ink-muted)", flexShrink: 0, marginLeft: 8 }}>STUDIO ↗</span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }

    // 8. PINNED MICRO-APP CARD
    if (panel.kind === "micro_app") {
      const appId = typeof data.appId === "string" ? data.appId : props.customApps[0]?.id;
      const app = props.customApps.find((a) => a.id === appId) ?? props.customApps[0];
      return (
        <div
          style={{
            padding: "10px 12px",
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            borderRadius: 3,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontWeight: 800, fontSize: 13 }}>{app ? `${app.icon} ${app.name}` : "Custom Company App"}</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
              {app?.description ?? "Bespoke living software running in ~/neev/apps/"}
            </div>
          </div>
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            style={{ padding: "4px 10px", fontSize: 11.5, flexShrink: 0 }}
            onClick={() => props.onSelectApp("apps")}
          >
            Open in APPS ↗
          </button>
        </div>
      );
    }

    return null;
  }

  return (
    <div className="right-viewport">
      {/* TOP LIVING ACTIVITY HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>
            Living Founder Activity Board · {props.homePanels.length} Panels · {runningJobs.length} Running Jobs
          </SectionLabel>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, letterSpacing: "-0.02em" }}>
            {props.identity.name} Operations
          </h1>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            className={`neev-btn ${props.needsMe.length > 0 ? "neev-btn-danger" : ""}`}
            style={{ padding: "5px 10px", fontSize: 11.5 }}
            onClick={props.onOpenNeedsMe}
          >
            {props.needsMe.length > 0 ? `● Needs Me (${props.needsMe.length}) →` : "✓ Needs Me: 0"}
          </button>

          <button
            type="button"
            className="neev-btn neev-btn-accent"
            style={{ padding: "5px 10px", fontSize: 11.5 }}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            {drawerOpen ? "✕ Close Gallery" : "+ Add Panel"}
          </button>

          <button
            type="button"
            className="neev-btn"
            style={{ padding: "5px 10px", fontSize: 11.5 }}
            onClick={() => props.onOpenLeftShutter("autonomy")}
            title="Manage 24/7 Schedules, Event Triggers & Founder Heartbeat"
          >
            ⏰ Autonomy ({activeSchedules}S · {activeTriggers}T) ▾
          </button>

          <button
            type="button"
            className={`neev-btn ${props.config.autonomousPaused ? "neev-btn-danger" : ""}`}
            style={{ padding: "5px 10px", fontSize: 11.5 }}
            onClick={async () => {
              await api.setKillSwitch(!props.config.autonomousPaused);
              props.onRefresh();
            }}
          >
            {props.config.autonomousPaused ? "● Autonomous Paused" : "Red Button"}
          </button>
        </div>
      </div>

      {/* PANEL FRAMEWORK GALLERY DRAWER */}
      {drawerOpen && (
        <div className="neev-card" style={{ padding: 13, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div>
              <SectionLabel>Neev Panel Framework · Click any primitive to mount live on HOME</SectionLabel>
              <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                Kiran can also create &amp; update any panel live while working using <code>home_panel_create</code> &amp;{" "}
                <code>home_panel_update</code>.
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)" }}
                onClick={() => {
                  setDrawerOpen(false);
                  props.onDraftToChat(
                    "Create a custom live HOME panel using `home_panel_create` to track my top company priorities and update it as you work.",
                  );
                }}
              >
                Ask Kiran to Build Panel ↳
              </button>
              <button
                type="button"
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)" }}
                onClick={async () => {
                  await api.panelsReset();
                  setDrawerOpen(false);
                  props.onRefresh();
                }}
              >
                Reset Starter Board
              </button>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))", gap: 8 }}>
            {PANEL_TEMPLATES.map((tpl) => (
              <button
                key={tpl.kind}
                type="button"
                onClick={() => void handleAddTemplate(tpl)}
                style={{
                  textAlign: "left",
                  padding: "9px 10px",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 4,
                  cursor: "pointer",
                  color: "var(--ink-primary)",
                }}
              >
                <div style={{ fontWeight: 800, fontSize: 12.5 }}>
                  <span style={{ color: "var(--agent-accent)", marginRight: 5 }}>{tpl.icon}</span>
                  {tpl.label}
                </div>
                <div style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>{tpl.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* CUSTOMIZABLE 2-COLUMN PANEL MOSAIC GRID */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
          gap: 12,
          alignItems: "start",
        }}
      >
        {props.homePanels.map((panel, idx) => {
          const isFlashing = props.lastUpdatedPanelId === panel.id;
          return (
            <article
              key={panel.id}
              className={`neev-card-quiet ${isFlashing ? "panel-just-updated" : ""}`}
              style={{
                padding: 13,
                gridColumn: panel.size === 2 ? "1 / -1" : undefined,
                display: "flex",
                flexDirection: "column",
                gap: 10,
                borderTop: `2.5px solid ${toneColor(panel.accent)}`,
              }}
            >
              {/* Panel Header + Direct Manipulation Controls */}
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <h2 style={{ margin: 0, fontSize: 14, fontWeight: 800 }}>{panel.title}</h2>
                    <span
                      className="tabular"
                      style={{
                        fontSize: 10,
                        padding: "1px 6px",
                        borderRadius: 3,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        color: panel.updatedBy === "kiran" ? "var(--agent-accent)" : "var(--ink-muted)",
                        fontWeight: panel.updatedBy === "kiran" ? 800 : 600,
                      }}
                    >
                      {panel.updatedBy === "kiran" ? "Kiran · " : ""}
                      {formatAge(panel.updatedAt)}
                    </span>
                  </div>
                  {panel.subtitle && (
                    <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>{panel.subtitle}</div>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="micro-action-btn tabular"
                    style={{ border: "1px solid var(--border-subtle)", padding: "1px 5px", fontSize: 10 }}
                    title="Toggle 1x (half) / 2x (full width)"
                    onClick={async () => {
                      await api.panelsUpdate(panel.id, { size: panel.size === 2 ? 1 : 2 });
                      props.onRefresh();
                    }}
                  >
                    {panel.size === 2 ? "2×" : "1×"}
                  </button>
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)", padding: "1px 5px", fontSize: 10 }}
                    disabled={idx === 0}
                    title="Move earlier"
                    onClick={() => void handleMove(idx, -1)}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)", padding: "1px 5px", fontSize: 10 }}
                    disabled={idx === props.homePanels.length - 1}
                    title="Move later"
                    onClick={() => void handleMove(idx, 1)}
                  >
                    →
                  </button>
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{ color: "var(--danger-crimson)", padding: "1px 5px", fontSize: 10 }}
                    title="Remove panel"
                    onClick={async () => {
                      await api.panelsDelete(panel.id);
                      props.onRefresh();
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {renderPanelBody(panel)}
            </article>
          );
        })}
      </div>
    </div>
  );
}
