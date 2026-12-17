import React, { useState } from "react";
import type { ConnectorStatus, MailData, MailMessage } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  status?: ConnectorStatus;
  data: MailData;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

export function MailApp(props: Props) {
  const [selected, setSelected] = useState<MailMessage | null>(null);
  const [bodyText, setBodyText] = useState<string | null>(null);
  const [loadingBody, setLoadingBody] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [startingAuth, setStartingAuth] = useState(false);

  const connected = Boolean(props.status?.connected);

  async function handleGoogleSignIn() {
    setStartingAuth(true);
    setNotice("Starting Google OAuth listener…");
    try {
      const res = await api.loginConnector("gmail");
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
      const res = await api.syncConnector("gmail");
      if (!res.ok) setNotice(res.error ?? "Gmail sync failed");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  async function openMessage(msg: MailMessage) {
    setSelected(msg);
    setBodyText(null);
    setLoadingBody(true);
    try {
      const res = await api.readMailBody(msg.id);
      setBodyText(res.body);
    } catch {
      setBodyText(msg.snippet);
    } finally {
      setLoadingBody(false);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!to.trim() || !subject.trim() || !body.trim()) return;
    try {
      await api.sendMail(to.trim(), subject.trim(), body.trim());
      setTo("");
      setSubject("");
      setBody("");
      setComposeOpen(false);
      setNotice("Email sent & logged to Outbound Audit.");
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="right-viewport">
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Native Mail App · Gmail OAuth · 0 LLM Tokens</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>Mail</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={connected ? "emerald" : "turmeric"} />
              {connected ? props.status?.account ?? "Connected" : props.status?.needsReauth ? "Needs Reconnect" : "Not Connected"}
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          {connected ? (
            <>
              <button className="neev-btn" onClick={() => setComposeOpen((v) => !v)}>+ Compose</button>
              <button className="neev-btn neev-btn-accent" disabled={syncing} onClick={handleSync}>
                {syncing ? "Syncing…" : "Sync Inbox"}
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
          <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 6 }}>Connect Gmail &amp; Google Calendar Once</div>
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 12 }}>
            {props.status?.error ?? "Sign in with Google once and both your Native Mail and Native Calendar apps light up immediately."}
          </div>
          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginBottom: 12, overflowWrap: "anywhere" }}>
            Detected CLI: {props.status?.binaryPath ?? "not found"} · Auth method: {props.status?.authMethod}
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
          {composeOpen && (
            <form className="neev-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }} onSubmit={handleSend}>
              <SectionLabel>Compose Email</SectionLabel>
              <input className="neev-input" placeholder="To (email address)…" value={to} onChange={(e) => setTo(e.target.value)} />
              <input className="neev-input" placeholder="Subject…" value={subject} onChange={(e) => setSubject(e.target.value)} />
              <textarea className="neev-textarea" rows={4} placeholder="Write message…" value={body} onChange={(e) => setBody(e.target.value)} />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setComposeOpen(false)}>Cancel</button>
                <button type="submit" className="neev-btn neev-btn-accent">Send Email</button>
              </div>
            </form>
          )}

          {selected && (
            <div className="neev-card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 14 }}>{selected.subject}</div>
                  <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
                    From: {selected.from} · {selected.date}
                  </div>
                </div>
                <button className="micro-action-btn" onClick={() => setSelected(null)}>✕</button>
              </div>
              <div style={{ marginTop: 10, fontSize: 13, whiteSpace: "pre-wrap", lineHeight: 1.55, maxHeight: 260, overflowY: "auto" }}>
                {loadingBody ? "Loading message…" : bodyText}
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
                <button
                  className="neev-btn neev-btn-accent"
                  onClick={() =>
                    props.onDraftToChat(
                      `Draft a crisp reply to this email from ${selected.from} (Subject: "${selected.subject}"):\n\n${(bodyText ?? selected.snippet).slice(0, 1200)}`,
                    )
                  }
                >
                  Draft Reply with Kiran ↳
                </button>
                <button
                  className="neev-btn"
                  onClick={async () => {
                    await api.createTask(`Follow up email: ${selected.subject}`, "medium");
                    setNotice("Added email to Company Tasks Ledger.");
                    props.onRefresh();
                  }}
                >
                  + Turn into Task
                </button>
                <button
                  className="neev-btn neev-btn-ghost"
                  onClick={async () => {
                    await api.archiveMail(selected.id);
                    setSelected(null);
                    setNotice("Archived message.");
                    props.onRefresh();
                  }}
                >
                  Archive
                </button>
              </div>
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {props.data.messages.map((m) => (
              <button
                key={m.id}
                type="button"
                className="neev-card-quiet"
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  cursor: "pointer",
                  borderLeftWidth: m.unread ? 3 : 1,
                  borderLeftColor: m.unread ? "var(--agent-accent)" : undefined,
                }}
                onClick={() => void openMessage(m)}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontWeight: m.unread ? 800 : 600, fontSize: 13, color: "var(--ink-primary)" }}>
                    {m.subject}
                  </span>
                  <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", whiteSpace: "nowrap" }}>
                    {m.date.slice(0, 16)}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 2 }}>{m.from}</div>
                <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {m.snippet}
                </div>
              </button>
            ))}
            {props.data.messages.length === 0 && (
              <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                Click Sync Inbox to load your latest Gmail threads.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
