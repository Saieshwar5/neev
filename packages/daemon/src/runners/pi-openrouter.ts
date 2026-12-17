import type { RunnerHealth } from "@neev/core";
import type { CredentialStore } from "../credentials.ts";
import { looksRateLimited, type RunnerAdapter, type RunnerCallbacks, type RunnerRunRequest, type RunnerRunResult } from "./types.ts";

const PI_MODELS = [
  { id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash (OpenRouter · Fast)" },
  { id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4 (OpenRouter · Balanced)" },
  { id: "openai/gpt-4.1", label: "GPT-4.1 (OpenRouter · Balanced)" },
  { id: "anthropic/claude-opus-4", label: "Claude Opus 4 (OpenRouter · Deep)" },
];

export class PiOpenRouterRunner implements RunnerAdapter {
  readonly id = "pi" as const;
  readonly label = "pi / OpenRouter API";
  readonly billingKind = "api" as const;
  private creds: CredentialStore;

  constructor(creds: CredentialStore) {
    this.creds = creds;
  }

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    const key = this.creds.getSecret("OPENROUTER_API_KEY");
    return {
      id: this.id,
      label: this.label,
      billingKind: this.billingKind,
      installed: true,
      authenticated: Boolean(key),
      binaryPath: "openrouter-api",
      version: "pi-openrouter-sse",
      latencyMs: 1,
      models: PI_MODELS,
      cooldownUntil,
      ...(key ? {} : { error: "Add OPENROUTER_API_KEY in Left Shutter → Runners & Doctor" }),
    };
  }

  async run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult> {
    const started = Date.now();
    const apiKey = this.creds.getSecret("OPENROUTER_API_KEY");
    if (!apiKey) {
      return {
        text: "",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "",
        error: "OPENROUTER_API_KEY is not configured. Add it inside Left Top Shutter → Credentials.",
      };
    }

    const model = req.model || PI_MODELS[0]!.id;
    const rawLines: string[] = [];
    let fullText = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;

    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: req.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://127.0.0.1:4747",
          "X-Title": "Neev Personal Company OS",
        },
        body: JSON.stringify({
          model,
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            { role: "system", content: req.prompt.systemPrefix },
            ...req.prompt.messages,
          ],
        }),
      });

      if (!res.ok || !res.body) {
        const bodyText = await res.text().catch(() => "");
        const errMsg = `OpenRouter HTTP ${res.status}: ${bodyText.slice(0, 240)}`;
        return {
          text: "",
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          durationMs: Date.now() - started,
          rawCli: errMsg,
          rateLimited: res.status === 429 || looksRateLimited(errMsg),
          error: errMsg,
        };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          const payload = t.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          rawLines.push(payload);
          cb.onRaw?.(payload);
          try {
            const parsed = JSON.parse(payload) as {
              choices?: { delta?: { content?: string } }[];
              usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
            };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              fullText += delta;
              cb.onDelta(delta);
            }
            if (parsed.usage) {
              if (typeof parsed.usage.prompt_tokens === "number") inputTokens = parsed.usage.prompt_tokens;
              if (typeof parsed.usage.completion_tokens === "number") outputTokens = parsed.usage.completion_tokens;
              if (typeof parsed.usage.cost === "number") costUsd = parsed.usage.cost;
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }

      // Fallback rough cost estimate if OpenRouter omits usage.cost
      if (costUsd === 0 && (inputTokens > 0 || outputTokens > 0)) {
        costUsd = Number(((inputTokens * 0.0000003) + (outputTokens * 0.0000012)).toFixed(6));
      }

      return {
        text: fullText.trim(),
        inputTokens,
        outputTokens,
        costUsd,
        durationMs: Date.now() - started,
        rawCli: rawLines.join("\n"),
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        text: fullText.trim(),
        inputTokens,
        outputTokens,
        costUsd,
        durationMs: Date.now() - started,
        rawCli: rawLines.join("\n"),
        rateLimited: looksRateLimited(msg),
        error: msg,
      };
    }
  }
}
