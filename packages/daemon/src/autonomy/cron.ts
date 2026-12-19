/**
 * Pure TypeScript 5-field Cron parser, matcher, next-run calculator, Living Mission
 * IntervalSpec engine, and quiet-hours utility.
 * Zero external dependencies. Uses local system time to match user-facing schedules.
 */
import type { ScheduleIntervalSpec } from "@neev/core";

export interface CronValidationResult {
  valid: boolean;
  error?: string;
}

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

interface FieldSpec {
  name: string;
  min: number;
  max: number;
  normalize?: (v: number) => number;
}

const FIELD_SPECS: readonly FieldSpec[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day-of-week", min: 0, max: 7, normalize: (v) => (v === 7 ? 0 : v) },
];

const UINT_RE = /^\d+$/;

function parseIntStrict(raw: string): number | null {
  if (!UINT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function parseField(raw: string, spec: FieldSpec): { values?: Set<number>; error?: string } {
  const values = new Set<number>();
  const parts = raw.split(",");
  if (parts.length === 0) {
    return { error: `Empty ${spec.name} field.` };
  }

  for (const part of parts) {
    if (!part) {
      return { error: `Empty list item in ${spec.name} field "${raw}".` };
    }

    const slashIdx = part.indexOf("/");
    let rangePart = part;
    let step = 1;

    if (slashIdx !== -1) {
      if (part.indexOf("/", slashIdx + 1) !== -1) {
        return { error: `Invalid step syntax "${part}" in ${spec.name} field.` };
      }
      rangePart = part.slice(0, slashIdx);
      const stepStr = part.slice(slashIdx + 1);
      const parsedStep = parseIntStrict(stepStr);
      if (parsedStep === null || parsedStep <= 0) {
        return { error: `Step must be a positive integer in "${part}" (${spec.name}).` };
      }
      step = parsedStep;
    }

    let start: number;
    let end: number;

    if (rangePart === "*") {
      start = spec.min;
      end = spec.max;
    } else if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2) {
        return { error: `Invalid range "${rangePart}" in ${spec.name} field.` };
      }
      const a = parseIntStrict(bounds[0]!);
      const b = parseIntStrict(bounds[1]!);
      if (a === null || b === null) {
        return { error: `Non-numeric range "${rangePart}" in ${spec.name} field.` };
      }
      if (a < spec.min || a > spec.max || b < spec.min || b > spec.max) {
        return { error: `Value out of bounds (${spec.min}-${spec.max}) in "${rangePart}" (${spec.name}).` };
      }
      if (a > b) {
        return { error: `Range start exceeds end in "${rangePart}" (${spec.name}).` };
      }
      start = a;
      end = b;
    } else {
      const single = parseIntStrict(rangePart);
      if (single === null) {
        return { error: `Invalid token "${rangePart}" in ${spec.name} field.` };
      }
      if (single < spec.min || single > spec.max) {
        return { error: `Value ${single} out of bounds (${spec.min}-${spec.max}) in ${spec.name} field.` };
      }
      start = single;
      end = slashIdx !== -1 ? spec.max : single;
    }

    for (let v = start; v <= end; v += step) {
      values.add(spec.normalize ? spec.normalize(v) : v);
    }
  }

  if (values.size === 0) {
    return { error: `No valid values parsed for ${spec.name} field "${raw}".` };
  }
  return { values };
}

function parseCron(expr: string): { parsed?: ParsedCron; error?: string } {
  if (typeof expr !== "string") {
    return { error: "Cron expression must be a string." };
  }
  const trimmed = expr.trim();
  if (!trimmed) {
    return { error: "Cron expression cannot be empty." };
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return { error: `Expected 5 cron fields (min hour dom month dow), got ${fields.length}.` };
  }

  const sets: Set<number>[] = [];
  for (let i = 0; i < 5; i++) {
    const res = parseField(fields[i]!, FIELD_SPECS[i]!);
    if (res.error || !res.values) {
      return { error: res.error ?? "Invalid cron field." };
    }
    sets.push(res.values);
  }

  return {
    parsed: {
      minutes: sets[0]!,
      hours: sets[1]!,
      doms: sets[2]!,
      months: sets[3]!,
      dows: sets[4]!,
      domWildcard: fields[2] === "*",
      dowWildcard: fields[4] === "*",
    },
  };
}

function matchesDay(parsed: ParsedCron, dom: number, dow: number): boolean {
  const domMatch = parsed.doms.has(dom);
  const dowMatch = parsed.dows.has(dow);
  if (!parsed.domWildcard && !parsed.dowWildcard) {
    // Standard Vixie cron semantics: when both dom and dow are restricted, either suffices.
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

export function validateCronExpr(expr: string): CronValidationResult {
  const res = parseCron(expr);
  if (res.error) return { valid: false, error: res.error };
  return { valid: true };
}

export function matchesCron(expr: string, date: Date): boolean {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  const { parsed } = parseCron(expr);
  if (!parsed) return false;

  const month = date.getMonth() + 1;
  if (!parsed.months.has(month)) return false;

  const dom = date.getDate();
  const dow = date.getDay();
  if (!matchesDay(parsed, dom, dow)) return false;

  if (!parsed.hours.has(date.getHours())) return false;
  if (!parsed.minutes.has(date.getMinutes())) return false;

  return true;
}

/**
 * Computes the next epoch timestamp (ms) strictly after `fromMs` that matches `expr`.
 * Scans up to 366 days forward, jumping over non-matching months, days, and hours.
 */
export function computeNextRunAt(expr: string, fromMs?: number): number | null {
  const { parsed } = parseCron(expr);
  if (!parsed) return null;

  const base = fromMs !== undefined ? fromMs : Date.now();
  if (!Number.isFinite(base)) return null;

  const limitMs = base + 366 * 24 * 60 * 60 * 1000;
  const d = new Date(base);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);

  // Safety bound against any exotic DST oscillation (normal scan takes < 200 iterations).
  let iterations = 0;
  const maxIterations = 25_000;

  while (d.getTime() <= limitMs && iterations < maxIterations) {
    iterations += 1;

    const month = d.getMonth() + 1;
    if (!parsed.months.has(month)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }

    if (!matchesDay(parsed, d.getDate(), d.getDay())) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }

    if (!parsed.hours.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }

    if (!parsed.minutes.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }

    return d.getTime();
  }

  return null;
}

/**
 * Returns true if `date`'s local hour falls inside `[quietStartHour, quietEndHour)`.
 * Cleanly supports both overnight wrap-around ranges (e.g. 22..7) and daytime ranges (e.g. 13..15).
 */
export function isWithinQuietHours(date: Date, quietStartHour: number, quietEndHour: number): boolean {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  if (!Number.isFinite(quietStartHour) || !Number.isFinite(quietEndHour)) return false;

  const start = ((Math.floor(quietStartHour) % 24) + 24) % 24;
  const end = ((Math.floor(quietEndHour) % 24) + 24) % 24;
  if (start === end) return false;

  const hour = date.getHours();
  if (start < end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

const DOW_PLURAL: Record<number, string> = {
  0: "Sundays",
  1: "Mondays",
  2: "Tuesdays",
  3: "Wednesdays",
  4: "Thursdays",
  5: "Fridays",
  6: "Saturdays",
  7: "Sundays",
};

function fmtTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function describeCron(expr: string): string {
  const trimmed = expr.trim();
  if (!validateCronExpr(trimmed).valid) return trimmed;

  const [min, hour, dom, month, dow] = trimmed.split(/\s+/) as [string, string, string, string, string];

  if (min === "*" && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return "Every minute";
  }

  if (min.startsWith("*/") && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    const step = parseIntStrict(min.slice(2));
    if (step) return step === 1 ? "Every minute" : `Every ${step}m`;
  }

  if (hour === "*" && dom === "*" && month === "*" && dow === "*") {
    const m = parseIntStrict(min);
    if (m === 0) return "Hourly";
    if (m !== null) return `Hourly at :${String(m).padStart(2, "0")}`;
  }

  if (hour.startsWith("*/") && dom === "*" && month === "*" && dow === "*") {
    const step = parseIntStrict(hour.slice(2));
    const m = parseIntStrict(min);
    if (step && m === 0) return step === 1 ? "Hourly" : `Every ${step}h`;
    if (step && m !== null) return `Every ${step}h at :${String(m).padStart(2, "0")}`;
  }

  const m = parseIntStrict(min);
  const h = parseIntStrict(hour);
  if (m !== null && h !== null && month === "*") {
    const time = fmtTime(h, m);
    if (dom === "*" && dow === "*") return `Daily at ${time}`;
    if (dom === "*" && dow === "1-5") return `Weekdays at ${time}`;
    if (dom === "*" && (dow === "0,6" || dow === "6,0" || dow === "6,7" || dow === "0,6,7")) {
      return `Weekends at ${time}`;
    }
    const singleDow = parseIntStrict(dow);
    if (dom === "*" && singleDow !== null && DOW_PLURAL[singleDow]) {
      return `${DOW_PLURAL[singleDow]} at ${time}`;
    }
    const singleDom = parseIntStrict(dom);
    if (dow === "*" && singleDom !== null) {
      return `Monthly on day ${singleDom} at ${time}`;
    }
  }

  return trimmed;
}

const DOW_SHORT: Record<number, string> = {
  0: "Sun",
  1: "Mon",
  2: "Tue",
  3: "Wed",
  4: "Thu",
  5: "Fri",
  6: "Sat",
};

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

/**
 * Converts a structured `ScheduleIntervalSpec` into a valid 5-field cron expression.
 * For `once` or multi-day `every_hours` (>23h), returns a clean fallback cron string
 * while `computeNextRunFromSpec()` computes the exact epoch timestamp.
 */
export function intervalSpecToCron(spec: ScheduleIntervalSpec): string {
  const h = clampInt(spec.hour, 9, 0, 23);
  const m = clampInt(spec.minute, 0, 0, 59);

  switch (spec.mode) {
    case "every_minutes": {
      const n = clampInt(spec.everyN, 15, 1, 59);
      return `*/${n} * * * *`;
    }
    case "every_hours": {
      const n = clampInt(spec.everyN, 4, 1, 23);
      return `${m} */${n} * * *`;
    }
    case "daily":
      return `${m} ${h} * * *`;
    case "weekdays":
      return `${m} ${h} * * 1-5`;
    case "weekly": {
      const rawDays = Array.isArray(spec.weekdays) ? spec.weekdays : [1];
      const norm = [...new Set(rawDays.map((d) => clampInt(d, 1, 0, 6)))].sort((a, b) => a - b);
      const list = norm.length > 0 ? norm.join(",") : "1";
      return `${m} ${h} * * ${list}`;
    }
    case "monthly": {
      const dom = clampInt(spec.dayOfMonth, 1, 1, 28);
      return `${m} ${h} ${dom} * *`;
    }
    case "once": {
      if (typeof spec.runAt === "number" && Number.isFinite(spec.runAt)) {
        const d = new Date(spec.runAt);
        return `${d.getMinutes()} ${d.getHours()} ${d.getDate()} ${d.getMonth() + 1} *`;
      }
      return `${m} ${h} * * *`;
    }
    case "agent_adaptive": {
      const candidate = spec.cronExpr?.trim();
      if (candidate && validateCronExpr(candidate).valid) return candidate;
      return `${m} ${h} * * 1`;
    }
    case "cron": {
      const candidate = spec.cronExpr?.trim();
      if (candidate && validateCronExpr(candidate).valid) return candidate;
      return `${m} ${h} * * *`;
    }
    default:
      return `${m} ${h} * * *`;
  }
}

/**
 * Human-friendly label for any `ScheduleIntervalSpec` (falls back to `describeCron`).
 */
export function describeIntervalSpec(spec: ScheduleIntervalSpec | null | undefined, fallbackCron: string): string {
  if (!spec) return describeCron(fallbackCron);
  const h = clampInt(spec.hour, 9, 0, 23);
  const m = clampInt(spec.minute, 0, 0, 59);
  const time = fmtTime(h, m);

  switch (spec.mode) {
    case "every_minutes": {
      const n = Math.max(1, Math.floor(spec.everyN ?? 15));
      return n === 1 ? "Every minute" : `Every ${n}m`;
    }
    case "every_hours": {
      const n = Math.max(1, Math.floor(spec.everyN ?? 4));
      if (n % 24 === 0 && n >= 24) {
        const days = n / 24;
        return days === 1 ? `Daily at ${time}` : `Every ${days} days`;
      }
      return n === 1 ? "Hourly" : `Every ${n}h`;
    }
    case "daily":
      return `Daily at ${time}`;
    case "weekdays":
      return `Weekdays at ${time}`;
    case "weekly": {
      const rawDays = Array.isArray(spec.weekdays) && spec.weekdays.length > 0 ? spec.weekdays : [1];
      const norm = [...new Set(rawDays.map((d) => clampInt(d, 1, 0, 6)))].sort((a, b) => a - b);
      if (norm.length === 1) return `${DOW_PLURAL[norm[0]!] ?? "Weekly"} at ${time}`;
      if (norm.join(",") === "1,2,3,4,5") return `Weekdays at ${time}`;
      if (norm.join(",") === "0,6") return `Weekends at ${time}`;
      return `${norm.map((d) => DOW_SHORT[d] ?? String(d)).join(", ")} at ${time}`;
    }
    case "monthly": {
      const dom = clampInt(spec.dayOfMonth, 1, 1, 28);
      return `Monthly on day ${dom} at ${time}`;
    }
    case "once": {
      if (typeof spec.runAt === "number" && Number.isFinite(spec.runAt)) {
        const d = new Date(spec.runAt);
        const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        return `Once on ${months[d.getMonth()]} ${d.getDate()} at ${fmtTime(d.getHours(), d.getMinutes())}`;
      }
      return "One-time wake-up";
    }
    case "agent_adaptive": {
      const base = spec.cronExpr && validateCronExpr(spec.cronExpr).valid ? describeCron(spec.cronExpr) : `Mondays at ${time}`;
      return `Agent-adaptive (${base})`;
    }
    case "cron":
      return describeCron(spec.cronExpr?.trim() || fallbackCron);
    default:
      return describeCron(fallbackCron);
  }
}

/**
 * Computes the next wake-up epoch (ms) from a `ScheduleIntervalSpec` or fallback cron string.
 * Supports exact one-shot timestamps (`once`) and multi-day intervals (`every_hours` >= 24h)
 * that standard 5-field cron cannot represent natively.
 */
export function computeNextRunFromSpec(
  spec: ScheduleIntervalSpec | null | undefined,
  fallbackCron: string,
  fromMs?: number,
): number | null {
  const base = fromMs !== undefined ? fromMs : Date.now();
  if (!Number.isFinite(base)) return null;

  if (spec) {
    if (spec.mode === "once") {
      if (typeof spec.runAt === "number" && Number.isFinite(spec.runAt)) {
        return spec.runAt > base ? spec.runAt : null;
      }
      return null;
    }
    if (spec.mode === "every_minutes" && typeof spec.everyN === "number" && spec.everyN > 59) {
      return base + Math.floor(spec.everyN) * 60_000;
    }
    if (spec.mode === "every_hours" && typeof spec.everyN === "number" && spec.everyN >= 24) {
      return base + Math.floor(spec.everyN) * 3_600_000;
    }
    return computeNextRunAt(intervalSpecToCron(spec), base);
  }

  return computeNextRunAt(fallbackCron, base);
}
