import React, { useEffect, useState } from "react";
import type { AgentArticle, AgentTask, TimelineEvent, TopicChapter } from "@neev/core";
import { api } from "../api.ts";

interface Props {
  open: boolean;
  topics: TopicChapter[];
  agentTasks: AgentTask[];
  articles: AgentArticle[];
  selectedTopicId: string | null;
  onSelectTopic: (topicId: string | null) => void;
  onOpenArticle: (articleId: string) => void;
  onNewChat: () => void;
  onOpenNow: () => void;
  onClose: () => void;
}

export function CommandSearchModal(props: Props) {
  const [query, setQuery] = useState("");
  const [dateFilter, setDateFilter] = useState<"all" | "today" | "week" | "month">("all");
  const [organizing, setOrganizing] = useState(false);
  const [organizeNote, setOrganizeNote] = useState<string | null>(null);
  const [results, setResults] = useState<TimelineEvent[]>([]);

  useEffect(() => {
    if (!props.open) {
      setQuery("");
      setResults([]);
      return;
    }
    if (!query.trim()) {
      setResults([]);
      return;
    }
    const t = window.setTimeout(() => {
      void api.search(query.trim()).then((r) => setResults(r.results)).catch(() => {});
    }, 140);
    return () => window.clearTimeout(t);
  }, [props.open, query]);

  if (!props.open) return null;

  const qLower = query.trim().toLowerCase();
  const now = Date.now();
  const sinceMs =
    dateFilter === "today"
      ? now - 24 * 60 * 60_000
      : dateFilter === "week"
        ? now - 7 * 24 * 60 * 60_000
        : dateFilter === "month"
          ? now - 30 * 24 * 60 * 60_000
          : 0;
  const matchingTopics = props.topics.filter((t) => {
    if (sinceMs > 0 && t.lastEventAt < sinceMs) return false;
    if (!qLower) return true;
    return (
      t.title.toLowerCase().includes(qLower) ||
      (t.summary ?? "").toLowerCase().includes(qLower) ||
      (t.kind ?? "").toLowerCase().includes(qLower)
    );
  });
  const matchingArticles = qLower
    ? props.articles.filter(
        (a) =>
          a.title.toLowerCase().includes(qLower) ||
          a.subtitle.toLowerCase().includes(qLower) ||
          a.category.toLowerCase().includes(qLower),
      )
    : props.articles.slice(0, 4);
  const matchingTasks = qLower
    ? props.agentTasks.filter(
        (t) =>
          t.title.toLowerCase().includes(qLower) ||
          `#${t.number}`.includes(qLower) ||
          t.prompt.toLowerCase().includes(qLower),
      )
    : props.agentTasks.slice(0, 4);

  return (
    <div className="cmd-search-layer" role="dialog" aria-modal="true" aria-label="Search conversations and tasks">
      <div className="agent-os-scrim" style={{ opacity: 1 }} onClick={props.onClose} />
      <div className="cmd-search-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-search-head">
          <span style={{ opacity: 0.6 }}>🔍</span>
          <input
            autoFocus
            className="cmd-search-input"
            placeholder="Search past conversations, tasks, or decisions…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") props.onClose();
            }}
          />
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            style={{ padding: "4px 10px", fontSize: 11.5 }}
            onClick={() => {
              props.onNewChat();
              props.onClose();
            }}
          >
            + New chat
          </button>
          <button
            type="button"
            className="micro-action-btn tabular"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 7px" }}
            onClick={props.onClose}
          >
            Esc
          </button>
        </div>

        <div className="cmd-search-body">
          {matchingArticles.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="cmd-search-label">Articles</div>
              {matchingArticles.slice(0, 5).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="cmd-search-row"
                  onClick={() => {
                    props.onOpenArticle(a.id);
                    props.onClose();
                  }}
                >
                  <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    📄 {a.title}
                  </span>
                  <span className="neev-badge tabular" style={{ flexShrink: 0 }}>
                    {a.readMinutes} min
                  </span>
                </button>
              ))}
            </div>
          )}
          {matchingTasks.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="cmd-search-label">Tasks</div>
              {matchingTasks.slice(0, 5).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="cmd-search-row"
                  onClick={() => {
                    props.onOpenNow();
                    props.onClose();
                  }}
                >
                  <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    #{t.number} · {t.title}
                  </span>
                  <span className="neev-badge tabular" style={{ flexShrink: 0 }}>
                    {t.status}
                  </span>
                </button>
              ))}
            </div>
          )}

          {query.trim() ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="cmd-search-label">Messages ({results.length})</div>
              {results.slice(0, 12).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="cmd-search-row"
                  style={{ flexDirection: "column", alignItems: "flex-start", gap: 2 }}
                  onClick={() => {
                    props.onSelectTopic(r.topicId ?? null);
                    props.onClose();
                  }}
                >
                  <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                    {r.role} · {new Date(r.createdAt).toLocaleString()}
                  </div>
                  <div style={{ fontSize: 12.5, textAlign: "left", color: "var(--ink-primary)" }}>
                    {r.content.slice(0, 180)}
                  </div>
                </button>
              ))}
              {results.length === 0 && (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)", padding: "8px 4px" }}>
                  No messages matching &ldquo;{query}&rdquo;.
                </div>
              )}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <div className="cmd-search-label" style={{ margin: 0 }}>
                  Topics ({matchingTopics.length} / 500)
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "today", label: "Today" },
                      { id: "week", label: "7d" },
                      { id: "month", label: "30d" },
                    ] as const
                  ).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={`os-mem-pill ${dateFilter === d.id ? "is-active" : ""}`}
                      onClick={() => setDateFilter(d.id)}
                    >
                      {d.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="micro-action-btn"
                    style={{ fontSize: 11, color: "var(--agent-accent)", fontWeight: 600 }}
                    disabled={organizing}
                    onClick={async () => {
                      setOrganizing(true);
                      setOrganizeNote(null);
                      try {
                        const res = await api.organizeTopics();
                        setOrganizeNote(res.summary.notes);
                        props.onSelectTopic(props.selectedTopicId);
                      } finally {
                        setOrganizing(false);
                      }
                    }}
                  >
                    {organizing ? "Sorting…" : "Organize now"}
                  </button>
                </div>
              </div>
              {organizeNote && (
                <div style={{ fontSize: 11.5, color: "var(--pigment-emerald)", padding: "2px 4px" }}>
                  ✓ {organizeNote}
                </div>
              )}
              <button
                type="button"
                className={`cmd-search-row ${props.selectedTopicId === null ? "is-active" : ""}`}
                onClick={() => {
                  props.onSelectTopic(null);
                  props.onClose();
                }}
              >
                <span style={{ fontWeight: 600 }}>∞ Full chronological timeline</span>
                <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  All messages
                </span>
              </button>
              {matchingTopics.slice(0, 24).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`cmd-search-row ${props.selectedTopicId === t.id ? "is-active" : ""}`}
                  style={{ flexDirection: "column", alignItems: "stretch", gap: 3 }}
                  onClick={() => {
                    props.onSelectTopic(t.id);
                    props.onClose();
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      {t.kind && t.kind !== "topic" && (
                        <span className={`os-mem-cat is-${t.kind}`}>{t.kind}</span>
                      )}
                      <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {t.title}
                      </span>
                    </span>
                    <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", flexShrink: 0 }}>
                      {t.eventCount} msgs · {new Date(t.lastEventAt).toLocaleDateString()}
                    </span>
                  </div>
                  {t.summary && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-muted)",
                        textAlign: "left",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {t.summary}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
