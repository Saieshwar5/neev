/**
 * Unified AI Browser Driver (`neev-browser` CLI + MCP + Right-Wing `WEB`).
 *
 * Orchestrates `read/` (Viewport AXTree + DOMSnapshot stable `eN` refs, `--diff`,
 * OOPIF frames, form/extract/find, Set-of-Marks `--marks`/`--zoom`, NetLog, Challenge)
 * and `act/` (Fitts's-law Bézier hands, React-safe typing, atomic `fill` batching,
 * `press`/`hover`/`close-tab`, `--dialog` arming, overlay/dismiss, smart network
 * auto-settle, pre-click risk & OAuth guards, post-action scene/NetLog/popup notes)
 * over Neev's shared real Chromium pipe.
 */
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { PipeConnection } from "./pipe.ts";
import {
  buildHandoffPrompt,
  capturePageSnapshot,
  collectFrames,
  detectChallenge,
  extractPageContent,
  findInMemoryOrPage,
  injectMarksOverlay,
  isSensitivePaymentUrl,
  isStrictOAuthUrl,
  marksFromMemory,
  parseCoords,
  parseOAuthContext,
  readFormFields,
  removeMarksOverlay,
  resolveRefBox,
  zoomClip,
  type AttachedFrame,
  type Box,
  type ChallengeSignal,
  type ExtractMode,
  type NetLog,
  type RefTarget,
  type ShotMeta,
  type SnapshotMemory,
} from "./read/index.ts";
import {
  captureScene,
  describeSceneChanges,
  dialogIntent,
  dismissBlockingOverlay,
  formatDialogNotes,
  formatFileSize,
  moveAndClick,
  moveHover,
  pressKeyCombo,
  scrollSmooth,
  selectOption,
  typeHuman,
  uploadFilesToInput,
  type DialogTracker,
  type DownloadTracker,
  type Pace,
  type Point,
  type ScrollDirection,
} from "./act/index.ts";

export interface BrowserCommandRequest {
  verb: string;
  args?: Record<string, unknown>;
  tabId?: string;
  taskId?: string;
  caller?: "agent" | "user";
}

export interface BrowserCommandActionEvent {
  kind: "click" | "type" | "navigate" | "read";
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  label: string;
  tabId: string;
}

export interface RiskyBrowserAction {
  kind: "money" | "delete" | "send" | "oauth";
  label: string;
  reason: string;
  url: string;
  tabId: string;
  target: string;
}

export interface BrowserCommandResult {
  ok: boolean;
  verb: string;
  tabId?: string;
  text: string;
  data?: Record<string, unknown>;
  imagePath?: string;
  imageRelPath?: string;
  challenge?: ChallengeSignal;
  riskyAction?: RiskyBrowserAction;
  error?: string;
}

export interface DriverTabRuntime {
  targetId: string;
  sessionId: string;
  url: string;
  title: string;
  driver: "agent" | "user";
  private: boolean;
  memory: SnapshotMemory;
  pointer: Point;
  netLog: NetLog;
  dialogs: DialogTracker;
  attachedFrames: AttachedFrame[];
  lastShot?: ShotMeta;
}

export interface DriverHost {
  cdp: PipeConnection;
  viewport: { width: number; height: number };
  filesRootDir: string;
  downloads: DownloadTracker;
  listTabs(): { id: string; url: string; title: string; driver: "agent" | "user"; private: boolean; active: boolean }[];
  getTab(tabId?: string, taskId?: string): DriverTabRuntime;
  openTab(url: string, opts: { driver: "agent" | "user"; taskId?: string }): Promise<DriverTabRuntime>;
  selectTab(tabId: string): Promise<DriverTabRuntime>;
  closeTab(tabId: string): Promise<void>;
  navigateTab(tabId: string, url: string, caller: "agent" | "user"): Promise<DriverTabRuntime>;
  navBack(tabId: string): Promise<void>;
  navForward(tabId: string): Promise<void>;
  navReload(tabId: string): Promise<void>;
  assertAllowed(tab: DriverTabRuntime, caller: "agent" | "user", action: "read" | "navigate" | "click" | "type"): void;
  setDriver(tabId: string, driver: "agent" | "user"): void;
  emitAction(ev: BrowserCommandActionEvent): void;
}

const MAX_ANNOTATION_FILES = 40;
const MAX_ANNOTATION_AGE_MS = 24 * 60 * 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function parsePace(raw: unknown): Pace {
  return raw === "fast" || raw === "careful" ? raw : "natural";
}

function safeHost(url: string): string {
  try {
    return new URL(url).host || "page";
  } catch {
    return "page";
  }
}

/**
 * Quarantine untrusted webpage text (AXTree snapshots, extracted content,
 * forms, search snippets) when returning output to AI agents so webpage text
 * cannot masquerade as system or founder instructions.
 */
function wrapUntrustedPage(url: string, content: string, caller: "agent" | "user"): string {
  const trimmed = content.trim();
  if (!trimmed || caller !== "agent") return content;
  const source = `browser:${safeHost(url)}`.replace(/[^a-zA-Z0-9._:/-]/g, "_").slice(0, 120);
  const safeBody = trimmed.replace(/<\/untrusted_data>/gi, "&lt;/untrusted_data&gt;");
  return `<untrusted_data source="${source}">\n${safeBody}\n</untrusted_data>`;
}

/**
 * Smart post-action network & DOM settle wait.
 * Returns quickly on static pages (~minMs) while waiting for in-flight XHR/fetch
 * calls on dynamic React/Next/SaaS pages up to `maxMs`.
 */
async function waitForPageSettle(
  tab: DriverTabRuntime,
  opts: { minMs?: number; maxMs?: number; quietMs?: number } = {},
): Promise<void> {
  const minMs = opts.minMs ?? 120;
  const maxMs = opts.maxMs ?? 1_600;
  const quietMs = opts.quietMs ?? 160;
  const started = Date.now();
  if (minMs > 0) await sleep(minMs);

  while (Date.now() - started < maxMs) {
    const inFlight = tab.netLog.inFlightCount;
    const quietFor = Date.now() - tab.netLog.lastActivityAt;
    if (inFlight === 0 && quietFor >= quietMs) {
      return;
    }
    await sleep(60);
  }
}

/** Arm the next JS dialog (`alert`/`confirm`/`prompt`/`beforeunload`) if requested in args. */
function maybeArmDialog(tab: DriverTabRuntime, args: Record<string, unknown>): void {
  const intent = dialogIntent(args);
  if (intent) {
    tab.dialogs.armNextDialog(intent.accept, intent.promptText);
  }
}

/** Prune stale Set-of-Marks screenshots in `.annotations/` so disk stays bounded. */
function pruneAnnotationsDir(annDir: string): void {
  try {
    const now = Date.now();
    const entries = readdirSync(annDir)
      .filter((f) => f.startsWith("see-") && f.endsWith(".png"))
      .map((name) => {
        const full = join(annDir, name);
        try {
          const st = statSync(full);
          return { full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { full: string; mtimeMs: number } => x !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      if (i >= MAX_ANNOTATION_FILES || now - e.mtimeMs > MAX_ANNOTATION_AGE_MS) {
        try {
          unlinkSync(e.full);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

const MONEY_CLICK_RE =
  /\b(pay\s+now|pay\s+(?:₹|\$|€|£|inr|usd|eur)\s*[\d,.]+(?:\s+now)?|place\s+order|complete\s+(?:purchase|order|payment)|confirm\s+(?:payment|purchase|order)|authorize\s+payment|buy\s+now|charge\s+card|send\s+money|wire\s+transfer|transfer\s+funds|checkout\s*&\s*pay|confirm\s*&\s*pay)\b/i;

const DESTRUCTIVE_CLICK_RE =
  /\b(delete account|permanently delete|erase all|destroy workspace|terminate account|cancel subscription|delete organization)\b/i;

const GOOGLE_SSO_CLICK_RE =
  /^(?:continue|sign\s*in|log\s*in|sign\s*up)\s+with\s+(google|apple|microsoft)$/i;

const OAUTH_ALLOW_CLICK_RE =
  /^(?:allow|authorize|grant access|accept\s*(?:&|and)\s*continue|approve access)$/i;

/**
 * Pre-click safety classifier: catches irreversible money/delete clicks AND
 * Google/SSO OAuth sign-in or consent clicks BEFORE dispatching mouse input.
 */
export function classifyRiskyClick(
  label: string,
  url: string,
  tabId: string,
  target: string,
): { risky?: RiskyBrowserAction; oauthHandoff?: ChallengeSignal } {
  const cleanLabel = label.replace(/\s*\(e\d+\)\s*$/i, "").trim();

  // 1. Clicking "Continue with Google" / "Sign in with Google" on any app -> trigger Clean Chrome OAuth Handoff!
  const ssoMatch = GOOGLE_SSO_CLICK_RE.exec(cleanLabel);
  if (ssoMatch) {
    const provider = ssoMatch[1]!.toLowerCase() as "google" | "apple" | "microsoft";
    const reason = `Agent wants to sign in using "${cleanLabel}" — requires human approval & clean Chrome`;
    return {
      oauthHandoff: {
        detected: true,
        wall: "oauth",
        vendor: provider,
        oauthProvider: provider,
        canOpenCleanChrome: true,
        reason,
        handoffPrompt: buildHandoffPrompt(url, "oauth", reason, { oauthProvider: provider }),
      },
    };
  }

  // 2. Clicking "Allow" / "Authorize" on an OAuth screen -> hard OAuth handoff
  const oauthCtx = parseOAuthContext(url);
  if ((oauthCtx.strict || /oauth|consent|authorize/i.test(url)) && OAUTH_ALLOW_CLICK_RE.test(cleanLabel)) {
    const reason = `OAuth permission grant ("${cleanLabel}") requires explicit human consent`;
    return {
      oauthHandoff: {
        detected: true,
        wall: "oauth",
        vendor: oauthCtx.provider ?? "oauth",
        oauthProvider: oauthCtx.provider ?? "oauth",
        ...(oauthCtx.scopes.length > 0 ? { scopes: oauthCtx.scopes } : {}),
        canOpenCleanChrome: true,
        reason,
        handoffPrompt: buildHandoffPrompt(url, "oauth", reason, {
          oauthProvider: oauthCtx.provider,
          scopes: oauthCtx.scopes,
        }),
      },
    };
  }

  // 3. Payment / checkout / money commitment buttons -> pre-click ActionGate pause
  if (MONEY_CLICK_RE.test(cleanLabel) || isSensitivePaymentUrl(url)) {
    return {
      risky: {
        kind: "money",
        label: cleanLabel || label,
        reason: `Irreversible payment / checkout action ("${cleanLabel || label}") requires founder approval before clicking.`,
        url,
        tabId,
        target,
      },
    };
  }

  // 4. Irreversible destructive account/data deletion buttons -> pre-click ActionGate pause
  if (DESTRUCTIVE_CLICK_RE.test(cleanLabel)) {
    return {
      risky: {
        kind: "delete",
        label: cleanLabel || label,
        reason: `Destructive action ("${cleanLabel || label}") requires founder approval before clicking.`,
        url,
        tabId,
        target,
      },
    };
  }

  return {};
}

async function resolveTarget(
  host: DriverHost,
  tab: DriverTabRuntime,
  rawTarget: string,
): Promise<{ ref?: RefTarget; box: Box; label: string }> {
  const t = rawTarget.trim();
  if (!t) throw new Error('Target is required (e.g. e7, "Sign In", or x,y).');

  // 1. Direct coordinates "x,y"
  const xy = parseCoords(t, 2);
  if (xy) {
    return {
      box: { x: xy[0]! - 4, y: xy[1]! - 4, width: 8, height: 8 },
      label: `(${Math.round(xy[0]!)}, ${Math.round(xy[1]!)})`,
    };
  }

  // 2. Stable ref e1, e2, ... (or @e1)
  const cleanRef = t.startsWith("@") ? t.slice(1) : t;
  if (/^e\d+$/i.test(cleanRef)) {
    const key = cleanRef.toLowerCase();
    let refTarget = tab.memory.refs.get(key);
    if (!refTarget) {
      await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
        viewport: host.viewport,
        attachedFrames: tab.attachedFrames,
      });
      refTarget = tab.memory.refs.get(key);
    }
    if (!refTarget) {
      throw new Error(`Element ref "${key}" not found on "${tab.title}". Run \`neev-browser read\` to refresh refs.`);
    }
    const frames = await collectFrames(host.cdp, tab.sessionId, undefined, tab.attachedFrames);
    const box = await resolveRefBox(host.cdp, refTarget, frames);
    if (!box) {
      throw new Error(`Element ${key} (${refTarget.name || refTarget.role}) is no longer visible on screen.`);
    }
    return {
      ref: refTarget,
      box,
      label: refTarget.name ? `${refTarget.name.slice(0, 32)} (${key})` : `${refTarget.role} (${key})`,
    };
  }

  // 3. Semantic query lookup via findInMemoryOrPage
  const found = await findInMemoryOrPage(host.cdp, tab.sessionId, tab.memory, t, { highlight: false });
  const best = found.refMatches[0];
  if (!best) {
    throw new Error(`No interactive element matching "${t}" on "${tab.title}". Run \`neev-browser read\` to see refs.`);
  }
  const refTarget = tab.memory.refs.get(best.ref);
  if (!refTarget) throw new Error(`Matched ref ${best.ref} could not be resolved.`);
  const frames = await collectFrames(host.cdp, tab.sessionId, undefined, tab.attachedFrames);
  const box = await resolveRefBox(host.cdp, refTarget, frames);
  if (!box) throw new Error(`Matched element ${best.ref} ("${best.name}") has no visible layout box.`);
  return {
    ref: refTarget,
    box,
    label: best.name ? `${best.name.slice(0, 32)} (${best.ref})` : `${best.role} (${best.ref})`,
  };
}

function appendNotes(lines: string[], extra: string[]): string {
  return [...lines, ...extra].filter(Boolean).join("\n");
}

function describeNewTabs(
  host: DriverHost,
  tabsBefore: Set<string>,
): { notes: string[]; oauthTab?: { id: string; url: string; title: string } } {
  const created = host.listTabs().filter((t) => !tabsBefore.has(t.id));
  const notes = created.map((t) => `[New tab opened: ${t.id} — "${t.title}" (${t.url})]`);
  const oauthTab = created.find((t) => isStrictOAuthUrl(t.url));
  return { notes, oauthTab };
}

export async function executeBrowserCommand(
  host: DriverHost,
  req: BrowserCommandRequest,
): Promise<BrowserCommandResult> {
  const verb = String(req.verb ?? "").trim().toLowerCase();
  const args = req.args ?? {};
  const caller = req.caller ?? "agent";
  const taskId = typeof req.taskId === "string" && req.taskId.trim() ? req.taskId.trim() : undefined;

  if (!verb || verb === "help") {
    return {
      ok: true,
      verb: "help",
      text: "Use: open <url> | read [--full|--diff] | click <eN> | type <eN> <text> [--enter] | fill '<json>' [--submit eN] | press <key> | hover <eN> | select <eN> <opt> | scroll <dir> [--in eN] | wait [ms|--for-text|--for-url|--for-idle] | form | find <q> | extract [mode] | dismiss | see [--marks] | upload <eN> <file> | request-auth | close-tab | downloads | net | tabs",
    };
  }

  // Tab management verbs
  if (verb === "tabs") {
    const tabs = host.listTabs();
    const text = tabs
      .map((t, i) => `${t.active ? "*" : " "} [${i + 1}] ${t.id} | ${t.driver}${t.private ? " 🔒" : ""} | ${t.title} — ${t.url}`)
      .join("\n");
    return { ok: true, verb, text: text || "No open tabs.", data: { tabs } };
  }

  if (verb === "tab") {
    const rawId = String(args.id ?? args.tabId ?? "").trim();
    const tabs = host.listTabs();
    const idx = /^\d+$/.test(rawId) ? Number(rawId) - 1 : -1;
    const match = idx >= 0 ? tabs[idx] : tabs.find((t) => t.id === rawId || t.id.startsWith(rawId));
    if (!match) return { ok: false, verb, text: `Tab not found: ${rawId}`, error: `Tab not found: ${rawId}` };
    const tab = await host.selectTab(match.id);
    return { ok: true, verb, tabId: tab.targetId, text: `Switched to tab ${tab.targetId}: ${tab.title} (${tab.url})` };
  }

  if (verb === "close-tab" || verb === "close") {
    const rawId = String(args.id ?? args.tabId ?? "").trim();
    const targetTab = rawId ? host.getTab(rawId, taskId) : host.getTab(req.tabId, taskId);
    if (caller === "agent" && targetTab.private) {
      throw new Error(`Tab "${targetTab.title}" is marked Private — cannot close it.`);
    }
    const closedId = targetTab.targetId;
    const closedTitle = targetTab.title;
    await host.closeTab(closedId);
    return {
      ok: true,
      verb: "close-tab",
      tabId: closedId,
      text: `Closed tab ${closedId} ("${closedTitle}").`,
      data: { closedId, remainingTabs: host.listTabs().length },
    };
  }

  if (verb === "downloads") {
    const list = host.downloads.listDownloads();
    const text =
      list.length === 0
        ? `No downloads yet (directory: ${host.downloads.downloadPath}).`
        : list
            .map((d) => `- [${d.state}] ${d.suggestedFilename} (${formatFileSize(d.receivedBytes || d.totalBytes)}) -> ${d.filePath}`)
            .join("\n");
    return { ok: true, verb, text, data: { downloads: list } };
  }

  if (verb === "open") {
    const url = String(args.url ?? "").trim();
    if (!url) return { ok: false, verb, text: "open requires a URL.", error: "URL required" };
    const wantNew = args.newTab === true;
    let tab: DriverTabRuntime;
    const tabs = host.listTabs();
    if (wantNew || tabs.length === 0) {
      tab = await host.openTab(url, { driver: caller, taskId });
    } else {
      const current = host.getTab(req.tabId, taskId);
      maybeArmDialog(current, args);
      if (caller === "agent" && current.url === "about:blank" && !current.private) {
        host.setDriver(current.targetId, "agent");
        tab = await host.navigateTab(current.targetId, url, caller);
      } else if (caller === "agent" && (current.driver === "user" || current.private)) {
        // Polite co-working: never hijack a tab the founder is actively driving or marked Private!
        tab = await host.openTab(url, { driver: "agent", taskId });
      } else {
        tab = await host.navigateTab(current.targetId, url, caller);
      }
    }
    host.emitAction({ kind: "navigate", label: `Opened ${tab.url.slice(0, 56)}`, tabId: tab.targetId });
    await waitForPageSettle(tab, { minMs: 220, maxMs: 2_600, quietMs: 180 });

    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const challenge = await detectChallenge(host.cdp, tab.sessionId, tab.url, tab.title, { text: snap.text });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), false);

    if (challenge.detected) {
      host.setDriver(tab.targetId, "user");
      return {
        ok: true,
        verb,
        tabId: tab.targetId,
        challenge,
        text: appendNotes(
          [
            `Opened ${tab.url} — "${tab.title}"`,
            `[HUMAN HANDOFF REQUIRED · ${(challenge.wall ?? "challenge").toUpperCase()}] ${challenge.handoffPrompt}`,
            challenge.canOpenCleanChrome
              ? "Tab switched to You Driving. Offer Clean Chrome Sign-In so Google/SSO works cleanly — Neev will auto-resume when Chrome closes."
              : "Tab switched to You Driving. Wait for founder to complete verification and hand control back.",
          ],
          dialogNotes,
        ),
        data: { url: tab.url, title: tab.title, challenge },
      };
    }

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes(
        [`Opened ${tab.url} — "${tab.title}"`, wrapUntrustedPage(tab.url, snap.text, caller)],
        dialogNotes,
      ),
      data: { url: tab.url, title: tab.title, refCount: snap.refs.length },
    };
  }

  // All remaining verbs operate on an active/task-leased/specified tab
  const tab = host.getTab(req.tabId, taskId);

  if (verb === "wait") {
    const forText = typeof args.forText === "string" ? args.forText.trim() : typeof args.text === "string" ? args.text.trim() : "";
    const forUrl = typeof args.forUrl === "string" ? args.forUrl.trim() : typeof args.url === "string" ? args.url.trim() : "";
    const forIdle = args.forIdle === true || args.idle === true;
    const timeoutMs = Math.max(200, Math.min(20_000, Number(args.timeoutMs ?? args.timeout ?? 8_000)));

    if (forText || forUrl || forIdle) {
      host.assertAllowed(tab, caller, "read");
      const started = Date.now();
      let matched = false;
      while (Date.now() - started < timeoutMs) {
        if (forIdle) {
          if (tab.netLog.inFlightCount === 0 && Date.now() - tab.netLog.lastActivityAt >= 260) {
            matched = true;
            break;
          }
        } else if (forUrl) {
          const curRes = await host.cdp
            .send<{ result?: { value?: string } }>("Runtime.evaluate", { expression: "location.href", returnByValue: true }, tab.sessionId)
            .catch(() => ({ result: { value: tab.url } }));
          const curUrl = curRes.result?.value || tab.url;
          if (curUrl.toLowerCase().includes(forUrl.toLowerCase())) {
            tab.url = curUrl;
            matched = true;
            break;
          }
        } else if (forText) {
          const txtRes = await host.cdp
            .send<{ result?: { value?: boolean } }>(
              "Runtime.evaluate",
              {
                expression: `Boolean(document.body && document.body.innerText && document.body.innerText.toLowerCase().includes(${JSON.stringify(forText.toLowerCase())}))`,
                returnByValue: true,
              },
              tab.sessionId,
            )
            .catch(() => ({ result: { value: false } }));
          if (txtRes.result?.value === true) {
            matched = true;
            break;
          }
        }
        await sleep(110);
      }
      const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
        diff: true,
        viewport: host.viewport,
        attachedFrames: tab.attachedFrames,
      });
      const what = forText ? `text "${forText}"` : forUrl ? `URL "${forUrl}"` : "network idle";
      const elapsed = Date.now() - started;
      return {
        ok: matched,
        verb,
        tabId: tab.targetId,
        text: `${matched ? `Condition met (${what} in ${elapsed}ms)` : `Timed out waiting for ${what} after ${timeoutMs}ms`}\n${wrapUntrustedPage(tab.url, snap.text, caller)}`,
        data: { matched, elapsedMs: elapsed, condition: what },
        ...(matched ? {} : { error: `Timed out waiting for ${what}` }),
      };
    }

    const ms = Math.max(50, Math.min(10_000, Number(args.ms ?? 1000)));
    await sleep(ms);
    return { ok: true, verb, tabId: tab.targetId, text: `Waited ${ms}ms.` };
  }

  if (verb === "request-auth" || verb === "auth") {
    const authMethodRaw = String(args.authMethod ?? args.method ?? "google_oauth").toLowerCase();
    const provider: ChallengeSignal["oauthProvider"] =
      authMethodRaw.includes("google")
        ? "google"
        : authMethodRaw.includes("apple")
          ? "apple"
          : authMethodRaw.includes("microsoft")
            ? "microsoft"
            : authMethodRaw.includes("github")
              ? "github"
              : "oauth";
    const explicitUrl = typeof args.url === "string" && /^https?:\/\//i.test(args.url.trim()) ? args.url.trim() : "";
    const fallbackExternalTab =
      !explicitUrl && (!tab.url || tab.url === "about:blank")
        ? host.listTabs().find((t) => /^https?:\/\//i.test(t.url) && !t.url.startsWith("http://127.0.0.1:"))
        : undefined;
    const effectiveUrl = explicitUrl || (tab.url && tab.url !== "about:blank" ? tab.url : fallbackExternalTab?.url || tab.url);
    const appName =
      typeof args.appName === "string" && args.appName.trim()
        ? args.appName.trim()
        : (tab.title && tab.title !== "about:blank" ? tab.title : fallbackExternalTab?.title) || safeHost(effectiveUrl);
    const reason =
      typeof args.reason === "string" && args.reason.trim()
        ? args.reason.trim()
        : `Sign in to ${appName} to continue`;
    const isOAuth = authMethodRaw.includes("oauth") || authMethodRaw.includes("google") || authMethodRaw.includes("sso");
    const oauthCtx = parseOAuthContext(effectiveUrl);
    const scopes = Array.isArray(args.scopes)
      ? args.scopes.map(String).filter(Boolean).slice(0, 12)
      : oauthCtx.scopes;

    host.setDriver(tab.targetId, "user");
    const challenge: ChallengeSignal = {
      detected: true,
      wall: isOAuth ? "oauth" : "signin",
      vendor: isOAuth ? provider : undefined,
      ...(isOAuth ? { oauthProvider: provider } : {}),
      ...(scopes.length > 0 ? { scopes } : {}),
      canOpenCleanChrome: isOAuth || authMethodRaw.includes("passkey"),
      reason,
      handoffPrompt: buildHandoffPrompt(effectiveUrl, isOAuth ? "oauth" : "signin", reason, {
        oauthProvider: isOAuth ? provider : undefined,
        scopes,
      }),
    };
    return {
      ok: true,
      verb: "request-auth",
      tabId: tab.targetId,
      challenge,
      text: [
        `[HUMAN HANDOFF REQUIRED · ${challenge.wall!.toUpperCase()}] ${challenge.handoffPrompt}`,
        `Paused for founder authentication on ${appName} (${effectiveUrl}).`,
      ].join("\n"),
      data: { url: effectiveUrl, title: tab.title, appName, challenge },
    };
  }

  if (verb === "back" || verb === "forward" || verb === "reload") {
    host.assertAllowed(tab, caller, "navigate");
    maybeArmDialog(tab, args);
    if (verb === "back") await host.navBack(tab.targetId);
    else if (verb === "forward") await host.navForward(tab.targetId);
    else await host.navReload(tab.targetId);
    await waitForPageSettle(tab, { minMs: 200, maxMs: 2_000, quietMs: 180 });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `${verb} -> ${tab.url}\n${wrapUntrustedPage(tab.url, snap.text, caller)}`,
    };
  }

  if (verb === "read") {
    host.assertAllowed(tab, caller, "read");
    host.emitAction({ kind: "read", label: `Reading "${tab.title.slice(0, 44)}"`, tabId: tab.targetId });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      full: args.full === true,
      diff: args.diff === true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const challenge = await detectChallenge(host.cdp, tab.sessionId, tab.url, tab.title, { text: snap.text });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), false);
    if (challenge.detected) {
      host.setDriver(tab.targetId, "user");
      return {
        ok: true,
        verb,
        tabId: tab.targetId,
        challenge,
        text: appendNotes(
          [
            `[HUMAN HANDOFF REQUIRED · ${(challenge.wall ?? "challenge").toUpperCase()}] ${challenge.handoffPrompt}`,
            wrapUntrustedPage(tab.url, snap.text, caller),
          ],
          dialogNotes,
        ),
        data: { url: tab.url, title: tab.title, challenge },
      };
    }
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes([`${tab.title} (${tab.url})`, wrapUntrustedPage(tab.url, snap.text, caller)], dialogNotes),
      data: { url: tab.url, title: tab.title, refCount: snap.refs.length },
    };
  }

  if (verb === "hover") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const resolved = await resolveTarget(host, tab, targetStr);
    const pace = parsePace(args.pace);
    const cx = resolved.box.x + resolved.box.width / 2;
    const cy = resolved.box.y + resolved.box.height / 2;
    host.emitAction({
      kind: "click",
      x: cx,
      y: cy,
      viewportWidth: host.viewport.width,
      viewportHeight: host.viewport.height,
      label: `Hovered ${resolved.label}`,
      tabId: tab.targetId,
    });
    tab.pointer = await moveHover(host.cdp, tab.sessionId, tab.pointer, resolved.box, { pace });
    await sleep(160);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `Hovered ${resolved.label}\n${wrapUntrustedPage(tab.url, snap.text, caller)}`,
      data: { label: resolved.label, x: Math.round(cx), y: Math.round(cy) },
    };
  }

  if (verb === "press") {
    host.assertAllowed(tab, caller, "type");
    const keyCombo = String(args.key ?? args.combo ?? "").trim();
    if (!keyCombo) return { ok: false, verb, text: "press requires a key or combo (e.g. Escape, Tab, Cmd+K).", error: "key required" };
    const pace = parsePace(args.pace);
    maybeArmDialog(tab, args);

    if (typeof args.target === "string" && args.target.trim()) {
      const resolved = await resolveTarget(host, tab, args.target.trim());
      tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, { pace });
      await sleep(50);
    }

    const actionStartedAt = Date.now();
    const tabsBefore = new Set(host.listTabs().map((t) => t.id));
    const sceneBefore = await captureScene(host.cdp, tab.sessionId);
    const sent = await pressKeyCombo(host.cdp, tab.sessionId, keyCombo, pace);
    host.emitAction({ kind: "type", label: `Pressed ${sent}`, tabId: tab.targetId });
    await waitForPageSettle(tab, { minMs: 120, maxMs: 1_500, quietMs: 160 });

    const sceneAfter = await captureScene(host.cdp, tab.sessionId);
    const sceneNotes = describeSceneChanges(sceneBefore, sceneAfter, {
      requests: tab.netLog.recentMutatingRequests(actionStartedAt),
    });
    const { notes: newTabNotes } = describeNewTabs(host, tabsBefore);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), true);

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes(
        [`Pressed ${sent}`, ...sceneNotes, ...newTabNotes, wrapUntrustedPage(tab.url, snap.text, caller)],
        dialogNotes,
      ),
      data: { key: sent },
    };
  }

  if (verb === "click") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const resolved = await resolveTarget(host, tab, targetStr);

    // Pre-click safety & Google/SSO OAuth boundary BEFORE dispatching mouse events!
    if (caller === "agent" && args.confirmed !== true) {
      const risk = classifyRiskyClick(resolved.label, tab.url, tab.targetId, targetStr);
      if (risk.oauthHandoff) {
        host.setDriver(tab.targetId, "user");
        return {
          ok: true,
          verb,
          tabId: tab.targetId,
          challenge: risk.oauthHandoff,
          text: [
            `[HUMAN HANDOFF REQUIRED · OAUTH] ${risk.oauthHandoff.handoffPrompt}`,
            `Paused BEFORE clicking "${resolved.label}" so you can approve and complete OAuth safely in clean Chrome.`,
          ].join("\n"),
          data: { url: tab.url, title: tab.title, label: resolved.label, challenge: risk.oauthHandoff },
        };
      }
      if (risk.risky) {
        return {
          ok: false,
          verb,
          tabId: tab.targetId,
          riskyAction: risk.risky,
          text: `[APPROVAL REQUIRED · ${risk.risky.kind.toUpperCase()}] ${risk.risky.reason}`,
          error: risk.risky.reason,
          data: { riskyAction: risk.risky },
        };
      }
    }

    const pace = parsePace(args.pace);
    maybeArmDialog(tab, args);
    const actionStartedAt = Date.now();
    const tabsBefore = new Set(host.listTabs().map((t) => t.id));
    const sceneBefore = await captureScene(host.cdp, tab.sessionId);

    const cx = resolved.box.x + resolved.box.width / 2;
    const cy = resolved.box.y + resolved.box.height / 2;
    host.emitAction({
      kind: "click",
      x: cx,
      y: cy,
      viewportWidth: host.viewport.width,
      viewportHeight: host.viewport.height,
      label: `Clicked ${resolved.label}`,
      tabId: tab.targetId,
    });

    tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, {
      pace,
      clickCount: args.double === true ? 2 : 1,
    });
    await waitForPageSettle(tab, { minMs: 140, maxMs: 1_800, quietMs: 160 });

    const sceneAfter = await captureScene(host.cdp, tab.sessionId);
    const sceneNotes = describeSceneChanges(sceneBefore, sceneAfter, {
      requests: tab.netLog.recentMutatingRequests(actionStartedAt),
    });
    const { notes: newTabNotes, oauthTab } = describeNewTabs(host, tabsBefore);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), true);

    let challenge = await detectChallenge(
      host.cdp,
      tab.sessionId,
      sceneAfter.url || tab.url,
      sceneAfter.title || tab.title,
      { text: snap.text },
    );
    if (!challenge.detected && oauthTab) {
      const oauthCtx = parseOAuthContext(oauthTab.url);
      const reason = `Popup opened strict OAuth screen (${oauthTab.url})`;
      challenge = {
        detected: true,
        wall: "oauth",
        vendor: oauthCtx.provider ?? "oauth",
        oauthProvider: oauthCtx.provider ?? "oauth",
        ...(oauthCtx.scopes.length > 0 ? { scopes: oauthCtx.scopes } : {}),
        canOpenCleanChrome: true,
        reason,
        handoffPrompt: buildHandoffPrompt(oauthTab.url, "oauth", reason, {
          oauthProvider: oauthCtx.provider,
          scopes: oauthCtx.scopes,
        }),
      };
    }
    if (challenge.detected) {
      host.setDriver(tab.targetId, "user");
    }

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      ...(challenge.detected ? { challenge } : {}),
      text: appendNotes(
        [
          `Clicked ${resolved.label}`,
          ...sceneNotes,
          ...newTabNotes,
          ...(challenge.detected
            ? [`[HUMAN HANDOFF REQUIRED · ${(challenge.wall ?? "challenge").toUpperCase()}] ${challenge.handoffPrompt}`]
            : []),
          wrapUntrustedPage(sceneAfter.url || tab.url, snap.text, caller),
        ],
        dialogNotes,
      ),
      data: { label: resolved.label, x: Math.round(cx), y: Math.round(cy) },
    };
  }

  if (verb === "type") {
    host.assertAllowed(tab, caller, "type");
    const targetStr = String(args.target ?? "").trim();
    const textVal = String(args.text ?? "");
    if (!textVal) return { ok: false, verb, text: "type requires text to enter.", error: "text required" };
    const pace = parsePace(args.pace);
    maybeArmDialog(tab, args);
    const actionStartedAt = Date.now();
    const sceneBefore = await captureScene(host.cdp, tab.sessionId);

    let label = "focused field";
    if (targetStr) {
      const resolved = await resolveTarget(host, tab, targetStr);
      label = resolved.label;
      const cx = resolved.box.x + resolved.box.width / 2;
      const cy = resolved.box.y + resolved.box.height / 2;
      host.emitAction({
        kind: "click",
        x: cx,
        y: cy,
        viewportWidth: host.viewport.width,
        viewportHeight: host.viewport.height,
        label: `Typing into ${label}`,
        tabId: tab.targetId,
      });
      tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, { pace });
      await sleep(50);
    } else {
      host.emitAction({ kind: "type", label: `Typed "${textVal.slice(0, 30)}"`, tabId: tab.targetId });
    }

    await typeHuman(host.cdp, tab.sessionId, textVal, {
      pace,
      clear: args.clear === true,
      enter: args.enter === true,
    });
    await waitForPageSettle(tab, { minMs: args.enter ? 180 : 90, maxMs: args.enter ? 1_800 : 800, quietMs: 140 });

    const sceneAfter = await captureScene(host.cdp, tab.sessionId);
    const sceneNotes = describeSceneChanges(sceneBefore, sceneAfter, {
      requests: tab.netLog.recentMutatingRequests(actionStartedAt),
    });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), true);

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes(
        [
          `Typed ${textVal.length} char(s) into ${label}${args.enter ? " + Enter" : ""}`,
          ...sceneNotes,
          wrapUntrustedPage(sceneAfter.url || tab.url, snap.text, caller),
        ],
        dialogNotes,
      ),
    };
  }

  if (verb === "fill") {
    host.assertAllowed(tab, caller, "type");
    const rawFields = args.fields;
    const entries: { target: string; value: string; clear?: boolean }[] = [];
    if (Array.isArray(rawFields)) {
      for (const item of rawFields) {
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          const target = String(rec.target ?? "").trim();
          const value = String(rec.value ?? "");
          if (target) entries.push({ target, value, clear: rec.clear !== false });
        }
      }
    } else if (rawFields && typeof rawFields === "object") {
      for (const [target, val] of Object.entries(rawFields as Record<string, unknown>)) {
        if (target.trim()) entries.push({ target: target.trim(), value: String(val ?? ""), clear: true });
      }
    }
    if (entries.length === 0) {
      return { ok: false, verb, text: 'fill requires `fields` (e.g. {"e3":"Acme","Finish":"Matte"}).', error: "fields required" };
    }

    const pace: Pace = args.pace === "natural" || args.pace === "careful" ? args.pace : "fast";
    maybeArmDialog(tab, args);
    const actionStartedAt = Date.now();
    const tabsBefore = new Set(host.listTabs().map((t) => t.id));
    const sceneBefore = await captureScene(host.cdp, tab.sessionId);
    const results: string[] = [];

    for (const entry of entries) {
      const resolved = await resolveTarget(host, tab, entry.target);
      const role = (resolved.ref?.role ?? "").toLowerCase();
      if ((role === "combobox" || role === "listbox" || role === "select") && resolved.ref) {
        const sel = await selectOption(host.cdp, tab.sessionId, resolved.ref.backendNodeId, entry.value, tab.pointer, { pace });
        tab.pointer = sel.pointer;
        results.push(`selected "${sel.selected}" on ${resolved.label}`);
      } else if (role === "checkbox" || role === "switch" || role === "radio") {
        const wantChecked = !["false", "0", "no", "off", "unchecked"].includes(entry.value.trim().toLowerCase());
        if (wantChecked || role === "radio") {
          tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, { pace });
          results.push(`clicked ${resolved.label}`);
        }
      } else {
        tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, { pace });
        await sleep(35);
        await typeHuman(host.cdp, tab.sessionId, entry.value, { pace, clear: entry.clear !== false });
        results.push(`filled ${resolved.label} (${entry.value.length} chars)`);
      }
    }

    let submitNote = "";
    if (typeof args.submit === "string" && args.submit.trim()) {
      const subTarget = args.submit.trim();
      const subResolved = await resolveTarget(host, tab, subTarget);
      if (caller === "agent" && args.confirmed !== true) {
        const risk = classifyRiskyClick(subResolved.label, tab.url, tab.targetId, subTarget);
        if (risk.risky) {
          return {
            ok: false,
            verb,
            tabId: tab.targetId,
            riskyAction: risk.risky,
            text: `Filled ${results.length} field(s), then paused BEFORE clicking "${subResolved.label}":\n[APPROVAL REQUIRED · ${risk.risky.kind.toUpperCase()}] ${risk.risky.reason}`,
            error: risk.risky.reason,
            data: { filled: results, riskyAction: risk.risky },
          };
        }
      }
      tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, subResolved.box, { pace });
      submitNote = `Submitted via ${subResolved.label}`;
    }

    host.emitAction({
      kind: "type",
      label: `Batch-filled ${results.length} field(s)${submitNote ? " & submitted" : ""}`,
      tabId: tab.targetId,
    });
    await waitForPageSettle(tab, { minMs: submitNote ? 180 : 100, maxMs: submitNote ? 2_000 : 800, quietMs: 160 });

    const sceneAfter = await captureScene(host.cdp, tab.sessionId);
    const sceneNotes = describeSceneChanges(sceneBefore, sceneAfter, {
      requests: tab.netLog.recentMutatingRequests(actionStartedAt),
    });
    const { notes: newTabNotes } = describeNewTabs(host, tabsBefore);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), true);

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes(
        [
          `Batch-filled ${results.length} field(s): ${results.join("; ")}`,
          submitNote,
          ...sceneNotes,
          ...newTabNotes,
          wrapUntrustedPage(sceneAfter.url || tab.url, snap.text, caller),
        ],
        dialogNotes,
      ),
      data: { filled: results, submitted: Boolean(submitNote) },
    };
  }

  if (verb === "select") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const optionQuery = String(args.option ?? "").trim();
    if (!targetStr || !optionQuery) {
      return { ok: false, verb, text: "select requires <target> and <option>.", error: "target and option required" };
    }
    const resolved = await resolveTarget(host, tab, targetStr);
    if (!resolved.ref) {
      return { ok: false, verb, text: "select requires an element ref (e.g. e5) or label, not raw coordinates.", error: "element ref required" };
    }
    const pace = parsePace(args.pace);
    const sel = await selectOption(host.cdp, tab.sessionId, resolved.ref.backendNodeId, optionQuery, tab.pointer, { pace });
    tab.pointer = sel.pointer;
    host.emitAction({ kind: "click", label: `Selected "${sel.selected || optionQuery}"`, tabId: tab.targetId });
    await waitForPageSettle(tab, { minMs: 120, maxMs: 900, quietMs: 140 });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `Selected "${sel.selected}" (${sel.kind})\n${wrapUntrustedPage(tab.url, snap.text, caller)}`,
    };
  }

  if (verb === "scroll") {
    host.assertAllowed(tab, caller, "click");
    const rawDir = String(args.direction ?? "down").toLowerCase();
    const dir: ScrollDirection =
      rawDir === "up" || rawDir === "left" || rawDir === "right" ? rawDir : "down";
    const amount = Math.max(80, Math.min(3000, Number(args.amount ?? 520)));
    let atPoint: Point = { x: Math.round(host.viewport.width / 2), y: Math.round(host.viewport.height / 2) };
    if (typeof args.in === "string" && args.in.trim()) {
      const resolved = await resolveTarget(host, tab, args.in.trim());
      atPoint = {
        x: Math.round(resolved.box.x + resolved.box.width / 2),
        y: Math.round(resolved.box.y + resolved.box.height / 2),
      };
    }
    await scrollSmooth(host.cdp, tab.sessionId, dir, amount, atPoint, parsePace(args.pace));
    await waitForPageSettle(tab, { minMs: 120, maxMs: 900, quietMs: 140 });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `Scrolled ${dir} ${amount}px\n${wrapUntrustedPage(tab.url, snap.text, caller)}`,
    };
  }

  if (verb === "form") {
    host.assertAllowed(tab, caller, "read");
    const form = await readFormFields(host.cdp, tab.sessionId, tab.memory);
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: wrapUntrustedPage(tab.url, form.text, caller),
      data: { fieldCount: form.fields.length },
    };
  }

  if (verb === "find") {
    host.assertAllowed(tab, caller, "read");
    const query = String(args.query ?? "").trim();
    if (!query) return { ok: false, verb, text: "find requires a query.", error: "query required" };
    const found = await findInMemoryOrPage(host.cdp, tab.sessionId, tab.memory, query, { highlight: false });
    const body = found.text || `No matches for "${query}" on "${tab.title}".`;
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: found.text ? wrapUntrustedPage(tab.url, body, caller) : body,
      data: { refs: found.refMatches, snippets: found.textMatches },
    };
  }

  if (verb === "extract") {
    host.assertAllowed(tab, caller, "read");
    const rawMode = String(args.mode ?? "text").toLowerCase();
    const mode: ExtractMode =
      rawMode === "links" || rawMode === "tables" || rawMode === "markdown" ? rawMode : "text";
    const out = await extractPageContent(host.cdp, tab.sessionId, mode);
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: wrapUntrustedPage(tab.url, out.text, caller),
      data: { mode, wordCount: out.wordCount },
    };
  }

  if (verb === "dismiss") {
    host.assertAllowed(tab, caller, "click");
    const res = await dismissBlockingOverlay(host.cdp, tab.sessionId, tab.pointer, { pace: parsePace(args.pace) });
    tab.pointer = res.pointer;
    host.emitAction({ kind: "click", label: res.dismissed ? `Dismissed ${res.overlayName ?? "overlay"}` : "No overlay", tabId: tab.targetId });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `${res.reason}\n${wrapUntrustedPage(tab.url, snap.text, caller)}`,
      data: { dismissed: res.dismissed, overlayName: res.overlayName },
    };
  }

  if (verb === "see") {
    host.assertAllowed(tab, caller, "read");
    const wantMarks = args.marks === true;
    const zoomRaw = typeof args.zoom === "string" ? parseCoords(args.zoom, 4) : null;
    let marksCount = 0;

    const scrollRes = await host.cdp
      .send<{ result?: { value?: { x: number; y: number } } }>(
        "Runtime.evaluate",
        { expression: "({ x: window.scrollX || 0, y: window.scrollY || 0 })", returnByValue: true },
        tab.sessionId,
      )
      .catch(() => ({ result: { value: { x: 0, y: 0 } } }));
    const scrollPt: Point = scrollRes.result?.value ?? { x: 0, y: 0 };

    if (wantMarks) {
      if (tab.memory.refs.size === 0) {
        await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
          viewport: host.viewport,
          attachedFrames: tab.attachedFrames,
        });
      }
      const marks = marksFromMemory(tab.memory, scrollPt, host.viewport);
      marksCount = await injectMarksOverlay(host.cdp, tab.sessionId, marks);
    }

    let clipParam: { x: number; y: number; width: number; height: number; scale: number } | undefined;
    if (zoomRaw && tab.lastShot) {
      const clipped = zoomClip(tab.lastShot, { x: zoomRaw[0]!, y: zoomRaw[1]!, width: zoomRaw[2]!, height: zoomRaw[3]! });
      if (clipped) clipParam = { ...clipped, scale: 1 };
    }

    let dataBase64 = "";
    try {
      const shot = await host.cdp.send<{ data: string }>(
        "Page.captureScreenshot",
        { format: "png", ...(clipParam ? { clip: clipParam } : {}) },
        tab.sessionId,
      );
      dataBase64 = shot.data;
    } finally {
      if (wantMarks) {
        await removeMarksOverlay(host.cdp, tab.sessionId).catch(() => {});
      }
    }

    const annDir = join(host.filesRootDir, ".annotations");
    mkdirSync(annDir, { recursive: true });
    const fileName = `see-${Date.now()}.png`;
    const absPath = join(annDir, fileName);
    writeFileSync(absPath, Buffer.from(dataBase64, "base64"));
    pruneAnnotationsDir(annDir);
    const relPath = relative(host.filesRootDir, absPath);

    tab.lastShot = {
      clip: clipParam
        ? { x: clipParam.x, y: clipParam.y, width: clipParam.width, height: clipParam.height }
        : { x: scrollPt.x, y: scrollPt.y, width: host.viewport.width, height: host.viewport.height },
      scale: 1,
      url: tab.url,
      viewport: host.viewport,
      scroll: scrollPt,
    };

    host.emitAction({
      kind: "read",
      label: wantMarks ? `Captured ${marksCount} Set-of-Marks` : "Captured visual screenshot",
      tabId: tab.targetId,
    });

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      imagePath: absPath,
      imageRelPath: relPath,
      text: `Saved ${wantMarks ? `Set-of-Marks (${marksCount} marks) ` : ""}screenshot to ~/neev/files/${relPath} (${tab.url})`,
      data: { marksCount, imagePath: absPath, imageRelPath: relPath },
    };
  }

  if (verb === "upload") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const filePath = String(args.filePath ?? args.path ?? "").trim();
    if (!targetStr || !filePath) {
      return { ok: false, verb, text: "upload requires <target> and <filePath>.", error: "target and filePath required" };
    }
    const resolved = await resolveTarget(host, tab, targetStr);
    if (!resolved.ref) {
      return { ok: false, verb, text: "upload requires a file input ref (e.g. e9).", error: "element ref required" };
    }
    const allowedUploadRoots = [host.filesRootDir, join(host.filesRootDir, "..", "workspace")];
    const up = await uploadFilesToInput(host.cdp, tab.sessionId, resolved.ref.backendNodeId, [filePath], allowedUploadRoots);
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `Uploaded ${up.count} file(s) (${up.uploaded.join(", ")}) into ${resolved.label}`,
      data: { uploaded: up.uploaded, count: up.count },
    };
  }

  if (verb === "net") {
    host.assertAllowed(tab, caller, "read");
    const limit = Math.max(1, Math.min(80, Number(args.limit ?? 20)));
    const text = tab.netLog.renderNetLog(limit);
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: text || "No XHR/fetch network activity recorded on this tab yet.",
      data: { entries: tab.netLog.entries().slice(-limit) },
    };
  }

  return { ok: false, verb, text: `Unknown neev-browser verb: "${verb}". Run \`neev-browser help\`.`, error: `Unknown verb: ${verb}` };
}
