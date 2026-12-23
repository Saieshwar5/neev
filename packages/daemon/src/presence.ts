/**
 * Multi-Device Presence Tracker for Neev (`web`, `desktop`, `mobile`, `cli`).
 *
 * Powers the single, universal presence rule:
 *   - While the founder is actively present in ANY Neev surface -> `presence = "active"`
 *     (everything, including parallel agent approvals & triggered requests, lands inline in Chat).
 *   - When NO surface is actively present (app closed, minimized, phone locked, or idle) -> `presence = "away"`
 *     (background items & approvals are curated into the "While You Were Away" Catch-Up Desk).
 */
import type { NeedsMeDeliverySurface, PresenceClientSurface, PresenceMode } from "@neev/core";

export const PRESENCE_HEARTBEAT_TTL_MS = 55_000;
export const PRESENCE_FOCUSED_IDLE_MS = 5 * 60_000;
export const PRESENCE_UNFOCUSED_VISIBLE_GRACE_MS = 90_000;
/** Minimum time away before recording a noticeable "While you were away" duration. */
export const MIN_AWAY_DURATION_MS = 60_000;

export interface PresenceClientEntry {
  clientId: string;
  surface: PresenceClientSurface;
  focused: boolean;
  visible: boolean;
  lastInteractionAt: number;
  lastHeartbeatAt: number;
}

export interface PresenceReportInput {
  clientId: string;
  surface?: PresenceClientSurface;
  focused?: boolean;
  visible?: boolean;
  lastInteractionAt?: number;
  now?: number;
}

export interface PresenceSnapshot {
  presence: PresenceMode;
  activeClientCount: number;
  awaySince: number | null;
  lastAwayDurationMs: number;
  surfaces: PresenceClientSurface[];
}

export class PresenceTracker {
  private clients = new Map<string, PresenceClientEntry>();
  private lastMode: PresenceMode = "away";
  private awaySince: number | null;
  private lastAwayDurationMs = 0;
  private onChange?: (snap: PresenceSnapshot) => void;

  constructor(opts?: { initialAwaySince?: number | null; onChange?: (snap: PresenceSnapshot) => void }) {
    this.awaySince = opts?.initialAwaySince ?? Date.now();
    this.onChange = opts?.onChange;
  }

  private pruneAndEvaluate(now: number): { activeCount: number; surfaces: PresenceClientSurface[] } {
    const surfaces = new Set<PresenceClientSurface>();
    let activeCount = 0;

    for (const [id, c] of this.clients.entries()) {
      if (now - c.lastHeartbeatAt > PRESENCE_HEARTBEAT_TTL_MS) {
        this.clients.delete(id);
        continue;
      }
      if (!c.visible) {
        continue;
      }
      const idleMs = Math.max(0, now - c.lastInteractionAt);
      const isClientActive = c.focused
        ? idleMs <= PRESENCE_FOCUSED_IDLE_MS
        : idleMs <= PRESENCE_UNFOCUSED_VISIBLE_GRACE_MS;

      if (isClientActive) {
        activeCount += 1;
        surfaces.add(c.surface);
      }
    }

    return { activeCount, surfaces: [...surfaces] };
  }

  private syncTransition(now: number): PresenceSnapshot {
    const { activeCount, surfaces } = this.pruneAndEvaluate(now);
    const nextMode: PresenceMode = activeCount > 0 ? "active" : "away";

    if (nextMode !== this.lastMode) {
      if (nextMode === "active") {
        // User just returned from away! Capture how long they were gone.
        if (this.awaySince !== null) {
          const elapsed = Math.max(0, now - this.awaySince);
          if (elapsed >= MIN_AWAY_DURATION_MS) {
            this.lastAwayDurationMs = elapsed;
          }
        }
        this.awaySince = null;
      } else {
        // User just went away across all surfaces.
        this.awaySince = now;
      }
      this.lastMode = nextMode;
      const snap: PresenceSnapshot = {
        presence: nextMode,
        activeClientCount: activeCount,
        awaySince: this.awaySince,
        lastAwayDurationMs: this.lastAwayDurationMs,
        surfaces,
      };
      this.onChange?.(snap);
      return snap;
    }

    return {
      presence: nextMode,
      activeClientCount: activeCount,
      awaySince: this.awaySince,
      lastAwayDurationMs: this.lastAwayDurationMs,
      surfaces,
    };
  }

  reportHeartbeat(input: PresenceReportInput): PresenceSnapshot {
    const now = input.now ?? Date.now();
    const clientId = input.clientId.trim() || "default";
    const existing = this.clients.get(clientId);
    const surface: PresenceClientSurface = input.surface ?? existing?.surface ?? "web";
    const visible = input.visible !== false;
    const focused = input.focused === true;
    const lastInteractionAt =
      typeof input.lastInteractionAt === "number" && Number.isFinite(input.lastInteractionAt)
        ? Math.min(now, input.lastInteractionAt)
        : existing?.lastInteractionAt ?? now;

    this.clients.set(clientId, {
      clientId,
      surface,
      focused,
      visible,
      lastInteractionAt,
      lastHeartbeatAt: now,
    });
    return this.syncTransition(now);
  }

  reportLeave(clientId: string, now = Date.now()): PresenceSnapshot {
    this.clients.delete(clientId.trim() || "default");
    return this.syncTransition(now);
  }

  isActive(now = Date.now()): boolean {
    return this.syncTransition(now).presence === "active";
  }

  deliverySurface(now = Date.now()): NeedsMeDeliverySurface {
    return this.isActive(now) ? "chat" : "away_desk";
  }

  getSnapshot(now = Date.now()): PresenceSnapshot {
    return this.syncTransition(now);
  }

  /** Resets recorded away duration after the founder clears or dismisses their catch-up brief. */
  resetLastAwayDuration(): void {
    this.lastAwayDurationMs = 0;
  }

  /** Test/seed helper for simulating an away window duration. */
  setAwaySince(ts: number | null): void {
    this.awaySince = ts;
    if (ts !== null && this.clients.size === 0) {
      this.lastMode = "away";
    }
  }
}

export function formatAwayDurationHuman(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return "While away";
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m away`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d away`;
  }
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h away`;
}
