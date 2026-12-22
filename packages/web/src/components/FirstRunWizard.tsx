import React, { useEffect, useState } from "react";
import type {
  AgentIdentity,
  NeevConfig,
  ProviderTestResult,
  RunnerId,
  SetupProviderStatus,
  SetupReadinessReport,
} from "@neev/core";
import { api } from "../api.ts";
import { AGENT_AVATARS, type AgentAvatarId } from "../avatars/catalog.ts";
import { AgentAvatar3D } from "./AgentAvatar3D.tsx";

export interface FirstRunWizardProps {
  open: boolean;
  canDismiss: boolean;
  config: NeevConfig;
  identity: AgentIdentity;
  avatarId: AgentAvatarId;
  onSelectAvatar: (id: AgentAvatarId) => void;
  onComplete: () => void;
  onClose: () => void;
}

type SetupJobState = {
  id: string;
  kind: "install" | "login";
  runnerId: Exclude<RunnerId, "replay">;
  status: "running" | "done" | "error";
  logs: string[];
  urls: string[];
  deviceCode?: string;
  awaitingInput?: boolean;
  inputPrompt?: string;
  error?: string;
};

export function FirstRunWizard({
  open,
  canDismiss,
  config,
  identity,
  avatarId,
  onSelectAvatar,
  onComplete,
  onClose,
}: FirstRunWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [report, setReport] = useState<SetupReadinessReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedRunner, setSelectedRunner] = useState<Exclude<RunnerId, "replay">>(
    config.activeRunner === "replay" ? "agy" : config.activeRunner,
  );
  const [selectedModel, setSelectedModel] = useState<string>(config.activeModel);
  const [autoFailover, setAutoFailover] = useState<boolean>(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [activeJob, setActiveJob] = useState<SetupJobState | null>(null);
  const [authCodeInput, setAuthCodeInput] = useState("");
  const [submittingAuthCode, setSubmittingAuthCode] = useState(false);
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const [apiKeyEnv, setApiKeyEnv] = useState("GEMINI_API_KEY");
  const [apiKeyVal, setApiKeyVal] = useState("");
  const [apiKeyBusy, setApiKeyBusy] = useState(false);

  // Step 2: Profile
  const [founderName, setFounderName] = useState("");
  const [companyFocus, setCompanyFocus] = useState("");
  const [agentName, setAgentName] = useState(identity.name || "tony");
  const [pickedAvatar, setPickedAvatar] = useState<AgentAvatarId>(avatarId);

  // Step 3: Optional background downloads
  const [enableVoice, setEnableVoice] = useState(false);
  const [enableEmbeddings, setEnableEmbeddings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadReadiness = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const r = await api.setupStatus();
      setReport(r);
      if (r.recommendedRunner) {
        setSelectedRunner(r.recommendedRunner);
        const prov = r.providers.find((p) => p.id === r.recommendedRunner);
        if (prov) {
          setSelectedModel(
            r.activeRunner === prov.id && r.activeModel ? r.activeModel : prov.defaultModel,
          );
        }
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setAgentName(identity.name || "tony");
    setPickedAvatar(avatarId);
    void loadReadiness();
  }, [open]);

  // Poll active install / login job
  useEffect(() => {
    if (!activeJob || activeJob.status !== "running") return;
    const timer = setInterval(async () => {
      try {
        const res = await api.setupGetAction(activeJob.id);
        setActiveJob(res.job);
        if (res.job.status !== "running") {
          void loadReadiness();
        }
      } catch {
        // ignore transient poll error
      }
    }, 1_100);
    return () => clearInterval(timer);
  }, [activeJob]);

  if (!open) return null;

  const readyProviders = (report?.providers ?? []).filter((p) => p.installed && p.authenticated);
  const activeProv = report?.providers.find((p) => p.id === selectedRunner);
  const canContinueBrain = Boolean(activeProv && activeProv.installed && activeProv.authenticated);

  const handleSelectProvider = (p: SetupProviderStatus) => {
    setSelectedRunner(p.id);
    setSelectedModel(
      report?.activeRunner === p.id && report.activeModel ? report.activeModel : p.defaultModel,
    );
  };

  const handleTest = async (p: SetupProviderStatus) => {
    setTestingId(p.id);
    setErrorMsg(null);
    try {
      const model = selectedRunner === p.id ? selectedModel : p.defaultModel;
      const res = await api.setupTestProvider(p.id, model);
      setTestResults((prev) => ({ ...prev, [p.id]: res }));
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [p.id]: {
          ok: false,
          runnerId: p.id,
          model: p.defaultModel,
          latencyMs: 0,
          reply: "",
          error: e instanceof Error ? e.message : String(e),
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleAction = async (kind: "install" | "login", runnerId: Exclude<RunnerId, "replay">) => {
    setErrorMsg(null);
    setAuthCodeInput("");
    try {
      const res = await api.setupStartAction(kind, runnerId);
      setActiveJob(res.job);
      if (res.job.status !== "running") {
        void loadReadiness();
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSubmitAuthCode = async () => {
    if (!activeJob || !authCodeInput.trim() || submittingAuthCode) return;
    setSubmittingAuthCode(true);
    setErrorMsg(null);
    try {
      const res = await api.setupSubmitActionInput(activeJob.id, authCodeInput.trim());
      setActiveJob(res.job);
      setAuthCodeInput("");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmittingAuthCode(false);
    }
  };

  const handleSaveApiKey = async () => {
    if (!apiKeyVal.trim()) return;
    setApiKeyBusy(true);
    setErrorMsg(null);
    try {
      await api.setCredential(apiKeyEnv, apiKeyVal.trim());
      setApiKeyVal("");
      setApiKeyOpen(false);
      await loadReadiness();
      setSelectedRunner("pi");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setApiKeyBusy(false);
    }
  };

  const handleFinish = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const otherReady = readyProviders.filter((p) => p.id !== selectedRunner).map((p) => p.id);
      const avatarMeta = AGENT_AVATARS.find((a) => a.id === pickedAvatar);
      await api.setupComplete({
        activeRunner: selectedRunner,
        activeModel: selectedModel,
        failoverChain: [selectedRunner, ...otherReady],
        autoFailover: autoFailover && otherReady.length > 0,
        founderName: founderName.trim() || undefined,
        companyFocus: companyFocus.trim() || undefined,
        agentName: agentName.trim() || "tony",
        agentAvatar: avatarMeta?.monogram ?? "K",
      });
      onSelectAvatar(pickedAvatar);
      if (enableVoice) void api.setupVoice("parakeet-tdt-0.6b-v3").catch(() => {});
      if (enableEmbeddings) void api.setupEmbeddings().catch(() => {});
      onComplete();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const voiceCap = report?.capabilities.find((c) => c.id === "voice");
  const embCap = report?.capabilities.find((c) => c.id === "embeddings");

  return (
    <div
      className="setup-wizard-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Neev Setup Wizard"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1400,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "rgba(28, 25, 22, 0.34)",
        backdropFilter: "blur(18px)",
        WebkitBackdropFilter: "blur(18px)",
      }}
    >
      <div
        style={{
          width: "min(760px, 100%)",
          maxHeight: "min(88vh, 780px)",
          display: "flex",
          flexDirection: "column",
          borderRadius: 24,
          background: "var(--surface-glass-strong, rgba(248, 245, 239, 0.94))",
          border: "1px solid var(--border-subtle)",
          boxShadow: "0 28px 80px rgba(32, 24, 18, 0.22)",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "20px 24px 16px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 18, fontWeight: 700, color: "var(--ink-primary)" }}>
                Welcome to Neev
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: "rgba(176, 90, 62, 0.12)",
                  color: "var(--pigment-terracotta, #B05A3E)",
                }}
              >
                Step {step} of 3
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-muted)", marginTop: 3 }}>
              {step === 1
                ? "Connect an AI brain — use your existing CLI subscription ($0 extra) or an API key."
                : step === 2
                  ? "Introduce yourself and pick your 3D co-founder companion."
                  : "Review your 24/7 setup and start working."}
            </div>
          </div>
          {canDismiss && (
            <button
              type="button"
              className="neev-btn"
              onClick={onClose}
              aria-label="Close setup wizard"
              style={{ padding: "5px 10px", fontSize: 12 }}
            >
              ✕
            </button>
          )}
        </div>

        {/* Stepper pills */}
        <div
          style={{
            display: "flex",
            gap: 8,
            padding: "12px 24px 0",
          }}
        >
          {[
            { n: 1 as const, label: "1. AI Brain" },
            { n: 2 as const, label: "2. Companion" },
            { n: 3 as const, label: "3. Launch" },
          ].map((s) => (
            <button
              key={s.n}
              type="button"
              onClick={() => (s.n === 1 || canContinueBrain ? setStep(s.n) : undefined)}
              style={{
                flex: 1,
                padding: "7px 10px",
                borderRadius: 999,
                border: "1px solid var(--border-subtle)",
                background: step === s.n ? "var(--ink-primary)" : "rgba(255,255,255,0.5)",
                color: step === s.n ? "#fff" : "var(--ink-muted)",
                fontSize: 12,
                fontWeight: 600,
                cursor: s.n === 1 || canContinueBrain ? "pointer" : "default",
                opacity: s.n === 1 || canContinueBrain ? 1 : 0.55,
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div style={{ padding: "18px 24px", overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 14 }}>
          {errorMsg && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                background: "rgba(196, 69, 54, 0.1)",
                color: "var(--pigment-vermilion, #b83d2e)",
                fontSize: 12.5,
                fontWeight: 550,
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* STEP 1: BRAIN */}
          {step === 1 && (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  {loading
                    ? "Scanning your machine for installed CLIs & API keys…"
                    : `${readyProviders.length} ready brain${readyProviders.length === 1 ? "" : "s"} detected on this machine`}
                </div>
                <button
                  type="button"
                  className="neev-btn"
                  disabled={loading}
                  onClick={() => void loadReadiness()}
                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                >
                  {loading ? "Scanning…" : "Re-scan"}
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {(report?.providers ?? []).map((p) => {
                  const isReady = p.installed && p.authenticated;
                  const isSelected = selectedRunner === p.id;
                  const testRes = testResults[p.id];
                  return (
                    <div
                      key={p.id}
                      onClick={() => (isReady ? handleSelectProvider(p) : undefined)}
                      style={{
                        padding: "13px 15px",
                        borderRadius: 16,
                        border: isSelected
                          ? "1.5px solid var(--pigment-terracotta, #B05A3E)"
                          : "1px solid var(--border-subtle)",
                        background: isSelected
                          ? "rgba(176, 90, 62, 0.06)"
                          : "rgba(255, 255, 255, 0.62)",
                        cursor: isReady ? "pointer" : "default",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span style={{ fontWeight: 650, fontSize: 13.5, color: "var(--ink-primary)" }}>
                              {p.label}
                            </span>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: "2px 8px",
                                borderRadius: 999,
                                background: isReady
                                  ? "rgba(47, 111, 86, 0.12)"
                                  : p.installed
                                    ? "rgba(196, 128, 35, 0.14)"
                                    : "rgba(0,0,0,0.06)",
                                color: isReady
                                  ? "#2F6F56"
                                  : p.installed
                                    ? "#9A6315"
                                    : "var(--ink-muted)",
                              }}
                            >
                              {isReady
                                ? "● Ready"
                                : p.billingKind === "api"
                                  ? "Add key"
                                  : p.installed
                                    ? "Sign in needed"
                                    : "Not installed"}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>
                            {p.authDetail} · {p.tagline}
                          </div>
                        </div>

                        <div
                          style={{ display: "flex", alignItems: "center", gap: 6 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isReady && (
                            <button
                              type="button"
                              className="neev-btn"
                              disabled={testingId === p.id}
                              onClick={() => void handleTest(p)}
                              style={{ padding: "4px 10px", fontSize: 11.5 }}
                            >
                              {testingId === p.id ? "Testing…" : "Test"}
                            </button>
                          )}
                          {p.billingKind === "subscription" && p.installed && !p.authenticated && (
                            <button
                              type="button"
                              className="neev-btn neev-btn-primary"
                              disabled={activeJob?.status === "running"}
                              onClick={() => void handleAction("login", p.id)}
                              style={{ padding: "5px 12px", fontSize: 12 }}
                            >
                              Sign in
                            </button>
                          )}
                          {p.billingKind === "subscription" && !p.installed && p.installCommand && (
                            <button
                              type="button"
                              className="neev-btn"
                              disabled={activeJob?.status === "running"}
                              onClick={() => void handleAction("install", p.id)}
                              style={{ padding: "5px 12px", fontSize: 12 }}
                            >
                              Install CLI
                            </button>
                          )}
                          {p.id === "pi" && (
                            <button
                              type="button"
                              className="neev-btn"
                              onClick={() => setApiKeyOpen((v) => !v)}
                              style={{ padding: "5px 12px", fontSize: 12 }}
                            >
                              {p.authenticated ? "Add key" : "Configure key"}
                            </button>
                          )}
                        </div>
                      </div>

                      {isSelected && isReady && p.models.length > 0 && (
                        <div
                          style={{ display: "flex", alignItems: "center", gap: 10, paddingTop: 4 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>Default model:</span>
                          <select
                            value={selectedModel}
                            onChange={(e) => setSelectedModel(e.target.value)}
                            className="neev-select"
                            style={{ fontSize: 12, padding: "4px 8px", borderRadius: 8, maxWidth: 320 }}
                          >
                            {p.models.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {testRes && (
                        <div
                          style={{
                            fontSize: 11.5,
                            color: testRes.ok ? "#2F6F56" : "#b83d2e",
                            fontWeight: 550,
                          }}
                        >
                          {testRes.ok
                            ? `✓ Live check passed in ${(testRes.latencyMs / 1000).toFixed(1)}s — “${testRes.reply.slice(0, 60)}”`
                            : `✗ Test failed: ${testRes.error ?? "no reply"}`}
                        </div>
                      )}

                      {p.id === "pi" && apiKeyOpen && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            display: "flex",
                            gap: 8,
                            flexWrap: "wrap",
                            alignItems: "center",
                            paddingTop: 6,
                            borderTop: "1px solid var(--border-subtle)",
                          }}
                        >
                          <select
                            value={apiKeyEnv}
                            onChange={(e) => setApiKeyEnv(e.target.value)}
                            className="neev-select"
                            style={{ fontSize: 12, padding: "5px 8px", borderRadius: 8 }}
                          >
                            <option value="GEMINI_API_KEY">Google Gemini (GEMINI_API_KEY)</option>
                            <option value="ANTHROPIC_API_KEY">Anthropic (ANTHROPIC_API_KEY)</option>
                            <option value="OPENAI_API_KEY">OpenAI (OPENAI_API_KEY)</option>
                            <option value="OPENROUTER_API_KEY">OpenRouter (OPENROUTER_API_KEY)</option>
                          </select>
                          <input
                            type="password"
                            placeholder="Paste API key…"
                            value={apiKeyVal}
                            onChange={(e) => setApiKeyVal(e.target.value)}
                            style={{
                              flex: 1,
                              minWidth: 180,
                              padding: "6px 10px",
                              borderRadius: 8,
                              border: "1px solid var(--border-subtle)",
                              background: "rgba(255,255,255,0.85)",
                              fontSize: 12,
                            }}
                          />
                          <button
                            type="button"
                            className="neev-btn neev-btn-primary"
                            disabled={apiKeyBusy || !apiKeyVal.trim()}
                            onClick={() => void handleSaveApiKey()}
                            style={{ padding: "6px 12px", fontSize: 12 }}
                          >
                            {apiKeyBusy ? "Saving…" : "Save key"}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {activeJob && (
                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: 14,
                    background: "rgba(26, 24, 22, 0.92)",
                    color: "#f2ece3",
                    fontSize: 11.5,
                    fontFamily: "var(--font-mono, monospace)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 600 }}>
                      {activeJob.status === "running"
                        ? `Running ${activeJob.kind} for ${activeJob.runnerId}…`
                        : activeJob.status === "done"
                          ? `✓ Completed ${activeJob.kind} for ${activeJob.runnerId}`
                          : `✗ ${activeJob.error ?? `${activeJob.kind} exited with an error`}`}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {activeJob.deviceCode && (
                        <button
                          type="button"
                          onClick={() => void navigator.clipboard?.writeText(activeJob.deviceCode!)}
                          style={{
                            padding: "4px 9px",
                            borderRadius: 999,
                            border: "1px solid rgba(255,255,255,0.28)",
                            background: "rgba(255,255,255,0.12)",
                            color: "#fff",
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                          title="Click to copy one-time device code"
                        >
                          Code: {activeJob.deviceCode}
                        </button>
                      )}
                      {activeJob.urls.length > 0 && (
                        <a
                          href={activeJob.urls[0]}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            padding: "4px 10px",
                            borderRadius: 999,
                            background: "#B05A3E",
                            color: "#fff",
                            textDecoration: "none",
                            fontFamily: "inherit",
                            fontWeight: 600,
                          }}
                        >
                          Open Sign-In Page ↗
                        </a>
                      )}
                      {activeJob.status === "running" && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.setupCancelAction(activeJob.id).catch(() => {});
                            setActiveJob((prev) => (prev ? { ...prev, status: "error", error: "Cancelled" } : null));
                          }}
                          style={{
                            padding: "4px 9px",
                            borderRadius: 999,
                            border: "1px solid rgba(255,255,255,0.25)",
                            background: "transparent",
                            color: "#f2ece3",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ maxHeight: 110, overflowY: "auto", opacity: 0.88, lineHeight: 1.45 }}>
                    {activeJob.logs.slice(-8).map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                  {activeJob.status === "running" && activeJob.awaitingInput && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSubmitAuthCode();
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        marginTop: 8,
                        paddingTop: 8,
                        borderTop: "1px solid rgba(255,255,255,0.14)",
                      }}
                    >
                      <input
                        type="text"
                        value={authCodeInput}
                        onChange={(e) => setAuthCodeInput(e.target.value)}
                        placeholder="Paste authorization code or callback URL…"
                        autoFocus
                        style={{
                          flex: 1,
                          minWidth: 0,
                          padding: "6px 10px",
                          borderRadius: 8,
                          border: "1px solid rgba(255,255,255,0.22)",
                          background: "rgba(255,255,255,0.08)",
                          color: "#fff",
                          fontSize: 12,
                          fontFamily: "inherit",
                          outline: "none",
                        }}
                      />
                      <button
                        type="submit"
                        disabled={!authCodeInput.trim() || submittingAuthCode}
                        style={{
                          padding: "6px 12px",
                          borderRadius: 8,
                          border: "none",
                          background: "#B05A3E",
                          color: "#fff",
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: !authCodeInput.trim() || submittingAuthCode ? "not-allowed" : "pointer",
                          opacity: !authCodeInput.trim() || submittingAuthCode ? 0.55 : 1,
                        }}
                      >
                        {submittingAuthCode ? "Sending…" : "Submit Code"}
                      </button>
                    </form>
                  )}
                </div>
              )}

              {readyProviders.length >= 2 && (
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 12.5,
                    color: "var(--ink-secondary)",
                    paddingTop: 2,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={autoFailover}
                    onChange={(e) => setAutoFailover(e.target.checked)}
                  />
                  Automatically fail over to backup ready brains (
                  {readyProviders
                    .filter((p) => p.id !== selectedRunner)
                    .map((p) => p.id)
                    .join(" → ")}
                  ) if rate-limited
                </label>
              )}
            </>
          )}

          {/* STEP 2: COMPANION & PROFILE */}
          {step === 2 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Your name (optional)
                  <input
                    type="text"
                    value={founderName}
                    onChange={(e) => setFounderName(e.target.value)}
                    placeholder="e.g. Sai"
                    style={{
                      padding: "8px 11px",
                      borderRadius: 10,
                      border: "1px solid var(--border-subtle)",
                      background: "rgba(255,255,255,0.8)",
                      fontSize: 13,
                    }}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Co-founder name
                  <input
                    type="text"
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                    placeholder="tony"
                    style={{
                      padding: "8px 11px",
                      borderRadius: 10,
                      border: "1px solid var(--border-subtle)",
                      background: "rgba(255,255,255,0.8)",
                      fontSize: 13,
                    }}
                  />
                </label>
              </div>

              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12, fontWeight: 600 }}>
                What are you building or focusing on? (seeds COMPANY.md &amp; PROFILE.md)
                <input
                  type="text"
                  value={companyFocus}
                  onChange={(e) => setCompanyFocus(e.target.value)}
                  placeholder="e.g. Running a solo AI studio & shipping developer tools"
                  style={{
                    padding: "8px 11px",
                    borderRadius: 10,
                    border: "1px solid var(--border-subtle)",
                    background: "rgba(255,255,255,0.8)",
                    fontSize: 13,
                  }}
                />
              </label>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Pick a 3D companion avatar</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 10 }}>
                  {AGENT_AVATARS.map((a) => {
                    const active = pickedAvatar === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => setPickedAvatar(a.id)}
                        style={{
                          padding: "10px 8px",
                          borderRadius: 16,
                          border: active
                            ? "1.5px solid var(--pigment-terracotta, #B05A3E)"
                            : "1px solid var(--border-subtle)",
                          background: active ? "rgba(176, 90, 62, 0.08)" : "rgba(255,255,255,0.65)",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: 6,
                          cursor: "pointer",
                        }}
                      >
                        <AgentAvatar3D avatarId={a.id} size={58} live3d={false} />
                        <span style={{ fontSize: 12, fontWeight: 650, color: "var(--ink-primary)" }}>{a.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: SUMMARY & LAUNCH */}
          {step === 3 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  padding: "14px 16px",
                  borderRadius: 16,
                  background: "rgba(255,255,255,0.7)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  fontSize: 13,
                }}
              >
                <div>
                  <strong>Co-Founder:</strong> {agentName || "tony"} ({AGENT_AVATARS.find((a) => a.id === pickedAvatar)?.name})
                </div>
                <div>
                  <strong>Primary Brain:</strong> {activeProv?.label ?? selectedRunner} · <code>{selectedModel}</code>
                </div>
                <div>
                  <strong>Always-On Daemon:</strong>{" "}
                  {report?.daemonServiceManaged
                    ? "● 24/7 systemd service active"
                    : "● Running locally (run `neev service install` in terminal for 24/7 boot autostart)"}
                </div>
              </div>

              {(voiceCap?.status !== "ready" || embCap?.status !== "ready") && (
                <div
                  style={{
                    padding: "12px 15px",
                    borderRadius: 16,
                    background: "rgba(255,255,255,0.5)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ fontWeight: 650 }}>Optional background capabilities (downloads won’t block chat)</div>
                  {voiceCap?.status !== "ready" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={enableVoice}
                        onChange={(e) => setEnableVoice(e.target.checked)}
                      />
                      Download private on-device Voice Dictation (Parakeet v3)
                    </label>
                  )}
                  {embCap?.status !== "ready" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={enableEmbeddings}
                        onChange={(e) => setEnableEmbeddings(e.target.checked)}
                      />
                      Warm up local Semantic Memory embeddings
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 24px",
            borderTop: "1px solid var(--border-subtle)",
            background: "rgba(255,255,255,0.45)",
          }}
        >
          <div>
            {step > 1 ? (
              <button
                type="button"
                className="neev-btn"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                style={{ padding: "7px 14px", fontSize: 12.5 }}
              >
                ← Back
              </button>
            ) : canDismiss ? (
              <button
                type="button"
                className="neev-btn"
                onClick={onClose}
                style={{ padding: "7px 14px", fontSize: 12.5 }}
              >
                Cancel
              </button>
            ) : (
              <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                Tip: you can also run <code>neev setup</code> or <code>neev doctor</code> in terminal
              </span>
            )}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            {step === 1 && (
              <button
                type="button"
                className="neev-btn neev-btn-primary"
                disabled={!canContinueBrain}
                onClick={() => setStep(2)}
                style={{ padding: "8px 18px", fontSize: 13 }}
              >
                Continue →
              </button>
            )}
            {step === 2 && (
              <button
                type="button"
                className="neev-btn neev-btn-primary"
                onClick={() => setStep(3)}
                style={{ padding: "8px 18px", fontSize: 13 }}
              >
                Review &amp; Launch →
              </button>
            )}
            {step === 3 && (
              <button
                type="button"
                className="neev-btn neev-btn-primary"
                disabled={saving}
                onClick={() => void handleFinish()}
                style={{ padding: "8px 18px", fontSize: 13 }}
              >
                {saving ? "Saving…" : `Start working with ${agentName || "tony"} →`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
