/**
 * Full 8-Type Interactive `Needs Me` Response & Live Resume Engine (v7).
 *
 * Replaces dead-end custom `Needs Me` buttons with real, executable continuations:
 *   - ActionGate tool approvals -> `tools.decideApproval()`
 *   - `resume_task` -> immediately wakes paused `AgentTask` via `tasks.deliverNote()`
 *   - `spawn_followup` -> creates a crisp continuation worker carrying exact edits / choices / answers
 *   - `invoke_tool` -> executes a pre-bound tool (e.g. `gmail_send_draft`, `shopify_reply_ticket`) with user sign-off
 *   - Linked Living Mission (`missionId`) -> auto-resolves the mission loop cleanly
 *   - Learning Loop -> saves founder choices (`decision_choice`), saved defaults (`rememberDefault`),
 *     and decline/revision boundaries (`decline` / `request_changes`) straight into v5 Memory!
 */
import type { NeedsMeItem, NeedsMeResponsePayload } from "@neev/core";
import { invalidateFrozenSnapshots } from "../context.ts";
import type { TaskEngine } from "../engine/task-engine.ts";
import type { EventBroker } from "../events-bus.ts";
import { upsertMemorySmart } from "../memory/contradiction.ts";
import type { GeminiDecisionClient } from "../memory/decision-model.ts";
import type { NeevEmbeddingEngine } from "../memory/embeddings.ts";
import { syncMemoryMarkdown } from "../memory/sleep.ts";
import type { NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { AutonomyEngine } from "./engine.ts";

export interface NeedsMeEngineDeps {
  paths: NeevPaths;
  store: NeevStore;
  broker: EventBroker;
  tools: ToolRegistry;
  tasks: TaskEngine;
  autonomy: AutonomyEngine;
  embeddings?: NeevEmbeddingEngine;
  decisionClient?: GeminiDecisionClient;
}

export interface NeedsMeRespondResult {
  ok: boolean;
  error?: string;
  outcome?: string;
  summary: string;
  resumedTaskId?: string;
  spawnedTaskId?: string;
  toolResult?: { ok: boolean; toolName: string; summary: string };
  resolvedMissionId?: string;
  learnedMemory?: boolean;
  item?: NeedsMeItem;
}

function formatContinuationNote(item: NeedsMeItem, resp: NeedsMeResponsePayload): string {
  const parts: string[] = [`[Needs Me Response on "${item.title}" — action: ${resp.action}]`];
  if (resp.choiceLabel || resp.choiceId) {
    parts.push(`Selected option: ${resp.choiceLabel ?? resp.choiceId} (id=${resp.choiceId ?? ""})`);
  }
  if (resp.editedBody !== undefined) {
    parts.push(`Approved/edited text:\n${resp.editedBody}`);
  }
  if (resp.answers && Object.keys(resp.answers).length > 0) {
    parts.push(`Submitted answers:\n${JSON.stringify(resp.answers, null, 2)}`);
  }
  if (resp.note?.trim()) {
    parts.push(`Founder note: ${resp.note.trim()}`);
  }
  return parts.join("\n\n");
}

function interpolateFollowup(template: string, item: NeedsMeItem, resp: NeedsMeResponsePayload): string {
  const edited = resp.editedBody ?? item.payload?.draft?.body ?? item.payload?.content?.body ?? "";
  const choice = resp.choiceLabel ?? resp.choiceId ?? "";
  const answers = resp.answers ? JSON.stringify(resp.answers) : "{}";
  const note = resp.note?.trim() ?? "";
  const hasPlaceholders = /\{\{\s*(decision|editedDraft|selectedChoice|answers|note)\s*\}\}/i.test(template);
  const replaced = template
    .replace(/\{\{\s*decision\s*\}\}/gi, resp.action)
    .replace(/\{\{\s*editedDraft\s*\}\}/gi, edited)
    .replace(/\{\{\s*selectedChoice\s*\}\}/gi, choice)
    .replace(/\{\{\s*answers\s*\}\}/gi, answers)
    .replace(/\{\{\s*note\s*\}\}/gi, note);
  if (hasPlaceholders) return replaced;
  return `${replaced}\n\n${formatContinuationNote(item, resp)}`;
}

export class NeedsMeEngine {
  private deps: NeedsMeEngineDeps;

  constructor(deps: NeedsMeEngineDeps) {
    this.deps = deps;
  }

  private async saveLearningMemory(content: string, category: "decision" | "preference", quote?: string): Promise<boolean> {
    try {
      await upsertMemorySmart(
        this.deps.store,
        this.deps.paths,
        {
          content,
          category,
          permanence: category === "preference" ? "long" : "medium",
          sourceQuote: (quote ?? content).slice(0, 220),
        },
        {
          embeddings: this.deps.embeddings,
          decisionClient: this.deps.decisionClient,
        },
      );
      syncMemoryMarkdown(this.deps.paths, this.deps.store);
      invalidateFrozenSnapshots();
      this.deps.broker.publish({ type: "memory_changed" });
      return true;
    } catch {
      return false;
    }
  }

  async respond(itemId: string, rawResp: NeedsMeResponsePayload): Promise<NeedsMeRespondResult> {
    const action = rawResp.action ?? "approve";
    const note = rawResp.note?.trim() ?? "";

    // 1. If this is an ActionGate tool approval card, delegate to ToolRegistry.decideApproval()
    const approval = this.deps.store.getApproval(itemId);
    if (approval) {
      const approve = action === "approve" || action === "handoff_done";
      const out = await this.deps.tools.decideApproval(itemId, approve);
      let learnedMemory = false;
      if (!approve && note) {
        learnedMemory = await this.saveLearningMemory(
          `Founder boundary: declined "${approval.summary}" — ${note}`,
          "preference",
          note,
        );
      }
      this.deps.broker.publish({ type: "needs_me_changed", itemId });
      return {
        ok: true,
        outcome: approve ? "approved" : "declined",
        summary: out.result?.summary ?? (approve ? `Approved "${approval.summary}"` : `Declined "${approval.summary}"`),
        learnedMemory,
      };
    }

    // 2. Otherwise load custom rich NeedsMeItem
    const existing = this.deps.store.getNeedsMeItem(itemId);
    if (!existing) {
      return { ok: false, error: "Needs Me item not found", summary: "Needs Me item not found" };
    }

    // Snooze path
    if (action === "snooze") {
      const snoozeMs = Math.max(5, Number(rawResp.snoozeMinutes ?? 120)) * 60_000;
      const dec = this.deps.store.decideNeedsMeItem(itemId, "snoozed", snoozeMs, { ...rawResp, action: "snooze" });
      this.deps.broker.publish({ type: "needs_me_changed", itemId });
      return {
        ok: true,
        outcome: "snoozed",
        summary: `Snoozed "${existing.title}" for ${Math.round(snoozeMs / 60_000)}m.`,
        item: dec.item,
      };
    }

    // Resolve choice label from payload.choices if choiceId was provided
    let choiceLabel = rawResp.choiceLabel;
    if (!choiceLabel && rawResp.choiceId && existing.payload?.choices) {
      choiceLabel = existing.payload.choices.find((c) => c.id === rawResp.choiceId)?.label;
    }
    const resp: NeedsMeResponsePayload = {
      ...rawResp,
      ...(choiceLabel ? { choiceLabel } : {}),
      ...(note ? { note } : {}),
    };

    const outcome: "approved" | "declined" | "resolved" =
      action === "decline"
        ? "declined"
        : action === "request_changes" || action === "resolve"
          ? "resolved"
          : "approved";

    const dec = this.deps.store.decideNeedsMeItem(itemId, outcome, 0, resp);
    const item = dec.item ?? existing;

    let resumedTaskId: string | undefined;
    let spawnedTaskId: string | undefined;
    let toolResult: { ok: boolean; toolName: string; summary: string } | undefined;
    let resolvedMissionId: string | undefined;
    let learnedMemory = false;
    let summary = `${outcome === "declined" ? "Declined" : outcome === "resolved" ? "Updated" : "Approved"} "${item.title}".`;

    // 3. Execute live continuation callbacks based on action + onApprove binding
    if (action === "decline") {
      if (item.taskId) {
        const t = this.deps.store.getAgentTask(item.taskId);
        if (t && (t.status === "waiting_on_you" || t.status === "running" || t.status === "queued")) {
          const delivered = this.deps.tasks.deliverNote(
            item.taskId,
            `[Needs Me Declined] Founder declined "${item.title}"${note ? `: ${note}` : "."} Do not proceed with that action.`,
            null,
          );
          if (delivered) resumedTaskId = delivered.id;
        }
      }
      if (note) {
        learnedMemory = await this.saveLearningMemory(
          `Founder boundary: declined "${item.title}" — ${note}`,
          "preference",
          note,
        );
      }
    } else if (action === "request_changes") {
      const revisionPrompt = [
        `The founder requested changes on "${item.title}".`,
        note ? `Requested changes: ${note}` : "",
        resp.editedBody ? `Updated draft text:\n${resp.editedBody}` : "",
        item.payload?.draft?.body ? `Previous draft:\n${item.payload.draft.body}` : "",
        item.payload?.content?.body ? `Previous content:\n${item.payload.content.body}` : "",
        "Revise cleanly and raise an updated `needs_me_raise` card with the same dedupeKey so the founder can review again.",
      ]
        .filter(Boolean)
        .join("\n\n");

      if (item.taskId && this.deps.store.getAgentTask(item.taskId)?.status === "waiting_on_you") {
        const delivered = this.deps.tasks.deliverNote(item.taskId, revisionPrompt, null);
        if (delivered) resumedTaskId = delivered.id;
      } else {
        const task = this.deps.tasks.create({
          title: `Revise: ${item.title.slice(0, 60)}`,
          prompt: revisionPrompt,
          origin: "interactive",
        });
        spawnedTaskId = task.id;
      }
      if (note.length >= 12) {
        learnedMemory = await this.saveLearningMemory(
          `Founder feedback on "${item.title}": ${note}`,
          "preference",
          note,
        );
      }
      summary = `Sent revision feedback for "${item.title}" back to your agent.`;
    } else {
      // Positive execution paths: approve | choose | submit_input | handoff_done | resolve
      const cb = item.onApprove;
      const noteBody = formatContinuationNote(item, resp);

      if (cb?.mode === "invoke_tool") {
        const args: Record<string, unknown> = { ...(cb.args ?? {}) };
        if (resp.editedBody !== undefined && cb.editedBodyArgKey) {
          args[cb.editedBodyArgKey] = resp.editedBody;
        }
        const inv = await this.deps.tools.invoke(cb.toolName, args, {
          origin: "interactive",
          jobId: item.taskId ?? null,
          bypassGateApprovalId: item.id,
        });
        toolResult = { ok: inv.ok, toolName: cb.toolName, summary: inv.summary };
        summary = inv.ok ? `Executed ${cb.toolName}: ${inv.summary}` : `${cb.toolName} failed: ${inv.error ?? inv.summary}`;
        if (item.taskId) {
          const linked = this.deps.store.getAgentTask(item.taskId);
          if (linked && (linked.status === "waiting_on_you" || linked.status === "running" || linked.status === "queued")) {
            const delivered = this.deps.tasks.deliverNote(
              item.taskId,
              `[Needs Me Approved & Executed] ${summary}${note ? `\nFounder note: ${note}` : ""}`,
              null,
            );
            if (delivered) resumedTaskId = delivered.id;
          }
        }
      } else if (cb?.mode === "resume_task") {
        const delivered = this.deps.tasks.deliverNote(cb.taskId, noteBody, null);
        if (delivered) {
          resumedTaskId = delivered.id;
          summary = `Resumed Task #${delivered.number} with your response.`;
        } else {
          // If original task already finished/closed, spawn a clean continuation so the response is never lost!
          const task = this.deps.tasks.create({
            title: `Continue: ${item.title.slice(0, 60)}`,
            prompt: `${noteBody}\n\nProceed with the founder's decision on "${item.title}".`,
            origin: "interactive",
          });
          spawnedTaskId = task.id;
          summary = `Started continuation task for "${item.title}".`;
        }
      } else if (cb?.mode === "spawn_followup") {
        const prompt = interpolateFollowup(cb.promptTemplate, item, resp);
        const task = this.deps.tasks.create({
          title: cb.title.slice(0, 80),
          prompt,
          origin: "interactive",
        });
        spawnedTaskId = task.id;
        summary = `Started "${task.title}" with your approval.`;
      } else if (cb?.mode !== "notify_only") {
        // Smart default continuation when agent linked `taskId` or raised an actionable escalation/draft without explicit callback
        if (item.taskId) {
          const delivered = this.deps.tasks.deliverNote(item.taskId, noteBody, null);
          if (delivered) {
            resumedTaskId = delivered.id;
            summary = `Delivered response to Task #${delivered.number}.`;
          }
        } else if (
          (item.kind === "alert_escalation" || item.kind === "draft_review" || item.kind === "content_review") &&
          action !== "resolve" &&
          (item.recommendation || resp.editedBody)
        ) {
          const task = this.deps.tasks.create({
            title: `Handle: ${item.title.slice(0, 60)}`,
            prompt: [
              `The founder approved "${item.title}".`,
              item.recommendation ? `Recommended action: ${item.recommendation}` : "",
              noteBody,
            ]
              .filter(Boolean)
              .join("\n\n"),
            origin: "interactive",
          });
          spawnedTaskId = task.id;
          summary = `Handed "${item.title}" to your agent to execute.`;
        }
      }

      // Auto-close linked Living Mission if bound
      if (item.missionId && (action === "choose" || action === "approve" || action === "resolve")) {
        const resolveNote = choiceLabel
          ? `Founder chose "${choiceLabel}" via Needs Me.`
          : note || `Resolved via Needs Me ("${item.title}").`;
        const resolved = await this.deps.autonomy.resolveMission(item.missionId, resolveNote);
        if (resolved) resolvedMissionId = resolved.id;
      }

      // Auto-learn founder choices & remembered input defaults into v5 Memory!
      if (item.kind === "decision_choice" && choiceLabel) {
        learnedMemory = await this.saveLearningMemory(
          `Decision on "${item.title}": chose "${choiceLabel}"${note ? ` (${note})` : ""}.`,
          "decision",
          choiceLabel,
        );
      } else if (item.kind === "input_needed" && resp.rememberDefault && resp.answers && Object.keys(resp.answers).length > 0) {
        const pairs = Object.entries(resp.answers)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(", ");
        learnedMemory = await this.saveLearningMemory(
          `Saved founder default (${item.title}): ${pairs}`,
          "preference",
          pairs,
        );
      }
    }

    // Activity ledger event
    this.deps.store.appendEvent({
      origin: "autonomous",
      role: "system",
      content: `[Needs Me] ${summary}`,
      meta: {
        needsMeId: item.id,
        needsMeKind: item.kind,
        outcome,
        ...(resumedTaskId ? { resumedTaskId } : {}),
        ...(spawnedTaskId ? { spawnedTaskId } : {}),
        ...(resolvedMissionId ? { resolvedMissionId } : {}),
      },
    });
    this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
    this.deps.broker.publish({ type: "needs_me_changed", itemId });

    return {
      ok: true,
      outcome,
      summary,
      ...(resumedTaskId ? { resumedTaskId } : {}),
      ...(spawnedTaskId ? { spawnedTaskId } : {}),
      ...(toolResult ? { toolResult } : {}),
      ...(resolvedMissionId ? { resolvedMissionId } : {}),
      learnedMemory,
      item,
    };
  }

  /**
   * Transfers an open item from the "While You Were Away" Left Desk straight into active Chat
   * so the founder can inspect, revise, or discuss it inline in conversation.
   */
  moveToChat(itemId: string): { ok: boolean; error?: string; summary: string; eventId?: string; item?: NeedsMeItem } {
    const approval = this.deps.store.getApproval(itemId);
    if (approval) {
      if (approval.status !== "waiting") {
        return { ok: false, error: "Approval is no longer waiting", summary: "Approval already decided" };
      }
      const updated = this.deps.store.setApprovalSurface(itemId, "chat") ?? approval;
      const ev = this.deps.store.appendEvent({
        origin: "interactive",
        role: "approval",
        content: updated.summary,
        meta: {
          approvalId: updated.id,
          toolName: updated.toolName,
          actionKind: updated.actionKind,
          payloadHash: updated.payloadHash,
          reason: updated.reason ?? undefined,
          ...(updated.taskTitle ? { taskTitle: updated.taskTitle } : {}),
          movedFromAway: true,
        },
      });
      this.deps.broker.publish({ type: "approval_changed", approvalId: updated.id, status: updated.status });
      this.deps.broker.publish({ type: "needs_me_changed", itemId: updated.id });
      this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
      return {
        ok: true,
        summary: `Moved "${updated.summary}" into active chat.`,
        eventId: ev.id,
      };
    }

    const existing = this.deps.store.getNeedsMeItem(itemId);
    if (!existing) {
      return { ok: false, error: "Needs Me item not found", summary: "Needs Me item not found" };
    }
    const updated = this.deps.store.setNeedsMeSurface(itemId, "chat") ?? existing;
    const ev = this.deps.store.appendEvent({
      origin: "interactive",
      role: "needs_me",
      content: updated.title,
      meta: {
        needsMeId: updated.id,
        needsMeKind: updated.kind,
        title: updated.title,
        movedFromAway: true,
      },
    });
    this.deps.broker.publish({ type: "needs_me_changed", itemId: updated.id });
    this.deps.broker.publish({ type: "timeline_changed", latestSeq: this.deps.store.getLatestSeq() });
    return {
      ok: true,
      summary: `Moved "${updated.title}" into active chat.`,
      eventId: ev.id,
      item: updated,
    };
  }
}
