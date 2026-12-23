import React, { useEffect, useState } from "react";
import { api } from "../api.ts";

export interface ChatMemoryInboxItem {
  id: string;
  content: string;
  memoryType?: string;
  trust?: string;
  status?: "pending" | "confirmed" | "rejected";
}

export interface ChatMemoryInboxPayload {
  items: ChatMemoryInboxItem[];
}

export function ChatMemoryInboxCard({
  payload,
  onReviewed,
}: {
  payload: ChatMemoryInboxPayload;
  onReviewed?: () => void;
}) {
  const items = payload.items ?? [];
  const [resolved, setResolved] = useState<Record<string, "confirmed" | "rejected">>(() => {
    const initial: Record<string, "confirmed" | "rejected"> = {};
    for (const it of items) {
      if (it.status === "confirmed" || it.status === "rejected") {
        initial[it.id] = it.status;
      }
    }
    return initial;
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  // Sync persisted statuses if event metadata updates over SSE, and cross-check live pending
  // Memory Inbox for any legacy items lacking persisted `status` so refreshes never re-prompt!
  useEffect(() => {
    const nextFromMeta: Record<string, "confirmed" | "rejected"> = {};
    let hasUnmarked = false;
    for (const it of items) {
      if (it.status === "confirmed" || it.status === "rejected") {
        nextFromMeta[it.id] = it.status;
      } else {
        hasUnmarked = true;
      }
    }
    if (Object.keys(nextFromMeta).length > 0) {
      setResolved((prev) => ({ ...nextFromMeta, ...prev }));
    }
    if (!hasUnmarked || items.length === 0) return;

    let cancelled = false;
    void api
      .memoryInbox()
      .then((res) => {
        if (cancelled) return;
        const stillPending = new Set((res.items ?? []).map((m) => m.id));
        const inferred: Record<string, "confirmed" | "rejected"> = {};
        for (const it of items) {
          if (!it.status && !stillPending.has(it.id)) {
            inferred[it.id] = "confirmed";
          }
        }
        if (Object.keys(inferred).length > 0) {
          setResolved((prev) => ({ ...inferred, ...prev }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [items]);

  if (items.length === 0) return null;

  const remaining = items.filter((it) => !resolved[it.id]).length;

  return (
    <div
      style={{
        borderRadius: 14,
        border: "1px solid color-mix(in srgb, var(--accent) 32%, var(--border-subtle))",
        background: "color-mix(in srgb, var(--accent) 5%, var(--bg-surface))",
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        maxWidth: 560,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <strong style={{ fontSize: 13 }}>
          ✨ I learned {items.length} thing{items.length === 1 ? "" : "s"} today — look right?
        </strong>
        <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
          {remaining === 0 ? "All reviewed" : `${remaining} left`}
        </span>
      </div>
      {items.map((item) => {
        const state = resolved[item.id];
        return (
          <div
            key={item.id}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "7px 10px",
              borderRadius: 10,
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              opacity: state ? 0.65 : 1,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: "0.03em",
                    padding: "1px 6px",
                    borderRadius: 6,
                    background: "var(--bg-muted, rgba(0,0,0,0.06))",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {(item.memoryType ?? "memory").replace(/_/g, " ")}
                </span>
                <span style={{ fontSize: 12.5, lineHeight: 1.45, textDecoration: state === "rejected" ? "line-through" : "none" }}>
                  {item.content}
                </span>
              </div>
            </div>
            <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
              {state ? (
                <span style={{ fontSize: 11.5, fontWeight: 600, color: state === "confirmed" ? "var(--pigment-emerald)" : "var(--ink-muted)" }}>
                  {state === "confirmed" ? "✓ Pinned" : "Removed"}
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    className="neev-btn neev-btn-accent"
                    style={{ padding: "4px 9px", fontSize: 11 }}
                    disabled={busyId === item.id}
                    onClick={async () => {
                      setBusyId(item.id);
                      try {
                        await api.confirmInboxMemory(item.id);
                        setResolved((prev) => ({ ...prev, [item.id]: "confirmed" }));
                        onReviewed?.();
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    className="neev-btn"
                    style={{ padding: "4px 8px", fontSize: 11 }}
                    disabled={busyId === item.id}
                    onClick={async () => {
                      setBusyId(item.id);
                      try {
                        await api.rejectInboxMemory(item.id);
                        setResolved((prev) => ({ ...prev, [item.id]: "rejected" }));
                        onReviewed?.();
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
