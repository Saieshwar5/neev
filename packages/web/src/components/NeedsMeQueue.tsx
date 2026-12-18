import React, { useState } from "react";
import type { NeedsMeItem } from "@neev/core";
import { api } from "../api.ts";

interface Props {
  items: NeedsMeItem[];
  shutterTab?: React.ReactNode;
  onBackToChat: () => void;
  onDiscussInChat: (prompt: string) => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onRefresh: () => void;
}

const CATEGORY_META: Record<NeedsMeItem["category"], { label: string; color: string }> = {
  money_commitment: { label: "MONEY & COMMITMENT", color: "var(--pigment-vermilion)" },
  blocked_job: { label: "BLOCKED JOB · DECISION", color: "var(--pigment-turmeric)" },
  ops_exception: { label: "OPS EXCEPTION", color: "var(--agent-accent)" },
  proactive_move: { label: "PROACTIVE MOVE", color: "var(--status-emerald)" },
};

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
      {/* Same single 40px top strip — flush Kiran shutter tab + Back to Chat */}
      <div className="wing-mode-strip">
        <div className="wing-mode-left" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            className="tabular"
            style={{
              fontSize: 10.5,
              fontWeight: 800,
              padding: "2px 7px",
              borderRadius: 3,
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

      {/* Decision Queue Body */}
      <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
          <b>Founder Decision Queue</b> — Your Right Wing stays untouched so you can verify contracts, webpages, or
          numbers side-by-side while clearing decisions here.
        </div>

        {props.items.length === 0 ? (
          <div
            className="neev-card-quiet"
            style={{
              padding: "28px 20px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 800, color: "var(--status-emerald)" }}>
              ✓ Inbox Zero — Nothing Blocking You
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", maxWidth: 340, lineHeight: 1.55 }}>
              All autonomous work is running smoothly. Routine completions and 1-click Undo receipts live on your{" "}
              <b>HOME</b> Activity Board.
            </div>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ marginTop: 6 }}
              onClick={props.onBackToChat}
            >
              Return to Chat
            </button>
          </div>
        ) : (
          props.items.map((item) => {
            const meta = CATEGORY_META[item.category] ?? CATEGORY_META.blocked_job;
            const isDeclining = decliningId === item.id;
            return (
              <div
                key={item.id}
                className="neev-card-quiet"
                style={{
                  padding: "12px 14px",
                  borderLeft: `3.5px solid ${meta.color}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 7,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="tabular" style={{ fontSize: 10, fontWeight: 800, color: meta.color, letterSpacing: "0.04em" }}>
                    {meta.label}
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
