import React, { useState } from "react";
import type { CalendarData, ConnectorStatus } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  status?: ConnectorStatus;
  data: CalendarData;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

export function CalendarApp(props: Props) {
  const [syncing, setSyncing] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [summary, setSummary] = useState("");
  const [start, setStart] = useState(() => new Date(Date.now() + 3600_000).toISOString().slice(0, 16));
  const [end, setEnd] = useState(() => new Date(Date.now() + 5400_000).toISOString().slice(0, 16));
  const [notice, setNotice] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [startingAuth, setStartingAuth] = useState(false);

  const connected = Boolean(props.status?.connected);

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

  async function handleSync() {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await api.syncConnector("calendar");
      if (!res.ok) setNotice(res.error ?? "Calendar sync failed");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!summary.trim()) return;
    try {
      await api.createCalendarEvent({
        summary: summary.trim(),
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
      });
      setSummary("");
      setNewOpen(false);
      setNotice("Scheduled event on Google Calendar.");
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="right-viewport">
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Native Calendar App · Google Calendar · 0 LLM Tokens</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>Calendar</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={connected ? "emerald" : "turmeric"} />
              {connected ? props.status?.account ?? "Connected" : props.status?.needsReauth ? "Needs Reconnect" : "Not Connected"}
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          {connected ? (
            <>
              <button className="neev-btn" onClick={() => setNewOpen((v) => !v)}>+ New Event</button>
              <button className="neev-btn neev-btn-accent" disabled={syncing} onClick={handleSync}>
                {syncing ? "Syncing…" : "Sync 14 Days"}
              </button>
            </>
          ) : (
            <>
              <button
                className="neev-btn neev-btn-accent"
                disabled={startingAuth}
                onClick={handleGoogleSignIn}
              >
                {startingAuth ? "Opening…" : props.status?.needsReauth ? "Reconnect Google" : "Connect Google"}
              </button>
              <button className="neev-btn" disabled={syncing} onClick={handleSync}>
                {syncing ? "Checking…" : "Check Status"}
              </button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div className="neev-card-quiet" style={{ padding: "10px 12px", fontSize: 12, fontWeight: 600, display: "flex", flexDirection: "column", gap: 8 }}>
          <div>{notice}</div>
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

      {!connected ? (
        <div className="neev-card-quiet" style={{ padding: 18, lineHeight: 1.6 }}>
          <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 6 }}>Connect Google Calendar</div>
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 12 }}>
            {props.status?.error ?? "Sign in with Google once to view your schedule, join Meet links, and let Kiran prep meetings."}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              className="neev-btn neev-btn-accent"
              disabled={startingAuth}
              onClick={handleGoogleSignIn}
            >
              {startingAuth ? "Preparing Sign-In…" : "Sign in with Google (Opens Browser)"}
            </button>
            <button className="neev-btn" onClick={handleSync}>
              I Signed In — Sync Now
            </button>
          </div>
        </div>
      ) : (
        <>
          {newOpen && (
            <form className="neev-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }} onSubmit={handleCreate}>
              <SectionLabel>Schedule Event</SectionLabel>
              <input className="neev-input" placeholder="Event title…" value={summary} onChange={(e) => setSummary(e.target.value)} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <input className="neev-input tabular" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
                <input className="neev-input tabular" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setNewOpen(false)}>Cancel</button>
                <button type="submit" className="neev-btn neev-btn-accent">Schedule</button>
              </div>
            </form>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {props.data.events.map((ev) => (
              <div key={ev.id} className="neev-card-quiet" style={{ padding: "11px 13px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div style={{ fontWeight: 800, fontSize: 13.5 }}>{ev.summary}</div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {ev.meetLink && (
                      <a href={ev.meetLink} target="_blank" rel="noopener noreferrer" className="neev-btn neev-btn-accent" style={{ padding: "3px 9px", fontSize: 11, textDecoration: "none" }}>
                        Join Meet
                      </a>
                    )}
                    <button
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)" }}
                      onClick={() =>
                        props.onDraftToChat(
                          `Prep me for upcoming meeting "${ev.summary}" (${ev.start}). Attendees: ${ev.attendees.join(", ") || "none listed"}. Check our memory, tasks, and recent notes for talking points.`,
                        )
                      }
                    >
                      Prep with Kiran ↳
                    </button>
                  </div>
                </div>
                <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 4 }}>
                  {ev.allDay ? `All day · ${ev.start}` : `${ev.start.replace("T", " ").slice(0, 16)} → ${ev.end.slice(11, 16)}`}
                  {ev.location ? ` · ${ev.location}` : ""}
                </div>
                {ev.attendees.length > 0 && (
                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 3 }}>
                    Attendees: {ev.attendees.slice(0, 5).join(", ")}
                  </div>
                )}
              </div>
            ))}
            {props.data.events.length === 0 && (
              <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                No upcoming events in the next 14 days (or click Sync 14 Days).
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
