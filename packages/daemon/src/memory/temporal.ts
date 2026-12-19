/**
 * Natural Temporal Query Expansion & Bi-Temporal Fact Timestamping.
 *
 * Translates natural human time references ("yesterday", "last Tuesday", "last week",
 * "in October", "3 days ago", "last month") into exact Unix ms windows BEFORE querying
 * SQLite — so temporal queries filter precisely instead of keyword-matching "last" or "week".
 */

export interface TemporalWindow {
  dateFrom?: number;
  dateTo?: number;
  label?: string;
  cleanedQuery: string;
}

const DAY_MS = 24 * 60 * 60_000;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
] as const;
const MONTH_ABBR: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function endOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

/**
 * Parse natural temporal references from a user query or search string.
 * Returns exact `[dateFrom, dateTo]` bounds + a cleaned query with time-phrase noise stripped.
 */
export function parseTemporalQuery(rawQuery: string, now = Date.now()): TemporalWindow {
  const text = rawQuery.trim();
  if (!text) return { cleanedQuery: "" };

  const strip = (re: RegExp) =>
    text
      .replace(re, " ")
      .replace(/\s+/g, " ")
      .trim();

  // 1. "today" / "earlier today"
  const todayRe = /\b(?:earlier\s+)?today\b/i;
  if (todayRe.test(text)) {
    return {
      dateFrom: startOfDay(now),
      dateTo: endOfDay(now),
      label: "today",
      cleanedQuery: strip(todayRe),
    };
  }

  // 2. "yesterday"
  const yestRe = /\byesterday\b/i;
  if (yestRe.test(text)) {
    const y = now - DAY_MS;
    return {
      dateFrom: startOfDay(y),
      dateTo: endOfDay(y),
      label: "yesterday",
      cleanedQuery: strip(yestRe),
    };
  }

  // 3. "N days/weeks/months ago"
  const agoRe = /\b(\d{1,2})\s+(day|days|week|weeks|month|months)\s+ago\b/i;
  const agoM = agoRe.exec(text);
  if (agoM) {
    const n = Math.max(1, Number(agoM[1]));
    const unit = agoM[2]!.toLowerCase();
    if (unit.startsWith("day")) {
      const target = now - n * DAY_MS;
      return {
        dateFrom: startOfDay(target - DAY_MS),
        dateTo: endOfDay(target + DAY_MS),
        label: `${n} day${n === 1 ? "" : "s"} ago`,
        cleanedQuery: strip(agoRe),
      };
    }
    if (unit.startsWith("week")) {
      const target = now - n * 7 * DAY_MS;
      return {
        dateFrom: startOfDay(target - 3 * DAY_MS),
        dateTo: endOfDay(target + 3 * DAY_MS),
        label: `${n} week${n === 1 ? "" : "s"} ago`,
        cleanedQuery: strip(agoRe),
      };
    }
    const d = new Date(now);
    d.setMonth(d.getMonth() - n);
    return {
      dateFrom: new Date(d.getFullYear(), d.getMonth(), 1).getTime(),
      dateTo: new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999).getTime(),
      label: `${n} month${n === 1 ? "" : "s"} ago`,
      cleanedQuery: strip(agoRe),
    };
  }

  // 4. "last <weekday>" (e.g. "last Tuesday")
  const weekdayRe = /\b(?:last|on)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i;
  const wdM = weekdayRe.exec(text);
  if (wdM) {
    const targetDow = WEEKDAYS.indexOf(wdM[1]!.toLowerCase() as (typeof WEEKDAYS)[number]);
    const cur = new Date(now);
    let diff = cur.getDay() - targetDow;
    if (diff <= 0) diff += 7;
    const targetMs = now - diff * DAY_MS;
    return {
      dateFrom: startOfDay(targetMs),
      dateTo: endOfDay(targetMs),
      label: `last ${wdM[1]}`,
      cleanedQuery: strip(weekdayRe),
    };
  }

  // 5. "last week" / "past week"
  const lastWeekRe = /\b(?:last|past)\s+week\b/i;
  if (lastWeekRe.test(text)) {
    return {
      dateFrom: startOfDay(now - 10 * DAY_MS),
      dateTo: endOfDay(now - 2 * DAY_MS),
      label: "last week",
      cleanedQuery: strip(lastWeekRe),
    };
  }

  // 6. "this week"
  const thisWeekRe = /\bthis\s+week\b/i;
  if (thisWeekRe.test(text)) {
    return {
      dateFrom: startOfDay(now - 7 * DAY_MS),
      dateTo: endOfDay(now),
      label: "this week",
      cleanedQuery: strip(thisWeekRe),
    };
  }

  // 7. "last month"
  const lastMonthRe = /\blast\s+month\b/i;
  if (lastMonthRe.test(text)) {
    const d = new Date(now);
    const y = d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear();
    const m = d.getMonth() === 0 ? 11 : d.getMonth() - 1;
    return {
      dateFrom: new Date(y, m, 1).getTime(),
      dateTo: new Date(y, m + 1, 0, 23, 59, 59, 999).getTime(),
      label: "last month",
      cleanedQuery: strip(lastMonthRe),
    };
  }

  // 8. "in <Month> [YYYY]" (e.g. "in October", "in Nov 2026")
  const monthRe =
    /\b(?:in|during|back in)\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(?:\s+(20\d{2}))?\b/i;
  const monM = monthRe.exec(text);
  if (monM) {
    const rawMon = monM[1]!.toLowerCase();
    const monIdx =
      MONTHS.indexOf(rawMon as (typeof MONTHS)[number]) >= 0
        ? MONTHS.indexOf(rawMon as (typeof MONTHS)[number])
        : (MONTH_ABBR[rawMon] ?? -1);
    if (monIdx >= 0) {
      const cur = new Date(now);
      let year = monM[2] ? Number(monM[2]) : cur.getFullYear();
      if (!monM[2] && monIdx > cur.getMonth()) year -= 1;
      return {
        dateFrom: new Date(year, monIdx, 1).getTime(),
        dateTo: new Date(year, monIdx + 1, 0, 23, 59, 59, 999).getTime(),
        label: `${monM[1]} ${year}`,
        cleanedQuery: strip(monthRe),
      };
    }
  }

  // 9. Explicit ISO date YYYY-MM-DD
  const isoRe = /\b(20\d{2}-\d{2}-\d{2})\b/;
  const isoM = isoRe.exec(text);
  if (isoM) {
    const parsed = Date.parse(`${isoM[1]}T00:00:00`);
    if (Number.isFinite(parsed)) {
      return {
        dateFrom: startOfDay(parsed),
        dateTo: endOfDay(parsed),
        label: isoM[1],
        cleanedQuery: strip(isoRe),
      };
    }
  }

  return { cleanedQuery: text };
}

/**
 * Extract bi-temporal `validFrom` when saving a fact that mentions when it started in real life
 * (e.g. "In October I moved to Bengaluru" or "Last month we switched to pnpm").
 */
export function extractHistoricalValidFrom(content: string, now = Date.now()): number {
  const tw = parseTemporalQuery(content, now);
  if (typeof tw.dateFrom === "number" && tw.dateFrom < now) {
    return tw.dateFrom;
  }
  return now;
}
