/**
 * Neev Memory v6 — Live "Now Board" Compiler (Phase 2).
 *
 * Deterministically compiles a compact (~400–850 token) situational snapshot from SQLite
 * in <2ms ($0 tokens) so the agent ALWAYS knows:
 *   - Active projects & goals
 *   - Current states (things true right now, plus whether any need a check-in)
 *   - Open commitments (due soon — owned by you or the agent)
 *   - Waiting on (counterparties / pending callbacks)
 *   - Decisions due for revisit
 *   - Active conditional reminders (prospective triggers)
 */
import type { NowBoardSnapshot } from "@neev/core";
import type { NeevStore } from "../store.ts";

function formatShortDate(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatDueTag(dueAt: number | null, now: number): string {
  if (!dueAt) return "";
  const diffHours = Math.round((dueAt - now) / 3_600_000);
  if (diffHours < -24) return ` (overdue ${Math.abs(Math.round(diffHours / 24))}d)`;
  if (diffHours < 0) return " (overdue)";
  if (diffHours <= 24) return " (due today)";
  if (diffHours <= 48) return " (due tomorrow)";
  return ` (by ${formatShortDate(dueAt)})`;
}

export function buildNowBoard(store: NeevStore, now = Date.now()): NowBoardSnapshot {
  const activeProjectsRaw = store
    .listMemories({ memoryType: "project", includePrivate: false, limit: 8 })
    .filter((m) => m.reviewStatus !== "rejected")
    .slice(0, 5);

  const currentStatesRaw = store
    .listMemories({ memoryType: "current_state", includePrivate: false, limit: 8 })
    .filter((m) => m.reviewStatus !== "rejected")
    .slice(0, 5);

  const allOpenCommitments = store.listCommitments({ status: "open", limit: 20 });
  const openCommitments = allOpenCommitments.filter((c) => c.owner === "user" || c.owner === "agent").slice(0, 6);
  const waitingOn = allOpenCommitments.filter((c) => c.owner === "waiting_on").slice(0, 5);

  const activeDecisions = store.listDecisions({ status: "active", limit: 20 });
  const revisitDecisions = activeDecisions
    .filter((d) => typeof d.revisitAt === "number" && d.revisitAt <= now + 7 * 86_400_000)
    .slice(0, 4);

  const activeTriggers = store.listProspectiveMemories({ status: "active", limit: 10 });

  const activeProjects = activeProjectsRaw.map((m) => ({
    id: m.id,
    content: m.content.slice(0, 140),
    reviewAt: m.reviewAt ?? null,
  }));

  const currentStates = currentStatesRaw.map((m) => ({
    id: m.id,
    content: m.content.slice(0, 140),
    reviewAt: m.reviewAt ?? null,
    dueForReview: typeof m.reviewAt === "number" && m.reviewAt <= now,
  }));

  const dateHeader = new Date(now).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const lines: string[] = [`NOW (${dateHeader})`];

  if (activeProjects.length > 0) {
    lines.push(
      `Active projects: ${activeProjects.map((p) => p.content.replace(/\.$/, "")).join(" · ")}`,
    );
  }
  if (currentStates.length > 0) {
    lines.push(
      `Current state: ${currentStates
        .map((s) => `${s.content.replace(/\.$/, "")}${s.dueForReview ? " [check if still active]" : ""}`)
        .join(" · ")}`,
    );
  }
  if (openCommitments.length > 0) {
    lines.push(
      `Open commitments: ${openCommitments
        .map(
          (c) =>
            `[${c.owner === "agent" ? "Agent" : "You"}] ${c.title}${c.counterparty ? ` (${c.counterparty})` : ""}${formatDueTag(c.dueAt, now)}`,
        )
        .join(" · ")}`,
    );
  }
  if (waitingOn.length > 0) {
    lines.push(
      `Waiting on: ${waitingOn
        .map((w) => `${w.title}${w.counterparty ? ` — ${w.counterparty}` : ""}${formatDueTag(w.dueAt, now)}`)
        .join(" · ")}`,
    );
  }
  if (revisitDecisions.length > 0) {
    lines.push(
      `Decisions due for revisit: ${revisitDecisions.map((d) => `${d.title}: ${d.choice}`).join(" · ")}`,
    );
  }
  if (activeTriggers.length > 0) {
    lines.push(
      `Active reminders (${activeTriggers.length}): ${activeTriggers
        .slice(0, 3)
        .map((t) => `when "${t.triggerText}" → ${t.actionNote.slice(0, 70)}`)
        .join(" · ")}`,
    );
  }

  // Cap rendered Now Board cleanly at ~3,400 chars (~850 tokens)
  const rendered = lines.length > 1 ? lines.join("\n").slice(0, 3_400) : "";

  return {
    rendered,
    generatedAt: now,
    activeProjects,
    currentStates,
    openCommitments,
    waitingOn,
    revisitDecisions,
    activeTriggersCount: activeTriggers.length,
  };
}
