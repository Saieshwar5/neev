/**
 * JavaScript dialog manager (`alert`, `confirm`, `prompt`, `beforeunload`).
 *
 * Adapted from `ocean-v1`: JS modal dialogs freeze the renderer and hang every
 * subsequent CDP command until handled. `DialogTracker` subscribes to
 * `Page.javascriptDialogOpening` and answers immediately with a safe default:
 * accept `alert`, dismiss `confirm`/`prompt`/`beforeunload` unless explicitly
 * armed beforehand via `armNextDialog(accept, promptText?)`.
 */
import type { PipeConnection } from "../pipe.ts";

/** Pre-armed response for the next JS dialog. */
export interface DialogAnswer {
  accept: boolean;
  promptText?: string;
}

/** Record of a dialog that fired and was automatically handled. */
export interface AskedDialog {
  type: string;
  message: string;
  answered: "accepted" | "dismissed";
  timestamp: number;
}

/** Max unreported dialogs kept per tracker so a dialog loop stays bounded. */
export const MAX_ASKED = 5;

/** Clips long dialog bodies so notes stay concise and readable. */
export const clipDialogMessage = (s: string): string =>
  s.length > 200 ? `${s.slice(0, 199)}…` : s;

/**
 * Parses explicit dialog intent from command parameters (`dialog: "accept" | "dismiss"`).
 * Absent means `null` (safe default applies).
 */
export function dialogIntent(params: Record<string, unknown>): DialogAnswer | null {
  const said = String(params.dialog ?? "");
  if (said !== "accept" && said !== "dismiss") return null;
  const promptText = params.dialogText === undefined ? undefined : String(params.dialogText);
  return { accept: said === "accept", ...(promptText !== undefined ? { promptText } : {}) };
}

/**
 * Formats handled dialogs into concise, actionable warning lines.
 */
export function formatDialogNotes(asked: AskedDialog[], acting = true): string[] {
  return asked.map((a) => {
    const what =
      a.type === "beforeunload"
        ? `The page asked whether to leave it; ${a.answered === "accepted" ? "it was left" : "it was kept"}.`
        : `The page raised ${a.type === "alert" ? "an" : "a"} ${a.type}: ` +
          `${JSON.stringify(clipDialogMessage(a.message))} — ${a.answered}.`;
    const how =
      acting && a.type !== "beforeunload" && a.answered === "dismissed"
        ? " If you meant to accept it, arm the next dialog with armNextDialog(true) and retry."
        : "";
    return `${what}${how}`;
  });
}

/**
 * Attaches to `Page.javascriptDialogOpening` on a `PipeConnection`, answers
 * every JS dialog immediately so CDP commands never hang, and buffers short
 * notes retrievable via `drainDialogNotes()`.
 */
export class DialogTracker {
  private cdp: PipeConnection;
  private sessionId: string;
  private unsubscribe: (() => void) | null = null;
  private armed: DialogAnswer | null = null;
  private pending: AskedDialog[] = [];

  constructor(cdp: PipeConnection, sessionId = "") {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.attach();
  }

  /** Subscribes to `Page.javascriptDialogOpening` (idempotent). */
  attach(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.cdp.on("Page.javascriptDialogOpening", (params, eventSessionId) => {
      if (this.sessionId && eventSessionId && eventSessionId !== this.sessionId) {
        return;
      }

      const type = String(params.type ?? "alert");
      const message = String(params.message ?? "");
      const targetSession = eventSessionId || this.sessionId;

      let accept: boolean;
      let promptText: string | undefined;

      if (this.armed) {
        accept = this.armed.accept;
        promptText = this.armed.promptText;
        this.armed = null;
      } else {
        // Safe default: accept `alert` (informational only); dismiss `confirm`,
        // `prompt`, and `beforeunload` so nothing destructive happens silently.
        accept = type === "alert";
      }

      // Fire-and-forget immediately so the renderer unblocks right away.
      void this.cdp
        .send(
          "Page.handleJavaScriptDialog",
          {
            accept,
            ...(promptText !== undefined ? { promptText } : {}),
          },
          targetSession,
        )
        .catch(() => {});

      const entry: AskedDialog = {
        type,
        message: clipDialogMessage(message),
        answered: accept ? "accepted" : "dismissed",
        timestamp: Date.now(),
      };
      if (this.pending.length >= MAX_ASKED) {
        this.pending.shift();
      }
      this.pending.push(entry);
    });
  }

  /** Detaches the CDP listener cleanly. */
  detach(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  /** Arms the response for the next single JS dialog that opens. */
  armNextDialog(accept: boolean, promptText?: string): void {
    this.armed = { accept, ...(promptText !== undefined ? { promptText } : {}) };
  }

  /** Clears any unused armed dialog response. */
  clearArmed(): void {
    this.armed = null;
  }

  /** Read-only view of currently buffered dialog records. */
  get buffered(): readonly AskedDialog[] {
    return this.pending;
  }

  /** Drains and returns raw buffered dialog records. */
  drainDialogs(): AskedDialog[] {
    if (this.pending.length === 0) return [];
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** Drains buffered dialogs and returns formatted human-readable note lines. */
  drainDialogNotes(acting = true): string[] {
    return formatDialogNotes(this.drainDialogs(), acting);
  }
}
