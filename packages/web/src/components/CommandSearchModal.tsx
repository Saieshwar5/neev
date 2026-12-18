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
              <div className="cmd-search-label">Conversations</div>
              <button
                type="button"
                className={`cmd-search-row ${props.selectedTopicId === null ? "is-active" : ""}`}
                onClick={() => {
                  props.onSelectTopic(null);
                  props.onClose();
                }}
              >
                <span style={{ fontWeight: 600 }}>∞ Full timeline</span>
                <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  All messages
                </span>
              </button>
              {props.topics.slice(0, 12).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`cmd-search-row ${props.selectedTopicId === t.id ? "is-active" : ""}`}
                  onClick={() => {
                    props.onSelectTopic(t.id);
                    props.onClose();
                  }}
                >
                  <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {t.title}
                  </span>
                  <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", flexShrink: 0 }}>
                    {t.eventCount} msgs
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
