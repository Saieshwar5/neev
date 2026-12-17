import React from "react";

export const PIGMENT_OPTIONS = [
  { id: "terracotta", label: "Terracotta", hex: "#C84B24" },
  { id: "cobalt", label: "Indian Cobalt", hex: "#1D4E89" },
  { id: "emerald", label: "Tulsi Emerald", hex: "#1E7A56" },
  { id: "turmeric", label: "Turmeric", hex: "#C98A1A" },
  { id: "vermilion", label: "Vermilion", hex: "#D9381E" },
  { id: "indigo", label: "Indigo", hex: "#3B2E7E" },
] as const;

export function PigmentAvatar(props: { letter: string; size?: number; pulsing?: boolean }) {
  const size = props.size ?? 28;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: 3,
        background: "var(--agent-accent)",
        color: "#FAF7F1",
        border: "1.5px solid var(--border-strong)",
        boxShadow: "var(--shadow-step-sm)",
        fontWeight: 800,
        fontSize: Math.round(size * 0.48),
        flexShrink: 0,
        position: "relative",
      }}
    >
      {props.letter.slice(0, 2).toUpperCase()}
      {props.pulsing && (
        <span
          style={{
            position: "absolute",
            top: -4,
            right: -4,
            width: 9,
            height: 9,
            borderRadius: "50%",
            background: "var(--pigment-turmeric)",
            border: "1.5px solid var(--border-strong)",
          }}
        />
      )}
    </span>
  );
}

export function StatusDot(props: { tone: "emerald" | "turmeric" | "vermilion" | "cobalt" | "muted" }) {
  const colorMap = {
    emerald: "var(--pigment-emerald)",
    turmeric: "var(--pigment-turmeric)",
    vermilion: "var(--pigment-vermilion)",
    cobalt: "var(--pigment-cobalt)",
    muted: "var(--ink-muted)",
  };
  return (
    <span
      style={{
        display: "inline-block",
        width: 8,
        height: 8,
        borderRadius: "50%",
        background: colorMap[props.tone],
        border: "1px solid var(--border-strong)",
        flexShrink: 0,
      }}
    />
  );
}

export function SectionLabel(props: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 10,
        fontWeight: 800,
        letterSpacing: "0.09em",
        textTransform: "uppercase",
        color: "var(--ink-muted)",
        marginBottom: 6,
      }}
    >
      {props.children}
    </div>
  );
}
