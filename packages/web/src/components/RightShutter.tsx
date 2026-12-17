import React from "react";
import type { NeevConfig } from "@neev/core";
import { SectionLabel } from "@neev/ui-kit";
import { api } from "../api.ts";

export type LayoutMode = "split" | "max-right" | "max-left";

interface Props {
  config: NeevConfig;
  layout: LayoutMode;
  onLayoutChange: (m: LayoutMode) => void;
  onClose: () => void;
  onRefresh: () => void;
}

export function RightShutter(props: Props) {
  async function setTheme(theme: "limestone" | "basalt") {
    document.documentElement.setAttribute("data-theme", theme);
    await api.updateConfig({ theme });
    props.onRefresh();
  }

  return (
    <div className="shutter-panel" role="dialog" aria-label="Right Surface Shutter">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <div style={{ fontWeight: 800, fontSize: 13 }}>Right Surface & Materiality</div>
        <button className="neev-btn neev-btn-ghost" onClick={props.onClose}>Esc ✕</button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <div>
          <SectionLabel>Architectural Materiality</SectionLabel>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              className={`neev-btn ${props.config.theme === "limestone" ? "neev-btn-accent" : ""}`}
              onClick={() => setTheme("limestone")}
            >
              Limestone Day
            </button>
            <button
              className={`neev-btn ${props.config.theme === "basalt" ? "neev-btn-accent" : ""}`}
              onClick={() => setTheme("basalt")}
            >
              Basalt Night
            </button>
          </div>
        </div>

        <div>
          <SectionLabel>Symmetric Layout</SectionLabel>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button
              className={`neev-btn ${props.layout === "split" ? "neev-btn-accent" : ""}`}
              onClick={() => props.onLayoutChange("split")}
            >
              Split View
            </button>
            <button
              className={`neev-btn ${props.layout === "max-right" ? "neev-btn-accent" : ""}`}
              onClick={() => props.onLayoutChange("max-right")}
            >
              Max Right (Alt+M)
            </button>
            <button
              className={`neev-btn ${props.layout === "max-left" ? "neev-btn-accent" : ""}`}
              onClick={() => props.onLayoutChange("max-left")}
            >
              Max Left (Alt+L)
            </button>
          </div>
        </div>
      </div>

      <div style={{ marginTop: 14, borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
        <SectionLabel>Keyboard Shortcuts</SectionLabel>
        <div className="tabular" style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11, color: "var(--ink-secondary)" }}>
          <span><b>Alt+1</b> Left Shutter</span>
          <span><b>Alt+2</b> Right Shutter</span>
          <span><b>Alt+M</b> Max Right → Floating Agent</span>
          <span><b>Alt+L</b> Max Left</span>
          <span><b>Alt+Space</b> Floating Agent Popover</span>
          <span><b>Ctrl+K</b> Timeline Search</span>
        </div>
      </div>
    </div>
  );
}
