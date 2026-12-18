import React, { useState } from "react";
import type {
  AutonomySnapshot,
  EventTriggerRule,
  HeartbeatConfig,
  ScheduleRule,
  TriggerSource,
} from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";

interface Props {
  autonomy: AutonomySnapshot;
  autonomousPaused: boolean;
  onRefresh: () => void;
  onDraftToChat?: (prompt: string) => void;
}

interface SchedulePreset {
  label: string;
  name: string;
  description: string;
  cronExpr: string;
  prompt: string;
  respectQuietHours: boolean;
}

const SCHEDULE_PRESETS: SchedulePreset[] = [
  {
    label: "Morning Brief 8:30 AM",
    name: "Morning Brief",
    description: "Daily founder briefing covering urgent mail, calendar, and top priorities",
    cronExpr: "30 8 * * *",
    prompt:
      "Prepare my 8:30 AM Morning Brief: summarize urgent inbox threads, today's calendar schedule, open blockers, and top 3 founder priorities.",
    respectQuietHours: true,
  },
  {
    label: "Competitor Price Watch 6h",
    name: "Competitor Price Watch",
    description: "Track competitor pricing, packaging, and product changes every 6 hours",
    cronExpr: "0 */6 * * *",
    prompt:
      "Check key competitor pricing pages and recent announcements. Flag any pricing, packaging, or feature changes with a concise impact note.",
    respectQuietHours: true,
  },
  {
    label: "Weekly Digest Fri 6 PM",
    name: "Weekly Digest",
    description: "Friday summary of shipped wins, metrics, risks, and Monday focus",
    cronExpr: "0 18 * * 5",
    prompt:
      "Compile our Weekly Founder Digest: key wins shipped this week, metric movements, open risks, and top 3 priorities for Monday.",
    respectQuietHours: true,
  },
];

const TRIGGER_SOURCES: { value: TriggerSource; label: string }[] = [
  { value: "gmail", label: "gmail" },
  { value: "github", label: "github" },
  { value: "calendar", label: "calendar" },
  { value: "mcp", label: "mcp" },
  { value: "any", label: "any" },
];

const HEARTBEAT_INTERVALS = [30, 60, 120];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

async function autonomyReq<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/autonomy${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

const autonomyApi = {
  createSchedule: (payload: {
    name: string;
    description: string;
    cronExpr: string;
    prompt: string;
    enabled: boolean;
    respectQuietHours: boolean;
  }) =>
    autonomyReq<{ ok: boolean; schedule?: ScheduleRule }>("/schedules", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateSchedule: (id: string, patch: Partial<Pick<ScheduleRule, "enabled" | "name" | "description" | "cronExpr" | "prompt" | "respectQuietHours">>) =>
    autonomyReq<{ ok: boolean; schedule?: ScheduleRule }>(`/schedules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteSchedule: (id: string) =>
    autonomyReq<{ ok: boolean }>(`/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  runSchedule: (id: string) =>
    autonomyReq<{ ok: boolean; note?: string; message?: string }>(`/schedules/${encodeURIComponent(id)}/run`, {
      method: "POST",
      body: JSON.stringify({ force: true }),
    }),

  createTrigger: (payload: {
    name: string;
    description: string;
    source: TriggerSource;
    matchQuery: string;
    promptTemplate: string;
    cooldownMinutes: number;
    enabled: boolean;
  }) =>
    autonomyReq<{ ok: boolean; trigger?: EventTriggerRule }>("/triggers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateTrigger: (id: string, patch: Partial<Pick<EventTriggerRule, "enabled">>) =>
    autonomyReq<{ ok: boolean; trigger?: EventTriggerRule }>(`/triggers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteTrigger: (id: string) =>
    autonomyReq<{ ok: boolean }>(`/triggers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  testTrigger: (id: string) =>
    autonomyReq<{ ok: boolean; note?: string; message?: string }>(`/triggers/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  updateHeartbeat: (patch: Pick<HeartbeatConfig, "enabled" | "intervalMinutes" | "quietStartHour" | "quietEndHour">) =>
    autonomyReq<{ ok: boolean; heartbeat?: HeartbeatConfig }>("/heartbeat", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  runHeartbeat: () =>
    autonomyReq<{ ok: boolean; summary?: string; note?: string }>("/heartbeat/run", {
      method: "POST",
      body: JSON.stringify({ force: true }),
    }),
};

function formatHour(hour: number): string {
  const normalized = ((Math.floor(hour) % 24) + 24) % 24;
  return `${String(normalized).padStart(2, "0")}:00`;
}

function formatNextRun(ts: number | null): string {
  if (!ts) return "unscheduled";
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `Today ${time}`;

  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Tmrw ${time}`;

  const day = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

function formatPastTime(ts: number | null): string {
  if (!ts) return "never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return time;
  const day = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

export function AutonomyPanel({ autonomy, autonomousPaused, onRefresh, onDraftToChat }: Props) {
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Collapsible New Schedule form state
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [schedName, setSchedName] = useState("");
  const [schedDesc, setSchedDesc] = useState("");
  const [schedCron, setSchedCron] = useState("30 8 * * *");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedRespectQuiet, setSchedRespectQuiet] = useState(true);

  // Collapsible New Trigger form state
  const [showTriggerForm, setShowTriggerForm] = useState(false);
  const [trigName, setTrigName] = useState("");
  const [trigSource, setTrigSource] = useState<TriggerSource>("gmail");
  const [trigMatchQuery, setTrigMatchQuery] = useState("quote|invoice|rfq");
  const [trigCooldown, setTrigCooldown] = useState("15");
  const [trigPromptTemplate, setTrigPromptTemplate] = useState(
    "Inspect this {{source}} event ({{title}}): {{summary}}. Draft next steps or flag anything needing my decision.",
  );

  const hb = autonomy.heartbeat;
  const enabledSchedules = autonomy.schedules.filter((s) => s.enabled).length;
  const enabledTriggers = autonomy.triggers.filter((t) => t.enabled).length;

  async function runAction(key: string, fn: () => Promise<string | void>) {
    setBusyKey(key);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice({ tone: "info", text: msg });
      onRefresh();
    } catch (err) {
      setNotice({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKey(null);
    }
  }

  function applyPreset(preset: SchedulePreset) {
    setSchedName(preset.name);
    setSchedDesc(preset.description);
    setSchedCron(preset.cronExpr);
    setSchedPrompt(preset.prompt);
    setSchedRespectQuiet(preset.respectQuietHours);
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    const name = schedName.trim();
    const cronExpr = schedCron.trim();
    const prompt = schedPrompt.trim();
    if (!name || !cronExpr || !prompt) return;

    await runAction("sched-create", async () => {
      await autonomyApi.createSchedule({
        name,
        description: schedDesc.trim(),
        cronExpr,
        prompt,
        enabled: true,
        respectQuietHours: schedRespectQuiet,
      });
      setSchedName("");
      setSchedDesc("");
      setSchedCron("30 8 * * *");
      setSchedPrompt("");
      setSchedRespectQuiet(true);
      setShowScheduleForm(false);
      return `Created schedule "${name}" (${cronExpr}).`;
    });
  }

  async function handleCreateTrigger(e: React.FormEvent) {
    e.preventDefault();
    const name = trigName.trim();
    const promptTemplate = trigPromptTemplate.trim();
    if (!name || !promptTemplate) return;
    const parsedCooldown = Number.parseInt(trigCooldown, 10);
    const cooldownMinutes = Number.isFinite(parsedCooldown) && parsedCooldown >= 0 ? parsedCooldown : 15;

    await runAction("trig-create", async () => {
      await autonomyApi.createTrigger({
        name,
        description: "",
        source: trigSource,
        matchQuery: trigMatchQuery.trim(),
        promptTemplate,
        cooldownMinutes,
        enabled: true,
      });
      setTrigName("");
      setTrigSource("gmail");
      setTrigMatchQuery("quote|invoice|rfq");
      setTrigCooldown("15");
      setTrigPromptTemplate(
        "Inspect this {{source}} event ({{title}}): {{summary}}. Draft next steps or flag anything needing my decision.",
      );
      setShowTriggerForm(false);
      return `Created trigger "${name}" on ${trigSource}.`;
    });
  }

  function updateHeartbeatField(
    patch: Partial<Pick<HeartbeatConfig, "enabled" | "intervalMinutes" | "quietStartHour" | "quietEndHour">>,
  ) {
    const nextPayload = {
      enabled: patch.enabled ?? hb.enabled,
      intervalMinutes: patch.intervalMinutes ?? hb.intervalMinutes,
      quietStartHour: patch.quietStartHour ?? hb.quietStartHour,
      quietEndHour: patch.quietEndHour ?? hb.quietEndHour,
    };
    void runAction("hb-update", async () => {
      await autonomyApi.updateHeartbeat(nextPayload);
    });
  }

  const intervalOptions = HEARTBEAT_INTERVALS.includes(hb.intervalMinutes)
    ? HEARTBEAT_INTERVALS
    : [...HEARTBEAT_INTERVALS, hb.intervalMinutes].sort((a, b) => a - b);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* 1. Status Banner */}
      <div
        className="neev-card-quiet"
        style={{
          padding: "8px 10px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
          borderColor: autonomousPaused
            ? "var(--pigment-vermilion)"
            : "var(--pigment-emerald)",
          background: autonomousPaused
            ? "color-mix(in srgb, var(--pigment-vermilion) 8%, var(--bg-surface))"
            : "color-mix(in srgb, var(--pigment-emerald) 6%, var(--bg-surface))",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
          {autonomousPaused ? (
            <>
              <span
                className="neev-badge"
                style={{
                  borderColor: "var(--pigment-vermilion)",
                  background: "var(--pigment-vermilion)",
                  color: "#FAF7F1",
                }}
              >
                <StatusDot tone="vermilion" />
                Kill Switch Active
              </span>
              <span style={{ fontSize: 11, color: "var(--ink-secondary)", fontWeight: 600 }}>
                Red Button is on — 24/7 schedules, triggers &amp; heartbeat are paused.
              </span>
            </>
          ) : (
            <>
              <span
                className="neev-badge"
                style={{
                  borderColor: "var(--pigment-emerald)",
                  color: "var(--pigment-emerald)",
                }}
              >
                <StatusDot tone="emerald" />
                24/7 Autonomy Armed
              </span>
              {autonomy.inQuietHours && (
                <span
                  className="neev-badge"
                  style={{
                    borderColor: "var(--pigment-turmeric)",
                    color: "var(--pigment-turmeric)",
                  }}
                >
                  <StatusDot tone="turmeric" />
                  Quiet Hours Active
                </span>
              )}
            </>
          )}
        </div>

        <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
          {enabledSchedules}/{autonomy.schedules.length} sched · {enabledTriggers}/{autonomy.triggers.length} trig
        </span>
      </div>

      {/* Inline feedback banner */}
      {notice && (
        <div
          className="neev-card-quiet"
          style={{
            padding: "6px 10px",
            fontSize: 11.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            borderColor: notice.tone === "error" ? "var(--pigment-vermilion)" : "var(--border-strong)",
            color: notice.tone === "error" ? "var(--pigment-vermilion)" : "var(--ink-primary)",
          }}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            className="micro-action-btn"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2. Recurring Schedules */}
      <div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 6,
          }}
        >
          <div style={{ marginBottom: -6 }}>
            <SectionLabel>Recurring Schedules ({autonomy.schedules.length})</SectionLabel>
          </div>
          <button
            type="button"
            className={`neev-btn ${showScheduleForm ? "neev-btn-ghost" : "neev-btn-accent"}`}
            style={{ padding: "3px 9px", fontSize: 11 }}
            onClick={() => setShowScheduleForm((v) => !v)}
          >
            {showScheduleForm ? "Cancel" : "+ New Schedule"}
          </button>
        </div>

        {showScheduleForm && (
          <form
            onSubmit={handleCreateSchedule}
            className="neev-card-quiet"
            style={{ padding: 10, marginBottom: 8, display: "flex", flexDirection: "column", gap: 7 }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, fontWeight: 800, textTransform: "uppercase", color: "var(--ink-muted)", letterSpacing: "0.06em" }}>
                Presets:
              </span>
              {SCHEDULE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="micro-action-btn"
                  style={{
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-elevated)",
                    padding: "2px 7px",
                  }}
                  onClick={() => applyPreset(preset)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 136px", gap: 6 }}>
              <input
                className="neev-input"
                style={{ padding: "5px 8px", fontSize: 12 }}
                placeholder="Schedule name (e.g. Morning Brief)"
                value={schedName}
                onChange={(e) => setSchedName(e.target.value)}
                required
              />
              <input
                className="neev-input tabular"
                style={{ padding: "5px 8px", fontSize: 12 }}
                placeholder="30 8 * * *"
                title="5-field cron: min hour dom month dow"
                value={schedCron}
                onChange={(e) => setSchedCron(e.target.value)}
                required
              />
            </div>

            <textarea
              className="neev-textarea"
              rows={2}
              style={{ padding: "6px 8px", fontSize: 12, resize: "vertical" }}
              placeholder="Prompt for Kiran to execute on schedule…"
              value={schedPrompt}
              onChange={(e) => setSchedPrompt(e.target.value)}
              required
            />

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  color: "var(--ink-secondary)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={schedRespectQuiet}
                  onChange={(e) => setSchedRespectQuiet(e.target.checked)}
                />
                Respect quiet hours
              </label>

              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                  min hr dom mon dow
                </span>
                <button
                  type="submit"
                  className="neev-btn neev-btn-accent"
                  style={{ padding: "4px 10px", fontSize: 11 }}
                  disabled={busyKey === "sched-create" || !schedName.trim() || !schedCron.trim() || !schedPrompt.trim()}
                >
                  {busyKey === "sched-create" ? "Creating…" : "Create"}
                </button>
              </div>
            </div>
          </form>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {autonomy.schedules.map((s) => {
            const isBusy = busyKey !== null && busyKey.endsWith(s.id);
            return (
              <div
                key={s.id}
                className="neev-card-quiet"
                style={{
                  padding: "7px 9px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  opacity: s.enabled ? 1 : 0.72,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap" }}>
                    <StatusDot tone={s.enabled ? "emerald" : "muted"} />
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: "var(--ink-primary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {s.name}
                    </span>
                    <span
                      className="neev-badge tabular"
                      style={{ padding: "1px 5px", fontSize: 10, borderWidth: 1 }}
                    >
                      {s.cronExpr}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="micro-action-btn tabular"
                      disabled={isBusy}
                      style={{
                        borderColor: s.enabled ? "var(--pigment-emerald)" : "var(--border-subtle)",
                        color: s.enabled ? "var(--pigment-emerald)" : "var(--ink-muted)",
                        background: "var(--bg-elevated)",
                      }}
                      title={s.enabled ? "Disable schedule" : "Enable schedule"}
                      onClick={() =>
                        void runAction(`sched-toggle-${s.id}`, async () => {
                          await autonomyApi.updateSchedule(s.id, { enabled: !s.enabled });
                        })
                      }
                    >
                      {s.enabled ? "ON" : "OFF"}
                    </button>
                    <button
                      type="button"
                      className="micro-action-btn"
                      disabled={isBusy}
                      title="Force run schedule now"
                      onClick={() =>
                        void runAction(`sched-run-${s.id}`, async () => {
                          const res = await autonomyApi.runSchedule(s.id);
                          return res.note ?? res.message ?? `Triggered "${s.name}".`;
                        })
                      }
                    >
                      {busyKey === `sched-run-${s.id}` ? "…" : "▶ Run Now"}
                    </button>
                    {onDraftToChat && s.prompt && (
                      <button
                        type="button"
                        className="micro-action-btn"
                        title="Send prompt to Chat"
                        onClick={() => onDraftToChat(s.prompt)}
                      >
                        ↗
                      </button>
                    )}
                    <button
                      type="button"
                      className="micro-action-btn"
                      disabled={isBusy}
                      title="Delete schedule"
                      style={{ color: "var(--pigment-vermilion)" }}
                      onClick={() =>
                        void runAction(`sched-del-${s.id}`, async () => {
                          await autonomyApi.deleteSchedule(s.id);
                          return `Deleted schedule "${s.name}".`;
                        })
                      }
                    >
                      ✕
                    </button>
                  </div>
                </div>

                <div
                  className="tabular"
                  style={{
                    fontSize: 10.5,
                    color: "var(--ink-muted)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    {s.enabled && s.nextRunAt
                      ? `Next: ${formatNextRun(s.nextRunAt)}`
                      : `Last: ${s.lastStatus}`}
                  </span>
                  <span>·</span>
                  <span>
                    {s.runCount} {s.runCount === 1 ? "run" : "runs"}
                    {s.lastStatus !== "idle" ? ` (${s.lastStatus})` : ""}
                  </span>
                  {s.lastNote && (
                    <>
                      <span>·</span>
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: 220,
                        }}
                        title={s.lastNote}
                      >
                        {s.lastNote}
                      </span>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {autonomy.schedules.length === 0 && (
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", padding: "2px 0" }}>
              No recurring schedules yet. Click <strong>+ New Schedule</strong> or start from a 1-click preset.
            </div>
          )}
        </div>
      </div>

      {/* 3. Real-Time Event Triggers */}
      <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 6,
          }}
        >
          <div style={{ marginBottom: -6 }}>
            <SectionLabel>Real-Time Event Triggers ({autonomy.triggers.length})</SectionLabel>
          </div>
          <button
            type="button"
            className={`neev-btn ${showTriggerForm ? "neev-btn-ghost" : "neev-btn-accent"}`}
            style={{ padding: "3px 9px", fontSize: 11 }}
            onClick={() => setShowTriggerForm((v) => !v)}
          >
            {showTriggerForm ? "Cancel" : "+ New Trigger"}
          </button>
        </div>

        {showTriggerForm && (
          <form
            onSubmit={handleCreateTrigger}
            className="neev-card-quiet"
            style={{ padding: 10, marginBottom: 8, display: "flex", flexDirection: "column", gap: 7 }}
          >
            <div style={{ display: "grid", gridTemplateColumns: "1fr 116px", gap: 6 }}>
              <input
                className="neev-input"
                style={{ padding: "5px 8px", fontSize: 12 }}
                placeholder="Trigger name (e.g. Urgent RFQ Alert)"
                value={trigName}
                onChange={(e) => setTrigName(e.target.value)}
                required
              />
              <select
                className="neev-select tabular"
                style={{ padding: "5px 8px", fontSize: 12 }}
                value={trigSource}
                onChange={(e) => setTrigSource(e.target.value as TriggerSource)}
                aria-label="Trigger source"
              >
                {TRIGGER_SOURCES.map((src) => (
                  <option key={src.value} value={src.value}>
                    {src.label}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 116px", gap: 6 }}>
              <input
                className="neev-input tabular"
                style={{ padding: "5px 8px", fontSize: 12 }}
                placeholder="quote|invoice|rfq"
                title="Pipe-separated keywords matched case-insensitively"
                value={trigMatchQuery}
                onChange={(e) => setTrigMatchQuery(e.target.value)}
              />
              <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                <input
                  className="neev-input tabular"
                  type="number"
                  min={0}
                  step={1}
                  style={{ padding: "5px 46px 5px 8px", fontSize: 12 }}
                  value={trigCooldown}
                  onChange={(e) => setTrigCooldown(e.target.value)}
                  aria-label="Cooldown minutes"
                />
                <span
                  className="tabular"
                  style={{
                    position: "absolute",
                    right: 8,
                    fontSize: 10,
                    color: "var(--ink-muted)",
                    pointerEvents: "none",
                  }}
                >
                  min cd
                </span>
              </div>
            </div>

            <textarea
              className="neev-textarea"
              rows={2}
              style={{ padding: "6px 8px", fontSize: 12, resize: "vertical" }}
              placeholder="Prompt template using {{title}}, {{summary}}, {{source}}…"
              value={trigPromptTemplate}
              onChange={(e) => setTrigPromptTemplate(e.target.value)}
              required
            />

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                Tokens: {"{{title}}"} · {"{{summary}}"} · {"{{source}}"}
              </span>
              <button
                type="submit"
                className="neev-btn neev-btn-accent"
                style={{ padding: "4px 10px", fontSize: 11 }}
                disabled={busyKey === "trig-create" || !trigName.trim() || !trigPromptTemplate.trim()}
              >
                {busyKey === "trig-create" ? "Creating…" : "Create"}
              </button>
            </div>
          </form>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {autonomy.triggers.map((t) => {
            const isBusy = busyKey !== null && busyKey.endsWith(t.id);
            return (
              <div
                key={t.id}
                className="neev-card-quiet"
                style={{
                  padding: "7px 9px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  opacity: t.enabled ? 1 : 0.72,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <StatusDot tone={t.enabled ? "emerald" : "muted"} />
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: "var(--ink-primary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {t.name}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="micro-action-btn tabular"
                      disabled={isBusy}
                      style={{
                        borderColor: t.enabled ? "var(--pigment-emerald)" : "var(--border-subtle)",
                        color: t.enabled ? "var(--pigment-emerald)" : "var(--ink-muted)",
                        background: "var(--bg-elevated)",
                      }}
                      title={t.enabled ? "Disable trigger" : "Enable trigger"}
                      onClick={() =>
                        void runAction(`trig-toggle-${t.id}`, async () => {
                          await autonomyApi.updateTrigger(t.id, { enabled: !t.enabled });
                        })
                      }
                    >
                      {t.enabled ? "ON" : "OFF"}
                    </button>
                    <button
                      type="button"
                      className="micro-action-btn"
                      disabled={isBusy}
                      title="Fire synthetic test event"
                      onClick={() =>
                        void runAction(`trig-test-${t.id}`, async () => {
                          const res = await autonomyApi.testTrigger(t.id);
                          return res.note ?? res.message ?? `Tested trigger "${t.name}".`;
                        })
                      }
                    >
                      {busyKey === `trig-test-${t.id}` ? "…" : "⚡ Test"}
                    </button>
                    <button
                      type="button"
                      className="micro-action-btn"
                      disabled={isBusy}
                      title="Delete trigger"
                      style={{ color: "var(--pigment-vermilion)" }}
                      onClick={() =>
                        void runAction(`trig-del-${t.id}`, async () => {
                          await autonomyApi.deleteTrigger(t.id);
                          return `Deleted trigger "${t.name}".`;
                        })
                      }
                    >
                      ✕
                    </button>
                  </div>
                </div>

                <div
                  className="tabular"
                  style={{
                    fontSize: 11,
                    color: "var(--ink-secondary)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  IF <strong>{t.source}</strong> matches{" "}
                  <span style={{ color: "var(--ink-primary)" }}>"{t.matchQuery || "*"}"</span>
                </div>

                <div
                  className="tabular"
                  style={{
                    fontSize: 10.5,
                    color: "var(--ink-muted)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                  }}
                >
                  <span>Fired {t.fireCount}×</span>
                  <span>·</span>
                  <span>{t.cooldownMinutes}m cooldown</span>
                  {t.lastFiredAt && (
                    <>
                      <span>·</span>
                      <span>Last: {formatPastTime(t.lastFiredAt)}</span>
                    </>
                  )}
                  {t.lastNote && (
                    <>
                      <span>·</span>
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: 190,
                        }}
                        title={t.lastNote}
                      >
                        {t.lastNote}
                      </span>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {autonomy.triggers.length === 0 && (
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", padding: "2px 0" }}>
              No real-time triggers yet. Match incoming Gmail, GitHub, Calendar, or MCP events automatically.
            </div>
          )}
        </div>
      </div>

      {/* 4. Proactive Founder Heartbeat & Quiet Hours Card */}
      <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
        <div className="neev-card-quiet" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <StatusDot tone={hb.enabled ? "emerald" : "muted"} />
              <div style={{ marginBottom: -6 }}>
                <SectionLabel>Proactive Founder Heartbeat &amp; Quiet Hours</SectionLabel>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <button
                type="button"
                className="micro-action-btn tabular"
                disabled={busyKey === "hb-update"}
                style={{
                  borderColor: hb.enabled ? "var(--pigment-emerald)" : "var(--border-subtle)",
                  color: hb.enabled ? "var(--pigment-emerald)" : "var(--ink-muted)",
                  background: "var(--bg-elevated)",
                  padding: "3px 8px",
                }}
                onClick={() => updateHeartbeatField({ enabled: !hb.enabled })}
              >
                {hb.enabled ? "ON" : "OFF"}
              </button>
              <button
                type="button"
                className="neev-btn"
                style={{ padding: "3px 9px", fontSize: 11 }}
                disabled={busyKey === "hb-run"}
                onClick={() =>
                  void runAction("hb-run", async () => {
                    const res = await autonomyApi.runHeartbeat();
                    return res.summary ?? res.note ?? "Heartbeat check complete.";
                  })
                }
              >
                {busyKey === "hb-run" ? "Checking…" : "💓 Check Now"}
              </button>
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
              gap: 6,
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 10, fontWeight: 700, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Interval
              </span>
              <select
                className="neev-select tabular"
                style={{ padding: "4px 7px", fontSize: 11.5 }}
                value={hb.intervalMinutes}
                disabled={busyKey === "hb-update"}
                onChange={(e) =>
                  updateHeartbeatField({ intervalMinutes: Number.parseInt(e.target.value, 10) })
                }
              >
                {intervalOptions.map((mins) => (
                  <option key={mins} value={mins}>
                    {mins}m
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 10, fontWeight: 700, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Quiet Start
              </span>
              <select
                className="neev-select tabular"
                style={{ padding: "4px 7px", fontSize: 11.5 }}
                value={hb.quietStartHour}
                disabled={busyKey === "hb-update"}
                onChange={(e) =>
                  updateHeartbeatField({ quietStartHour: Number.parseInt(e.target.value, 10) })
                }
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {formatHour(h)}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 10, fontWeight: 700, color: "var(--ink-muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Quiet End
              </span>
              <select
                className="neev-select tabular"
                style={{ padding: "4px 7px", fontSize: 11.5 }}
                value={hb.quietEndHour}
                disabled={busyKey === "hb-update"}
                onChange={(e) =>
                  updateHeartbeatField({ quietEndHour: Number.parseInt(e.target.value, 10) })
                }
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {formatHour(h)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div
            className="tabular"
            style={{
              fontSize: 10.5,
              color: "var(--ink-muted)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <span>Last check: {formatPastTime(hb.lastCheckedAt)}</span>
            <span>
              Quiet window: {formatHour(hb.quietStartHour)}–{formatHour(hb.quietEndHour)}
            </span>
          </div>

          {hb.lastSummary && (
            <div
              style={{
                fontSize: 11.5,
                color: "var(--ink-secondary)",
                padding: "6px 8px",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 2,
                lineHeight: 1.4,
              }}
            >
              {hb.lastSummary}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
