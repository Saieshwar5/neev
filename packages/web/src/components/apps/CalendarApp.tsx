import React, { useMemo, useState } from "react";
import type { CalendarData, CalendarEventItem, ConnectorStatus } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  status?: ConnectorStatus;
  data: CalendarData;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

type CalView = "month" | "week" | "agenda";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEK_HOURS = Array.from({ length: 16 }, (_, i) => i + 6); // 6 AM -> 9 PM

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function eventDateKeys(ev: CalendarEventItem): string[] {
  if (!ev.start) return [];
  if (ev.allDay) {
    const startKey = ev.start.slice(0, 10);
    const endKey = (ev.end || ev.start).slice(0, 10);
    const keys: string[] = [startKey];
    // Google all-day end date is exclusive
    const cur = new Date(`${startKey}T00:00:00`);
    const end = new Date(`${endKey}T00:00:00`);
    let guard = 0;
    while (cur.getTime() + 86_400_000 < end.getTime() && guard < 31) {
      cur.setDate(cur.getDate() + 1);
      keys.push(toDateKey(cur));
      guard++;
    }
    return keys;
  }
  const d = new Date(ev.start);
  if (Number.isNaN(d.getTime())) return [ev.start.slice(0, 10)];
  return [toDateKey(d)];
}

function formatEventTimeRange(ev: CalendarEventItem): string {
  if (ev.allDay) return "All day";
  const s = new Date(ev.start);
  const e = new Date(ev.end);
  if (Number.isNaN(s.getTime())) return ev.start;
  const sStr = s.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const eStr = Number.isNaN(e.getTime()) ? "" : ` – ${e.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return `${sStr}${eStr}`;
}

function startOfIsoWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dow = (d.getDay() + 6) % 7; // Mon=0 .. Sun=6
  d.setDate(d.getDate() - dow);
  return d;
}

function buildMonthGrid(anchor: Date): Date[] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridStart = startOfIsoWeek(first);
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    return d;
  });
}

function rsvpBadge(status?: string): { symbol: string; color: string } {
  if (status === "accepted") return { symbol: "✓", color: "var(--emerald-deep)" };
  if (status === "declined") return { symbol: "✕", color: "var(--danger-crimson)" };
  if (status === "tentative") return { symbol: "?", color: "var(--turmeric-gold)" };
  return { symbol: "•", color: "var(--ink-muted)" };
}

export function CalendarApp(props: Props) {
  const today = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [view, setView] = useState<CalView>("month");
  const [cursor, setCursor] = useState<Date>(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  const [selectedDayKey, setSelectedDayKey] = useState<string>(todayKey);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEventItem | null>(null);
  const [hiddenCalendars, setHiddenCalendars] = useState<Record<string, boolean>>({});
  const [syncing, setSyncing] = useState(false);

  // Event composer / editor state
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editingCalendarId, setEditingCalendarId] = useState<string>("primary");
  const [summary, setSummary] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [startVal, setStartVal] = useState(() => toLocalInputValue(new Date(Date.now() + 3600_000)));
  const [endVal, setEndVal] = useState(() => toLocalInputValue(new Date(Date.now() + 5400_000)));
  const [location, setLocation] = useState("");
  const [description, setDescription] = useState("");
  const [attendeesInput, setAttendeesInput] = useState("");
  const [addMeet, setAddMeet] = useState(false);
  const [saving, setSaving] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [startingAuth, setStartingAuth] = useState(false);

  const connected = Boolean(props.status?.connected);
  const calendars = props.data.calendars ?? [];

  async function handleGoogleSignIn() {
    setStartingAuth(true);
    setNotice("Starting Google OAuth listener…");
    try {
      const res = await api.loginConnector("calendar");
      setNotice(res.message);
      if (res.authUrl) {
        setAuthUrl(res.authUrl);
        window.open(res.authUrl, "_blank", "noopener,noreferrer");
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingAuth(false);
    }
  }

  async function syncAroundDate(anchor: Date) {
    setSyncing(true);
    setNotice(null);
    try {
      const min = new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1).toISOString();
      const max = new Date(anchor.getFullYear(), anchor.getMonth() + 3, 0).toISOString();
      const res = await api.syncCalendarRange(min, max);
      if (!res.ok) setNotice(res.error ?? "Calendar sync failed");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  function stepCursor(dir: -1 | 1) {
    const next = new Date(cursor);
    if (view === "week") {
      next.setDate(next.getDate() + dir * 7);
    } else {
      next.setMonth(next.getMonth() + dir);
    }
    setCursor(next);
    // If stepping outside cached window, fetch the new range automatically
    const rStart = props.data.rangeStart ? Date.parse(props.data.rangeStart) : 0;
    const rEnd = props.data.rangeEnd ? Date.parse(props.data.rangeEnd) : 0;
    if (connected && (!rStart || !rEnd || next.getTime() < rStart + 7 * 86_400_000 || next.getTime() > rEnd - 7 * 86_400_000)) {
      void syncAroundDate(next);
    }
  }

  function openNewEventForDate(dateKey: string, hour?: number) {
    const base = new Date(`${dateKey}T00:00:00`);
    const startHour = hour ?? (dateKey === todayKey ? Math.min(22, Math.max(9, new Date().getHours() + 1)) : 10);
    const s = new Date(base.getFullYear(), base.getMonth(), base.getDate(), startHour, 0);
    const e = new Date(s.getTime() + 60 * 60_000);
    setEditingEventId(null);
    setEditingCalendarId("primary");
    setSummary("");
    setAllDay(false);
    setStartVal(toLocalInputValue(s));
    setEndVal(toLocalInputValue(e));
    setLocation("");
    setDescription("");
    setAttendeesInput("");
    setAddMeet(false);
    setSelectedEvent(null);
    setComposerOpen(true);
  }

  function openEditEvent(ev: CalendarEventItem) {
    setEditingEventId(ev.id);
    setEditingCalendarId(ev.calendarId || "primary");
    setSummary(ev.summary);
    setAllDay(ev.allDay);
    if (ev.allDay) {
      setStartVal(`${ev.start.slice(0, 10)}T09:00`);
      setEndVal(`${(ev.end || ev.start).slice(0, 10)}T10:00`);
    } else {
      const s = new Date(ev.start);
      const e = new Date(ev.end);
      setStartVal(Number.isNaN(s.getTime()) ? ev.start.slice(0, 16) : toLocalInputValue(s));
      setEndVal(Number.isNaN(e.getTime()) ? ev.end.slice(0, 16) : toLocalInputValue(e));
    }
    setLocation(ev.location || "");
    setDescription(ev.description || "");
    setAttendeesInput(ev.attendees.join(", "));
    setAddMeet(false);
    setComposerOpen(true);
  }

  async function handleSaveEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!summary.trim()) return;
    setSaving(true);
    try {
      const startIso = allDay ? startVal.slice(0, 10) : new Date(startVal).toISOString();
      let endIso = allDay ? endVal.slice(0, 10) : new Date(endVal).toISOString();
      if (allDay && endIso <= startIso) {
        const d = new Date(`${startIso}T00:00:00`);
        d.setDate(d.getDate() + 1);
        endIso = toDateKey(d);
      }
      if (editingEventId) {
        await api.updateCalendarEvent(editingEventId, {
          calendarId: editingCalendarId,
          summary: summary.trim(),
          start: startIso,
          end: endIso,
          allDay,
          location: location.trim(),
          description: description.trim(),
        });
        setNotice(`Updated "${summary.trim()}" on Google Calendar.`);
      } else {
        const attendees = attendeesInput
          .split(",")
          .map((x) => x.trim())
          .filter((x) => x.includes("@"));
        const res = await api.createCalendarEvent({
          summary: summary.trim(),
          start: startIso,
          end: endIso,
          allDay,
          location: location.trim(),
          description: description.trim(),
          addMeet,
          attendees,
        });
        setNotice(
          res.meetLink
            ? `Scheduled "${summary.trim()}" with Google Meet link.`
            : `Scheduled "${summary.trim()}" on Google Calendar.`,
        );
      }
      setComposerOpen(false);
      setEditingEventId(null);
      setSelectedEvent(null);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteEvent(ev: CalendarEventItem) {
    try {
      await api.deleteCalendarEvent(ev.id, ev.calendarId || "primary");
      setSelectedEvent(null);
      setNotice(`Deleted "${ev.summary}".`);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleQuickFocusBlock() {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.min(21, now.getHours() + 1), 0);
    const end = new Date(start.getTime() + 2 * 3600_000);
    try {
      await api.createCalendarEvent({
        summary: "Deep Work Focus Block",
        start: start.toISOString(),
        end: end.toISOString(),
        description: "Protected deep work session scheduled from Neev.",
      });
      setNotice(`Protected 2h Focus Block (${start.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} – ${end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}).`);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  const visibleEvents = useMemo(
    () => props.data.events.filter((ev) => !ev.calendarId || !hiddenCalendars[ev.calendarId]),
    [props.data.events, hiddenCalendars],
  );

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of visibleEvents) {
      for (const k of eventDateKeys(ev)) {
        const list = map.get(k) ?? [];
        list.push(ev);
        map.set(k, list);
      }
    }
    return map;
  }, [visibleEvents]);

  const monthCells = useMemo(() => buildMonthGrid(cursor), [cursor]);
  const weekDays = useMemo(() => {
    const start = startOfIsoWeek(cursor);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [cursor]);

  const selectedDayEvents = eventsByDay.get(selectedDayKey) ?? [];
  const upcomingAgenda = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of visibleEvents) {
      const dayKey = eventDateKeys(ev)[0];
      if (!dayKey || dayKey < todayKey) continue;
      const list = map.get(dayKey) ?? [];
      list.push(ev);
      map.set(dayKey, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [visibleEvents, todayKey]);

  const headingLabel =
    view === "week"
      ? `${weekDays[0]!.toLocaleDateString([], { month: "short", day: "numeric" })} – ${weekDays[6]!.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`
      : cursor.toLocaleDateString([], { month: "long", year: "numeric" });

  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();

  return (
    <div className="right-viewport">
      {/* TOP HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Native Calendar App · Multi-Calendar · 0 LLM Tokens</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>Calendar</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={connected ? "emerald" : "turmeric"} />
              {connected
                ? props.status?.account ?? "Connected"
                : props.status?.needsReauth
                  ? "Needs Reconnect"
                  : "Not Connected"}
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {connected ? (
            <>
              <button className="neev-btn" onClick={() => openNewEventForDate(selectedDayKey)}>
                + New Event
              </button>
              <button className="neev-btn" onClick={handleQuickFocusBlock} title="Schedule a 2-hour Deep Work block today">
                + 2h Focus
              </button>
              <button className="neev-btn neev-btn-accent" disabled={syncing} onClick={() => syncAroundDate(cursor)}>
                {syncing ? "Syncing…" : "Sync"}
              </button>
            </>
          ) : (
            <>
              <button className="neev-btn neev-btn-accent" disabled={startingAuth} onClick={handleGoogleSignIn}>
                {startingAuth ? "Opening…" : props.status?.needsReauth ? "Reconnect Google" : "Connect Google"}
              </button>
              <button className="neev-btn" disabled={syncing} onClick={() => syncAroundDate(cursor)}>
                {syncing ? "Checking…" : "Check Status"}
              </button>
            </>
          )}
        </div>
      </div>

      {/* NOTICE / OAUTH BANNER */}
      {notice && (
        <div
          className="neev-card-quiet"
          style={{ padding: "10px 12px", fontSize: 12, fontWeight: 600, display: "flex", flexDirection: "column", gap: 8 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span>{notice}</span>
            <button className="micro-action-btn" onClick={() => setNotice(null)}>
              ✕
            </button>
          </div>
          {authUrl && !connected && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <a
                href={authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="neev-btn neev-btn-accent"
                style={{ textDecoration: "none" }}
              >
                Open Google Sign-In Page ↗
              </a>
              <button
                type="button"
                className="neev-btn"
                onClick={() => {
                  void navigator.clipboard.writeText(authUrl);
                  setNotice("Copied Google sign-in link to clipboard — paste it into any browser tab.");
                }}
              >
                Copy Sign-In Link
              </button>
            </div>
          )}
        </div>
      )}

      {/* DISCONNECTED BANNER (Compact, still shows calendar below if desired or clean connect card) */}
      {!connected ? (
        <div className="neev-card-quiet" style={{ padding: 18, lineHeight: 1.6 }}>
          <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 6 }}>Connect Google Calendar</div>
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 12 }}>
            {props.status?.error ??
              "Sign in with Google once to view your Month/Week schedule, join Meet links, and let Kiran prep meetings."}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="neev-btn neev-btn-accent" disabled={startingAuth} onClick={handleGoogleSignIn}>
              {startingAuth ? "Preparing Sign-In…" : "Sign in with Google (Opens Browser)"}
            </button>
            <button className="neev-btn" onClick={() => syncAroundDate(cursor)}>
              I Signed In — Sync Now
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* NAVIGATION + VIEW SWITCHER + KIRAN PLAN BUTTON */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button className="neev-btn" style={{ padding: "4px 9px" }} onClick={() => stepCursor(-1)} title="Previous">
                ◀
              </button>
              <button
                className="neev-btn"
                style={{ padding: "4px 10px", fontSize: 12 }}
                onClick={() => {
                  const now = new Date();
                  setCursor(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
                  setSelectedDayKey(toDateKey(now));
                }}
              >
                Today
              </button>
              <button className="neev-btn" style={{ padding: "4px 9px" }} onClick={() => stepCursor(1)} title="Next">
                ▶
              </button>
              <span style={{ fontWeight: 800, fontSize: 15, marginLeft: 4 }}>{headingLabel}</span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <div className="segmented">
                <button className={view === "month" ? "active" : ""} onClick={() => setView("month")}>
                  Month
                </button>
                <button className={view === "week" ? "active" : ""} onClick={() => setView("week")}>
                  Week
                </button>
                <button className={view === "agenda" ? "active" : ""} onClick={() => setView("agenda")}>
                  Agenda
                </button>
              </div>
              <button
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)" }}
                onClick={() => {
                  const next7 = upcomingAgenda.slice(0, 7).flatMap(([d, evs]) =>
                    evs.map((e) => `- ${d} ${formatEventTimeRange(e)}: ${e.summary}`),
                  );
                  props.onDraftToChat(
                    `Review my upcoming calendar and propose a focused weekly plan with deep-work blocks:\n${next7.length > 0 ? next7.join("\n") : "(My calendar is wide open this week!)"}`,
                  );
                }}
              >
                Plan Week ↳
              </button>
            </div>
          </div>

          {/* CALENDAR LAYERS STRIP (Primary + Holidays + Shared Calendars) */}
          {calendars.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {calendars.map((c) => {
                const isHidden = Boolean(hiddenCalendars[c.id]);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setHiddenCalendars((prev) => ({ ...prev, [c.id]: !isHidden }))}
                    className="micro-action-btn"
                    style={{
                      border: "1px solid var(--border-subtle)",
                      opacity: isHidden ? 0.45 : 1,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      padding: "3px 8px",
                    }}
                    title={`Toggle ${c.summary}`}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        background: c.backgroundColor || "var(--agent-accent)",
                        display: "inline-block",
                      }}
                    />
                    <span>{c.primary ? "Primary" : c.summary}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* CREATE / EDIT EVENT MODAL CARD */}
          {composerOpen && (
            <form
              className="neev-card"
              style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
              onSubmit={handleSaveEvent}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <SectionLabel>{editingEventId ? "Edit Calendar Event" : "Schedule Google Calendar Event"}</SectionLabel>
                <button type="button" className="micro-action-btn" onClick={() => setComposerOpen(false)}>
                  ✕
                </button>
              </div>
              <input
                className="neev-input"
                placeholder="Event title (e.g., Founder Sync, Ship Pass 3B)…"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                autoFocus
              />
              <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 12 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                  <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
                  <span>All day</span>
                </label>
                {!editingEventId && (
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                    <input type="checkbox" checked={addMeet} onChange={(e) => setAddMeet(e.target.checked)} />
                    <span>Add Google Meet link</span>
                  </label>
                )}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <input
                  className="neev-input"
                  type={allDay ? "date" : "datetime-local"}
                  value={allDay ? startVal.slice(0, 10) : startVal}
                  onChange={(e) => setStartVal(allDay ? `${e.target.value}T09:00` : e.target.value)}
                />
                <input
                  className="neev-input"
                  type={allDay ? "date" : "datetime-local"}
                  value={allDay ? endVal.slice(0, 10) : endVal}
                  onChange={(e) => setEndVal(allDay ? `${e.target.value}T10:00` : e.target.value)}
                />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <input
                  className="neev-input"
                  placeholder="Location (optional)…"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
                {!editingEventId && (
                  <input
                    className="neev-input"
                    placeholder="Attendees (comma-separated emails)…"
                    value={attendeesInput}
                    onChange={(e) => setAttendeesInput(e.target.value)}
                  />
                )}
              </div>
              <textarea
                className="neev-textarea"
                rows={2}
                placeholder="Notes / agenda (optional)…"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setComposerOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="neev-btn neev-btn-accent" disabled={saving || !summary.trim()}>
                  {saving ? "Saving…" : editingEventId ? "Save Changes" : "Schedule Event"}
                </button>
              </div>
            </form>
          )}

          {/* EVENT DETAIL PANEL */}
          {selectedEvent && (
            <div className="neev-card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: selectedEvent.calendarColor || "var(--agent-accent)",
                        display: "inline-block",
                      }}
                    />
                    <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", fontWeight: 700 }}>
                      {selectedEvent.calendarName || "Primary Calendar"} · {selectedEvent.start.slice(0, 10)} ·{" "}
                      {formatEventTimeRange(selectedEvent)}
                    </span>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 16, marginTop: 4 }}>{selectedEvent.summary}</div>
                </div>
                <button className="micro-action-btn" onClick={() => setSelectedEvent(null)}>
                  ✕
                </button>
              </div>

              {selectedEvent.location && (
                <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 6 }}>
                  📍 {selectedEvent.location}
                </div>
              )}

              {selectedEvent.description && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: "var(--ink-secondary)",
                    marginTop: 8,
                    whiteSpace: "pre-wrap",
                    lineHeight: 1.5,
                    maxHeight: 140,
                    overflowY: "auto",
                  }}
                >
                  {selectedEvent.description}
                </div>
              )}

              {(selectedEvent.attendeeDetails?.length ?? 0) > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                  {selectedEvent.attendeeDetails!.map((a) => {
                    const badge = rsvpBadge(a.responseStatus);
                    return (
                      <span key={a.email} className="neev-badge tabular" style={{ fontSize: 11 }}>
                        <span style={{ color: badge.color, fontWeight: 800 }}>{badge.symbol}</span>
                        <span>{a.displayName || a.email}</span>
                      </span>
                    );
                  })}
                </div>
              )}

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
                {selectedEvent.meetLink && (
                  <a
                    href={selectedEvent.meetLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="neev-btn neev-btn-accent"
                    style={{ textDecoration: "none", padding: "5px 10px", fontSize: 12 }}
                  >
                    Join Video Call ↗
                  </a>
                )}
                <button
                  className="neev-btn"
                  style={{ padding: "5px 10px", fontSize: 12 }}
                  onClick={() =>
                    props.onDraftToChat(
                      `Prepare a crisp meeting brief and 3 key questions for "${selectedEvent.summary}" (${selectedEvent.start.slice(0, 10)} ${formatEventTimeRange(selectedEvent)}). Attendees: ${selectedEvent.attendees.join(", ") || "solo"}. Notes: ${selectedEvent.description.slice(0, 300)}`,
                    )
                  }
                >
                  Prep Brief with Kiran ↳
                </button>
                {selectedEvent.canEdit !== false && (
                  <>
                    <button
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)" }}
                      onClick={() => openEditEvent(selectedEvent)}
                    >
                      Edit
                    </button>
                    <button
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", color: "var(--danger-crimson)" }}
                      onClick={() => handleDeleteEvent(selectedEvent)}
                    >
                      Delete
                    </button>
                  </>
                )}
                {selectedEvent.htmlLink && (
                  <a
                    href={selectedEvent.htmlLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="micro-action-btn"
                    style={{ textDecoration: "none", border: "1px solid var(--border-subtle)" }}
                  >
                    Google Cal ↗
                  </a>
                )}
              </div>
            </div>
          )}

          {/* VIEW 1: MONTH GRID */}
          {view === "month" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="neev-card-quiet" style={{ padding: 0, overflow: "hidden" }}>
                {/* Weekday Header */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                    borderBottom: "1px solid var(--border-subtle)",
                    background: "var(--surface-raised)",
                  }}
                >
                  {WEEKDAYS.map((wd) => (
                    <div
                      key={wd}
                      className="tabular"
                      style={{
                        padding: "7px 6px",
                        fontSize: 10.5,
                        fontWeight: 800,
                        textTransform: "uppercase",
                        letterSpacing: "0.06em",
                        color: "var(--ink-muted)",
                        textAlign: "center",
                      }}
                    >
                      {wd}
                    </div>
                  ))}
                </div>

                {/* 42 Day Cells */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                  }}
                >
                  {monthCells.map((cellDate, idx) => {
                    const key = toDateKey(cellDate);
                    const inMonth = cellDate.getMonth() === cursor.getMonth();
                    const isToday = key === todayKey;
                    const isSelected = key === selectedDayKey;
                    const dayEvs = eventsByDay.get(key) ?? [];

                    return (
                      <div
                        key={key}
                        onClick={() => setSelectedDayKey(key)}
                        onDoubleClick={() => openNewEventForDate(key)}
                        style={{
                          minHeight: 74,
                          padding: "5px 5px 6px",
                          borderRight: idx % 7 !== 6 ? "1px solid var(--border-subtle)" : "none",
                          borderBottom: idx < 35 ? "1px solid var(--border-subtle)" : "none",
                          background: isSelected ? "var(--surface-raised)" : "transparent",
                          outline: isSelected ? "1.5px solid var(--agent-accent)" : "none",
                          outlineOffset: "-1.5px",
                          opacity: inMonth ? 1 : 0.42,
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                          gap: 3,
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span
                            className="tabular"
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: "50%",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: 11.5,
                              fontWeight: isToday || isSelected ? 800 : 600,
                              background: isToday ? "var(--agent-accent)" : "transparent",
                              color: isToday ? "#FFFFFF" : "var(--ink-primary)",
                            }}
                          >
                            {cellDate.getDate()}
                          </span>
                          {isSelected && (
                            <button
                              type="button"
                              className="micro-action-btn"
                              style={{ padding: "0 4px", fontSize: 12, lineHeight: 1 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openNewEventForDate(key);
                              }}
                              title={`Add event on ${key}`}
                            >
                              +
                            </button>
                          )}
                        </div>

                        {dayEvs.slice(0, 2).map((ev) => (
                          <div
                            key={`${ev.id}-${key}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDayKey(key);
                              setSelectedEvent(ev);
                            }}
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              lineHeight: 1.25,
                              padding: "2px 4px",
                              borderRadius: 4,
                              background: ev.calendarColor || "var(--agent-accent)",
                              color: "#111111",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={`${ev.summary} (${formatEventTimeRange(ev)})`}
                          >
                            {ev.summary}
                          </div>
                        ))}
                        {dayEvs.length > 2 && (
                          <div className="tabular" style={{ fontSize: 9.5, color: "var(--ink-muted)", fontWeight: 700, paddingLeft: 2 }}>
                            +{dayEvs.length - 2} more
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* SELECTED DAY AGENDA DRAWER BELOW MONTH GRID */}
              <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <div style={{ fontWeight: 800, fontSize: 13.5 }}>
                    {new Date(`${selectedDayKey}T12:00:00`).toLocaleDateString([], {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                    })}
                    {selectedDayKey === todayKey && (
                      <span style={{ color: "var(--agent-accent)", marginLeft: 6, fontSize: 11 }}>· TODAY</span>
                    )}
                  </div>
                  <button
                    className="neev-btn"
                    style={{ padding: "3px 9px", fontSize: 11.5 }}
                    onClick={() => openNewEventForDate(selectedDayKey)}
                  >
                    + Add on this day
                  </button>
                </div>

                {selectedDayEvents.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                    Open day — click <strong>+ Add on this day</strong> or double-click any date cell to schedule an event.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {selectedDayEvents.map((ev) => (
                      <div
                        key={ev.id}
                        onClick={() => setSelectedEvent(ev)}
                        style={{
                          padding: "8px 10px",
                          borderRadius: 6,
                          border: "1px solid var(--border-subtle)",
                          borderLeft: `4px solid ${ev.calendarColor || "var(--agent-accent)"}`,
                          cursor: "pointer",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 13 }}>{ev.summary}</div>
                          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                            {formatEventTimeRange(ev)} · {ev.calendarName || "Primary"}
                            {ev.location ? ` · ${ev.location}` : ""}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
                          {ev.meetLink && (
                            <a
                              href={ev.meetLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "3px 8px", fontSize: 11, textDecoration: "none" }}
                            >
                              Join ↗
                            </a>
                          )}
                          <button
                            className="micro-action-btn"
                            style={{ border: "1px solid var(--border-subtle)" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onDraftToChat(
                                `Prepare a brief for "${ev.summary}" (${selectedDayKey} ${formatEventTimeRange(ev)}).`,
                              );
                            }}
                          >
                            Prep ↳
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* VIEW 2: WEEK TIME-GRID */}
          {view === "week" && (
            <div className="neev-card-quiet" style={{ padding: 0, overflow: "hidden" }}>
              {/* Week Day Header Row */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "48px repeat(7, minmax(0, 1fr))",
                  borderBottom: "1px solid var(--border-subtle)",
                  background: "var(--surface-raised)",
                }}
              >
                <div />
                {weekDays.map((d) => {
                  const k = toDateKey(d);
                  const isToday = k === todayKey;
                  return (
                    <div
                      key={k}
                      onClick={() => setSelectedDayKey(k)}
                      style={{
                        padding: "7px 4px",
                        textAlign: "center",
                        cursor: "pointer",
                        borderLeft: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", fontWeight: 700 }}>
                        {d.toLocaleDateString([], { weekday: "short" })}
                      </div>
                      <div
                        className="tabular"
                        style={{
                          margin: "2px auto 0",
                          width: 24,
                          height: 24,
                          borderRadius: "50%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 12,
                          fontWeight: 800,
                          background: isToday ? "var(--agent-accent)" : "transparent",
                          color: isToday ? "#FFFFFF" : "var(--ink-primary)",
                        }}
                      >
                        {d.getDate()}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* All-Day Strip */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "48px repeat(7, minmax(0, 1fr))",
                  borderBottom: "1px solid var(--border-subtle)",
                  minHeight: 28,
                }}
              >
                <div className="tabular" style={{ fontSize: 9.5, color: "var(--ink-muted)", padding: "6px 4px", textAlign: "right" }}>
                  ALL
                </div>
                {weekDays.map((d) => {
                  const k = toDateKey(d);
                  const allDays = (eventsByDay.get(k) ?? []).filter((e) => e.allDay);
                  return (
                    <div
                      key={k}
                      style={{
                        borderLeft: "1px solid var(--border-subtle)",
                        padding: 3,
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      {allDays.map((ev) => (
                        <div
                          key={ev.id}
                          onClick={() => setSelectedEvent(ev)}
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: "2px 4px",
                            borderRadius: 4,
                            background: ev.calendarColor || "var(--agent-accent)",
                            color: "#111111",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            cursor: "pointer",
                          }}
                        >
                          {ev.summary}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>

              {/* Hourly Time Slots (6 AM – 9 PM) */}
              <div style={{ maxHeight: "55vh", overflowY: "auto" }}>
                {WEEK_HOURS.map((hr) => (
                  <div
                    key={hr}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "48px repeat(7, minmax(0, 1fr))",
                      minHeight: 40,
                      borderBottom: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      className="tabular"
                      style={{
                        fontSize: 10,
                        color: "var(--ink-muted)",
                        padding: "4px 6px 0 0",
                        textAlign: "right",
                      }}
                    >
                      {hr === 12 ? "12p" : hr > 12 ? `${hr - 12}p` : `${hr}a`}
                    </div>
                    {weekDays.map((d) => {
                      const k = toDateKey(d);
                      const isToday = k === todayKey;
                      const slotEvs = (eventsByDay.get(k) ?? []).filter((e) => {
                        if (e.allDay) return false;
                        const s = new Date(e.start);
                        return !Number.isNaN(s.getTime()) && s.getHours() === hr;
                      });
                      const showNowLine = isToday && Math.floor(nowMinutes / 60) === hr;
                      return (
                        <div
                          key={k}
                          onClick={() => openNewEventForDate(k, hr)}
                          style={{
                            position: "relative",
                            borderLeft: "1px solid var(--border-subtle)",
                            padding: 2,
                            cursor: "pointer",
                          }}
                          title={`Click to add event on ${k} at ${hr}:00`}
                        >
                          {showNowLine && (
                            <div
                              style={{
                                position: "absolute",
                                left: 0,
                                right: 0,
                                top: `${((nowMinutes % 60) / 60) * 100}%`,
                                height: 2,
                                background: "var(--agent-accent)",
                                zIndex: 2,
                                pointerEvents: "none",
                              }}
                            />
                          )}
                          {slotEvs.map((ev) => (
                            <div
                              key={ev.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedEvent(ev);
                              }}
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                padding: "3px 5px",
                                borderRadius: 4,
                                background: ev.calendarColor || "var(--agent-accent)",
                                color: "#111111",
                                marginBottom: 2,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {ev.summary}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* VIEW 3: AGENDA LIST */}
          {view === "agenda" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {upcomingAgenda.map(([day, evs]) => (
                <div key={day}>
                  <SectionLabel>
                    {new Date(`${day}T12:00:00`).toLocaleDateString([], {
                      weekday: "long",
                      month: "short",
                      day: "numeric",
                    })}
                    {day === todayKey ? " · TODAY" : ""}
                  </SectionLabel>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {evs.map((ev) => (
                      <div
                        key={ev.id}
                        className="neev-card-quiet"
                        onClick={() => setSelectedEvent(ev)}
                        style={{
                          padding: "10px 13px",
                          cursor: "pointer",
                          borderLeft: `4px solid ${ev.calendarColor || "var(--agent-accent)"}`,
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 800, fontSize: 13.5 }}>{ev.summary}</div>
                          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
                            {formatEventTimeRange(ev)} · {ev.calendarName || "Primary"}
                            {ev.location ? ` · ${ev.location}` : ""}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                          {ev.meetLink && (
                            <a
                              href={ev.meetLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "4px 9px", fontSize: 11.5, textDecoration: "none" }}
                            >
                              Join ↗
                            </a>
                          )}
                          <button
                            className="micro-action-btn"
                            style={{ border: "1px solid var(--border-subtle)" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onDraftToChat(
                                `Prepare a crisp meeting brief for "${ev.summary}" (${day} ${formatEventTimeRange(ev)}).`,
                              );
                            }}
                          >
                            Prep ↳
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {upcomingAgenda.length === 0 && (
                <div className="neev-card-quiet" style={{ padding: 18, fontSize: 13, color: "var(--ink-muted)", textAlign: "center" }}>
                  No upcoming events in your selected calendars. Switch to <strong>Month</strong> or click <strong>+ New Event</strong> to add one.
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
