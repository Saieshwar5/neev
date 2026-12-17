import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ActiveTurnState,
  AgentIdentity,
  NeevConfig,
  RunnerHealth,
  RunnerId,
  TimelineEvent,
  TopicChapter,
} from "@neev/core";
import { PigmentAvatar, SectionLabel } from "@neev/ui-kit";
import { api } from "../api.ts";
import { MarkdownView } from "./MarkdownView.tsx";

const CLAMP_HEIGHT_PX = 246;

function summarizeStructure(content: string): string {
  const lines = content.split("\n").filter((l) => l.trim().length > 0).length;
  const headings = (content.match(/^#{1,4}\s+/gm) ?? []).length;
  const codeBlocks = Math.floor((content.match(/```/g) ?? []).length / 2);
  const tables = (content.match(/^\|.+\|\s*$/gm) ?? []).length >= 2 ? 1 : 0;
  const parts = [`${lines} lines`];
  if (headings > 0) parts.push(`${headings} ${headings === 1 ? "heading" : "headings"}`);
  if (tables > 0) parts.push("table");
  if (codeBlocks > 0) parts.push(`${codeBlocks} ${codeBlocks === 1 ? "code block" : "code blocks"}`);
  return parts.join(" · ");
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k tok`;
  return `${n} tok`;
}

function formatClock(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

interface AssistantCardProps {
  ev: TimelineEvent;
  identity: AgentIdentity;
  isRawOpen: boolean;
  onToggleRaw: () => void;
  onExpandFolio: () => void;
  onQuote: (text: string) => void;
}

function AssistantMessageCard(props: AssistantCardProps) {
  const { ev, identity } = props;
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [needsClamp, setNeedsClamp] = useState(false);
  const [copied, setCopied] = useState(false);

  const summary = useMemo(() => summarizeStructure(ev.content), [ev.content]);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      setNeedsClamp(el.scrollHeight > CLAMP_HEIGHT_PX + 28);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ev.content]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(ev.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  return (
    <div className={`msg-bubble role-assistant ${ev.offRecord ? "off-record" : ""}`}>
      <div className="msg-head-quiet">
        <div className="msg-head-left">
          <PigmentAvatar letter={identity.avatar} size={19} />
          <span style={{ fontWeight: 800, fontSize: 12.5 }}>{identity.name}</span>
          {ev.runnerId && (
            <span className="msg-model-quiet">
              {ev.runnerId}{ev.model ? ` · ${ev.model}` : ""}
            </span>
          )}
          {ev.offRecord && <span className="neev-badge" style={{ fontSize: 10 }}>◌ Off-Record</span>}
        </div>
        <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
          {formatClock(ev.createdAt)}
        </span>
      </div>

      <div className={`folio-clamp-wrap ${needsClamp ? "is-clamped" : ""}`} ref={contentRef}>
        <MarkdownView content={ev.content} />
        {needsClamp && <div className="folio-fade-veil" />}
      </div>

      {needsClamp && (
        <button type="button" className="folio-expand-bar" onClick={props.onExpandFolio}>
          <span>⤢ Expand to read</span>
          <span className="folio-summary">{summary}</span>
        </button>
      )}

      <div className="msg-footer-quiet">
        <div className="tabular" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {ev.durationMs > 0 && <span>{(ev.durationMs / 1000).toFixed(1)}s</span>}
          {(ev.inputTokens > 0 || ev.outputTokens > 0) && (
            <span>{formatTokens(ev.inputTokens + ev.outputTokens)}</span>
          )}
          {ev.costUsd > 0 && <span>${ev.costUsd.toFixed(4)}</span>}
        </div>

        <div className="msg-actions-quiet">
          <button type="button" className="micro-action-btn" onClick={handleCopy}>
            {copied ? "Copied ✓" : "Copy"}
          </button>
          <button
            type="button"
            className="micro-action-btn"
            onClick={() => props.onQuote(ev.content.slice(0, 180))}
          >
            Quote ↳
          </button>
          <button type="button" className="micro-action-btn" onClick={props.onExpandFolio}>
            Focus ⤢
          </button>
          {(ev.rawCli || ev.contextSlices) && (
            <button type="button" className="micro-action-btn" onClick={props.onToggleRaw}>
              {props.isRawOpen ? "Hide RAW" : "RAW"}
            </button>
          )}
        </div>
      </div>

      {props.isRawOpen && (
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
}

interface Props {
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  topics: TopicChapter[];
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
  const [focusedEventId, setFocusedEventId] = useState<string | null>(null);
  const [folioRawOpen, setFolioRawOpen] = useState(false);
  const [folioCopied, setFolioCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isRunning = props.activeTurn?.status === "running";
  const currentRunner = props.runners.find((r) => r.id === props.config.activeRunner);
  const lastEvent = props.chatEvents.at(-1);
  const showRateLimitBanner = Boolean(lastEvent?.meta?.rateLimited);

  const focusedEvent = useMemo(
    () => (focusedEventId ? props.chatEvents.find((e) => e.id === focusedEventId) ?? null : null),
    [focusedEventId, props.chatEvents],
  );

  const topicMap = useMemo(() => new Map(props.topics.map((t) => [t.id, t])), [props.topics]);

  // Esc closes Reading Folio Sheet cleanly
  useEffect(() => {
    if (!focusedEvent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setFocusedEventId(null);
        setFolioRawOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focusedEvent]);

  // Live ticking elapsed timer while streaming/thinking
  useEffect(() => {
    if (!isRunning || !props.activeTurn) {
      setElapsedSec(0);
      return;
    }
    const tick = () => {
      setElapsedSec(Math.max(0, (Date.now() - props.activeTurn!.startedAt) / 1000));
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [isRunning, props.activeTurn?.startedAt]);

  // Smart auto-scroll: only scroll to bottom if user hasn't scrolled up to read history
  useEffect(() => {
    if (userScrolledUp || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [props.chatEvents.length, props.activeTurn?.text, userScrolledUp]);

  // Auto-grow Command Slab textarea smoothly (1 to 6 lines)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 42), 156)}px`;
  }, [input]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distanceFromBottom > 90);
  }

  function jumpToLatest() {
    setUserScrolledUp(false);
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }
  }

  function handleQuote(snippet: string) {
    const clean = snippet.replace(/\s+/g, " ").trim();
    const quoteLine = `> ${clean}${clean.length >= 180 ? "…" : ""}\n\n`;
    setFocusedEventId(null);
    setInput((prev) => (prev ? `${prev}\n${quoteLine}` : quoteLine));
    textareaRef.current?.focus();
  }

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text) return;
    setErrorMsg(null);
    setInput("");
    setUserScrolledUp(false);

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

  // Track chapter numbers for inline editorial dividers
  let lastSeenTopicId: string | null = null;
  let chapterCounter = 0;

  return (
    <div style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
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
              {props.activeTopicTitle} ✕
            </button>
          )}
          {props.config.autonomousPaused && (
            <span className="neev-badge" style={{ borderColor: "var(--pigment-vermilion)", color: "var(--pigment-vermilion)" }}>
              PAUSED
            </span>
          )}
        </div>
      </div>

      {props.leftTab === "chat" ? (
        <>
          <div
            className={`timeline-scroll ${focusedEvent ? "is-unfocused" : ""}`}
            ref={scrollRef}
            onScroll={handleScroll}
          >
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
                  One calm continuous timeline across all your subscriptions and APIs. Long replies automatically
                  clamp cleanly—click <b>Expand to read</b> on any reply to open a focused Reading Folio Sheet.
                </div>
              </div>
            )}

            {props.chatEvents.map((ev) => {
              let chapterBanner: React.ReactNode = null;
              if (!props.activeTopicTitle && ev.topicId && ev.topicId !== lastSeenTopicId) {
                lastSeenTopicId = ev.topicId;
                chapterCounter += 1;
                const topic = topicMap.get(ev.topicId);
                if (topic) {
                  chapterBanner = (
                    <div className="chapter-divider" key={`ch-${ev.id}`}>
                      <span className="chapter-label">
                        <span className="chapter-num">{String(chapterCounter).padStart(2, "0")}</span>
                        <span>· {topic.title}</span>
                      </span>
                      <span>{formatClock(ev.createdAt)}</span>
                    </div>
                  );
                }
              }

              if (ev.role === "assistant") {
                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <AssistantMessageCard
                      ev={ev}
                      identity={props.identity}
                      isRawOpen={showRawFor === ev.id}
                      onToggleRaw={() => setShowRawFor(showRawFor === ev.id ? null : ev.id)}
                      onExpandFolio={() => {
                        setFolioRawOpen(false);
                        setFocusedEventId(ev.id);
                      }}
                      onQuote={handleQuote}
                    />
                  </React.Fragment>
                );
              }

              return (
                <React.Fragment key={ev.id}>
                  {chapterBanner}
                  <div className={`msg-bubble role-${ev.role} ${ev.offRecord ? "off-record" : ""}`}>
                    <div className="msg-user-meta">
                      <span>{ev.role === "steer" ? "↳ Mid-Turn Steer" : "You"}</span>
                      <span className="tabular" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        {ev.offRecord && <span>◌ Off-Record</span>}
                        <span>{formatClock(ev.createdAt)}</span>
                      </span>
                    </div>
                    <div className="msg-body">{ev.content}</div>
                  </div>
                </React.Fragment>
              );
            })}

            {isRunning && props.activeTurn && (
              <div className="msg-bubble role-assistant is-streaming">
                <div className="msg-head-quiet">
                  <div className="msg-head-left">
                    <PigmentAvatar letter={props.identity.avatar} size={19} pulsing />
                    <span style={{ fontWeight: 800, fontSize: 12.5 }}>{props.identity.name}</span>
                    <span className="msg-model-quiet">
                      {props.activeTurn.runnerId} · {props.activeTurn.model || "default"}
                    </span>
                    {props.activeTurn.steersQueued > 0 && (
                      <span className="neev-badge" style={{ fontSize: 10 }}>
                        {props.activeTurn.steersQueued} steer queued
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="tabular" style={{ fontSize: 11, color: "var(--pigment-turmeric)", fontWeight: 700 }}>
                      {elapsedSec.toFixed(1)}s
                    </span>
                    <button
                      className="neev-btn neev-btn-danger"
                      style={{ padding: "2px 8px", fontSize: 10.5 }}
                      onClick={() => api.abortChat()}
                    >
                      Stop
                    </button>
                  </div>
                </div>

                {props.activeTurn.text ? (
                  <MarkdownView content={props.activeTurn.text} />
                ) : (
                  <div className="thinking-strip">
                    <span className="pulse-dot" />
                    <span>
                      {elapsedSec < 2
                        ? `Connecting to ${props.activeTurn.runnerId}…`
                        : `Reasoning with ${props.activeTurn.model || props.activeTurn.runnerId}…`}
                    </span>
                  </div>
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

          {userScrolledUp && !focusedEvent && (
            <button type="button" className="jump-latest-pill" onClick={jumpToLatest}>
              {isRunning ? "↓ Live response" : "↓ Jump to latest"}
            </button>
          )}

          {/* UNIFIED ARCHITECTURAL COMMAND SLAB COMPOSER */}
          <form className={`composer-dock ${focusedEvent ? "is-unfocused" : ""}`} onSubmit={handleSubmit}>
            {errorMsg && (
              <div style={{ fontSize: 12, color: "var(--pigment-vermilion)", fontWeight: 700, marginBottom: 6 }}>
                {errorMsg}
              </div>
            )}
            <div className={`command-slab ${offRecord ? "is-off-record" : ""}`}>
              <textarea
                ref={textareaRef}
                className="command-textarea"
                rows={1}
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

              <div className="command-bar">
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <div className="runner-pill-group">
                    <select
                      aria-label="Active Runner"
                      className="runner-pill-select"
                      value={props.config.activeRunner}
                      onChange={(e) => switchRunner(e.target.value as RunnerId)}
                    >
                      {props.runners.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.id} {r.authenticated ? "●" : "○"}
                        </option>
                      ))}
                    </select>
                    <span className="runner-pill-sep">/</span>
                    <select
                      aria-label="Active Model"
                      className="runner-pill-select"
                      style={{ maxWidth: 195, fontWeight: 600 }}
                      value={props.config.activeModel}
                      onChange={(e) => switchModel(e.target.value)}
                    >
                      {(currentRunner?.models ?? []).map((m) => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    className={`micro-action-btn ${offRecord ? "neev-btn-accent" : ""}`}
                    style={
                      offRecord
                        ? { background: "var(--agent-accent)", color: "#FAF7F1", padding: "3px 8px" }
                        : { padding: "3px 7px" }
                    }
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
                      className="micro-action-btn"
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
                    style={{
                      padding: "4px 12px",
                      fontSize: 11.5,
                      ...(isRunning ? { background: "var(--pigment-turmeric)", color: "#1A1715" } : {}),
                    }}
                    disabled={!input.trim()}
                  >
                    {isRunning ? "Steer ↳" : "Send ↵"}
                  </button>
                </div>
              </div>
            </div>
          </form>

          {/* STYLE 2 — READING FOLIO SHEET OVERLAY (DIMS & BLURS REMAINING CHAT) */}
          {focusedEvent && (
            <div
              className="folio-backdrop"
              role="dialog"
              aria-label="Focused Reading Folio"
              onClick={() => {
                setFocusedEventId(null);
                setFolioRawOpen(false);
              }}
            >
              <div className="folio-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="folio-sheet-header">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <PigmentAvatar letter={props.identity.avatar} size={22} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 13 }}>{props.identity.name} · Focused Reading</div>
                      <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                        {focusedEvent.runnerId ?? "neev"}
                        {focusedEvent.model ? ` · ${focusedEvent.model}` : ""} · {summarizeStructure(focusedEvent.content)}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <button
                      type="button"
                      className="neev-btn neev-btn-ghost"
                      style={{ padding: "3px 8px", fontSize: 11 }}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(focusedEvent.content);
                          setFolioCopied(true);
                          setTimeout(() => setFolioCopied(false), 1500);
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      {folioCopied ? "Copied ✓" : "Copy"}
                    </button>
                    <button
                      type="button"
                      className="neev-btn neev-btn-ghost"
                      style={{ padding: "3px 8px", fontSize: 11 }}
                      onClick={() => handleQuote(focusedEvent.content.slice(0, 180))}
                    >
                      Quote ↳
                    </button>
                    {(focusedEvent.rawCli || focusedEvent.contextSlices) && (
                      <button
                        type="button"
                        className="neev-btn neev-btn-ghost"
                        style={{ padding: "3px 8px", fontSize: 11 }}
                        onClick={() => setFolioRawOpen((v) => !v)}
                      >
                        {folioRawOpen ? "Hide RAW" : "RAW"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="neev-btn"
                      style={{ padding: "3px 9px", fontSize: 11 }}
                      onClick={() => {
                        setFocusedEventId(null);
                        setFolioRawOpen(false);
                      }}
                    >
                      Esc ✕
                    </button>
                  </div>
                </div>

                <div className="folio-sheet-body">
                  <MarkdownView content={focusedEvent.content} />
                  {folioRawOpen && (
                    <div className="raw-drawer" style={{ marginTop: 14 }}>
                      {focusedEvent.contextSlices && (
                        <div style={{ marginBottom: 8 }}>
                          <b>Context Budget Slices:</b>{" "}
                          {focusedEvent.contextSlices
                            .map((s) => `${s.label}=${s.approxTokens}t${s.cachedPrefix ? "(cached)" : ""}`)
                            .join(" · ")}
                        </div>
                      )}
                      {focusedEvent.rawCli || "(no raw output captured)"}
                    </div>
                  )}
                </div>

                <div className="folio-sheet-footer tabular">
                  <span>
                    {formatClock(focusedEvent.createdAt)}
                    {focusedEvent.durationMs > 0 ? ` · ${(focusedEvent.durationMs / 1000).toFixed(1)}s` : ""}
                    {focusedEvent.inputTokens + focusedEvent.outputTokens > 0
                      ? ` · ${formatTokens(focusedEvent.inputTokens + focusedEvent.outputTokens)}`
                      : ""}
                  </span>
                  <span>Click outside or press Esc to return to timeline</span>
                </div>
              </div>
            </div>
          )}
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
              <div key={ev.id} className="msg-bubble role-assistant">
                <div className="msg-head-quiet">
                  <span style={{ fontWeight: 700, fontSize: 11 }}>{ev.role.toUpperCase()}</span>
                  <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                    {formatClock(ev.createdAt)}
                  </span>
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
