import React, { useEffect, useRef, useState } from "react";
import { SectionLabel } from "@neev/ui-kit";
import { api, type CustomAppManifestPayload } from "../../api.ts";

interface Props {
  apps: CustomAppManifestPayload[];
  theme: "limestone" | "basalt";
  neevHome: string;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

const APP_IDEAS: { label: string; prompt: string }[] = [
  {
    label: "Release War Room",
    prompt:
      "Build a bespoke custom app using `app_create_or_update` (id: 'release-war-room', name: 'Release War Room', icon: '🚀') that tracks my release checklist, environments, and rollback notes with persistent state via window.neevBridge.",
  },
  {
    label: "Outreach & Investor CRM",
    prompt:
      "Build a bespoke custom app using `app_create_or_update` (id: 'founder-crm', name: 'Founder Outreach CRM', icon: '◈') with a clean 4-stage pipeline (Lead, Contacted, Meeting, Won), add/move deals, and 1-click 'Draft Follow-Up' via window.neevBridge.askKiran().",
  },
  {
    label: "Pricing & Tier Matrix",
    prompt:
      "Build a bespoke custom app using `app_create_or_update` (id: 'pricing-matrix', name: 'SaaS Pricing Simulator', icon: '◎') with editable Free/Pro/Team tiers, conversion sliders, and live MRR/ARR projection persisted via window.neevBridge.",
  },
];

export function AppsPlatformView(props: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(() => props.apps[0]?.id ?? null);
  const [bundleHtml, setBundleHtml] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [editingCode, setEditingCode] = useState(false);
  const [codeDraft, setCodeDraft] = useState("");
  const [savingCode, setSavingCode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeApp = props.apps.find((a) => a.id === selectedId) ?? props.apps[0] ?? null;

  useEffect(() => {
    if (!activeApp && props.apps[0]) {
      setSelectedId(props.apps[0].id);
    }
  }, [props.apps, activeApp]);

  async function compileAndMount(appId: string) {
    setCompiling(true);
    setNotice(null);
    try {
      const res = await api.appsBundle(appId, props.theme);
      setBundleHtml(res.html);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
      setBundleHtml(null);
    } finally {
      setCompiling(false);
    }
  }

  useEffect(() => {
    if (!activeApp) {
      setBundleHtml(null);
      return;
    }
    setEditingCode(false);
    void compileAndMount(activeApp.id);
  }, [activeApp?.id, activeApp?.updatedAt, props.theme]);

  // Host side of `window.neevBridge` postMessage protocol
  useEffect(() => {
    const onMessage = async (ev: MessageEvent) => {
      const msg = ev.data as {
        source?: string;
        appId?: string;
        reqId?: string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (!msg || msg.source !== "neev-app" || !msg.reqId || !msg.appId) return;
      const win = iframeRef.current?.contentWindow;
      const reply = (payload: { result?: unknown; error?: string }) => {
        win?.postMessage({ source: "neev-host", reqId: msg.reqId, ...payload }, "*");
      };
      try {
        if (msg.method === "getState") {
          const out = await api.appsGetState(msg.appId);
          reply({ result: out.state });
        } else if (msg.method === "setState") {
          const st = (msg.params?.state ?? {}) as Record<string, unknown>;
          await api.appsSetState(msg.appId, st);
          reply({ result: { ok: true } });
        } else if (msg.method === "sync") {
          const out = await api.appsSync(msg.appId);
          reply({ result: out.data });
        } else if (msg.method === "askKiran") {
          const prompt = String(msg.params?.prompt ?? "").trim();
          if (prompt) props.onDraftToChat(prompt);
          reply({ result: { ok: true } });
        } else if (msg.method === "createTask") {
          const title = String(msg.params?.title ?? "").trim();
          if (title) {
            await api.createTask(title, msg.params?.priority === "high" ? "high" : "medium");
            props.onRefresh();
          }
          reply({ result: { ok: true } });
        } else {
          reply({ error: `Unknown bridge method: ${msg.method}` });
        }
      } catch (err) {
        reply({ error: err instanceof Error ? err.message : String(err) });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [props.onDraftToChat, props.onRefresh]);

  async function openCodeEditor() {
    if (!activeApp) return;
    const src = await api.appsSource(activeApp.id);
    setCodeDraft(src.code);
    setEditingCode(true);
  }

  async function saveCodeAndRecompile() {
    if (!activeApp) return;
    setSavingCode(true);
    try {
      await api.appsSave({
        id: activeApp.id,
        name: activeApp.name,
        description: activeApp.description,
        category: activeApp.category,
        icon: activeApp.icon,
        entryFile: activeApp.entryFile === "index.html" ? "index.html" : "App.tsx",
        code: codeDraft,
      });
      setEditingCode(false);
      await compileAndMount(activeApp.id);
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingCode(false);
    }
  }

  return (
    <div className="right-viewport">
      {/* HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Living Software Runtime · esbuild (~50ms) · ~/neev/apps/</SectionLabel>
          <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>Custom Company Apps</h2>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {APP_IDEAS.map((idea) => (
            <button
              key={idea.label}
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", padding: "4px 8px" }}
              onClick={() => props.onDraftToChat(idea.prompt)}
            >
              + {idea.label}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div className="neev-card-quiet" style={{ padding: "8px 12px", fontSize: 12, fontWeight: 600, display: "flex", justifyContent: "space-between" }}>
          <span>{notice}</span>
          <button className="micro-action-btn" onClick={() => setNotice(null)}>✕</button>
        </div>
      )}

      {/* INSTALLED BESPOKE APPS SWITCHER */}
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
        {props.apps.map((app) => {
          const active = app.id === activeApp?.id;
          return (
            <button
              key={app.id}
              type="button"
              onClick={() => setSelectedId(app.id)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "6px 11px",
                borderRadius: 4,
                border: active ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                background: active ? "var(--bg-elevated)" : "var(--bg-surface)",
                color: "var(--ink-primary)",
                fontSize: 12.5,
                fontWeight: active ? 800 : 600,
                cursor: "pointer",
                flexShrink: 0,
                boxShadow: active ? "var(--shadow-step-sm)" : "none",
              }}
            >
              <span style={{ color: "var(--agent-accent)", fontWeight: 800 }}>{app.icon}</span>
              <span>{app.name}</span>
              <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                {app.category}
              </span>
            </button>
          );
        })}
      </div>

      {/* LIVE MOUNTED CUSTOM APP SANDBOX */}
      {activeApp ? (
        <div className="neev-card-quiet" style={{ padding: 0, overflow: "hidden", display: "flex", flexDirection: "column", flex: 1, minHeight: 460 }}>
          <div
            style={{
              padding: "8px 12px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <div style={{ minWidth: 0 }}>
              <span style={{ fontWeight: 800, fontSize: 13 }}>{activeApp.name}</span>
              <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginLeft: 8 }}>
                ~/neev/apps/{activeApp.id}/{activeApp.entryFile}
              </span>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {activeApp.hasSync && (
                <button
                  className="micro-action-btn"
                  style={{ border: "1px solid var(--border-subtle)" }}
                  onClick={async () => {
                    const r = await api.appsSync(activeApp.id);
                    setNotice(r.ok ? `Synced ${activeApp.name} (0 LLM tokens).` : r.error ?? "Sync failed");
                    await compileAndMount(activeApp.id);
                  }}
                >
                  Sync Data
                </button>
              )}
              <button
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)" }}
                onClick={() => (editingCode ? setEditingCode(false) : void openCodeEditor())}
              >
                {editingCode ? "← Live View" : "Edit Code"}
              </button>
              {editingCode && (
                <button className="neev-btn neev-btn-accent" style={{ padding: "3px 9px", fontSize: 11 }} disabled={savingCode} onClick={saveCodeAndRecompile}>
                  {savingCode ? "Compiling…" : "Save & Recompile"}
                </button>
              )}
              <button
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)" }}
                onClick={() =>
                  props.onDraftToChat(
                    `Modify my custom Neev app "${activeApp.name}" (id: "${activeApp.id}" in ~/neev/apps/${activeApp.id}/${activeApp.entryFile}) using app_create_or_update to add: `,
                  )
                }
              >
                Ask Kiran to Modify ↳
              </button>
            </div>
          </div>

          {editingCode ? (
            <textarea
              value={codeDraft}
              onChange={(e) => setCodeDraft(e.target.value)}
              style={{
                flex: 1,
                minHeight: 440,
                border: "none",
                outline: "none",
                padding: 14,
                background: "var(--bg-surface)",
                color: "var(--ink-primary)",
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                lineHeight: 1.55,
                resize: "none",
              }}
            />
          ) : compiling || !bundleHtml ? (
            <div style={{ padding: 28, textAlign: "center", fontSize: 13, color: "var(--ink-muted)" }}>
              Compiling custom app with esbuild…
            </div>
          ) : (
            <iframe
              ref={iframeRef}
              title={activeApp.name}
              sandbox="allow-scripts"
              srcDoc={bundleHtml}
              style={{ width: "100%", flex: 1, minHeight: 460, border: "none", display: "block" }}
            />
          )}
        </div>
      ) : (
        <div className="neev-card-quiet" style={{ padding: 24, textAlign: "center", fontSize: 13, color: "var(--ink-secondary)" }}>
          No custom apps yet. Click any template above or tell Kiran what bespoke company tool you want!
        </div>
      )}
    </div>
  );
}
