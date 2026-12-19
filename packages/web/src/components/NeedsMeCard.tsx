import React, { useState } from "react";
import type { NeedsMeItem, NeedsMeKind, NeedsMeResponsePayload, RunnerId } from "@neev/core";
import { api } from "../api.ts";

export interface NeedsMeCardProps {
  item: NeedsMeItem;
  agentName: string;
  onResponded: (summary: string) => Promise<void> | void;
  onReconnectProvider: (runnerId: Exclude<RunnerId, "replay">) => void;
  onOpenScheduleDraft: (title: string) => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onRefresh: () => void;
}

const KIND_META: Record<NeedsMeKind, { icon: string; label: string }> = {
  draft_review: { icon: "✉️", label: "Draft Review" },
  content_review: { icon: "🎨", label: "Content Review" },
  decision_choice: { icon: "🧭", label: "Decision" },
  input_needed: { icon: "📝", label: "Input Needed" },
  money_approval: { icon: "💳", label: "Money Approval" },
  action_approval: { icon: "🛡️", label: "Tool Approval" },
  human_handoff: { icon: "🔑", label: "Handoff" },
  alert_escalation: { icon: "⚡", label: "Escalation" },
};

function formatPastShort(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function NeedsMeCard(props: NeedsMeCardProps) {
  const { item } = props;
  const kind: NeedsMeKind = item.kind ?? "alert_escalation";
  const meta = KIND_META[kind] ?? KIND_META.alert_escalation;

  const [busy, setBusy] = useState(false);
  const [editedBody, setEditedBody] = useState(item.payload?.draft?.body ?? item.payload?.content?.body ?? "");
  const [showRevision, setShowRevision] = useState(false);
  const [revisionNote, setRevisionNote] = useState("");
  const [showDeclineNote, setShowDeclineNote] = useState(false);
  const [declineNote, setDeclineNote] = useState("");
  const [answers, setAnswers] = useState<Record<string, unknown>>(() => {
    const init: Record<string, unknown> = {};
    for (const f of item.payload?.fields ?? []) {
      init[f.id] = f.defaultValue ?? (f.type === "boolean" ? false : f.type === "select" ? (f.options?.[0] ?? "") : "");
    }
    return init;
  });
  const [rememberDefault, setRememberDefault] = useState(true);

  async function sendResponse(payload: NeedsMeResponsePayload) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.needsMeRespond(item.id, payload);
      await props.onResponded(res.summary || `Updated "${item.title}".`);
    } finally {
      setBusy(false);
    }
  }

  async function handlePrimaryApprove() {
    if (item.rightTarget?.pathOrUrl?.startsWith("neev://reconnect/")) {
      const rid = item.rightTarget.pathOrUrl.slice("neev://reconnect/".length) as Exclude<RunnerId, "replay">;
      props.onReconnectProvider(rid);
      return;
    }
    if (/schedule|automation/i.test(`${item.primaryLabel ?? ""} ${item.rightTarget?.label ?? ""}`) && !item.onApprove) {
      await sendResponse({ action: "approve" });
      props.onOpenScheduleDraft(item.title.replace(/^Automate recurring\s+/i, "").replace(/\s+workflow$/i, ""));
      return;
    }
    if (kind === "draft_review") {
      await sendResponse({ action: "approve", editedBody });
      return;
    }
    if (kind === "content_review") {
      await sendResponse({ action: "approve", editedBody });
      return;
    }
    if (kind === "human_handoff") {
      await sendResponse({ action: "handoff_done" });
      return;
    }
    await sendResponse({ action: "approve" });
  }

  const draft = item.payload?.draft;
  const content = item.payload?.content;
  const choices = item.payload?.choices;
  const fields = item.payload?.fields;
  const money = item.payload?.money;
  const handoff = item.payload?.handoff;
  const toolPreview = item.payload?.toolArgsPreview;

  return (
    <div className="os-card studio-needs-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
      {/* Header Row */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="studio-hot-tag">
              {meta.icon} {meta.label}
            </span>
            {item.urgency === "urgent" && (
              <span className="neev-badge" style={{ color: "var(--pigment-crimson)", fontWeight: 650, fontSize: 10.5 }}>
                Urgent
              </span>
            )}
            {item.onApprove && item.onApprove.mode !== "notify_only" && (
              <span className="neev-badge" style={{ color: "var(--pigment-emerald)", fontSize: 10.5 }}>
                ⚡ Live resume
              </span>
            )}
            <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {formatPastShort(item.createdAt)}
            </span>
          </div>
          <div style={{ fontSize: 14, fontWeight: 680, marginTop: 4 }}>{item.title}</div>
          {(item.impact || item.recommendation) && (
            <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
              {item.impact || item.recommendation}
            </div>
          )}
        </div>
      </div>

      {/* 1. DRAFT REVIEW — Inline Editable Draft */}
      {kind === "draft_review" && draft && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, background: "var(--surface-2)", padding: 10, borderRadius: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 11.5, color: "var(--ink-muted)" }}>
            <span className="neev-badge" style={{ fontSize: 10.5 }}>{draft.channel}</span>
            {draft.recipient && <span>To: <strong>{draft.recipient}</strong></span>}
            {draft.subject && <span>Subject: <strong>{draft.subject}</strong></span>}
          </div>
          {draft.sourceContext && (
            <details style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              <summary style={{ cursor: "pointer" }}>Source context</summary>
              <div style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{draft.sourceContext}</div>
            </details>
          )}
          <textarea
            className="neev-input"
            rows={4}
            style={{ fontSize: 12.5, lineHeight: 1.45, resize: "vertical" }}
            value={editedBody}
            readOnly={draft.editable === false}
            onChange={(e) => setEditedBody(e.target.value)}
          />
        </div>
      )}

      {/* 2. CONTENT REVIEW — Post / Creative / Copy Preview */}
      {kind === "content_review" && content && (
        <div style={{ display: "flex", flexDirection: "column", gap: 7, background: "var(--surface-2)", padding: 10, borderRadius: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 11.5, color: "var(--ink-muted)" }}>
            {content.platform && <span className="neev-badge" style={{ fontSize: 10.5 }}>{content.platform}</span>}
            {content.scheduledFor && <span>Scheduled: <strong>{content.scheduledFor}</strong></span>}
            {content.title && <strong>{content.title}</strong>}
          </div>
          {content.mediaPath && (
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              Media: <code>{content.mediaPath}</code>
            </div>
          )}
          <textarea
            className="neev-input"
            rows={3}
            style={{ fontSize: 12.5, lineHeight: 1.45, resize: "vertical" }}
            value={editedBody}
            onChange={(e) => setEditedBody(e.target.value)}
          />
        </div>
      )}

      {/* 3. DECISION CHOICE — Clickable Option Cards */}
      {kind === "decision_choice" && choices && choices.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: 7 }}>
          {choices.map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={busy}
              className="neev-btn"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                textAlign: "left",
                gap: 3,
                padding: "9px 11px",
                borderColor: opt.recommended ? "var(--agent-accent)" : undefined,
              }}
              onClick={() => void sendResponse({ action: "choose", choiceId: opt.id, choiceLabel: opt.label })}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", justifyContent: "space-between" }}>
                <span style={{ fontWeight: 660, fontSize: 12.5 }}>{opt.label}</span>
                {opt.recommended && (
                  <span style={{ fontSize: 10, color: "var(--agent-accent)", fontWeight: 700 }}>★ Pick</span>
                )}
              </div>
              {opt.description && (
                <span style={{ fontSize: 11, color: "var(--ink-muted)", fontWeight: 400 }}>{opt.description}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* 4. INPUT NEEDED — Compact Typed Form */}
      {kind === "input_needed" && fields && fields.length > 0 && (
        <form
          style={{ display: "flex", flexDirection: "column", gap: 8, background: "var(--surface-2)", padding: 10, borderRadius: 10 }}
          onSubmit={(e) => {
            e.preventDefault();
            void sendResponse({ action: "submit_input", answers, rememberDefault });
          }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
            {fields.map((f) => (
              <label key={f.id} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span style={{ color: "var(--ink-muted)", fontWeight: 600 }}>
                  {f.label}
                  {f.required ? " *" : ""}
                </span>
                {f.type === "select" ? (
                  <select
                    className="neev-input"
                    style={{ fontSize: 12, padding: "5px 8px" }}
                    value={String(answers[f.id] ?? "")}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [f.id]: e.target.value }))}
                  >
                    {(f.options ?? []).map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                ) : f.type === "boolean" ? (
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(answers[f.id])}
                      onChange={(e) => setAnswers((prev) => ({ ...prev, [f.id]: e.target.checked }))}
                    />
                    <span>{Boolean(answers[f.id]) ? "Yes" : "No"}</span>
                  </label>
                ) : (
                  <input
                    type={f.type === "number" ? "number" : "text"}
                    className="neev-input"
                    style={{ fontSize: 12, padding: "5px 8px" }}
                    placeholder={f.placeholder}
                    required={f.required}
                    value={String(answers[f.id] ?? "")}
                    onChange={(e) =>
                      setAnswers((prev) => ({
                        ...prev,
                        [f.id]: f.type === "number" ? Number(e.target.value) : e.target.value,
                      }))
                    }
                  />
                )}
              </label>
            ))}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--ink-muted)", cursor: "pointer" }}>
              <input type="checkbox" checked={rememberDefault} onChange={(e) => setRememberDefault(e.target.checked)} />
              Remember as default in Memory
            </label>
            <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "5px 13px", fontSize: 12 }} disabled={busy}>
              {busy ? "Sending…" : item.primaryLabel || "Submit Answer"}
            </button>
          </div>
        </form>
      )}

      {/* 5. MONEY APPROVAL — High-Contrast Callout */}
      {kind === "money_approval" && money && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", background: "var(--surface-2)", padding: "9px 12px", borderRadius: 10 }}>
          <div>
            <div className="tabular" style={{ fontSize: 16, fontWeight: 750 }}>
              {money.currency} {money.amount.toLocaleString()}
              {money.recurring ? " / cycle" : ""}
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              Payee: <strong>{money.payee}</strong>
              {money.reason ? ` · ${money.reason}` : ""}
            </div>
          </div>
          <span className="neev-badge" style={{ fontSize: 10.5, color: money.reversible === false ? "var(--pigment-crimson)" : "var(--ink-muted)" }}>
            {money.reversible === false ? "Irreversible" : "Approval required"}
          </span>
        </div>
      )}

      {/* 6. ACTION APPROVAL — Tool Args Preview */}
      {kind === "action_approval" && toolPreview && (
        <details style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
          <summary style={{ cursor: "pointer" }}>Inspect tool arguments ({item.toolName || "tool"})</summary>
          <pre style={{ marginTop: 6, padding: 8, borderRadius: 8, background: "var(--surface-2)", overflowX: "auto", fontSize: 11 }}>
            {JSON.stringify(toolPreview, null, 2).slice(0, 1200)}
          </pre>
        </details>
      )}

      {/* 7. HUMAN HANDOFF — Wall / Instructions */}
      {kind === "human_handoff" && handoff?.instructions && (
        <div style={{ fontSize: 12, background: "var(--surface-2)", padding: "8px 10px", borderRadius: 9 }}>
          {handoff.wall && <strong style={{ marginRight: 6 }}>[{handoff.wall}]</strong>}
          {handoff.instructions}
        </div>
      )}

      {/* Optional Inline Revision Box (for draft/content review) */}
      {showRevision && (
        <div style={{ display: "flex", gap: 6 }}>
          <input
            className="neev-input"
            style={{ flex: 1, fontSize: 12 }}
            placeholder={`Tell ${props.agentName} what to change (e.g. "Make tone warmer and offer 15% credit")`}
            value={revisionNote}
            onChange={(e) => setRevisionNote(e.target.value)}
          />
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            style={{ padding: "5px 11px", fontSize: 12 }}
            disabled={busy || !revisionNote.trim()}
            onClick={() => void sendResponse({ action: "request_changes", note: revisionNote, editedBody })}
          >
            Send Feedback
          </button>
        </div>
      )}

      {/* Optional Decline-to-Learn Reason Box */}
      {showDeclineNote && (
        <div style={{ display: "flex", gap: 6 }}>
          <input
            className="neev-input"
            style={{ flex: 1, fontSize: 12 }}
            placeholder="Optional rule to remember (e.g. 'Never offer refunds over $50 without defect photo')"
            value={declineNote}
            onChange={(e) => setDeclineNote(e.target.value)}
          />
          <button
            type="button"
            className="neev-btn"
            style={{ padding: "5px 11px", fontSize: 12, color: "var(--pigment-crimson)" }}
            disabled={busy}
            onClick={() => void sendResponse({ action: "decline", note: declineNote })}
          >
            Confirm Decline
          </button>
        </div>
      )}

      {/* Action Buttons Footer */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {item.rightTarget && (
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 10px", fontSize: 11.5 }}
              onClick={() => {
                if (item.rightTarget?.pathOrUrl?.startsWith("neev://reconnect/")) {
                  const rid = item.rightTarget.pathOrUrl.slice("neev://reconnect/".length) as Exclude<RunnerId, "replay">;
                  props.onReconnectProvider(rid);
                  return;
                }
                props.onOpenRightTarget(item.rightTarget!);
              }}
            >
              ↗ {item.rightTarget.label}
            </button>
          )}
          {(kind === "draft_review" || kind === "content_review") && (
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 10px", fontSize: 11.5 }}
              onClick={() => setShowRevision((v) => !v)}
            >
              ✏️ Request Changes
            </button>
          )}
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {kind !== "decision_choice" && kind !== "input_needed" && (
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "5px 13px", fontSize: 12 }}
              disabled={busy}
              onClick={() => void handlePrimaryApprove()}
            >
              {busy ? "Working…" : item.primaryLabel || "Approve"}
            </button>
          )}
          {item.source === "custom" && (
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 10px", fontSize: 11.5 }}
              disabled={busy}
              onClick={() => void sendResponse({ action: "snooze", snoozeMinutes: 120 })}
            >
              Snooze 2h
            </button>
          )}
          <button
            type="button"
            className="neev-btn"
            style={{ padding: "5px 10px", fontSize: 11.5 }}
            disabled={busy}
            onClick={() => {
              if (item.source === "custom" && (kind === "money_approval" || kind === "draft_review" || kind === "content_review") && !showDeclineNote) {
                setShowDeclineNote(true);
                return;
              }
              void sendResponse({ action: "decline" });
            }}
          >
            {item.secondaryLabel || "Decline"}
          </button>
        </div>
      </div>
    </div>
  );
}
