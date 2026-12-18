import React, { useEffect, useRef, useState } from "react";
import type { AgentArticle } from "@neev/core";
import { api } from "../api.ts";

interface Props {
  article: AgentArticle | null;
  agentName: string;
  theme: "limestone" | "basalt";
  onDiscuss: (article: AgentArticle) => void;
  onClose: () => void;
}

export function ArticleReaderModal(props: Props) {
  const [mounted, setMounted] = useState(Boolean(props.article));
  const [shown, setShown] = useState(false);
  const [activeArticle, setActiveArticle] = useState<AgentArticle | null>(props.article);
  const [progress, setProgress] = useState(0);
  const [copied, setCopied] = useState(false);
  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("neev:articleFontSize"));
      return Number.isFinite(v) && v >= 13 && v <= 21 ? v : 15.5;
    } catch {
      return 15.5;
    }
  });
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (props.article) {
      setActiveArticle(props.article);
      setProgress(0);
      setMounted(true);
      let r2 = 0;
      const r1 = requestAnimationFrame(() => {
        r2 = requestAnimationFrame(() => setShown(true));
      });
      return () => {
        cancelAnimationFrame(r1);
        cancelAnimationFrame(r2);
      };
    }
    setShown(false);
    const t = window.setTimeout(() => {
      setMounted(false);
      setActiveArticle(null);
    }, 390);
    return () => window.clearTimeout(t);
  }, [props.article]);

  // Listen to scroll progress and plain-text copy replies from the sandboxed iframe
  useEffect(() => {
    if (!mounted) return;
    const onMsg = (e: MessageEvent) => {
      if (!e.data || typeof e.data !== "object") return;
      if (e.data.type === "neev-article-progress" && typeof e.data.pct === "number") {
        setProgress(Math.max(0, Math.min(100, e.data.pct)));
      } else if (e.data.type === "neev-article-text" && typeof e.data.text === "string") {
        navigator.clipboard?.writeText(e.data.text).catch(() => {});
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [mounted]);

  // Live theme sync
  useEffect(() => {
    if (!mounted || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage({ type: "neev-article-theme", theme: props.theme }, "*");
  }, [mounted, props.theme]);

  // Live font-size sync
  useEffect(() => {
    try {
      localStorage.setItem("neev:articleFontSize", String(fontSize));
    } catch {
      // ignore
    }
    if (!mounted || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage({ type: "neev-article-font", size: fontSize }, "*");
  }, [mounted, fontSize]);

  if (!mounted || !activeArticle) return null;

  const src = api.articleRenderUrl(activeArticle.id, props.theme, false);
  const downloadHref = api.articleRenderUrl(activeArticle.id, props.theme, true);

  return (
    <div
      className={`article-reader-layer ${shown ? "is-open" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={activeArticle.title}
    >
      <div className="article-reader-scrim" onClick={props.onClose} />
      <div className="article-reader-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="article-progress-track">
          <div className="article-progress-fill" style={{ width: `${progress}%` }} />
        </div>

        <div className="article-reader-toolbar">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className="neev-badge" style={{ color: "var(--agent-accent)", fontWeight: 700, flexShrink: 0 }}>
              {activeArticle.category || "Visual Guide"}
            </span>
            <span
              className="tabular"
              style={{
                fontSize: 12,
                color: "var(--ink-muted)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              Written by {props.agentName} · {activeArticle.readMinutes} min read
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", flexShrink: 0 }}>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 8px", fontSize: 11.5 }}
              onClick={() => setFontSize((s) => Math.max(13, s - 1))}
              title="Smaller text"
            >
              A−
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 8px", fontSize: 11.5 }}
              onClick={() => setFontSize((s) => Math.min(21, s + 1))}
              title="Larger text"
            >
              A+
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 10px", fontSize: 11.5 }}
              onClick={() => iframeRef.current?.contentWindow?.postMessage({ type: "neev-article-copy" }, "*")}
            >
              {copied ? "Copied ✓" : "Copy"}
            </button>
            <a
              href={downloadHref}
              className="neev-btn"
              style={{ padding: "4px 10px", fontSize: 11.5, textDecoration: "none", display: "inline-flex", alignItems: "center" }}
            >
              Download HTML
            </a>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "4px 11px", fontSize: 11.5 }}
              onClick={() => iframeRef.current?.contentWindow?.postMessage({ type: "neev-article-print" }, "*")}
              title="Print or save as PDF"
            >
              Save PDF
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 10px", fontSize: 11.5 }}
              onClick={() => props.onDiscuss(activeArticle)}
            >
              Discuss
            </button>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={props.onClose}
              aria-label="Close article"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="article-reader-frame-wrap">
          <iframe
            ref={iframeRef}
            key={activeArticle.id}
            src={src}
            title={activeArticle.title}
            scrolling="yes"
            sandbox="allow-scripts allow-modals allow-same-origin"
            className="article-reader-frame"
            onLoad={() => {
              iframeRef.current?.contentWindow?.postMessage({ type: "neev-article-font", size: fontSize }, "*");
              iframeRef.current?.contentWindow?.postMessage({ type: "neev-article-theme", theme: props.theme }, "*");
            }}
          />
        </div>
      </div>
    </div>
  );
}
