/**
 * Unified Action Gate (Pattern #13, inspired by `ocean-v1` browser/gate.ts).
 *
 * - Exact SHA-256 payload hash for every gated action
 * - Server-side approval Cards (the model has NO verb to approve its own card)
 * - 20-action-per-turn runaway burst cap
 * - Event-driven waiters so `neev-tool` / MCP / `pi` pause cleanly until founder clicks Approve or Decline
 */
import { createHash } from "node:crypto";
import type { ActionKind, ApprovalCard, AskMode, EventOrigin, NeedsMeDeliverySurface } from "@neev/core";
import type { EventBroker } from "./events-bus.ts";
import type { NeevStore } from "./store.ts";

export const BURST_CAP_PER_TURN = 20;
export const APPROVAL_TTL_MS = 5 * 60_000;
const BURST_WINDOW_MS = 60_000;

export const DEFAULT_GATE_MODES: Record<ActionKind, AskMode> = {
  read: "never",
  write: "never",
  delete: "ask",
  send: "ask",
  money: "ask",
  shell_external: "ask",
};

export function hashPayload(payloadJson: string): string {
  return createHash("sha256").update(payloadJson).digest("hex").slice(0, 16);
}

export class ActionGate {
  private store: NeevStore;
  private broker: EventBroker;
  private burstWindows = new Map<string, number[]>();
  private waiters = new Map<string, ((card: ApprovalCard) => void)[]>();

  constructor(store: NeevStore, broker: EventBroker) {
    this.store = store;
    this.broker = broker;
  }

  resetTurn(turnKey: string): void {
    this.burstWindows.delete(turnKey);
  }

  private bumpBurst(turnKey: string): number {
    const now = Date.now();
    const cutoff = now - BURST_WINDOW_MS;
    const recent = (this.burstWindows.get(turnKey) ?? []).filter((ts) => ts >= cutoff);
    recent.push(now);
    this.burstWindows.set(turnKey, recent);
    return recent.length;
  }

  requiresApproval(actionKind: ActionKind, turnKey: string): { needs: boolean; reason?: string } {
    // Pure read-only calls must never trigger the mutating runaway burst guard
    if (actionKind === "read") {
      return { needs: false };
    }
    const mode = DEFAULT_GATE_MODES[actionKind] ?? "ask";
    if (mode === "ask") {
      return { needs: true, reason: `Consequential action (${actionKind}) requires founder approval` };
    }
    const count = this.bumpBurst(turnKey);
    if (count > BURST_CAP_PER_TURN) {
      return {
        needs: true,
        reason: `Burst guard triggered (${count} write actions in 60s, cap=${BURST_CAP_PER_TURN})`,
      };
    }
    return { needs: false };
  }

  hold(input: {
    origin: EventOrigin;
    toolName: string;
    actionKind: ActionKind;
    summary: string;
    payload: unknown;
    surface?: NeedsMeDeliverySurface;
    reason?: string | null;
    taskTitle?: string | null;
    turnId?: string | null;
    jobId?: string | null;
  }): ApprovalCard & { deduplicated?: boolean } {
    const payloadJson = JSON.stringify(input.payload, null, 2);
    const payloadHash = hashPayload(payloadJson);
    const existing = this.store.findWaitingApprovalByHash(input.toolName, payloadHash, APPROVAL_TTL_MS);
    if (existing) {
      return { ...existing, deduplicated: true };
    }
    const card = this.store.createApproval({
      origin: input.origin,
      toolName: input.toolName,
      actionKind: input.actionKind,
      summary: input.summary,
      payloadJson,
      payloadHash,
      surface: input.surface,
      reason: input.reason ?? null,
      taskTitle: input.taskTitle ?? null,
      turnId: input.turnId,
      jobId: input.jobId,
    });
    this.broker.publish({ type: "approval_changed", approvalId: card.id, status: "waiting" });
    return card;
  }

  /** Expire orphaned waiting approvals on daemon startup (their in-memory waiters died with the previous process). */
  expireOrphanedOnStartup(): number {
    const count = this.store.expireStaleApprovals(0, "Expired when Neev restarted");
    if (count > 0) {
      this.broker.publish({ type: "approval_changed", approvalId: "startup_sweep", status: "expired" });
    }
    return count;
  }

  decide(id: string, approve: boolean, resultSummary?: string): ApprovalCard | null {
    const cur = this.store.getApproval(id);
    if (!cur || cur.status !== "waiting") return cur;
    const status = approve ? "approved" : "declined";
    const updated = this.store.setApprovalStatus(id, status, resultSummary);
    if (!updated) return null;
    this.broker.publish({ type: "approval_changed", approvalId: updated.id, status: updated.status });
    const list = this.waiters.get(id);
    if (list) {
      this.waiters.delete(id);
      for (const fn of list) fn(updated);
    }
    return updated;
  }

  waitForDecision(id: string, timeoutMs = 5 * 60_000): Promise<ApprovalCard | null> {
    const cur = this.store.getApproval(id);
    if (!cur) return Promise.resolve(null);
    if (cur.status !== "waiting") return Promise.resolve(cur);

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = this.waiters.get(id);
        if (list) {
          const idx = list.indexOf(onDecide);
          if (idx >= 0) list.splice(idx, 1);
          if (!list.length) this.waiters.delete(id);
        }
        const expired = this.store.setApprovalStatus(id, "expired", "Approval timed out");
        if (expired) {
          this.broker.publish({ type: "approval_changed", approvalId: id, status: "expired" });
        }
        resolve(expired);
      }, timeoutMs);
      timer.unref();

      const onDecide = (card: ApprovalCard) => {
        clearTimeout(timer);
        resolve(card);
      };
      const list = this.waiters.get(id) ?? [];
      list.push(onDecide);
      this.waiters.set(id, list);
    });
  }
}
