/**
 * Lightweight native desktop notifications (`notify-send` on Linux) for when `neevd` is running
 * 24/7 in the background with ZERO Web/Desktop UI windows currently open.
 */
import { execFile } from "node:child_process";

const DEDUPE_MS = 2 * 60_000;
const recentKeys = new Map<string, number>();

export interface DesktopNotificationOptions {
  title: string;
  body: string;
  urgency?: "low" | "normal" | "critical";
  dedupeKey?: string;
}

/** Fire-and-forget OS notification. Silently no-ops on unsupported/headless environments. */
export function sendDesktopNotification(opts: DesktopNotificationOptions): boolean {
  if (process.platform !== "linux" || process.env.NEEV_DISABLE_NOTIFICATIONS === "1") {
    return false;
  }
  const now = Date.now();
  for (const [k, ts] of recentKeys) {
    if (now - ts > DEDUPE_MS) recentKeys.delete(k);
  }
  const key = opts.dedupeKey || `${opts.title}|${opts.body.slice(0, 80)}`;
  if (recentKeys.has(key)) return false;
  recentKeys.set(key, now);

  const title = opts.title.replace(/\s+/g, " ").trim().slice(0, 100);
  const body = opts.body.replace(/\s+/g, " ").trim().slice(0, 260);
  const urgency = opts.urgency ?? "normal";

  try {
    const child = execFile(
      "notify-send",
      ["--app-name=Neev", `--urgency=${urgency}`, "--expire-time=8000", title, body],
      { timeout: 3_000 },
      () => {},
    );
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
