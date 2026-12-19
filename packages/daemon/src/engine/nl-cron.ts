/**
 * Natural-language → 5-field cron & Living Mission parser (deterministic, no LLM).
 *
 * Examples:
 *   "every day at 9am"                         → recurring, "0 9 * * *"
 *   "weekdays at 8:30"                         → recurring, "30 8 * * 1-5"
 *   "every monday and thursday at 6pm"         → recurring, "0 18 * * 1,4"
 *   "ask me every day at 10am until Friday"    → until_resolved, daily 10:00, expires Friday
 *   "every 3 days max 4 times until paid"      → until_resolved, every 72h, maxRuns=4, escalate_needs_me
 *   "once tomorrow at 4pm"                     → once, exact runAt tomorrow 16:00
 *   "monitor competitor pricing only if changed" → strategic_monitor, agent_adaptive, diff_only
 */
import type {
  ScheduleDeliveryMode,
  ScheduleEscalationPolicy,
  ScheduleIntervalSpec,
  ScheduleKind,
} from "@neev/core";
import { computeNextRunFromSpec, describeIntervalSpec, intervalSpecToCron } from "../autonomy/cron.ts";

const DAYS: Record<string, number> = {
  sun: 0, sunday: 0, sundays: 0,
  mon: 1, monday: 1, mondays: 1,
  tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
  wed: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4,
  fri: 5, friday: 5, fridays: 5,
  sat: 6, saturday: 6, saturdays: 6,
};

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

export interface NlCronResult {
  cronExpr: string;
  description: string;
}

export interface ParsedNaturalMission {
  cronExpr: string;
  intervalSpec: ScheduleIntervalSpec;
  kind: ScheduleKind;
  expiresAt: number | null;
  maxRuns: number | null;
  stopCondition: string | null;
  deliveryMode: ScheduleDeliveryMode;
  escalationPolicy: ScheduleEscalationPolicy;
  description: string;
  nextRunAt: number | null;
}

function parseTime(text: string): { h: number; m: number } | null {
  const m =
    /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i.exec(text) ??
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/i.exec(text) ??
    /\b(\d{1,2}):(\d{2})\b/.exec(text);
  if (!m) {
    if (/\bnoon\b/i.test(text)) return { h: 12, m: 0 };
    if (/\bmidnight\b/i.test(text)) return { h: 0, m: 0 };
    return null;
  }
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = (m[3] ?? "").toLowerCase().replace(/\./g, "");
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return { h, m: min };
}

function defaultTimeForText(text: string): { h: number; m: number } {
  const explicit = parseTime(text);
  if (explicit) return explicit;
  if (/\bmorning\b/.test(text)) return { h: 9, m: 0 };
  if (/\bafternoon\b/.test(text)) return { h: 14, m: 0 };
  if (/\bevening\b/.test(text)) return { h: 18, m: 0 };
  if (/\bnight|tonight\b/.test(text)) return { h: 21, m: 0 };
  return { h: 9, m: 0 };
}

function resolveFutureWeekday(dow: number, now: Date, forceNextWeek: boolean, h: number, m: number): number {
  const d = new Date(now.getTime());
  d.setHours(h, m, 0, 0);
  let delta = (dow - d.getDay() + 7) % 7;
  if (delta === 0 && (d.getTime() <= now.getTime() || forceNextWeek)) delta = 7;
  else if (forceNextWeek && delta < 7) delta += 7;
  d.setDate(d.getDate() + delta);
  return d.getTime();
}

function parseDatePhrase(phrase: string, nowMs: number, endOfDay: boolean, time?: { h: number; m: number } | null): number | null {
  const p = phrase.trim().toLowerCase();
  const now = new Date(nowMs);
  const h = time ? time.h : endOfDay ? 23 : 9;
  const min = time ? time.m : endOfDay ? 59 : 0;

  if (/\btoday\b/.test(p)) {
    const d = new Date(nowMs);
    d.setHours(h, min, 0, 0);
    return d.getTime();
  }
  if (/\btomorrow\b/.test(p)) {
    const d = new Date(nowMs);
    d.setDate(d.getDate() + 1);
    d.setHours(h, min, 0, 0);
    return d.getTime();
  }

  // ISO YYYY-MM-DD
  const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(p);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), h, min, 0, 0);
    if (!Number.isNaN(d.getTime())) return d.getTime();
  }

  // "Dec 26" or "26 Dec" or "December 26, 2026"
  const mdy = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/.exec(p);
  if (mdy) {
    const mon = MONTHS[mdy[1]!]!;
    const day = Number(mdy[2]);
    let year = mdy[3] ? Number(mdy[3]) : now.getFullYear();
    let d = new Date(year, mon, day, h, min, 0, 0);
    if (!mdy[3] && d.getTime() < nowMs - 12 * 3_600_000) {
      d = new Date(year + 1, mon, day, h, min, 0, 0);
    }
    if (!Number.isNaN(d.getTime())) return d.getTime();
  }

  const dmy = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:,?\s*(\d{4}))?\b/.exec(p);
  if (dmy) {
    const day = Number(dmy[1]);
    const mon = MONTHS[dmy[2]!]!;
    let year = dmy[3] ? Number(dmy[3]) : now.getFullYear();
    let d = new Date(year, mon, day, h, min, 0, 0);
    if (!dmy[3] && d.getTime() < nowMs - 12 * 3_600_000) {
      d = new Date(year + 1, mon, day, h, min, 0, 0);
    }
    if (!Number.isNaN(d.getTime())) return d.getTime();
  }

  // "(next) Friday"
  const wk = /\b(next\s+)?(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/.exec(p);
  if (wk) {
    const dow = DAYS[wk[2]!]!;
    return resolveFutureWeekday(dow, now, Boolean(wk[1]), h, min);
  }

  return null;
}

export function naturalLanguageToCron(input: string): NlCronResult | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  // Already cron?
  if (/^(\S+\s+){4}\S+$/.test(text) && /^[\d*/,\-\s]+$/.test(text)) {
    return { cronExpr: text, description: `cron ${text}` };
  }

  let m = /every\s+(\d+)\s*(?:min|mins|minute|minutes)\b/.exec(text);
  if (m) {
    const n = Math.max(1, Math.min(59, Number(m[1])));
    return { cronExpr: `*/${n} * * * *`, description: `every ${n} minutes` };
  }
  m = /every\s+(\d+)\s*(?:h|hr|hrs|hour|hours)\b/.exec(text);
  if (m) {
    const n = Math.max(1, Math.min(23, Number(m[1])));
    return { cronExpr: `0 */${n} * * *`, description: `every ${n} hours` };
  }
  if (/\b(every|each)\s+hour\b|\bhourly\b/.test(text)) return { cronExpr: "0 * * * *", description: "every hour" };

  let time = parseTime(text);
  if (!time) {
    if (/\bmorning\b/.test(text)) time = { h: 9, m: 0 };
    else if (/\bafternoon\b/.test(text)) time = { h: 14, m: 0 };
    else if (/\bevening\b/.test(text)) time = { h: 18, m: 0 };
    else if (/\bnight|tonight\b/.test(text)) time = { h: 21, m: 0 };
  }
  const hm = time ?? { h: 9, m: 0 };
  const timeDesc = `${String(hm.h).padStart(2, "0")}:${String(hm.m).padStart(2, "0")}`;

  m = /\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:every|each)\s+month\b/.exec(text) ?? /\bmonthly\s+on\s+(?:the\s+)?(\d{1,2})/.exec(text);
  if (m) {
    const dom = Math.max(1, Math.min(28, Number(m[1])));
    return { cronExpr: `${hm.m} ${hm.h} ${dom} * *`, description: `day ${dom} of every month at ${timeDesc}` };
  }
  if (/\bmonthly\b|\bevery\s+month\b/.test(text)) {
    return { cronExpr: `${hm.m} ${hm.h} 1 * *`, description: `1st of every month at ${timeDesc}` };
  }
  if (/\bweekdays?\b|\bwork\s*days?\b|\bmonday\s+(?:to|through|-)\s+friday\b/.test(text)) {
    return { cronExpr: `${hm.m} ${hm.h} * * 1-5`, description: `weekdays at ${timeDesc}` };
  }
  if (/\bweekends?\b/.test(text)) {
    return { cronExpr: `${hm.m} ${hm.h} * * 0,6`, description: `weekends at ${timeDesc}` };
  }
  const days = new Set<number>();
  for (const word of text.split(/[^a-z]+/)) {
    if (word in DAYS) days.add(DAYS[word]!);
  }
  if (days.size > 0) {
    const list = [...days].sort((a, b) => a - b).join(",");
    return { cronExpr: `${hm.m} ${hm.h} * * ${list}`, description: `every ${list} (dow) at ${timeDesc}` };
  }
  if (/\bweekly\b|\bevery\s+week\b/.test(text)) {
    return { cronExpr: `${hm.m} ${hm.h} * * 1`, description: `every Monday at ${timeDesc}` };
  }
  if (/\b(daily|every\s*day|each\s+day|every\s+(morning|evening|night|afternoon)|nightly)\b/.test(text) || time) {
    return { cronExpr: `${hm.m} ${hm.h} * * *`, description: `every day at ${timeDesc}` };
  }
  return null;
}

/**
 * Parses a natural-language schedule or mission request into a full Living Mission spec
 * (intervalSpec, kind, expiresAt, maxRuns, stopCondition, deliveryMode, escalationPolicy).
 */
export function parseNaturalMission(input: string, nowMs = Date.now()): ParsedNaturalMission | null {
  const raw = input.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();

  let expiresAt: number | null = null;
  let maxRuns: number | null = null;
  let stopCondition: string | null = null;

  // 1. Extract "max N times" / "up to N nudges/reminders"
  const maxMatch = /\b(?:max(?:imum)?|up\s+to|at\s+most)\s+(\d+)\s*(?:times?|runs?|nudges?|reminders?|checks?)\b/i.exec(raw);
  if (maxMatch) {
    const n = Number(maxMatch[1]);
    if (Number.isFinite(n) && n >= 1 && n <= 100) maxRuns = n;
  }

  // 2. Extract duration lifespan: "for 7 days", "for 2 weeks", "for 1 month"
  const forMatch = /\bfor\s+(\d+)\s*(days?|weeks?|months?)\b/i.exec(raw);
  if (forMatch) {
    const n = Number(forMatch[1]);
    const unit = forMatch[2]!.toLowerCase();
    if (Number.isFinite(n) && n >= 1) {
      const days = unit.startsWith("week") ? n * 7 : unit.startsWith("month") ? n * 30 : n;
      expiresAt = nowMs + days * 24 * 3_600_000;
    }
  }

  // 3. Extract "until ..." clause (could be a date OR a stop condition OR both!)
  let stripForInterval = raw;
  const untilMatch = /\buntil\s+([^,.;]+?)(?=\s*(?:,|;|\bmax\b|\bup\s+to\b|\bonly\s+if\b|$))/i.exec(raw);
  if (untilMatch) {
    const clause = untilMatch[1]!.trim();
    const parsedDate = parseDatePhrase(clause, nowMs, true, null);
    if (parsedDate) {
      expiresAt = parsedDate;
    } else if (clause.length >= 2) {
      stopCondition = clause;
    }
    stripForInterval = stripForInterval.replace(untilMatch[0], " ");
  }
  if (forMatch) {
    stripForInterval = stripForInterval.replace(forMatch[0], " ");
  }
  if (maxMatch) {
    stripForInterval = stripForInterval.replace(maxMatch[0], " ");
  }

  // 4. Detect delivery mode & strategic monitor intent
  const wantsDiffOnly =
    /\b(only\s+if\s+changed|only\s+when\s+.*chang|only\s+on\s+changes?|diff[\s-]?only|silent\s+if\s+unchanged|stay\s+silent)\b/i.test(lower);
  const wantsDraftAsk = /\b(draft\s*(?:&|and)\s*ask|approval|draft\s+first|ask\s+before\s+sending)\b/i.test(lower);
  const wantsAgentAdaptive =
    /\b(agent\s+decides?|let\s+(?:the\s+)?agent\s+decide|adaptive|choose\s+cadence|own\s+strategy|competitor|pricing\s+strategy|track\s+competitors?)\b/i.test(lower);

  const isRecurringWord = /\b(every|each|daily|weekly|weekdays?|weekends?|monthly|hourly|nightly)\b/i.test(stripForInterval);

  // 5. Check One-Shot ("once ...", "in N hours/minutes", "tomorrow at ...", "on Dec 26 at ...")
  let intervalSpec: ScheduleIntervalSpec | null = null;
  let kind: ScheduleKind = "recurring";

  if (!isRecurringWord) {
    const inRel = /\bin\s+(\d+)\s*(min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\b/i.exec(stripForInterval);
    if (inRel) {
      const n = Number(inRel[1]);
      const u = inRel[2]!.toLowerCase();
      const mult = u.startsWith("m") ? 60_000 : u.startsWith("h") ? 3_600_000 : 24 * 3_600_000;
      const runAt = nowMs + Math.max(1, n) * mult;
      intervalSpec = { mode: "once", runAt };
      kind = "once";
    } else if (/\bonce\b|\btomorrow\b|\btonight\b|\btoday\s+at\b|\bon\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{4}-)/i.test(stripForInterval)) {
      const hm = defaultTimeForText(stripForInterval);
      const runAt = parseDatePhrase(stripForInterval, nowMs, false, hm);
      if (runAt && runAt > nowMs - 60_000) {
        intervalSpec = { mode: "once", runAt: Math.max(nowMs + 60_000, runAt) };
        kind = "once";
      }
    }
  }

  // 6. Check multi-day interval ("every 3 days", "every 2 days at 10am")
  if (!intervalSpec) {
    const everyDays = /\bevery\s+(\d+)\s*days?\b/i.exec(stripForInterval);
    if (everyDays) {
      const days = Math.max(1, Math.min(30, Number(everyDays[1])));
      const hm = defaultTimeForText(stripForInterval);
      intervalSpec =
        days === 1
          ? { mode: "daily", hour: hm.h, minute: hm.m }
          : { mode: "every_hours", everyN: days * 24, hour: hm.h, minute: hm.m };
    }
  }

  // 7. Standard structured interval parsing on stripped text
  if (!intervalSpec) {
    const cleanLower = stripForInterval.trim().toLowerCase();
    const hm = defaultTimeForText(cleanLower);
    const everyMin = /every\s+(\d+)\s*(?:min|mins|minute|minutes)\b/.exec(cleanLower);
    const everyHr = /every\s+(\d+)\s*(?:h|hr|hrs|hour|hours)\b/.exec(cleanLower);
    const monthDay =
      /\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:every|each)\s+month\b/.exec(cleanLower) ??
      /\bmonthly\s+on\s+(?:the\s+)?(\d{1,2})/.exec(cleanLower);

    if (/^(\S+\s+){4}\S+$/.test(cleanLower) && /^[\d*/,\-\s]+$/.test(cleanLower)) {
      intervalSpec = { mode: "cron", cronExpr: cleanLower };
    } else if (everyMin) {
      intervalSpec = { mode: "every_minutes", everyN: Math.max(1, Math.min(180, Number(everyMin[1]))) };
    } else if (everyHr) {
      intervalSpec = { mode: "every_hours", everyN: Math.max(1, Math.min(168, Number(everyHr[1]))), minute: 0 };
    } else if (/\b(every|each)\s+hour\b|\bhourly\b/.test(cleanLower)) {
      intervalSpec = { mode: "every_hours", everyN: 1, minute: 0 };
    } else if (monthDay) {
      intervalSpec = { mode: "monthly", dayOfMonth: Math.max(1, Math.min(28, Number(monthDay[1]))), hour: hm.h, minute: hm.m };
    } else if (/\bmonthly\b|\bevery\s+month\b/.test(cleanLower)) {
      intervalSpec = { mode: "monthly", dayOfMonth: 1, hour: hm.h, minute: hm.m };
    } else if (/\bweekdays?\b|\bwork\s*days?\b|\bmonday\s+(?:to|through|-)\s+friday\b/.test(cleanLower)) {
      intervalSpec = { mode: "weekdays", hour: hm.h, minute: hm.m };
    } else if (/\bweekends?\b/.test(cleanLower)) {
      intervalSpec = { mode: "weekly", weekdays: [0, 6], hour: hm.h, minute: hm.m };
    } else {
      const days = new Set<number>();
      for (const word of cleanLower.split(/[^a-z]+/)) {
        if (word in DAYS) days.add(DAYS[word]!);
      }
      if (days.size > 0 && isRecurringWord) {
        intervalSpec = { mode: "weekly", weekdays: [...days].sort((a, b) => a - b), hour: hm.h, minute: hm.m };
      } else if (/\bweekly\b|\bevery\s+week\b/.test(cleanLower)) {
        intervalSpec = { mode: "weekly", weekdays: [1], hour: hm.h, minute: hm.m };
      } else if (/\b(daily|every\s*day|each\s+day|every\s+(morning|evening|night|afternoon)|nightly)\b/.test(cleanLower)) {
        intervalSpec = { mode: "daily", hour: hm.h, minute: hm.m };
      } else if (wantsAgentAdaptive || wantsDiffOnly) {
        intervalSpec = { mode: "agent_adaptive", hour: hm.h, minute: hm.m, cronExpr: `${hm.m} ${hm.h} * * 1` };
      } else if (parseTime(cleanLower)) {
        intervalSpec = { mode: "daily", hour: hm.h, minute: hm.m };
      } else if (days.size > 0) {
        intervalSpec = { mode: "weekly", weekdays: [...days].sort((a, b) => a - b), hour: hm.h, minute: hm.m };
      }
    }
  }

  if (!intervalSpec) return null;

  // 8. Infer mission kind, deliveryMode, and escalationPolicy
  if (kind !== "once") {
    const looksLikeFollowUp =
      Boolean(stopCondition) ||
      Boolean(maxRuns) ||
      Boolean(expiresAt) ||
      /\b(ask\s+me|remind|follow[\s-]?up|chase|check\s+in|invoice|until\s+i\s+decide)\b/i.test(lower);
    const looksLikeMonitor =
      wantsDiffOnly ||
      wantsAgentAdaptive ||
      /\b(monitor|watch|track\s+.*(?:competitor|price|pricing|launch|release|strategy)|radar)\b/i.test(lower);

    if (looksLikeMonitor && !stopCondition && !maxRuns) {
      kind = "strategic_monitor";
      if (wantsAgentAdaptive && intervalSpec.mode !== "agent_adaptive") {
        intervalSpec = { mode: "agent_adaptive", hour: intervalSpec.hour ?? 9, minute: intervalSpec.minute ?? 0, cronExpr: intervalSpecToCron(intervalSpec) };
      }
    } else if (looksLikeFollowUp) {
      kind = "until_resolved";
    } else {
      kind = "recurring";
    }
  }

  const deliveryMode: ScheduleDeliveryMode = wantsDraftAsk
    ? "draft_and_ask"
    : wantsDiffOnly || kind === "strategic_monitor"
      ? "diff_only"
      : "always_chat";

  const looksExternalChase = /\b(client|customer|invoice|payment|vendor|supplier|reply|email|follow[\s-]?up\s+with)\b/i.test(lower);
  const escalationPolicy: ScheduleEscalationPolicy =
    kind === "until_resolved" && (looksExternalChase || maxRuns !== null)
      ? "escalate_needs_me"
      : "auto_expire_silent";

  const cronExpr = intervalSpecToCron(intervalSpec);
  const nextRunAt = computeNextRunFromSpec(intervalSpec, cronExpr, nowMs);
  const parts: string[] = [describeIntervalSpec(intervalSpec, cronExpr)];
  if (maxRuns) parts.push(`max ${maxRuns} runs`);
  if (expiresAt) {
    const d = new Date(expiresAt);
    parts.push(`until ${d.toISOString().slice(0, 10)}`);
  }
  if (stopCondition) parts.push(`until ${stopCondition}`);
  if (deliveryMode === "diff_only") parts.push("diff-only");

  return {
    cronExpr,
    intervalSpec,
    kind,
    expiresAt,
    maxRuns,
    stopCondition,
    deliveryMode,
    escalationPolicy,
    description: parts.join(" · "),
    nextRunAt,
  };
}
