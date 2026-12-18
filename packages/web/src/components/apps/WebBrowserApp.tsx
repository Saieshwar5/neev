import React, { useEffect, useRef, useState } from "react";
import type { BrowserAgentAction, VisualPin } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, type BrowserFramePayload, type BrowserStatusPayload } from "../../api.ts";
import { PinOverlay } from "../PinOverlay.tsx";

interface Props {
  browser: BrowserStatusPayload;
  pendingUrl?: { id: number; url: string } | null;
  lastAgentAction?: BrowserAgentAction | null;
  onSyncPins?: (pins: VisualPin[]) => void;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

const QUICK_APPS: { label: string; url: string }[] = [
  { label: "Gmail", url: "https://mail.google.com" },
  { label: "Calendar", url: "https://calendar.google.com" },
  { label: "Drive", url: "https://drive.google.com" },
  { label: "GitHub", url: "https://github.com" },
  { label: "Notion", url: "https://www.notion.so" },
  { label: "Linear", url: "https://linear.app" },
  { label: "Figma", url: "https://www.figma.com" },
];

const SPECIAL_KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

export function WebBrowserApp(props: Props) {
  const activeTab = props.browser.tabs.find((t) => t.id === props.browser.activeTabId) ?? props.browser.tabs[0] ?? null;

  const [urlInput, setUrlInput] = useState(activeTab?.url ?? "https://github.com");
  const [frame, setFrame] = useState<BrowserFramePayload | null>(null);
  const [launching, setLaunching] = useState(false);
  const [askingKiran, setAskingKiran] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pinMode, setPinMode] = useState(false);
  const [pins, setPins] = useState<VisualPin[]>([]);
  const [visibleAction, setVisibleAction] = useState<BrowserAgentAction | null>(null);

  useEffect(() => {
    if (!props.lastAgentAction) return;
    setVisibleAction(props.lastAgentAction);
    const t = setTimeout(() => setVisibleAction(null), 3600);
    return () => clearTimeout(t);
  }, [props.lastAgentAction?.id]);

  // Clear pins when switching tabs or navigating
  useEffect(() => {
    setPins([]);
    props.onSyncPins?.([]);
  }, [activeTab?.id, activeTab?.url]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const lastMoveSent = useRef(0);

  // Keep URL bar synced with active tab navigation (unless user is actively editing it)
  useEffect(() => {
    if (activeTab?.url && document.activeElement?.getAttribute("data-neev-urlbar") !== "1") {
      setUrlInput(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Handle quick-open URL requests from HOME Founder Courtyard
  useEffect(() => {
    if (!props.pendingUrl?.url) return;
    void openOrNavigate(props.pendingUrl.url);
  }, [props.pendingUrl?.id]);

  // Subscribe to live JPEG screencast frames over SSE when Chromium is running
  useEffect(() => {
    if (!props.browser.running) {
      setFrame(null);
      return;
    }
    const es = new EventSource("/api/browser/stream");
    es.onmessage = (ev) => {
      try {
        const f = JSON.parse(ev.data) as BrowserFramePayload;
        if (f?.dataBase64) setFrame(f);
      } catch {
        // ignore
      }
    };
    // Also fetch one immediate frame so static pages paint instantly
    void api
      .browserScreenshot(activeTab?.id)
      .then((r) => setFrame(r.frame))
      .catch(() => {});
    return () => es.close();
  }, [props.browser.running, activeTab?.id]);

  // Keep Chromium viewport matched to the Right-Wing canvas size (debounced)
  useEffect(() => {
    if (!props.browser.running || !stageRef.current) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 320 || rect.height < 260) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void api.browserResize(Math.round(rect.width), Math.round(rect.height)).catch(() => {});
      }, 260);
    });
    ro.observe(stageRef.current);
    return () => {
      if (timer) clearTimeout(timer);
      ro.disconnect();
    };
  }, [props.browser.running]);

  async function openOrNavigate(targetUrl: string) {
    setLaunching(true);
    setErrorMsg(null);
    try {
      if (!props.browser.running) {
        await api.browserStart(targetUrl);
      } else if (activeTab) {
        await api.browserNavigate(activeTab.id, targetUrl);
      } else {
        await api.browserOpenTab(targetUrl, { driver: "user" });
      }
      props.onRefresh();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLaunching(false);
    }
  }

  function mapCoords(e: React.MouseEvent | React.WheelEvent): { x: number; y: number } | null {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const vw = frame?.width || props.browser.viewport.width || 1280;
    const vh = frame?.height || props.browser.viewport.height || 800;
    const x = ((e.clientX - rect.left) / rect.width) * vw;
    const y = ((e.clientY - rect.top) / rect.height) * vh;
    return { x: Math.max(0, Math.min(vw, x)), y: Math.max(0, Math.min(vh, y)) };
  }

  async function handleMouseDown(e: React.MouseEvent) {
    if (!activeTab) return;
    stageRef.current?.focus();
    const pt = mapCoords(e);
    if (!pt) return;
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    await api.browserMouse(activeTab.id, { type: "mousePressed", x: pt.x, y: pt.y, button, clickCount: e.detail || 1 });
  }

  async function handleMouseUp(e: React.MouseEvent) {
    if (!activeTab) return;
    const pt = mapCoords(e);
    if (!pt) return;
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    await api.browserMouse(activeTab.id, { type: "mouseReleased", x: pt.x, y: pt.y, button, clickCount: e.detail || 1 });
  }

  function handleMouseMove(e: React.MouseEvent) {
    if (!activeTab) return;
    const now = Date.now();
    if (now - lastMoveSent.current < 75) return;
    lastMoveSent.current = now;
    const pt = mapCoords(e);
    if (!pt) return;
    void api.browserMouse(activeTab.id, { type: "mouseMoved", x: pt.x, y: pt.y }).catch(() => {});
  }

  function handleWheel(e: React.WheelEvent) {
    if (!activeTab) return;
    const pt = mapCoords(e);
    if (!pt) return;
    void api
      .browserMouse(activeTab.id, { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: e.deltaX, deltaY: e.deltaY })
      .catch(() => {});
  }

  async function handleKeyDown(e: React.KeyboardEvent) {
    if (!activeTab) return;
    if (e.altKey) return; // keep Neev global Alt+* shortcuts working!
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") return; // keep Neev search shortcut

    e.preventDefault();
    e.stopPropagation();

    const modifiers = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      await api.browserText(activeTab.id, e.key);
      return;
    }
    const vk = SPECIAL_KEY_CODES[e.key] ?? 0;
    await api.browserKey(activeTab.id, {
      type: "keyDown",
      key: e.key,
      code: e.code,
      modifiers,
      windowsVirtualKeyCode: vk || undefined,
    });
    await api.browserKey(activeTab.id, {
      type: "keyUp",
      key: e.key,
      code: e.code,
      modifiers,
      windowsVirtualKeyCode: vk || undefined,
    });
  }

  async function handlePaste(e: React.ClipboardEvent) {
    if (!activeTab) return;
    const txt = e.clipboardData.getData("text/plain");
    if (!txt) return;
    e.preventDefault();
    await api.browserText(activeTab.id, txt);
  }

  async function handleAskKiranAboutPage() {
    if (!activeTab) return;
    if (activeTab.private) {
      setErrorMsg("This tab is marked Private — turn off Private to share page context with Kiran.");
      return;
    }
    setAskingKiran(true);
    setErrorMsg(null);
    try {
      const res = await api.browserReadPage(activeTab.id);
      const s = res.snapshot;
      props.onDraftToChat(
        `I am looking at "${s.title}" (${s.url}) in the Shared Browser. Summarize the key information and suggest what we should do next:\n\n${s.text.slice(0, 1600)}`,
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setAskingKiran(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", padding: "36px 12px 12px" }}>
      {/* TOP QUICK-LAUNCH + TAB STRIP */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
          <span className="tabular" style={{ fontSize: 10.5, fontWeight: 800, color: "var(--ink-muted)", marginRight: 2 }}>
            REAL APPS:
          </span>
          {QUICK_APPS.map((qa) => (
            <button
              key={qa.label}
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "2px 7px", fontSize: 11 }}
              onClick={() => openOrNavigate(qa.url)}
              disabled={launching}
            >
              {qa.label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="neev-badge tabular" style={{ fontSize: 10 }}>
            <StatusDot tone={props.browser.running ? "emerald" : "turmeric"} />
            {props.browser.running ? "Real Chromium (Pipe CDP)" : props.browser.available ? "Ready to Launch" : "Chromium Not Found"}
          </span>
        </div>
      </div>

      {errorMsg && (
        <div
          className="neev-card-quiet"
          style={{
            padding: "7px 10px",
            marginBottom: 6,
            fontSize: 11.5,
            color: "var(--danger-crimson)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{errorMsg}</span>
          <button className="micro-action-btn" onClick={() => setErrorMsg(null)}>
            ✕
          </button>
        </div>
      )}

      {/* LAUNCHPAD WHEN CHROMIUM IS NOT RUNNING YET */}
      {!props.browser.running ? (
        <div
          className="neev-card-quiet"
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 28,
            textAlign: "center",
            gap: 14,
          }}
        >
          <SectionLabel>Shared Real Chromium · Persistent Profile · Zero Open Debug Ports</SectionLabel>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Real Web Apps, Side-by-Side with Kiran</h2>
          <p style={{ margin: 0, maxWidth: 480, fontSize: 13.5, color: "var(--ink-secondary)", lineHeight: 1.6 }}>
            Open real <b>Gmail</b>, <b>Google Calendar</b>, <b>Drive</b>, <b>GitHub</b>, <b>Notion</b>, <b>Figma</b>, or any
            web tool inside Neev using your real Chromium engine. Sign-ins persist locally, you can click <b>Take Over</b>{" "}
            anytime, or hand control to Kiran to co-work live.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
            <button
              className="neev-btn neev-btn-accent"
              disabled={launching || !props.browser.available}
              onClick={() => openOrNavigate("https://github.com")}
            >
              {launching ? "Booting Real Chromium…" : "Launch Shared Browser"}
            </button>
            <button
              className="neev-btn"
              disabled={launching || !props.browser.available}
              onClick={() => openOrNavigate("https://mail.google.com")}
            >
              Open Real Gmail
            </button>
            <button
              className="neev-btn"
              disabled={launching || !props.browser.available}
              onClick={() => openOrNavigate("https://calendar.google.com")}
            >
              Open Real Calendar
            </button>
          </div>
          <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            Engine: {props.browser.binaryPath ?? "none detected"} · Profile: ~/neev/browser-profile
          </div>
        </div>
      ) : (
        /* LIVE CHROMIUM CHROME + INTERACTIVE SCREENCAST VIEWPORT */
        <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, gap: 6 }}>
          {/* TAB BAR */}
          <div style={{ display: "flex", alignItems: "center", gap: 4, overflowX: "auto", paddingBottom: 2 }}>
            {props.browser.tabs.map((tab) => (
              <div
                key={tab.id}
                onClick={() => void api.browserSelectTab(tab.id).then(() => props.onRefresh())}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 8px",
                  borderRadius: 4,
                  border: tab.active ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                  background: tab.active ? "var(--bg-elevated)" : "var(--bg-surface)",
                  fontSize: 11.5,
                  fontWeight: tab.active ? 800 : 600,
                  cursor: "pointer",
                  maxWidth: 190,
                  flexShrink: 0,
                }}
              >
                {tab.private && <span title="Private tab (hidden from Kiran)">🔒</span>}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {tab.title || tab.url}
                </span>
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{ padding: "0 3px", fontSize: 10 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    void api.browserCloseTab(tab.id).then(() => props.onRefresh());
                  }}
                  title="Close tab"
                >
                  ✕
                </button>
              </div>
            ))}
            <button
              type="button"
              className="neev-btn"
              style={{ padding: "3px 8px", fontSize: 11.5, flexShrink: 0 }}
              onClick={() => void api.browserOpenTab("https://www.google.com", { driver: "user" }).then(() => props.onRefresh())}
              title="Open new tab"
            >
              +
            </button>
          </div>

          {/* ADDRESS BAR + TAKE OVER / PRIVATE / ASK KIRAN CONTROLS */}
          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <button
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "4px 7px" }}
              onClick={() => activeTab && void api.browserNavAction(activeTab.id, "back")}
              title="Back"
            >
              ◀
            </button>
            <button
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "4px 7px" }}
              onClick={() => activeTab && void api.browserNavAction(activeTab.id, "forward")}
              title="Forward"
            >
              ▶
            </button>
            <button
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "4px 7px" }}
              onClick={() => activeTab && void api.browserNavAction(activeTab.id, "reload")}
              title="Reload"
            >
              ↻
            </button>

            <form
              style={{ flex: "1 1 180px", display: "flex" }}
              onSubmit={(e) => {
                e.preventDefault();
                if (urlInput.trim()) void openOrNavigate(urlInput.trim());
              }}
            >
              <input
                data-neev-urlbar="1"
                className="neev-input"
                style={{ padding: "4px 9px", fontSize: 12 }}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Enter URL or search…"
              />
            </form>

            {activeTab && (
              <>
                <button
                  type="button"
                  className={`neev-btn ${activeTab.driver === "user" ? "neev-btn-accent" : ""}`}
                  style={{ padding: "4px 9px", fontSize: 11 }}
                  onClick={() =>
                    void api
                      .browserSetDriver(activeTab.id, activeTab.driver === "user" ? "agent" : "user")
                      .then(() => props.onRefresh())
                  }
                  title="Toggle whether You or Kiran currently drives this tab"
                >
                  {activeTab.driver === "user" ? "● You Driving (Hand to Kiran)" : "● Kiran Driving (Take Over)"}
                </button>
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{
                    border: "1px solid var(--border-subtle)",
                    padding: "4px 7px",
                    background: activeTab.private ? "var(--ink-primary)" : undefined,
                    color: activeTab.private ? "var(--ink-inverse)" : undefined,
                  }}
                  onClick={() => void api.browserSetPrivate(activeTab.id, !activeTab.private).then(() => props.onRefresh())}
                  title="Private tab: blocks Kiran from reading or taking screenshots of this tab"
                >
                  {activeTab.private ? "🔒 Private" : "🔓 Shared"}
                </button>
                <button
                  type="button"
                  className={`micro-action-btn ${pinMode ? "neev-btn-accent" : ""}`}
                  style={{
                    border: pinMode ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                    padding: "4px 8px",
                    background: pinMode ? "var(--agent-accent)" : undefined,
                    color: pinMode ? "#FAF7F1" : undefined,
                    fontWeight: pinMode ? 800 : undefined,
                  }}
                  disabled={activeTab.private}
                  onClick={() => setPinMode((v) => !v)}
                  title="Pin Mode: click or drag boxes on the live webpage to point Kiran to exact UI elements"
                >
                  {pinMode ? `🎯 Pinning (${pins.length})` : "🎯 Pin"}
                </button>
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{ border: "1px solid var(--border-subtle)", padding: "4px 8px" }}
                  disabled={askingKiran || activeTab.private}
                  onClick={handleAskKiranAboutPage}
                  title="Send current page context to Kiran in Left Wing Chat"
                >
                  {askingKiran ? "Reading…" : "Ask Kiran ↳"}
                </button>
              </>
            )}
          </div>

          {/* LIVE INTERACTIVE CHROMIUM VIEWPORT */}
          <div
            ref={stageRef}
            tabIndex={0}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onContextMenu={(e) => e.preventDefault()}
            style={{
              flex: 1,
              minHeight: 0,
              position: "relative",
              borderRadius: 6,
              border: activeTab?.driver === "agent" ? "2px solid var(--agent-accent)" : "1.5px solid var(--border-strong)",
              background: "#12100E",
              overflow: "hidden",
              outline: "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {frame ? (
              <div style={{ position: "relative", width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <img
                  ref={imgRef}
                  src={`data:image/jpeg;base64,${frame.dataBase64}`}
                  alt={activeTab?.title ?? "Shared Browser"}
                  draggable={false}
                  onMouseDown={pinMode ? undefined : handleMouseDown}
                  onMouseUp={pinMode ? undefined : handleMouseUp}
                  onMouseMove={pinMode ? undefined : handleMouseMove}
                  onWheel={pinMode ? undefined : handleWheel}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                    cursor: pinMode ? "crosshair" : "pointer",
                    userSelect: "none",
                  }}
                />

                {/* Universal Point, Circle & Speak Overlay */}
                <PinOverlay
                  active={pinMode && !activeTab?.private}
                  pins={pins}
                  sourceLabel={`Shared Browser (${activeTab?.title || activeTab?.url || "active tab"})`}
                  captureBaseElement={() => imgRef.current}
                  onInspectPoint={async (nx, ny) => {
                    const vw = frame.width || props.browser.viewport.width || 1280;
                    const vh = frame.height || props.browser.viewport.height || 800;
                    const res = await api.browserInspectPoint(nx * vw, ny * vh, activeTab?.id);
                    if (!res.element?.found) return null;
                    return {
                      tag: res.element.tag,
                      text: res.element.text,
                      selector: res.element.selector,
                    };
                  }}
                  onChangePins={(next) => {
                    setPins(next);
                    props.onSyncPins?.(next);
                  }}
                  onSendToKiran={(prompt) => {
                    props.onDraftToChat(prompt);
                    setPinMode(false);
                  }}
                  onExit={() => setPinMode(false)}
                />

                {/* Live Agent Cursor & Click Ripple */}
                {visibleAction && visibleAction.kind === "click" && typeof visibleAction.x === "number" && typeof visibleAction.y === "number" && (
                  <div
                    style={{
                      position: "absolute",
                      left: `${(visibleAction.x / (visibleAction.viewportWidth || frame.width || 1280)) * 100}%`,
                      top: `${(visibleAction.y / (visibleAction.viewportHeight || frame.height || 800)) * 100}%`,
                      pointerEvents: "none",
                      zIndex: 20,
                      transform: "translate(-50%, -50%)",
                    }}
                  >
                    <div className="agent-click-ripple" />
                    <div
                      style={{
                        position: "relative",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "3px 8px",
                        borderRadius: 999,
                        background: "var(--agent-accent)",
                        color: "#FAF7F1",
                        border: "1.5px solid #1A1614",
                        boxShadow: "0 2px 0 #1A1614",
                        fontSize: 10.5,
                        fontWeight: 800,
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span>K</span>
                      <span>{visibleAction.label}</span>
                    </div>
                  </div>
                )}

                {visibleAction && visibleAction.kind !== "click" && (
                  <div
                    style={{
                      position: "absolute",
                      top: 10,
                      right: 10,
                      zIndex: 20,
                      pointerEvents: "none",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 10px",
                      borderRadius: 4,
                      background: "var(--agent-accent)",
                      color: "#FAF7F1",
                      border: "1.5px solid #1A1614",
                      boxShadow: "0 2px 0 #1A1614",
                      fontSize: 11,
                      fontWeight: 800,
                    }}
                  >
                    <span>● Kiran:</span>
                    <span>{visibleAction.label}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="tabular" style={{ color: "#FAF7F1", fontSize: 12.5, opacity: 0.8 }}>
                Rendering live Chromium frame…
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
