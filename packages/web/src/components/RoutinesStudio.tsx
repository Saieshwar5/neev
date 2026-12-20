import React, { useEffect, useMemo, useState } from "react";
import type {
  AutonomySnapshot,
  ScheduleDeliveryMode,
  ScheduleEscalationPolicy,
  ScheduleIntervalSpec,
  ScheduleKind,
  ScheduleRule,
} from "@neev/core";
import { api } from "../api.ts";

type CadenceMode = "once" | "hourly" | "daily" | "weekly" | "monthly" | "adaptive";
type StopMode = "forever" | "until_date" | "max_runs" | "until_resolved";

interface BuilderDraft {
  editingId: string | null;
  name: string;
  prompt: string;
  cadence: CadenceMode;
  days: number[];
  weekdaysOnly: boolean;
  time: string;
  everyHrs: number;
  dom: number;
  onceDate: string;
  onceTime: string;
  delivery: ScheduleDeliveryMode;
  stopMode: StopMode;
  endDate: string;
  maxRuns: number;
  stopGoal: string;
  escalation: ScheduleEscalationPolicy;
  quiet: boolean;
}

const DOW_SHORT = ["S", "M", "T", "W", "T", "F", "S"] as const;
const DOW_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function isoDateLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function defaultTomorrowDate(): string {
  return isoDateLocal(new Date(Date.now() + 86_400_000));
}

function defaultNextWeekDate(): string {
  return isoDateLocal(new Date(Date.now() + 7 * 86_400_000));
}

function formatTime12(hhmm: string): string {
  const [hStr, mStr] = (hhmm || "09:00").split(":");
  const h24 = Number(hStr) || 0;
  const m = Number(mStr) || 0;
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

function formatNextRunShort(ts: number | null | undefined): string {
  if (!ts) return "Not scheduled";
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `Today, ${time}`;
  const tmrw = new Date(now);
  tmrw.setDate(now.getDate() + 1);
  if (
    d.getFullYear() === tmrw.getFullYear() &&
    d.getMonth() === tmrw.getMonth() &&
    d.getDate() === tmrw.getDate()
  ) {
    return `Tomorrow, ${time}`;
  }
  return `${DOW_NAMES[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}, ${time}`;
}

function formatRunChip(d: Date): string {
  const hh = d.getHours();
  const mm = d.getMinutes();
  const ampm = hh >= 12 ? "PM" : "AM";
  const h12 = hh % 12 || 12;
  return `${DOW_NAMES[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}, ${h12}:${String(mm).padStart(2, "0")} ${ampm}`;
}

async function autonomyApi<T = Record<string, unknown>>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(`/api/autonomy${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    throw new Error(typeof parsed.error === "string" ? parsed.error : `HTTP ${res.status}`);
  }
  return parsed as T;
}

function createEmptyDraft(): BuilderDraft {
  return {
    editingId: null,
    name: "",
    prompt: "",
    cadence: "weekly",
    days: [1, 3, 5],
    weekdaysOnly: true,
    time: "09:00",
    everyHrs: 4,
    dom: 1,
    onceDate: defaultTomorrowDate(),
    onceTime: "09:00",
    delivery: "always_chat",
    stopMode: "forever",
    endDate: defaultNextWeekDate(),
    maxRuns: 5,
    stopGoal: "",
    escalation: "auto_expire_silent",
    quiet: true,
  };
}

/** Infer visual cadence fields cleanly from an IntervalSpec or legacy 5-field cron expression. */
function inferTimingFromRule(s: Pick<ScheduleRule, "intervalSpec" | "cronExpr">): Pick<
  BuilderDraft,
  "cadence" | "days" | "weekdaysOnly" | "time" | "everyHrs" | "dom" | "onceDate" | "onceTime"
> {
  const base = createEmptyDraft();
  const spec = s.intervalSpec;
  if (spec) {
    const hh = String(spec.hour ?? 9).padStart(2, "0");
    const mm = String(spec.minute ?? 0).padStart(2, "0");
    const time = `${hh}:${mm}`;
    if (spec.mode === "once") {
      const dt = spec.runAt ? new Date(spec.runAt) : new Date(Date.now() + 86_400_000);
      return {
        ...base,
        cadence: "once",
        onceDate: isoDateLocal(dt),
        onceTime: `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`,
      };
    }
    if (spec.mode === "every_hours") {
      return { ...base, cadence: "hourly", everyHrs: Math.max(1, spec.everyN ?? 4) };
    }
    if (spec.mode === "every_minutes") {
      return { ...base, cadence: "hourly", everyHrs: Math.max(1, Math.round((spec.everyN ?? 60) / 60)) };
    }
    if (spec.mode === "daily") {
      return { ...base, cadence: "daily", weekdaysOnly: false, time };
    }
    if (spec.mode === "weekdays") {
      return { ...base, cadence: "daily", weekdaysOnly: true, time };
    }
    if (spec.mode === "weekly") {
      const days = Array.isArray(spec.weekdays) && spec.weekdays.length > 0 ? [...spec.weekdays].sort((a, b) => a - b) : [1];
      return { ...base, cadence: "weekly", days, time };
    }
    if (spec.mode === "monthly") {
      return { ...base, cadence: "monthly", dom: Math.max(1, Math.min(28, spec.dayOfMonth ?? 1)), time };
    }
    if (spec.mode === "agent_adaptive") {
      return { ...base, cadence: "adaptive", time };
    }
  }

  // Fallback: parse common 5-field cron (min hr dom mon dow) into clean visual controls
  const parts = (s.cronExpr || "").trim().split(/\s+/);
  if (parts.length === 5) {
    const [mPart, hPart, domPart, monPart, dowPart] = parts as [string, string, string, string, string];
    if (hPart.startsWith("*/")) {
      const n = Number(hPart.slice(2));
      if (Number.isFinite(n) && n >= 1) return { ...base, cadence: "hourly", everyHrs: n };
    }
    const min = Number(mPart);
    const hr = Number(hPart);
    if (Number.isFinite(min) && Number.isFinite(hr)) {
      const time = `${String(hr).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
      if (domPart !== "*" && monPart === "*" && dowPart === "*") {
        const dom = Number(domPart);
        if (Number.isFinite(dom)) return { ...base, cadence: "monthly", dom: Math.max(1, Math.min(28, dom)), time };
      }
      if (dowPart === "1-5") return { ...base, cadence: "daily", weekdaysOnly: true, time };
      if (dowPart === "*") return { ...base, cadence: "daily", weekdaysOnly: false, time };
      const parsedDays = dowPart
        .split(",")
        .flatMap((tok) => {
          if (tok.includes("-")) {
            const [a, b] = tok.split("-").map(Number);
            if (Number.isFinite(a) && Number.isFinite(b) && a !== undefined && b !== undefined) {
              const range: number[] = [];
              for (let x = a; x <= b; x++) range.push(x % 7);
              return range;
            }
          }
          const n = Number(tok);
          return Number.isFinite(n) ? [n % 7] : [];
        });
      if (parsedDays.length > 0) {
        return { ...base, cadence: "weekly", days: Array.from(new Set(parsedDays)).sort((a, b) => a - b), time };
      }
    }
  }
  return base;
}

export function describeDraftSchedule(d: Pick<
  BuilderDraft,
  "cadence" | "days" | "weekdaysOnly" | "time" | "everyHrs" | "dom" | "onceDate" | "onceTime"
>): string {
  if (d.cadence === "once") {
    const dt = new Date(`${d.onceDate}T${d.onceTime || "09:00"}:00`);
    if (Number.isNaN(dt.getTime())) return "Runs once";
    return `Runs once on ${DOW_NAMES[dt.getDay()]} ${MONTHS[dt.getMonth()]} ${dt.getDate()} at ${formatTime12(d.onceTime)}`;
  }
  if (d.cadence === "hourly") {
    return `Runs every ${d.everyHrs} hour${d.everyHrs === 1 ? "" : "s"}`;
  }
  if (d.cadence === "daily") {
    return d.weekdaysOnly
      ? `Runs every weekday (Mon–Fri) at ${formatTime12(d.time)}`
      : `Runs every day at ${formatTime12(d.time)}`;
  }
  if (d.cadence === "weekly") {
    const sorted = [...d.days].sort((a, b) => a - b);
    const key = sorted.join(",");
    const dayStr =
      key === "1,2,3,4,5"
        ? "every weekday"
        : key === "0,6"
          ? "every weekend"
          : key === "0,1,2,3,4,5,6"
            ? "every day"
            : `every ${sorted.map((x) => DOW_NAMES[x] ?? "Mon").join(", ")}`;
    return `Runs ${dayStr} at ${formatTime12(d.time)}`;
  }
  if (d.cadence === "monthly") {
    return `Runs monthly on the ${ordinal(d.dom)} at ${formatTime12(d.time)}`;
  }
  return "Adapts wake-up cadence automatically";
}

function describeScheduleRule(s: ScheduleRule): string {
  if (s.kind === "once" && s.nextRunAt) {
    return `One-time · ${formatNextRunShort(s.nextRunAt)}`;
  }
  return describeDraftSchedule(inferTimingFromRule(s));
}

function computeNextPreviewRuns(d: BuilderDraft, count = 3): Date[] {
  const now = new Date();
  const out: Date[] = [];
  const [hhRaw, mmRaw] = (d.time || "09:00").split(":");
  const hh = Number(hhRaw) || 0;
  const mm = Number(mmRaw) || 0;

  if (d.cadence === "once") {
    const dt = new Date(`${d.onceDate}T${d.onceTime || "09:00"}:00`);
    if (!Number.isNaN(dt.getTime())) out.push(dt);
    return out;
  }
  if (d.cadence === "hourly") {
    const stepMs = Math.max(1, d.everyHrs) * 3_600_000;
    const t = new Date(now.getTime() + stepMs);
    t.setMinutes(0, 0, 0);
    for (let i = 0; i < count; i++) out.push(new Date(t.getTime() + i * stepMs));
    return out;
  }
  if (d.cadence === "adaptive") {
    for (let i = 0; i < count; i++) {
      const dt = new Date(now.getTime() + (i + 1) * 3 * 86_400_000);
      dt.setHours(9, 0, 0, 0);
      out.push(dt);
    }
    return out;
  }
  if (d.cadence === "monthly") {
    let y = now.getFullYear();
    let m = now.getMonth();
    for (let tries = 0; tries < 18 && out.length < count; tries++) {
      const dt = new Date(y, m, Math.min(28, d.dom), hh, mm, 0, 0);
      if (dt > now) out.push(dt);
      m += 1;
      if (m > 11) {
        m = 0;
        y += 1;
      }
    }
    return out;
  }

  const allowedDays =
    d.cadence === "daily" ? (d.weekdaysOnly ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6]) : d.days;
  const cur = new Date(now);
  cur.setHours(hh, mm, 0, 0);
  if (cur <= now) cur.setDate(cur.getDate() + 1);
  for (let i = 0; i < 60 && out.length < count; i++) {
    if (allowedDays.includes(cur.getDay())) out.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

function buildApiPayloadFromDraft(d: BuilderDraft): Record<string, unknown> {
  const [hhRaw, mmRaw] = (d.time || "09:00").split(":");
  const hour = Math.max(0, Math.min(23, Number(hhRaw) || 0));
  const minute = Math.max(0, Math.min(59, Number(mmRaw) || 0));

  let intervalSpec: ScheduleIntervalSpec;
  if (d.cadence === "once") {
    const parsedTs = Date.parse(`${d.onceDate}T${d.onceTime || "09:00"}:00`);
    intervalSpec = {
      mode: "once",
      runAt: Number.isFinite(parsedTs) ? parsedTs : Date.now() + 86_400_000,
    };
  } else if (d.cadence === "hourly") {
    intervalSpec = { mode: "every_hours", everyN: Math.max(1, Math.min(336, d.everyHrs)), minute: 0 };
  } else if (d.cadence === "daily") {
    intervalSpec = d.weekdaysOnly ? { mode: "weekdays", hour, minute } : { mode: "daily", hour, minute };
  } else if (d.cadence === "weekly") {
    intervalSpec = { mode: "weekly", weekdays: d.days.length ? d.days : [1], hour, minute };
  } else if (d.cadence === "monthly") {
    intervalSpec = { mode: "monthly", dayOfMonth: Math.max(1, Math.min(28, d.dom)), hour, minute };
  } else {
    intervalSpec = { mode: "agent_adaptive", hour: 9, minute: 0 };
  }

  let kind: ScheduleKind = "recurring";
  if (d.cadence === "once") kind = "once";
  else if (d.stopMode === "until_resolved" || d.stopGoal.trim()) kind = "until_resolved";
  else if (d.cadence === "adaptive" || d.delivery === "diff_only") kind = "strategic_monitor";

  const expiresAt =
    d.cadence !== "once" && d.stopMode === "until_date" && d.endDate
      ? Date.parse(`${d.endDate}T23:59:59`)
      : null;
  const maxRuns = d.cadence !== "once" && d.stopMode === "max_runs" ? Math.max(1, d.maxRuns) : null;
  const stopCondition =
    d.cadence !== "once" && d.stopMode === "until_resolved" && d.stopGoal.trim() ? d.stopGoal.trim() : null;

  return {
    name: d.name.trim(),
    prompt: d.prompt.trim() || d.name.trim(),
    description: describeDraftSchedule(d),
    kind,
    intervalSpec,
    deliveryMode: d.delivery,
    expiresAt: expiresAt && Number.isFinite(expiresAt) ? expiresAt : null,
    maxRuns,
    stopCondition,
    escalationPolicy: d.escalation,
    respectQuietHours: d.quiet,
  };
}

const STARTER_RECIPES: {
  id: string;
  label: string;
  apply: () => Partial<BuilderDraft>;
}[] = [
  {
    id: "morning",
    label: "☀️ Weekday Morning Brief",
    apply: () => ({
      name: "Weekday Morning Brief",
      prompt: "Summarize urgent emails, today's calendar, and open priorities in 5 crisp bullets.",
      cadence: "daily",
      weekdaysOnly: true,
      time: "08:30",
      delivery: "always_chat",
      stopMode: "forever",
      stopGoal: "",
    }),
  },
  {
    id: "competitor",
    label: "🔭 Competitor Radar",
    apply: () => ({
      name: "Competitor Pricing Radar",
      prompt: "Check top competitors for pricing, launches, or promos. Stay completely silent unless something changed.",
      cadence: "weekly",
      days: [1, 4],
      time: "10:00",
      delivery: "diff_only",
      stopMode: "forever",
      stopGoal: "",
    }),
  },
  {
    id: "followup",
    label: "⏳ Client Follow-Up",
    apply: () => ({
      name: "Client Invoice Follow-Up",
      prompt: "Check Gmail for payment confirmation. If still unpaid, draft a polite reminder and ask me before sending.",
      cadence: "daily",
      weekdaysOnly: true,
      time: "11:00",
      delivery: "draft_and_ask",
      stopMode: "until_resolved",
      stopGoal: "Client confirms payment",
    }),
  },
  {
    id: "monthly",
    label: "📊 Monthly Spend Digest",
    apply: () => ({
      name: "Monthly Spend & API Digest",
      prompt: "Review monthly cloud, software, and AI API spend, flag spikes, and highlight easy savings.",
      cadence: "monthly",
      dom: 1,
      time: "09:00",
      delivery: "always_chat",
      stopMode: "forever",
      stopGoal: "",
    }),
  },
  {
    id: "once",
    label: "⏰ One-Time Reminder",
    apply: () => ({
      name: "One-Time Reminder",
      prompt: "Remind me about this upcoming deadline and pull any relevant notes or emails.",
      cadence: "once",
      onceDate: defaultTomorrowDate(),
      onceTime: "10:00",
      delivery: "always_chat",
      stopMode: "forever",
      stopGoal: "",
    }),
  },
];

export interface RoutinesStudioProps {
  agentName: string;
  autonomy: AutonomySnapshot;
  autonomousPaused: boolean;
  initialDraftTitle?: string | null;
  onConsumedDraftTitle?: () => void;
  onOpenSettingsTab: () => void;
  onFlash: (msg: string) => Promise<void> | void;
  onRefresh: () => void;
}

export function RoutinesStudio(props: RoutinesStudioProps) {
  const [filter, setFilter] = useState<"active" | "paused" | "history">("active");
  const [builderOpen, setBuilderOpen] = useState<boolean>(() => {
    const customCount = props.autonomy.schedules.filter((s) => !s.builtinAction).length;
    return customCount === 0;
  });
  const [draft, setDraft] = useState<BuilderDraft>(() => createEmptyDraft());
  const [magicInput, setMagicInput] = useState("");
  const [magicBusy, setMagicBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stopExpanded, setStopExpanded] = useState(false);

  // If opened from a Needs Me "Set up schedule" suggestion, pre-fill and expand cleanly
  useEffect(() => {
    if (!props.initialDraftTitle) return;
    const title = props.initialDraftTitle.trim();
    if (!title) return;
    setBuilderOpen(true);
    setMagicInput(title);
    setDraft((prev) => ({
      ...createEmptyDraft(),
      name: title,
      prompt: prev.prompt || title,
    }));
    props.onConsumedDraftTitle?.();
  }, [props.initialDraftTitle]);

  const statusOf = (s: ScheduleRule) => s.status ?? (s.enabled ? "active" : "paused");
  const activeList = props.autonomy.schedules.filter((s) => s.enabled && statusOf(s) === "active");
  const pausedList = props.autonomy.schedules.filter(
    (s) => !s.enabled && statusOf(s) !== "resolved" && statusOf(s) !== "expired",
  );
  const historyList = props.autonomy.schedules.filter(
    (s) => statusOf(s) === "resolved" || statusOf(s) === "expired",
  );
  const visibleList = filter === "active" ? activeList : filter === "paused" ? pausedList : historyList;

  const liveSentence = useMemo(() => describeDraftSchedule(draft), [draft]);
  const nextRuns = useMemo(() => computeNextPreviewRuns(draft, 3), [draft]);

  const hb = props.autonomy.heartbeat;
  const triageOn = hb.proactiveTriageEnabled !== false && !props.autonomousPaused;
  const activeSources = (hb.proactiveSources ?? ["gmail", "calendar", "github"])
    .map((s) => (s === "github" ? "GitHub" : s[0]!.toUpperCase() + s.slice(1)))
    .join(" · ");

  function openNewBuilder() {
    setDraft(createEmptyDraft());
    setMagicInput("");
    setStopExpanded(false);
    setBuilderOpen(true);
  }

  function openEditBuilder(s: ScheduleRule) {
    const timing = inferTimingFromRule(s);
    const stopMode: StopMode = s.stopCondition
      ? "until_resolved"
      : s.expiresAt
        ? "until_date"
        : s.maxRuns
          ? "max_runs"
          : "forever";
    setDraft({
      editingId: s.id,
      name: s.name,
      prompt: s.prompt,
      ...timing,
      delivery: s.deliveryMode === "silent_log" ? "diff_only" : s.deliveryMode ?? "always_chat",
      stopMode,
      endDate: s.expiresAt ? isoDateLocal(new Date(s.expiresAt)) : defaultNextWeekDate(),
      maxRuns: s.maxRuns ?? 5,
      stopGoal: s.stopCondition ?? "",
      escalation: s.escalationPolicy ?? "auto_expire_silent",
      quiet: s.respectQuietHours !== false,
    });
    setMagicInput("");
    setStopExpanded(stopMode !== "forever");
    setBuilderOpen(true);
  }

  async function handleMagicFill() {
    const raw = magicInput.trim();
    if (!raw) return;
    setMagicBusy(true);
    try {
      const next: BuilderDraft = {
        ...draft,
        name: raw.length > 52 ? `${raw.slice(0, 52)}…` : raw,
        prompt: raw,
      };
      let parsedFromServer = false;
      try {
        const res = await autonomyApi<{
          ok?: boolean;
          intervalSpec?: ScheduleIntervalSpec;
          deliveryMode?: ScheduleDeliveryMode;
          expiresAt?: number | null;
          maxRuns?: number | null;
          stopCondition?: string | null;
        }>("/schedules/parse", "POST", { when: raw });
        if (res.ok && res.intervalSpec) {
          parsedFromServer = true;
          const inferred = inferTimingFromRule({
            cronExpr: "",
            intervalSpec: res.intervalSpec,
          });
          Object.assign(next, inferred);
          if (res.deliveryMode && res.deliveryMode !== "silent_log") {
            next.delivery = res.deliveryMode;
          }
          if (res.stopCondition) {
            next.stopMode = "until_resolved";
            next.stopGoal = res.stopCondition;
            setStopExpanded(true);
          } else if (res.expiresAt) {
            next.stopMode = "until_date";
            next.endDate = isoDateLocal(new Date(res.expiresAt));
            setStopExpanded(true);
          } else if (res.maxRuns) {
            next.stopMode = "max_runs";
            next.maxRuns = res.maxRuns;
            setStopExpanded(true);
          }
        }
      } catch {
        // Fall through cleanly to local heuristic parser
      }

      if (!parsedFromServer) {
        const lower = raw.toLowerCase();
        const tm =
          /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(lower) ||
          /\bat\s+(\d{1,2}):(\d{2})\b/i.exec(lower);
        if (tm) {
          let h = Number(tm[1]);
          const m = Number(tm[2] || 0);
          const ap = (tm[3] || "").toLowerCase();
          if (ap === "pm" && h < 12) h += 12;
          if (ap === "am" && h === 12) h = 0;
          const hhmm = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
          next.time = hhmm;
          next.onceTime = hhmm;
        }
        const hrs = /every\s+(\d+)\s*(?:hr|hour)/i.exec(lower);
        const dayHits: number[] = [];
        const dayTokens: [string, number][] = [
          ["sun", 0],
          ["mon", 1],
          ["tue", 2],
          ["wed", 3],
          ["thu", 4],
          ["fri", 5],
          ["sat", 6],
        ];
        for (const [tok, idx] of dayTokens) {
          if (new RegExp(`\\b${tok}[a-z]*\\b`, "i").test(lower)) dayHits.push(idx);
        }
        if (hrs) {
          next.cadence = "hourly";
          next.everyHrs = Math.max(1, Number(hrs[1]));
        } else if (/\btomorrow\b|\bonce\b|\bremind me on\b/.test(lower)) {
          next.cadence = "once";
          next.onceDate = defaultTomorrowDate();
        } else if (/\bmonthly\b|\b1st\b|\b15th\b/.test(lower)) {
          next.cadence = "monthly";
          const dm = /\b(\d{1,2})(?:st|nd|rd|th)\b/.exec(lower);
          next.dom = dm ? Math.max(1, Math.min(28, Number(dm[1]))) : 1;
        } else if (dayHits.length > 0) {
          next.cadence = "weekly";
          next.days = dayHits;
        } else if (/\bweekday/.test(lower)) {
          next.cadence = "daily";
          next.weekdaysOnly = true;
        } else if (/\bdaily\b|\bevery\s+day\b/.test(lower)) {
          next.cadence = "daily";
          next.weekdaysOnly = false;
        }
        if (/only\s+(?:if|when|message|ping|alert).*chang|quiet unless/i.test(lower)) {
          next.delivery = "diff_only";
        } else if (/draft|ask before/i.test(lower)) {
          next.delivery = "draft_and_ask";
        }
      }

      setDraft(next);
      await props.onFlash("Auto-filled visual controls — verify the days & time below, then click Save.");
    } finally {
      setMagicBusy(false);
    }
  }

  async function handleSaveRoutine(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.name.trim() || saving) return;
    setSaving(true);
    try {
      const payload = buildApiPayloadFromDraft(draft);
      if (draft.editingId) {
        await autonomyApi(`/schedules/${encodeURIComponent(draft.editingId)}`, "PATCH", payload);
        await props.onFlash(`Updated "${draft.name.trim()}" — ${describeDraftSchedule(draft)}.`);
      } else {
        await autonomyApi("/schedules", "POST", payload);
        await props.onFlash(`Created "${draft.name.trim()}" — ${describeDraftSchedule(draft)}.`);
      }
      setBuilderOpen(false);
      setDraft(createEmptyDraft());
      setMagicInput("");
      props.onRefresh();
    } catch (err) {
      await props.onFlash(err instanceof Error ? err.message : "Could not save routine.");
    } finally {
      setSaving(false);
    }
  }

  const stopSummaryTag =
    draft.cadence === "once"
      ? "Runs once"
      : draft.stopMode === "until_date"
        ? `Stops after ${draft.endDate}`
        : draft.stopMode === "max_runs"
          ? `Stops after ${draft.maxRuns} runs`
          : draft.stopMode === "until_resolved"
            ? "Stops when goal is resolved"
            : "Runs forever";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* COMPACT HEADER BAR: Proactive Inbox Status Pill + Primary "+ New Routine" Button */}
      <div className="rt-top-bar">
        <div className="rt-live-pill">
          <span className={`rt-dot ${triageOn ? "is-on" : ""}`} />
          <span>
            <strong>Proactive Inbox:</strong>{" "}
            {props.autonomousPaused
              ? "Paused globally"
              : triageOn
                ? `${activeSources} · Draft-only`
                : "Off"}
          </span>
          <button
            type="button"
            className="rt-link-btn"
            onClick={props.onOpenSettingsTab}
          >
            Tune
          </button>
        </div>

        <button
          type="button"
          className="neev-btn neev-btn-accent"
          style={{ padding: "6px 13px", fontSize: 12.5, fontWeight: 650 }}
          onClick={() => (builderOpen && !draft.editingId ? setBuilderOpen(false) : openNewBuilder())}
        >
          {builderOpen && !draft.editingId ? "Close Builder" : "+ New Routine"}
        </button>
      </div>

      {/* FOCUSED VISUAL ROUTINE BUILDER (New or Edit) */}
      {builderOpen && (
        <form className="os-card rt-builder-card" onSubmit={(e) => void handleSaveRoutine(e)}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 700 }}>
                {draft.editingId ? "Edit Routine" : "New Routine"}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                Describe it in English to auto-fill, pick a starter recipe, or dial in exact days &amp; time visually.
              </div>
            </div>
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => {
                setBuilderOpen(false);
                setDraft(createEmptyDraft());
              }}
            >
              ✕
            </button>
          </div>

          {/* Unified Magic-Fill Bar + Starter Recipes */}
          {!draft.editingId && (
            <div className="rt-magic-box">
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <input
                  className="neev-input"
                  style={{ flex: "1 1 240px", fontSize: 12.5, background: "var(--bg-elevated)" }}
                  placeholder='✨ Quick fill: "Every Mon, Wed, Fri at 9am check competitor prices, only ping if changed"'
                  value={magicInput}
                  onChange={(e) => setMagicInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleMagicFill();
                    }
                  }}
                />
                <button
                  type="button"
                  className="neev-btn"
                  style={{ padding: "5px 11px", fontSize: 12, whiteSpace: "nowrap" }}
                  disabled={magicBusy || !magicInput.trim()}
                  onClick={() => void handleMagicFill()}
                >
                  {magicBusy ? "Filling…" : "✨ Auto-fill controls"}
                </button>
              </div>
              <div className="rt-recipe-row">
                <span style={{ fontSize: 11, color: "var(--ink-muted)", marginRight: 2 }}>Starters:</span>
                {STARTER_RECIPES.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    className="rt-chip"
                    onClick={() => {
                      const patch = rec.apply();
                      setDraft((prev) => ({ ...prev, ...patch }));
                      setStopExpanded(Boolean(patch.stopMode && patch.stopMode !== "forever"));
                    }}
                  >
                    {rec.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* STEP 1: WHAT */}
          <div className="rt-step-block">
            <div className="rt-step-label">1. What should {props.agentName} do?</div>
            <input
              className="neev-input"
              placeholder='Routine name (e.g. "Weekday Morning Brief" or "Competitor Price Radar")'
              value={draft.name}
              onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
            />
            <textarea
              className="neev-input"
              rows={2}
              style={{ resize: "vertical", minHeight: 58, fontSize: 12.5, lineHeight: 1.48 }}
              placeholder={`Instructions for ${props.agentName} on each wake-up…`}
              value={draft.prompt}
              onChange={(e) => setDraft((p) => ({ ...p, prompt: e.target.value }))}
            />
          </div>

          {/* STEP 2: WHEN */}
          <div className="rt-step-block">
            <div className="rt-step-label">2. When should {props.agentName} wake up?</div>

            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {(
                [
                  { id: "once", label: "Once" },
                  { id: "hourly", label: "Every N Hours" },
                  { id: "daily", label: "Daily" },
                  { id: "weekly", label: "Weekly" },
                  { id: "monthly", label: "Monthly" },
                  { id: "adaptive", label: "✨ Agent Decides" },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`studio-pill ${draft.cadence === c.id ? "is-active" : ""}`}
                  style={{ padding: "5px 11px", fontSize: 12 }}
                  onClick={() => setDraft((p) => ({ ...p, cadence: c.id }))}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="rt-picker-panel">
              {/* ONCE */}
              {draft.cadence === "once" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>Quick pick:</span>
                    {[
                      {
                        label: "Today 6:00 PM",
                        set: () => ({ onceDate: isoDateLocal(new Date()), onceTime: "18:00" }),
                      },
                      {
                        label: "Tomorrow 9:00 AM",
                        set: () => ({ onceDate: defaultTomorrowDate(), onceTime: "09:00" }),
                      },
                      {
                        label: "Next Monday 9:00 AM",
                        set: () => {
                          const d = new Date();
                          const delta = (8 - d.getDay()) % 7 || 7;
                          d.setDate(d.getDate() + delta);
                          return { onceDate: isoDateLocal(d), onceTime: "09:00" };
                        },
                      },
                      {
                        label: "In 3 days",
                        set: () => {
                          const d = new Date();
                          d.setDate(d.getDate() + 3);
                          return { onceDate: isoDateLocal(d), onceTime: "10:00" };
                        },
                      },
                    ].map((q) => (
                      <button
                        key={q.label}
                        type="button"
                        className="rt-chip"
                        onClick={() => setDraft((p) => ({ ...p, ...q.set() }))}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                    <label className="rt-inline-field">
                      <span>Date</span>
                      <input
                        type="date"
                        className="neev-input"
                        style={{ width: 152, padding: "5px 8px", fontSize: 12 }}
                        value={draft.onceDate}
                        onChange={(e) => setDraft((p) => ({ ...p, onceDate: e.target.value }))}
                      />
                    </label>
                    <label className="rt-inline-field">
                      <span>Time</span>
                      <input
                        type="time"
                        className="neev-input"
                        style={{ width: 118, padding: "5px 8px", fontSize: 12 }}
                        value={draft.onceTime}
                        onChange={(e) => setDraft((p) => ({ ...p, onceTime: e.target.value }))}
                      />
                    </label>
                  </div>
                </div>
              )}

              {/* HOURLY */}
              {draft.cadence === "hourly" && (
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap", alignItems: "center" }}>
                  <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>Run every</span>
                  {[2, 4, 6, 12].map((h) => (
                    <button
                      key={h}
                      type="button"
                      className={`studio-pill ${draft.everyHrs === h ? "is-active" : ""}`}
                      style={{ padding: "4px 10px", fontSize: 12 }}
                      onClick={() => setDraft((p) => ({ ...p, everyHrs: h }))}
                    >
                      {h}h
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={336}
                    className="neev-input tabular"
                    style={{ width: 68, padding: "4px 8px", fontSize: 12, textAlign: "center" }}
                    value={draft.everyHrs}
                    onChange={(e) => setDraft((p) => ({ ...p, everyHrs: Math.max(1, Number(e.target.value) || 1) }))}
                  />
                  <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    hour{draft.everyHrs === 1 ? "" : "s"}
                  </span>
                </div>
              )}

              {/* DAILY */}
              {draft.cadence === "daily" && (
                <label style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12.5, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={draft.weekdaysOnly}
                    onChange={(e) => setDraft((p) => ({ ...p, weekdaysOnly: e.target.checked }))}
                  />
                  <span>Weekdays only (Monday – Friday)</span>
                </label>
              )}

              {/* WEEKLY — Circular S M T W T F S Picker */}
              {draft.cadence === "weekly" && (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {DOW_SHORT.map((lbl, dow) => {
                      const on = draft.days.includes(dow);
                      return (
                        <button
                          key={`${lbl}-${dow}`}
                          type="button"
                          title={DOW_NAMES[dow]}
                          aria-pressed={on}
                          className={`rt-day-circle ${on ? "is-active" : ""}`}
                          onClick={() => {
                            setDraft((p) => {
                              const next = on
                                ? p.days.filter((x) => x !== dow)
                                : [...p.days, dow].sort((a, b) => a - b);
                              return { ...p, days: next.length > 0 ? next : [dow] };
                            });
                          }}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {[
                      { label: "Weekdays", days: [1, 2, 3, 4, 5] },
                      { label: "Mon/Wed/Fri", days: [1, 3, 5] },
                      { label: "Weekends", days: [0, 6] },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="rt-chip"
                        onClick={() => setDraft((p) => ({ ...p, days: preset.days }))}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* MONTHLY — Visual 1–28 Mini Calendar Grid */}
              {draft.cadence === "monthly" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>Pick day of month:</span>
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {[
                        { label: "1st", dom: 1 },
                        { label: "15th", dom: 15 },
                        { label: "End of month (28th)", dom: 28 },
                      ].map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          className={`rt-chip ${draft.dom === p.dom ? "is-active" : ""}`}
                          onClick={() => setDraft((prev) => ({ ...prev, dom: p.dom }))}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="rt-cal-grid">
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((day) => (
                      <button
                        key={day}
                        type="button"
                        className={`rt-cal-cell tabular ${draft.dom === day ? "is-active" : ""}`}
                        onClick={() => setDraft((prev) => ({ ...prev, dom: day }))}
                      >
                        {day}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* AGENT ADAPTIVE */}
              {draft.cadence === "adaptive" && (
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
                  <strong>✨ {props.agentName} adapts wake-up cadence automatically.</strong> Starts checking every few days, speeds up when active changes appear, and backs off when things are quiet.
                </div>
              )}

              {/* SHARED TIME PICKER ROW (Daily / Weekly / Monthly) */}
              {(draft.cadence === "daily" || draft.cadence === "weekly" || draft.cadence === "monthly") && (
                <div className="rt-time-row">
                  <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>At time:</span>
                  <input
                    type="time"
                    className="neev-input tabular"
                    style={{ width: 118, padding: "4px 8px", fontSize: 12 }}
                    value={draft.time}
                    onChange={(e) => setDraft((p) => ({ ...p, time: e.target.value }))}
                  />
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {[
                      ["08:30", "8:30 AM"],
                      ["09:00", "9:00 AM"],
                      ["12:30", "12:30 PM"],
                      ["18:00", "6:00 PM"],
                      ["21:00", "9:00 PM"],
                    ].map(([val, lbl]) => (
                      <button
                        key={val}
                        type="button"
                        className={`rt-chip ${draft.time === val ? "is-active" : ""}`}
                        onClick={() => setDraft((p) => ({ ...p, time: val! }))}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* LIVE HUMAN PROOF BAR + NEXT 3 WAKE-UPS */}
            <div className="rt-proof-bar">
              <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 620 }}>
                <span className="rt-dot is-on" />
                <span>{liveSentence}</span>
              </div>
              {nextRuns.length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 11.5, color: "var(--ink-muted)" }}>
                  <span>Next wake-ups:</span>
                  {nextRuns.map((d, idx) => (
                    <span key={idx} className="neev-badge tabular" style={{ fontSize: 11, color: "var(--ink-primary)" }}>
                      {formatRunChip(d)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* STEP 3: HOW TO REPORT BACK + OPTIONAL STOP RULES */}
          <div className="rt-step-block">
            <div className="rt-step-label">3. How should {props.agentName} report back?</div>
            <div className="rt-delivery-grid">
              {(
                [
                  {
                    id: "always_chat",
                    title: "💬 Message me in chat",
                    desc: "Posts every time it runs (briefs, reminders).",
                  },
                  {
                    id: "diff_only",
                    title: "🤫 Quiet unless changed",
                    desc: "Stays silent if nothing new happened.",
                  },
                  {
                    id: "draft_and_ask",
                    title: "✉️ Draft & ask first",
                    desc: "Prepares drafts for your 1-click sign-off.",
                  },
                ] as const
              ).map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className={`rt-delivery-card ${draft.delivery === card.id ? "is-active" : ""}`}
                  onClick={() => setDraft((p) => ({ ...p, delivery: card.id }))}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 650 }}>{card.title}</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>{card.desc}</div>
                </button>
              ))}
            </div>

            <details
              className="rt-stop-disclosure"
              open={stopExpanded}
              onToggle={(e) => setStopExpanded((e.currentTarget as HTMLDetailsElement).open)}
            >
              <summary>
                <span>When to stop &amp; quiet hours</span>
                <span style={{ color: "var(--ink-muted)", fontWeight: 400, marginLeft: 6 }}>
                  · {stopSummaryTag} · {draft.quiet ? "Respects quiet hours" : "24/7"}
                </span>
              </summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border-subtle)" }}>
                {draft.cadence !== "once" && (
                  <>
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {(
                        [
                          { id: "forever", label: "♾️ Forever" },
                          { id: "until_date", label: "📅 Until a date" },
                          { id: "max_runs", label: "🔢 After N runs" },
                          { id: "until_resolved", label: "🎯 Until goal is done" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`studio-pill ${draft.stopMode === opt.id ? "is-active" : ""}`}
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => setDraft((p) => ({ ...p, stopMode: opt.id }))}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {draft.stopMode === "until_date" && (
                      <label className="rt-inline-field">
                        <span>Stop after</span>
                        <input
                          type="date"
                          className="neev-input"
                          style={{ width: 152, padding: "4px 8px", fontSize: 12 }}
                          value={draft.endDate}
                          onChange={(e) => setDraft((p) => ({ ...p, endDate: e.target.value }))}
                        />
                      </label>
                    )}

                    {draft.stopMode === "max_runs" && (
                      <label className="rt-inline-field">
                        <span>Stop after</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          className="neev-input tabular"
                          style={{ width: 68, padding: "4px 8px", fontSize: 12, textAlign: "center" }}
                          value={draft.maxRuns}
                          onChange={(e) => setDraft((p) => ({ ...p, maxRuns: Math.max(1, Number(e.target.value) || 1) }))}
                        />
                        <span>wake-ups</span>
                      </label>
                    )}

                    {draft.stopMode === "until_resolved" && (
                      <input
                        className="neev-input"
                        style={{ fontSize: 12 }}
                        placeholder='Auto-stop when… (e.g. "I pick an event" or "Client pays Invoice #1042")'
                        value={draft.stopGoal}
                        onChange={(e) => setDraft((p) => ({ ...p, stopGoal: e.target.value }))}
                      />
                    )}

                    {draft.stopMode !== "forever" && (
                      <label className="rt-inline-field">
                        <span>If limit hits</span>
                        <select
                          className="neev-input"
                          style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
                          value={draft.escalation}
                          onChange={(e) => setDraft((p) => ({ ...p, escalation: e.target.value as ScheduleEscalationPolicy }))}
                        >
                          <option value="auto_expire_silent">Auto-close silently</option>
                          <option value="escalate_needs_me">Escalate to Needs Me</option>
                          <option value="summary_in_chat">Post wrap-up in chat</option>
                        </select>
                      </label>
                    )}
                  </>
                )}

                <label style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={draft.quiet}
                    onChange={(e) => setDraft((p) => ({ ...p, quiet: e.target.checked }))}
                  />
                  <span>Respect quiet hours (hold overnight messages until morning)</span>
                </label>
              </div>
            </details>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", paddingTop: 6, borderTop: "1px solid var(--border-subtle)" }}>
            <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              External sends &amp; money actions always pause behind ActionGate for your sign-off.
            </span>
            <div style={{ display: "flex", gap: 7 }}>
              <button
                type="button"
                className="neev-btn"
                style={{ padding: "6px 12px", fontSize: 12 }}
                onClick={() => {
                  setBuilderOpen(false);
                  setDraft(createEmptyDraft());
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="neev-btn neev-btn-accent"
                style={{ padding: "6px 16px", fontSize: 12.5, fontWeight: 650 }}
                disabled={saving || !draft.name.trim()}
              >
                {saving ? "Saving…" : draft.editingId ? "Update Routine" : "Save Routine"}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* ROUTINES LIST (Clean, Scannable, List-First) */}
      <section className="os-section">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
          <h3 className="os-section-title" style={{ marginBottom: 0 }}>Your routines</h3>
          <div style={{ display: "flex", gap: 5 }}>
            {(
              [
                { id: "active", label: `Active (${activeList.length})` },
                { id: "paused", label: `Paused (${pausedList.length})` },
                { id: "history", label: `History (${historyList.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`studio-pill ${filter === tab.id ? "is-active" : ""}`}
                style={{ padding: "3px 9px", fontSize: 11.5 }}
                onClick={() => setFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {visibleList.length === 0 ? (
          <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            {filter === "active"
              ? `No active routines yet. Click "+ New Routine" above or ask ${props.agentName} in chat.`
              : filter === "paused"
                ? "No paused or snoozed routines."
                : "No completed or expired routines yet."}
          </div>
        ) : (
          visibleList.map((s) => {
            const isAgent = s.createdBy === "agent";
            const isBuiltin = Boolean(s.builtinAction);
            const st = statusOf(s);
            const runs = s.recentRuns ?? [];
            const stateEntries = s.stateJson ? Object.entries(s.stateJson) : [];
            const canResolve = !isBuiltin && st === "active" && s.kind !== "recurring";
            const deliveryLabel =
              s.deliveryMode === "diff_only"
                ? "🤫 Quiet unless changed"
                : s.deliveryMode === "draft_and_ask"
                  ? "✉️ Draft & ask"
                  : s.deliveryMode === "silent_log"
                    ? "🗂 Silent"
                    : "💬 Chat";

            return (
              <div key={s.id} className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 14, fontWeight: 660 }}>{s.name}</span>
                      {isAgent && (
                        <span className="neev-badge" style={{ color: "var(--agent-accent)", fontSize: 10.5 }}>
                          ✦ by {props.agentName}
                        </span>
                      )}
                      {isBuiltin && (
                        <span className="neev-badge" style={{ fontSize: 10.5 }}>
                          System
                        </span>
                      )}
                      {!isBuiltin && (
                        <span className="neev-badge" style={{ fontSize: 10.5 }}>
                          {deliveryLabel}
                        </span>
                      )}
                      {s.stopCondition && (
                        <span className="neev-badge" style={{ fontSize: 10.5 }}>
                          🎯 {s.stopCondition.slice(0, 40)}
                        </span>
                      )}
                      {s.expiresAt && (
                        <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>
                          📅 Until {new Date(s.expiresAt).toLocaleDateString([], { month: "short", day: "numeric" })}
                        </span>
                      )}
                      {s.maxRuns && (
                        <span className="neev-badge tabular" style={{ fontSize: 10.5 }}>
                          {s.runCount}/{s.maxRuns} runs
                        </span>
                      )}
                    </div>

                    {s.prompt && !isBuiltin && (
                      <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 3, lineHeight: 1.4 }}>
                        {s.prompt.length > 140 ? `${s.prompt.slice(0, 140)}…` : s.prompt}
                      </div>
                    )}

                    <div className="tabular" style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                      <strong style={{ color: "var(--ink-primary)", fontWeight: 560 }}>{describeScheduleRule(s)}</strong>
                      {" · "}
                      {st === "resolved"
                        ? `Resolved${s.resolvedNote ? `: ${s.resolvedNote}` : ""}`
                        : st === "expired"
                          ? "Ended"
                          : s.snoozedUntil && s.snoozedUntil > Date.now()
                            ? `Snoozed until ${formatNextRunShort(s.snoozedUntil)}`
                            : s.enabled
                              ? `Next: ${formatNextRunShort(s.nextRunAt)}`
                              : "Paused"}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="neev-btn"
                      style={{ padding: "4px 10px", fontSize: 11.5 }}
                      onClick={async () => {
                        const res = await autonomyApi<{ note?: string; message?: string }>(
                          `/schedules/${encodeURIComponent(s.id)}/run`,
                          "POST",
                          { force: true },
                        );
                        props.onRefresh();
                        await props.onFlash(res.note || res.message || `Ran "${s.name}".`);
                      }}
                    >
                      ▶ Run
                    </button>

                    {!isBuiltin && (
                      <button
                        type="button"
                        className="neev-btn"
                        style={{ padding: "4px 10px", fontSize: 11.5 }}
                        onClick={() => openEditBuilder(s)}
                      >
                        Edit
                      </button>
                    )}

                    {st === "active" && !isBuiltin && (
                      <button
                        type="button"
                        className="neev-btn"
                        style={{ padding: "4px 9px", fontSize: 11.5 }}
                        title="Snooze for 24 hours"
                        onClick={async () => {
                          await autonomyApi(`/schedules/${encodeURIComponent(s.id)}/snooze`, "POST", { hours: 24 });
                          props.onRefresh();
                          await props.onFlash(`Snoozed "${s.name}" for 24h.`);
                        }}
                      >
                        +1d
                      </button>
                    )}

                    {canResolve && (
                      <button
                        type="button"
                        className="neev-btn"
                        style={{ padding: "4px 9px", fontSize: 11.5, color: "var(--pigment-emerald)" }}
                        title="Mark goal complete and close this follow-up"
                        onClick={async () => {
                          await autonomyApi(`/schedules/${encodeURIComponent(s.id)}/resolve`, "POST", {
                            note: "Marked done by founder",
                          });
                          props.onRefresh();
                          await props.onFlash(`Resolved "${s.name}".`);
                        }}
                      >
                        ✓ Done
                      </button>
                    )}

                    {st !== "resolved" && st !== "expired" && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={s.enabled}
                        className={`os-switch ${s.enabled ? "is-on" : ""}`}
                        onClick={async () => {
                          await autonomyApi(`/schedules/${encodeURIComponent(s.id)}`, "PATCH", {
                            enabled: !s.enabled,
                            status: !s.enabled ? "active" : "paused",
                          });
                          props.onRefresh();
                        }}
                        title={s.enabled ? "Pause routine" : "Resume routine"}
                      >
                        <i />
                      </button>
                    )}

                    {!isBuiltin && (
                      <button
                        type="button"
                        className="micro-action-btn"
                        title="Delete routine"
                        onClick={async () => {
                          await autonomyApi(`/schedules/${encodeURIComponent(s.id)}`, "DELETE");
                          props.onRefresh();
                          await props.onFlash(`Deleted "${s.name}".`);
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                {(runs.length > 0 || stateEntries.length > 0) && (
                  <details style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    <summary style={{ cursor: "pointer", userSelect: "none" }}>
                      {runs.length > 0 ? `Recent wake-ups (${runs.length})` : "Tracked memory"}
                      {stateEntries.length > 0 ? ` · ${stateEntries.length} state key(s)` : ""}
                    </summary>
                    <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6, paddingLeft: 8, borderLeft: "2px solid var(--border-subtle)" }}>
                      {stateEntries.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                          {stateEntries.slice(0, 6).map(([k, v]) => (
                            <span key={k} className="neev-badge tabular" style={{ fontSize: 10.5 }}>
                              {k}:{" "}
                              {typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                                ? String(v).slice(0, 48)
                                : JSON.stringify(v).slice(0, 48)}
                            </span>
                          ))}
                        </div>
                      )}
                      {runs.slice(0, 5).map((r) => (
                        <div key={r.id} className="tabular" style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 11.5 }}>
                          <span style={{ opacity: 0.72, flexShrink: 0 }}>
                            {new Date(r.ranAt).toLocaleString([], {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          <span className="neev-badge" style={{ fontSize: 10 }}>
                            {r.outcome}
                          </span>
                          <span style={{ color: "var(--ink-primary)", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {r.summary}
                          </span>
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
    </div>
  );
}

export interface QuietHoursAndLogPanelProps {
  agentName: string;
  autonomy: AutonomySnapshot;
  autonomousPaused: boolean;
  onFlash: (msg: string) => Promise<void> | void;
  onRefresh: () => void;
}

export function QuietHoursAndLogPanel(props: QuietHoursAndLogPanelProps) {
  const hb = props.autonomy.heartbeat;
  const triageOn = hb.proactiveTriageEnabled !== false;
  const activeSources = new Set(hb.proactiveSources ?? ["gmail", "calendar", "github"]);
  const sourceDefs: { id: "gmail" | "calendar" | "github"; label: string }[] = [
    { id: "gmail", label: "Gmail" },
    { id: "calendar", label: "Calendar" },
    { id: "github", label: "GitHub" },
  ];

  const recentActivity = useMemo(() => {
    const items: {
      id: string;
      scheduleName: string;
      ranAt: number;
      outcome: string;
      summary: string;
    }[] = [];
    for (const s of props.autonomy.schedules) {
      for (const r of s.recentRuns ?? []) {
        items.push({
          id: r.id,
          scheduleName: s.name,
          ranAt: r.ranAt,
          outcome: r.outcome,
          summary: r.summary,
        });
      }
    }
    return items.sort((a, b) => b.ranAt - a.ranAt).slice(0, 15);
  }, [props.autonomy.schedules]);

  const toggleSource = async (src: "gmail" | "calendar" | "github") => {
    const next = new Set(activeSources);
    if (next.has(src)) {
      if (next.size <= 1) return;
      next.delete(src);
    } else {
      next.add(src);
    }
    await autonomyApi("/heartbeat", "PATCH", { proactiveSources: Array.from(next) });
    props.onRefresh();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Global Master Autonomy Switch */}
      <div className="os-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>
            {props.autonomousPaused ? "⏸ All Automations Paused" : "🟢 24/7 Autonomy Active"}
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
            {props.autonomousPaused
              ? "Scheduled routines, triggers, and proactive inbox checks are paused until you resume."
              : `${props.agentName} runs your routines and watches triggers quietly in the background while keeping sends behind ActionGate.`}
          </div>
        </div>
        <button
          type="button"
          className={`neev-btn ${props.autonomousPaused ? "neev-btn-accent" : ""}`}
          style={{ padding: "6px 13px", fontSize: 12, flexShrink: 0 }}
          onClick={async () => {
            await api.setKillSwitch(!props.autonomousPaused);
            props.onRefresh();
            await props.onFlash(props.autonomousPaused ? "Resumed all automations." : "Paused all automations.");
          }}
        >
          {props.autonomousPaused ? "Resume All" : "Pause All"}
        </button>
      </div>

      {/* Proactive Wake-Up Triage */}
      <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <span style={{ fontSize: 14, fontWeight: 700 }}>⚡ Proactive Wake-Up (Draft &amp; Ask)</span>
              <span className="neev-badge" style={{ color: triageOn ? "var(--pigment-emerald)" : "var(--ink-muted)" }}>
                {triageOn ? "Draft-only · Safe" : "Off"}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.45, marginTop: 3 }}>
              Filters out newsletters &amp; promos automatically, wakes up on actionable messages, saves drafts or preps options, and asks you before sending anything.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={triageOn}
            className={`os-switch ${triageOn ? "is-on" : ""}`}
            onClick={async () => {
              await autonomyApi("/heartbeat", "PATCH", { proactiveTriageEnabled: !triageOn });
              props.onRefresh();
              await props.onFlash(!triageOn ? "Proactive Wake-Up enabled." : "Proactive Wake-Up paused.");
            }}
          >
            <i />
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {sourceDefs.map((s) => {
              const on = activeSources.has(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`studio-pill ${on && triageOn ? "is-active" : ""}`}
                  style={{ padding: "4px 10px", fontSize: 11.5, opacity: triageOn ? 1 : 0.55 }}
                  disabled={!triageOn}
                  onClick={() => void toggleSource(s.id)}
                >
                  {on ? "✓ " : ""}
                  {s.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="neev-btn"
            style={{ padding: "4px 10px", fontSize: 11.5 }}
            disabled={!triageOn}
            onClick={async () => {
              const res = await autonomyApi<{ woken?: boolean; note?: string }>("/proactive/check-now", "POST", {});
              props.onRefresh();
              await props.onFlash(res.woken ? `${props.agentName} woke up on new signals!` : res.note || "All clear right now.");
            }}
          >
            Check now
          </button>
        </div>

        {hb.proactiveLastSummary && (
          <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            Last check: {hb.proactiveLastSummary}
          </div>
        )}
      </div>

      {/* Quiet Hours & Heartbeat Grid */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
        <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>🌙 Quiet Hours (when away)</div>
          <div style={{ fontSize: 12, color: "var(--ink-muted)", lineHeight: 1.45 }}>
            Stays awake while you&apos;re actively using Neev; queues overnight background pings for morning.
          </div>
          <select
            className="neev-input"
            style={{ width: "auto", padding: "5px 10px", fontSize: 12 }}
            value={hb.quietStartHour === hb.quietEndHour ? "off" : `${hb.quietStartHour}-${hb.quietEndHour}`}
            onChange={async (e) => {
              const v = e.target.value;
              const [start, end] = v === "off" ? [0, 0] : v.split("-").map(Number);
              await autonomyApi("/heartbeat", "PATCH", { quietStartHour: start, quietEndHour: end });
              props.onRefresh();
              await props.onFlash("Updated quiet hours.");
            }}
          >
            <option value="22-7">22:00 – 07:00</option>
            <option value="23-7">23:00 – 07:00</option>
            <option value="0-7">00:00 – 07:00</option>
            <option value="1-8">01:00 – 08:00</option>
            <option value="off">Off (24/7)</option>
          </select>
        </div>

        <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>💓 Smart Heartbeat</div>
            <button
              type="button"
              role="switch"
              aria-checked={hb.enabled}
              className={`os-switch ${hb.enabled ? "is-on" : ""}`}
              onClick={async () => {
                await autonomyApi("/heartbeat", "PATCH", { enabled: !hb.enabled });
                props.onRefresh();
              }}
            >
              <i />
            </button>
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-muted)", lineHeight: 1.45 }}>
            Zero-token periodic scan for overdue commitments and workspace health every {hb.intervalMinutes} min.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <select
              className="neev-input"
              style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
              value={hb.intervalMinutes}
              onChange={async (e) => {
                await autonomyApi("/heartbeat", "PATCH", { intervalMinutes: Number(e.target.value) });
                props.onRefresh();
              }}
            >
              <option value={30}>Every 30m</option>
              <option value={60}>Every 60m</option>
              <option value={120}>Every 2h</option>
            </select>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 10px", fontSize: 11.5 }}
              onClick={async () => {
                const res = await autonomyApi<{ summary?: string; note?: string }>("/heartbeat/run", "POST", { force: true });
                props.onRefresh();
                await props.onFlash(res.summary || res.note || "Heartbeat scan finished.");
              }}
            >
              Scan now
            </button>
          </div>
        </div>
      </div>

      {/* Recent Autonomous Wake-Up Log */}
      <section className="os-section">
        <h3 className="os-section-title">Recent wake-up activity</h3>
        {recentActivity.length === 0 ? (
          <div className="os-card studio-calm-empty" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            No routine wake-ups logged yet. When your routines run, their outcomes appear here.
          </div>
        ) : (
          <div className="os-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {recentActivity.map((item) => (
              <div
                key={item.id}
                className="tabular"
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: 8,
                  fontSize: 12,
                  paddingBottom: 7,
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <span style={{ color: "var(--ink-muted)", fontSize: 11, flexShrink: 0 }}>
                  {new Date(item.ranAt).toLocaleString([], {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                <strong style={{ flexShrink: 0 }}>{item.scheduleName}</strong>
                <span className="neev-badge" style={{ fontSize: 10, flexShrink: 0 }}>
                  {item.outcome}
                </span>
                <span style={{ color: "var(--ink-secondary)", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {item.summary}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
