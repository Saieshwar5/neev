/**
 * Full-Parity API-First Agent Session powered by `@earendil-works/pi-ai`.
 *
 * Gives API-only users (Gemini, Anthropic, OpenAI, or OpenRouter keys — zero CLI subscriptions)
 * the EXACT same capabilities as Subscription Mode:
 *   - Persistent warm multi-turn conversation in memory
 *   - Native streaming text deltas
 *   - Full multi-step agentic tool-calling loop wired to Neev's ToolRegistry (ActionGate + Undo!)
 *   - Exact token + prompt-cache + USD cost tracking with dailyApiSpendCapUsd guardrail
 */
import type { EventOrigin, NeevConfig, RunnerId, SessionTransport } from "@neev/core";
import {
  getModel,
  getModels,
  stream,
  type Api,
  type AssistantMessage,
  type Context,
  type ImageContent,
  type Message,
  type Model,
  type TextContent,
  type Tool,
} from "@earendil-works/pi-ai/compat";
import type { CredentialStore } from "../credentials.ts";
import type { NeevDrive } from "../files/drive.ts";
import type { NeevStore } from "../store.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { looksAuthExpired, looksRateLimited } from "../runners/types.ts";
import type { AgentSession, TurnCallbacks, TurnInput, TurnResult } from "./sessions.ts";

export type PiProviderKey = "google" | "anthropic" | "openai" | "openrouter";

export interface PiCatalogModel {
  /** Prefixed id, e.g. "google:gemini-2.5-flash" */
  id: string;
  label: string;
  provider: PiProviderKey;
  modelId: string;
  tier: "fast" | "balanced" | "deep";
}

const PROVIDER_SECRET_KEY: Record<PiProviderKey, string> = {
  google: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export const PI_CURATED_MODELS: PiCatalogModel[] = [
  { id: "google:gemini-2.5-flash", label: "Gemini 2.5 Flash (Google API · Fast)", provider: "google", modelId: "gemini-2.5-flash", tier: "fast" },
  { id: "google:gemini-2.5-pro", label: "Gemini 2.5 Pro (Google API · Deep)", provider: "google", modelId: "gemini-2.5-pro", tier: "deep" },
  { id: "anthropic:claude-haiku-4-5", label: "Claude Haiku 4.5 (Anthropic API · Fast)", provider: "anthropic", modelId: "claude-haiku-4-5", tier: "fast" },
  { id: "anthropic:claude-sonnet-4-5", label: "Claude Sonnet 4.5 (Anthropic API · Balanced)", provider: "anthropic", modelId: "claude-sonnet-4-5", tier: "balanced" },
  { id: "openai:gpt-4.1-mini", label: "GPT-4.1 Mini (OpenAI API · Fast)", provider: "openai", modelId: "gpt-4.1-mini", tier: "fast" },
  { id: "openai:gpt-4.1", label: "GPT-4.1 (OpenAI API · Balanced)", provider: "openai", modelId: "gpt-4.1", tier: "balanced" },
  { id: "openrouter:google/gemini-2.5-flash", label: "Gemini 2.5 Flash (OpenRouter · Fast)", provider: "openrouter", modelId: "google/gemini-2.5-flash", tier: "fast" },
  { id: "openrouter:anthropic/claude-sonnet-4", label: "Claude Sonnet 4 (OpenRouter · Balanced)", provider: "openrouter", modelId: "anthropic/claude-sonnet-4", tier: "balanced" },
  { id: "openrouter:openai/gpt-4.1", label: "GPT-4.1 (OpenRouter · Balanced)", provider: "openrouter", modelId: "openai/gpt-4.1", tier: "balanced" },
];

export function listConfiguredPiModels(creds: CredentialStore): PiCatalogModel[] {
  const configured = PI_CURATED_MODELS.filter((m) => Boolean(creds.getSecret(PROVIDER_SECRET_KEY[m.provider])));
  return configured.length > 0 ? configured : PI_CURATED_MODELS;
}

export function hasAnyPiApiKey(creds: CredentialStore): boolean {
  return (Object.values(PROVIDER_SECRET_KEY) as string[]).some((k) => Boolean(creds.getSecret(k)));
}

export function pickFastPiModelId(creds: CredentialStore): string {
  const configured = listConfiguredPiModels(creds);
  return (configured.find((m) => m.tier === "fast") ?? configured[0]!).id;
}

export function resolvePiModelAndKey(
  spec: string,
  creds: CredentialStore,
): { model: Model<Api>; apiKey: string; provider: PiProviderKey; displayId: string } | null {
  const tryOrder: { provider: PiProviderKey; modelId: string }[] = [];

  if (spec && spec.includes(":")) {
    const [p, ...rest] = spec.split(":");
    const prov = p as PiProviderKey;
    if (prov in PROVIDER_SECRET_KEY) {
      tryOrder.push({ provider: prov, modelId: rest.join(":") });
    }
  } else if (spec) {
    // Bare model ID (e.g. "google/gemini-2.5-flash" on OpenRouter or "gemini-2.5-flash" on Google)
    if (spec.includes("/")) {
      tryOrder.push({ provider: "openrouter", modelId: spec });
    } else if (spec.startsWith("gemini")) {
      tryOrder.push({ provider: "google", modelId: spec });
    } else if (spec.startsWith("claude")) {
      tryOrder.push({ provider: "anthropic", modelId: spec });
    } else if (spec.startsWith("gpt") || spec.startsWith("o3") || spec.startsWith("o4")) {
      tryOrder.push({ provider: "openai", modelId: spec });
    }
  }

  // Fallback to any configured curated model
  for (const cm of PI_CURATED_MODELS) {
    tryOrder.push({ provider: cm.provider, modelId: cm.modelId });
  }

  for (const cand of tryOrder) {
    const apiKey = creds.getSecret(PROVIDER_SECRET_KEY[cand.provider]);
    if (!apiKey) continue;
    try {
      const m = (getModel as (p: string, id: string) => Model<Api> | undefined)(cand.provider, cand.modelId);
      if (m) {
        return { model: m, apiKey, provider: cand.provider, displayId: `${cand.provider}:${cand.modelId}` };
      }
      // Match first available model in that provider if exact ID isn't in static catalog
      const all = (getModels as (p: string) => Model<Api>[])(cand.provider);
      const found = all.find((x) => x.id === cand.modelId) ?? all[0];
      if (found) {
        return { model: found, apiKey, provider: cand.provider, displayId: `${cand.provider}:${found.id}` };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export interface PiSessionDeps {
  creds: CredentialStore;
  tools: ToolRegistry;
  store: NeevStore;
  drive?: NeevDrive;
  getConfig: () => NeevConfig;
  origin: EventOrigin;
  model: string;
  noTools?: boolean;
}

const ATTACHED_FILES_RE = /\[Attached Files:\s*([^\]]+)\]/gi;
const VISION_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * Inspect a user message for `[Attached Files: workspace/inbox/photo.png, ...]` references.
 * Any raster images found inside Neev Drive (passing secret-file guard & size cap) are attached
 * natively as `ImageContent` blocks so Gemini/Claude/GPT in API Mode can truly SEE dropped screenshots!
 */
export function buildMultimodalUserContent(
  text: string,
  drive?: NeevDrive,
): string | (TextContent | ImageContent)[] {
  if (!drive) return text;
  const images: ImageContent[] = [];
  const seen = new Set<string>();

  for (const m of text.matchAll(ATTACHED_FILES_RE)) {
    const list = (m[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const ref of list) {
      if (images.length >= 4 || seen.has(ref)) continue;
      seen.add(ref);
      try {
        const resolved = drive.resolveAnyPath(ref, undefined, false);
        const { buffer, mime } = drive.readFileBuffer(resolved.rootId, resolved.rel);
        if (!VISION_IMAGE_MIME.has(mime) || buffer.byteLength === 0 || buffer.byteLength > MAX_INLINE_IMAGE_BYTES) {
          continue;
        }
        images.push({
          type: "image",
          data: buffer.toString("base64"),
          mimeType: mime,
        });
      } catch {
        // Non-image or missing/blocked file — keep text reference only
      }
    }
  }

  if (images.length === 0) return text;
  return [{ type: "text", text }, ...images];
}

const MAX_TOOL_STEPS = 16;

export class PiAgentSession implements AgentSession {
  readonly providerId: RunnerId = "pi";
  readonly transport: SessionTransport = "pi-api";
  sessionId: string | null = `pi_${Date.now()}`;
  turns = 0;
  busy = false;

  private readonly deps: PiSessionDeps;
  private alive = true;
  private systemPrompt = "";
  private history: Message[] = [];

  constructor(deps: PiSessionDeps) {
    this.deps = deps;
  }

  isAlive(): boolean {
    return this.alive;
  }

  close(): void {
    this.alive = false;
    this.history = [];
  }

  private static readonly LEGACY_SKIP_PI_TOOLS = new Set([
    "file_list",
    "file_read",
    "file_write",
    "file_delete",
    "task_list",
    "task_create",
    "task_update",
    "outbound_send",
    "browser_open_url",
    "browser_read_page",
    "browser_click",
    "browser_type",
    "home_panel_create",
    "home_panel_update",
    "home_panel_remove",
  ]);

  private buildPiTools(): Tool[] {
    if (this.deps.noTools) return [];
    return this.deps.tools
      .listDefinitions()
      .filter((t) => !PiAgentSession.LEGACY_SKIP_PI_TOOLS.has(t.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        parameters: (t.jsonSchema ?? { type: "object", properties: {} }) as Tool["parameters"],
      }));
  }

  async send(input: TurnInput, cb: TurnCallbacks): Promise<TurnResult> {
    const started = Date.now();
    const cfg = this.deps.getConfig();

    // Enforce daily API spend cap before spending tokens
    const spend = this.deps.store.getDailySpend(cfg.dailyApiSpendCapUsd);
    if (cfg.dailyApiSpendCapUsd > 0 && spend.apiSpendUsd >= cfg.dailyApiSpendCapUsd) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "",
        error: `Daily API spend cap ($${cfg.dailyApiSpendCapUsd.toFixed(2)}) reached ($${spend.apiSpendUsd.toFixed(3)} used today). Raise the cap in tony → Brain or switch to a subscription CLI.`,
      };
    }

    const resolved = resolvePiModelAndKey(input.model || this.deps.model, this.deps.creds);
    if (!resolved) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "",
        error: "No API key configured for pi-dev. Add GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENROUTER_API_KEY in tony → Brain.",
      };
    }

    const hadPriorHistory = this.turns > 0 && Boolean(this.systemPrompt);
    const historyLenBefore = this.history.length;
    if (!hadPriorHistory) {
      const assembled = input.buildFullPrompt();
      this.systemPrompt = assembled.systemPrefix;
      const dyn = assembled.dynamicContext?.trim() ?? "";
      this.history = assembled.messages.map((m, idx) => {
        const isLast = idx === assembled.messages.length - 1;
        const content = isLast && m.role === "user" && dyn ? `${dyn}\n\n${m.content}` : m.content;
        return m.role === "user"
          ? {
              role: "user",
              content: isLast ? buildMultimodalUserContent(content, this.deps.drive) : content,
              timestamp: Date.now(),
            }
          : ({
              role: "assistant",
              content: [{ type: "text", text: content }],
              api: resolved.model.api,
              provider: resolved.model.provider,
              model: resolved.model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "stop",
              timestamp: Date.now(),
            } as AssistantMessage);
      });
    } else {
      this.history.push({
        role: "user",
        content: buildMultimodalUserContent(input.text, this.deps.drive),
        timestamp: Date.now(),
      });
    }

    const rollbackPendingUserTurn = () => {
      if (hadPriorHistory) {
        this.history.length = historyLenBefore;
      } else {
        this.history = [];
        this.systemPrompt = "";
      }
    };

    const piTools = this.buildPiTools();
    let totalIn = 0;
    let totalOut = 0;
    let totalCost = 0;
    let finalText = "";
    let firstTokenFired = false;

    this.busy = true;
    let assistantCommitted = false;
    try {
      for (let step = 0; step < (this.deps.noTools ? 1 : MAX_TOOL_STEPS); step++) {
        if (input.signal.aborted) {
          if (!assistantCommitted) rollbackPendingUserTurn();
          return {
            text: finalText,
            inputTokens: totalIn,
            outputTokens: totalOut,
            costUsd: totalCost,
            durationMs: Date.now() - started,
            rawCli: "",
            cancelled: true,
          };
        }

        const ctx: Context = {
          systemPrompt: this.systemPrompt,
          messages: this.history,
          ...(piTools.length > 0 ? { tools: piTools } : {}),
        };

        const eventStream = stream(resolved.model, ctx, {
          apiKey: resolved.apiKey,
          signal: input.signal,
        });

        let stepText = "";
        for await (const ev of eventStream) {
          if (ev.type === "text_delta" && ev.delta) {
            if (!firstTokenFired) {
              firstTokenFired = true;
              cb.onFirstToken?.(Date.now() - started);
            }
            stepText += ev.delta;
            cb.onDelta(ev.delta);
          }
        }

        const msg = await eventStream.result();
        totalIn += msg.usage?.input ?? 0;
        totalOut += msg.usage?.output ?? 0;
        totalCost += msg.usage?.cost?.total ?? 0;

        if (msg.stopReason === "error") {
          const errMsg = msg.errorMessage || "pi-ai API error";
          if (!assistantCommitted) rollbackPendingUserTurn();
          return {
            text: finalText || stepText,
            inputTokens: totalIn,
            outputTokens: totalOut,
            costUsd: totalCost,
            durationMs: Date.now() - started,
            rawCli: errMsg,
            rateLimited: looksRateLimited(errMsg),
            authExpired: looksAuthExpired(errMsg),
            error: errMsg,
          };
        }

        if (input.signal.aborted && !assistantCommitted) {
          rollbackPendingUserTurn();
          return {
            text: finalText || stepText,
            inputTokens: totalIn,
            outputTokens: totalOut,
            costUsd: totalCost,
            durationMs: Date.now() - started,
            rawCli: "",
            cancelled: true,
          };
        }

        this.history.push(msg);
        assistantCommitted = true;
        if (stepText) finalText += (finalText ? "\n" : "") + stepText;

        const toolCalls = msg.content.filter((b) => b.type === "toolCall");
        if (toolCalls.length === 0 || this.deps.noTools) {
          break;
        }

        // Execute every requested Neev tool through ToolRegistry (ActionGate + Undo + redaction!)
        for (const call of toolCalls) {
          if (call.type !== "toolCall") continue;
          const toolName = call.name;
          const args = (call.arguments ?? {}) as Record<string, unknown>;
          try {
            const res = await this.deps.tools.invoke(toolName, args, {
              origin: this.deps.origin === "interactive" ? "interactive" : "autonomous",
              waitForApproval: true,
            });
            const rawData = res.data as Record<string, unknown> | undefined;
            const embeddedImg =
              rawData && typeof rawData === "object" && rawData._neevImage && typeof rawData._neevImage === "object"
                ? (rawData._neevImage as { data?: string; mimeType?: string })
                : null;
            const cleanData = embeddedImg && rawData
              ? Object.fromEntries(Object.entries(rawData).filter(([k]) => k !== "_neevImage"))
              : res.data;
            const resultText = res.summary
              ? `${res.summary}\n${cleanData !== undefined ? JSON.stringify(cleanData).slice(0, 6000) : ""}`
              : JSON.stringify(cleanData ?? { ok: res.ok }).slice(0, 6000);
            const toolContent: (TextContent | ImageContent)[] = [{ type: "text", text: resultText }];
            if (embeddedImg?.data && embeddedImg?.mimeType) {
              toolContent.push({ type: "image", data: embeddedImg.data, mimeType: embeddedImg.mimeType });
            }
            this.history.push({
              role: "toolResult",
              toolCallId: call.id,
              toolName,
              content: toolContent,
              isError: !res.ok,
              timestamp: Date.now(),
            });
          } catch (err) {
            this.history.push({
              role: "toolResult",
              toolCallId: call.id,
              toolName,
              content: [{ type: "text", text: `Tool error: ${err instanceof Error ? err.message : String(err)}` }],
              isError: true,
              timestamp: Date.now(),
            });
          }
        }
      }

      this.turns += 1;
      return {
        text: finalText.trim(),
        inputTokens: totalIn,
        outputTokens: totalOut,
        costUsd: totalCost,
        durationMs: Date.now() - started,
        rawCli: "",
      };
    } catch (err) {
      if (!assistantCommitted) rollbackPendingUserTurn();
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        text: finalText.trim(),
        inputTokens: totalIn,
        outputTokens: totalOut,
        costUsd: totalCost,
        durationMs: Date.now() - started,
        rawCli: errMsg,
        cancelled: input.signal.aborted,
        rateLimited: looksRateLimited(errMsg),
        authExpired: looksAuthExpired(errMsg),
        error: errMsg,
      };
    } finally {
      this.busy = false;
    }
  }
}
