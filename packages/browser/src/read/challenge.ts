/**
 * Challenge, CAPTCHA, 2FA/OTP, and sign-in wall detector.
 *
 * Adapted from ocean-v1: recognises walls cleanly without false-positiving on
 * ordinary pages that merely load a captcha script library, so Neev can stop
 * immediately and hand the tab to the human via `Needs Me`.
 */
import type { CdpClient, ChallengeSignal, ChallengeWall } from "./types.ts";

/** First- or second-level URL path segments sites redirect doubted visitors to. */
const DIVERTED_SEGMENTS =
  /^(checkpoint|challenge|challenges|verify|verification|captcha|blocked|denied|unusual|security-check|sorry|cdn-cgi)$/i;

/** User-owned sections where words like `verify` or `security` are benign. */
const OWN_AREA =
  /^(settings|account|help|support|docs|legal|privacy|about|blog|preferences|profile)$/i;

const CAPTCHA_VENDOR =
  /\b(turnstile|recaptcha|hcaptcha|arkose|funcaptcha|perimeterx|px-captcha|datadome|geetest|challenges\.cloudflare\.com)\b/i;

const FRAME_VENDOR_LINE = new RegExp(
  `^.*\\b(?:iframe|frame|widget|dialog)\\b.*${CAPTCHA_VENDOR.source}.*$|^.*${CAPTCHA_VENDOR.source}.*\\b(?:iframe|frame|widget|dialog)\\b.*$`,
  "im",
);

const TEXT_RULES: { re: RegExp; wall: ChallengeWall; reason: string }[] = [
  {
    re: /\bverify (that )?you(?:'re| are) (a )?human\b|\bare you (a )?human\b|\bi'?m not a robot\b|\bprove you(?:'re| are) human\b|\bjust a moment\b.*\bcloudflare\b|\bchecking your browser\b/i,
    wall: "captcha",
    reason: "the page is asking you to verify you are human",
  },
  {
    re: /\bcomplete the (captcha|challenge)\b|\bpress and hold\b|\bslide to verify\b|\bselect all images with\b/i,
    wall: "captcha",
    reason: "there is a CAPTCHA challenge to complete",
  },
  {
    re: /\bunusual (activity|traffic)\b|\bsuspicious activity\b|\bautomated (queries|traffic|requests)\b/i,
    wall: "captcha",
    reason: "the site flagged unusual traffic and wants human verification",
  },
  {
    re: /\benter (the )?(?:(?:verification|security|\d-digit)\s+)*(code|otp|pin)\b|\bverification code\b|\bone-?time (code|password|pin)\b|\b2-?step verification\b|\btwo-?factor\b|\bauthenticator app\b|\bsent (you )?a (code|text|sms)\b/i,
    wall: "otp",
    reason: "the site is asking for a 2FA / one-time verification code",
  },
  {
    re: /\bconfirm (it'?s|its) you\b|\blet'?s confirm it'?s you\b|\bsecurity check\b|\bverify your identity\b/i,
    wall: "otp",
    reason: "the site wants to verify your identity",
  },
  {
    re: /\bsign in to continue\b|\blog in to continue\b|\bplease (sign|log) in\b|\bsession (has )?expired\b|\byou(?:'ve| have) been signed out\b/i,
    wall: "signin",
    reason: "the site is asking you to sign in",
  },
  {
    re: /\btoo many requests\b|\brate ?limit(ed)?\b|\bslow down\b|\btry again (in|later)\b/i,
    wall: "rate",
    reason: "the site is rate-limiting requests",
  },
  {
    re: /\baccess denied\b|\byou (have been|are) blocked\b|\brequest blocked\b/i,
    wall: "blocked",
    reason: "the site blocked access to this page",
  },
];

function siteLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "This site";
  } catch {
    return "This site";
  }
}

export function buildHandoffPrompt(url: string, wall: ChallengeWall, reason: string): string {
  const site = siteLabel(url);
  switch (wall) {
    case "captcha":
      return `${site} needs you to complete a human check (${reason}). Take over in the browser and hand back when done.`;
    case "otp":
      return `${site} is asking for a 2FA / verification code (${reason}). Enter it in the browser and hand back when done.`;
    case "signin":
      return `${site} needs you to sign in (${reason}). Complete sign-in in the browser and hand back when done.`;
    case "rate":
      return `${site} is asking us to slow down (${reason}). Check the browser tab and resume when ready.`;
    case "blocked":
      return `${site} blocked this request (${reason}). Review the tab directly before continuing.`;
  }
}

/** Pure heuristic check on URL, title, visible text, and optional HTTP status. */
export function classifyChallenge(input: {
  url?: string;
  title?: string;
  text?: string;
  status?: number;
}): ChallengeSignal {
  const url = input.url ?? "";
  const title = input.title ?? "";
  const text = (input.text ?? "").slice(0, 4_000);

  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // keep raw string
  }

  const segments = pathname.split("/").filter(Boolean);
  if (!(segments[0] && OWN_AREA.test(segments[0]))) {
    const diverted = segments.slice(0, 2).find((seg) => DIVERTED_SEGMENTS.test(seg));
    if (diverted) {
      const wall: ChallengeWall = /blocked|denied|sorry/i.test(diverted) ? "blocked" : "captcha";
      const reason = `redirected to /${diverted}`;
      return {
        detected: true,
        wall,
        reason,
        handoffPrompt: buildHandoffPrompt(url, wall, reason),
      };
    }
  }

  const atVendor = CAPTCHA_VENDOR.exec(url);
  if (atVendor) {
    const vendor = atVendor[1]!.toLowerCase();
    const reason = `tab navigated to ${vendor} challenge`;
    return {
      detected: true,
      wall: "captcha",
      vendor,
      reason,
      handoffPrompt: buildHandoffPrompt(url, "captcha", reason),
    };
  }

  const frameHit = FRAME_VENDOR_LINE.exec(`${title}\n${text}`);
  if (frameHit) {
    const vendor = (CAPTCHA_VENDOR.exec(frameHit[0])?.[1] ?? "captcha").toLowerCase();
    const reason = `visible ${vendor} challenge frame`;
    return {
      detected: true,
      wall: "captcha",
      vendor,
      reason,
      handoffPrompt: buildHandoffPrompt(url, "captcha", reason),
    };
  }

  // Cloudflare interstitial title without full body
  if (/^just a moment\.{0,3}$|^attention required!/i.test(title.trim())) {
    const reason = `interstitial page "${title.trim()}"`;
    return {
      detected: true,
      wall: "captcha",
      vendor: "cloudflare",
      reason,
      handoffPrompt: buildHandoffPrompt(url, "captcha", reason),
    };
  }

  for (const rule of TEXT_RULES) {
    if (rule.re.test(title) || rule.re.test(text)) {
      return {
        detected: true,
        wall: rule.wall,
        reason: rule.reason,
        handoffPrompt: buildHandoffPrompt(url, rule.wall, rule.reason),
      };
    }
  }

  if (input.status === 429) {
    const reason = "HTTP 429 Too Many Requests";
    return {
      detected: true,
      wall: "rate",
      reason,
      handoffPrompt: buildHandoffPrompt(url, "rate", reason),
    };
  }

  return { detected: false };
}

interface DomChallengeProbe {
  captchaVendor?: string;
  hasOtpInput?: boolean;
  hasSigninWall?: boolean;
  bodyText?: string;
}

const DOM_CHALLENGE_PROBE = String.raw`(() => {
  const visible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  // 1. Visible CAPTCHA iframes or active challenge widgets (NOT passive <script> tags)
  const iframeMatchers = [
    ["turnstile", 'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]'],
    ["recaptcha", 'iframe[src*="google.com/recaptcha"], iframe[src*="recaptcha.net/recaptcha"]'],
    ["hcaptcha", 'iframe[src*="hcaptcha.com"]'],
    ["arkose", 'iframe[src*="arkoselabs"], iframe[src*="funcaptcha"]'],
    ["datadome", 'iframe[src*="captcha-delivery.com"], iframe[src*="datadome"]'],
    ["geetest", 'iframe[src*="geetest"]'],
  ];
  for (const [vendor, sel] of iframeMatchers) {
    for (const el of document.querySelectorAll(sel)) {
      // Skip invisible reCAPTCHA badge in bottom-right corner
      const src = el.getAttribute("src") || "";
      if (vendor === "recaptcha" && /size=invisible/i.test(src)) continue;
      if (visible(el)) return { captchaVendor: vendor };
    }
  }
  const widgetSelectors = [
    ["turnstile", "#cf-challenge-running, #challenge-running, .cf-turnstile"],
    ["hcaptcha", ".h-captcha"],
    ["perimeterx", "#px-captcha"],
  ];
  for (const [vendor, sel] of widgetSelectors) {
    const el = document.querySelector(sel);
    if (el && visible(el)) return { captchaVendor: vendor };
  }

  // 2. Visible OTP / 2FA input
  const otpEl = document.querySelector(
    'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="totp" i], input[name*="2fa" i], input[id*="otp" i], input[id*="2fa" i]'
  );
  if (otpEl && visible(otpEl)) {
    return { hasOtpInput: true };
  }

  // 3. Dedicated sign-in wall (visible password input on login/signin page or minimal modal)
  const pw = [...document.querySelectorAll('input[type="password"]')].find(visible);
  const bodyText = ((document.body && document.body.innerText) || "").replace(/\s+/g, " ").trim().slice(0, 3500);
  if (pw) {
    const path = (location.pathname || "").toLowerCase();
    const isAuthPath = /\/(login|signin|sign-in|log-in|auth|oauth|sso|session|accounts)\b/.test(path);
    const inModal = Boolean(pw.closest('dialog[open], [role="dialog"], [aria-modal="true"]'));
    if (isAuthPath || inModal || bodyText.length < 1200) {
      return { hasSigninWall: true, bodyText };
    }
  }

  return { bodyText };
})()`;

/**
 * Detect CAPTCHA (Cloudflare Turnstile, reCAPTCHA, hCaptcha, etc.), 2FA/OTP
 * prompts, and sign-in walls on the current page so Neev can immediately hand
 * control to the human via `Needs Me`.
 */
export async function detectChallenge(
  cdp: CdpClient,
  sessionId: string,
  url: string,
  title: string,
  opts: { text?: string; status?: number } = {},
): Promise<ChallengeSignal> {
  const fast = classifyChallenge({ url, title, text: opts.text, status: opts.status });
  if (fast.detected) return fast;

  try {
    const res = await cdp.send<{ result?: { value?: DomChallengeProbe } }>(
      "Runtime.evaluate",
      { expression: DOM_CHALLENGE_PROBE, returnByValue: true },
      sessionId,
    );
    const probe = res.result?.value;
    if (!probe) return { detected: false };

    if (probe.captchaVendor) {
      const reason = `active ${probe.captchaVendor} challenge widget on page`;
      return {
        detected: true,
        wall: "captcha",
        vendor: probe.captchaVendor,
        reason,
        handoffPrompt: buildHandoffPrompt(url, "captcha", reason),
      };
    }

    if (probe.hasOtpInput) {
      const reason = "visible one-time verification code input";
      return {
        detected: true,
        wall: "otp",
        reason,
        handoffPrompt: buildHandoffPrompt(url, "otp", reason),
      };
    }

    const fromText = classifyChallenge({
      url,
      title,
      text: probe.bodyText ?? opts.text,
      status: opts.status,
    });
    if (fromText.detected) return fromText;

    if (probe.hasSigninWall) {
      const reason = "visible sign-in password form";
      return {
        detected: true,
        wall: "signin",
        reason,
        handoffPrompt: buildHandoffPrompt(url, "signin", reason),
      };
    }
  } catch {
    // Evaluation failed (e.g. interstitial/detached frame); rely on fast check.
  }

  return { detected: false };
}
