import React, { useCallback, useEffect, useRef, useState } from "react";
import type { BeforeAfterPairPayload } from "../api.ts";

export interface BeforeAfterCompareProps {
  pair: BeforeAfterPairPayload;
  pairs?: BeforeAfterPairPayload[];
  onSelectPair?: (pair: BeforeAfterPairPayload) => void;
  onClose: () => void;
}

function toImageDataSrc(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:")) return trimmed;
  if (trimmed.startsWith("iVBOR")) return `data:image/png;base64,${trimmed}`;
  if (trimmed.startsWith("UklGR")) return `data:image/webp;base64,${trimmed}`;
  if (trimmed.startsWith("R0lG")) return `data:image/gif;base64,${trimmed}`;
  return `data:image/jpeg;base64,${trimmed}`;
}

function formatPairTime(pair: BeforeAfterPairPayload): string {
  const ts =
    typeof pair.createdAt === "number" && Number.isFinite(pair.createdAt)
      ? pair.createdAt
      : (pair as unknown as { timestamp?: number }).timestamp;
  if (!ts || !Number.isFinite(ts)) return "";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

export function BeforeAfterCompare({ pair, pairs, onSelectPair, onClose }: BeforeAfterCompareProps) {
  const [split, setSplit] = useState<number>(50);
  const [dragging, setDragging] = useState<boolean>(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const beforeSrc = toImageDataSrc(pair.beforeBase64);
  const afterSrc = toImageDataSrc(pair.afterBase64);
  const timeLabel = formatPairTime(pair);

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(0, Math.min(100, Number(pct.toFixed(2)))));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft") {
        setSplit((s) => Math.max(0, Number((s - 2).toFixed(1))));
      } else if (e.key === "ArrowRight") {
        setSplit((s) => Math.min(100, Number((s + 2).toFixed(1))));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateSplitFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.preventDefault();
    updateSplitFromClientX(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  };

  const splitRounded = Math.round(split);

  return (
    <div
      data-codesign-ui="1"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 48,
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-ground)",
        color: "var(--ink-primary)",
        overflow: "hidden",
      }}
    >
      {/* HEADER BAR */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "7px 12px",
          background: "var(--bg-surface)",
          borderBottom: "1.5px solid var(--border-strong)",
          flexShrink: 0,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "2px 8px",
              borderRadius: 3,
              background: "var(--agent-accent)",
              color: "#FAF7F1",
              border: "1.5px solid var(--border-strong)",
              fontSize: 11,
              fontWeight: 800,
              letterSpacing: "0.03em",
              flexShrink: 0,
            }}
          >
            ⚖️ BEFORE / AFTER
          </span>
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 800,
              color: "var(--ink-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={pair.label}
          >
            {pair.label || "Visual comparison"}
          </span>
          {timeLabel && (
            <span
              className="tabular"
              style={{
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                color: "var(--ink-muted)",
                flexShrink: 0,
              }}
            >
              {timeLabel}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {pairs && pairs.length > 1 && onSelectPair && (
            <select
              aria-label="Select comparison snapshot"
              value={pair.id}
              onChange={(e) => {
                const found = pairs.find((p) => p.id === e.target.value);
                if (found) onSelectPair(found);
              }}
              style={{
                padding: "3px 7px",
                fontSize: 11,
                fontFamily: "var(--font-sans)",
                fontWeight: 700,
                background: "var(--bg-elevated)",
                color: "var(--ink-primary)",
                border: "1px solid var(--border-strong)",
                borderRadius: 3,
                maxWidth: 180,
              }}
            >
              {pairs.map((p, idx) => (
                <option key={p.id} value={p.id}>
                  #{idx + 1} · {p.label || "Snapshot"}
                </option>
              ))}
            </select>
          )}

          <div style={{ display: "inline-flex", gap: 3 }}>
            {[0, 50, 100].map((preset) => (
              <button
                key={preset}
                type="button"
                className="micro-action-btn"
                onClick={() => setSplit(preset)}
                style={{
                  border: splitRounded === preset ? "1px solid var(--agent-accent)" : "1px solid var(--border-subtle)",
                  background: splitRounded === preset ? "var(--agent-accent-soft)" : "var(--bg-elevated)",
                  color: splitRounded === preset ? "var(--agent-accent)" : "var(--ink-secondary)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 10.5,
                  padding: "2px 6px",
                }}
                title={preset === 0 ? "Show 100% After" : preset === 100 ? "Show 100% Before" : "Split 50 / 50"}
              >
                {preset === 0 ? "After" : preset === 100 ? "Before" : "50/50"}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="neev-btn"
            style={{ padding: "3px 10px", fontSize: 11 }}
            onClick={onClose}
          >
            ✕ Close
          </button>
        </div>
      </div>

      {/* INTERACTIVE SPLIT STAGE */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          background: "#12100E",
          overflow: "hidden",
          userSelect: "none",
          touchAction: "none",
          cursor: "ew-resize",
        }}
      >
        {/* AFTER layer (full right / base) */}
        {afterSrc && (
          <img
            src={afterSrc}
            alt="After state"
            draggable={false}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
              pointerEvents: "none",
              userSelect: "none",
            }}
          />
        )}

        {/* BEFORE layer (clipped to left split%) */}
        {beforeSrc && (
          <img
            src={beforeSrc}
            alt="Before state"
            draggable={false}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
              clipPath: `inset(0 ${Math.max(0, 100 - split)}% 0 0)`,
              WebkitClipPath: `inset(0 ${Math.max(0, 100 - split)}% 0 0)`,
              pointerEvents: "none",
              userSelect: "none",
            }}
          />
        )}

        {/* BEFORE / AFTER CORNER BADGES */}
        <div
          style={{
            position: "absolute",
            top: 12,
            left: 12,
            zIndex: 4,
            pointerEvents: "none",
            padding: "3px 9px",
            borderRadius: 3,
            background: "rgba(26, 23, 21, 0.88)",
            color: "#FAF7F1",
            border: "1.5px solid #FAF7F1",
            fontFamily: "var(--font-mono)",
            fontSize: 10.5,
            fontWeight: 800,
            letterSpacing: "0.08em",
            opacity: split < 6 ? 0.35 : 1,
            transition: "opacity 120ms ease",
          }}
        >
          BEFORE
        </div>
        <div
          style={{
            position: "absolute",
            top: 12,
            right: 12,
            zIndex: 4,
            pointerEvents: "none",
            padding: "3px 9px",
            borderRadius: 3,
            background: "var(--agent-accent)",
            color: "#FAF7F1",
            border: "1.5px solid #1A1715",
            boxShadow: "2px 2px 0 #1A1715",
            fontFamily: "var(--font-mono)",
            fontSize: 10.5,
            fontWeight: 800,
            letterSpacing: "0.08em",
            opacity: split > 94 ? 0.35 : 1,
            transition: "opacity 120ms ease",
          }}
        >
          AFTER
        </div>

        {/* DRAGGABLE VERTICAL TERRACOTTA DIVIDER + HANDLE */}
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: `${split}%`,
            transform: "translateX(-50%)",
            width: 3,
            background: "var(--agent-accent)",
            boxShadow: "0 0 0 1px #1A1715, 0 0 12px rgba(0, 0, 0, 0.45)",
            zIndex: 6,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: "50%",
              left: "50%",
              transform: dragging ? "translate(-50%, -50%) scale(1.08)" : "translate(-50%, -50%)",
              width: 38,
              height: 38,
              borderRadius: "50%",
              background: "var(--agent-accent)",
              color: "#FAF7F1",
              border: "2px solid #1A1715",
              boxShadow: "2px 2px 0 #1A1715, 0 4px 12px rgba(0, 0, 0, 0.4)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 12,
              fontWeight: 900,
              letterSpacing: "-0.06em",
              transition: "transform 90ms ease",
            }}
          >
            ◀▶
          </div>
        </div>
      </div>

      {/* BOTTOM RANGE SLIDER FALLBACK */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "7px 14px",
          background: "var(--bg-surface)",
          borderTop: "1px solid var(--border-subtle)",
          flexShrink: 0,
        }}
      >
        <span
          className="tabular"
          style={{
            fontSize: 10.5,
            fontWeight: 800,
            color: "var(--ink-secondary)",
            letterSpacing: "0.06em",
          }}
        >
          BEFORE
        </span>
        <input
          type="range"
          min={0}
          max={100}
          step={0.5}
          value={split}
          aria-label="Before and after split divider"
          onChange={(e) => setSplit(Number(e.target.value))}
          style={{
            flex: 1,
            accentColor: "var(--agent-accent)",
            cursor: "ew-resize",
          }}
        />
        <span
          className="tabular"
          style={{
            fontSize: 10.5,
            fontWeight: 800,
            color: "var(--agent-accent)",
            letterSpacing: "0.06em",
          }}
        >
          AFTER
        </span>
        <span
          className="tabular"
          style={{
            minWidth: 38,
            textAlign: "right",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 700,
            color: "var(--ink-muted)",
          }}
        >
          {splitRounded}%
        </span>
      </div>
    </div>
  );
}
