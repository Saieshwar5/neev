/**
 * $0 MCP Delta Watcher Engine (v7).
 *
 * Most official remote MCP servers (Shopify, Stripe, Linear, Notion, Zendesk) expose read tools
 * rather than pushing real-time webhooks over MCP. `McpWatcherEngine` polls a configured read-only
 * MCP tool on a lightweight interval, diffs item IDs in SQLite at $0 LLM cost, and emits
 * normalized `LiveConnectorEvent`s into Neev's unified Trigger Bus ONLY for brand-new items!
 */
import type { LiveConnectorEvent, McpWatcherRule } from "@neev/core";
import type { NeevStore } from "../store.ts";
import { extractJsonPath } from "./webhooks.ts";

export interface McpToolCallResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface McpWatcherEngineDeps {
  store: NeevStore;
  invokeMcpTool: (serverId: string, toolName: string, args: Record<string, unknown>) => Promise<McpToolCallResult>;
  onEvent: (input: Omit<LiveConnectorEvent, "id" | "createdAt">) => LiveConnectorEvent;
  onChanged?: () => void;
}

export interface McpWatcherPollResult {
  ok: boolean;
  watcherId: string;
  scanned: number;
  emitted: LiveConnectorEvent[];
  seededBaseline?: boolean;
  error?: string;
}

function unwrapMcpPayload(raw: unknown): unknown {
  if (raw == null) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    // Unwrap standard MCP `content: [{ type: "text", text: "..." }]` envelope
    if (Array.isArray(rec.content)) {
      const textBlock = rec.content.find(
        (c) => c && typeof c === "object" && (c as Record<string, unknown>).type === "text" && typeof (c as Record<string, unknown>).text === "string",
      ) as { text?: string } | undefined;
      if (textBlock?.text) {
        try {
          return JSON.parse(textBlock.text);
        } catch {
          return textBlock.text;
        }
      }
    }
    if (rec.result !== undefined) return unwrapMcpPayload(rec.result);
  }
  return raw;
}

function extractItemsArray(data: unknown, itemsPath: string | null | undefined): Record<string, unknown>[] {
  const unwrapped = unwrapMcpPayload(data);
  let target: unknown = itemsPath ? extractJsonPath(unwrapped, itemsPath) : unwrapped;

  if (!Array.isArray(target) && target && typeof target === "object") {
    const rec = target as Record<string, unknown>;
    const candidateKey = [
      "items",
      "data",
      "results",
      "orders",
      "tickets",
      "issues",
      "messages",
      "reviews",
      "comments",
      "events",
      "records",
    ].find((k) => Array.isArray(rec[k]));
    if (candidateKey) {
      target = rec[candidateKey];
    } else {
      const anyArray = Object.values(rec).find((v) => Array.isArray(v));
      if (anyArray) target = anyArray;
    }
  }

  if (!Array.isArray(target)) return [];
  return target.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)));
}

function readField(item: Record<string, unknown>, path: string | null | undefined): string {
  if (!path) return "";
  const v = extractJsonPath(item, path);
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v).slice(0, 200);
}

export class McpWatcherEngine {
  private deps: McpWatcherEngineDeps;
  private pollingIds = new Set<string>();

  constructor(deps: McpWatcherEngineDeps) {
    this.deps = deps;
  }

  async pollWatcher(
    id: string,
    opts?: { force?: boolean; emitOnFirstPoll?: boolean },
  ): Promise<McpWatcherPollResult> {
    const watcher = this.deps.store.getMcpWatcherWithCursor(id);
    if (!watcher) {
      return { ok: false, watcherId: id, scanned: 0, emitted: [], error: `MCP watcher "${id}" not found.` };
    }
    if (this.pollingIds.has(id)) {
      return { ok: true, watcherId: id, scanned: 0, emitted: [] };
    }
    this.pollingIds.add(id);
    const now = Date.now();
    try {
      const res = await this.deps.invokeMcpTool(watcher.serverId, watcher.toolName, watcher.toolArgs ?? {});
      if (!res.ok) {
        const err = res.error ?? `MCP tool ${watcher.serverId}.${watcher.toolName} failed.`;
        this.deps.store.updateMcpWatcherCursor(id, { lastPolledAt: now, lastEmittedCount: 0, lastError: err });
        this.deps.onChanged?.();
        return { ok: false, watcherId: id, scanned: 0, emitted: [], error: err };
      }

      const items = extractItemsArray(res.data, watcher.itemsPath);
      const seen = new Set<string>(watcher.seenIds);
      const isFirstPoll = watcher.lastPolledAt === null && seen.size === 0;

      // Baseline seed on initial passive poll so old historical items don't flood triggers
      if (isFirstPoll && !opts?.emitOnFirstPoll) {
        const baselineIds: string[] = [];
        for (const item of items) {
          const itemId = readField(item, watcher.idField) || readField(item, "id") || readField(item, "key");
          if (itemId) baselineIds.push(itemId);
        }
        this.deps.store.updateMcpWatcherCursor(id, {
          seenIds: baselineIds,
          lastPolledAt: now,
          lastEmittedCount: 0,
          lastError: null,
        });
        this.deps.onChanged?.();
        return { ok: true, watcherId: id, scanned: items.length, emitted: [], seededBaseline: true };
      }

      const emitted: LiveConnectorEvent[] = [];
      const nextSeen = [...watcher.seenIds];

      for (const item of items) {
        const itemId =
          readField(item, watcher.idField) ||
          readField(item, "id") ||
          readField(item, "key") ||
          readField(item, "number");
        if (!itemId || seen.has(itemId)) continue;
        seen.add(itemId);
        nextSeen.push(itemId);

        if (emitted.length >= 10) continue; // Cap burst per poll while still recording seen IDs

        const title =
          readField(item, watcher.titleField) ||
          readField(item, "title") ||
          readField(item, "subject") ||
          readField(item, "name") ||
          `${watcher.name} #${itemId}`;
        const summary =
          readField(item, watcher.summaryField) ||
          readField(item, "summary") ||
          readField(item, "description") ||
          readField(item, "body") ||
          readField(item, "status") ||
          JSON.stringify(item).slice(0, 260);

        const ev = this.deps.onEvent({
          source: watcher.source,
          kind: watcher.eventKind,
          resourceUri: `mcp://${watcher.serverId}/${watcher.toolName}/${encodeURIComponent(itemId)}`,
          title: title.slice(0, 180),
          summary: summary.slice(0, 420),
          payload: {
            ...item,
            _mcpWatcherId: watcher.id,
            _mcpServerId: watcher.serverId,
            _mcpToolName: watcher.toolName,
            _itemId: itemId,
          },
        });
        emitted.push(ev);
      }

      this.deps.store.updateMcpWatcherCursor(id, {
        seenIds: nextSeen,
        lastPolledAt: now,
        lastEmittedCount: emitted.length,
        lastError: null,
      });
      this.deps.onChanged?.();
      return { ok: true, watcherId: id, scanned: items.length, emitted };
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      this.deps.store.updateMcpWatcherCursor(id, { lastPolledAt: now, lastEmittedCount: 0, lastError: err });
      this.deps.onChanged?.();
      return { ok: false, watcherId: id, scanned: 0, emitted: [], error: err };
    } finally {
      this.pollingIds.delete(id);
    }
  }

  async pollDueWatchers(now = Date.now()): Promise<McpWatcherPollResult[]> {
    const watchers: (McpWatcherRule & { seenIds: string[] })[] = this.deps.store.listMcpWatchersWithCursor();
    const results: McpWatcherPollResult[] = [];
    for (const w of watchers) {
      if (!w.enabled) continue;
      const intervalMs = Math.max(1, w.intervalMinutes) * 60_000;
      const due = w.lastPolledAt === null || now - w.lastPolledAt >= intervalMs;
      if (!due) continue;
      results.push(await this.pollWatcher(w.id));
    }
    return results;
  }
}
