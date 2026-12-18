/**
 * Natural-language → 5-field cron helper (deterministic, no LLM).
 *
 * Examples:
 *   "every day at 9am"            → "0 9 * * *"
 *   "weekdays at 8:30"            → "30 8 * * 1-5"
 *   "every monday and thursday at 6pm" → "0 18 * * 1,4"
 *   "every 15 minutes"            → "*\/15 * * * *"
 *   "every 2 hours"               → "0 *\/2 * * *"
 *   "every morning"               → "0 9 * * *"
 *   "on the 1st of every month at 10" → "0 10 1 * *"
 */
const DAYS: Record<string, number> = {
  sun: 0, sunday: 0, sundays: 0,
  mon: 1, monday: 1, mondays: 1,
  tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
  wed: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4,
  fri: 5, friday: 5, fridays: 5,
  sat: 6, saturday: 6, saturdays: 6,
};

export interface NlCronResult {
  cronExpr: string;
  description: string;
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
