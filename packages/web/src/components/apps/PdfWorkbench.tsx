import React, { useEffect, useRef, useState } from "react";
import type { VisualPin } from "@neev/core";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { PinOverlay } from "../PinOverlay.tsx";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface Props {
  filePath: string;
  rawUrl: string;
  reloadKey: number;
  onPageInfoChange?: (page: number, totalPages: number) => void;
  onSyncPins?: (pins: VisualPin[]) => void;
  onDraftToChat: (prompt: string) => void;
}

export function PdfWorkbench(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pinMode, setPinMode] = useState(false);
  const [pins, setPins] = useState<VisualPin[]>([]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPins([]);
    props.onSyncPins?.([]);

    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    void fetch(`${props.rawUrl}&v=${props.reloadKey}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        if (cancelled) return;
        activeTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
        return activeTask.promise;
      })
      .then((doc) => {
        if (!doc) return;
        if (cancelled) {
          void (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
          return;
        }
        void (docRef.current as unknown as { destroy?: () => Promise<void> } | null)?.destroy?.();
        docRef.current = doc;
        setNumPages(doc.numPages);
        setPageNum((cur) => Math.min(cur, doc.numPages) || 1);
        setLoading(false);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      void activeTask?.destroy();
    };
  }, [props.rawUrl, props.reloadKey]);

  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || pageNum < 1 || pageNum > numPages) return;

    props.onPageInfoChange?.(pageNum, numPages);

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    void doc.getPage(pageNum).then((page) => {
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      renderTask = page.render({ canvasContext: ctx, viewport, canvas });
      return renderTask.promise.catch(() => {});
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pageNum, numPages, scale, props.reloadKey]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 8 }}>
      {/* PDF Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
          padding: "6px 10px",
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 4,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 8px" }}
            disabled={pageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
          >
            ◀ Prev
          </button>
          <span className="tabular" style={{ fontSize: 11.5, fontWeight: 700 }}>
            Page {numPages > 0 ? pageNum : 0} / {numPages}
          </span>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 8px" }}
            disabled={pageNum >= numPages}
            onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
          >
            Next ▶
          </button>

          <span style={{ width: 1, height: 14, background: "var(--border-subtle)", margin: "0 4px" }} />

          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 7px" }}
            onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))}
          >
            −
          </button>
          <span className="tabular" style={{ fontSize: 11 }}>{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 7px" }}
            onClick={() => setScale((s) => Math.min(2.2, +(s + 0.15).toFixed(2)))}
          >
            +
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="micro-action-btn"
            style={{
              border: pinMode ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
              padding: "3px 9px",
              background: pinMode ? "var(--agent-accent)" : undefined,
              color: pinMode ? "#FAF7F1" : undefined,
              fontWeight: pinMode ? 800 : 600,
            }}
            onClick={() => setPinMode((v) => !v)}
            title="Drop numbered pins or draw highlight boxes directly on this PDF page for Kiran"
          >
            {pinMode ? `🎯 Pinning (${pins.length})` : "🎯 Pin Page"}
          </button>
          <button
            type="button"
            className="micro-action-btn"
            style={{ border: "1px solid var(--border-subtle)", padding: "3px 8px" }}
            onClick={() =>
              props.onDraftToChat(
                `Use \`pdf_read_pages\` on ~/neev/files/${props.filePath} (focus on page ${pageNum} of ${numPages}), summarize key clauses/numbers, and tell me if anything needs annotation or changes.`,
              )
            }
          >
            Summarize Page {pageNum} ↳
          </button>
        </div>
      </div>

      {/* Rendered PDF Page Canvas + Pin Overlay */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          padding: 12,
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 4,
          textAlign: "center",
        }}
      >
        {loading && <div className="tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>Rendering PDF…</div>}
        {error && <div style={{ color: "var(--danger-crimson)", fontSize: 12 }}>PDF load error: {error}</div>}
        {!loading && !error && (
          <div
            style={{
              position: "relative",
              display: "inline-block",
              maxWidth: scale <= 1.05 ? "100%" : undefined,
              boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
            }}
          >
            <canvas
              ref={canvasRef}
              style={{
                display: "block",
                background: "#fff",
                maxWidth: scale <= 1.05 ? "100%" : undefined,
                height: scale <= 1.05 ? "auto" : undefined,
              }}
            />
            <PinOverlay
              active={pinMode}
              pins={pins}
              page={pageNum}
              sourceLabel={`PDF ~/neev/files/${props.filePath} (Page ${pageNum}/${numPages})`}
              captureBaseElement={() => canvasRef.current}
              onChangePins={(next) => {
                setPins(next);
                props.onSyncPins?.(next);
              }}
              onSendToKiran={(prompt) => {
                props.onDraftToChat(
                  `${prompt}\n(Tip: you can use \`pdf_read_pages\` and \`pdf_annotate_or_fill\` on ~/neev/files/${props.filePath} using these normalized coordinates.)`,
                );
                setPinMode(false);
              }}
              onExit={() => setPinMode(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
