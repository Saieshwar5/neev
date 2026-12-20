import React, { useMemo, useState } from "react";

export interface InlineActionGateWidget {
  kind: "action_gate";
  title: string;
  description?: string;
  costLabel?: string;
  approveLabel?: string;
  approvePrompt?: string;
  declineLabel?: string;
  declinePrompt?: string;
  stageUrl?: string;
  stageLabel?: string;
}

export interface InlineQuickChoicesWidget {
  kind: "quick_choices";
  title?: string;
  promptPrefix?: string;
  options: { id: string; label: string; value?: string; subtitle?: string }[];
}

export interface InlineParametersWidget {
  kind: "parameters";
  title: string;
  applyLabel?: string;
  params: {
    id: string;
    label: string;
    min: number;
    max: number;
    step?: number;
    value: number;
    unit?: string;
  }[];
}

export interface InlineChecklistWidget {
  kind: "checklist";
  title?: string;
  steps: { label: string; status: "done" | "active" | "pending" }[];
}

export interface InlineArtifactWidget {
  kind: "artifact";
  title: string;
  subtitle?: string;
  badge?: string;
  target: string;
  ctaLabel?: string;
}

export type InlineAgentWidget =
  | InlineActionGateWidget
  | InlineQuickChoicesWidget
  | InlineParametersWidget
  | InlineChecklistWidget
  | InlineArtifactWidget;

export interface ParsedMessageSegment {
  type: "markdown" | "widget";
  markdown?: string;
  widget?: InlineAgentWidget;
}

const WIDGET_FENCE_RE = /```neev-widget\s*\n([\s\S]*?)```/gi;

/** Splits an assistant message into regular Markdown segments and validated inline widgets. */
export function parseMessageWithWidgets(content: string): ParsedMessageSegment[] {
  if (!content.includes("```neev-widget")) {
    return [{ type: "markdown", markdown: content }];
  }

  const segments: ParsedMessageSegment[] = [];
  let lastIdx = 0;
  WIDGET_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = WIDGET_FENCE_RE.exec(content)) !== null) {
    const before = content.slice(lastIdx, match.index);
    if (before.trim()) {
      segments.push({ type: "markdown", markdown: before });
    }
    const rawJson = (match[1] ?? "").trim();
    try {
      const parsed = JSON.parse(rawJson) as InlineAgentWidget;
      if (parsed && typeof parsed === "object" && typeof parsed.kind === "string") {
        segments.push({ type: "widget", widget: parsed });
      } else {
        segments.push({ type: "markdown", markdown: match[0] });
      }
    } catch {
      // Keep raw fenced block if invalid JSON (e.g. while streaming mid-block)
      segments.push({ type: "markdown", markdown: match[0] });
    }
    lastIdx = match.index + match[0].length;
  }

  const tail = content.slice(lastIdx);
  if (tail.trim()) {
    segments.push({ type: "markdown", markdown: tail });
  }
  return segments.length > 0 ? segments : [{ type: "markdown", markdown: content }];
}

interface WidgetProps {
  widget: InlineAgentWidget;
  onSendAction: (prompt: string) => void;
  onStageTarget?: (pathOrUrl: string, label?: string) => void;
}

function ActionGateCard({ widget, onSendAction, onStageTarget }: {
  widget: InlineActionGateWidget;
  onSendAction: (p: string) => void;
  onStageTarget?: (pathOrUrl: string, label?: string) => void;
}) {
  const [decided, setDecided] = useState<"approved" | "declined" | null>(null);
  return (
    <div className="inline-widget-card is-accent">
      <div className="inline-widget-head">
        <span className="inline-widget-title">{widget.title}</span>
        {widget.costLabel ? (
          <span className="neev-badge tabular" style={{ color: "var(--agent-accent)" }}>{widget.costLabel}</span>
        ) : (
          <span className="tabular" style={{ fontSize: 10.5, fontWeight: 700, color: "var(--agent-accent)" }}>LIVE DECISION</span>
        )}
      </div>
      {widget.description && (
        <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.5 }}>{widget.description}</div>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          className="neev-btn neev-btn-accent"
          disabled={decided !== null}
          onClick={() => {
            setDecided("approved");
            onSendAction(widget.approvePrompt || `Approved: ${widget.title}`);
          }}
        >
          {decided === "approved" ? "✓ Confirmed" : widget.approveLabel || "Approve & Proceed"}
        </button>
        {widget.stageUrl && onStageTarget && (
          <button
            type="button"
            className="neev-btn"
            onClick={() => onStageTarget(widget.stageUrl!, widget.stageLabel || widget.title)}
          >
            {widget.stageLabel || "Inspect on Stage →"}
          </button>
        )}
        <button
          type="button"
          className="neev-btn neev-btn-ghost"
          disabled={decided !== null}
          onClick={() => {
            setDecided("declined");
            onSendAction(widget.declinePrompt || `Declined: ${widget.title}. Hold off for now.`);
          }}
        >
          {decided === "declined" ? "Declined" : widget.declineLabel || "Decline"}
        </button>
      </div>
    </div>
  );
}

function inferChoiceIcon(label: string): string {
  const s = label.toLowerCase();
  if (/drive|upload|cloud|link|share/.test(s)) return "☁️";
  if (/attach|file|zip|pdf|doc/.test(s)) return "📎";
  if (/render|image|visual|drawing|photo|preview/.test(s)) return "🖼";
  if (/send|email|mail|reply|draft/.test(s)) return "✉️";
  if (/schedule|calendar|book|remind|daily/.test(s)) return "📅";
  if (/skip|cancel|no|ignore|dismiss/.test(s)) return "✕";
  if (/yes|approve|confirm|done|proceed/.test(s)) return "✓";
  return "";
}

function QuickChoicesCard({ widget, onSendAction }: {
  widget: InlineQuickChoicesWidget;
  onSendAction: (p: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const useCompactChips =
    widget.options.length <= 4 &&
    widget.options.every((opt) => !opt.subtitle && opt.label.trim().length <= 26);

  const handleSelect = (opt: InlineQuickChoicesWidget["options"][number]) => {
    setPicked(opt.id);
    const val = (opt.value ?? opt.label).trim();
    const prefix = widget.promptPrefix?.trim() ? `${widget.promptPrefix.trim()}: ` : "";
    onSendAction(`${prefix}${val}`);
  };

  if (useCompactChips) {
    return (
      <div className="chat-choices-block">
        {widget.title && <div className="chat-choices-prompt">{widget.title}</div>}
        <div className="chat-reply-chips">
          {widget.options.map((opt) => {
            const active = picked === opt.id;
            const icon = inferChoiceIcon(opt.label);
            return (
              <button
                key={opt.id}
                type="button"
                className={`chat-reply-chip ${active ? "is-picked" : ""}`}
                onClick={() => handleSelect(opt)}
              >
                {icon && <span className="chat-choice-ico" aria-hidden="true">{icon}</span>}
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="chat-choices-block">
      {widget.title && <div className="chat-choices-prompt">{widget.title}</div>}
      <div className="chat-action-list">
        {widget.options.map((opt) => {
          const active = picked === opt.id;
          const icon = inferChoiceIcon(opt.label);
          return (
            <button
              key={opt.id}
              type="button"
              className={`chat-action-row ${active ? "is-picked" : ""}`}
              onClick={() => handleSelect(opt)}
            >
              <span className="chat-action-row-left">
                {icon && <span className="chat-choice-ico" aria-hidden="true">{icon}</span>}
                <span className="chat-action-row-text">
                  <span className="chat-action-row-label">{opt.label}</span>
                  {opt.subtitle && <span className="chat-action-row-sub">{opt.subtitle}</span>}
                </span>
              </span>
              <span className="chat-action-row-chev" aria-hidden="true">
                {active ? "✓" : "›"}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ParametersCard({ widget, onSendAction }: {
  widget: InlineParametersWidget;
  onSendAction: (p: string) => void;
}) {
  const initial = useMemo(() => {
    const rec: Record<string, number> = {};
    for (const p of widget.params) rec[p.id] = p.value;
    return rec;
  }, [widget.params]);

  const [values, setValues] = useState<Record<string, number>>(initial);
  const [applied, setApplied] = useState(false);

  return (
    <div className="inline-widget-card">
      <div className="inline-widget-head">
        <span className="inline-widget-title">{widget.title}</span>
        <span className="tabular" style={{ fontSize: 10.5, color: "var(--agent-accent)", fontWeight: 700 }}>PARAMETERS</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {widget.params.map((p) => {
          const cur = values[p.id] ?? p.value;
          return (
            <label key={p.id} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ color: "var(--ink-secondary)", fontWeight: 600 }}>{p.label}</span>
                <span className="tabular" style={{ fontWeight: 700, color: "var(--agent-accent)" }}>
                  {cur}{p.unit ? ` ${p.unit}` : ""}
                </span>
              </div>
              <input
                type="range"
                min={p.min}
                max={p.max}
                step={p.step ?? 1}
                value={cur}
                onChange={(e) => {
                  setApplied(false);
                  setValues((prev) => ({ ...prev, [p.id]: Number(e.target.value) }));
                }}
                style={{ width: "100%", accentColor: "var(--agent-accent)", cursor: "pointer" }}
              />
            </label>
          );
        })}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          className="neev-btn neev-btn-accent"
          onClick={() => {
            setApplied(true);
            const summary = widget.params
              .map((p) => `${p.label}=${values[p.id] ?? p.value}${p.unit ? p.unit : ""}`)
              .join(", ");
            onSendAction(`Update ${widget.title}: ${summary}`);
          }}
        >
          {applied ? "✓ Applied" : widget.applyLabel || "Apply Parameters"}
        </button>
      </div>
    </div>
  );
}

function ChecklistCard({ widget }: { widget: InlineChecklistWidget }) {
  const doneCount = widget.steps.filter((s) => s.status === "done").length;
  return (
    <div className="inline-widget-card">
      <div className="inline-widget-head">
        <span className="inline-widget-title">{widget.title || "Mission Progress"}</span>
        <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: "var(--pigment-emerald)" }}>
          {doneCount} / {widget.steps.length}
        </span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5 }}>
        {widget.steps.map((s, idx) => (
          <div
            key={`${s.label}-${idx}`}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: s.status === "pending" ? "var(--ink-muted)" : "var(--ink-primary)",
              fontWeight: s.status === "active" ? 700 : 500,
            }}
          >
            <span
              style={{
                color:
                  s.status === "done"
                    ? "var(--pigment-emerald)"
                    : s.status === "active"
                      ? "var(--agent-accent)"
                      : "var(--ink-muted)",
                fontWeight: 800,
              }}
            >
              {s.status === "done" ? "✓" : s.status === "active" ? "◉" : "○"}
            </span>
            <span>{s.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ArtifactStageCard({ widget, onStageTarget }: {
  widget: InlineArtifactWidget;
  onStageTarget?: (pathOrUrl: string, label?: string) => void;
}) {
  return (
    <div className="inline-widget-card" style={{ padding: "10px 14px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <span style={{ fontWeight: 700, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {widget.title}
            </span>
            {widget.badge && (
              <span className="neev-badge tabular" style={{ fontSize: 10 }}>
                {widget.badge}
              </span>
            )}
          </div>
          {widget.subtitle && (
            <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
              {widget.subtitle}
            </div>
          )}
        </div>
        {onStageTarget && (
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            style={{ padding: "5px 12px" }}
            onClick={() => onStageTarget(widget.target, widget.title)}
          >
            {widget.ctaLabel || "Stage →"}
          </button>
        )}
      </div>
    </div>
  );
}

export function InlineAgentWidgetView(props: WidgetProps) {
  const { widget, onSendAction, onStageTarget } = props;
  switch (widget.kind) {
    case "action_gate":
      return <ActionGateCard widget={widget} onSendAction={onSendAction} onStageTarget={onStageTarget} />;
    case "quick_choices":
      return <QuickChoicesCard widget={widget} onSendAction={onSendAction} />;
    case "parameters":
      return <ParametersCard widget={widget} onSendAction={onSendAction} />;
    case "checklist":
      return <ChecklistCard widget={widget} />;
    case "artifact":
      return <ArtifactStageCard widget={widget} onStageTarget={onStageTarget} />;
    default:
      return null;
  }
}
