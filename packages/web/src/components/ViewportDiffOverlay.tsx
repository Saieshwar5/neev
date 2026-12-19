import React, { useEffect, useMemo, useState } from "react";
import type { UiFeedbackChip } from "@neev/core";
import { api } from "../api.ts";

interface Props {
  undoId: string;
  fileTitle: string;
  onAddFeedbackChip: (chip: Omit<UiFeedbackChip, "id" | "badge" | "createdAt">) => void;
  onUndo: () => Promise<void>;
  onClose: () => void;
}

interface DiffChunk {
  kind: "same" | "added" | "removed";
  lineNo: number;
  text: string;
}

function computeSimpleLineDiff(beforeText: string | null, afterText: string | null): DiffChunk[] {
  const beforeLines = (beforeText ?? "").split("\n");
  const afterLines = (afterText ?? "").split("\n");
  if (!beforeText) {
    return afterLines.map((text, idx) => ({ kind: "added", lineNo: idx + 1, text }));
  }

  // Lightweight LCS-free prefix/suffix + set-guided diff (fast & deterministic for docs up to ~4,000 lines)
  const out: DiffChunk[] = [];
  let i = 0;
  let j = 0;
  while (i < beforeLines.length || j < afterLines.length) {
    if (i < beforeLines.length && j < afterLines.length && beforeLines[i] === afterLines[j]) {
      out.push({ kind: "same", lineNo: j + 1, text: afterLines[j]! });
      i += 1;
      j += 1;
      continue;
    }
    // Look ahead up to 12 lines for a re-sync anchor
    let foundAfter = -1;
    let foundBefore = -1;
    for (let look = 1; look <= 12; look++) {
      if (foundAfter < 0 && i < beforeLines.length && j + look < afterLines.length && beforeLines[i] === afterLines[j + look]) {
        foundAfter = j + look;
      }
      if (foundBefore < 0 && j < afterLines.length && i + look < beforeLines.length && beforeLines[i + look] === afterLines[j]) {
        foundBefore = i + look;
      }
      if (foundAfter >= 0 || foundBefore >= 0) break;
    }

    if (foundAfter >= 0 && (foundBefore < 0 || foundAfter - j <= foundBefore - i)) {
      while (j < foundAfter) {
        out.push({ kind: "added", lineNo: j + 1, text: afterLines[j]! });
        j += 1;
      }
    } else if (foundBefore >= 0) {
      while (i < foundBefore) {
        out.push({ kind: "removed", lineNo: i + 1, text: beforeLines[i]! });
        i += 1;
      }
    } else {
      if (i < beforeLines.length) {
        out.push({ kind: "removed", lineNo: i + 1, text: beforeLines[i]! });
        i += 1;
      }
      if (j < afterLines.length) {
        out.push({ kind: "added", lineNo: j + 1, text: afterLines[j]! });
        j += 1;
      }
    }
  }
  return out;
}

export function ViewportDiffOverlay(props: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [beforeText, setBeforeText] = useState<string | null>(null);
  const [afterText, setAfterText] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api
      .undoDiff(props.undoId)
      .then((res) => {
        if (cancelled) return;
        setBeforeText(res.beforeContent);
        setAfterText(res.afterContent);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load document changes.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.undoId]);

  const chunks = useMemo(() => computeSimpleLineDiff(beforeText, afterText), [beforeText, afterText]);
  const addedCount = chunks.filter((c) => c.kind === "added").length;
  const removedCount = chunks.filter((c) => c.kind === "removed").length;

  return (
    <div className="vp-diff-overlay" role="dialog" aria-label={`Changes in ${props.fileTitle}`}>
      <div className="vp-diff-sheet">
        <div className="vp-diff-head">
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 720, color: "var(--ink-primary)" }}>
              Changes in {props.fileTitle}
            </div>
            <div className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
              <span style={{ color: "var(--pigment-emerald)", fontWeight: 700 }}>+{addedCount} added</span>
              {removedCount > 0 && (
                <>
                  {" · "}
                  <span style={{ color: "var(--pigment-vermilion)", fontWeight: 700 }}>-{removedCount} removed</span>
                </>
              )}
              {" · Click any changed line to pin a comment to chat"}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "5px 11px", fontSize: 11.5 }}
              disabled={undoing}
              onClick={async () => {
                setUndoing(true);
                try {
                  await props.onUndo();
                  props.onClose();
                } finally {
                  setUndoing(false);
                }
              }}
            >
              {undoing ? "Restoring…" : "↩ Undo Edit"}
            </button>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "5px 11px", fontSize: 11.5 }}
              onClick={props.onClose}
            >
              Done
            </button>
          </div>
        </div>

        <div className="vp-diff-body">
          {loading ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12.5, color: "var(--ink-muted)" }}>
              Comparing latest revision…
            </div>
          ) : error ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12.5, color: "var(--pigment-vermilion)" }}>
              {error}
            </div>
          ) : (
            chunks.slice(0, 600).map((c, idx) => (
              <div
                key={idx}
                className={`vp-diff-line is-${c.kind}`}
                onClick={
                  c.kind !== "same" && c.text.trim()
                    ? () => {
                        props.onAddFeedbackChip({
                          kind: "pin",
                          source: "browser",
                          label: `📄 ${props.fileTitle} L${c.lineNo}`,
                          note: `${c.kind === "added" ? "Added" : "Removed"} line ${c.lineNo}: "${c.text.trim().slice(0, 90)}"`,
                        });
                      }
                    : undefined
                }
                title={c.kind !== "same" ? "Click to pin feedback on this change to chat" : undefined}
              >
                <span className="vp-diff-gutter tabular">
                  {c.kind === "added" ? "+" : c.kind === "removed" ? "−" : " "}
                </span>
                <span className="vp-diff-text">{c.text || " "}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
