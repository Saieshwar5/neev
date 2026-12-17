import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

function CodeBlock(props: { className?: string; children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const langMatch = /language-([\w+-]+)/.exec(props.className ?? "");
  const lang = langMatch?.[1] ?? "text";
  const raw = String(props.children ?? "").replace(/\n$/, "");

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard blocked
    }
  }

  return (
    <div className="md-code-block">
      <div className="md-code-bar">
        <span className="tabular">{lang}</span>
        <button type="button" className="md-copy-btn" onClick={copyCode}>
          {copied ? "Copied ✓" : "Copy"}
        </button>
      </div>
      <pre className="md-pre">
        <code>{raw}</code>
      </pre>
    </div>
  );
}

/** Ensure GFM pipe tables separated from preceding list/paragraph lines without a blank line still render cleanly. */
function normalizeMarkdown(src: string): string {
  const lines = src.split("\n");
  const out: string[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) inFence = !inFence;
    const next = lines[i + 1] ?? "";
    const looksTableHeader =
      !inFence &&
      /^\s*\|.+\|\s*$/.test(line) &&
      /^\s*\|[\s:-]+\|[\s|:-]*$/.test(next);
    const prev = out[out.length - 1] ?? "";
    if (looksTableHeader && prev.trim() !== "" && !/^\s*\|.+\|\s*$/.test(prev)) {
      out.push("");
    }
    out.push(line);
  }
  return out.join("\n");
}

export const MarkdownView = React.memo(function MarkdownView(props: { content: string }) {
  const normalized = normalizeMarkdown(props.content);
  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, ...rest }) => {
            const text = String(children ?? "");
            const isBlock = Boolean(className) || text.includes("\n");
            if (isBlock) {
              return <CodeBlock className={className}>{children}</CodeBlock>;
            }
            return (
              <code className="md-inline-code" {...rest}>
                {children}
              </code>
            );
          },
          table: ({ children }) => (
            <div className="md-table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
});
