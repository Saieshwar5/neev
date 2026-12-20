/**
 * Zero-Leak Blind Autofill & 2FA / Banking / Checkout Handoff Engine.
 *
 * Security model:
 * - Secrets are resolved inside `neevd` and injected directly into Chromium inputs
 *   over raw CDP without ever passing through LLM context, tool outputs, or REST logs.
 * - Enforces the 3 Trust Tiers strictly:
 *   - `auto`: blind-fill username + password (+ optional TOTP ONLY on `auto`)
 *   - `ask`: raise a Needs Me approval card first; only fill when `approvedByHuman === true` (no TOTP)
 *   - `human_only`: hard-block agent, switch tab to `You Driving`, open browser & raise Needs Me
 * - Sensitive checkout / banking / SMS-OTP / passkey pages ALWAYS hand off to the founder immediately.
 */
import type { VaultAuthMethod } from "@neev/core";
import { checkUrlSecurity, type NeevPasswordVault } from "./vault.ts";

export type BlindFillField = "username" | "password" | "totp";

export interface BlindFillResult {
  ok: boolean;
  action:
    | "filled"
    | "needs_approval"
    | "handoff_human_only"
    | "handoff_oauth"
    | "handoff_challenge"
    | "vault_locked"
    | "no_match"
    | "error";
  domain?: string;
  credentialId?: string;
  label?: string;
  authMethod?: VaultAuthMethod;
  filledFields?: BlindFillField[];
  needsMeId?: string;
  message: string;
}

export interface BlindFillDeps {
  vault: NeevPasswordVault;
  /** Inspect the currently active (or requested) browser tab */
  getActiveTab: (tabId?: string) => { id: string; url: string; title: string; private: boolean } | null;
  /** Inject credentials directly via CDP inside neevd (never returning secrets) */
  injectCredentialsIntoTab: (
    tabId: string,
    payload: { username: string; password: string; totpCode?: string; submit?: boolean },
  ) => Promise<{ filledFields: BlindFillField[]; detectedChallenge?: string }>;
  switchTabToUser?: (tabId: string) => void;
  requestBrowserOpen?: (opts: {
    reason: string;
    tabId?: string;
    url?: string;
    handoffToUser: boolean;
    needsMeId?: string;
    authMethod?: string;
  }) => void;
  raiseNeedsMe?: (input: {
    category: "money_commitment" | "blocked_job" | "ops_exception";
    severity: "high" | "medium";
    title: string;
    impact: string;
    recommendation: string;
    url?: string;
    kind?: "action_approval" | "human_handoff";
    credentialId?: string;
    tabId?: string;
    domain?: string;
    username?: string;
    label?: string;
    submit?: boolean;
    authMethod?: VaultAuthMethod;
    canOpenCleanChrome?: boolean;
    taskId?: string;
  }) => string;
}

export interface BlindFillOptions {
  credentialId?: string;
  tabId?: string;
  taskId?: string;
  submit?: boolean;
  approvedByHuman?: boolean;
  pageSnippet?: string;
}

export interface SensitiveHandoffCheck {
  sensitive: boolean;
  reason?: string;
  category?: "money_commitment" | "blocked_job";
}

const BANKING_PAYMENT_URL_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /stripe\.com\/pay\b/i, reason: "Stripe payment checkout detected" },
  { re: /(?:checkout|buy|billing)\.stripe\.com/i, reason: "Stripe checkout/billing page detected" },
  { re: /\brazorpay\b/i, reason: "Razorpay payment gateway detected" },
  { re: /\bnetbanking\b/i, reason: "Netbanking portal detected" },
  { re: /\bhdfcbank\b/i, reason: "HDFC Bank portal detected" },
  { re: /\bicicibank\b/i, reason: "ICICI Bank portal detected" },
  { re: /(?:^|[./-])(?:online)?sbi(?:card)?(?:[./-]|$)/i, reason: "SBI banking portal detected" },
  { re: /\b(?:axisbank|kotak|indusind|yesbank|idfcfirstbank|federalbank)\b/i, reason: "Banking portal detected" },
  { re: /\b(?:paypal\.com\/checkout|cashfree|payu\.in|billdesk|ccavenue|juspay|phonepe|instamojo)\b/i, reason: "Payment gateway detected" },
  { re: /(?:^|[./-])checkout(?:[./?-]|$)/i, reason: "Payment checkout page detected" },
  { re: /\/(?:payment|pay\/|billing\/pay|upi|3ds|acs)\b/i, reason: "Payment authorization flow detected" },
];

const CHALLENGE_URL_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /\/(?:webauthn|passkey|sms-otp|verify-identity)\b/i, reason: "Interactive identity challenge detected" },
];

const PAYMENT_TEXT_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /\bconfirm\s+payment\b/i, reason: "Payment confirmation prompt detected" },
  { re: /\bcomplete\s+payment\b/i, reason: "Payment completion prompt detected" },
  { re: /\bauthorize\s+payment\b/i, reason: "Payment authorization prompt detected" },
  { re: /\bnetbanking\b/i, reason: "Netbanking payment flow detected" },
  { re: /\b3d\s*secure\b/i, reason: "3D Secure payment verification detected" },
  { re: /\benter\s+mpin\b/i, reason: "UPI/Banking MPIN prompt detected" },
];

const CHALLENGE_TEXT_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /\benter\s+sms\s+otp\b/i, reason: "SMS OTP verification required" },
  { re: /\bsms\s+otp\b/i, reason: "SMS OTP verification required" },
  { re: /\botp\s+sent\s+to\s+(?:your\s+)?(?:mobile|phone|sms|number)\b/i, reason: "SMS OTP verification required" },
  { re: /\bpasskey\b/i, reason: "Passkey authentication required" },
  { re: /\bsecurity\s+key\b/i, reason: "Hardware security key required" },
  { re: /\bverify\s+it['’]s\s+you\b/i, reason: "Identity verification challenge detected" },
  { re: /\bconfirm\s+it['’]s\s+you\b/i, reason: "Identity verification challenge detected" },
  { re: /\bi['’]m\s+not\s+a\s+robot\b/i, reason: "CAPTCHA verification required" },
  { re: /\bcomplete\s+the\s+captcha\b/i, reason: "CAPTCHA verification required" },
];

function safeHostname(rawUrl: string): string | undefined {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    return h || undefined;
  } catch {
    return undefined;
  }
}

function redactSecrets(text: string, secrets: (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length > 0) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  return out;
}

/**
 * Detect banking, payment checkout, SMS OTP, passkey, security key, or identity
 * verification screens that must ALWAYS be handed off immediately to the human user.
 */
export function detectSensitiveHandoff(url: string, pageTextSnippet?: string): SensitiveHandoffCheck {
  const rawUrl = String(url ?? "").trim();
  const snippet = String(pageTextSnippet ?? "").trim();

  if (rawUrl) {
    for (const rule of BANKING_PAYMENT_URL_PATTERNS) {
      if (rule.re.test(rawUrl)) {
        return { sensitive: true, reason: rule.reason, category: "money_commitment" };
      }
    }
    for (const rule of CHALLENGE_URL_PATTERNS) {
      if (rule.re.test(rawUrl)) {
        return { sensitive: true, reason: rule.reason, category: "blocked_job" };
      }
    }
  }

  if (snippet) {
    for (const rule of PAYMENT_TEXT_PATTERNS) {
      if (rule.re.test(snippet)) {
        return { sensitive: true, reason: rule.reason, category: "money_commitment" };
      }
    }
    for (const rule of CHALLENGE_TEXT_PATTERNS) {
      if (rule.re.test(snippet)) {
        return { sensitive: true, reason: rule.reason, category: "blocked_job" };
      }
    }
  }

  return { sensitive: false };
}

function authMethodLabel(method: VaultAuthMethod): string {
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
      return "Password";
  }
}

/**
 * Execute zero-leak blind autofill against the active browser tab, enforcing
 * private tab shielding, sensitive banking/2FA handoff, vault lock state,
 * exact anti-phishing domain matching, OAuth metadata handoff, and the 3 Trust Tiers.
 */
export async function blindFillActiveTab(
  deps: BlindFillDeps,
  opts: BlindFillOptions = {},
): Promise<BlindFillResult> {
  const tab = deps.getActiveTab(opts.tabId);
  if (!tab) {
    return {
      ok: false,
      action: "error",
      message: "No active browser tab available for blind autofill.",
    };
  }

  const tabDomain = safeHostname(tab.url);

  // 1. Private tab shield
  if (tab.private) {
    return {
      ok: false,
      action: "error",
      domain: tabDomain,
      message: `Tab "${tab.title || tabDomain || tab.id}" is marked Private — blind autofill is disabled.`,
    };
  }

  // 2. Immediate sensitive banking / checkout / SMS-OTP / passkey handoff
  const sensitive = detectSensitiveHandoff(tab.url, opts.pageSnippet);
  if (sensitive.sensitive) {
    const reason = sensitive.reason ?? "Sensitive verification or payment page detected";
    deps.switchTabToUser?.(tab.id);
    const needsMeId = deps.raiseNeedsMe?.({
      category: sensitive.category ?? "blocked_job",
      severity: "high",
      kind: "human_handoff",
      title: `Your turn in browser: ${reason}`,
      impact: "Blind autofill paused automatically and switched the tab to You Driving.",
      recommendation: "Complete the banking, payment, or verification step directly in WEB, then hand back if needed.",
      url: tab.url,
      tabId: tab.id,
      domain: tabDomain,
      taskId: opts.taskId,
    });
    deps.requestBrowserOpen?.({
      reason,
      tabId: tab.id,
      url: tab.url,
      handoffToUser: true,
      ...(needsMeId ? { needsMeId } : {}),
    });
    return {
      ok: false,
      action: "handoff_challenge",
      domain: tabDomain,
      ...(needsMeId ? { needsMeId } : {}),
      message: `Handed off to You Driving: ${reason}.`,
    };
  }

  // 3. Vault lock / initialization check
  const vaultStatus = deps.vault.status();
  if (!vaultStatus.initialized) {
    return {
      ok: false,
      action: "vault_locked",
      domain: tabDomain,
      message: "Password vault is not initialized. Set up your master password in Vault first.",
    };
  }
  if (!vaultStatus.unlocked) {
    return {
      ok: false,
      action: "vault_locked",
      domain: tabDomain,
      message: "Password vault is locked. Unlock your vault to enable blind autofill.",
    };
  }

  // 4. Anti-phishing exact / verified domain matching
  const urlSec = checkUrlSecurity(tab.url);
  if (!urlSec.ok) {
    return {
      ok: false,
      action: "no_match",
      domain: urlSec.hostname ?? tabDomain,
      message: urlSec.insecureHttp
        ? `Refused blind autofill on insecure HTTP URL (${urlSec.hostname}). HTTPS is required.`
        : `Refused blind autofill: ${urlSec.reason ?? "unverified URL"}.`,
    };
  }

  const resolved = deps.vault.resolveSecretForExactUrl(tab.url, opts.credentialId);
  if (!resolved) {
    return {
      ok: false,
      action: "no_match",
      domain: tabDomain,
      message: `No matching vault credential found for ${tabDomain ?? "this page"}.`,
    };
  }

  // 4b. OAuth / SSO / Passkey metadata entry -> never attempt password blind-fill; hand off cleanly
  if (resolved.authMethod && resolved.authMethod !== "password") {
    const provider = authMethodLabel(resolved.authMethod);
    const canOpenCleanChrome =
      resolved.authMethod === "google_oauth" ||
      resolved.authMethod === "microsoft_oauth" ||
      resolved.authMethod === "apple_oauth";
    const reason = `${resolved.label} uses ${provider} — sign in directly so the browser session is saved`;
    deps.switchTabToUser?.(tab.id);
    const needsMeId = deps.raiseNeedsMe?.({
      category: "blocked_job",
      severity: "high",
      kind: "human_handoff",
      title: `Browser needs you: Sign in with ${provider} (${resolved.label})`,
      impact: `${resolved.label} (${resolved.domain}) uses ${provider}${resolved.linkedAccount ? ` (${resolved.linkedAccount})` : ""}. Agents never handle OAuth sign-in.`,
      recommendation: canOpenCleanChrome
        ? "Click 'Open Chrome & Sign In' to complete Google/SSO sign-in cleanly, then close Chrome to auto-resume."
        : "Complete sign-in in WEB, then click 'Done — Hand Back' to resume.",
      url: tab.url,
      tabId: tab.id,
      domain: resolved.domain,
      label: resolved.label,
      credentialId: resolved.id,
      authMethod: resolved.authMethod,
      canOpenCleanChrome,
      taskId: opts.taskId,
    });
    deps.requestBrowserOpen?.({
      reason,
      tabId: tab.id,
      url: tab.url,
      handoffToUser: true,
      ...(needsMeId ? { needsMeId } : {}),
      authMethod: resolved.authMethod,
    });
    return {
      ok: false,
      action: "handoff_oauth",
      domain: resolved.domain,
      credentialId: resolved.id,
      label: resolved.label,
      authMethod: resolved.authMethod,
      ...(needsMeId ? { needsMeId } : {}),
      message: `${resolved.label} (${resolved.domain}) uses ${provider}. Switched tab to You Driving and raised a sign-in request.`,
    };
  }

  // 5. Trust Tier: `human_only` -> hard block + You Driving + browser open + Needs Me
  if (resolved.trustTier === "human_only") {
    const reason = `Human-only credential "${resolved.label}" (${resolved.domain}) requires manual sign-in`;
    deps.switchTabToUser?.(tab.id);
    const needsMeId = deps.raiseNeedsMe?.({
      category: "money_commitment",
      severity: "high",
      kind: "human_handoff",
      title: `Human-only sign-in required: ${resolved.label}`,
      impact: `Kiran is blocked from autofilling "${resolved.label}" (${resolved.domain}). Tab switched to You Driving.`,
      recommendation: "Sign in manually in WEB, then hand back control when ready.",
      url: tab.url,
      tabId: tab.id,
      domain: resolved.domain,
      label: resolved.label,
      credentialId: resolved.id,
      authMethod: resolved.authMethod,
      taskId: opts.taskId,
    });
    deps.requestBrowserOpen?.({
      reason,
      tabId: tab.id,
      url: tab.url,
      handoffToUser: true,
      ...(needsMeId ? { needsMeId } : {}),
    });
    return {
      ok: false,
      action: "handoff_human_only",
      domain: resolved.domain,
      credentialId: resolved.id,
      label: resolved.label,
      ...(needsMeId ? { needsMeId } : {}),
      message: `Blocked blind autofill for Human-Only account "${resolved.label}" (${resolved.domain}). Switched tab to You Driving.`,
    };
  }

  // 6. Trust Tier: `ask` -> require explicit human approval before injecting
  if (resolved.trustTier === "ask" && opts.approvedByHuman !== true) {
    const needsMeId = deps.raiseNeedsMe?.({
      category: "blocked_job",
      severity: "medium",
      kind: "action_approval",
      title: `Approve blind login: ${resolved.label} (${resolved.domain})`,
      impact: `Kiran wants to blind-fill account "${resolved.username}" on ${resolved.domain} without seeing the password.`,
      recommendation: "Approve once to inject credentials directly into the active tab, or decline to keep it untouched.",
      url: tab.url,
      tabId: tab.id,
      domain: resolved.domain,
      username: resolved.username,
      label: resolved.label,
      credentialId: resolved.id,
      submit: opts.submit === true,
      taskId: opts.taskId,
    });
    return {
      ok: false,
      action: "needs_approval",
      domain: resolved.domain,
      credentialId: resolved.id,
      label: resolved.label,
      ...(needsMeId ? { needsMeId } : {}),
      message: `Approval required before blind-filling "${resolved.label}" (${resolved.username}) on ${resolved.domain}.`,
    };
  }

  // 7. Authorized fill (`auto`, or `ask` with `approvedByHuman: true`)
  // Locked Q10 rule: TOTP code is ONLY passed for `trustTier === "auto"`.
  const totpCode = resolved.trustTier === "auto" ? resolved.totpCode : undefined;

  let injected: { filledFields: BlindFillField[]; detectedChallenge?: string };
  try {
    injected = await deps.injectCredentialsIntoTab(tab.id, {
      username: resolved.username,
      password: resolved.password,
      ...(totpCode ? { totpCode } : {}),
      submit: opts.submit === true,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecrets(rawMsg, [resolved.password, totpCode]);
    return {
      ok: false,
      action: "error",
      domain: resolved.domain,
      credentialId: resolved.id,
      label: resolved.label,
      message: `Blind autofill injection failed on ${resolved.domain}: ${safeMsg}`,
    };
  }

  if (injected.filledFields.length > 0) {
    deps.vault.touchLastUsed(resolved.id);
  }

  if (injected.detectedChallenge) {
    const safeChallenge = redactSecrets(injected.detectedChallenge, [resolved.password, totpCode]);
    deps.switchTabToUser?.(tab.id);
    const needsMeId = deps.raiseNeedsMe?.({
      category: "blocked_job",
      severity: "high",
      kind: "human_handoff",
      title: `Verification challenge on ${resolved.label}: ${safeChallenge}`,
      impact: "Blind autofill paused and switched the tab to You Driving.",
      recommendation: "Complete the verification step directly in WEB.",
      url: tab.url,
      tabId: tab.id,
      domain: resolved.domain,
      label: resolved.label,
      taskId: opts.taskId,
    });
    deps.requestBrowserOpen?.({
      reason: safeChallenge,
      tabId: tab.id,
      url: tab.url,
      handoffToUser: true,
      ...(needsMeId ? { needsMeId } : {}),
    });
    return {
      ok: false,
      action: "handoff_challenge",
      domain: resolved.domain,
      credentialId: resolved.id,
      label: resolved.label,
      filledFields: injected.filledFields,
      ...(needsMeId ? { needsMeId } : {}),
      message: `Verification challenge on ${resolved.domain} (${safeChallenge}). Switched tab to You Driving.`,
    };
  }

  const fieldSummary =
    injected.filledFields.length > 0 ? injected.filledFields.join(", ") : "no visible fields";
  return {
    ok: true,
    action: "filled",
    domain: resolved.domain,
    credentialId: resolved.id,
    label: resolved.label,
    filledFields: injected.filledFields,
    message: `Blind-filled ${fieldSummary} for "${resolved.label}" (${resolved.username}) on ${resolved.domain}.`,
  };
}

export type CdpExecFn = (
  tabId: string,
  method: string,
  params: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/**
 * Shared in-page helper snippet that walks the main document, open Shadow DOMs,
 * and same-origin iframes to discover visible login inputs/buttons.
 */
const DEEP_QUERY_HELPER = `
      const collectDeep = (root, selector, out = [], seen = new Set()) => {
        if (!root || seen.has(root)) return out;
        seen.add(root);
        try {
          const matches = root.querySelectorAll(selector);
          for (const el of matches) out.push(el);
          const all = root.querySelectorAll("*");
          for (const el of all) {
            if (el.shadowRoot) collectDeep(el.shadowRoot, selector, out, seen);
            if (el.tagName === "IFRAME") {
              try {
                if (el.contentDocument) collectDeep(el.contentDocument, selector, out, seen);
              } catch {}
            }
          }
        } catch {}
        return out;
      };
`;

/**
 * Create a React/framework-safe CDP credential injector that writes directly to
 * Chromium `HTMLInputElement.prototype.value` and dispatches `input`/`change` events
 * across the main document, open Shadow DOMs, and same-origin iframes without ever
 * logging or returning secret values.
 */
export function createCdpBlindInjector(
  execCdp: CdpExecFn,
): BlindFillDeps["injectCredentialsIntoTab"] {
  return async (tabId, payload) => {
    const serialized = JSON.stringify({
      u: payload.username,
      p: payload.password,
      t: payload.totpCode ?? "",
      s: payload.submit === true,
    });

    const expression = `((data) => {
      const rootSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      const setReactValue = (el, val) => {
        const win = el.ownerDocument?.defaultView || window;
        const nativeSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set || rootSetter;
        el.focus();
        if (nativeSetter) {
          nativeSetter.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      };

      const isVisible = (el) => {
        if (!el || el.disabled || el.readOnly) return false;
        const win = el.ownerDocument?.defaultView || window;
        const style = win.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 4 && rect.height >= 4;
      };
      ${DEEP_QUERY_HELPER}
      const inputs = collectDeep(document, "input").filter(isVisible);
      const attrText = (el) =>
        [
          el.getAttribute("autocomplete") || "",
          el.getAttribute("name") || "",
          el.getAttribute("id") || "",
          el.getAttribute("placeholder") || "",
          el.getAttribute("aria-label") || "",
        ].join(" ").toLowerCase();

      const filled = [];
      let passwordEl = inputs.find((el) => (el.type || "").toLowerCase() === "password") || null;

      const isOtpLike = (el) => {
        const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
        if (ac === "one-time-code") return true;
        return /(totp|otp|2fa|mfa|authenticator|verification.?code|auth.?code|one.?time)/i.test(attrText(el));
      };

      const isNonTextType = (t) =>
        ["password", "hidden", "checkbox", "radio", "submit", "button", "file", "image", "reset", "range", "color", "search"].includes(t);

      let usernameEl =
        inputs.find((el) => {
          const t = (el.type || "text").toLowerCase();
          if (isNonTextType(t) || isOtpLike(el)) return false;
          const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
          if (ac === "username" || ac === "email") return true;
          if (t === "email") return true;
          return /(user|email|login|account|phone|mobile|member)/i.test(attrText(el));
        }) || null;

      if (!usernameEl && passwordEl) {
        const scope = passwordEl.form
          ? collectDeep(passwordEl.form, "input").filter(isVisible)
          : inputs;
        const pwIdx = scope.indexOf(passwordEl);
        for (let i = pwIdx - 1; i >= 0; i--) {
          const cand = scope[i];
          const t = (cand.type || "text").toLowerCase();
          if (!isNonTextType(t) && !isOtpLike(cand)) {
            usernameEl = cand;
            break;
          }
        }
      }

      if (usernameEl && data.u) {
        setReactValue(usernameEl, data.u);
        filled.push("username");
      }

      if (passwordEl && data.p) {
        setReactValue(passwordEl, data.p);
        filled.push("password");
      }

      if (data.t) {
        const otpEl = inputs.find((el) => el !== passwordEl && el !== usernameEl && isOtpLike(el)) || null;
        if (otpEl) {
          setReactValue(otpEl, data.t);
          filled.push("totp");
        } else {
          const singleBoxes = inputs.filter(
            (el) => el !== passwordEl && el !== usernameEl && el.maxLength === 1 && !isNonTextType((el.type || "text").toLowerCase()),
          );
          if (singleBoxes.length === data.t.length) {
            for (let i = 0; i < singleBoxes.length; i++) {
              setReactValue(singleBoxes[i], data.t[i]);
            }
            filled.push("totp");
          }
        }
      }

      const bodyText = (document.body ? document.body.innerText : "").slice(0, 6000);
      let detectedChallenge;
      if (document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')) {
        detectedChallenge = "CAPTCHA verification widget detected";
      } else if (/\\b(?:enter\\s+sms\\s+otp|sms\\s+otp|passkey|security\\s+key|verify\\s+it['’]s\\s+you|confirm\\s+payment)\\b/i.test(bodyText)) {
        detectedChallenge = "Interactive verification or payment prompt detected on page";
      }

      let clickedNext = false;
      if (data.s && !detectedChallenge && filled.length > 0) {
        const form = (passwordEl && passwordEl.form) || (usernameEl && usernameEl.form) || null;
        const submitBtn =
          (form && form.querySelector('button[type="submit"], input[type="submit"]')) ||
          collectDeep(form || document, 'button, input[type="submit"]').filter(isVisible).find((btn) =>
            /^(sign in|log in|login|continue|next|verify|submit)$/i.test((btn.innerText || btn.value || "").trim()),
          ) ||
          null;
        if (submitBtn && typeof submitBtn.click === "function") {
          submitBtn.click();
          clickedNext = true;
        } else if (form && typeof form.requestSubmit === "function") {
          form.requestSubmit();
          clickedNext = true;
        }
      }

      return { filledFields: filled, clickedNext, ...(detectedChallenge ? { detectedChallenge } : {}) };
    })(${serialized})`;

    try {
      const res = (await execCdp(tabId, "Runtime.evaluate", {
        expression,
        returnByValue: true,
        userGesture: true,
      })) as {
        result?: { value?: { filledFields?: BlindFillField[]; detectedChallenge?: string } };
        exceptionDetails?: { text?: string };
      };

      if (res.exceptionDetails?.text) {
        throw new Error(redactSecrets(res.exceptionDetails.text, [payload.password, payload.totpCode]));
      }

      const val = res.result?.value;
      const rawFields = Array.isArray(val?.filledFields) ? val.filledFields : [];
      const filledFields = rawFields.filter(
        (f): f is BlindFillField => f === "username" || f === "password" || f === "totp",
      );

      return {
        filledFields,
        ...(typeof val?.detectedChallenge === "string" && val.detectedChallenge
          ? { detectedChallenge: redactSecrets(val.detectedChallenge, [payload.password, payload.totpCode]) }
          : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSecrets(msg, [payload.password, payload.totpCode]));
    }
  };
}

/**
 * Enhanced multi-step & trusted-input CDP blind injector for `neevd`.
 *
 * Improvements over single-shot JS value injection:
 * - Walks main document, open Shadow DOMs, and same-origin iframes.
 * - Uses trusted CDP `Input.insertText` after focusing each discovered field so
 *   strict frameworks and anti-bot listeners see `isTrusted: true` input, falling
 *   back seamlessly to the React-safe native setter if needed.
 * - Supports 2-step logins (Email -> click Next -> wait up to 2.5s for password
 *   input -> inject password -> optional TOTP -> submit).
 */
export function createTrustedCdpBlindInjector(
  execCdp: CdpExecFn,
): BlindFillDeps["injectCredentialsIntoTab"] {
  const reactFallbackInjector = createCdpBlindInjector(execCdp);

  async function focusAndInsertTrusted(
    tabId: string,
    fieldKind: "username" | "password" | "totp",
    value: string,
  ): Promise<boolean> {
    if (!value) return false;
    const prepExpr = `((kind) => {
      const isVisible = (el) => {
        if (!el || el.disabled || el.readOnly) return false;
        const win = el.ownerDocument?.defaultView || window;
        const style = win.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 4 && rect.height >= 4;
      };
      ${DEEP_QUERY_HELPER}
      const inputs = collectDeep(document, "input").filter(isVisible);
      const attrText = (el) =>
        [
          el.getAttribute("autocomplete") || "",
          el.getAttribute("name") || "",
          el.getAttribute("id") || "",
          el.getAttribute("placeholder") || "",
          el.getAttribute("aria-label") || "",
        ].join(" ").toLowerCase();
      const isOtpLike = (el) => {
        const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
        if (ac === "one-time-code") return true;
        return /(totp|otp|2fa|mfa|authenticator|verification.?code|auth.?code|one.?time)/i.test(attrText(el));
      };
      const isNonTextType = (t) =>
        ["password", "hidden", "checkbox", "radio", "submit", "button", "file", "image", "reset", "range", "color", "search"].includes(t);
      const passwordEl = inputs.find((el) => (el.type || "").toLowerCase() === "password") || null;
      let target = null;
      if (kind === "password") {
        target = passwordEl;
      } else if (kind === "totp") {
        target = inputs.find((el) => el !== passwordEl && isOtpLike(el)) || null;
      } else {
        target = inputs.find((el) => {
          const t = (el.type || "text").toLowerCase();
          if (isNonTextType(t) || isOtpLike(el)) return false;
          const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
          if (ac === "username" || ac === "email" || t === "email") return true;
          return /(user|email|login|account|phone|mobile|member)/i.test(attrText(el));
        }) || null;
        if (!target && passwordEl) {
          const scope = passwordEl.form ? collectDeep(passwordEl.form, "input").filter(isVisible) : inputs;
          const idx = scope.indexOf(passwordEl);
          for (let i = idx - 1; i >= 0; i--) {
            const c = scope[i];
            if (!isNonTextType((c.type || "text").toLowerCase()) && !isOtpLike(c)) {
              target = c;
              break;
            }
          }
        }
      }
      if (!target) return { found: false };
      target.scrollIntoView({ block: "center", inline: "nearest" });
      target.focus();
      const win = target.ownerDocument?.defaultView || window;
      const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(target, "");
      else target.value = "";
      target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      // Remember element briefly in a non-secret WeakRef-like global symbol for length verification only
      window.__neevBlindTarget = target;
      return { found: true, inIframe: target.ownerDocument !== document };
    })(${JSON.stringify(fieldKind)})`;

    const prepRes = (await execCdp(tabId, "Runtime.evaluate", {
      expression: prepExpr,
      returnByValue: true,
      userGesture: true,
    })) as { result?: { value?: { found?: boolean; inIframe?: boolean } } };

    if (!prepRes.result?.value?.found) return false;

    try {
      await execCdp(tabId, "Input.insertText", { text: value });
      const checkRes = (await execCdp(tabId, "Runtime.evaluate", {
        expression: `(() => {
          const el = window.__neevBlindTarget;
          window.__neevBlindTarget = null;
          if (!el) return -1;
          el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
          return typeof el.value === "string" ? el.value.length : -1;
        })()`,
        returnByValue: true,
      })) as { result?: { value?: number } };
      return checkRes.result?.value === value.length;
    } catch {
      return false;
    }
  }

  async function detectChallengeAndMaybeSubmit(
    tabId: string,
    shouldSubmit: boolean,
  ): Promise<{ detectedChallenge?: string; hasPassword: boolean; submitted: boolean }> {
    const res = (await execCdp(tabId, "Runtime.evaluate", {
      expression: `((shouldSubmit) => {
        const isVisible = (el) => {
          if (!el || el.disabled || el.readOnly) return false;
          const win = el.ownerDocument?.defaultView || window;
          const style = win.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
          const rect = el.getBoundingClientRect();
          return rect.width >= 4 && rect.height >= 4;
        };
        ${DEEP_QUERY_HELPER}
        const inputs = collectDeep(document, "input").filter(isVisible);
        const passwordEl = inputs.find((el) => (el.type || "").toLowerCase() === "password") || null;
        const bodyText = (document.body ? document.body.innerText : "").slice(0, 6000);
        let detectedChallenge;
        if (document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')) {
          detectedChallenge = "CAPTCHA verification widget detected";
        } else if (/\\b(?:enter\\s+sms\\s+otp|sms\\s+otp|passkey|security\\s+key|verify\\s+it['’]s\\s+you|confirm\\s+payment)\\b/i.test(bodyText)) {
          detectedChallenge = "Interactive verification or payment prompt detected on page";
        }
        let submitted = false;
        if (shouldSubmit && !detectedChallenge) {
          const form = (passwordEl && passwordEl.form) || (inputs[0] && inputs[0].form) || null;
          const submitBtn =
            (form && form.querySelector('button[type="submit"], input[type="submit"]')) ||
            collectDeep(form || document, 'button, input[type="submit"]').filter(isVisible).find((btn) =>
              /^(sign in|log in|login|continue|next|verify|submit)$/i.test((btn.innerText || btn.value || "").trim()),
            ) ||
            null;
          if (submitBtn && typeof submitBtn.click === "function") {
            submitBtn.click();
            submitted = true;
          } else if (form && typeof form.requestSubmit === "function") {
            form.requestSubmit();
            submitted = true;
          }
        }
        return { hasPassword: Boolean(passwordEl), submitted, ...(detectedChallenge ? { detectedChallenge } : {}) };
      })(${JSON.stringify(shouldSubmit)})`,
      returnByValue: true,
      userGesture: true,
    })) as { result?: { value?: { detectedChallenge?: string; hasPassword?: boolean; submitted?: boolean } } };

    return {
      hasPassword: Boolean(res.result?.value?.hasPassword),
      submitted: Boolean(res.result?.value?.submitted),
      ...(res.result?.value?.detectedChallenge ? { detectedChallenge: res.result.value.detectedChallenge } : {}),
    };
  }

  return async (tabId, payload) => {
    const filledSet = new Set<BlindFillField>();
    let detectedChallenge: string | undefined;

    try {
      // Pass 1: trusted CDP insertion for visible fields
      const uOk = payload.username ? await focusAndInsertTrusted(tabId, "username", payload.username) : false;
      if (uOk) filledSet.add("username");

      const pOk = payload.password ? await focusAndInsertTrusted(tabId, "password", payload.password) : false;
      if (pOk) filledSet.add("password");

      const tOk = payload.totpCode ? await focusAndInsertTrusted(tabId, "totp", payload.totpCode) : false;
      if (tOk) filledSet.add("totp");

      // If trusted Input.insertText couldn't fill any field (e.g. single-box OTP or exotic input),
      // run React-safe deep setter fallback (without submitting yet if we still need step 2)
      if (filledSet.size === 0 || (payload.totpCode && !tOk)) {
        const fb = await reactFallbackInjector(tabId, {
          username: filledSet.has("username") ? "" : payload.username,
          password: filledSet.has("password") ? "" : payload.password,
          totpCode: filledSet.has("totp") ? undefined : payload.totpCode,
          submit: false,
        });
        for (const f of fb.filledFields) filledSet.add(f);
        if (fb.detectedChallenge) detectedChallenge = fb.detectedChallenge;
      }

      // 2-step login flow: if username was filled, password wasn't visible yet, and we have a password,
      // click Next/Continue and wait up to 2.5s for the password input to appear!
      if (!detectedChallenge && filledSet.has("username") && !filledSet.has("password") && payload.password) {
        const step1 = await detectChallengeAndMaybeSubmit(tabId, true);
        if (step1.detectedChallenge) {
          detectedChallenge = step1.detectedChallenge;
        } else if (step1.submitted) {
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 250));
            const probe = await detectChallengeAndMaybeSubmit(tabId, false);
            if (probe.detectedChallenge) {
              detectedChallenge = probe.detectedChallenge;
              break;
            }
            if (probe.hasPassword) {
              const step2Ok = await focusAndInsertTrusted(tabId, "password", payload.password);
              if (step2Ok) {
                filledSet.add("password");
              } else {
                const fb2 = await reactFallbackInjector(tabId, {
                  username: "",
                  password: payload.password,
                  totpCode: payload.totpCode,
                  submit: false,
                });
                for (const f of fb2.filledFields) filledSet.add(f);
                if (fb2.detectedChallenge) detectedChallenge = fb2.detectedChallenge;
              }
              if (payload.totpCode && !filledSet.has("totp")) {
                const step2Totp = await focusAndInsertTrusted(tabId, "totp", payload.totpCode);
                if (step2Totp) filledSet.add("totp");
              }
              break;
            }
          }
        }
      }

      // Final challenge check & optional submit
      if (!detectedChallenge) {
        const fin = await detectChallengeAndMaybeSubmit(tabId, payload.submit === true && filledSet.size > 0);
        if (fin.detectedChallenge) detectedChallenge = fin.detectedChallenge;
      }

      return {
        filledFields: [...filledSet],
        ...(detectedChallenge
          ? { detectedChallenge: redactSecrets(detectedChallenge, [payload.password, payload.totpCode]) }
          : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSecrets(msg, [payload.password, payload.totpCode]));
    }
  };
}
