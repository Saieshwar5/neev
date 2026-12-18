import React, { useRef, useState } from "react";
import type { VisualPin } from "@neev/core";
import { api } from "../api.ts";

interface Props {
  active: boolean;
  pins: VisualPin[];
  page?: number;
  sourceLabel: string;
  /** Optional element inspector (e.g., CDP DOM.elementFromPoint on WEB) */
  onInspectPoint?: (normX: number, normY: number) => Promise<{
    tag?: string;
    text?: string;
    selector?: string;
  } | null>;
  /** Optional base image/canvas snapshot provider so we can burn numbered pins into a saved PNG */
  captureBaseElement?: () => HTMLImageElement | HTMLCanvasElement | null;
  onChangePins: (pins: VisualPin[]) => void;
  onSendToKiran: (prompt: string, savedImageRelPath?: string) => void;
  onExit: () => void;
}

const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];

export function PinOverlay(props: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [sending, setSending] = useState(false);

  if (!props.active) return null;

  function toNorm(e: React.PointerEvent): { x: number; y: number } {
    const rect = hostRef.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
  }

  function handlePointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-pin-ui='1']")) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const pt = toNorm(e);
    setDrag({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (!drag) return;
    const pt = toNorm(e);
    setDrag({ ...drag, x1: pt.x, y1: pt.y });
  }

  async function handlePointerUp(e: React.PointerEvent) {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    const d = drag;
    setDrag(null);

    const w = Math.abs(d.x1 - d.x0);
    const h = Math.abs(d.y1 - d.y0);
    const isBox = w > 0.025 || h > 0.025;
    const x = isBox ? Math.min(d.x0, d.x1) : d.x0;
    const y = isBox ? Math.min(d.y0, d.y1) : d.y0;
    const centerX = isBox ? x + w / 2 : x;
    const centerY = isBox ? y + h / 2 : y;
    const nextIdx = props.pins.length + 1;

    const newPin: VisualPin = {
      index: nextIdx,
      kind: isBox ? "box" : "point",
      x,
      y,
      ...(isBox ? { w, h } : {}),
      ...(props.page ? { page: props.page } : {}),
    };

    const nextList = [...props.pins, newPin];
    props.onChangePins(nextList);

    if (props.onInspectPoint) {
      try {
        const info = await props.onInspectPoint(centerX, centerY);
        if (info && (info.tag || info.text || info.selector)) {
          props.onChangePins(
            nextList.map((p) =>
              p.index === nextIdx
                ? {
                    ...p,
                    elementTag: info.tag,
                    elementText: info.text,
                    elementSelector: info.selector,
                  }
                : p,
            ),
          );
        }
      } catch {
        // ignore inspect errors
      }
    }
  }

  async function handleSend() {
    if (props.pins.length === 0) return;
    setSending(true);
    let savedRelPath: string | undefined;
    try {
      const baseEl = props.captureBaseElement?.();
      if (baseEl) {
        const w =
          baseEl instanceof HTMLImageElement
            ? baseEl.naturalWidth || baseEl.clientWidth
            : baseEl.width || baseEl.clientWidth;
        const h =
          baseEl instanceof HTMLImageElement
            ? baseEl.naturalHeight || baseEl.clientHeight
            : baseEl.height || baseEl.clientHeight;
        if (w > 40 && h > 40) {
          const canvas = document.createElement("canvas");
          canvas.width = Math.min(1600, w);
          canvas.height = Math.round((canvas.width / w) * h);
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(baseEl, 0, 0, canvas.width, canvas.height);
            for (const p of props.pins) {
              const px = p.x * canvas.width;
              const py = p.y * canvas.height;
              ctx.strokeStyle = "#D95D24";
              ctx.lineWidth = 3;
              if (p.kind === "box" && p.w && p.h) {
                ctx.fillStyle = "rgba(217, 93, 36, 0.14)";
                ctx.fillRect(px, py, p.w * canvas.width, p.h * canvas.height);
                ctx.strokeRect(px, py, p.w * canvas.width, p.h * canvas.height);
              }
              ctx.beginPath();
              ctx.arc(px, py, 14, 0, Math.PI * 2);
              ctx.fillStyle = "#D95D24";
              ctx.fill();
              ctx.lineWidth = 2;
              ctx.strokeStyle = "#FAF7F1";
              ctx.stroke();
              ctx.fillStyle = "#FAF7F1";
              ctx.font = "bold 13px sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(String(p.index), px, py + 0.5);
            }
            const dataUrl = canvas.toDataURL("image/png");
            const saved = await api.saveAnnotationImage(dataUrl);
            if (saved.ok) savedRelPath = saved.relPath;
          }
        }
      }
    } catch {
      // fallback without screenshot burn-in
    } finally {
      setSending(false);
    }

    const lines = [
      `I pinned ${props.pins.length} spot(s) on ${props.sourceLabel}:`,
      ...props.pins.map((p) => {
        const badge = CIRCLED[p.index - 1] ?? `#${p.index}`;
        const coords =
          p.kind === "box"
            ? `box (${Math.round(p.x * 100)}%, ${Math.round(p.y * 100)}% · ${Math.round((p.w ?? 0) * 100)}%×${Math.round((p.h ?? 0) * 100)}%)`
            : `point (${Math.round(p.x * 100)}%, ${Math.round(p.y * 100)}%)`;
        const details = [
          p.page ? `page ${p.page}` : "",
          p.elementSelector ? `element \`${p.elementSelector}\`` : "",
          p.elementText ? `"${p.elementText.slice(0, 70)}"` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return `- ${badge} ${coords}${details ? ` — ${details}` : ""}`;
      }),
      ...(savedRelPath ? [`Annotated visual snapshot saved at ~/neev/files/${savedRelPath}`] : []),
      "",
      "Help me with these pinned areas: ",
    ];
    props.onSendToKiran(lines.join("\n"), savedRelPath);
  }

  return (
    <div
      ref={hostRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 25,
        cursor: "crosshair",
        background: "rgba(217, 93, 36, 0.04)",
        border: "2px dashed var(--agent-accent)",
        userSelect: "none",
      }}
    >
      {/* Existing numbered pins & boxes */}
      {props.pins.map((p) => {
        const badge = CIRCLED[p.index - 1] ?? String(p.index);
        return (
          <React.Fragment key={p.index}>
            {p.kind === "box" && p.w && p.h && (
              <div
                style={{
                  position: "absolute",
                  left: `${p.x * 100}%`,
                  top: `${p.y * 100}%`,
                  width: `${p.w * 100}%`,
                  height: `${p.h * 100}%`,
                  border: "2px solid var(--agent-accent)",
                  background: "rgba(217, 93, 36, 0.14)",
                  borderRadius: 3,
                  pointerEvents: "none",
                }}
              />
            )}
            <div
              data-pin-ui="1"
              title={[p.elementSelector, p.elementText].filter(Boolean).join(" — ") || `Pin ${p.index}`}
              style={{
                position: "absolute",
                left: `${p.x * 100}%`,
                top: `${p.y * 100}%`,
                transform: "translate(-50%, -50%)",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 7px",
                borderRadius: 999,
                background: "var(--agent-accent)",
                color: "#FAF7F1",
                border: "1.5px solid #1A1614",
                boxShadow: "0 2px 0 #1A1614",
                fontSize: 11,
                fontWeight: 800,
                whiteSpace: "nowrap",
              }}
            >
              <span>{badge}</span>
              {p.elementTag && (
                <span className="tabular" style={{ fontSize: 10, opacity: 0.92 }}>
                  {p.elementText ? p.elementText.slice(0, 18) : p.elementTag}
                </span>
              )}
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  const filtered = props.pins
                    .filter((x) => x.index !== p.index)
                    .map((x, idx) => ({ ...x, index: idx + 1 }));
                  props.onChangePins(filtered);
                }}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "#FAF7F1",
                  cursor: "pointer",
                  fontSize: 10,
                  padding: "0 2px",
                  lineHeight: 1,
                }}
              >
                ✕
              </button>
            </div>
          </React.Fragment>
        );
      })}

      {/* Live drag box preview */}
      {drag && (Math.abs(drag.x1 - drag.x0) > 0.01 || Math.abs(drag.y1 - drag.y0) > 0.01) && (
        <div
          style={{
            position: "absolute",
            left: `${Math.min(drag.x0, drag.x1) * 100}%`,
            top: `${Math.min(drag.y0, drag.y1) * 100}%`,
            width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
            height: `${Math.abs(drag.y1 - drag.y0) * 100}%`,
            border: "2px solid var(--agent-accent)",
            background: "rgba(217, 93, 36, 0.16)",
            pointerEvents: "none",
          }}
        />
      )}

      {/* Floating bottom action bar */}
      <div
        data-pin-ui="1"
        style={{
          position: "absolute",
          bottom: 10,
          left: "50%",
          transform: "translateX(-50%)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 10px",
          background: "var(--bg-elevated)",
          border: "1.5px solid var(--border-strong)",
          borderRadius: 4,
          boxShadow: "0 3px 0 var(--border-strong)",
          fontSize: 11.5,
          whiteSpace: "nowrap",
        }}
      >
        <span style={{ fontWeight: 800, color: "var(--agent-accent)" }}>🎯 Pin Mode</span>
        <span className="tabular" style={{ color: "var(--ink-secondary)" }}>
          {props.pins.length === 0 ? "Click to drop ① or drag a box" : `${props.pins.length} pinned`}
        </span>
        {props.pins.length > 0 && (
          <>
            <button
              type="button"
              className="neev-btn neev-btn-accent"
              style={{ padding: "3px 9px", fontSize: 11 }}
              disabled={sending}
              onClick={() => void handleSend()}
            >
              {sending ? "Capturing…" : "Send Pins to Kiran ↳"}
            </button>
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "3px 7px" }}
              onClick={() => props.onChangePins([])}
            >
              Clear
            </button>
          </>
        )}
        <button
          type="button"
          className="micro-action-btn"
          style={{ border: "1px solid var(--border-subtle)", padding: "3px 7px" }}
          onClick={props.onExit}
        >
          Done
        </button>
      </div>
    </div>
  );
}
