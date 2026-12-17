import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ActiveTurnState,
  AgentIdentity,
  ApprovalCard,
  AsyncJob,
  NeevConfig,
  RunnerHealth,
  RunnerId,
  TimelineEvent,
  TopicChapter,
} from "@neev/core";
import { PigmentAvatar, SectionLabel } from "@neev/ui-kit";
import { api } from "../api.ts";
import { MarkdownView } from "./MarkdownView.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

const CLAMP_HEIGHT_PX = 246;
const USER_CLAMP_HEIGHT_PX = 116;

function summarizeUserMessage(content: string): string {
  const lines = content.split("\n").filter((l) => l.trim().length > 0).length;
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  const parts: string[] = [];
  if (/^Summarize this email|^Draft a .*reply to this email|From:\s.+\nSubject:/i.test(content)) {
    parts.push("Email");
  } else if (/GitHub repo|Pull Request|workflow run/i.test(content)) {
    parts.push("GitHub");
  }
  parts.push(`${lines} ${lines === 1 ? "line" : "lines"}`);
  if (words >= 40) parts.push(`${words} words`);
  return parts.join(" · ");
}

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

function UserMessageCard(props: { ev: TimelineEvent; onExpandFolio: () => void }) {
  const { ev } = props;
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [needsClamp, setNeedsClamp] = useState(false);
  const [copied, setCopied] = useState(false);

  const summary = useMemo(() => summarizeUserMessage(ev.content), [ev.content]);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      setNeedsClamp(el.scrollHeight > USER_CLAMP_HEIGHT_PX + 24);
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
    <div className={`msg-bubble role-${ev.role} ${ev.offRecord ? "off-record" : ""}`}>
      {ev.role === "steer" && (
        <div className="tabular" style={{ fontSize: 10, fontWeight: 700, color: "var(--pigment-turmeric)", marginBottom: 2 }}>
          ↳ Mid-Turn Steer
        </div>
      )}

      <div className={`folio-clamp-wrap ${needsClamp ? "is-user-clamped" : ""}`} ref={contentRef}>
        <div className="msg-body">{ev.content}</div>
        {needsClamp && <div className="folio-fade-veil is-user-veil" />}
      </div>

      {needsClamp && (
        <button type="button" className="folio-expand-bar is-user-bar" onClick={props.onExpandFolio}>
          <span>⤢ Expand to read</span>
          <span className="folio-summary">{summary}</span>
        </button>
      )}

      <div className="msg-user-hover-row">
        <button
          type="button"
          className="micro-action-btn"
          style={{ padding: "0 4px", fontSize: 10 }}
          onClick={handleCopy}
        >
          {copied ? "Copied ✓" : "Copy"}
        </button>
        <span>
          {ev.offRecord ? "◌ Off-Record · " : ""}
          {formatClock(ev.createdAt)}
        </span>
      </div>
    </div>
  );
}

interface AssistantCardProps {
  ev: TimelineEvent;
  identity: AgentIdentity;
  onExpandFolio: () => void;
  onQuote: (text: string) => void;
  onSecondOpinion: () => void;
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
          <button
            type="button"
            className="micro-action-btn"
            onClick={props.onSecondOpinion}
            title="Ask a different runner to critique blind spots"
          >
            2nd Opinion
          </button>
        </div>
      </div>
    </div>
  );
}

interface Props {
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  topics: TopicChapter[];
  approvals: ApprovalCard[];
  jobs: AsyncJob[];
  chatEvents: TimelineEvent[];
  activityEvents: TimelineEvent[];
  activeTurn: ActiveTurnState | null;
  activeTopicTitle: string | null;
  onClearTopic: () => void;
  leftTab: "chat" | "activity";
  onLeftTabChange: (t: "chat" | "activity") => void;
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
  shutterTab?: React.ReactNode;
  enableTypeAnywhere?: boolean;
  compact?: boolean;
  draftFromApp?: { id: number; text: string } | null;
  onRefresh: () => void;
}

export function LeftWing(props: Props) {
  const [input, setInput] = useState("");
  const [offRecord, setOffRecord] = useState(false);
  const [focusedEventId, setFocusedEventId] = useState<string | null>(null);
  const [folioCopied, setFolioCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [peekingJobId, setPeekingJobId] = useState<string | null>(null);
  const [undoneIds, setUndoneIds] = useState<Set<string>>(() => new Set());
  const [triageIdx, setTriageIdx] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const folioSheetRef = useRef<HTMLDivElement | null>(null);

  const isRunning = props.activeTurn?.status === "running";
  const lastEvent = props.chatEvents.at(-1);
  const showRateLimitBanner = Boolean(lastEvent?.meta?.rateLimited);

  const focusedEvent = useMemo(
    () => (focusedEventId ? props.chatEvents.find((e) => e.id === focusedEventId) ?? null : null),
    [focusedEventId, props.chatEvents],
  );

  const topicMap = useMemo(() => new Map(props.topics.map((t) => [t.id, t])), [props.topics]);
  const approvalMap = useMemo(() => new Map(props.approvals.map((a) => [a.id, a])), [props.approvals]);
  const jobMap = useMemo(() => new Map(props.jobs.map((j) => [j.id, j])), [props.jobs]);
  const autonomousApprovals = useMemo(
    () => props.approvals.filter((a) => a.origin === "autonomous" && a.status === "waiting"),
    [props.approvals],
  );
  const autonomousJobs = useMemo(
    () => props.jobs.filter((j) => j.origin === "autonomous"),
    [props.jobs],
  );
  const waitingAutonomousCount = autonomousApprovals.length + autonomousJobs.filter((j) => j.status === "running").length;

  // Superhuman-style keyboard triage inside ACTIVITY (J/K move, A approve, D decline)
  useEffect(() => {
    if (props.leftTab !== "activity" || autonomousApprovals.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
      const k = e.key.toLowerCase();
      if (k === "j") {
        e.preventDefault();
        setTriageIdx((i) => Math.min(autonomousApprovals.length - 1, i + 1));
      } else if (k === "k") {
        e.preventDefault();
        setTriageIdx((i) => Math.max(0, i - 1));
      } else if (k === "a" || k === "d") {
        const card = autonomousApprovals[triageIdx];
        if (!card) return;
        e.preventDefault();
        void api.decideApproval(card.id, k === "a").then(() => props.onRefresh());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.leftTab, autonomousApprovals, triageIdx, props.onRefresh]);

  // Esc or clicking anywhere outside the Reading Folio Sheet (Right Wing, Sidebar, Spine, blurred area) collapses it
  useEffect(() => {
    if (!focusedEvent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setFocusedEventId(null);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const sheet = folioSheetRef.current;
      if (sheet && e.target instanceof Node && !sheet.contains(e.target)) {
        setFocusedEventId(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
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

  // Accept 1-click "Send to Kiran" drafts from Native Right-Wing Apps (GitHub, Mail, Calendar)
  useEffect(() => {
    if (!props.draftFromApp?.text) return;
    setInput(props.draftFromApp.text);
    setFocusedEventId(null);
    textareaRef.current?.focus();
  }, [props.draftFromApp?.id]);

  // Auto-grow Command Slab textarea smoothly (1 to 6 lines)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 38), 148)}px`;
  }, [input]);

  // Type-anywhere composer focus (when no input, shutter, modal, or Reading Folio is open)
  useEffect(() => {
    if (!props.enableTypeAnywhere || props.leftTab !== "chat" || focusedEvent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      textareaRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.enableTypeAnywhere, props.leftTab, focusedEvent]);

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

  async function handleQueueJob() {
    const text = input.trim();
    if (!text) return;
    setErrorMsg(null);
    setInput("");
    try {
      await api.enqueueJob({
        prompt: text,
        runnerId: props.config.activeRunner,
        model: props.config.activeModel,
        origin: "interactive",
      });
      props.onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setInput(text);
    }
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

  async function selectRunnerAndModel(runnerId: RunnerId, model?: string) {
    const r = props.runners.find((x) => x.id === runnerId);
    await api.updateConfig({
      activeRunner: runnerId,
      activeModel: model ?? r?.models[0]?.id ?? "",
    });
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
      <div className="wing-mode-strip">
        <div className="wing-mode-left">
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
              {(waitingAutonomousCount > 0 || props.activityEvents.length > 0) && (
                <span className="tabular" style={{ opacity: 0.85 }}>
                  · {waitingAutonomousCount > 0 ? waitingAutonomousCount : props.activityEvents.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="wing-mode-center">
          {!props.compact && props.shutterTab}
        </div>

        <div className="wing-mode-right">
          {props.activeTopicTitle && props.leftTab === "chat" && (
            <button
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis" }}
              onClick={props.onClearTopic}
              title="Show full timeline"
            >
              {props.activeTopicTitle} ✕
            </button>
          )}
          {props.config.autonomousPaused && (
            <span className="neev-badge" style={{ borderColor: "var(--pigment-vermilion)", color: "var(--pigment-vermilion)", fontSize: 10 }}>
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
                      onExpandFolio={() => setFocusedEventId(ev.id)}
                      onQuote={handleQuote}
                      onSecondOpinion={async () => {
                        try {
                          await api.secondOpinion(ev.content, ev.runnerId ?? props.config.activeRunner);
                          props.onRefresh();
                        } catch (e) {
                          setErrorMsg(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    />
                  </React.Fragment>
                );
              }

              // Inline Tool Receipt + real 1-click Undo button
              if (ev.role === "tool") {
                const undoId = typeof ev.meta?.undoId === "string" ? ev.meta.undoId : null;
                const alreadyUndone = Boolean(undoId && undoneIds.has(undoId));
                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <div
                      className="neev-card-quiet"
                      style={{
                        padding: "7px 11px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 12,
                      }}
                    >
                      <span className="tabular" style={{ color: "var(--ink-secondary)" }}>
                        <b style={{ color: "var(--pigment-emerald)" }}>✓</b> {ev.content}
                      </span>
                      {undoId && (
                        <button
                          type="button"
                          className="micro-action-btn"
                          style={{ border: "1px solid var(--border-subtle)" }}
                          disabled={alreadyUndone}
                          onClick={async () => {
                            await api.undo(undoId);
                            setUndoneIds((prev) => new Set(prev).add(undoId));
                            props.onRefresh();
                          }}
                        >
                          {alreadyUndone ? "Undone" : "↶ Undo"}
                        </button>
                      )}
                    </div>
                  </React.Fragment>
                );
              }

              // Inline Vermilion Approval Card (Action Gate)
              if (ev.role === "approval") {
                const aprId = typeof ev.meta?.approvalId === "string" ? ev.meta.approvalId : "";
                const card = approvalMap.get(aprId);
                const status = card?.status ?? "waiting";
                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <div
                      className="neev-card"
                      style={{
                        padding: "10px 12px",
                        borderColor: status === "waiting" ? "var(--pigment-vermilion)" : "var(--border-subtle)",
                        boxShadow: status === "waiting" ? "var(--shadow-step-sm)" : "none",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <span style={{ fontWeight: 800, fontSize: 12, color: status === "waiting" ? "var(--pigment-vermilion)" : "var(--ink-muted)" }}>
                          {status === "waiting" ? "● Needs Approval" : `Approval ${status.toUpperCase()}`} · {card?.toolName ?? String(ev.meta?.toolName ?? "")}
                        </span>
                        <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                          sha256:{card?.payloadHash ?? String(ev.meta?.payloadHash ?? "")}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, marginTop: 5, fontWeight: 600 }}>{ev.content}</div>
                      {card?.payloadJson && status === "waiting" && (
                        <pre className="raw-drawer" style={{ marginTop: 6, maxHeight: 110 }}>{card.payloadJson}</pre>
                      )}
                      {status === "waiting" && card && (
                        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                          <button
                            type="button"
                            className="neev-btn neev-btn-accent"
                            style={{ padding: "4px 10px", fontSize: 11 }}
                            onClick={async () => {
                              await api.decideApproval(card.id, true);
                              props.onRefresh();
                            }}
                          >
                            Approve &amp; Run
                          </button>
                          <button
                            type="button"
                            className="neev-btn neev-btn-ghost"
                            style={{ padding: "4px 10px", fontSize: 11 }}
                            onClick={async () => {
                              await api.decideApproval(card.id, false);
                              props.onRefresh();
                            }}
                          >
                            Decline
                          </button>
                        </div>
                      )}
                    </div>
                  </React.Fragment>
                );
              }

              // Inline Non-Blocking Async Job Card
              if (ev.role === "job") {
                const jobId = typeof ev.meta?.jobId === "string" ? ev.meta.jobId : "";
                const job = jobMap.get(jobId);
                const peeking = peekingJobId === jobId;
                const activeJob = job?.status === "running" || job?.status === "queued";
                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <div
                      className="neev-card-quiet"
                      style={{
                        padding: "9px 12px",
                        borderColor: activeJob ? "var(--pigment-turmeric)" : undefined,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 800 }}>
                          {activeJob && <span className="pulse-dot" />}
                          <span>⚡ {job?.title ?? ev.content}</span>
                        </div>
                        <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                          {job ? `${job.status.toUpperCase()} · ${job.stepCount}/${job.maxSteps} steps · $${job.spendUsd.toFixed(3)}` : ""}
                        </span>
                      </div>
                      {job && (
                        <>
                          <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 4 }}>{job.progressText}</div>
                          <div style={{ display: "flex", gap: 5, marginTop: 7, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="micro-action-btn"
                              style={{ border: "1px solid var(--border-subtle)" }}
                              onClick={() => setPeekingJobId(peeking ? null : job.id)}
                            >
                              {peeking ? "Hide Peek" : "Peek"}
                            </button>
                            {activeJob && (
                              <>
                                <button
                                  type="button"
                                  className="micro-action-btn"
                                  style={{ border: "1px solid var(--border-subtle)" }}
                                  onClick={() => void api.jobAction(job.id, "pause").then(() => props.onRefresh())}
                                >
                                  Pause
                                </button>
                                <button
                                  type="button"
                                  className="micro-action-btn"
                                  style={{ border: "1px solid var(--pigment-vermilion)", color: "var(--pigment-vermilion)" }}
                                  onClick={() => void api.jobAction(job.id, "kill").then(() => props.onRefresh())}
                                >
                                  Kill
                                </button>
                              </>
                            )}
                            {(job.status === "paused" || job.status === "interrupted") && (
                              <button
                                type="button"
                                className="micro-action-btn"
                                style={{ border: "1px solid var(--agent-accent)", color: "var(--agent-accent)" }}
                                onClick={() => void api.jobAction(job.id, "resume", { extraSteps: 20 }).then(() => props.onRefresh())}
                              >
                                Resume (+20)
                              </button>
                            )}
                          </div>
                          {peeking && (
                            <div className="raw-drawer" style={{ marginTop: 6, maxHeight: 140 }}>
                              {job.logs.length > 0 ? job.logs.join("\n") : "(waiting for worker output…)"}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </React.Fragment>
                );
              }

              if (ev.role === "system") {
                return (
                  <div key={ev.id} className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", textAlign: "center" }}>
                    — {ev.content} —
                  </div>
                );
              }

              return (
                <React.Fragment key={ev.id}>
                  {chapterBanner}
                  <UserMessageCard ev={ev} onExpandFolio={() => setFocusedEventId(ev.id)} />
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
                    <button key={r.id} className="neev-btn neev-btn-accent" onClick={() => selectRunnerAndModel(r.id)}>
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
                <ModelPicker
                  runners={props.runners}
                  activeRunner={props.config.activeRunner}
                  activeModel={props.config.activeModel}
                  onSelect={(r, m) => void selectRunnerAndModel(r, m)}
                />

                <div className="command-bar-mid">
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={
                      offRecord
                        ? { background: "var(--agent-accent)", color: "#FAF7F1", padding: "3px 7px" }
                        : { padding: "3px 7px" }
                    }
                    onClick={() => setOffRecord(!offRecord)}
                    title="Toggle ephemeral Off-Record mode (not saved to topics or memory)"
                  >
                    <span>◌</span>
                    <span className="off-record-label">Off-Record</span>
                  </button>

                  {props.chatEvents.some((e) => e.offRecord) && (
                    <button
                      type="button"
                      className="micro-action-btn"
                      title="Purge all Off-Record turns"
                      onClick={async () => {
                        await api.clearOffRecord();
                        props.onRefresh();
                      }}
                    >
                      Purge ◌
                    </button>
                  )}
                </div>

                <div className="command-bar-send" style={{ gap: 5 }}>
                  {!isRunning && (
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", padding: "4px 7px", fontSize: 11 }}
                      disabled={!input.trim()}
                      onClick={() => void handleQueueJob()}
                      title="Queue as non-blocking background Async Job (CHAT stays free)"
                    >
                      ⚡ Queue
                    </button>
                  )}
                  <button
                    type="submit"
                    className={`neev-btn ${isRunning ? "" : "neev-btn-accent"}`}
                    style={{
                      padding: "4px 11px",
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
              onClick={() => setFocusedEventId(null)}
            >
              <div className="folio-sheet" ref={folioSheetRef} onClick={(e) => e.stopPropagation()}>
                <div className="folio-sheet-header">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    {focusedEvent.role === "user" || focusedEvent.role === "steer" ? (
                      <div
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 4,
                          background: "var(--ink-primary)",
                          color: "var(--ink-inverse)",
                          fontWeight: 800,
                          fontSize: 11,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        Y
                      </div>
                    ) : (
                      <PigmentAvatar letter={props.identity.avatar} size={22} />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 13 }}>
                        {focusedEvent.role === "user" || focusedEvent.role === "steer"
                          ? "You · Focused Reading"
                          : `${props.identity.name} · Focused Reading`}
                      </div>
                      <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                        {focusedEvent.role === "user" || focusedEvent.role === "steer"
                          ? summarizeUserMessage(focusedEvent.content)
                          : `${focusedEvent.runnerId ?? "neev"}${focusedEvent.model ? ` · ${focusedEvent.model}` : ""} · ${summarizeStructure(focusedEvent.content)}`}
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
                    <button
                      type="button"
                      className="neev-btn"
                      style={{ padding: "3px 9px", fontSize: 11 }}
                      onClick={() => setFocusedEventId(null)}
                    >
                      Esc ✕
                    </button>
                  </div>
                </div>

                <div className="folio-sheet-body">
                  {focusedEvent.role === "user" || focusedEvent.role === "steer" ? (
                    <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.65, fontSize: 13.5, overflowWrap: "anywhere" }}>
                      {focusedEvent.content}
                    </div>
                  ) : (
                    <MarkdownView content={focusedEvent.content} />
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
          <div className="neev-card-quiet" style={{ padding: 12 }}>
            <SectionLabel>Autonomous 24/7 Feed · Keyboard Triage (J/K move · A approve · D decline)</SectionLabel>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
              Interactive work &amp; approvals stay inline in <b>CHAT</b>. This view is strictly for autonomous 24/7
              runs (schedules, webhooks, watchers, heartbeats, and sleep consolidation).
            </div>
          </div>

          {autonomousApprovals.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <SectionLabel>Needs Permission ({autonomousApprovals.length})</SectionLabel>
              {autonomousApprovals.map((card, idx) => (
                <div
                  key={card.id}
                  className="neev-card"
                  style={{
                    padding: "10px 12px",
                    borderColor: idx === triageIdx ? "var(--pigment-vermilion)" : "var(--border-subtle)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 800 }}>
                    <span style={{ color: "var(--pigment-vermilion)" }}>● {card.toolName}</span>
                    <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>sha256:{card.payloadHash}</span>
                  </div>
                  <div style={{ fontSize: 12.5, marginTop: 4 }}>{card.summary}</div>
                  <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                    <button className="neev-btn neev-btn-accent" style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => void api.decideApproval(card.id, true).then(() => props.onRefresh())}>
                      Approve (A)
                    </button>
                    <button className="neev-btn neev-btn-ghost" style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => void api.decideApproval(card.id, false).then(() => props.onRefresh())}>
                      Decline (D)
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {autonomousJobs.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <SectionLabel>Autonomous Background Jobs</SectionLabel>
              {autonomousJobs.map((j) => (
                <div key={j.id} className="neev-card-quiet" style={{ padding: "8px 10px", fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                    <span>⚡ {j.title}</span>
                    <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>{j.status}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 2 }}>{j.progressText}</div>
                </div>
              ))}
            </div>
          )}

          {props.activityEvents.length === 0 && autonomousApprovals.length === 0 && autonomousJobs.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--ink-muted)", padding: "6px 2px" }}>
              Quiet right now — zero autonomous runs pending.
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
            <div className="neev-card-quiet" style={{ padding: 12 }}>
              <SectionLabel>Outbound Audit Log ("What Left My Machine?")</SectionLabel>
              {props.outboundAudit.map((row) => (
                <div key={row.id} className="tabular" style={{ fontSize: 11, padding: "4px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                  [{row.channel}] <b>{row.target}</b> — {row.summary}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
