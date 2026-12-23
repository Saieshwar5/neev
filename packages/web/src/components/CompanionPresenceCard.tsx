import React, { useEffect, useState } from "react";
import type {
  ActiveTurnState,
  AgentIdentity,
  AgentTask,
  AutonomySnapshot,
  NeedsMeItem,
  TimelineEvent,
} from "@neev/core";
import { api } from "../api.ts";
import type { AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D, type AgentPresenceState } from "./AgentAvatar3D.tsx";
import type { AgentOsTab } from "./AgentOsModal.tsx";

export interface CompanionPresenceCardProps {
  mode: "orb" | "vertical" | "folded";
  avatarId: AgentAvatarId;
  identity: AgentIdentity;
  presenceState: AgentPresenceState;
  activeTurn: ActiveTurnState | null;
  agentTasks: AgentTask[];
  chatEvents: TimelineEvent[];
  needsMe: NeedsMeItem[];
  awayWaitingCount?: number;
  onReopenAwayDesk?: () => void;
  onToggleAwayPopover?: () => void;
  autonomy: AutonomySnapshot;
  autonomousPaused: boolean;
  quietBrowsing: { reason: string; url?: string } | null;
  stageTabCount: number;
  activeViewportLabel?: string | null;
  readyReveal?: { title: string; icon: string } | null;
  onOpenReadyReveal?: () => void;
  paused3d: boolean;
  live3d: boolean;
  onOpenAgentOs: (tab?: AgentOsTab) => void;
  onWatchStage: () => void;
  onOpenRightTarget: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

function relativeTimeShort(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

function classifyNeedBadge(item: NeedsMeItem): { icon: string; label: string } {
  const titleLower = `${item.title} ${item.impact ?? ""}`.toLowerCase();
  if (/sign in|login|cookie|captcha|session|oauth|auth/.test(titleLower)) {
    return { icon: "🔑", label: "Sign In" };
  }
  if (/question|\?|clarif|travel|prefer/.test(titleLower)) {
    return { icon: "💬", label: "Quick Q" };
  }
  if (item.category === "money_commitment") {
    return { icon: "💳", label: "Confirm" };
  }
  if (item.category === "proactive_move") {
    return { icon: "✨", label: "Review" };
  }
  if (item.category === "ops_exception") {
    return { icon: "⚠️", label: "Action" };
  }
  return { icon: "✉️", label: "Approve" };
}

function deriveActiveTaskTitle(
  activeTurn: ActiveTurnState | null,
  chatEvents: TimelineEvent[],
  quietBrowsing: { reason: string; url?: string } | null,
): string {
  if (quietBrowsing?.reason) {
    return quietBrowsing.reason.slice(0, 44);
  }
  for (let i = chatEvents.length - 1; i >= 0; i -= 1) {
    const ev = chatEvents[i];
    if (ev && ev.role === "user" && ev.content.trim()) {
      const cleaned = ev.content.replace(/\s+/g, " ").trim();
      return cleaned.length > 36 ? `${cleaned.slice(0, 35)}…` : cleaned;
    }
  }
  if (activeTurn?.origin === "autonomous") return "Autonomous Task";
  return "Working on request";
}

function deriveWorkingWhisper(
  activeTurn: ActiveTurnState | null,
  quietBrowsing: { reason: string; url?: string } | null,
  elapsedSec: number,
): { whisper: string; stepIndex: number; pct: number } {
  const rawCount = activeTurn?.rawLines?.length ?? 0;
  const textLen = activeTurn?.text?.trim().length ?? 0;

  let whisper = quietBrowsing?.reason
    ? quietBrowsing.reason
    : textLen > 40
      ? "Writing clear response…"
      : rawCount > 3
        ? "Running tools & checking…"
        : activeTurn?.model
          ? `Thinking with ${activeTurn.model}…`
          : "Thinking through steps…";

  if (whisper.length > 34) {
    whisper = `${whisper.slice(0, 33)}…`;
  }

  // Smooth calm 4-stage visual progression (never stuck at 0% or jumping wildly)
  const stepIndex =
    textLen > 80
      ? 3
      : rawCount > 2 || elapsedSec >= 12
        ? 2
        : elapsedSec >= 4 || rawCount > 0
          ? 1
          : 0;

  const pct =
    stepIndex === 3
      ? Math.min(94, 78 + Math.floor(textLen / 80))
      : stepIndex === 2
        ? Math.min(76, 52 + Math.min(24, elapsedSec))
        : stepIndex === 1
          ? Math.min(50, 26 + elapsedSec * 2)
          : Math.min(24, 12 + elapsedSec * 3);

  return { whisper, stepIndex, pct };
}

export function CompanionPresenceCard(props: CompanionPresenceCardProps) {
  const [busyNeedId, setBusyNeedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const runningTasks = props.agentTasks.filter((t) => t.status === "running");
  const queuedTasks = props.agentTasks.filter((t) => t.status === "queued");
  const isWorking =
    runningTasks.length > 0 ||
    props.activeTurn?.status === "running" ||
    props.presenceState === "working" ||
    props.presenceState === "thinking" ||
    props.presenceState === "coding" ||
    props.presenceState === "browsing";
  const topNeed = props.needsMe[0] ?? null;

  useEffect(() => {
    if (!isWorking) return;
    setNowMs(Date.now());
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [isWorking]);

  const elapsedSec =
    isWorking && props.activeTurn?.startedAt
      ? Math.max(0, Math.floor((nowMs - props.activeTurn.startedAt) / 1000))
      : 0;

  const enabledSchedules = props.autonomy.schedules.filter((s) => s.enabled).length;
  const enabledTriggers = props.autonomy.triggers.filter((t) => t.enabled).length;
  const totalRoutines =
    enabledSchedules + enabledTriggers + (props.autonomy.heartbeat.enabled ? 1 : 0);

  const hbLastRun = props.autonomy.heartbeat.lastCheckedAt;
  const recentHeartbeat =
    !isWorking &&
    !topNeed &&
    !props.autonomousPaused &&
    props.autonomy.heartbeat.enabled &&
    hbLastRun !== null &&
    Date.now() - hbLastRun < 180_000;

  const cardState: "working" | "needs" | "heartbeat" | "listening" | "idle" = isWorking
    ? "working"
    : props.presenceState === "listening"
      ? "listening"
      : topNeed
        ? "needs"
        : recentHeartbeat
          ? "heartbeat"
          : "idle";

  const statusPillLabel =
    runningTasks.length > 0
      ? `${runningTasks.length} running`
      : cardState === "working"
        ? "Working"
        : cardState === "listening"
          ? "Listening"
          : cardState === "needs"
            ? `${props.needsMe.length} Needs Me`
            : cardState === "heartbeat"
              ? "Heartbeat"
              : "Ready";

  const taskTitle = deriveActiveTaskTitle(props.activeTurn, props.chatEvents, props.quietBrowsing);
  const workProgress = deriveWorkingWhisper(props.activeTurn, props.quietBrowsing, elapsedSec);

  async function handleQuickApprove(e: React.MouseEvent, item: NeedsMeItem) {
    e.stopPropagation();
    if (item.rightTarget && /sign in|login|stage|inspect|review/i.test(item.primaryLabel || item.title)) {
      props.onOpenRightTarget(item.rightTarget);
      return;
    }
    setBusyNeedId(item.id);
    try {
      await api.needsMeDecide(item.id, "approve");
      props.onToast(`Approved "${item.title}" — ${props.identity.name} resumed.`);
      props.onRefresh();
    } catch (err) {
      props.onToast(err instanceof Error ? err.message : "Could not resolve item.");
    } finally {
      setBusyNeedId(null);
    }
  }

  function handleCardClick() {
    if (cardState === "heartbeat") {
      props.onOpenAgentOs("automations");
    } else {
      props.onOpenAgentOs("home");
    }
  }

  // ─── QUIET CORNER ORB (Calm Rest Mode: zero left-side clutter when nothing from away needs attention) ───
  if (props.mode === "orb") {
    const awayWaiting = props.awayWaitingCount ?? 0;
    const orbDetail =
      runningTasks.length > 0
        ? `${runningTasks.length} working`
        : cardState === "working"
          ? workProgress.whisper
          : cardState === "listening"
            ? "Listening…"
            : props.autonomousPaused
              ? "Routines paused"
              : totalRoutines > 0
                ? `${totalRoutines} active`
                : "Ready";

    return (
      <div className="companion-orb-group">
        <button
          type="button"
          className={`companion-corner-orb state-${cardState}`}
          onClick={() => props.onOpenAgentOs("home")}
          title={`Open ${props.identity.name} Studio (Alt+1 · ⌘K)`}
        >
          <div className={`companion-orb-avatar ${isWorking ? "is-working" : ""}`}>
            <AgentAvatar3D
              avatarId={props.avatarId}
              state={props.presenceState}
              size={34}
              live3d={props.live3d}
              paused={props.paused3d}
            />
            <span className={`companion-orb-dot state-${cardState}`} aria-hidden="true" />
          </div>
          <div className="companion-orb-meta">
            <div className="companion-orb-name-row">
              <span className="companion-orb-name">{props.identity.name}</span>
              <span className="companion-orb-status tabular">· {orbDetail}</span>
            </div>
            <div className="companion-orb-sub">Studio ↗</div>
          </div>
        </button>

        {awayWaiting > 0 && props.onReopenAwayDesk && (
          <button
            type="button"
            className="companion-away-reopen-pill"
            onClick={(e) => {
              e.stopPropagation();
              props.onReopenAwayDesk?.();
            }}
            title="Open While You Were Away catch-up brief"
          >
            <span className="companion-away-pulse-dot" aria-hidden="true" />
            <span>
              {awayWaiting} while away
            </span>
            <span aria-hidden="true">›</span>
          </button>
        )}
      </div>
    );
  }

  // ─── FLOATING TOP-OF-CHAT LIQUID GLASS COMPANION PILL (40/60 Split Mode or narrow viewports) ───
  if (props.mode === "folded") {
    const awayWaiting = props.awayWaitingCount ?? 0;
    const foldedDetail =
      runningTasks.length > 0
        ? `${runningTasks[0]!.title}${runningTasks.length > 1 ? ` +${runningTasks.length - 1}` : ""}`
        : cardState === "working"
          ? workProgress.whisper
          : props.activeViewportLabel
            ? props.activeViewportLabel
            : cardState === "listening"
              ? "Listening…"
              : props.autonomousPaused
                ? "Routines paused"
                : "Ready";

    return (
      <div className="companion-floating-pill-group">
        <button
          type="button"
          className={`companion-folded-bar state-${cardState}`}
          onClick={handleCardClick}
          title={`Open ${props.identity.name} Studio (Alt+1 · ⌘K)`}
        >
          <AgentAvatar3D
            avatarId={props.avatarId}
            state={props.presenceState}
            size={32}
            live3d={props.live3d}
            paused={props.paused3d}
          />
          <div style={{ textAlign: "left", minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontWeight: 740, fontSize: 12.5, letterSpacing: "-0.01em", lineHeight: 1.15 }}>
                {props.identity.name}
              </span>
              <span
                className={`companion-pill-dot state-${cardState}`}
                aria-label={statusPillLabel}
                title={statusPillLabel}
              />
            </div>
            <div className="companion-pill-sub">{foldedDetail}</div>
          </div>
        </button>

        {awayWaiting > 0 && props.onToggleAwayPopover && (
          <button
            type="button"
            className="companion-away-reopen-pill"
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleAwayPopover?.();
            }}
            title="Peek at items from while you were away (Left Desk returns when Viewport closes)"
          >
            <span className="companion-away-pulse-dot" aria-hidden="true" />
            <span>{awayWaiting} while away</span>
            <span aria-hidden="true">▾</span>
          </button>
        )}

        {props.readyReveal && props.onOpenReadyReveal && (
          <button
            type="button"
            className="companion-ready-chip"
            onClick={(e) => {
              e.stopPropagation();
              props.onOpenReadyReveal?.();
            }}
            title={`Open ${props.readyReveal.title}`}
          >
            <span>{props.readyReveal.icon}</span>
            <span className="companion-ready-chip-text">{props.readyReveal.title}</span>
            <span>View →</span>
          </button>
        )}
      </div>
    );
  }

  // ─── VERTICAL LIVING LIQUID GLASS COMPANION CARD (Rest Mode Left Margin, ~198px wide) ───
  const badge = topNeed ? classifyNeedBadge(topNeed) : null;

  return (
    <div
      className={`companion-vertical-card state-${cardState}`}
      role="button"
      tabIndex={0}
      onClick={handleCardClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleCardClick();
        }
      }}
      title={`Click to open ${props.identity.name} Agent Page (Alt+1 · ⌘K)`}
    >
      {/* 1. FRAMED 3D COMPANION PORTRAIT WINDOW */}
      <div className="companion-portrait-frame">
        <AgentAvatar3D
          avatarId={props.avatarId}
          state={props.presenceState}
          size={146}
          shape="stage"
          bust
          live3d={props.live3d}
          paused={props.paused3d}
          className="companion-portrait-canvas"
        />

        {/* Floating Soft Status Pill in Top-Left of Portrait */}
        <div className={`companion-status-pill state-${cardState} tabular`}>
          <span className={`companion-status-dot ${cardState !== "idle" ? "is-pulsing" : ""}`} />
          <span>{statusPillLabel}</span>
        </div>
      </div>

      {/* 2. CONTEXT-AWARE LOWER MINI-UI TRAY */}
      <div className="companion-tray">
        {/* STATE A: TASK RUNNING LIVE MINI-UI (shows up to 3 parallel AgentTasks!) */}
        {cardState === "working" && (
          <div className="companion-tray-stack">
            {runningTasks.length > 0 ? (
              <>
                {runningTasks.slice(0, 3).map((t) => {
                  const pct =
                    typeof t.progressPct === "number"
                      ? Math.max(8, Math.min(98, Math.round(t.progressPct)))
                      : 42;
                  return (
                    <div key={t.id} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <div className="companion-tray-row">
                        <span className="companion-tray-title" style={{ fontSize: 11.2 }} title={t.title}>
                          #{t.number} {t.title}
                        </span>
                        <span className="tabular" style={{ fontSize: 10.5, fontWeight: 700, color: "var(--agent-accent)", flexShrink: 0 }}>
                          {pct}%
                        </span>
                      </div>
                      <div className="async-bar is-live">
                        <i style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
                {queuedTasks.length > 0 && (
                  <div className="tabular" style={{ fontSize: 10.5, color: "var(--pigment-turmeric)", fontWeight: 600 }}>
                    +{queuedTasks.length} queued
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="companion-tray-row">
                  <span className="companion-tray-title" title={taskTitle}>
                    {taskTitle}
                  </span>
                  <span className="companion-eq" aria-hidden="true">
                    <span style={{ animationDelay: "0ms" }} />
                    <span style={{ animationDelay: "180ms" }} />
                    <span style={{ animationDelay: "360ms" }} />
                  </span>
                </div>

                {/* 4-segment liquid progress rail */}
                <div className="companion-step-rail" aria-hidden="true">
                  {[0, 1, 2, 3].map((step) => (
                    <span
                      key={step}
                      className={`companion-step-seg ${
                        step < workProgress.stepIndex
                          ? "is-done"
                          : step === workProgress.stepIndex
                            ? "is-active"
                            : ""
                      }`}
                    />
                  ))}
                </div>

                <div className="companion-tray-row tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  <span className="companion-tray-truncate">{workProgress.whisper}</span>
                  <span style={{ fontWeight: 700, color: "var(--agent-accent)", flexShrink: 0 }}>
                    {elapsedSec > 0 ? `${elapsedSec}s` : `${workProgress.pct}%`}
                  </span>
                </div>
              </>
            )}

            <div className="companion-tray-actions">
              {props.readyReveal && props.onOpenReadyReveal ? (
                <button
                  type="button"
                  className="companion-mini-btn is-primary"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onOpenReadyReveal?.();
                  }}
                >
                  {props.readyReveal.icon} View →
                </button>
              ) : (props.quietBrowsing || props.stageTabCount > 0) ? (
                <button
                  type="button"
                  className="companion-mini-btn is-primary"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onWatchStage();
                  }}
                >
                  👁 Peek live
                </button>
              ) : null}
              <button
                type="button"
                className="companion-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onOpenAgentOs("home");
                }}
              >
                Studio
              </button>
            </div>
          </div>
        )}

        {/* STATE B: AWAY DECISIONS — NEEDS ME PREVIEW */}
        {cardState === "needs" && topNeed && badge && (
          <div className="companion-tray-stack">
            <div className="companion-tray-row">
              <span className="companion-need-tag">
                {badge.icon} {badge.label}
              </span>
              <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                {relativeTimeShort(topNeed.createdAt)}
              </span>
            </div>

            <div className="companion-need-title" title={topNeed.title}>
              {topNeed.title}
            </div>

            <div className="companion-tray-actions">
              <button
                type="button"
                className="companion-mini-btn is-primary"
                disabled={busyNeedId === topNeed.id}
                onClick={(e) => void handleQuickApprove(e, topNeed)}
              >
                {busyNeedId === topNeed.id ? "…" : topNeed.primaryLabel || "Approve"}
              </button>
              <button
                type="button"
                className="companion-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onOpenAgentOs("now");
                }}
              >
                {props.needsMe.length > 1 ? `All (${props.needsMe.length})` : "Open"}
              </button>
            </div>
          </div>
        )}

        {/* STATE C: HEARTBEAT CHECK-IN */}
        {cardState === "heartbeat" && (
          <div className="companion-tray-stack">
            <div className="companion-tray-row">
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--pigment-emerald)" }}>
                💓 Heartbeat Pulse
              </span>
              <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                {props.autonomy.heartbeat.intervalMinutes}m
              </span>
            </div>
            <div className="companion-hb-bar">
              <span />
            </div>
            <div className="companion-tray-truncate" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {props.autonomy.heartbeat.lastSummary || "Quietly checked — all clear."}
            </div>
          </div>
        )}

        {/* STATE D: LISTENING */}
        {cardState === "listening" && (
          <div className="companion-tray-stack">
            <div className="companion-tray-row">
              <span className="companion-tray-title">{props.identity.name}</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: "var(--pigment-emerald)" }}>
                Voice Live
              </span>
            </div>
            <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              Listening to your voice note…
            </div>
          </div>
        )}

        {/* STATE E: CALM IDLE */}
        {cardState === "idle" && (
          <div className="companion-tray-row" style={{ alignItems: "center" }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, letterSpacing: "-0.01em", lineHeight: 1.15 }}>
                {props.identity.name}
              </div>
              <div
                className="tabular companion-tray-truncate"
                style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}
              >
                {props.autonomousPaused
                  ? "Routines paused"
                  : totalRoutines > 0
                    ? `${totalRoutines} routine${totalRoutines === 1 ? "" : "s"} active`
                    : "All clear · Ready"}
              </div>
            </div>
            <span className="companion-hub-chip">Open ↗</span>
          </div>
        )}
      </div>
    </div>
  );
}
