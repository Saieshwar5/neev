import React, { useState } from "react";
import { api } from "../api.ts";

export interface ChatBrowserHandoffMeta {
  needsMeId: string;
  mode: "oauth" | "password" | "otp" | "guided";
  tabId?: string | null;
  domain?: string;
  appName?: string;
  url?: string;
  reason?: string;
  authMethod?: string;
  canOpenCleanChrome?: boolean;
}

export function ChatBrowserHandoffCard(props: {
  handoff: ChatBrowserHandoffMeta;
  agentName: string;
  /** True while this exact handoff is still waiting on the daemon. */
  isActive: boolean;
  onCompleted?: () => void;
}) {
  const { handoff, agentName, isActive } = props;
  const domain = handoff.domain || handoff.appName || "Website";

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saveToVault, setSaveToVault] = useState(true);
  const [otpCode, setOtpCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [chromeOpened, setChromeOpened] = useState(false);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const resolved = Boolean(doneMsg) || !isActive;

  const handleSubmitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await api.browserHandoffSubmitLogin({
        tabId: handoff.tabId || undefined,
        domain,
        username: username.trim(),
        password,
        saveToVault,
      });
      setPassword("");
      setDoneMsg(
        res.savedToVault
          ? `Signed in to ${domain} · Saved to encrypted Vault`
          : `Signed in to ${domain} · Browser stayed hidden`,
      );
      props.onCompleted?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Could not submit login");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = otpCode.replace(/\s+/g, "").trim();
    if (cleaned.length < 4) return;
    setBusy(true);
    setErrMsg(null);
    try {
      await api.browserHandoffSubmitOtp({
        tabId: handoff.tabId || undefined,
        code: cleaned,
      });
      setOtpCode("");
      setDoneMsg(`Verified code on ${domain} · Browser stayed hidden`);
      props.onCompleted?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Could not verify code");
    } finally {
      setBusy(false);
    }
  };

  const handleStartOAuth = async () => {
    setBusy(true);
    setErrMsg(null);
    try {
      await api.browserSignInChrome(handoff.url || undefined);
      setChromeOpened(true);
    } catch (err) {
      setChromeOpened(false);
      setErrMsg(err instanceof Error ? err.message : "Could not open Chrome sign-in");
    } finally {
      setBusy(false);
    }
  };

  const handleManualResumeOAuth = async () => {
    setBusy(true);
    setErrMsg(null);
    try {
      await api.browserSignInResume();
      setDoneMsg(`Signed in on ${domain} · ${agentName} continuing in background`);
      props.onCompleted?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Could not resume browser");
    } finally {
      setBusy(false);
    }
  };

  const providerLabel =
    handoff.authMethod === "microsoft_oauth"
      ? "Microsoft"
      : handoff.authMethod === "apple_oauth"
        ? "Apple"
        : handoff.authMethod === "github_oauth"
          ? "GitHub"
          : "Google";

  if (resolved) {
    return (
      <div
        style={{
          maxWidth: 430,
          background: "linear-gradient(180deg, var(--bg-surface) 0%, var(--emerald-soft) 100%)",
          border: "1px solid var(--pigment-emerald)",
          borderRadius: 16,
          padding: "11px 14px",
          fontSize: 12.5,
          fontWeight: 650,
          color: "var(--pigment-emerald)",
          display: "flex",
          alignItems: "center",
          gap: 8,
        }}
      >
        <span>✅</span>
        <span>{doneMsg || `Completed on ${domain} · ${agentName} continued in background`}</span>
      </div>
    );
  }

  return (
    <div
      style={{
        width: "100%",
        maxWidth: 430,
        background: "var(--bg-surface)",
        border: "1px solid var(--glass-border-outer)",
        borderRadius: 18,
        padding: "14px 16px",
        boxShadow: "0 8px 24px rgba(34, 31, 28, 0.07)",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: "var(--ink-primary)",
            background: "var(--bg-well)",
            padding: "3px 10px",
            borderRadius: 999,
          }}
        >
          {handoff.mode === "password" ? "🔒" : handoff.mode === "otp" ? "📱" : handoff.mode === "oauth" ? "🔑" : "✨"}{" "}
          {domain}
        </span>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 700,
            color: "var(--pigment-emerald)",
            background: "var(--emerald-soft)",
            padding: "2px 8px",
            borderRadius: 999,
          }}
        >
          {handoff.mode === "password"
            ? "Zero-Leak · AI Never Sees Password"
            : handoff.mode === "otp"
              ? "Browser Stays Hidden"
              : handoff.mode === "oauth"
                ? "1-Click · Auto-Closes"
                : "Auto-Closes When Done"}
        </span>
      </div>

      {handoff.reason && (
        <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
          {handoff.reason}
        </div>
      )}

      {handoff.mode === "password" && (
        <form onSubmit={(e) => void handleSubmitLogin(e)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Email or username"
            autoComplete="username"
            required
            style={{
              width: "100%",
              padding: "9px 11px",
              borderRadius: 10,
              border: "1px solid var(--glass-border-outer)",
              background: "var(--bg-canvas)",
              color: "var(--ink-primary)",
              fontSize: 13,
            }}
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            autoComplete="current-password"
            required
            style={{
              width: "100%",
              padding: "9px 11px",
              borderRadius: 10,
              border: "1px solid var(--glass-border-outer)",
              background: "var(--bg-canvas)",
              color: "var(--ink-primary)",
              fontSize: 13,
            }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 11.5, color: "var(--ink-muted)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(e) => setSaveToVault(e.target.checked)}
              style={{ accentColor: "var(--agent-accent)" }}
            />
            <span>Save in encrypted local Vault (auto-login silently next time)</span>
          </label>
          <button
            type="submit"
            className="neev-btn neev-btn-accent"
            disabled={busy || !username.trim() || !password}
            style={{ padding: "9px 14px", fontSize: 13, width: "100%" }}
          >
            {busy ? "Signing in silently…" : "Sign In & Continue"}
          </button>
        </form>
      )}

      {handoff.mode === "otp" && (
        <form onSubmit={(e) => void handleSubmitOtp(e)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={otpCode}
            onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9a-zA-Z]/g, "").slice(0, 12))}
            placeholder="Enter 6-digit verification code"
            required
            style={{
              width: "100%",
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid var(--glass-border-outer)",
              background: "var(--bg-canvas)",
              color: "var(--ink-primary)",
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "0.22em",
              textAlign: "center",
            }}
          />
          <button
            type="submit"
            className="neev-btn neev-btn-accent"
            disabled={busy || otpCode.trim().length < 4}
            style={{ padding: "9px 14px", fontSize: 13, width: "100%" }}
          >
            {busy ? "Verifying in background…" : "Verify & Continue"}
          </button>
        </form>
      )}

      {handoff.mode === "oauth" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          {chromeOpened ? (
            <>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--pigment-emerald)",
                  background: "var(--emerald-soft)",
                  padding: "8px 10px",
                  borderRadius: 10,
                  lineHeight: 1.4,
                }}
              >
                ✓ Real Chrome window opened — finish signing in and close Chrome to auto-resume {agentName}.
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="neev-btn neev-btn-accent"
                  disabled={busy}
                  onClick={() => void handleManualResumeOAuth()}
                  style={{ padding: "8px 12px", fontSize: 12.5, flex: 1 }}
                >
                  {busy ? "Resuming…" : "I'm Signed In — Resume"}
                </button>
                <button
                  type="button"
                  className="neev-btn"
                  disabled={busy}
                  onClick={() => void handleStartOAuth()}
                  style={{ padding: "8px 12px", fontSize: 12 }}
                >
                  Re-open
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="neev-btn neev-btn-accent"
                disabled={busy}
                onClick={() => void handleStartOAuth()}
                style={{ padding: "9px 14px", fontSize: 13, width: "100%" }}
              >
                {busy ? "Opening Chrome…" : `Continue with ${providerLabel} ↗`}
              </button>
              <span style={{ fontSize: 11, color: "var(--ink-muted)", textAlign: "center" }}>
                Opens a real Chrome window — sign in and close it to auto-resume {agentName}.
              </span>
            </>
          )}
        </div>
      )}

      {handoff.mode === "guided" && (
        <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
          Opened a focused action sheet on the right — complete the check there and it will close automatically.
        </div>
      )}

      {errMsg && (
        <div style={{ fontSize: 11.5, color: "var(--pigment-vermilion)", fontWeight: 600 }}>
          {errMsg}
        </div>
      )}
    </div>
  );
}
