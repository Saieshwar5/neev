import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { VaultAuthMethod, VaultCredentialSummary, VaultStatus, VaultTrustTier } from "@neev/core";
import { SectionLabel } from "@neev/ui-kit";
import { api } from "../api.ts";

export interface VaultDrawerProps {
  open: boolean;
  sidebarCollapsed: boolean;
  embedded?: boolean;
  vaultStatus?: VaultStatus;
  refreshSeq: number;
  onClose: () => void;
  onRefreshBootstrap: () => void;
}

const TRUST_TIERS: { id: VaultTrustTier; label: string; className: string; desc: string }[] = [
  {
    id: "auto",
    label: "Auto-Login",
    className: "tier-auto",
    desc: "Blind-fills credentials (and optional TOTP) automatically.",
  },
  {
    id: "ask",
    label: "Ask First",
    className: "tier-ask",
    desc: "Queues a 1-click Needs Me approval before blind-filling.",
  },
  {
    id: "human_only",
    label: "Human-Only",
    className: "tier-human",
    desc: "Never autofilled by Kiran — hands browser directly to you.",
  },
];

function nextTier(current: VaultTrustTier): VaultTrustTier {
  if (current === "auto") return "ask";
  if (current === "ask") return "human_only";
  return "auto";
}

function tierInfo(tier: VaultTrustTier) {
  return TRUST_TIERS.find((t) => t.id === tier) ?? TRUST_TIERS[1]!;
}

function authMethodBadge(method?: VaultAuthMethod): string | null {
  switch (method) {
    case "google_oauth":
      return "Google OAuth";
    case "github_oauth":
      return "GitHub OAuth";
    case "microsoft_oauth":
      return "Microsoft OAuth";
    case "apple_oauth":
      return "Apple Sign-In";
    case "passkey":
      return "Passkey";
    default:
      return null;
  }
}

export function VaultDrawer(props: VaultDrawerProps) {
  const [status, setStatus] = useState<VaultStatus | null>(props.vaultStatus ?? null);
  const [credentials, setCredentials] = useState<VaultCredentialSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);

  // Init form state
  const [initPw, setInitPw] = useState("");
  const [initConfirm, setInitConfirm] = useState("");
  const [initAutoLock, setInitAutoLock] = useState(30);
  const [initSaveToKeyring, setInitSaveToKeyring] = useState(false);
  const [initBusy, setInitBusy] = useState(false);

  // Unlock form state
  const [unlockPw, setUnlockPw] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);

  // Add login form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [authMethod, setAuthMethod] = useState<VaultAuthMethod>("password");
  const [domain, setDomain] = useState("");
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [trustTier, setTrustTier] = useState<VaultTrustTier>("ask");
  const [totpSecret, setTotpSecret] = useState("");
  const [addBusy, setAddBusy] = useState(false);

  // Filter & per-row busy
  const [filter, setFilter] = useState("");
  const [busyCredId, setBusyCredId] = useState<string | null>(null);

  useEffect(() => {
    if (props.vaultStatus) setStatus(props.vaultStatus);
  }, [props.vaultStatus]);

  const loadVault = useCallback(async () => {
    if (!props.open) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const stRes = await api.vaultStatus();
      setStatus(stRes.status);
      if (stRes.status.initialized && stRes.status.unlocked) {
        const listRes = await api.vaultList();
        setCredentials(listRes.credentials);
        setStatus(listRes.status);
      } else {
        setCredentials([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    void loadVault();
  }, [props.open, props.refreshSeq, loadVault]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const filteredCredentials = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return credentials;
    return credentials.filter(
      (c) =>
        c.domain.toLowerCase().includes(q) ||
        c.label.toLowerCase().includes(q) ||
        c.username.toLowerCase().includes(q),
    );
  }, [credentials, filter]);

  async function handleInit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!initPw) {
      setErrorMsg("Enter a master password.");
      return;
    }
    if (initPw !== initConfirm) {
      setErrorMsg("Passwords do not match.");
      return;
    }
    setInitBusy(true);
    try {
      const res = await api.vaultInit({
        masterPassword: initPw,
        autoLockMinutes: Math.max(1, Math.min(1440, Number(initAutoLock) || 30)),
        saveToKeyring: initSaveToKeyring,
      });
      setStatus(res.status);
      setInitPw("");
      setInitConfirm("");
      setToast({
        tone: "ok",
        text: initSaveToKeyring
          ? "Encrypted vault initialized & saved to OS keyring."
          : "Encrypted AES-256-GCM vault initialized & unlocked.",
      });
      props.onRefreshBootstrap();
      await loadVault();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setInitBusy(false);
    }
  }

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!unlockPw) return;
    setErrorMsg(null);
    setUnlockBusy(true);
    try {
      const res = await api.vaultUnlock(unlockPw);
      setStatus(res.status);
      setUnlockPw("");
      setToast({ tone: "ok", text: "Vault unlocked." });
      props.onRefreshBootstrap();
      await loadVault();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlockBusy(false);
    }
  }

  async function handleLock() {
    setErrorMsg(null);
    try {
      const res = await api.vaultLock();
      setStatus(res.status);
      setCredentials([]);
      setShowAddForm(false);
      setToast({ tone: "ok", text: "Vault locked & memory cleared." });
      props.onRefreshBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleAddLogin(e: React.FormEvent) {
    e.preventDefault();
    const isPassword = authMethod === "password";
    if (!domain.trim()) return;
    if (isPassword && (!username.trim() || !password)) return;
    setErrorMsg(null);
    setAddBusy(true);
    try {
      await api.vaultAdd({
        domain: domain.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
        authMethod,
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(isPassword ? { password } : {}),
        ...(!isPassword && username.trim() ? { linkedAccount: username.trim() } : {}),
        trustTier: isPassword ? trustTier : "human_only",
        ...(isPassword && totpSecret.trim() ? { totpSecret: totpSecret.trim() } : {}),
      });
      setDomain("");
      setLabel("");
      setUsername("");
      setPassword("");
      setTotpSecret("");
      setTrustTier("ask");
      setAuthMethod("password");
      setShowAddForm(false);
      setToast({
        tone: "ok",
        text: isPassword ? "Login encrypted and saved to local vault." : "OAuth app recorded in vault.",
      });
      props.onRefreshBootstrap();
      await loadVault();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAddBusy(false);
    }
  }

  async function handleCycleTier(cred: VaultCredentialSummary) {
    const next = nextTier(cred.trustTier);
    setBusyCredId(cred.id);
    setErrorMsg(null);
    try {
      await api.vaultUpdate(cred.id, { trustTier: next });
      setToast({ tone: "ok", text: `${cred.domain} → ${tierInfo(next).label}` });
      props.onRefreshBootstrap();
      await loadVault();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyCredId(null);
    }
  }

  async function handleBlindFill(cred: VaultCredentialSummary) {
    setBusyCredId(cred.id);
    setErrorMsg(null);
    try {
      if (cred.authMethod && cred.authMethod !== "password") {
        await api.browserSignInChrome(`https://${cred.domain}`);
        setToast({ tone: "ok", text: `Opened clean Chrome for ${cred.label} (${authMethodBadge(cred.authMethod) || cred.authMethod}).` });
        props.onRefreshBootstrap();
        return;
      }
      const res = await api.vaultBlindFill({ credentialId: cred.id, approvedByHuman: true });
      const tone =
        res.action === "filled"
          ? "ok"
          : res.action === "error" || res.action === "vault_locked"
            ? "err"
            : "warn";
      setToast({ tone, text: res.message || `Blind fill: ${res.action}` });
      props.onRefreshBootstrap();
    } catch (err) {
      setToast({ tone: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyCredId(null);
    }
  }

  async function handleDelete(cred: VaultCredentialSummary) {
    setBusyCredId(cred.id);
    setErrorMsg(null);
    try {
      await api.vaultDelete(cred.id);
      setToast({ tone: "ok", text: `Removed login for ${cred.domain}.` });
      props.onRefreshBootstrap();
      await loadVault();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyCredId(null);
    }
  }

  if (!props.open && !props.embedded) return null;

  const leftOffset = props.sidebarCollapsed ? 56 : 196;

  return (
    <aside
      className={props.embedded ? "embedded-os-panel" : "left-slide-drawer"}
      style={props.embedded ? undefined : { left: leftOffset, width: 344 }}
      role={props.embedded ? "region" : "dialog"}
      aria-label="Neev Encrypted Password Vault"
    >
      {/* Top Bar */}
      {!props.embedded && (
      <div className="drawer-header">
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          <span style={{ fontSize: 14 }}>🔐</span>
          <span style={{ fontWeight: 800, fontSize: 13, letterSpacing: "0.01em" }}>Password Vault</span>
        </div>
        <button
          type="button"
          className="micro-action-btn"
          style={{ padding: "3px 6px", fontSize: 12 }}
          onClick={props.onClose}
          title="Close Vault (Esc)"
        >
          ✕
        </button>
      </div>
      )}

      {/* Notices / Toasts */}
      {errorMsg && <div className="drawer-banner is-error">{errorMsg}</div>}
      {toast && (
        <div className={`drawer-banner ${toast.tone === "ok" ? "is-ok" : toast.tone === "warn" ? "is-warn" : "is-error"}`}>
          {toast.text}
        </div>
      )}

      <div className="drawer-body" style={{ padding: "12px" }}>
        {loading && !status ? (
          <div className="drawer-empty">Checking encrypted vault…</div>
        ) : !status?.initialized ? (
          /* STATE 1: UNINITIALIZED */
          <form className="vault-state-card" onSubmit={handleInit}>
            <div style={{ fontWeight: 800, fontSize: 13, lineHeight: 1.35 }}>
              Create Neev Encrypted Vault
            </div>
            <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 2 }}>
              AES-256-GCM · Local Only · Zero Cloud Sync
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              <div>
                <SectionLabel>Master Password</SectionLabel>
                <input
                  autoFocus
                  type="password"
                  className="neev-input"
                  style={{ fontSize: 12.5, padding: "6px 9px" }}
                  placeholder="Create strong master password…"
                  value={initPw}
                  onChange={(e) => setInitPw(e.target.value)}
                />
              </div>

              <div>
                <SectionLabel>Confirm Master Password</SectionLabel>
                <input
                  type="password"
                  className="neev-input"
                  style={{ fontSize: 12.5, padding: "6px 9px" }}
                  placeholder="Re-enter master password…"
                  value={initConfirm}
                  onChange={(e) => setInitConfirm(e.target.value)}
                />
              </div>

              <div>
                <SectionLabel>Auto-Lock After (Minutes)</SectionLabel>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  className="neev-input tabular"
                  style={{ fontSize: 12.5, padding: "6px 9px" }}
                  value={initAutoLock}
                  onChange={(e) => setInitAutoLock(Number(e.target.value))}
                />
              </div>

              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  fontSize: 11.5,
                  color: "var(--ink-secondary)",
                  cursor: "pointer",
                  marginTop: 2,
                }}
              >
                <input
                  type="checkbox"
                  checked={initSaveToKeyring}
                  onChange={(e) => setInitSaveToKeyring(e.target.checked)}
                />
                <span>Remember master password in OS Keyring (auto-unlock on startup)</span>
              </label>

              <button
                type="submit"
                className="neev-btn neev-btn-accent"
                style={{ width: "100%", marginTop: 4 }}
                disabled={initBusy || !initPw || !initConfirm}
              >
                {initBusy ? "Initializing…" : "Initialize Vault"}
              </button>
            </div>
          </form>
        ) : !status.unlocked ? (
          /* STATE 2: LOCKED */
          <form className="vault-state-card" onSubmit={handleUnlock}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontWeight: 800, fontSize: 13 }}>🔒 Vault Locked</span>
              <span className="neev-badge tabular" style={{ fontSize: 10 }}>
                {status.count} saved
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 4, lineHeight: 1.45 }}>
              Enter Master Password to unlock blind-fill logins (auto-locks after {status.autoLockMinutes}m).
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              <input
                autoFocus
                type="password"
                className="neev-input"
                style={{ fontSize: 12.5, padding: "6px 9px" }}
                placeholder="Master password…"
                value={unlockPw}
                onChange={(e) => setUnlockPw(e.target.value)}
              />
              <button
                type="submit"
                className="neev-btn neev-btn-accent"
                style={{ width: "100%" }}
                disabled={unlockBusy || !unlockPw}
              >
                {unlockBusy ? "Unlocking…" : "Unlock Vault"}
              </button>
            </div>
          </form>
        ) : (
          /* STATE 3: UNLOCKED */
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {/* Unlocked Header Strip */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <span className="vault-unlocked-badge tabular">
                🔓 Unlocked · {credentials.length}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <button
                  type="button"
                  className={`micro-action-btn ${showAddForm ? "is-active-pill" : ""}`}
                  style={{ border: "1px solid var(--border-subtle)", padding: "3px 8px", fontSize: 11, fontWeight: 800 }}
                  onClick={() => setShowAddForm((v) => !v)}
                >
                  + Add Login
                </button>
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{ border: "1px solid var(--border-subtle)", padding: "3px 8px", fontSize: 11 }}
                  onClick={() => void handleLock()}
                  title="Lock vault immediately"
                >
                  🔒 Lock
                </button>
              </div>
            </div>

            {/* Zero-Leak Info Callout */}
            <div className="vault-callout">
              🛡️ <b>Zero-Leak Blind Fill:</b> Kiran never sees your passwords or TOTP seeds. OAuth apps open real Chrome cleanly.
            </div>

            {/* Add Login Form */}
            {showAddForm && (
              <form className="vault-add-form" onSubmit={handleAddLogin}>
                <SectionLabel>Add Site Login</SectionLabel>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  <div className="vault-tier-pills">
                    <button
                      type="button"
                      className={`vault-tier-pill ${authMethod === "password" ? "is-selected" : ""}`}
                      onClick={() => setAuthMethod("password")}
                    >
                      🔑 Password
                    </button>
                    <button
                      type="button"
                      className={`vault-tier-pill ${authMethod === "google_oauth" ? "is-selected" : ""}`}
                      onClick={() => setAuthMethod("google_oauth")}
                    >
                      G Google OAuth
                    </button>
                  </div>

                  <input
                    autoFocus
                    className="neev-input"
                    style={{ fontSize: 12, padding: "5px 8px" }}
                    placeholder={authMethod === "password" ? "Domain (e.g. portal.shiprocket.in)" : "App Domain (e.g. linear.app)"}
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                  />
                  <input
                    className="neev-input"
                    style={{ fontSize: 12, padding: "5px 8px" }}
                    placeholder="Label (optional, e.g. Shiprocket or Linear)"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                  <input
                    className="neev-input"
                    style={{ fontSize: 12, padding: "5px 8px" }}
                    placeholder={authMethod === "password" ? "Username / Email" : "Linked Google Email (optional)"}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />

                  {authMethod === "password" ? (
                    <>
                      <input
                        type="password"
                        className="neev-input"
                        style={{ fontSize: 12, padding: "5px 8px" }}
                        placeholder="Password (masked & encrypted)"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />

                      <div>
                        <SectionLabel>Trust Tier</SectionLabel>
                        <div className="vault-tier-pills">
                          {TRUST_TIERS.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              className={`vault-tier-pill ${t.className} ${trustTier === t.id ? "is-selected" : ""}`}
                              onClick={() => setTrustTier(t.id)}
                              title={t.desc}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <SectionLabel>TOTP Secret (Optional)</SectionLabel>
                        <input
                          type="password"
                          className="neev-input tabular"
                          style={{ fontSize: 12, padding: "5px 8px" }}
                          placeholder="Base32 authenticator secret (optional)…"
                          value={totpSecret}
                          onChange={(e) => setTotpSecret(e.target.value)}
                        />
                        <div style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 3, lineHeight: 1.35 }}>
                          Optional TOTP blind-fill works only on Auto-Login sites.
                        </div>
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: 11, color: "var(--ink-muted)", lineHeight: 1.4 }}>
                      No password stored. When Kiran encounters this site signed out, it will pause and offer 1-click Clean Chrome Google sign-in.
                    </div>
                  )}

                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 2 }}>
                    <button
                      type="button"
                      className="micro-action-btn"
                      onClick={() => setShowAddForm(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="neev-btn neev-btn-accent"
                      style={{ padding: "4px 10px", fontSize: 11 }}
                      disabled={
                        addBusy ||
                        !domain.trim() ||
                        (authMethod === "password" && (!username.trim() || !password))
                      }
                    >
                      {addBusy ? "Saving…" : authMethod === "password" ? "Save Login" : "Save OAuth App"}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Filter input when several credentials exist */}
            {credentials.length > 3 && (
              <input
                className="neev-input"
                style={{ fontSize: 12, padding: "5px 8px" }}
                placeholder="Filter saved logins by domain or username…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}

            {/* Saved Credentials List */}
            {filteredCredentials.length === 0 ? (
              <div className="drawer-empty">
                {credentials.length === 0
                  ? "No logins saved yet. Click + Add Login to store your first site."
                  : `No saved logins match "${filter}".`}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                {filteredCredentials.map((cred) => {
                  const tier = tierInfo(cred.trustTier);
                  const oauthLabel = authMethodBadge(cred.authMethod);
                  const isOAuth = Boolean(oauthLabel);
                  const busy = busyCredId === cred.id;
                  return (
                    <div key={cred.id} className="vault-cred-card">
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6 }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="vault-cred-domain">{cred.domain}</div>
                          {cred.label && cred.label !== cred.domain && (
                            <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>{cred.label}</div>
                          )}
                        </div>
                        {!isOAuth ? (
                          <button
                            type="button"
                            className={`vault-tier-badge ${tier.className}`}
                            disabled={busy}
                            onClick={() => void handleCycleTier(cred)}
                            title={`${tier.desc} (Click to cycle trust tier)`}
                          >
                            {tier.label}
                          </button>
                        ) : (
                          <span className="vault-tier-badge tier-human" title="OAuth app — signed in via browser session">
                            {oauthLabel}
                          </span>
                        )}
                      </div>

                      <div className="vault-cred-user tabular">
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          {cred.linkedAccount || cred.username}
                        </span>
                        {!isOAuth && <span style={{ color: "var(--ink-muted)", flexShrink: 0 }}>••••••••</span>}
                      </div>

                      <div className="vault-cred-footer">
                        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                          {cred.hasTotp && (
                            <span className="vault-totp-badge tabular" title="TOTP secret stored in encrypted vault">
                              TOTP ✓
                            </span>
                          )}
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                          <button
                            type="button"
                            className="file-action-btn is-open"
                            disabled={busy}
                            onClick={() => void handleBlindFill(cred)}
                            title={
                              isOAuth
                                ? "Open real Chrome to sign into this OAuth app cleanly"
                                : "Blind-fill this credential into the active browser tab"
                            }
                          >
                            {busy ? "…" : isOAuth ? "🔑 Sign In" : "Blind Fill"}
                          </button>
                          <button
                            type="button"
                            className="file-action-del"
                            disabled={busy}
                            onClick={() => void handleDelete(cred)}
                            title={`Delete ${cred.domain}`}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
