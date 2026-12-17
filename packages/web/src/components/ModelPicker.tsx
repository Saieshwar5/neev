import React, { useEffect, useRef, useState } from "react";
import type { RunnerHealth, RunnerId } from "@neev/core";
import { StatusDot } from "@neev/ui-kit";

interface Props {
  runners: RunnerHealth[];
  activeRunner: RunnerId;
  activeModel: string;
  onSelect: (runnerId: RunnerId, model: string) => void;
}

export function ModelPicker(props: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const curRunner = props.runners.find((r) => r.id === props.activeRunner);
  const curModelObj = curRunner?.models.find((m) => m.id === props.activeModel);
  const shortModel = (curModelObj?.label ?? props.activeModel) || "default";
  const tone = !curRunner?.installed ? "muted" : curRunner.authenticated ? "emerald" : "turmeric";

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div className="model-picker-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`model-picker-btn ${open ? "is-open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={`${props.activeRunner} · ${shortModel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <StatusDot tone={tone} />
        <span className="model-picker-runner">{props.activeRunner}</span>
        <span className="model-picker-sep">·</span>
        <span className="model-picker-model">{shortModel}</span>
        <span className="model-picker-caret">▾</span>
      </button>

      {open && (
        <div className="model-picker-popover" role="listbox" aria-label="Choose Runner and Model">
          {props.runners.map((r) => {
            const rTone = !r.installed ? "muted" : r.authenticated ? "emerald" : "turmeric";
            return (
              <div key={r.id} className="model-picker-group">
                <div className="model-picker-group-head">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <StatusDot tone={rTone} />
                    <span>{r.label}</span>
                  </span>
                  <span className="tabular" style={{ fontSize: 9.5, opacity: 0.7 }}>
                    {r.billingKind.toUpperCase()}
                  </span>
                </div>
                <div className="model-picker-list">
                  {r.models.slice(0, 8).map((m) => {
                    const selected = r.id === props.activeRunner && m.id === props.activeModel;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`model-picker-option ${selected ? "is-selected" : ""}`}
                        onClick={() => {
                          props.onSelect(r.id, m.id);
                          setOpen(false);
                        }}
                      >
                        <span>{m.label}</span>
                        {selected && <span className="tabular">✓</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
