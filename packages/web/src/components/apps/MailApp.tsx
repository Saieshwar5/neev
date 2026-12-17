import React, { useMemo, useState } from "react";
import type { ConnectorStatus, MailData, MailDetail, MailFolder, MailMessage, MailThreadMessage } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  status?: ConnectorStatus;
  data: MailData;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

const FOLDERS: { id: MailFolder; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "unread", label: "Unread" },
  { id: "starred", label: "Starred" },
  { id: "sent", label: "Sent" },
  { id: "all", label: "All Mail" },
];

const AVATAR_SWATCHES = ["#D95D24", "#1B6B5A", "#2C4A8A", "#9B3D62", "#7A5B14", "#5B3E96"];

function parseSender(raw: string): { name: string; email: string; initials: string; color: string } {
  const m = /^(?:"?([^"<]+?)"?\s*)?<([^>]+)>/.exec(raw.trim());
  const email = (m ? m[2] : raw).trim();
  const name = (m && m[1] ? m[1] : email.split("@")[0] ?? email).trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? `${parts[0]![0]}${parts[1]![0]}`.toUpperCase()
      : name.slice(0, 2).toUpperCase() || "?";
  let hash = 0;
  for (let i = 0; i < email.length; i++) hash = (hash * 31 + email.charCodeAt(i)) | 0;
  const color = AVATAR_SWATCHES[Math.abs(hash) % AVATAR_SWATCHES.length]!;
  return { name, email, initials, color };
}

function formatMailTime(dateStr: string, internalDateMs?: number): string {
  const ts = internalDateMs || Date.parse(dateStr);
  if (!Number.isFinite(ts) || ts <= 0) return dateStr.slice(0, 16);
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (diffDays === 1) return "Yesterday";
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "2-digit" });
}

function formatBytes(n: number): string {
  if (!n || n < 1024) return `${n || 0} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Wraps raw HTML email inside a strict CSP-hardened document with <base target="_blank">
 * and responsive typography so LinkedIn, Stripe, GitHub, and newsletters render cleanly
 * without ever executing scripts or leaking into Neev.
 */
function buildSandboxedEmailDoc(rawHtml: string, loadImages: boolean): string {
  const imgRule = loadImages ? "img-src https: http: data: cid:;" : "img-src data:;";
  const csp = `default-src 'none'; ${imgRule} style-src 'unsafe-inline' https:; font-src https: data:;`;
  // Strip any embedded <script> or meta-refresh defensively even before CSP
  const safeHtml = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");

  const resetCss = `
    html, body {
      margin: 0;
      padding: 16px 18px;
      background: #FFFFFF;
      color: #1A1614;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      font-size: 14px;
      line-height: 1.55;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    img { max-width: 100% !important; height: auto !important; }
    table { max-width: 100% !important; }
    a { color: #C2410C; }
    pre, code { white-space: pre-wrap; word-break: break-word; font-size: 12.5px; }
  `;

  if (/<html[\s>]/i.test(safeHtml)) {
    const headInject = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>${resetCss}</style>`;
    if (/<head[\s>]/i.test(safeHtml)) {
      return safeHtml.replace(/<head([^>]*)>/i, `<head$1>${headInject}`);
    }
    return safeHtml.replace(/<html([^>]*)>/i, `<html$1><head>${headInject}</head>`);
  }

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>${resetCss}</style></head><body>${safeHtml}</body></html>`;
}

export function MailApp(props: Props) {
  const [folder, setFolder] = useState<MailFolder>(props.data.folder ?? "inbox");
  const [searchInput, setSearchInput] = useState(props.data.query ?? "");
  const [selected, setSelected] = useState<MailMessage | null>(null);
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [viewMode, setViewMode] = useState<"html" | "clean">("html");
  const [loadImages, setLoadImages] = useState(true);
  const [expandedMsgIds, setExpandedMsgIds] = useState<Record<string, boolean>>({});
  const [syncing, setSyncing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [composeMode, setComposeMode] = useState<null | "new" | "reply" | "forward">(null);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [replyMeta, setReplyMeta] = useState<{ threadId?: string; inReplyTo?: string; references?: string }>({});
  const [sending, setSending] = useState(false);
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

  async function fetchFolder(nextFolder: MailFolder, nextQuery = searchInput) {
    setFolder(nextFolder);
    setSyncing(true);
    setNotice(null);
    try {
      const res = await api.listMail({ folder: nextFolder, query: nextQuery.trim() });
      if (!res.ok) setNotice(res.error ?? "Gmail sync failed");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  async function handleLoadMore() {
    if (!props.data.nextPageToken) return;
    setLoadingMore(true);
    try {
      await api.listMail({
        folder,
        query: searchInput.trim(),
        pageToken: props.data.nextPageToken,
      });
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  async function openMessage(msg: MailMessage) {
    setSelected(msg);
    setDetail(null);
    setComposeMode(null);
    setLoadingDetail(true);
    setExpandedMsgIds({ [msg.id]: true });
    try {
      const res = await api.readMailDetail(msg.id, msg.threadId);
      setDetail(res);
      const latest = res.messages[res.messages.length - 1];
      if (latest) {
        setExpandedMsgIds({ [latest.id]: true });
        setViewMode(latest.html ? "html" : "clean");
      }
      // Auto-mark unread messages as read seamlessly
      if (msg.unread) {
        void api.modifyMail(msg.id, { removeLabelIds: ["UNREAD"] }).then(() => {
          setSelected((cur) => (cur && cur.id === msg.id ? { ...cur, unread: false } : cur));
          props.onRefresh();
        });
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDetail(false);
    }
  }

  async function toggleUnread(msg: MailMessage, e?: React.MouseEvent) {
    e?.stopPropagation();
    const nextUnread = !msg.unread;
    await api.modifyMail(
      msg.id,
      nextUnread ? { addLabelIds: ["UNREAD"] } : { removeLabelIds: ["UNREAD"] },
    );
    if (selected?.id === msg.id) setSelected({ ...selected, unread: nextUnread });
    props.onRefresh();
  }

  async function toggleStar(msg: MailMessage, e?: React.MouseEvent) {
    e?.stopPropagation();
    const nextStarred = !msg.starred;
    await api.modifyMail(
      msg.id,
      nextStarred ? { addLabelIds: ["STARRED"] } : { removeLabelIds: ["STARRED"] },
    );
    if (selected?.id === msg.id) setSelected({ ...selected, starred: nextStarred });
    props.onRefresh();
  }

  async function handleArchive(msg: MailMessage, e?: React.MouseEvent) {
    e?.stopPropagation();
    await api.archiveMail(msg.id);
    if (selected?.id === msg.id) {
      setSelected(null);
      setDetail(null);
    }
    setNotice("Archived message.");
    props.onRefresh();
  }

  async function handleTrash(msg: MailMessage, e?: React.MouseEvent) {
    e?.stopPropagation();
    await api.trashMail(msg.id);
    if (selected?.id === msg.id) {
      setSelected(null);
      setDetail(null);
    }
    setNotice("Moved message to Gmail Trash.");
    props.onRefresh();
  }

  function startComposeNew() {
    setSelected(null);
    setDetail(null);
    setComposeMode("new");
    setTo("");
    setCc("");
    setSubject("");
    setBody("");
    setReplyMeta({});
  }

  function startReply(target: MailThreadMessage | MailMessage, mode: "reply" | "forward") {
    const sender = parseSender(target.from);
    const subj = target.subject.replace(/^(Re|Fwd):\s*/i, "");
    setComposeMode(mode);
    setTo(mode === "reply" ? sender.email : "");
    setCc("");
    setSubject(mode === "reply" ? `Re: ${subj}` : `Fwd: ${subj}`);
    if (mode === "forward") {
      const preview = "cleanText" in target ? target.cleanText : target.snippet;
      setBody(`\n\n---------- Forwarded message ----------\nFrom: ${target.from}\nDate: ${target.date}\nSubject: ${target.subject}\n\n${preview}`);
      setReplyMeta({});
    } else {
      setBody("");
      const msgIdHeader = "messageIdHeader" in target ? target.messageIdHeader : undefined;
      const refs = "referencesHeader" in target ? target.referencesHeader : undefined;
      setReplyMeta({
        threadId: target.threadId,
        inReplyTo: msgIdHeader,
        references: [refs, msgIdHeader].filter(Boolean).join(" ") || undefined,
      });
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!to.trim() || !subject.trim() || !body.trim()) return;
    setSending(true);
    try {
      await api.sendMail(to.trim(), subject.trim(), body.trim(), {
        cc: cc.trim() || undefined,
        ...replyMeta,
      });
      setComposeMode(null);
      setTo("");
      setCc("");
      setSubject("");
      setBody("");
      setReplyMeta({});
      setNotice("Email sent & logged to Outbound Audit.");
      if (selected) {
        void openMessage(selected);
      } else {
        props.onRefresh();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  const visibleMessages = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    if (!q || props.data.query?.toLowerCase() === q) return props.data.messages;
    return props.data.messages.filter(
      (m) =>
        m.subject.toLowerCase().includes(q) ||
        m.from.toLowerCase().includes(q) ||
        m.snippet.toLowerCase().includes(q),
    );
  }, [props.data.messages, props.data.query, searchInput]);

  const unreadCount = props.data.messages.filter((m) => m.unread).length;

  return (
    <div className="right-viewport">
      {/* HEADER BAR */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Native Mail App · Sandboxed HTML · 0 LLM Tokens</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>Mail</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={connected ? "emerald" : "turmeric"} />
              {connected
                ? props.status?.account ?? "Connected"
                : props.status?.needsReauth
                  ? "Needs Reconnect"
                  : "Not Connected"}
            </span>
            {connected && unreadCount > 0 && (
              <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: "var(--agent-accent)" }}>
                {unreadCount} unread
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {connected ? (
            <>
              <button className="neev-btn" onClick={startComposeNew}>
                + Compose
              </button>
              <button className="neev-btn neev-btn-accent" disabled={syncing} onClick={() => fetchFolder(folder)}>
                {syncing ? "Syncing…" : "Sync"}
              </button>
            </>
          ) : (
            <>
              <button className="neev-btn neev-btn-accent" disabled={startingAuth} onClick={handleGoogleSignIn}>
                {startingAuth ? "Opening…" : props.status?.needsReauth ? "Reconnect Google" : "Connect Google"}
              </button>
              <button className="neev-btn" disabled={syncing} onClick={() => fetchFolder(folder)}>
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

      {/* DISCONNECTED VIEW */}
      {!connected ? (
        <div className="neev-card-quiet" style={{ padding: 18, lineHeight: 1.6 }}>
          <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 6 }}>Connect Gmail &amp; Google Calendar Once</div>
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 12 }}>
            {props.status?.error ??
              "Sign in with Google once and both your Native Mail and Native Calendar apps light up immediately."}
          </div>
          <div
            className="tabular"
            style={{ fontSize: 11, color: "var(--ink-muted)", marginBottom: 12, overflowWrap: "anywhere" }}
          >
            Detected CLI: {props.status?.binaryPath ?? "not found"} · Auth method: {props.status?.authMethod}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="neev-btn neev-btn-accent" disabled={startingAuth} onClick={handleGoogleSignIn}>
              {startingAuth ? "Preparing Sign-In…" : "Sign in with Google (Opens Browser)"}
            </button>
            <button className="neev-btn" onClick={() => fetchFolder(folder)}>
              I Signed In — Sync Now
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* COMPOSE / REPLY / FORWARD FORM */}
          {composeMode && (
            <form
              className="neev-card"
              style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
              onSubmit={handleSend}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <SectionLabel>
                  {composeMode === "reply" ? "Threaded Reply" : composeMode === "forward" ? "Forward Email" : "New Email"}
                </SectionLabel>
                <button type="button" className="micro-action-btn" onClick={() => setComposeMode(null)}>
                  ✕
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <input
                  className="neev-input"
                  placeholder="To (email address)…"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
                <input
                  className="neev-input"
                  placeholder="Cc (optional)…"
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                />
              </div>
              <input
                className="neev-input"
                placeholder="Subject…"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
              <textarea
                className="neev-textarea"
                rows={6}
                placeholder="Write your message…"
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setComposeMode(null)}>
                  Cancel
                </button>
                <button type="submit" className="neev-btn neev-btn-accent" disabled={sending || !to.trim() || !subject.trim() || !body.trim()}>
                  {sending ? "Sending…" : "Send Email"}
                </button>
              </div>
            </form>
          )}

          {/* FULL-WIDTH THREAD READER VIEW */}
          {selected ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {/* Reader Top Action Bar */}
              <div
                className="neev-card-quiet"
                style={{
                  padding: "8px 12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <button
                    className="neev-btn"
                    style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={() => {
                      setSelected(null);
                      setDetail(null);
                      setComposeMode(null);
                    }}
                  >
                    ← Inbox
                  </button>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)" }}
                    onClick={() => toggleStar(selected)}
                    title={selected.starred ? "Unstar" : "Star"}
                  >
                    {selected.starred ? "★ Starred" : "☆ Star"}
                  </button>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)" }}
                    onClick={() => toggleUnread(selected)}
                  >
                    {selected.unread ? "Mark Read" : "Mark Unread"}
                  </button>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)" }}
                    onClick={() => handleArchive(selected)}
                  >
                    Archive
                  </button>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)", color: "var(--danger-crimson)" }}
                    onClick={() => handleTrash(selected)}
                  >
                    Trash
                  </button>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <div className="segmented" style={{ fontSize: 11 }}>
                    <button
                      className={viewMode === "html" ? "active" : ""}
                      onClick={() => setViewMode("html")}
                      disabled={!detail?.html}
                    >
                      Rich HTML
                    </button>
                    <button className={viewMode === "clean" ? "active" : ""} onClick={() => setViewMode("clean")}>
                      Clean Text
                    </button>
                  </div>
                  {viewMode === "html" && detail?.html && (
                    <button
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)" }}
                      onClick={() => setLoadImages((v) => !v)}
                      title="Toggle remote email images / tracking pixel shield"
                    >
                      {loadImages ? "Images: On" : "Images: Shielded"}
                    </button>
                  )}
                </div>
              </div>

              {/* Subject + Kiran Co-Founder Strip */}
              <div className="neev-card-quiet" style={{ padding: "12px 14px" }}>
                <div style={{ fontWeight: 800, fontSize: 16, lineHeight: 1.3, marginBottom: 8 }}>
                  {detail?.subject ?? selected.subject}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    className="neev-btn neev-btn-accent"
                    style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={() => {
                      const focus = detail?.messages[detail.messages.length - 1] ?? selected;
                      startReply(focus, "reply");
                    }}
                  >
                    ↩ Reply
                  </button>
                  <button
                    className="neev-btn"
                    style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={() => {
                      const focus = detail?.messages[detail.messages.length - 1] ?? selected;
                      startReply(focus, "forward");
                    }}
                  >
                    ↪ Forward
                  </button>
                  <span style={{ opacity: 0.35 }}>|</span>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)" }}
                    onClick={() =>
                      props.onDraftToChat(
                        `Summarize this email cleanly in 3 bullets and tell me if any action is needed:\nFrom: ${selected.from}\nSubject: ${selected.subject}\n\n${(detail?.cleanText ?? selected.snippet).slice(0, 1800)}`,
                      )
                    }
                  >
                    Summarize ↳
                  </button>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)" }}
                    onClick={() =>
                      props.onDraftToChat(
                        `Draft a concise, high-signal reply to this email from ${selected.from} (Subject: "${selected.subject}"):\n\n${(detail?.cleanText ?? selected.snippet).slice(0, 1400)}`,
                      )
                    }
                  >
                    Draft Reply ↳
                  </button>
                  <button
                    className="micro-action-btn"
                    style={{ border: "1px solid var(--border-subtle)" }}
                    onClick={() =>
                      props.onDraftToChat(
                        `Create a Company Task from this email if actionable: From ${selected.from}, Subject "${selected.subject}". Key details:\n${(detail?.cleanText ?? selected.snippet).slice(0, 900)}`,
                      )
                    }
                  >
                    Create Task ↳
                  </button>
                </div>
              </div>

              {/* Conversation Thread Messages */}
              {loadingDetail ? (
                <div className="neev-card-quiet" style={{ padding: 24, textAlign: "center", fontSize: 13, color: "var(--ink-muted)" }}>
                  Loading rich email &amp; conversation thread…
                </div>
              ) : (
                (detail?.messages ?? []).map((m, idx) => {
                  const sender = parseSender(m.from);
                  const isOpen = Boolean(expandedMsgIds[m.id]) || (detail?.messages.length ?? 0) === 1;
                  return (
                    <div key={m.id} className="neev-card-quiet" style={{ padding: 0, overflow: "hidden" }}>
                      <div
                        onClick={() =>
                          setExpandedMsgIds((prev) => ({ ...prev, [m.id]: !isOpen }))
                        }
                        style={{
                          padding: "11px 14px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          cursor: "pointer",
                          borderBottom: isOpen ? "1px solid var(--border-subtle)" : "none",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                          <div
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 6,
                              background: sender.color,
                              color: "#FFFFFF",
                              fontWeight: 800,
                              fontSize: 11.5,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            {sender.initials}
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 800, fontSize: 13 }}>{sender.name}</span>
                              <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                &lt;{sender.email}&gt;
                              </span>
                            </div>
                            <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              {isOpen ? `To: ${m.to || "me"}${m.cc ? ` · Cc: ${m.cc}` : ""}` : m.snippet}
                            </div>
                          </div>
                        </div>
                        <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", flexShrink: 0 }}>
                          {(detail?.messages.length ?? 0) > 1 && `#${idx + 1} · `}
                          {formatMailTime(m.date, m.internalDateMs)}
                        </div>
                      </div>

                      {isOpen && (
                        <div>
                          {m.attachments.length > 0 && (
                            <div
                              style={{
                                padding: "8px 14px",
                                borderBottom: "1px solid var(--border-subtle)",
                                display: "flex",
                                gap: 6,
                                flexWrap: "wrap",
                              }}
                            >
                              {m.attachments.map((att, ai) => (
                                <span key={`${att.filename}-${ai}`} className="neev-badge tabular" style={{ fontSize: 11 }}>
                                  📎 {att.filename} ({formatBytes(att.size)})
                                </span>
                              ))}
                            </div>
                          )}

                          {viewMode === "html" && m.html ? (
                            <iframe
                              title={`Email ${m.id}`}
                              sandbox="allow-popups allow-popups-to-escape-sandbox"
                              srcDoc={buildSandboxedEmailDoc(m.html, loadImages)}
                              style={{
                                width: "100%",
                                height: "58vh",
                                minHeight: 420,
                                border: "none",
                                display: "block",
                                background: "#FFFFFF",
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                padding: "14px 16px",
                                fontSize: 13.5,
                                lineHeight: 1.65,
                                whiteSpace: "pre-wrap",
                                overflowWrap: "anywhere",
                                maxHeight: "58vh",
                                overflowY: "auto",
                              }}
                            >
                              {m.cleanText || m.text || m.snippet}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            /* INBOX / FOLDER LIST VIEW */
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <div className="segmented">
                  {FOLDERS.map((f) => (
                    <button
                      key={f.id}
                      className={folder === f.id ? "active" : ""}
                      onClick={() => fetchFolder(f.id)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <form
                  style={{ display: "flex", gap: 5, flex: "1 1 200px", maxWidth: 280 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void fetchFolder(folder, searchInput);
                  }}
                >
                  <input
                    className="neev-input"
                    style={{ padding: "5px 9px", fontSize: 12 }}
                    placeholder="Search Gmail (Enter)…"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                  />
                  {searchInput && (
                    <button
                      type="button"
                      className="micro-action-btn"
                      onClick={() => {
                        setSearchInput("");
                        void fetchFolder(folder, "");
                      }}
                    >
                      ✕
                    </button>
                  )}
                </form>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {visibleMessages.map((m) => {
                  const sender = parseSender(m.from);
                  return (
                    <div
                      key={m.id}
                      className="neev-card-quiet"
                      onClick={() => openMessage(m)}
                      style={{
                        padding: "10px 12px",
                        cursor: "pointer",
                        borderLeft: m.unread ? "3px solid var(--agent-accent)" : undefined,
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                      }}
                    >
                      <div
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 6,
                          background: sender.color,
                          color: "#FFFFFF",
                          fontWeight: 800,
                          fontSize: 11,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          marginTop: 2,
                        }}
                      >
                        {sender.initials}
                      </div>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                            <span
                              style={{
                                fontWeight: m.unread ? 800 : 600,
                                fontSize: 13,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {sender.name}
                            </span>
                            {m.hasAttachments && (
                              <span style={{ fontSize: 11, opacity: 0.7 }} title="Has attachments">
                                📎
                              </span>
                            )}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              {formatMailTime(m.date, m.internalDateMs)}
                            </span>
                            <button
                              className="micro-action-btn"
                              style={{ padding: "1px 4px", color: m.starred ? "var(--turmeric-gold)" : "var(--ink-muted)" }}
                              onClick={(e) => toggleStar(m, e)}
                              title={m.starred ? "Unstar" : "Star"}
                            >
                              {m.starred ? "★" : "☆"}
                            </button>
                            <button
                              className="micro-action-btn"
                              style={{ padding: "1px 4px" }}
                              onClick={(e) => handleArchive(m, e)}
                              title="Archive"
                            >
                              ⌸
                            </button>
                          </div>
                        </div>

                        <div
                          style={{
                            fontWeight: m.unread ? 800 : 600,
                            fontSize: 13,
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {m.subject}
                        </div>

                        <div
                          style={{
                            fontSize: 11.5,
                            color: "var(--ink-muted)",
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {m.snippet}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {visibleMessages.length === 0 && (
                  <div className="neev-card-quiet" style={{ padding: 18, fontSize: 13, color: "var(--ink-muted)", textAlign: "center" }}>
                    No messages in {FOLDERS.find((f) => f.id === folder)?.label ?? folder}
                    {searchInput ? ` matching "${searchInput}"` : ""}.
                  </div>
                )}

                {props.data.nextPageToken && (
                  <button className="neev-btn" disabled={loadingMore} onClick={handleLoadMore} style={{ alignSelf: "center" }}>
                    {loadingMore ? "Loading more…" : "Load More Emails"}
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
