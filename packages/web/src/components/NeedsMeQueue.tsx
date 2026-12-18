import React, { useState } from "react";
import type { NeedsMeItem } from "@neev/core";
import { api } from "../api.ts";

interface Props {
  items: NeedsMeItem[];
  shutterTab?: React.ReactNode;
  embedded?: boolean;
  onBackToChat: () => void;
  onDiscussInChat: (prompt: string) => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onRefresh: () => void;
}

const CATEGORY_META: Record<NeedsMeItem["category"], { icon: string; label: string; color: string }> = {
  money_commitment: { icon: "💳", label: "Confirm & Spend", color: "var(--pigment-vermilion)" },
  blocked_job: { icon: "💬", label: "Needs Your Call", color: "var(--pigment-turmeric)" },
  ops_exception: { icon: "🔑", label: "Action / Sign In", color: "var(--agent-accent)" },
  proactive_move: { icon: "✨", label: "Review Suggestion", color: "var(--status-emerald)" },
};

function resolveFriendlyType(item: NeedsMeItem): { icon: string; label: string; color: string } {
  const text = `${item.title} ${item.impact ?? ""}`.toLowerCase();
  if (/sign in|login|cookie|captcha|session|oauth|auth/.test(text)) {
    return { icon: "🔑", label: "Sign In", color: "var(--pigment-vermilion)" };
  }
  if (/question|\?|clarif|travel|prefer/.test(text)) {
    return { icon: "💬", label: "Quick Question", color: "var(--pigment-turmeric)" };
  }
  return CATEGORY_META[item.category] ?? CATEGORY_META.blocked_job;
}

export function NeedsMeQueue(props: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [decliningId, setDecliningId] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState("");

  async function decide(id: string, action: "approve" | "decline" | "snooze", reason?: string) {
    setBusyId(id);
    try {
      await api.needsMeDecide(id, action, reason ? { reason } : undefined);
      setDecliningId(null);
      setDeclineReason("");
      props.onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {!props.embedded && (
      <div className="wing-mode-strip">
        <div className="wing-mode-left" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            className="tabular"
            style={{
              fontSize: 10.5,
              fontWeight: 800,
              padding: "2px 7px",
              borderRadius: 999,
              background: props.items.length > 0 ? "var(--pigment-vermilion)" : "var(--status-emerald)",
              color: "#FAF7F1",
            }}
          >
            NEEDS ME · {props.items.length}
          </span>
        </div>
        <div className="wing-mode-center">{props.shutterTab}</div>
        <div className="wing-mode-right">
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 8px", fontWeight: 700 }}
            onClick={props.onBackToChat}
          >
            ← Chat
          </button>
        </div>
      </div>
      )}

      {/* Decision Queue Body */}
      <div style={{ flex: 1, overflowY: "auto", padding: props.embedded ? "2px 0" : "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 12, color: "var(--ink-muted)", lineHeight: 1.5 }}>
          Created only when your agent works on its own while you&apos;re away and needs an approval, a quick answer, or a sign-in.
        </div>

        {props.items.length === 0 ? (
          <div
            className="neev-card-quiet"
            style={{
              padding: "32px 20px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 22 }}>🌿</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "var(--status-emerald)" }}>
              All Clear — Nothing Needs You
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", maxWidth: 380, lineHeight: 1.55 }}>
              Whenever an autonomous task, heartbeat, or schedule needs your decision while you&apos;re away, it will show up cleanly here and on your left companion card.
            </div>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ marginTop: 6 }}
              onClick={props.onBackToChat}
            >
              Back to Chat
            </button>
          </div>
        ) : (
          props.items.map((item) => {
            const meta = resolveFriendlyType(item);
            const isDeclining = decliningId === item.id;
            return (
              <div
                key={item.id}
                className="neev-card-quiet"
                style={{
                  padding: "13px 15px",
                  borderLeft: `3.5px solid ${meta.color}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 7,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: meta.color }}>
                    {meta.icon} {meta.label}
                  </span>
                  {item.rightTarget && (
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", fontSize: 10.5 }}
                      onClick={() => props.onOpenRightTarget(item.rightTarget!)}
                    >
                      {item.rightTarget.label} ↗
                    </button>
                  )}
                </div>

                <div style={{ fontSize: 13.5, fontWeight: 800, lineHeight: 1.35 }}>{item.title}</div>

                {item.impact && (
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    <b>Impact:</b> {item.impact}
                  </div>
                )}

                {item.recommendation && (
                  <div
                    style={{
                      padding: "7px 10px",
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 3,
                      fontSize: 12,
                      color: "var(--ink-secondary)",
                      lineHeight: 1.45,
                    }}
                  >
                    {item.recommendation}
                  </div>
                )}

                {isDeclining ? (
                  <form
                    style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 2 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void decide(item.id, "decline", declineReason.trim() || undefined);
                    }}
                  >
                    <input
                      autoFocus
                      className="neev-input"
                      style={{ flex: "1 1 160px", fontSize: 12, padding: "4px 8px" }}
                      placeholder="Optional boundary for Kiran's memory (e.g. Never exceed ₹400/unit)…"
                      value={declineReason}
                      onChange={(e) => setDeclineReason(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="neev-btn neev-btn-danger"
                      style={{ padding: "4px 10px", fontSize: 11 }}
                      disabled={busyId === item.id}
                    >
                      Confirm Decline
                    </button>
                    <button
                      type="button"
                      className="micro-action-btn"
                      onClick={() => {
                        setDecliningId(null);
                        setDeclineReason("");
                      }}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
                    <button
                      type="button"
                      className="neev-btn neev-btn-accent"
                      style={{ padding: "4px 10px", fontSize: 11.5 }}
                      disabled={busyId === item.id}
                      onClick={() => void decide(item.id, "approve")}
                    >
                      ✓ {item.primaryLabel || "Approve"}
                    </button>
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", padding: "4px 8px" }}
                      onClick={() =>
                        props.onDiscussInChat(
                          `Before I decide on "${item.title}", explain the key risks, alternatives, and why you recommend this.`,
                        )
                      }
                    >
                      💬 Discuss in Chat
                    </button>
                    {item.source === "custom" && (
                      <button
                        type="button"
                        className="micro-action-btn"
                        style={{ border: "1px solid var(--border-subtle)", padding: "4px 7px" }}
                        disabled={busyId === item.id}
                        onClick={() => void decide(item.id, "snooze")}
                        title="Snooze for 2 hours"
                      >
                        ⏰ 2h
                      </button>
                    )}
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ color: "var(--danger-crimson)", padding: "4px 7px" }}
                      disabled={busyId === item.id}
                      onClick={() => setDecliningId(item.id)}
                    >
                      ✕ {item.secondaryLabel || "Decline"}
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
