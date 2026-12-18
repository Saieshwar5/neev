import React, { useEffect, useState } from "react";
import type {
  AgentIdentity,
  AutonomySnapshot,
  DailySpendSummary,
  KnowHowEntry,
  LiveConnectorEvent,
  McpStatusSnapshot,
  MemoryFact,
  MemoryPermanence,
  NeevConfig,
  NodeDescriptor,
  PigmentId,
  RunnerHealth,
  RunnerId,
  SleepRunSummary,
} from "@neev/core";
import { PIGMENT_OPTIONS, PigmentAvatar, SectionLabel, StatusDot } from "@neev/ui-kit";
import { api, type CredentialStatus } from "../api.ts";
import { AutonomyPanel } from "./AutonomyPanel.tsx";
import { McpHubApp } from "./apps/McpHubApp.tsx";

export type LeftShutterTab = "identity" | "runners" | "mcp" | "autonomy" | "memory" | "safety";

interface Props {
  initialTab?: LeftShutterTab;
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  spend: DailySpendSummary;
  credentials: CredentialStatus[];
  node: NodeDescriptor;
  memories: MemoryFact[];
  knowhow: { file: string; entries: KnowHowEntry[] }[];
  sleepRuns: SleepRunSummary[];
  mcp: McpStatusSnapshot;
  autonomy: AutonomySnapshot;
  liveEvents: LiveConnectorEvent[];
  toolCount: number;
  safeMode: boolean;
  onDraftToChat: (prompt: string) => void;
  onClose: () => void;
  onRefresh: () => void;
}

export function LeftShutter(props: Props) {
  const [tab, setTab] = useState<LeftShutterTab>(props.initialTab ?? "identity");

  useEffect(() => {
    if (props.initialTab) setTab(props.initialTab);
  }, [props.initialTab]);
  const [draft, setDraft] = useState<AgentIdentity>(props.identity);
  const [saving, setSaving] = useState(false);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [keyName, setKeyName] = useState("OPENROUTER_API_KEY");
  const [memText, setMemText] = useState("");
  const [memPerm, setMemPerm] = useState<MemoryPermanence>("long");
  const [khTarget, setKhTarget] = useState("rules");
  const [khText, setKhText] = useState("");
  const [purgeWord, setPurgeWord] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  async function saveIdentity() {
    setSaving(true);
    setNotice(null);
    try {
      await api.updateIdentity(draft);
      setNotice("Saved to ~/neev/IDENTITY.md (synced to all runners).");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function triggerDoctor() {
    setDoctorBusy(true);
    setNotice(null);
    try {
      await api.runDoctor();
      setNotice("Doctor check complete.");
      props.onRefresh();
    } finally {
      setDoctorBusy(false);
    }
  }

  async function saveKey() {
    if (!keyInput.trim()) return;
    await api.setCredential(keyName, keyInput.trim());
    setKeyInput("");
    setNotice(`Stored ${keyName} in write-only 0600 vault.`);
    props.onRefresh();
  }

  async function selectRunner(runnerId: RunnerId) {
    const info = props.runners.find((r) => r.id === runnerId);
    const defaultModel = info?.models[0]?.id ?? "";
    await api.updateConfig({ activeRunner: runnerId, activeModel: defaultModel });
    props.onRefresh();
  }

  return (
    <div className="shutter-panel" role="dialog" aria-label="Left Agent Shutter">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <div className="segmented">
          <button className={tab === "identity" ? "active" : ""} onClick={() => setTab("identity")}>Identity</button>
          <button className={tab === "runners" ? "active" : ""} onClick={() => setTab("runners")}>Brain</button>
          <button className={tab === "mcp" ? "active" : ""} onClick={() => setTab("mcp")}>MCP</button>
          <button className={tab === "autonomy" ? "active" : ""} onClick={() => setTab("autonomy")}>Autonomy</button>
          <button className={tab === "memory" ? "active" : ""} onClick={() => setTab("memory")}>Memory</button>
          <button className={tab === "safety" ? "active" : ""} onClick={() => setTab("safety")}>Safety</button>
        </div>
        <button className="neev-btn neev-btn-ghost" onClick={props.onClose}>Esc ✕</button>
      </div>

      {notice && (
        <div
          style={{
            marginBottom: 10,
            padding: "6px 10px",
            border: "1.5px solid var(--border-strong)",
            background: "var(--agent-accent-soft)",
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {notice}
        </div>
      )}

      {tab === "identity" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <PigmentAvatar letter={draft.avatar || draft.name} size={38} />
            <div style={{ flex: 1, display: "grid", gridTemplateColumns: "1fr 64px", gap: 8 }}>
              <div>
                <SectionLabel>Agent Name</SectionLabel>
                <input
                  className="neev-input"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div>
                <SectionLabel>Monogram</SectionLabel>
                <input
                  className="neev-input"
                  maxLength={2}
                  value={draft.avatar}
                  onChange={(e) => setDraft({ ...draft, avatar: e.target.value })}
                />
              </div>
            </div>
          </div>

          <div>
            <SectionLabel>Personal Pigment (Tints UI Accent)</SectionLabel>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {PIGMENT_OPTIONS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setDraft({ ...draft, pigment: p.id as PigmentId })}
                  className="neev-btn"
                  style={{
                    background: draft.pigment === p.id ? p.hex : "var(--bg-elevated)",
                    color: draft.pigment === p.id ? "#FAF7F1" : "var(--ink-primary)",
                  }}
                >
                  <span style={{ width: 9, height: 9, borderRadius: 2, background: p.hex, border: "1px solid #1A1715" }} />
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            {(["conciseness", "proactivity", "directness"] as const).map((k) => (
              <div key={k}>
                <SectionLabel>{k} ({draft.traits[k]}/10)</SectionLabel>
                <input
                  type="range"
                  min={1}
                  max={10}
                  value={draft.traits[k]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      traits: { ...draft.traits, [k]: Number(e.target.value) },
                    })
                  }
                  style={{ width: "100%", accentColor: "var(--agent-accent)" }}
                />
              </div>
            ))}
          </div>

          <div>
            <SectionLabel>Persona (~/neev/IDENTITY.md)</SectionLabel>
            <textarea
              className="neev-textarea"
              rows={4}
              value={draft.personaMarkdown}
              onChange={(e) => setDraft({ ...draft, personaMarkdown: e.target.value })}
            />
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button className="neev-btn neev-btn-accent" disabled={saving} onClick={saveIdentity}>
              {saving ? "Saving…" : "Save Identity"}
            </button>
          </div>
        </div>
      )}

      {tab === "runners" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <SectionLabel>Installed BYOS CLIs & API Adapters</SectionLabel>
            <button className="neev-btn" disabled={doctorBusy} onClick={triggerDoctor}>
              {doctorBusy ? "Probing…" : "Run Doctor"}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {props.runners.map((r) => {
              const active = props.config.activeRunner === r.id;
              const tone = !r.installed ? "muted" : r.authenticated ? "emerald" : "turmeric";
              return (
                <div
                  key={r.id}
                  className="neev-card"
                  style={{
                    padding: "8px 10px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    borderColor: active ? "var(--agent-accent)" : undefined,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12 }}>
                      <StatusDot tone={tone} />
                      <span>{r.label}</span>
                      <span className="neev-badge tabular">{r.billingKind.toUpperCase()}</span>
                      {r.cooldownUntil && <span className="neev-badge" style={{ color: "var(--pigment-vermilion)" }}>COOLDOWN</span>}
                    </div>
                    <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
                      {r.installed ? `${r.version ?? "ok"} · ${r.binaryPath ?? ""} · ${r.latencyMs ?? 0}ms` : r.error}
                    </div>
                    {r.installed && !r.authenticated && r.error && (
                      <div style={{ fontSize: 11, color: "var(--pigment-turmeric)", marginTop: 2 }}>{r.error}</div>
                    )}
                  </div>
                  <button
                    className={`neev-btn ${active ? "neev-btn-accent" : ""}`}
                    onClick={() => selectRunner(r.id)}
                  >
                    {active ? "Active" : "Use"}
                  </button>
                </div>
              );
            })}
          </div>

          {(() => {
            const activeRunnerInfo = props.runners.find((r) => r.id === props.config.activeRunner);
            if (!activeRunnerInfo || activeRunnerInfo.models.length === 0) return null;
            return (
              <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
                <SectionLabel>Models for {activeRunnerInfo.label}</SectionLabel>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  {activeRunnerInfo.models.slice(0, 10).map((m) => {
                    const selected = props.config.activeModel === m.id;
                    return (
                      <button
                        key={m.id}
                        className={`neev-btn ${selected ? "neev-btn-accent" : "neev-btn-ghost"}`}
                        style={{ padding: "3px 8px", fontSize: 11 }}
                        onClick={async () => {
                          await api.updateConfig({ activeRunner: activeRunnerInfo.id, activeModel: m.id });
                          props.onRefresh();
                        }}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
            <SectionLabel>Write-Only Credential Vault (mode 0600)</SectionLabel>
            <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
              <select className="neev-select" style={{ width: 190 }} value={keyName} onChange={(e) => setKeyName(e.target.value)}>
                <option value="OPENROUTER_API_KEY">OPENROUTER_API_KEY</option>
                <option value="ANTHROPIC_API_KEY">ANTHROPIC_API_KEY</option>
                <option value="OPENAI_API_KEY">OPENAI_API_KEY</option>
              </select>
              <input
                className="neev-input"
                type="password"
                placeholder="Paste API key (write-only)…"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
              />
              <button className="neev-btn neev-btn-accent" onClick={saveKey}>Save</button>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {props.credentials.map((c) => (
                <span key={c.key} className="neev-badge tabular">
                  <StatusDot tone={c.configured ? "emerald" : "muted"} />
                  {c.key}: {c.configured ? `${c.hint} (${c.source})` : "unset"}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "mcp" && (
        <McpHubApp
          mcp={props.mcp}
          liveEvents={props.liveEvents}
          toolCount={props.toolCount}
          embedded
          onDraftToChat={(prompt) => {
            props.onDraftToChat(prompt);
            props.onClose();
          }}
          onRefresh={props.onRefresh}
        />
      )}

      {tab === "autonomy" && (
        <AutonomyPanel
          autonomy={props.autonomy}
          autonomousPaused={props.config.autonomousPaused}
          onDraftToChat={(prompt) => {
            props.onDraftToChat(prompt);
            props.onClose();
          }}
          onRefresh={props.onRefresh}
        />
      )}

      {tab === "memory" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="neev-card-quiet" style={{ padding: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div>
                <SectionLabel>Nightly Sleep Consolidation (High-Trust Only)</SectionLabel>
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                  Reads only founder messages &amp; declined approvals; updates MEMORY.md with source quotes.
                </div>
              </div>
              <button
                className="neev-btn neev-btn-accent"
                onClick={async () => {
                  const res = await api.runSleep();
                  setNotice(res.run.notes);
                  props.onRefresh();
                }}
              >
                Run Sleep Now
              </button>
            </div>
            {props.sleepRuns.length > 0 && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                {props.sleepRuns.slice(0, 3).map((r) => (
                  <div
                    key={r.id}
                    className="tabular"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: 11,
                      padding: "4px 6px",
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 2,
                    }}
                  >
                    <span>
                      {new Date(r.ranAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · +{r.factsAdded} facts · {r.factsDecayed} decayed {r.undone ? "(undone)" : ""}
                    </span>
                    {!r.undone && r.factsAdded > 0 && (
                      <button
                        className="micro-action-btn"
                        onClick={async () => {
                          const u = await api.undoSleep(r.id);
                          setNotice(`Undid sleep run (removed ${u.removed} memories).`);
                          props.onRefresh();
                        }}
                      >
                        ✕ Undo
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <SectionLabel>Add Durable Memory ({props.memories.length} active)</SectionLabel>
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              <input
                className="neev-input"
                placeholder="e.g. Primary steel supplier is Rajkot Precision Steel…"
                value={memText}
                onChange={(e) => setMemText(e.target.value)}
              />
              <select
                className="neev-select"
                style={{ width: 120 }}
                value={memPerm}
                onChange={(e) => setMemPerm(e.target.value as MemoryPermanence)}
              >
                <option value="immutable">Immutable ∞</option>
                <option value="long">Long</option>
                <option value="medium">Medium</option>
                <option value="short">Short</option>
              </select>
              <button
                className="neev-btn neev-btn-accent"
                onClick={async () => {
                  if (!memText.trim()) return;
                  await api.addMemory(memText.trim(), memPerm);
                  setMemText("");
                  setNotice("Saved durable memory & synced MEMORY.md.");
                  props.onRefresh();
                }}
              >
                Save
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 5, maxHeight: 150, overflowY: "auto" }}>
              {props.memories.map((m) => (
                <div
                  key={m.id}
                  className="neev-card-quiet"
                  style={{ padding: "6px 8px", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>{m.content}</div>
                    <div className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", marginTop: 2 }}>
                      [{m.permanence}] · {m.category}
                      {m.sourceQuote ? ` · source: "${m.sourceQuote.slice(0, 60)}"` : ""}
                    </div>
                  </div>
                  <button
                    className="micro-action-btn"
                    title="Permanently delete memory"
                    onClick={async () => {
                      await api.deleteMemory(m.id);
                      props.onRefresh();
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
              {props.memories.length === 0 && (
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>No memories stored yet.</div>
              )}
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
            <SectionLabel>Procedural Know-How Notebooks (~/neev/knowhow/)</SectionLabel>
            <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
              <select className="neev-select" style={{ width: 110 }} value={khTarget} onChange={(e) => setKhTarget(e.target.value)}>
                <option value="rules">rules.md</option>
                <option value="pitfalls">pitfalls.md</option>
                <option value="apis">apis.md</option>
                <option value="playbook">playbook.md</option>
              </select>
              <input
                className="neev-input"
                placeholder="Concise 1-line operational lesson…"
                value={khText}
                onChange={(e) => setKhText(e.target.value)}
              />
              <button
                className="neev-btn"
                onClick={async () => {
                  if (!khText.trim()) return;
                  try {
                    await api.addKnowHow(khTarget, khText.trim());
                    setKhText("");
                    setNotice(`Added lesson to knowhow/${khTarget}.md.`);
                    props.onRefresh();
                  } catch (e) {
                    setNotice(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                Add
              </button>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {props.knowhow.map((nb) => (
                <span key={nb.file} className="neev-badge tabular">
                  {nb.file}: {nb.entries.length}
                </span>
              ))}
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
            <SectionLabel>Atomic Purge ("Forget Everything About X")</SectionLabel>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                className="neev-input"
                placeholder="Keyword to wipe across SQLite, FTS5 & MEMORY.md…"
                value={purgeWord}
                onChange={(e) => setPurgeWord(e.target.value)}
              />
              <button
                className="neev-btn neev-btn-danger"
                onClick={async () => {
                  if (!purgeWord.trim()) return;
                  const res = await api.purgeMemory(purgeWord.trim());
                  setPurgeWord("");
                  setNotice(`Purged ${res.memoriesDeleted} memories & ${res.eventsDeleted} timeline events.`);
                  props.onRefresh();
                }}
              >
                Purge
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "safety" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="neev-card" style={{ padding: 12 }}>
            <SectionLabel>Today's Hybrid Economics ({props.spend.date})</SectionLabel>
            <div className="tabular" style={{ fontSize: 13, fontWeight: 700 }}>
              {props.spend.cliTurns} CLI turns ($0.00) · {props.spend.apiTurns} pi/API turns (${props.spend.apiSpendUsd.toFixed(4)} / ${props.spend.dailyCapUsd.toFixed(2)} cap)
            </div>
            <div className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 4 }}>
              Tokens today: {props.spend.totalInputTokens.toLocaleString()} in · {props.spend.totalOutputTokens.toLocaleString()} out
            </div>
          </div>

          <div
            className="neev-card"
            style={{
              padding: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              borderColor: props.config.autonomousPaused ? "var(--pigment-vermilion)" : undefined,
            }}
          >
            <div>
              <div style={{ fontWeight: 800, fontSize: 13 }}>Global Autonomous Kill Switch</div>
              <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                Freezes all 24/7 autonomous triggers & background runs immediately while keeping CHAT live.
                {props.safeMode ? " (Safe Mode active)" : ""}
              </div>
            </div>
            <button
              className={`neev-btn ${props.config.autonomousPaused ? "neev-btn-danger" : ""}`}
              onClick={async () => {
                await api.setKillSwitch(!props.config.autonomousPaused);
                props.onRefresh();
              }}
            >
              {props.config.autonomousPaused ? "PAUSED · Resume" : "Pause Autonomous"}
            </button>
          </div>

          <div className="neev-card" style={{ padding: 12 }}>
            <SectionLabel>Local Node Seam ({props.node.transport})</SectionLabel>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {props.node.capabilities.map((cap) => (
                <span key={cap} className="neev-badge tabular">{cap}</span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
