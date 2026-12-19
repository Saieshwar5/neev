import type { RunnerHealth } from "@neev/core";
import { stream, type Context } from "@earendil-works/pi-ai/compat";
import type { CredentialStore } from "../credentials.ts";
import { hasAnyPiApiKey, listConfiguredPiModels, resolvePiModelAndKey } from "../engine/pi-session.ts";
import { looksAuthExpired, looksRateLimited, type RunnerAdapter, type RunnerCallbacks, type RunnerRunRequest, type RunnerRunResult } from "./types.ts";

/**
 * Unified API-First Runner powered by `@earendil-works/pi-ai`.
 * Supports direct Google Gemini, Anthropic, OpenAI, and OpenRouter API keys.
 * (Full multi-step tool-calling loop runs via `PiAgentSession` inside `SessionManager`.)
 */
export class PiOpenRouterRunner implements RunnerAdapter {
  readonly id = "pi" as const;
  readonly label = "pi-dev API (Gemini / Anthropic / OpenAI / OpenRouter)";
  readonly billingKind = "api" as const;
  private creds: CredentialStore;

  constructor(creds: CredentialStore) {
    this.creds = creds;
  }

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    const authed = hasAnyPiApiKey(this.creds);
    const models = listConfiguredPiModels(this.creds).map((m) => ({ id: m.id, label: m.label }));
    return {
      id: this.id,
      label: this.label,
      billingKind: this.billingKind,
      installed: true,
      authenticated: authed,
      binaryPath: "pi-ai-api",
      version: "pi-ai-0.87",
      latencyMs: 1,
      models,
      cooldownUntil,
      ...(authed ? {} : { error: "Add GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENROUTER_API_KEY in tony → Brain" }),
    };
  }

  async run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult> {
    const started = Date.now();
    const resolved = resolvePiModelAndKey(req.model, this.creds);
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

    let fullText = "";
    try {
      const dyn = req.prompt.dynamicContext?.trim() ?? "";
      const ctx: Context = {
        systemPrompt: req.prompt.systemPrefix,
        messages: req.prompt.messages.map((m, idx) => {
          const isLast = idx === req.prompt.messages.length - 1;
          const content = isLast && m.role === "user" && dyn ? `${dyn}\n\n${m.content}` : m.content;
          return m.role === "user"
            ? { role: "user", content, timestamp: Date.now() }
            : {
                role: "assistant",
                content: [{ type: "text", text: content }],
                api: resolved.model.api,
                provider: resolved.model.provider,
                model: resolved.model.id,
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: "stop",
                timestamp: Date.now(),
              };
        }),
      };

      const eventStream = stream(resolved.model, ctx, {
        apiKey: resolved.apiKey,
        signal: req.signal,
      });

      for await (const ev of eventStream) {
        if (ev.type === "text_delta" && ev.delta) {
          fullText += ev.delta;
          cb.onDelta(ev.delta);
        }
      }

      const msg = await eventStream.result();
      if (msg.stopReason === "error") {
        const errMsg = msg.errorMessage || "pi-ai API error";
        return {
          text: fullText.trim(),
          inputTokens: msg.usage?.input ?? 0,
          outputTokens: msg.usage?.output ?? 0,
          costUsd: msg.usage?.cost?.total ?? 0,
          durationMs: Date.now() - started,
          rawCli: errMsg,
          rateLimited: looksRateLimited(errMsg),
          authExpired: looksAuthExpired(errMsg),
          error: errMsg,
        };
      }

      return {
        text: fullText.trim(),
        inputTokens: msg.usage?.input ?? 0,
        outputTokens: msg.usage?.output ?? 0,
        costUsd: msg.usage?.cost?.total ?? 0,
        durationMs: Date.now() - started,
        rawCli: "",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        text: fullText.trim(),
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: msg,
        rateLimited: looksRateLimited(msg),
        authExpired: looksAuthExpired(msg),
        error: msg,
      };
    }
  }
}
