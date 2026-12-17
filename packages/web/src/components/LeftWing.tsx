import React, { useEffect, useRef, useState } from "react";
import type { ActiveTurnState, AgentIdentity, NeevConfig, RunnerHealth, RunnerId, TimelineEvent } from "@neev/core";
import { PigmentAvatar, SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../api.ts";
import { MarkdownView } from "./MarkdownView.tsx";

interface Props {
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  chatEvents: TimelineEvent[];
  activityEvents: TimelineEvent[];
  activeTurn: ActiveTurnState | null;
  activeTopicTitle: string | null;
  onClearTopic: () => void;
  leftTab: "chat" | "activity";
  onLeftTabChange: (t: "chat" | "activity") => void;
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
  compact?: boolean;
  onRefresh: () => void;
}

export function LeftWing(props: Props) {
  const [input, setInput] = useState("");
  const [offRecord, setOffRecord] = useState(false);
  const [showRawFor, setShowRawFor] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isRunning = props.activeTurn?.status === "running";
  const currentRunner = props.runners.find((r) => r.id === props.config.activeRunner);
  const lastEvent = props.chatEvents.at(-1);
  const showRateLimitBanner = Boolean(lastEvent?.meta?.rateLimited);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [props.chatEvents.length, props.activeTurn?.text]);

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text) return;
    setErrorMsg(null);
    setInput("");

    try {
      if (isRunning) {
        await api.steerChat(text);
      } else {
        await api.sendChat({
          text,
          runnerId: props.config.activeRunner,
          model: props.config.activeModel,
          offRecord,
          origin: "interactive",
        });
      }
      props.onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setInput(text);
    }
  }

  async function switchRunner(runnerId: RunnerId) {
    const r = props.runners.find((x) => x.id === runnerId);
    await api.updateConfig({
      activeRunner: runnerId,
      activeModel: r?.models[0]?.id ?? "",
    });
    props.onRefresh();
  }

  async function switchModel(model: string) {
    await api.updateConfig({ activeModel: model });
    props.onRefresh();
  }

  const failoverSuggestions = props.runners.filter(
    (r) => r.id !== props.config.activeRunner && r.installed && r.authenticated,
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div className="wing-mode-strip" style={props.compact ? { paddingTop: 10 } : undefined}>
        <div className="segmented">
          <button
            className={props.leftTab === "chat" ? "active" : ""}
            onClick={() => props.onLeftTabChange("chat")}
          >
            CHAT
          </button>
          <button
            className={props.leftTab === "activity" ? "active" : ""}
            onClick={() => props.onLeftTabChange("activity")}
          >
            ACTIVITY
            {props.activityEvents.length > 0 && (
              <span className="tabular" style={{ opacity: 0.85 }}>· {props.activityEvents.length}</span>
            )}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {props.activeTopicTitle && props.leftTab === "chat" && (
            <button className="neev-btn neev-btn-ghost" onClick={props.onClearTopic} title="Show full timeline">
              Topic: {props.activeTopicTitle} ✕
            </button>
          )}
          {props.config.autonomousPaused && (
            <span className="neev-badge" style={{ borderColor: "var(--pigment-vermilion)", color: "var(--pigment-vermilion)" }}>
              AUTONOMOUS PAUSED
            </span>
          )}
        </div>
      </div>

      {props.leftTab === "chat" ? (
        <>
          <div className="timeline-scroll" ref={scrollRef}>
            {props.chatEvents.length === 0 && !isRunning && (
              <div className="neev-card" style={{ padding: 18, marginTop: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <PigmentAvatar letter={props.identity.avatar} size={34} />
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 15 }}>{props.identity.name}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{props.identity.roleTitle}</div>
                  </div>
                </div>
                <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                  One continuous timeline across all your subscriptions and APIs. Switch runners mid-thread below,
                  press <b>Alt+1</b> to customize identity or run <b>Doctor</b>, or press <b>Alt+M</b> to maximize
                  the Right Wing with a Floating Agent.
                </div>
              </div>
            )}

            {props.chatEvents.map((ev) => {
              const isRawOpen = showRawFor === ev.id;
              return (
                <div
                  key={ev.id}
                  className={`msg-bubble role-${ev.role} ${ev.offRecord ? "off-record" : ""}`}
                >
                  <div className="msg-meta">
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
                      {ev.role === "user" && <span>You</span>}
                      {ev.role === "assistant" && (
                        <>
                          <PigmentAvatar letter={props.identity.avatar} size={18} />
                          <span style={{ color: "var(--ink-primary)" }}>{props.identity.name}</span>
                        </>
                      )}
                      {ev.role === "steer" && <span>↳ Mid-Turn Steer</span>}
                      {ev.runnerId && (
                        <span className="neev-badge tabular">
                          {ev.runnerId}{ev.model ? ` · ${ev.model}` : ""}
                        </span>
                      )}
                      {ev.offRecord && <span className="neev-badge">◌ Off-Record</span>}
                    </div>

                    <div className="tabular" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {ev.durationMs > 0 && <span>{(ev.durationMs / 1000).toFixed(1)}s</span>}
                      {(ev.inputTokens > 0 || ev.outputTokens > 0) && (
                        <span>{ev.inputTokens + ev.outputTokens} tok</span>
                      )}
                      {ev.costUsd > 0 && <span>${ev.costUsd.toFixed(4)}</span>}
                      {(ev.rawCli || ev.contextSlices) && (
                        <button
                          className="neev-btn neev-btn-ghost"
                          style={{ padding: "1px 6px", fontSize: 10 }}
                          onClick={() => setShowRawFor(isRawOpen ? null : ev.id)}
                        >
                          {isRawOpen ? "Hide RAW" : "RAW CLI"}
                        </button>
                      )}
                    </div>
                  </div>

                  {ev.role === "assistant" ? (
                    <MarkdownView content={ev.content} />
                  ) : (
                    <div className="msg-body">{ev.content}</div>
                  )}

                  {isRawOpen && (
                    <div className="raw-drawer">
                      {ev.contextSlices && (
                        <div style={{ marginBottom: 8 }}>
                          <b>Context Budget Slices:</b>{" "}
                          {ev.contextSlices
                            .map((s) => `${s.label}=${s.approxTokens}t${s.cachedPrefix ? "(cached)" : ""}`)
                            .join(" · ")}
                        </div>
                      )}
                      {ev.rawCli || "(no raw output captured)"}
                    </div>
                  )}
                </div>
              );
            })}

            {isRunning && props.activeTurn && (
              <div className="msg-bubble role-assistant" style={{ borderColor: "var(--pigment-turmeric)" }}>
                <div className="msg-meta">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
                    <PigmentAvatar letter={props.identity.avatar} size={18} pulsing />
                    <span>{props.identity.name}</span>
                    <span className="neev-badge tabular">
                      <StatusDot tone="turmeric" />
                      {props.activeTurn.runnerId} · {props.activeTurn.model || "default"}
                    </span>
                    {props.activeTurn.steersQueued > 0 && (
                      <span className="neev-badge">{props.activeTurn.steersQueued} steer queued</span>
                    )}
                  </div>
                  <button
                    className="neev-btn neev-btn-danger"
                    style={{ padding: "2px 8px", fontSize: 11 }}
                    onClick={() => api.abortChat()}
                  >
                    Stop
                  </button>
                </div>
                {props.activeTurn.text ? (
                  <MarkdownView content={props.activeTurn.text} />
                ) : (
                  <div className="msg-body" style={{ color: "var(--ink-muted)" }}>Thinking…</div>
                )}
              </div>
            )}

            {showRateLimitBanner && failoverSuggestions.length > 0 && (
              <div
                className="neev-card"
                style={{
                  padding: "10px 12px",
                  borderColor: "var(--pigment-vermilion)",
                  background: "color-mix(in srgb, var(--pigment-vermilion) 10%, var(--bg-surface))",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 700 }}>
                  Runner hit rate limit — switch cleanly mid-thread:
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  {failoverSuggestions.map((r) => (
                    <button key={r.id} className="neev-btn neev-btn-accent" onClick={() => switchRunner(r.id)}>
                      Switch to {r.id}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <form className="composer-dock" onSubmit={handleSubmit}>
            {errorMsg && (
              <div style={{ fontSize: 12, color: "var(--pigment-vermilion)", fontWeight: 700 }}>{errorMsg}</div>
            )}
            <textarea
              className="neev-textarea"
              rows={2}
              placeholder={
                isRunning
                  ? "Type a mid-turn steering note (queues without aborting)…"
                  : offRecord
                    ? "◌ Off-Record ephemeral turn (not saved to topics or memory)…"
                    : `Talk to ${props.identity.name}… (Enter to send, Shift+Enter for newline)`
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />

            <div className="composer-row">
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <select
                  aria-label="Active Runner"
                  className="neev-select tabular"
                  style={{ width: "auto", padding: "4px 8px", fontSize: 11, fontWeight: 700 }}
                  value={props.config.activeRunner}
                  onChange={(e) => switchRunner(e.target.value as RunnerId)}
                >
                  {props.runners.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id} {r.authenticated ? "●" : "○"}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Active Model"
                  className="neev-select tabular"
                  style={{ width: "auto", maxWidth: 210, padding: "4px 8px", fontSize: 11 }}
                  value={props.config.activeModel}
                  onChange={(e) => switchModel(e.target.value)}
                >
                  {(currentRunner?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>

                <button
                  type="button"
                  className={`neev-btn ${offRecord ? "neev-btn-accent" : "neev-btn-ghost"}`}
                  style={{ padding: "4px 8px", fontSize: 11 }}
                  onClick={() => setOffRecord(!offRecord)}
                  title="Toggle ephemeral Off-Record mode"
                >
                  ◌ Off-Record
                </button>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {props.chatEvents.some((e) => e.offRecord) && (
                  <button
                    type="button"
                    className="neev-btn neev-btn-ghost"
                    style={{ padding: "4px 8px", fontSize: 11 }}
                    onClick={async () => {
                      await api.clearOffRecord();
                      props.onRefresh();
                    }}
                  >
                    Purge ◌
                  </button>
                )}
                <button
                  type="submit"
                  className={`neev-btn ${isRunning ? "" : "neev-btn-accent"}`}
                  disabled={!input.trim()}
                >
                  {isRunning ? "Steer ↳" : "Send ↵"}
                </button>
              </div>
            </div>
          </form>
        </>
      ) : (
        <div className="timeline-scroll">
          <div className="neev-card" style={{ padding: 14 }}>
            <SectionLabel>Autonomous 24/7 Feed (origin = autonomous)</SectionLabel>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
              Interactive co-working stays inline in <b>CHAT</b>. This feed is reserved strictly for autonomous
              24/7 work — Cron schedules, Webhooks, File Watchers, Heartbeats, Prepare Mode drafts, and Nightly Sleep
              Consolidation.
            </div>
          </div>

          {props.activityEvents.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--ink-muted)", padding: "8px 4px" }}>
              No autonomous activity recorded yet. Schedules and watchers arrive in Milestone 4; the Kill Switch and
              event isolation boundary are live now.
            </div>
          ) : (
            props.activityEvents.map((ev) => (
              <div key={ev.id} className="msg-bubble">
                <div className="msg-meta">
                  <span>{ev.role.toUpperCase()}</span>
                  <span className="tabular">{new Date(ev.createdAt).toLocaleTimeString()}</span>
                </div>
                <MarkdownView content={ev.content} />
              </div>
            ))
          )}

          {props.outboundAudit.length > 0 && (
            <div className="neev-card" style={{ padding: 12 }}>
              <SectionLabel>Outbound Audit Log ("What Left My Machine?")</SectionLabel>
              {props.outboundAudit.map((row) => (
                <div key={row.id} className="tabular" style={{ fontSize: 11, padding: "4px 0" }}>
                  [{row.channel}] {row.target} — {row.summary}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
