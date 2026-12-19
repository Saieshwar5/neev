import React, { createContext, useContext, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const InsideFilePillContext = createContext(false);

const VIEWABLE_FILE_EXT_RE =
  /\.(csv|tsv|xlsx|xls|ods|pdf|docx|doc|pptx|ppt|rtf|md|markdown|txt|log|json|jsonl|ya?ml|toml|xml|png|jpe?g|webp|gif|svg|bmp|avif|stl|obj|step|stp|glb|gltf|fcstd|html|htm|py|ts|tsx|js|jsx|mjs|cjs|css|sql|sh|go|rs|c|cpp|h|java)$/i;

const INLINE_CODE_AUTO_EXT_RE =
  /\.(csv|tsv|xlsx|xls|pdf|docx|doc|pptx|ppt|md|markdown|png|jpe?g|webp|svg|stl|obj|step|stp|glb|html)$/i;

const EXPLICIT_PATH_PREFIX_RE = /^(?:workspace|files|docs|inbox|products|media|downloads|articles)\/|^~\/|^\/(?:home|Users|mnt|Volumes)\//i;

const SHELL_COMMAND_PREFIX_RE = /^(?:cd|ls|cat|rm|cp|mv|mkdir|grep|rg|find|curl|wget|node|npm|pnpm|python3?|bash|sh|git|neev-)\b/i;

/**
 * Custom URL sanitizer for react-markdown v10:
 * Preserves `file://`, `/view/`, `/app/`, `/files/`, and relative document paths
 * (which react-markdown's defaultUrlTransform silently wipes to `""`), while
 * blocking dangerous schemes like `javascript:` or `vbscript:`.
 */
function neevUrlTransform(url: string): string {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return "";
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "file") {
      return trimmed;
    }
    return "";
  }
  return trimmed;
}

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function stripQueryAndHash(raw: string): string {
  return raw.split("#")[0]!.split("?")[0]!;
}

function fileIconForPath(pathOrName: string): string {
  const clean = stripQueryAndHash(pathOrName).toLowerCase();
  if (clean.includes("/app/") || /\.(html|htm)$/.test(clean)) return "✨";
  if (/\.(csv|tsv|xlsx|xls|ods)$/.test(clean)) return "📊";
  if (/\.pdf$/.test(clean)) return "📕";
  if (/\.(png|jpe?g|webp|gif|svg|bmp|avif)$/.test(clean)) return "🖼️";
  if (/\.(stl|obj|step|stp|glb|gltf|fcstd)$/.test(clean)) return "🧊";
  if (/\.(md|markdown|docx|doc|pptx|ppt|rtf|txt)$/.test(clean)) return "📝";
  return "📄";
}

function detectLocalLinkTarget(href: string | undefined, labelText: string): string | null {
  const h = (href ?? "").trim();
  const label = labelText.trim();

  if (!h) {
    return detectInlineCodeFileRef(label);
  }
  if (/^file:\/\//i.test(h)) return h;
  if (/^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/(?:view|app|files|api\/files\/raw)(?:\/|\?|$)/i.test(h)) {
    return h;
  }
  if (
    typeof window !== "undefined" &&
    window.location.origin.startsWith("http") &&
    (h.startsWith(`${window.location.origin}/view/`) ||
      h.startsWith(`${window.location.origin}/app/`) ||
      h.startsWith(`${window.location.origin}/api/files/raw`))
  ) {
    return h;
  }
  // Keep real external web/mailto URLs untouched
  if (/^(?:https?:|mailto:)/i.test(h)) return null;

  // Unix absolute / home / explicit relative paths
  if (h.startsWith("/") || h.startsWith("~/") || h.startsWith("./")) return h;

  // Relative document or asset path (e.g. `docs/bengaluru-ai-jobs.csv` or `resume.pdf`)
  const clean = stripQueryAndHash(h);
  if (VIEWABLE_FILE_EXT_RE.test(clean)) return h;

  return null;
}

function detectInlineCodeFileRef(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 4 || trimmed.length > 180) return null;
  if (trimmed.includes("\n") || trimmed.includes("\r")) return null;
  if (trimmed.startsWith("-") || trimmed.includes("...")) return null;
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return null;
  if (/[;|&$><=(){}*?`]/.test(trimmed)) return null;
  if (SHELL_COMMAND_PREFIX_RE.test(trimmed)) return null;

  const clean = stripQueryAndHash(trimmed);
  if (/^file:\/\//i.test(trimmed)) return trimmed;
  if (INLINE_CODE_AUTO_EXT_RE.test(clean)) return trimmed;
  if (EXPLICIT_PATH_PREFIX_RE.test(clean) && VIEWABLE_FILE_EXT_RE.test(clean)) return trimmed;
  return null;
}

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

function InlineCodeOrFilePill(props: {
  className?: string;
  children?: React.ReactNode;
  onOpenLocalPath?: (pathOrUrl: string, label?: string) => void;
}) {
  const insidePill = useContext(InsideFilePillContext);
  const text = String(props.children ?? "");
  const isBlock = Boolean(props.className) || text.includes("\n");
  if (isBlock) {
    return <CodeBlock className={props.className}>{props.children}</CodeBlock>;
  }
  if (!insidePill && props.onOpenLocalPath) {
    const fileRef = detectInlineCodeFileRef(text);
    if (fileRef) {
      const displayName = fileRef.split("/").pop() || fileRef;
      return (
        <button
          type="button"
          className="md-file-pill is-code-ref"
          title={`Open ${displayName} in Neev Viewport`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            props.onOpenLocalPath?.(fileRef, displayName);
          }}
        >
          <span className="md-file-pill-icon" aria-hidden="true">
            {fileIconForPath(fileRef)}
          </span>
          <span className="md-file-pill-name">{props.children}</span>
        </button>
      );
    }
  }
  return <code className="md-inline-code">{props.children}</code>;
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

export const MarkdownView = React.memo(function MarkdownView(props: {
  content: string;
  onOpenLocalPath?: (pathOrUrl: string, label?: string) => void;
}) {
  const normalized = normalizeMarkdown(props.content);
  const { onOpenLocalPath } = props;

  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={neevUrlTransform}
        components={{
          a: ({ href, children }) => {
            const labelText = extractNodeText(children).trim();
            const localTarget = onOpenLocalPath ? detectLocalLinkTarget(href, labelText) : null;
            if (localTarget && onOpenLocalPath) {
              const displayLabel = labelText || localTarget.split("/").pop() || localTarget;
              return (
                <button
                  type="button"
                  className="md-file-pill"
                  title={`Open ${displayLabel} in Neev Viewport`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenLocalPath(localTarget, displayLabel);
                  }}
                >
                  <span className="md-file-pill-icon" aria-hidden="true">
                    {fileIconForPath(localTarget || displayLabel)}
                  </span>
                  <InsideFilePillContext.Provider value={true}>
                    <span className="md-file-pill-name">{children}</span>
                  </InsideFilePillContext.Provider>
                </button>
              );
            }
            if (!href) {
              return <span>{children}</span>;
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => (
            <InlineCodeOrFilePill className={className} onOpenLocalPath={onOpenLocalPath}>
              {children}
            </InlineCodeOrFilePill>
          ),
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
