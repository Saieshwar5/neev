import React, { useState } from "react";

export interface ChatCardsPrimitive {
  kind: "cards";
  cardKind?: "shopping" | "jobs" | "events" | "dining" | "general";
  title: string;
  subtitle?: string;
  filters?: string[];
  items: Array<{
    id: string;
    title: string;
    brand?: string;
    imageUrl?: string;
    price?: string;
    mrp?: string;
    discount?: string;
    rating?: string;
    store?: string;
    badge?: string;
    badgeTone?: "accent" | "sage" | "ochre";
    meta?: string;
    why?: string;
    url?: string;
    recommended?: boolean;
    actionLabel?: string;
  }>;
}

export interface ChatItineraryPrimitive {
  kind: "itinerary";
  title: string;
  subtitle?: string;
  items: Array<{
    id: string;
    title: string;
    badge?: string;
    badgeTone?: "accent" | "sage" | "ochre";
    departTime?: string;
    departPlace?: string;
    arriveTime?: string;
    arrivePlace?: string;
    duration?: string;
    price?: string;
    availability?: string;
    slots?: Array<{ label: string; value: string }>;
    url?: string;
    actionLabel?: string;
  }>;
}

export interface ChatFormPrimitive {
  kind: "form";
  title: string;
  subtitle?: string;
  prefilledSummary?: string;
  saveToMemoryDefault?: boolean;
  submitLabel?: string;
  fields: Array<{
    id: string;
    label: string;
    placeholder?: string;
    defaultValue?: string;
    type?: "text" | "number" | "email" | "select";
    options?: string[];
  }>;
}

export interface ChatTrackerPrimitive {
  kind: "tracker";
  title: string;
  subtitle?: string;
  items: Array<{
    id: string;
    title: string;
    subtitle?: string;
    statusBadge?: string;
    badgeTone?: "accent" | "sage" | "ochre";
    steps?: Array<{ label: string; state: "done" | "active" | "pending" }>;
    actions?: Array<{ label: string; prompt: string; primary?: boolean }>;
  }>;
}

export type ChatPrimitivePayload =
  | ChatCardsPrimitive
  | ChatItineraryPrimitive
  | ChatFormPrimitive
  | ChatTrackerPrimitive;

function toneColors(tone?: "accent" | "sage" | "ochre"): { bg: string; fg: string } {
  if (tone === "sage") return { bg: "var(--emerald-soft)", fg: "var(--pigment-emerald)" };
  if (tone === "ochre") return { bg: "rgba(169, 126, 56, 0.14)", fg: "#9A7230" };
  return { bg: "var(--agent-accent-soft)", fg: "var(--agent-accent)" };
}

function ProductImage(props: { src?: string; alt: string; cardKind?: string }) {
  const [failed, setFailed] = useState(false);
  if (props.src && !failed && /^https?:\/\//i.test(props.src)) {
    return (
      <img
        src={props.src}
        alt={props.alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        style={{
          maxWidth: "100%",
          maxHeight: 132,
          objectFit: "contain",
          borderRadius: 10,
          display: "block",
        }}
      />
    );
  }
  const icon =
    props.cardKind === "shopping"
      ? "🛍️"
      : props.cardKind === "jobs"
        ? "💼"
        : props.cardKind === "events"
          ? "🎟️"
          : props.cardKind === "dining"
            ? "🍽️"
            : "✨";
  return <span style={{ fontSize: 34, opacity: 0.78 }}>{icon}</span>;
}

export function ChatPrimitiveCard(props: {
  primitive: ChatPrimitivePayload;
  onSendAction: (prompt: string) => void;
}) {
  const { primitive, onSendAction } = props;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeFilter, setActiveFilter] = useState<string>("all");
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    if (primitive.kind !== "form") return {};
    const init: Record<string, string> = {};
    for (const f of primitive.fields) init[f.id] = f.defaultValue ?? "";
    return init;
  });
  const [saveToMemory, setSaveToMemory] = useState(
    primitive.kind === "form" ? primitive.saveToMemoryDefault !== false : true,
  );
  const [formSubmitted, setFormSubmitted] = useState(false);

  const markSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const shellStyle: React.CSSProperties = {
    width: "100%",
    maxWidth: 680,
    background: "var(--bg-surface)",
    border: "1px solid var(--glass-border-outer)",
    borderRadius: 18,
    padding: "14px 16px 16px",
    boxShadow: "0 8px 24px rgba(34, 31, 28, 0.06)",
    display: "flex",
    flexDirection: "column",
    gap: 12,
  };

  if (primitive.kind === "cards") {
    const stores = [...new Set(primitive.items.map((i) => i.store).filter(Boolean) as string[])];
    const filterList = primitive.filters?.length ? primitive.filters : stores.length >= 2 ? stores : [];
    const visibleItems =
      activeFilter === "all"
        ? primitive.items
        : primitive.items.filter(
            (i) =>
              (i.store && i.store.toLowerCase() === activeFilter.toLowerCase()) ||
              (i.badge && i.badge.toLowerCase().includes(activeFilter.toLowerCase())),
          );

    return (
      <div style={shellStyle}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: '"Iowan Old Style", Georgia, serif', fontSize: 15.5, fontWeight: 700, color: "var(--ink-primary)" }}>
              {primitive.title}
            </div>
            {primitive.subtitle && (
              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>{primitive.subtitle}</div>
            )}
          </div>
          {filterList.length > 0 && (
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              <button
                type="button"
                className={`stage-pill-action ${activeFilter === "all" ? "is-accent" : ""}`}
                style={{ fontSize: 11, padding: "3px 10px" }}
                onClick={() => setActiveFilter("all")}
              >
                All ({primitive.items.length})
              </button>
              {filterList.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`stage-pill-action ${activeFilter === f ? "is-accent" : ""}`}
                  style={{ fontSize: 11, padding: "3px 10px" }}
                  onClick={() => setActiveFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 11 }}>
          {visibleItems.map((item) => {
            const isSel = selectedIds.has(item.id);
            const hasMedia = Boolean(item.imageUrl) || primitive.cardKind === "shopping";
            const t = toneColors(item.badgeTone);
            return (
              <div
                key={item.id}
                style={{
                  background: isSel
                    ? "linear-gradient(180deg, var(--bg-surface) 0%, var(--emerald-soft) 100%)"
                    : "var(--bg-canvas)",
                  border: isSel
                    ? "1.5px solid var(--pigment-emerald)"
                    : item.recommended
                      ? "1.5px solid var(--agent-accent)"
                      : "1px solid var(--glass-border-outer)",
                  borderRadius: 15,
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                {hasMedia && (
                  <div
                    style={{
                      height: 140,
                      background: "#FFFFFF",
                      borderBottom: "1px solid var(--glass-border-outer)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      position: "relative",
                      padding: 10,
                    }}
                  >
                    {item.badge && (
                      <span
                        style={{
                          position: "absolute",
                          top: 8,
                          left: 8,
                          fontSize: 10,
                          fontWeight: 750,
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: item.recommended ? "var(--agent-accent)" : t.bg,
                          color: item.recommended ? "#FFFFFF" : t.fg,
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                    {item.store && (
                      <span
                        style={{
                          position: "absolute",
                          top: 8,
                          right: 8,
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "var(--bg-well)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {item.store}
                      </span>
                    )}
                    <ProductImage src={item.imageUrl} alt={item.title} cardKind={primitive.cardKind} />
                  </div>
                )}

                <div style={{ padding: 11, display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                  {!hasMedia && (item.badge || item.store) && (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      {item.badge && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 750,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: t.bg,
                            color: t.fg,
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                      {item.store && (
                        <span style={{ fontSize: 10.5, fontWeight: 650, color: "var(--ink-muted)" }}>{item.store}</span>
                      )}
                    </div>
                  )}

                  {item.brand && (
                    <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-muted)" }}>
                      {item.brand}
                    </div>
                  )}
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-primary)", lineHeight: 1.32 }}>
                    {item.title}
                  </div>

                  {(item.price || item.mrp || item.discount) && (
                    <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                      {item.price && (
                        <span className="tabular" style={{ fontSize: 15.5, fontWeight: 800, color: "var(--ink-primary)" }}>
                          {item.price}
                        </span>
                      )}
                      {item.mrp && (
                        <span className="tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)", textDecoration: "line-through" }}>
                          {item.mrp}
                        </span>
                      )}
                      {item.discount && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: "var(--pigment-emerald)",
                            background: "var(--emerald-soft)",
                            padding: "1px 6px",
                            borderRadius: 999,
                          }}
                        >
                          {item.discount}
                        </span>
                      )}
                    </div>
                  )}

                  {(item.rating || item.meta) && (
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 11, color: "var(--ink-muted)" }}>
                      {item.rating && <span style={{ fontWeight: 650, color: "var(--ink-secondary)" }}>{item.rating}</span>}
                      {item.meta && <span style={{ color: "var(--pigment-emerald)", fontWeight: 600 }}>{item.meta}</span>}
                    </div>
                  )}

                  {item.why && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-secondary)",
                        background: "var(--bg-well)",
                        padding: "6px 8px",
                        borderRadius: 9,
                        lineHeight: 1.4,
                        flex: 1,
                      }}
                    >
                      {item.why}
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                    <button
                      type="button"
                      className={`neev-btn ${isSel ? "" : "neev-btn-accent"}`}
                      style={{
                        flex: 1,
                        padding: "7px 10px",
                        fontSize: 12,
                        ...(isSel ? { background: "var(--pigment-emerald)", color: "#fff", borderColor: "var(--pigment-emerald)" } : {}),
                      }}
                      onClick={() => {
                        markSelected(item.id);
                        const detail = [item.brand, item.title, item.price ? `(${item.price})` : "", item.store ? `on ${item.store}` : "", item.url ? `— ${item.url}` : ""]
                          .filter(Boolean)
                          .join(" ");
                        onSendAction(`I choose: ${detail}`);
                      }}
                    >
                      {isSel ? "✓ Selected" : item.actionLabel || "Choose This"}
                    </button>
                    {item.url && /^https?:\/\//i.test(item.url) && (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="neev-btn"
                        style={{ padding: "7px 9px", fontSize: 11.5, textDecoration: "none" }}
                        title="Open product page"
                      >
                        ↗
                      </a>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (primitive.kind === "itinerary") {
    return (
      <div style={shellStyle}>
        <div>
          <div style={{ fontFamily: '"Iowan Old Style", Georgia, serif', fontSize: 15.5, fontWeight: 700, color: "var(--ink-primary)" }}>
            {primitive.title}
          </div>
          {primitive.subtitle && (
            <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>{primitive.subtitle}</div>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          {primitive.items.map((item) => {
            const isSel = selectedIds.has(item.id);
            const t = toneColors(item.badgeTone);
            return (
              <div
                key={item.id}
                style={{
                  background: isSel ? "var(--emerald-soft)" : "var(--bg-canvas)",
                  border: isSel ? "1.5px solid var(--pigment-emerald)" : "1px solid var(--glass-border-outer)",
                  borderRadius: 14,
                  padding: "12px 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {item.badge && (
                        <span style={{ fontSize: 10, fontWeight: 750, padding: "2px 8px", borderRadius: 999, background: t.bg, color: t.fg }}>
                          {item.badge}
                        </span>
                      )}
                      <strong style={{ fontSize: 13.5, color: "var(--ink-primary)" }}>{item.title}</strong>
                    </div>
                    {(item.departTime || item.arriveTime) && (
                      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 7 }}>
                        <div>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 800, color: "var(--ink-primary)" }}>{item.departTime}</div>
                          {item.departPlace && <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>{item.departPlace}</div>}
                        </div>
                        <div style={{ flex: 1, textAlign: "center", fontSize: 11, color: "var(--ink-muted)", borderBottom: "1.5px solid var(--glass-border-outer)", paddingBottom: 3 }}>
                          {item.duration || "→"}
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 800, color: "var(--ink-primary)" }}>{item.arriveTime}</div>
                          {item.arrivePlace && <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>{item.arrivePlace}</div>}
                        </div>
                      </div>
                    )}
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    {item.price && <div className="tabular" style={{ fontSize: 16, fontWeight: 800, color: "var(--ink-primary)" }}>{item.price}</div>}
                    {item.availability && <div style={{ fontSize: 11, color: "var(--pigment-emerald)", fontWeight: 600 }}>{item.availability}</div>}
                    {(!item.slots || item.slots.length === 0) && (
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        style={{ marginTop: 6, padding: "6px 12px", fontSize: 12 }}
                        onClick={() => {
                          markSelected(item.id);
                          onSendAction(`Select option: ${item.title}${item.price ? ` (${item.price})` : ""}${item.url ? ` — ${item.url}` : ""}`);
                        }}
                      >
                        {isSel ? "✓ Selected" : item.actionLabel || "Select"}
                      </button>
                    )}
                  </div>
                </div>
                {item.slots && item.slots.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {item.slots.map((slot) => {
                      const slotKey = `${item.id}:${slot.value}`;
                      const slotSel = selectedIds.has(slotKey);
                      return (
                        <button
                          key={slotKey}
                          type="button"
                          className={`stage-pill-action ${slotSel ? "is-accent" : ""}`}
                          style={{ fontSize: 11.5, padding: "4px 11px" }}
                          onClick={() => {
                            markSelected(item.id);
                            markSelected(slotKey);
                            onSendAction(`Select slot: ${item.title} — ${slot.label} (${slot.value})`);
                          }}
                        >
                          {slotSel ? `✓ ${slot.label}` : slot.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (primitive.kind === "form") {
    if (formSubmitted) {
      return (
        <div
          style={{
            ...shellStyle,
            borderColor: "var(--pigment-emerald)",
            background: "linear-gradient(180deg, var(--bg-surface) 0%, var(--emerald-soft) 100%)",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: "var(--pigment-emerald)" }}>
            ✅ Submitted "{primitive.title}" — Tony is continuing in the background.
          </div>
        </div>
      );
    }
    return (
      <form
        style={shellStyle}
        onSubmit={(e) => {
          e.preventDefault();
          setFormSubmitted(true);
          const lines = primitive.fields.map((f) => `- ${f.label}: ${formValues[f.id] ?? ""}`);
          const memNote = saveToMemory ? "\n(Please save these answers to Memory for future use.)" : "";
          onSendAction(`Submitted "${primitive.title}":\n${lines.join("\n")}${memNote}`);
        }}
      >
        <div>
          <div style={{ fontFamily: '"Iowan Old Style", Georgia, serif', fontSize: 15.5, fontWeight: 700, color: "var(--ink-primary)" }}>
            {primitive.title}
          </div>
          {primitive.subtitle && (
            <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>{primitive.subtitle}</div>
          )}
        </div>
        {primitive.prefilledSummary && (
          <div
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--pigment-emerald)",
              background: "var(--emerald-soft)",
              padding: "7px 10px",
              borderRadius: 10,
            }}
          >
            ✅ Already filled from Memory: {primitive.prefilledSummary}
          </div>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
          {primitive.fields.map((f) => (
            <label key={f.id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--ink-secondary)" }}>{f.label}</span>
              {f.type === "select" && f.options?.length ? (
                <select
                  value={formValues[f.id] ?? ""}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, [f.id]: e.target.value }))}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 10,
                    border: "1px solid var(--glass-border-outer)",
                    background: "var(--bg-canvas)",
                    color: "var(--ink-primary)",
                    fontSize: 13,
                  }}
                >
                  {f.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.type || "text"}
                  value={formValues[f.id] ?? ""}
                  placeholder={f.placeholder || ""}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, [f.id]: e.target.value }))}
                  required
                  style={{
                    padding: "8px 10px",
                    borderRadius: 10,
                    border: "1px solid var(--glass-border-outer)",
                    background: "var(--bg-canvas)",
                    color: "var(--ink-primary)",
                    fontSize: 13,
                  }}
                />
              )}
            </label>
          ))}
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 11.5, color: "var(--ink-muted)", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={saveToMemory}
            onChange={(e) => setSaveToMemory(e.target.checked)}
            style={{ accentColor: "var(--agent-accent)" }}
          />
          <span>Remember these answers in Memory for next time</span>
        </label>
        <div>
          <button type="submit" className="neev-btn neev-btn-accent" style={{ padding: "8px 15px", fontSize: 12.5 }}>
            {primitive.submitLabel || "Submit & Continue"} →
          </button>
        </div>
      </form>
    );
  }

  // primitive.kind === "tracker"
  return (
    <div style={shellStyle}>
      <div>
        <div style={{ fontFamily: '"Iowan Old Style", Georgia, serif', fontSize: 15.5, fontWeight: 700, color: "var(--ink-primary)" }}>
          {primitive.title}
        </div>
        {primitive.subtitle && (
          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>{primitive.subtitle}</div>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
        {primitive.items.map((item) => {
          const t = toneColors(item.badgeTone);
          return (
            <div
              key={item.id}
              style={{
                background: "var(--bg-canvas)",
                border: "1px solid var(--glass-border-outer)",
                borderRadius: 14,
                padding: "12px 14px",
                display: "flex",
                flexDirection: "column",
                gap: 9,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div>
                  <strong style={{ fontSize: 13.5, color: "var(--ink-primary)" }}>{item.title}</strong>
                  {item.subtitle && <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>{item.subtitle}</div>}
                </div>
                {item.statusBadge && (
                  <span style={{ fontSize: 10.5, fontWeight: 700, padding: "3px 9px", borderRadius: 999, background: t.bg, color: t.fg }}>
                    {item.statusBadge}
                  </span>
                )}
              </div>
              {item.steps && item.steps.length > 0 && (
                <div style={{ display: "grid", gridTemplateColumns: `repeat(${item.steps.length}, 1fr)`, gap: 6 }}>
                  {item.steps.map((st, idx) => (
                    <div key={idx} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div
                        style={{
                          height: 6,
                          borderRadius: 999,
                          background:
                            st.state === "done"
                              ? "var(--pigment-emerald)"
                              : st.state === "active"
                                ? "var(--agent-accent)"
                                : "var(--glass-border-outer)",
                        }}
                      />
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: st.state === "active" ? 750 : 600,
                          color:
                            st.state === "done"
                              ? "var(--pigment-emerald)"
                              : st.state === "active"
                                ? "var(--agent-accent)"
                                : "var(--ink-muted)",
                        }}
                      >
                        {st.label}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {item.actions && item.actions.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {item.actions.map((act, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className={`neev-btn ${act.primary ? "neev-btn-accent" : ""}`}
                      style={{ padding: "6px 12px", fontSize: 12 }}
                      onClick={() => onSendAction(act.prompt)}
                    >
                      {act.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
