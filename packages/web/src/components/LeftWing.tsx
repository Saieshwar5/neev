import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChatBrowserHandoffCard, type ChatBrowserHandoffMeta } from "./ChatBrowserHandoffCard.tsx";
import { ChatMemoryInboxCard, type ChatMemoryInboxPayload } from "./ChatMemoryInboxCard.tsx";
import { ChatPrimitiveCard, type ChatPrimitivePayload } from "./ChatPrimitiveCard.tsx";
import type {
  ActiveTurnState,
  AgentIdentity,
  AgentTask,
  ApprovalCard,
  AsyncJob,
  MemoryAttribution,
  NeedsMeItem,
  NeevConfig,
  RunnerHealth,
  RunnerId,
  TaskRouteDecision,
  TimelineEvent,
  TopicChapter,
  UiFeedbackChip,
  VoiceClipMeta,
  VoiceEngineStatus,
} from "@neev/core";
import { api } from "../api.ts";
import type { AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D } from "./AgentAvatar3D.tsx";
import { InlineAgentWidgetView, parseMessageWithWidgets } from "./InlineAgentWidgets.tsx";
import { MarkdownView } from "./MarkdownView.tsx";
import { NeedsMeCard } from "./NeedsMeCard.tsx";
import { VoiceMessageBubble } from "./VoiceMessageBubble.tsx";

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "audio/webm";
  }
  for (const cand of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(cand)) return cand;
  }
  return "";
}

function formatRecordTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("Failed to read recorded audio."));
    reader.readAsDataURL(blob);
  });
}

function downsamplePeaks(peaks: number[], targetCount = 28): number[] {
  if (peaks.length === 0) return Array.from({ length: targetCount }, () => 0.18);
  const out: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor((i / targetCount) * peaks.length);
    const end = Math.max(start + 1, Math.floor(((i + 1) / targetCount) * peaks.length));
    let maxVal = 0.12;
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j]! > maxVal) maxVal = peaks[j]!;
    }
    out.push(Number(Math.min(1, maxVal).toFixed(2)));
  }
  return out;
}

function formatChipKindLabel(chip: UiFeedbackChip): string {
  switch (chip.kind) {
    case "pick":
      return `#${chip.badge} Pick`;
    case "pin":
      return `#${chip.badge} Pin`;
    case "sketch":
      return `✏️ Sketch`;
    case "region":
      return `⬜ Region`;
    case "move_ghost":
      return `👻 Move Ghost`;
    case "style_tweak":
      return `🎛️ Tweak`;
    case "lock":
      return `🔒 Lock`;
    case "doc_selection":
      return `📄 Selection`;
    default:
      return `#${chip.badge}`;
  }
}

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
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

function getDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDayLabel(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

type TickState = "sent" | "delivered" | "read";

function UserMessageCard(props: {
  ev: TimelineEvent;
  grouped?: boolean;
  tick: TickState;
  onExpandFolio: () => void;
}) {
  const { ev, grouped, tick } = props;
  const [copied, setCopied] = useState(false);
  const [actedMemIds, setActedMemIds] = useState<Record<string, "pinned" | "forgotten">>({});
  const memAttr = (ev.meta?.memoryAttribution ?? null) as MemoryAttribution | null;
  const hasMemAttr = Boolean(
    memAttr &&
      ((memAttr.memories?.length ?? 0) > 0 ||
        (memAttr.prospective?.length ?? 0) > 0 ||
        (memAttr.episodes?.length ?? 0) > 0 ||
        (memAttr.archiveSeqs?.length ?? 0) > 0),
  );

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
    <div
      data-event-id={ev.id}
      className={`msg-bubble role-${ev.role} msg-human ${grouped ? "is-grouped" : ""} ${ev.offRecord ? "off-record" : ""}`}
    >
      {ev.role === "steer" && (
        <div className="tabular" style={{ fontSize: 10.5, fontWeight: 700, color: "var(--pigment-turmeric)", marginBottom: 2 }}>
          ↳ Note
        </div>
      )}

      <div className="msg-body">
        {ev.content}
        <span className="msg-inline-meta tabular">
          {ev.offRecord ? "◌ " : ""}
          {formatClock(ev.createdAt)}
          <span
            className={`msg-ticks is-${tick}`}
            title={tick === "sent" ? "Sent" : tick === "delivered" ? "Delivered" : "Read & handled"}
          >
            {tick === "sent" ? "✓" : "✓✓"}
          </span>
        </span>
      </div>

      <button
        type="button"
        className="msg-user-copy-btn"
        onClick={handleCopy}
        title="Copy message"
      >
        {copied ? "✓" : "📋"}
      </button>
    </div>
  );
}

interface AssistantCardProps {
  ev: TimelineEvent;
  grouped?: boolean;
  progressNote?: boolean;
  replyContext?: string | null;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onExpandFolio: () => void;
  onQuote: (text: string) => void;
  onSecondOpinion: () => void;
  onSendAction: (prompt: string) => void;
  onStageTarget?: (pathOrUrl: string, label?: string) => void;
  onOpenLocalPath?: (pathOrUrl: string, label?: string) => void;
}

function AssistantMessageCard(props: AssistantCardProps) {
  const { ev, grouped, progressNote, replyContext, menuOpen } = props;
  const [copied, setCopied] = useState(false);
  const [actedMemIds, setActedMemIds] = useState<Record<string, "pinned" | "forgotten">>({});
  const memAttr = (ev.meta?.memoryAttribution ?? null) as MemoryAttribution | null;
  const hasMemAttr = Boolean(
    memAttr &&
      ((memAttr.memories?.length ?? 0) > 0 ||
        (memAttr.prospective?.length ?? 0) > 0 ||
        (memAttr.episodes?.length ?? 0) > 0 ||
        (memAttr.archiveSeqs?.length ?? 0) > 0),
  );

  const segments = useMemo(() => parseMessageWithWidgets(ev.content), [ev.content]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(ev.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
    props.onCloseMenu();
  }

  const metaParts: string[] = [];
  if (ev.runnerId) metaParts.push(ev.runnerId);
  if (ev.model) metaParts.push(ev.model);
  if (ev.durationMs > 0) metaParts.push(`${(ev.durationMs / 1000).toFixed(1)}s`);
  if (ev.inputTokens > 0 || ev.outputTokens > 0) metaParts.push(formatTokens(ev.inputTokens + ev.outputTokens));
  if (ev.costUsd > 0) metaParts.push(`$${ev.costUsd.toFixed(4)}`);
  if (ev.offRecord) metaParts.push("◌ Off-Record");

  return (
    <div
      data-event-id={ev.id}
      className={`msg-bubble role-assistant msg-human ${grouped ? "is-grouped" : ""} ${progressNote ? "is-progress-note" : ""} ${ev.offRecord ? "off-record" : ""}`}
    >
      {replyContext && (
        <div className="msg-reply-context" title={replyContext}>
          Re: {replyContext}
        </div>
      )}
      <div>
        {segments.map((seg, idx) =>
          seg.type === "widget" && seg.widget ? (
            <InlineAgentWidgetView
              key={`w-${idx}`}
              widget={seg.widget}
              onSendAction={props.onSendAction}
              onStageTarget={props.onStageTarget}
            />
          ) : (
            <MarkdownView
              key={`m-${idx}`}
              content={seg.markdown ?? ""}
              onOpenLocalPath={props.onOpenLocalPath}
            />
          ),
        )}
      </div>

      <div className="msg-agent-time tabular">
        {ev.offRecord ? "◌ " : ""}
        {formatClock(ev.createdAt)}
      </div>

      <button
        type="button"
        className={`msg-dots-btn ${menuOpen ? "is-open" : ""}`}
        aria-label="Message actions"
        title="More"
        onClick={(e) => {
          e.stopPropagation();
          props.onToggleMenu();
        }}
      >
        ⋯
      </button>

      {menuOpen && (
        <div className="msg-more-menu" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="msg-more-item" onClick={() => void handleCopy()}>
            <span>{copied ? "✓" : "📋"}</span>
            <span>{copied ? "Copied" : "Copy message"}</span>
          </button>
          <button
            type="button"
            className="msg-more-item"
            onClick={() => {
              props.onQuote(ev.content.slice(0, 180));
              props.onCloseMenu();
            }}
          >
            <span>↩</span>
            <span>Reply / Quote</span>
          </button>
          <button
            type="button"
            className="msg-more-item"
            onClick={() => {
              props.onSecondOpinion();
              props.onCloseMenu();
            }}
          >
            <span>✨</span>
            <span>Ask 2nd opinion</span>
          </button>
          <button
            type="button"
            className="msg-more-item"
            onClick={() => {
              props.onExpandFolio();
              props.onCloseMenu();
            }}
          >
            <span>⤢</span>
            <span>Reading view</span>
          </button>
          {hasMemAttr && memAttr && (
            <div
              style={{
                borderTop: "1px solid var(--border-subtle)",
                marginTop: 4,
                paddingTop: 6,
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-muted)", padding: "0 6px" }}>
                Memory used
              </div>
              {memAttr.prospective.map((pm) => (
                <div key={pm.id} style={{ fontSize: 11, color: "var(--agent-accent)", padding: "2px 6px", lineHeight: 1.35 }}>
                  🔔 Trigger: {pm.triggerText}
                </div>
              ))}
              {memAttr.memories.slice(0, 3).map((m) => {
                const state = actedMemIds[m.id];
                return (
                  <div
                    key={m.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                      padding: "2px 6px",
                      fontSize: 11,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 155 }} title={m.content}>
                      {state === "forgotten" ? "Forgot" : m.content}
                    </span>
                    {!state && (
                      <span style={{ display: "inline-flex", gap: 3, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="micro-action-btn"
                          title="Pin forever (∞)"
                          onClick={async () => {
                            await api.pinMemory(m.id);
                            setActedMemIds((prev) => ({ ...prev, [m.id]: "pinned" }));
                          }}
                        >
                          ∞
                        </button>
                        <button
                          type="button"
                          className="micro-action-btn"
                          title="Move to Cold Archive"
                          onClick={async () => {
                            await api.deleteMemory(m.id);
                            setActedMemIds((prev) => ({ ...prev, [m.id]: "forgotten" }));
                          }}
                        >
                          ✕
                        </button>
                      </span>
                    )}
                    {state === "pinned" && <span style={{ fontSize: 10, color: "var(--agent-accent)" }}>∞</span>}
                  </div>
                );
              })}
              {memAttr.episodes.slice(0, 2).map((ep) => (
                <div key={ep.id} style={{ fontSize: 11, color: "var(--ink-muted)", padding: "1px 6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  📖 {ep.title}
                </div>
              ))}
              {memAttr.archiveSeqs.length > 0 && (
                <div style={{ fontSize: 10.5, color: "var(--ink-muted)", padding: "1px 6px" }}>
                  🗂 Archive turns {memAttr.archiveSeqs.map((s) => `#${s}`).join(", ")}
                </div>
              )}
            </div>
          )}
          {metaParts.length > 0 && (
            <div className="msg-more-meta tabular">{metaParts.join(" · ")}</div>
          )}
        </div>
      )}
    </div>
  );
}

export interface AttachedChatFile {
  rootId: string;
  relPath: string;
  name: string;
  quickSummary?: string;
}

interface Props {
  identity: AgentIdentity;
  avatarId: AgentAvatarId;
  config: NeevConfig;
  runners: RunnerHealth[];
  topics: TopicChapter[];
  approvals: ApprovalCard[];
  needsMe?: NeedsMeItem[];
  jobs: AsyncJob[];
  agentTasks?: AgentTask[];
  voiceStatus?: VoiceEngineStatus;
  onOpenArticle?: (articleId: string) => void;
  onOpenFile?: (rootId: string, relPath: string) => void;
  onOpenLocalPath?: (pathOrUrl: string, label?: string) => void;
  onOpenRightTarget?: (target: NonNullable<NeedsMeItem["rightTarget"]>) => void;
  onReconnectProvider?: (runnerId: Exclude<RunnerId, "replay">) => void;
  onOpenScheduleDraft?: (title: string) => void;
  onToast?: (msg: string) => void;
  onOpenBrain?: () => void;
  chatEvents: TimelineEvent[];
  activeTurn: ActiveTurnState | null;
  activeTopicTitle: string | null;
  onClearTopic: () => void;
  centeredMode?: boolean;
  topReservePx?: number;
  feedbackChips?: UiFeedbackChip[];
  onRemoveFeedbackChip?: (id: string) => void;
  onClearFeedbackChips?: () => void;
  attachedFiles?: AttachedChatFile[];
  onRemoveAttachedFile?: (relPath: string) => void;
  onDropUploadFile?: (file: File) => Promise<void>;
  onStageTarget?: (pathOrUrl: string, label?: string) => void;
  onListeningChange?: (listening: boolean) => void;
  onTypingChange?: (typing: boolean) => void;
  focusSignal?: number;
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
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [peekingJobId, setPeekingJobId] = useState<string | null>(null);
  const [undoneIds, setUndoneIds] = useState<Set<string>>(() => new Set());
  const [reroutingEventId, setReroutingEventId] = useState<string | null>(null);
  const [openMenuEventId, setOpenMenuEventId] = useState<string | null>(null);
  const [composerPop, setComposerPop] = useState<"plus" | "slash" | "hash" | null>(null);
  const [targetTask, setTargetTask] = useState<AgentTask | null>(null);

  useEffect(() => {
    if (!openMenuEventId) return;
    const close = () => setOpenMenuEventId(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [openMenuEventId]);

  useEffect(() => {
    if (!composerPop) return;
    const close = () => setComposerPop(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setComposerPop(null);
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [composerPop]);

  const openAgentTasks = useMemo(
    () =>
      (props.agentTasks ?? []).filter(
        (t) => t.status === "running" || t.status === "queued" || t.status === "waiting_on_you",
      ),
    [props.agentTasks],
  );
  const agentTaskMap = useMemo(() => {
    const m = new Map<string, AgentTask>();
    for (const t of props.agentTasks ?? []) m.set(t.id, t);
    return m;
  }, [props.agentTasks]);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [uploadingDrop, setUploadingDrop] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [sendingVoice, setSendingVoice] = useState(false);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);
  const [liveWaveBars, setLiveWaveBars] = useState<number[]>(() => Array.from({ length: 24 }, () => 0.14));

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const timelineInnerRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const smoothJumpingToBottomRef = useRef(false);
  const programmaticTargetTopRef = useRef<number | null>(null);
  const lastScrollMetricsRef = useRef({
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    clientWidth: 0,
  });
  const visibleAnchorRef = useRef<{ eventId: string; offsetFromTop: number } | null>(null);
  const topReservePxRef = useRef(props.topReservePx ?? 24);
  topReservePxRef.current = props.topReservePx ?? 24;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folioSheetRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordedPeaksRef = useRef<number[]>([]);
  const recordStartAtRef = useRef(0);
  const waveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const discardRecordingRef = useRef(false);

  const canRecordAudio = useMemo(
    () =>
      typeof window !== "undefined" &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined",
    [],
  );
  const feedbackChips = props.feedbackChips ?? [];
  const attachedFiles = props.attachedFiles ?? [];
  const hasAttachments = feedbackChips.length > 0 || attachedFiles.length > 0;

  const isRunning = props.activeTurn?.status === "running";
  const lastEvent = props.chatEvents.at(-1);
  const showRateLimitBanner = Boolean(lastEvent?.meta?.rateLimited);

  const focusedEvent = useMemo(
    () => (focusedEventId ? props.chatEvents.find((e) => e.id === focusedEventId) ?? null : null),
    [focusedEventId, props.chatEvents],
  );

  const topicMap = useMemo(() => new Map(props.topics.map((t) => [t.id, t])), [props.topics]);
  const approvalMap = useMemo(() => new Map(props.approvals.map((a) => [a.id, a])), [props.approvals]);
  const needsMeMap = useMemo(() => new Map((props.needsMe ?? []).map((n) => [n.id, n])), [props.needsMe]);
  const jobMap = useMemo(() => new Map(props.jobs.map((j) => [j.id, j])), [props.jobs]);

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

  function pinToBottom(el: HTMLDivElement) {
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = maxTop;
    const appliedTop = el.scrollTop;
    programmaticTargetTopRef.current = appliedTop;
    lastScrollMetricsRef.current = {
      scrollTop: appliedTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      clientWidth: el.clientWidth,
    };
  }

  function captureVisibleAnchor(el: HTMLDivElement) {
    const inner = timelineInnerRef.current;
    if (!inner) return;
    const containerRect = el.getBoundingClientRect();
    const topEdge = containerRect.top + topReservePxRef.current;
    const nodes = inner.querySelectorAll<HTMLElement>("[data-event-id]");
    let best: { eventId: string; offsetFromTop: number } | null = null;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!;
      const rect = node.getBoundingClientRect();
      if (rect.bottom >= topEdge) {
        const eventId = node.getAttribute("data-event-id");
        if (eventId) {
          best = { eventId, offsetFromTop: rect.top - containerRect.top };
        }
        break;
      }
    }
    visibleAnchorRef.current = best;
  }

  function restoreVisibleAnchor(el: HTMLDivElement) {
    const anchor = visibleAnchorRef.current;
    const inner = timelineInnerRef.current;
    if (anchor && inner) {
      let targetNode: HTMLElement | null = null;
      const nodes = inner.querySelectorAll<HTMLElement>("[data-event-id]");
      for (let i = 0; i < nodes.length; i += 1) {
        if (nodes[i]!.getAttribute("data-event-id") === anchor.eventId) {
          targetNode = nodes[i]!;
          break;
        }
      }
      if (targetNode) {
        const containerRect = el.getBoundingClientRect();
        const nodeRect = targetNode.getBoundingClientRect();
        const delta = nodeRect.top - containerRect.top - anchor.offsetFromTop;
        if (Math.abs(delta) > 1) {
          el.scrollTop = Math.max(0, el.scrollTop + delta);
          programmaticTargetTopRef.current = el.scrollTop;
        }
      }
    }
    lastScrollMetricsRef.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      clientWidth: el.clientWidth,
    };
  }

  function repinToBottom(smooth = false) {
    pinnedToBottomRef.current = true;
    visibleAnchorRef.current = null;
    setUserScrolledUp(false);
    const el = scrollRef.current;
    if (!el) return;
    if (smooth) {
      smoothJumpingToBottomRef.current = true;
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      smoothJumpingToBottomRef.current = false;
      pinToBottom(el);
    }
  }

  // Re-pin cleanly when switching topic filter views
  useLayoutEffect(() => {
    pinnedToBottomRef.current = true;
    visibleAnchorRef.current = null;
    smoothJumpingToBottomRef.current = false;
    setUserScrolledUp(false);
    if (scrollRef.current) pinToBottom(scrollRef.current);
  }, [props.activeTopicTitle]);

  // Synchronous pre-paint scroll anchoring on new messages, in-place message growth, or Viewport open/close
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (pinnedToBottomRef.current) {
      pinToBottom(el);
    } else {
      restoreVisibleAnchor(el);
    }
    // Follow-up frame in case sibling grid/flex track finishes settling on Viewport toggle
    const raf = requestAnimationFrame(() => {
      const cur = scrollRef.current;
      if (!cur) return;
      if (pinnedToBottomRef.current) {
        pinToBottom(cur);
      } else {
        restoreVisibleAnchor(cur);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    props.chatEvents.length,
    lastEvent?.id,
    lastEvent?.content.length,
    props.activeTurn?.text,
    props.centeredMode,
    props.topReservePx,
    props.compact,
  ]);

  // Dual ResizeObserver: keep bottom-pinned (or message-anchored) during Viewport open/close,
  // 40/60 divider drag, window resize, composer multi-line growth, and async Markdown/image reflows.
  useEffect(() => {
    const scrollEl = scrollRef.current;
    const innerEl = timelineInnerRef.current;
    if (!scrollEl || !innerEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const cur = scrollRef.current;
      if (!cur) return;
      if (pinnedToBottomRef.current) {
        pinToBottom(cur);
      } else {
        restoreVisibleAnchor(cur);
      }
    });
    ro.observe(scrollEl);
    ro.observe(innerEl);
    return () => ro.disconnect();
  }, []);

  // Accept 1-click "Send to Kiran" drafts from apps/panels
  useEffect(() => {
    if (!props.draftFromApp?.text) return;
    setInput(props.draftFromApp.text);
    setFocusedEventId(null);
    textareaRef.current?.focus();
  }, [props.draftFromApp?.id]);

  // Focus composer on "+ New Chat" signal
  useEffect(() => {
    if (!props.focusSignal) return;
    setFocusedEventId(null);
    textareaRef.current?.focus();
  }, [props.focusSignal]);

  // Clean up native audio recorder on unmount
  useEffect(() => {
    return () => {
      discardRecordingRef.current = true;
      if (waveTimerRef.current) {
        clearInterval(waveTimerRef.current);
        waveTimerRef.current = null;
      }
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      void audioCtxRef.current?.close();
    };
  }, []);

  useEffect(() => {
    props.onListeningChange?.(isListening);
  }, [isListening, props.onListeningChange]);

  useEffect(() => {
    props.onTypingChange?.(input.trim().length > 0);
  }, [input, props.onTypingChange]);

  // Auto-grow Pure Pill textarea smoothly (1 to 5 lines)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 24), 120)}px`;
  }, [input, isListening]);

  // Type-anywhere composer focus (when no input, shutter, modal, or Reading Folio is open)
  useEffect(() => {
    if (!props.enableTypeAnywhere || focusedEvent) return;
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
  }, [props.enableTypeAnywhere, focusedEvent]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight, clientWidth } = el;
    const prev = lastScrollMetricsRef.current;

    // 1. Echo scroll event fired right after our own programmatic scrollTop sync
    if (
      programmaticTargetTopRef.current !== null &&
      Math.abs(scrollTop - programmaticTargetTopRef.current) <= 2
    ) {
      programmaticTargetTopRef.current = null;
      lastScrollMetricsRef.current = { scrollTop, scrollHeight, clientHeight, clientWidth };
      return;
    }

    // 2. Dimensions changed due to layout reflow (Viewport open/close, divider drag, composer grow):
    //    NEVER misclassify reflow as user scrolling up — preserve bottom pin or message anchor!
    const layoutChanged =
      scrollHeight !== prev.scrollHeight ||
      clientHeight !== prev.clientHeight ||
      clientWidth !== prev.clientWidth;
    if (layoutChanged) {
      if (pinnedToBottomRef.current) {
        pinToBottom(el);
      } else {
        restoreVisibleAnchor(el);
      }
      return;
    }

    const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
    const movedUp = scrollTop < prev.scrollTop - 1;
    lastScrollMetricsRef.current = { scrollTop, scrollHeight, clientHeight, clientWidth };

    // 3. Genuine user scroll reached near the bottom → re-pin to follow latest chat
    if (distanceFromBottom <= 64) {
      smoothJumpingToBottomRef.current = false;
      pinnedToBottomRef.current = true;
      visibleAnchorRef.current = null;
      setUserScrolledUp((cur) => (cur ? false : cur));
      return;
    }

    // 4. Mid-flight smooth jump to bottom: ignore downward ticks unless user actively scrolls back up
    if (smoothJumpingToBottomRef.current) {
      if (!movedUp) return;
      smoothJumpingToBottomRef.current = false;
    }

    // 5. Genuine upward user scroll (or continuing to scroll while unpinned) → update message anchor
    if (movedUp || !pinnedToBottomRef.current) {
      pinnedToBottomRef.current = false;
      setUserScrolledUp((cur) => (cur ? cur : true));
      captureVisibleAnchor(el);
    }
  }

  function jumpToLatest() {
    repinToBottom(true);
  }

  function handleQuote(snippet: string) {
    const clean = snippet.replace(/\s+/g, " ").trim();
    const quoteLine = `> ${clean}${clean.length >= 180 ? "…" : ""}\n\n`;
    setFocusedEventId(null);
    setInput((prev) => (prev ? `${prev}\n${quoteLine}` : quoteLine));
    textareaRef.current?.focus();
  }

  function buildOutgoingText(rawText: string): string {
    const trimmed = rawText.trim();
    const filePrefix =
      attachedFiles.length > 0
        ? `[Attached Files: ${attachedFiles.map((f) => `${f.rootId}/${f.relPath}`).join(", ")}]\n\n`
        : "";
    if (!trimmed && (feedbackChips.length > 0 || attachedFiles.length > 0)) {
      return `${filePrefix}Please review the attached context.`;
    }
    return `${filePrefix}${trimmed}`;
  }

  function clearAllAttachments() {
    props.onClearFeedbackChips?.();
    for (const f of attachedFiles) {
      props.onRemoveAttachedFile?.(f.relPath);
    }
  }

  function cleanupRecorderHardware() {
    if (waveTimerRef.current) {
      clearInterval(waveTimerRef.current);
      waveTimerRef.current = null;
    }
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    mediaRecorderRef.current = null;
    setIsListening(false);
    setRecordElapsedMs(0);
    setLiveWaveBars(Array.from({ length: 24 }, () => 0.14));
  }

  async function startVoiceRecording() {
    if (!canRecordAudio || isListening || sendingVoice) return;
    setErrorMsg(null);
    setComposerPop(null);
    discardRecordingRef.current = false;
    audioChunksRef.current = [];
    recordedPeaksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      // Live audio analyser for real-time waveform bars inside the Pure Pill
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          audioCtxRef.current = ctx;

          const data = new Uint8Array(analyser.frequencyBinCount);
          waveTimerRef.current = setInterval(() => {
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) {
              const v = (data[i]! - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / data.length);
            const level = Math.min(1, Math.max(0.12, rms * 4.2));
            recordedPeaksRef.current.push(level);
            setLiveWaveBars((prev) => [...prev.slice(1), level]);
            setRecordElapsedMs(Date.now() - recordStartAtRef.current);
          }, 70);
        }
      } catch {
        waveTimerRef.current = setInterval(() => {
          setRecordElapsedMs(Date.now() - recordStartAtRef.current);
        }, 200);
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const durationMs = Math.max(0, Date.now() - recordStartAtRef.current);
        const chunks = [...audioChunksRef.current];
        const peaks = downsamplePeaks(recordedPeaksRef.current, 28);
        const shouldDiscard = discardRecordingRef.current;
        const resolvedMime = recorder.mimeType || mimeType || "audio/webm";
        cleanupRecorderHardware();

        if (shouldDiscard) return;
        if (durationMs < 350 || chunks.length === 0) {
          setErrorMsg("Speak a little longer to send a voice note.");
          return;
        }

        const blob = new Blob(chunks, { type: resolvedMime });
        if (blob.size < 120) {
          setErrorMsg("Recording was empty — please check your microphone.");
          return;
        }

        const prevTarget = targetTask;
        const chipsToSend = feedbackChips.length > 0 ? [...feedbackChips] : undefined;
        const attachedPrefix =
          attachedFiles.length > 0
            ? `[Attached Files: ${attachedFiles.map((f) => `${f.rootId}/${f.relPath}`).join(", ")}]\n\n`
            : "";

        setSendingVoice(true);
        setTargetTask(null);
        repinToBottom(false);
        try {
          const audioBase64 = await blobToBase64(blob);
          await api.sendVoiceChat({
            audioBase64,
            mimeType: resolvedMime,
            durationMs,
            peaks,
            offRecord,
            targetTaskId: prevTarget?.id ?? null,
            runnerId: props.config.activeRunner,
            model: props.config.activeModel,
            ...(chipsToSend ? { feedbackChips: chipsToSend } : {}),
            ...(attachedPrefix ? { attachedPrefix } : {}),
          });
          clearAllAttachments();
          props.onRefresh();
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : "Could not send voice note.");
          setTargetTask(prevTarget);
        } finally {
          setSendingVoice(false);
        }
      };

      recordStartAtRef.current = Date.now();
      setIsListening(true);
      recorder.start(150);
    } catch (err) {
      cleanupRecorderHardware();
      setErrorMsg(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : "Could not access microphone. Check browser permissions.",
      );
    }
  }

  function cancelVoiceRecording() {
    discardRecordingRef.current = true;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
        return;
      } catch {
        // fall through
      }
    }
    cleanupRecorderHardware();
  }

  function sendVoiceRecording() {
    discardRecordingRef.current = false;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
        return;
      } catch {
        // fall through
      }
    }
    cleanupRecorderHardware();
  }

  async function handleDroppedFiles(files: File[]) {
    if (!props.onDropUploadFile || files.length === 0) return;
    setUploadingDrop(true);
    setErrorMsg(null);
    try {
      for (const file of files) {
        await props.onDropUploadFile(file);
      }
      textareaRef.current?.focus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingDrop(false);
    }
  }

  async function handleQueueJob() {
    const text = buildOutgoingText(input);
    if (!input.trim() && !hasAttachments) return;
    setErrorMsg(null);
    setInput("");
    try {
      await api.enqueueJob({
        prompt: text,
        runnerId: props.config.activeRunner,
        model: props.config.activeModel,
        origin: "interactive",
      });
      clearAllAttachments();
      props.onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setInput(input);
    }
  }

  async function handleDirectActionPrompt(prompt: string) {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setErrorMsg(null);
    repinToBottom(false);
    try {
      await api.sendChat({
        text: trimmed,
        runnerId: props.config.activeRunner,
        model: props.config.activeModel,
        offRecord,
        origin: "interactive",
      });
      props.onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    const raw = input;
    if (!raw.trim() && !hasAttachments) return;
    const outgoingText = buildOutgoingText(raw);
    const chipsToSend = feedbackChips.length > 0 ? [...feedbackChips] : undefined;
    const prevTarget = targetTask;
    setErrorMsg(null);
    setInput("");
    setComposerPop(null);
    setTargetTask(null);
    repinToBottom(false);

    try {
      if (prevTarget && !chipsToSend && !offRecord) {
        await api.noteAgentTask(prevTarget.id, outgoingText);
      } else {
        // Async Front Desk: POST /api/chat never blocks or returns 409 — send freely in a row!
        await api.sendChat({
          text: prevTarget ? `#${prevTarget.number} ${outgoingText}` : outgoingText,
          runnerId: props.config.activeRunner,
          model: props.config.activeModel,
          offRecord,
          origin: "interactive",
          ...(chipsToSend ? { feedbackChips: chipsToSend } : {}),
        });
      }
      clearAllAttachments();
      props.onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setInput(raw);
      setTargetTask(prevTarget);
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
  const activeRunnerObj = props.runners.find((r) => r.id === props.config.activeRunner);
  const activeModelLabel =
    activeRunnerObj?.models.find((m) => m.id === props.config.activeModel)?.label ??
    props.config.activeModel ??
    "default";
  const hasOffRecordEvents = props.chatEvents.some((e) => e.offRecord);
  const hasDraft = input.trim().length > 0 || hasAttachments;

  const slashCommands = [
    { cmd: "/article", icon: "📄", desc: "visual guide", insert: "Write a visual article about " },
    { cmd: "/task", icon: "⚡", desc: "run in background", insert: "/task " },
    { cmd: "/ask", icon: "💬", desc: "quick direct reply", insert: "/ask " },
    { cmd: "/schedule", icon: "⏰", desc: "recurring run", insert: "Every weekday at 8:30, " },
  ];
  const slashQuery = input.startsWith("/") && !input.includes(" ") ? input.slice(1).toLowerCase() : "";
  const filteredSlash = slashCommands.filter(
    (c) => !slashQuery || c.cmd.slice(1).includes(slashQuery) || c.desc.includes(slashQuery),
  );
  const hashQuery = input.startsWith("#") && !input.includes(" ") ? input.slice(1).toLowerCase() : "";
  const filteredTasks = openAgentTasks.filter(
    (t) =>
      !hashQuery ||
      String(t.number).includes(hashQuery) ||
      (t.title ?? "").toLowerCase().includes(hashQuery),
  );

  function handleComposerInputChange(val: string) {
    setInput(val);
    if (val.startsWith("/") && !val.includes(" ")) {
      setComposerPop("slash");
    } else if (val.startsWith("#") && !val.includes(" ")) {
      setComposerPop("hash");
    } else if (composerPop === "slash" || composerPop === "hash") {
      setComposerPop(null);
    }
  }

  // Track chapter numbers for inline editorial dividers
  let lastSeenTopicId: string | null = null;
  let chapterCounter = 0;

  return (
    <div
      style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
      onDragEnter={(e) => {
        if (!props.onDropUploadFile || !Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOverComposer(true);
      }}
      onDragOver={(e) => {
        if (!props.onDropUploadFile || !Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!props.onDropUploadFile || !Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOverComposer(false);
      }}
      onDrop={(e) => {
        if (!props.onDropUploadFile) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragOverComposer(false);
        void handleDroppedFiles(files);
      }}
    >
      {/* Zero permanent header bar — only quiet floating topic filter pill when viewing a filtered chapter */}
      {!props.compact && (props.activeTopicTitle || props.config.autonomousPaused) && (
        <div className="living-topic-float">
          {props.activeTopicTitle && (
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 11px", fontSize: 11.5 }}
              onClick={props.onClearTopic}
              title="Return to full timeline"
            >
              <span>{props.activeTopicTitle}</span>
              <span style={{ opacity: 0.65 }}>✕</span>
            </button>
          )}
          {props.config.autonomousPaused && (
            <span className="neev-badge tabular" style={{ color: "var(--pigment-vermilion)" }}>
              AUTONOMY PAUSED
            </span>
          )}
        </div>
      )}

      <>
          <div
            className={`timeline-scroll ${focusedEvent ? "is-unfocused" : ""} ${props.centeredMode ? "is-centered" : ""}`}
            style={props.topReservePx ? { paddingTop: props.topReservePx } : undefined}
            ref={scrollRef}
            onScroll={handleScroll}
          >
            <div
              ref={timelineInnerRef}
              className={props.centeredMode ? "timeline-inner-centered" : "timeline-inner-fluid"}
            >
            {props.chatEvents.length === 0 && !isRunning && (
              <div className="neev-card" style={{ padding: 22, marginTop: 18 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 10 }}>
                  <AgentAvatar3D avatarId={props.avatarId} size={46} live3d={false} />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 16 }}>{props.identity.name}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{props.identity.roleTitle}</div>
                  </div>
                </div>
                <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.6 }}>
                  One calm continuous space across your tools, 3D studio, and live browser. Click{" "}
                  <b>{props.identity.name}</b> in the top-left anytime to open the centered Agent OS, drop files directly
                  into chat, or ask to design, browse, and build live beside you.
                </div>
              </div>
            )}

            {(() => {
              let lastDayKey: string | null = null;
              let lastSender: "user" | "agent" | null = null;
              let lastTs = 0;
              const lastAssistantIdx = (() => {
                for (let i = props.chatEvents.length - 1; i >= 0; i -= 1) {
                  if (props.chatEvents[i]?.role === "assistant") return i;
                }
                return -1;
              })();
              const runningAgentTasks = (props.agentTasks ?? []).filter((t) => t.status === "running");

              const visibleChatEvents = props.chatEvents.filter((ev) => {
                if (ev.role === "assistant") {
                  const lines = ev.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                  if (lines.length > 0 && lines.every((l) => /^[\s`*_"'[\](-]*NO_ACTION\b[^\n]{0,80}$/i.test(l))) {
                    return false;
                  }
                }
                return true;
              });
              return visibleChatEvents.map((ev, evIdx) => {
                let dateDivider: React.ReactNode = null;
                const dayKey = getDayKey(ev.createdAt);
                if (dayKey !== lastDayKey) {
                  lastDayKey = dayKey;
                  lastSender = null;
                  dateDivider = (
                    <div className="chat-date-divider" key={`day-${ev.id}`}>
                      <span className="chat-date-pill">{formatDayLabel(ev.createdAt)}</span>
                    </div>
                  );
                }

                const sender: "user" | "agent" | null =
                  ev.role === "user" || ev.role === "steer"
                    ? "user"
                    : ev.role === "assistant"
                      ? "agent"
                      : null;
                const grouped =
                  sender !== null &&
                  sender === lastSender &&
                  ev.createdAt - lastTs < 5 * 60_000;
                lastSender = sender;
                lastTs = ev.createdAt;
                const chapterBanner = dateDivider;

                if (ev.role === "assistant") {
                  const browserHandoff =
                    ev.meta?.browserHandoff && typeof ev.meta.browserHandoff === "object"
                      ? (ev.meta.browserHandoff as ChatBrowserHandoffMeta)
                      : null;
                  if (browserHandoff) {
                    const isActiveHandoff = (props.needsMe ?? []).some(
                      (n) => n.id === browserHandoff.needsMeId && n.status === "open",
                    );
                    return (
                      <React.Fragment key={ev.id}>
                        {chapterBanner}
                        <div data-event-id={ev.id} className={`msg-row is-assistant ${grouped ? "is-grouped" : ""}`}>
                          <div className="msg-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <ChatBrowserHandoffCard
                              handoff={browserHandoff}
                              agentName={props.identity.name || "Kiran"}
                              isActive={isActiveHandoff}
                            />
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  }
                  const chatMemoryInbox =
                    ev.meta?.memoryInbox && typeof ev.meta.memoryInbox === "object"
                      ? (ev.meta.memoryInbox as ChatMemoryInboxPayload)
                      : null;
                  if (chatMemoryInbox) {
                    return (
                      <React.Fragment key={ev.id}>
                        {chapterBanner}
                        <div data-event-id={ev.id} className={`msg-row is-assistant ${grouped ? "is-grouped" : ""}`}>
                          <div className="msg-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <ChatMemoryInboxCard payload={chatMemoryInbox} onReviewed={props.onRefresh} />
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  }
                  const chatPrimitive =
                    ev.meta?.chatPrimitive && typeof ev.meta.chatPrimitive === "object"
                      ? (ev.meta.chatPrimitive as ChatPrimitivePayload)
                      : null;
                  if (chatPrimitive) {
                    return (
                      <React.Fragment key={ev.id}>
                        {chapterBanner}
                        <div data-event-id={ev.id} className={`msg-row is-assistant ${grouped ? "is-grouped" : ""}`}>
                          <div className="msg-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <ChatPrimitiveCard
                              primitive={chatPrimitive}
                              onSendAction={(prompt) => void handleDirectActionPrompt(prompt)}
                            />
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  }
                  const articleId = typeof ev.meta?.articleId === "string" ? ev.meta.articleId : null;
                  if (articleId) {
                    const artTitle = typeof ev.meta?.title === "string" ? ev.meta.title : ev.content;
                    const artCategory = typeof ev.meta?.category === "string" ? ev.meta.category : "Visual Guide";
                    const artMins = typeof ev.meta?.readMinutes === "number" ? ev.meta.readMinutes : 2;
                    const artHighlights = typeof ev.meta?.highlights === "string" ? ev.meta.highlights : "Visual guide · PDF ready";
                    const rawCoverSvg =
                      typeof ev.meta?.coverSvg === "string" && ev.meta.coverSvg.trim().startsWith("<svg")
                        ? ev.meta.coverSvg
                        : null;
                    const coverSvg =
                      rawCoverSvg &&
                      !/<\s*(script|foreignObject|iframe|object|embed)\b/i.test(rawCoverSvg) &&
                      !/\bon[a-z]+\s*=/i.test(rawCoverSvg) &&
                      !/javascript\s*:/i.test(rawCoverSvg)
                        ? rawCoverSvg
                        : null;
                    return (
                      <React.Fragment key={ev.id}>
                        {chapterBanner}
                        <div data-event-id={ev.id} className={`article-chat-wrap ${grouped ? "is-grouped" : ""}`}>
                          <button
                            type="button"
                            className="article-chat-card"
                            onClick={() => props.onOpenArticle?.(articleId)}
                            title={`Open "${artTitle}"`}
                          >
                            <div className="article-chat-thumb" aria-hidden="true">
                              {coverSvg ? (
                                <div className="article-chat-thumb-svg" dangerouslySetInnerHTML={{ __html: coverSvg }} />
                              ) : (
                                <svg viewBox="0 0 120 76" width="100%" height="100%" style={{ display: "block" }}>
                                  <rect x="8" y="26" width="26" height="22" rx="6" fill="var(--bg-surface)" stroke="var(--glass-border-outer)" />
                                  <rect x="46" y="18" width="32" height="38" rx="7" fill="var(--agent-accent-soft)" stroke="var(--agent-accent)" />
                                  <rect x="90" y="12" width="22" height="14" rx="4" fill="var(--emerald-soft)" stroke="var(--pigment-emerald)" />
                                  <rect x="90" y="31" width="22" height="14" rx="4" fill="var(--bg-surface)" stroke="var(--glass-border-outer)" />
                                  <rect x="90" y="50" width="22" height="14" rx="4" fill="var(--bg-surface)" stroke="var(--glass-border-outer)" />
                                  <line x1="34" y1="37" x2="46" y2="37" stroke="var(--agent-accent)" strokeWidth="1.5" />
                                  <line x1="78" y1="28" x2="90" y2="19" stroke="var(--agent-accent)" strokeWidth="1.2" />
                                  <line x1="78" y1="38" x2="90" y2="38" stroke="var(--agent-accent)" strokeWidth="1.2" />
                                  <line x1="78" y1="48" x2="90" y2="57" stroke="var(--agent-accent)" strokeWidth="1.2" />
                                </svg>
                              )}
                            </div>
                            <div className="article-chat-info">
                              <div className="article-chat-meta tabular">
                                <span style={{ fontWeight: 700, color: "var(--agent-accent)" }}>{artCategory}</span>
                                <span>{artMins} min read</span>
                              </div>
                              <div className="article-chat-title">{artTitle}</div>
                              <div className="article-chat-highlights">{artHighlights}</div>
                              <div className="article-chat-foot">
                                <span style={{ fontWeight: 700, color: "var(--agent-accent)" }}>Read article →</span>
                                <span className="tabular" style={{ color: "var(--ink-muted)", fontSize: 10.5 }}>
                                  {formatClock(ev.createdAt)}
                                </span>
                              </div>
                            </div>
                          </button>
                        </div>
                      </React.Fragment>
                    );
                  }
                  const isProgressNote = ev.meta?.taskEvent === "progress";
                  const bgTaskId = typeof ev.meta?.taskId === "string" ? ev.meta.taskId : null;
                  const bgTaskTitle =
                    typeof ev.meta?.taskTitle === "string"
                      ? ev.meta.taskTitle
                      : bgTaskId
                        ? agentTaskMap.get(bgTaskId)?.title ?? null
                        : null;
                  const prevEv = (evIdx > 0 ? props.chatEvents[evIdx - 1] : null) ?? null;
                  const sourceEventId = typeof ev.meta?.sourceEventId === "string" ? ev.meta.sourceEventId : null;
                  const arrivedOutOfTurn =
                    Boolean(bgTaskTitle) &&
                    (ev.meta?.taskEvent === "finished" || ev.meta?.taskEvent === "question") &&
                    prevEv !== null &&
                    prevEv.id !== sourceEventId &&
                    prevEv.meta?.taskId !== bgTaskId;
                  return (
                    <React.Fragment key={ev.id}>
                      {chapterBanner}
                      <AssistantMessageCard
                        ev={ev}
                        grouped={grouped}
                        progressNote={isProgressNote}
                        replyContext={arrivedOutOfTurn ? bgTaskTitle : null}
                        menuOpen={openMenuEventId === ev.id}
                        onToggleMenu={() => setOpenMenuEventId((cur) => (cur === ev.id ? null : ev.id))}
                        onCloseMenu={() => setOpenMenuEventId(null)}
                        onExpandFolio={() => setFocusedEventId(ev.id)}
                        onQuote={handleQuote}
                        onSendAction={(prompt) => void handleDirectActionPrompt(prompt)}
                        onStageTarget={props.onStageTarget}
                        onOpenLocalPath={props.onOpenLocalPath}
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

              // Inline Tool Receipt + real 1-click Undo button (skip redundant write_article receipts since the Article card is right above!)
              if (ev.role === "tool") {
                const tName = typeof ev.meta?.toolName === "string" ? ev.meta.toolName : "";
                if (tName === "write_article" || tName === "update_article" || /^Published article "/.test(ev.content)) {
                  return null;
                }
                const undoId = typeof ev.meta?.undoId === "string" ? ev.meta.undoId : null;
                const alreadyUndone = Boolean(undoId && undoneIds.has(undoId));
                const fileRef =
                  ev.meta?.fileRef && typeof ev.meta.fileRef === "object"
                    ? (ev.meta.fileRef as {
                        rootId: string;
                        relPath: string;
                        name: string;
                        ext?: string;
                        sizeBytes?: number;
                        quickSummary?: string;
                      })
                    : null;

                if (fileRef?.rootId && fileRef?.relPath) {
                  const ext = (fileRef.ext ?? "").toLowerCase();
                  const icon =
                    ext === ".pdf"
                      ? "📕"
                      : ext === ".xlsx" || ext === ".xls" || ext === ".csv" || ext === ".tsv"
                        ? "📊"
                        : ext === ".docx"
                          ? "📝"
                          : ext === ".pptx"
                            ? "📽️"
                            : [".png", ".jpg", ".jpeg", ".webp", ".svg"].includes(ext)
                              ? "🖼️"
                              : [".stl", ".obj", ".step"].includes(ext)
                                ? "🧊"
                                : "📄";
                  const dlUrl = `/api/files/raw?root=${encodeURIComponent(fileRef.rootId)}&path=${encodeURIComponent(fileRef.relPath)}&download=1`;
                  return (
                    <React.Fragment key={ev.id}>
                      {chapterBanner}
                      <div
                        data-event-id={ev.id}
                        className="neev-card-quiet"
                        style={{
                          padding: "8px 12px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          fontSize: 12,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => props.onOpenFile?.(fileRef.rootId, fileRef.relPath)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 9,
                            background: "transparent",
                            border: "none",
                            padding: 0,
                            cursor: "pointer",
                            textAlign: "left",
                            minWidth: 0,
                            flex: 1,
                            color: "inherit",
                          }}
                          title={`Open ${fileRef.rootId}/${fileRef.relPath} in Right Stage`}
                        >
                          <span style={{ fontSize: 18, lineHeight: 1, flexShrink: 0 }}>{icon}</span>
                          <span style={{ minWidth: 0 }}>
                            <span style={{ display: "block", fontWeight: 700, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {fileRef.name}
                            </span>
                            <span className="tabular" style={{ display: "block", fontSize: 10.5, color: "var(--ink-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {fileRef.rootId}/{fileRef.relPath}
                              {fileRef.quickSummary ? ` · ${fileRef.quickSummary}` : ""}
                            </span>
                          </span>
                        </button>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="micro-action-btn"
                            style={{ border: "1px solid var(--border-subtle)", color: "var(--agent-accent)", fontWeight: 600 }}
                            onClick={() => props.onOpenFile?.(fileRef.rootId, fileRef.relPath)}
                          >
                            Open
                          </button>
                          <a
                            href={dlUrl}
                            className="micro-action-btn"
                            style={{ border: "1px solid var(--border-subtle)", textDecoration: "none" }}
                            download
                          >
                            ↓
                          </a>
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
                      </div>
                    </React.Fragment>
                  );
                }

                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <div
                      data-event-id={ev.id}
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

              // Presence-Routed Inline NeedsMe Card (when founder is active, OR moved from Away Desk into Chat!)
              if (ev.role === "needs_me") {
                const nmId = typeof ev.meta?.needsMeId === "string" ? ev.meta.needsMeId : "";
                const liveItem = nmId ? needsMeMap.get(nmId) : undefined;
                if (!liveItem || liveItem.status !== "open") {
                  return (
                    <React.Fragment key={ev.id}>
                      {chapterBanner}
                      <div
                        data-event-id={ev.id}
                        className="chat-approval-card"
                        style={{ padding: "8px 13px", opacity: 0.85 }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12.2, fontWeight: 600, color: "var(--ink-secondary)" }}>
                            ✦ {ev.content}
                          </span>
                          <span className="tabular" style={{ fontSize: 11, color: "var(--pigment-emerald)", fontWeight: 600 }}>
                            ✓ Handled
                          </span>
                        </div>
                      </div>
                    </React.Fragment>
                  );
                }
                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <div data-event-id={ev.id} className="chat-inline-needs-wrap">
                      {ev.meta?.movedFromAway === true && (
                        <div className="chat-moved-away-tag">
                          💬 Moved from While You Were Away
                        </div>
                      )}
                      <NeedsMeCard
                        item={liveItem}
                        agentName={props.identity.name}
                        variant="chat"
                        onResponded={async (summary) => {
                          props.onToast?.(summary);
                          props.onRefresh();
                        }}
                        onReconnectProvider={(rid) => props.onReconnectProvider?.(rid)}
                        onOpenScheduleDraft={(title) => props.onOpenScheduleDraft?.(title)}
                        onOpenRightTarget={(target) => props.onOpenRightTarget?.(target)}
                        onRefresh={props.onRefresh}
                      />
                    </div>
                  </React.Fragment>
                );
              }

              // Human-Readable Inline Approval Card (Action Gate — zero raw JSON by default!)
              if (ev.role === "approval") {
                const aprId = typeof ev.meta?.approvalId === "string" ? ev.meta.approvalId : "";
                const card = approvalMap.get(aprId);
                const status = card?.status ?? "waiting";
                const toolName = card?.toolName ?? String(ev.meta?.toolName ?? "");
                let payloadObj: Record<string, unknown> | null = null;
                if (card?.payloadJson) {
                  try {
                    const parsed = JSON.parse(card.payloadJson) as unknown;
                    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                      payloadObj = parsed as Record<string, unknown>;
                    }
                  } catch {
                    payloadObj = null;
                  }
                }

                const isEmailTool = toolName === "gmail_send" || toolName === "gmail_create_draft";
                const emailTo = typeof payloadObj?.to === "string" ? payloadObj.to : "";
                const emailCc = typeof payloadObj?.cc === "string" ? payloadObj.cc : "";
                const emailSubject = typeof payloadObj?.subject === "string" ? payloadObj.subject : "";
                const emailBody = typeof payloadObj?.body === "string" ? payloadObj.body : "";
                const emailAtts = Array.isArray(payloadObj?.attachments)
                  ? payloadObj.attachments.map((x) => String(x)).filter(Boolean)
                  : [];

                const prettyToolTitle = (() => {
                  if (toolName === "gmail_send") return status === "waiting" ? "✉️ Ready to send email" : status === "approved" ? "✉️ Email sent" : "✉️ Email cancelled";
                  if (toolName === "gmail_create_draft") return status === "waiting" ? "✉️ Ready to save draft" : "✉️ Draft saved";
                  if (toolName === "gmail_archive") return "📥 Archive email";
                  if (toolName === "file_delete" || toolName === "drive_delete") return "🗑️ Delete file";
                  if (toolName.startsWith("github_")) return `🐙 ${toolName.replace(/^github_/, "GitHub ").replace(/_/g, " ")}`;
                  if (toolName.startsWith("calendar_")) return `📅 ${toolName.replace(/^calendar_/, "Calendar ").replace(/_/g, " ")}`;
                  return `🛡️ ${toolName ? toolName.replace(/_/g, " ") : "Action needs your OK"}`;
                })();

                const attIcon = (p: string): string => {
                  const low = p.toLowerCase();
                  if (/\.(jpg|jpeg|png|webp|gif|svg)$/.test(low)) return "🖼";
                  if (/\.(step|stp|stl|fcstd|obj|glb|zip)$/.test(low)) return "📦";
                  if (/\.(csv|xlsx|xls)$/.test(low)) return "📊";
                  if (/\.(pdf|docx|doc|md|txt)$/.test(low)) return "📄";
                  return "📎";
                };
                const baseNameOf = (p: string): string => p.split(/[\\/]/).pop() || p;

                const statusBadge =
                  status === "waiting"
                    ? "Waiting for your OK"
                    : status === "approved"
                      ? "✓ Approved"
                      : status === "declined"
                        ? "✕ Declined"
                        : "Expired";

                const primaryCta =
                  toolName === "gmail_send"
                    ? "Send Email"
                    : toolName === "gmail_create_draft"
                      ? "Save Draft"
                      : toolName === "file_delete" || toolName === "drive_delete"
                        ? "Delete"
                        : "Approve";

                // Compact receipt once decided
                if (status !== "waiting") {
                  return (
                    <React.Fragment key={ev.id}>
                      {chapterBanner}
                      <div
                        data-event-id={ev.id}
                        className="chat-approval-card"
                        style={{ padding: "8px 13px", opacity: 0.86 }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12.2, fontWeight: 600, color: "var(--ink-secondary)" }}>
                            {prettyToolTitle} · {isEmailTool && emailTo ? `${emailTo}${emailSubject ? ` — "${emailSubject}"` : ""}` : ev.content}
                          </span>
                          <span className="tabular" style={{ fontSize: 11, color: status === "approved" ? "var(--pigment-emerald)" : "var(--ink-muted)", fontWeight: 600 }}>
                            {statusBadge}
                          </span>
                        </div>
                      </div>
                    </React.Fragment>
                  );
                }

                const readableEntries =
                  !isEmailTool && payloadObj
                    ? Object.entries(payloadObj)
                        .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
                        .slice(0, 6)
                    : [];

                return (
                  <React.Fragment key={ev.id}>
                    {chapterBanner}
                    <div data-event-id={ev.id} className="chat-approval-card is-waiting">
                      <div className="chat-approval-head">
                        <span style={{ fontWeight: 700, fontSize: 12.5, color: "var(--pigment-vermilion, var(--agent-accent))" }}>
                          {prettyToolTitle}
                        </span>
                        <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                          {statusBadge}
                        </span>
                      </div>

                      {isEmailTool && (emailTo || emailSubject || emailBody) ? (
                        <>
                          <div className="chat-approval-meta">
                            {emailTo && (
                              <div className="chat-approval-meta-row">
                                <span className="chat-approval-meta-k">To</span>
                                <strong style={{ wordBreak: "break-word" }}>{emailTo}</strong>
                              </div>
                            )}
                            {emailCc && (
                              <div className="chat-approval-meta-row">
                                <span className="chat-approval-meta-k">Cc</span>
                                <span>{emailCc}</span>
                              </div>
                            )}
                            {emailSubject && (
                              <div className="chat-approval-meta-row">
                                <span className="chat-approval-meta-k">Subject</span>
                                <span>{emailSubject}</span>
                              </div>
                            )}
                          </div>
                          {emailBody && <div className="chat-approval-body">{emailBody}</div>}
                          {emailAtts.length > 0 && (
                            <div className="chat-approval-atts">
                              {emailAtts.map((att, idx) => (
                                <span key={`${att}-${idx}`} className="chat-approval-att-pill" title={att}>
                                  <span>{attIcon(att)}</span>
                                  <span>{baseNameOf(att)}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <div style={{ padding: "10px 14px", fontSize: 12.6, fontWeight: 600 }}>{ev.content}</div>
                          {readableEntries.length > 0 && (
                            <div className="chat-approval-meta" style={{ borderTop: "1px solid var(--border-subtle)", borderBottom: "none" }}>
                              {readableEntries.map(([k, v]) => (
                                <div key={k} className="chat-approval-meta-row">
                                  <span className="chat-approval-meta-k" style={{ width: 84, textTransform: "capitalize" }}>
                                    {k.replace(/([A-Z])/g, " $1").replace(/_/g, " ")}
                                  </span>
                                  <span style={{ wordBreak: "break-word", whiteSpace: "pre-wrap" }}>
                                    {typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                                      ? String(v).slice(0, 260)
                                      : Array.isArray(v)
                                        ? v.map(String).join(", ").slice(0, 260)
                                        : JSON.stringify(v).slice(0, 200)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}

                      {card && (
                        <div className="chat-approval-foot">
                          <details style={{ fontSize: 11, color: "var(--ink-muted)", cursor: "pointer" }}>
                            <summary style={{ userSelect: "none" }}>Details</summary>
                            {card.payloadJson && (
                              <pre className="raw-drawer" style={{ marginTop: 6, maxHeight: 140, maxWidth: 420 }}>
                                {card.payloadJson}
                              </pre>
                            )}
                          </details>
                          <div style={{ display: "flex", gap: 7 }}>
                            <button
                              type="button"
                              className="neev-btn neev-btn-ghost"
                              style={{ padding: "5px 11px", fontSize: 12 }}
                              onClick={async () => {
                                await api.decideApproval(card.id, false);
                                props.onRefresh();
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="neev-btn neev-btn-accent"
                              style={{ padding: "5px 13px", fontSize: 12 }}
                              onClick={async () => {
                                await api.decideApproval(card.id, true);
                                props.onRefresh();
                              }}
                            >
                              {primaryCta}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </React.Fragment>
                );
              }

              // Backend AgentTask status rows stay out of the human chat stream (visible in Agent OS → Now).
              if (ev.role === "job" && typeof ev.meta?.taskId === "string") {
                return null;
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
                      data-event-id={ev.id}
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
                  <div key={ev.id} data-event-id={ev.id} className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", textAlign: "center" }}>
                    — {ev.content} —
                  </div>
                );
              }

              const routeMeta = ev.meta?.route as TaskRouteDecision | undefined;
              const routedTaskId =
                routeMeta?.kind === "route_to_task" && typeof (routeMeta.taskId ?? ev.meta?.taskId) === "string"
                  ? (routeMeta.taskId ?? (ev.meta?.taskId as string))
                  : null;
              const routedTask = routedTaskId ? agentTaskMap.get(routedTaskId) : undefined;

              const tick: TickState =
                evIdx < lastAssistantIdx || Boolean(ev.meta?.route) || runningAgentTasks.length > 0
                  ? "read"
                  : isRunning && evIdx === props.chatEvents.length - 1 && (props.activeTurn?.queuedMessages ?? 0) > 0
                    ? "sent"
                    : "delivered";

              const voiceMeta = ev.meta?.voice as VoiceClipMeta | undefined;

              return (
                <React.Fragment key={ev.id}>
                  {chapterBanner}
                  {voiceMeta?.id ? (
                    <VoiceMessageBubble
                      ev={ev}
                      voice={voiceMeta}
                      grouped={grouped}
                      tick={tick}
                      voiceStatus={props.voiceStatus}
                      onRefresh={props.onRefresh}
                    />
                  ) : (
                    <UserMessageCard ev={ev} grouped={grouped} tick={tick} onExpandFolio={() => setFocusedEventId(ev.id)} />
                  )}
                  {routedTaskId && (
                    <div className="route-chip-row">
                      <span className="route-chip">
                        ↳ for &ldquo;{routedTask?.title || "ongoing work"}&rdquo;
                      </span>
                      <button
                        type="button"
                        className="micro-action-btn"
                        style={{ border: "1px solid var(--border-subtle)", padding: "2px 8px", borderRadius: 999, fontSize: 11 }}
                        disabled={reroutingEventId === ev.id}
                        onClick={async () => {
                          setReroutingEventId(ev.id);
                          try {
                            await api.rerouteAgentTask(routedTaskId, ev.id);
                            props.onRefresh();
                          } finally {
                            setReroutingEventId(null);
                          }
                        }}
                      >
                        {reroutingEventId === ev.id ? "Splitting…" : "Separate request"}
                      </button>
                    </div>
                  )}
                </React.Fragment>
              );
            });
            })()}

            {/* Quiet typing / working presence line replaces the giant request-response streaming box */}
            {(() => {
              const runningTasks = (props.agentTasks ?? []).filter((t) => t.status === "running");
              let label: string | null = null;
              if (isRunning && props.activeTurn) {
                label =
                  (props.activeTurn.queuedMessages ?? 0) > 0
                    ? `${props.identity.name} is reading your messages…`
                    : `${props.identity.name} is typing…`;
              } else if (runningTasks.length === 1) {
                const t = runningTasks[0]!;
                label = `${props.identity.name} is working on "${t.title}"…`;
              } else if (runningTasks.length > 1) {
                label = `${props.identity.name} is working on ${runningTasks.length} tasks…`;
              }
              if (!label) return null;
              return (
                <div className="chat-presence-strip">
                  <span className="chat-typing-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>{label}</span>
                  {isRunning && (
                    <button
                      type="button"
                      className="chat-presence-stop"
                      onClick={() => void api.abortChat()}
                    >
                      Stop
                    </button>
                  )}
                </div>
              );
            })()}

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
          </div>

          {userScrolledUp && !focusedEvent && (
            <button type="button" className="jump-latest-pill" onClick={jumpToLatest}>
              {isRunning ? "↓ Live response" : "↓ Jump to latest"}
            </button>
          )}

          {/* PURE FLOATING PILL AGENT COMPOSER */}
          <form
            className={`composer-dock ${focusedEvent ? "is-unfocused" : ""} ${props.centeredMode ? "is-centered" : ""}`}
            onSubmit={handleSubmit}
          >
            <div className={`composer-wrap ${props.centeredMode ? "composer-inner-centered" : "composer-inner-fluid"}`}>
              {errorMsg && (
                <div className="composer-error-banner">{errorMsg}</div>
              )}

              {dragOverComposer && (
                <div className="composer-drop-hint">
                  📥 Drop file to upload into <b>inbox/</b> &amp; attach to {props.identity.name}
                </div>
              )}

              {uploadingDrop && (
                <div className="composer-drop-hint is-uploading tabular">
                  Uploading dropped file to Neev Drive (inbox/)…
                </div>
              )}

              {(offRecord || targetTask || hasAttachments) && (
                <div className="composer-float-chips" role="list" aria-label="Active message context">
                  {offRecord && (
                    <span role="listitem" className="composer-float-chip is-accent">
                      <span>◌ Off-record</span>
                      <button
                        type="button"
                        onClick={() => setOffRecord(false)}
                        aria-label="Turn off Off-record"
                      >
                        ×
                      </button>
                    </span>
                  )}

                  {targetTask && (
                    <span
                      role="listitem"
                      className="composer-float-chip is-accent"
                      title={`Reply about "${targetTask.title}"`}
                    >
                      <span>
                        ↳{" "}
                        {targetTask.title.length > 32 ? `${targetTask.title.slice(0, 31)}…` : targetTask.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => setTargetTask(null)}
                        aria-label="Clear target context"
                      >
                        ×
                      </button>
                    </span>
                  )}

                  {feedbackChips.map((chip) => {
                    const kindLabel = formatChipKindLabel(chip);
                    const shortLabel =
                      chip.label && chip.label.toLowerCase() !== kindLabel.toLowerCase()
                        ? chip.label.length > 24
                          ? `${chip.label.slice(0, 23)}…`
                          : chip.label
                        : "";
                    const tooltip = [
                      `${kindLabel}${chip.label ? `: ${chip.label}` : ""}`,
                      chip.note ? `Note: ${chip.note}` : "",
                      chip.selector ? `Selector: ${chip.selector}` : "",
                      chip.filePath ? `File: ${chip.filePath}` : "",
                      chip.rangeLabel ? `Range: ${chip.rangeLabel}` : "",
                    ]
                      .filter(Boolean)
                      .join("\n");
                    return (
                      <span
                        key={chip.id}
                        role="listitem"
                        className={`composer-float-chip kind-${chip.kind}`}
                        title={tooltip}
                      >
                        <span>
                          {kindLabel}
                          {shortLabel ? ` · ${shortLabel}` : ""}
                        </span>
                        <button
                          type="button"
                          onClick={() => props.onRemoveFeedbackChip?.(chip.id)}
                          aria-label={`Remove ${kindLabel}`}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}

                  {attachedFiles.map((file) => (
                    <span
                      key={`${file.rootId}:${file.relPath}`}
                      role="listitem"
                      className="composer-float-chip"
                      title={`${file.rootId}/${file.relPath}`}
                    >
                      <span>
                        📎 {file.name}
                        {file.quickSummary ? (
                          <span style={{ opacity: 0.68, marginLeft: 5, fontSize: 10.5 }}>· {file.quickSummary}</span>
                        ) : null}
                      </span>
                      <button
                        type="button"
                        onClick={() => props.onRemoveAttachedFile?.(file.relPath)}
                        aria-label={`Remove ${file.name}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}

                  {feedbackChips.length + attachedFiles.length > 1 && (
                    <button
                      type="button"
                      className="composer-float-clear"
                      onClick={clearAllAttachments}
                      title="Clear all attached chips and files"
                    >
                      Clear all
                    </button>
                  )}
                </div>
              )}

              {composerPop === "plus" && (
                <div
                  className="composer-popover"
                  role="menu"
                  aria-label="Composer actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-pop-item"
                    disabled={!props.onDropUploadFile}
                    onClick={() => {
                      setComposerPop(null);
                      fileInputRef.current?.click();
                    }}
                  >
                    <span>📎 Attach file or image</span>
                    <span className="composer-pop-hint">Drop</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-pop-item"
                    onClick={() => {
                      setComposerPop(null);
                      setInput("Write a visual article about ");
                      textareaRef.current?.focus();
                    }}
                  >
                    <span>📄 Ask for visual article</span>
                    <span className="composer-pop-hint">/article</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-pop-item"
                    onClick={() => {
                      setComposerPop(null);
                      setInput("Every weekday at 8:30, ");
                      textareaRef.current?.focus();
                    }}
                  >
                    <span>⏰ Set a schedule</span>
                    <span className="composer-pop-hint">/schedule</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-pop-item"
                    onClick={() => {
                      setOffRecord((v) => !v);
                      setComposerPop(null);
                      textareaRef.current?.focus();
                    }}
                  >
                    <span>◌ {offRecord ? "Turn off Off-record" : "Off-record message"}</span>
                    <span className="composer-pop-hint">{offRecord ? "On" : "Private"}</span>
                  </button>
                  {hasOffRecordEvents && (
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-pop-item is-danger"
                      onClick={async () => {
                        setComposerPop(null);
                        await api.clearOffRecord();
                        props.onRefresh();
                      }}
                    >
                      <span>🧹 Purge off-record</span>
                      <span className="composer-pop-hint">Clear</span>
                    </button>
                  )}
                  <div className="composer-pop-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-pop-item"
                    onClick={() => {
                      setComposerPop(null);
                      props.onOpenBrain?.();
                    }}
                  >
                    <span className="composer-pop-brain">
                      🧠 Brain: {props.config.activeRunner} · {activeModelLabel}
                    </span>
                    <span className="composer-pop-accent">Change</span>
                  </button>
                </div>
              )}

              {composerPop === "slash" && (
                <div
                  className="composer-popover is-wide"
                  role="listbox"
                  aria-label="Slash commands"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="composer-pop-label">Commands</div>
                  {filteredSlash.length > 0 ? (
                    filteredSlash.map((item) => (
                      <button
                        key={item.cmd}
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="composer-pop-item"
                        onClick={() => {
                          setInput(item.insert);
                          setComposerPop(null);
                          textareaRef.current?.focus();
                        }}
                      >
                        <span>
                          {item.icon} <strong>{item.cmd}</strong> — {item.desc}
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="composer-pop-empty">No matching command</div>
                  )}
                </div>
              )}

              {composerPop === "hash" && (
                <div
                  className="composer-popover is-wide"
                  role="listbox"
                  aria-label="Send to active task"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="composer-pop-label">Follow up on ongoing work</div>
                  {filteredTasks.length > 0 ? (
                    filteredTasks.map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        role="option"
                        aria-selected={targetTask?.id === task.id}
                        className="composer-pop-item"
                        onClick={() => {
                          setTargetTask(task);
                          setInput("");
                          setComposerPop(null);
                          textareaRef.current?.focus();
                        }}
                      >
                        <span className="composer-pop-task-title">
                          {task.title}
                        </span>
                        <span className="composer-pop-accent">
                          {task.status === "waiting_on_you"
                            ? "Needs you"
                            : task.status === "queued"
                              ? "Up next"
                              : "In progress"}
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="composer-pop-empty">Nothing running in the background</div>
                  )}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: "none" }}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (files.length > 0) void handleDroppedFiles(files);
                }}
              />

              <div className={`composer-pill ${offRecord ? "is-off-record" : ""} ${dragOverComposer ? "is-drag-over" : ""} ${isListening ? "is-recording" : ""}`}>
                {isListening ? (
                  <button
                    type="button"
                    className="composer-plus-btn is-cancel-rec"
                    title="Discard voice note"
                    aria-label="Discard voice note"
                    onClick={cancelVoiceRecording}
                  >
                    ✕
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`composer-plus-btn ${composerPop === "plus" ? "is-open" : ""}`}
                    title="Attach, article, schedule, or brain"
                    aria-label="More composer actions"
                    aria-expanded={composerPop === "plus"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setComposerPop((p) => (p === "plus" ? null : "plus"));
                    }}
                  >
                    +
                  </button>
                )}

                {isListening ? (
                  <div className="composer-listening-row">
                    <span className="composer-rec-dot" aria-hidden="true" />
                    <span className="composer-rec-timer tabular">{formatRecordTimer(recordElapsedMs)}</span>
                    <div className="composer-live-wave" aria-hidden="true">
                      {liveWaveBars.map((amp, i) => (
                        <span key={i} style={{ height: `${Math.round(amp * 22)}px` }} />
                      ))}
                    </div>
                  </div>
                ) : (
                  <textarea
                    ref={textareaRef}
                    className="composer-pill-input"
                    rows={1}
                    placeholder={
                      sendingVoice
                        ? "Sending voice note…"
                        : offRecord
                          ? "◌ Off-record message (not saved)…"
                          : targetTask
                            ? `Follow up on "${targetTask.title.length > 26 ? `${targetTask.title.slice(0, 25)}…` : targetTask.title}"…`
                            : `Message ${props.identity.name}…`
                    }
                    value={input}
                    onChange={(e) => handleComposerInputChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSubmit();
                      }
                    }}
                  />
                )}

                {isListening ? (
                  <button
                    type="button"
                    className="composer-action-btn is-send"
                    onClick={sendVoiceRecording}
                    title="Send voice note"
                    aria-label="Send voice note"
                  >
                    ↑
                  </button>
                ) : hasDraft ? (
                  <button
                    type="submit"
                    className="composer-action-btn is-send"
                    title="Send (Enter)"
                    aria-label="Send message"
                  >
                    ↑
                  </button>
                ) : (
                  <button
                    type="button"
                    className="composer-action-btn is-mic"
                    disabled={!canRecordAudio || sendingVoice}
                    onClick={() => void startVoiceRecording()}
                    title={
                      canRecordAudio ? "Record voice note" : "Audio recording unavailable in this browser"
                    }
                    aria-label="Record voice note"
                  >
                    🎙
                  </button>
                )}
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
                      <AgentAvatar3D avatarId={props.avatarId} size={24} live3d={false} />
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
                    <MarkdownView
                      content={focusedEvent.content}
                      onOpenLocalPath={(pathOrUrl, label) => {
                        setFocusedEventId(null);
                        props.onOpenLocalPath?.(pathOrUrl, label);
                      }}
                    />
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
    </div>
  );
}
