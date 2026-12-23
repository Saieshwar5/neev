import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentIdentity,
  NeedsMeItem,
  NeedsMeKind,
  QuietHandledReceipt,
  RunnerId,
} from "@neev/core";
import type { AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D, type AgentPresenceState } from "./AgentAvatar3D.tsx";
import type { AgentOsTab } from "./AgentOsModal.tsx";
import { NeedsMeCard } from "./NeedsMeCard.tsx";

export interface AwayCatchUpDeskProps {
  mode: "rail" | "sheet";
  avatarId: AgentAvatarId;
  identity: AgentIdentity;
  presenceState: AgentPresenceState;
  live3d: boolean;
  paused3d: boolean;
  awayItems: NeedsMeItem[];
  quietHandled: QuietHandledReceipt[];
  awayDurationMs: number;
  summaryLine?: string;
  allClearFlash: boolean;
  onTuck: () => void;
  onOpenStudio: (tab?: AgentOsTab) => void;
  onResponded: (summary: string) => Promise<void> | void;
  onMoveToChat: (itemId: string) => Promise<void>;
  onReconnectProvider: (runnerId: Exclude<RunnerId, "replay">) => void;
  onOpenScheduleDraft: (title: string) => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onOpenArticle: (articleId: string) => void;
  onDismissQuiet: () => Promise<void> | void;
  onRefresh: () => void;
}

function formatAwayDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return "While away";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m away`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d away`;
  }
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h away`;
}

function formatPastShort(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function accentToneForItem(item: NeedsMeItem): "draft" | "handoff" | "decision" | "alert" {
  const kind: NeedsMeKind = item.kind ?? "alert_escalation";
  if (item.urgency === "urgent" || kind === "human_handoff" || kind === "money_approval") {
    return "handoff";
  }
  if (kind === "draft_review" || kind === "content_review" || kind === "action_approval") {
    return "draft";
  }
  if (kind === "decision_choice" || kind === "input_needed") {
    return "decision";
  }
  return "alert";
}

function miniBadgeForItem(item: NeedsMeItem): { icon: string; label: string } {
  const kind: NeedsMeKind = item.kind ?? "alert_escalation";
  switch (kind) {
    case "draft_review":
      return { icon: "✉️", label: "Draft" };
    case "content_review":
      return { icon: "🎨", label: "Content" };
    case "decision_choice":
      return { icon: "🧭", label: "Decision" };
    case "input_needed":
      return { icon: "📝", label: "Input" };
    case "money_approval":
      return { icon: "💳", label: "Payment" };
    case "action_approval":
      return item.toolName === "gmail_send"
        ? { icon: "✉️", label: "Send Email" }
        : { icon: "🛡️", label: "Approval" };
    case "human_handoff":
      return { icon: "🔑", label: "Sign In" };
    default:
      return { icon: "⚡", label: "Update" };
  }
}

function priorityScore(item: NeedsMeItem): number {
  let score = 0;
  if (item.urgency === "urgent") score += 40;
  else if (item.urgency === "high") score += 25;
  else if (item.urgency === "normal") score += 10;
  if (item.kind === "human_handoff" || item.kind === "money_approval") score += 18;
  else if (item.kind === "action_approval") score += 14;
  else if (item.kind === "decision_choice" || item.kind === "input_needed") score += 8;
  return score;
}

export function AwayCatchUpDesk(props: AwayCatchUpDeskProps) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [quietOpen, setQuietOpen] = useState(false);
  const [batchTotal, setBatchTotal] = useState<number>(props.awayItems.length);
  const prevLenRef = useRef<number>(props.awayItems.length);

  // Track catch-up batch size so segmented progress fills smoothly as the founder clears items to zero.
  useEffect(() => {
    const len = props.awayItems.length;
    if (len > prevLenRef.current) {
      setBatchTotal((cur) => Math.max(cur, len));
    } else if (len === 0 && !props.allClearFlash) {
      setBatchTotal(0);
    } else if (batchTotal === 0 && len > 0) {
      setBatchTotal(len);
    }
    prevLenRef.current = len;
  }, [props.awayItems.length, props.allClearFlash, batchTotal]);

  const sortedItems = useMemo(() => {
    return [...props.awayItems].sort((a, b) => {
      const diff = priorityScore(b) - priorityScore(a);
      return diff !== 0 ? diff : b.createdAt - a.createdAt;
    });
  }, [props.awayItems]);

  // Keep focusedId locked onto a valid item (defaulting to highest-priority item)
  const focusItem = useMemo(() => {
    if (sortedItems.length === 0) return null;
    if (focusedId) {
      const match = sortedItems.find((i) => i.id === focusedId);
      if (match) return match;
    }
    return sortedItems[0]!;
  }, [sortedItems, focusedId]);

  const upNext = useMemo(
    () => (focusItem ? sortedItems.filter((i) => i.id !== focusItem.id) : []),
    [sortedItems, focusItem],
  );

  // Subtle Alt+[ / Alt+] keyboard cycling when Away Desk is visible
  useEffect(() => {
    if (sortedItems.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key !== "[" && e.key !== "]") return;
      e.preventDefault();
      const idx = focusItem ? sortedItems.findIndex((i) => i.id === focusItem.id) : 0;
      const nextIdx =
        e.key === "]"
          ? (idx + 1) % sortedItems.length
          : (idx - 1 + sortedItems.length) % sortedItems.length;
      setFocusedId(sortedItems[nextIdx]!.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sortedItems, focusItem]);

  const totalSlots = Math.max(batchTotal, sortedItems.length, 1);
  const clearedCount = Math.max(0, totalSlots - sortedItems.length);
  const readyDocCount = props.quietHandled.filter(
    (q) => q.kind === "deliverable" || q.kind === "article",
  ).length;
  const durationLabel = formatAwayDuration(props.awayDurationMs);

  const executiveSummary = useMemo(() => {
    if (props.allClearFlash && sortedItems.length === 0) {
      return "Everything from while you were away is handled.";
    }
    if (props.summaryLine && props.summaryLine.trim()) {
      return props.summaryLine;
    }
    const parts: string[] = [];
    if (props.quietHandled.length > 0) {
      parts.push(
        `Handled ${props.quietHandled.length} update${props.quietHandled.length === 1 ? "" : "s"} quietly.`,
      );
    }
    if (sortedItems.length > 0) {
      parts.push(
        `${sortedItems.length} ${sortedItems.length === 1 ? "item needs" : "items need"} your call.`,
      );
    }
    return parts.join(" ") || "Caught up while you were away.";
  }, [props.allClearFlash, props.summaryLine, props.quietHandled.length, sortedItems.length]);

  return (
    <div
      className={`away-desk-island ${props.mode === "sheet" ? "is-sheet" : "is-rail"}`}
      role="region"
      aria-label={`${props.identity.name} — While you were away`}
    >
      {/* 1. CHIEF-OF-STAFF HEADER */}
      <header className="away-desk-head">
        <div className="away-desk-head-row">
          <div className="away-desk-identity">
            <div className="away-desk-avatar-wrap">
              <AgentAvatar3D
                avatarId={props.avatarId}
                state={props.presenceState}
                size={38}
                live3d={props.live3d}
                paused={props.paused3d}
              />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="away-desk-title-row">
                <h2 className="away-desk-title">While you were away</h2>
                <span className="away-duration-pill tabular">{durationLabel}</span>
              </div>
              <div className="away-desk-subtitle">{props.identity.name}’s catch-up brief</div>
            </div>
          </div>

          <div className="away-desk-controls">
            <button
              type="button"
              className="away-head-btn"
              onClick={() => props.onOpenStudio("home")}
              title={`Open ${props.identity.name} Studio (Files, Memory, Automations, Preferences)`}
            >
              Studio ↗
            </button>
            <button
              type="button"
              className="away-head-btn is-icon"
              onClick={props.onTuck}
              title={props.mode === "sheet" ? "Close for now" : "Tuck away for later"}
              aria-label="Tuck away desk"
            >
              {props.mode === "sheet" ? "✕" : "‹"}
            </button>
          </div>
        </div>

        {/* Executive Pulse Box + Segmented Catch-Up Progress Bar */}
        <div className="away-pulse-box">
          <div className="away-pulse-summary">{executiveSummary}</div>
          <div className="away-progress-row">
            <div className="away-progress-rail" aria-hidden="true">
              {props.allClearFlash && sortedItems.length === 0 ? (
                <span className="away-progress-seg is-done" />
              ) : (
                Array.from({ length: Math.min(totalSlots, 8) }).map((_, idx) => {
                  const isDone = idx < clearedCount;
                  const isActive = idx === clearedCount;
                  return (
                    <span
                      key={idx}
                      className={`away-progress-seg ${isDone ? "is-done" : isActive ? "is-active" : ""}`}
                    />
                  );
                })
              )}
            </div>
            <span className="away-counter-pill tabular">
              {props.allClearFlash && sortedItems.length === 0 ? "Done ✓" : `${sortedItems.length} left`}
            </span>
          </div>
        </div>
      </header>

      {/* 2. FOCUS CARD + SLEEK UP-NEXT QUEUE */}
      <div className="away-desk-body">
        {props.allClearFlash && sortedItems.length === 0 ? (
          <div className="away-all-clear-card">
            <div className="away-all-clear-icon">✓</div>
            <div className="away-all-clear-title">You’re all caught up</div>
            <div className="away-all-clear-sub">
              Returning to calm chat. Everything from now on happens live in chat while you’re here.
            </div>
          </div>
        ) : focusItem ? (
          <>
            <div className={`away-focus-shell tone-${accentToneForItem(focusItem)}`}>
              <div className="away-focus-accent-bar" aria-hidden="true" />
              <div className="away-focus-inner">
                <NeedsMeCard
                  key={focusItem.id}
                  item={focusItem}
                  agentName={props.identity.name}
                  variant="desk"
                  onMoveToChat={() => props.onMoveToChat(focusItem.id)}
                  onResponded={props.onResponded}
                  onReconnectProvider={props.onReconnectProvider}
                  onOpenScheduleDraft={props.onOpenScheduleDraft}
                  onOpenRightTarget={props.onOpenRightTarget}
                  onRefresh={props.onRefresh}
                />
              </div>
            </div>

            {upNext.length > 0 && (
              <div className="away-upnext-section">
                <div className="away-upnext-head">
                  <span>Up next ({upNext.length})</span>
                  <span className="tabular">Click to focus</span>
                </div>
                <div className="away-upnext-list">
                  {upNext.map((item) => {
                    const badge = miniBadgeForItem(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`away-upnext-row ${item.urgency === "urgent" ? "is-urgent" : ""}`}
                        onClick={() => setFocusedId(item.id)}
                      >
                        <div className="away-upnext-content">
                          <div className="away-upnext-meta">
                            <span className="away-upnext-badge">
                              {badge.icon} {badge.label}
                            </span>
                            {item.urgency === "urgent" && <span className="away-urgent-dot" aria-label="Urgent" />}
                            <span className="tabular away-upnext-time">{formatPastShort(item.createdAt)}</span>
                          </div>
                          <div className="away-upnext-title">{item.title}</div>
                        </div>
                        <span className="away-upnext-arrow" aria-hidden="true">›</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>

      {/* 3. COLLAPSIBLE "HANDLED SILENTLY WHILE AWAY" FOOTER DRAWER */}
      {props.quietHandled.length > 0 && !props.allClearFlash && (
        <footer className="away-quiet-footer">
          <button
            type="button"
            className="away-quiet-toggle"
            onClick={() => setQuietOpen((v) => !v)}
            aria-expanded={quietOpen}
          >
            <span className="away-quiet-left">
              <span className="away-quiet-check">✓</span>
              <span className="away-quiet-label">
                Handled silently ({props.quietHandled.length})
                {readyDocCount > 0 ? ` · ${readyDocCount} ready to read` : ""}
              </span>
            </span>
            <span className={`away-quiet-chevron ${quietOpen ? "is-open" : ""}`} aria-hidden="true">
              ▴
            </span>
          </button>

          {quietOpen && (
            <div className="away-quiet-list">
              {props.quietHandled.map((receipt) => (
                <div key={receipt.id} className="away-quiet-item">
                  <span className="away-quiet-item-icon" aria-hidden="true">{receipt.icon}</span>
                  <div className="away-quiet-item-text">
                    <div className="away-quiet-item-title">{receipt.title}</div>
                    {receipt.summary && (
                      <div className="away-quiet-item-sub">{receipt.summary}</div>
                    )}
                  </div>
                  {receipt.articleId ? (
                    <button
                      type="button"
                      className="away-quiet-open-btn"
                      onClick={() => props.onOpenArticle(receipt.articleId!)}
                    >
                      Read →
                    </button>
                  ) : receipt.rightTarget ? (
                    <button
                      type="button"
                      className="away-quiet-open-btn"
                      onClick={() => props.onOpenRightTarget(receipt.rightTarget!)}
                    >
                      Open →
                    </button>
                  ) : null}
                </div>
              ))}
              <div className="away-quiet-clear-row">
                <button
                  type="button"
                  className="away-quiet-clear-btn"
                  onClick={() => void props.onDismissQuiet()}
                >
                  Clear quiet receipts
                </button>
              </div>
            </div>
          )}
        </footer>
      )}
    </div>
  );
}
