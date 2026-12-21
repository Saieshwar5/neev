/**
 * Google Gemini Decision Model Adapter (`gemini-decision-2`, Decisions API).
 *
 * Specialized non-generative decision model for closed-ended yes/no and multiple-choice
 * evaluations in a single forward pass with ZERO output token cost ($0 output).
 * Used in API Mode (and optionally in Subscription Mode when GEMINI_API_KEY is set) for:
 *   - Front Desk intent routing (answer vs new_task vs attach_to_open_task)
 *   - Turn intake & privacy gate (greeting, noise, preference, correction, secret)
 *   - Topic matching across shortlisted candidate topics
 *   - Memory lifecycle & contradiction scoring
 *
 * Gracefully returns `null` when GEMINI_API_KEY is absent, disabled, or unavailable
 * so Neev falls back seamlessly to pi-ai / CLI classification.
 */
import type { AgentTask, DecisionModelStatus, TopicChapter } from "@neev/core";
import type { CredentialStore } from "../credentials.ts";

export interface DecisionBoolQuestion {
  type: "bool";
  instructions: string;
}

export interface DecisionChoiceQuestion {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
}

export type DecisionQuestion = DecisionBoolQuestion | DecisionChoiceQuestion;

export interface DecisionAnswer {
  value: string | boolean;
  confidence: number;
  probabilities?: Record<string, number>;
}

export class GeminiDecisionClient {
  readonly model: string;
  private readonly creds: CredentialStore;
  private readonly isEnabledFn: () => boolean;
  private callsCount = 0;
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;
  private decisionsApiUnsupported = false;

  constructor(
    creds: CredentialStore,
    isEnabledFn: () => boolean = () => true,
    model = "gemini-decision-2",
  ) {
    this.creds = creds;
    this.isEnabledFn = isEnabledFn;
    this.model = model;
  }

  isReady(): boolean {
    return this.isEnabledFn() && Boolean(this.creds.getSecret("GEMINI_API_KEY"));
  }

  status(): DecisionModelStatus {
    return {
      model: this.model,
      configured: Boolean(this.creds.getSecret("GEMINI_API_KEY")),
      enabled: this.isEnabledFn(),
      outputCostUsd: 0,
      callsCount: this.callsCount,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
    };
  }

  /**
   * Evaluate a shared input against a map of typed closed-ended questions in 1 forward pass.
   * Uses Google's Decisions API (`models/gemini-decision-2:decide`) when available, and falls
   * back cleanly to Gemini Flash-Lite strict-schema JSON if the account doesn't yet have Decisions API preview access.
   */
  async decide(
    input: string,
    questions: Record<string, DecisionQuestion>,
    signal?: AbortSignal,
  ): Promise<Record<string, DecisionAnswer> | null> {
    if (!this.isReady()) return null;
    const apiKey = this.creds.getSecret("GEMINI_API_KEY");
    if (!apiKey) return null;

    const started = Date.now();
    this.callsCount += 1;

    try {
      if (!this.decisionsApiUnsupported) {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:decide?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: signal ?? AbortSignal.timeout(10_000),
            body: JSON.stringify({ input: input.slice(0, 12_000), questions }),
          },
        );

        if (res.ok) {
          const data = (await res.json()) as {
            answers?: Record<string, { value?: string | boolean; confidence?: number; probabilities?: Record<string, number> }>;
          };
          if (data?.answers && typeof data.answers === "object") {
            const out: Record<string, DecisionAnswer> = {};
            for (const [k, v] of Object.entries(data.answers)) {
              if (v && v.value !== undefined) {
                out[k] = {
                  value: v.value,
                  confidence: typeof v.confidence === "number" ? v.confidence : 0.9,
                  ...(v.probabilities ? { probabilities: v.probabilities } : {}),
                };
              }
            }
            this.lastLatencyMs = Date.now() - started;
            this.lastError = null;
            return out;
          }
        } else if (res.status === 404 || res.status === 400 || res.status === 403) {
          // Permanently memoize preview unavailability so subsequent turns skip the wasted 404 round-trip!
          this.decisionsApiUnsupported = true;
        }
      }

      // Transparent fallback to Gemini 2.5 Flash-Lite constrained JSON schema so API Mode works seamlessly!
      const fallback = await this.decideViaFlashLite(apiKey, input, questions, signal);
      this.lastLatencyMs = Date.now() - started;
      this.lastError = null;
      return fallback;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  private async decideViaFlashLite(
    apiKey: string,
    input: string,
    questions: Record<string, DecisionQuestion>,
    signal?: AbortSignal,
  ): Promise<Record<string, DecisionAnswer> | null> {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    const qLines: string[] = [];

    for (const [key, q] of Object.entries(questions)) {
      required.push(key);
      if (q.type === "bool") {
        properties[key] = { type: "BOOLEAN" };
        qLines.push(`- ${key} (boolean): ${q.instructions}`);
      } else {
        const opts = Object.keys(q.criteria);
        properties[key] = { type: "STRING", enum: opts };
        const desc = opts.map((o) => `${o} (${q.criteria[o]})`).join("; ");
        qLines.push(`- ${key} (choose one of [${opts.join(", ")}]): ${q.instructions}. Criteria: ${desc}`);
      }
    }

    const prompt = [
      "Evaluate the INPUT against every question below. Return strict JSON only.",
      "",
      "QUESTIONS:",
      ...qLines,
      "",
      "INPUT:",
      input.slice(0, 8_000),
    ].join("\n");

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: signal ?? AbortSignal.timeout(12_000),
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties,
              required,
            },
          },
        }),
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Gemini decision fallback HTTP ${res.status}: ${txt.slice(0, 160)}`);
    }
    const payload = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const parsed = JSON.parse(rawText) as Record<string, string | boolean>;
    const out: Record<string, DecisionAnswer> = {};
    for (const key of Object.keys(questions)) {
      if (parsed[key] !== undefined) {
        out[key] = { value: parsed[key]!, confidence: 0.88 };
      }
    }
    return out;
  }

  /** Fast Front Desk routing decision using gemini-decision-2. */
  async routeFrontDesk(
    userMessage: string,
    openTasks: AgentTask[],
    recentContext?: string,
    signal?: AbortSignal,
  ): Promise<{ kind: "answer" | "new_task" | "route_to_task"; taskNumber?: number; confidence: number } | null> {
    if (!this.isReady()) return null;

    const criteria: Record<string, string> = {
      answer:
        "Greeting, casual chat, quick opinion, short brainstorming back-and-forth, or concise 1-3 paragraph answer needing no tools and no visual diagrams/charts.",
      new_task:
        "Requires tools (shell, files, web browsing, email/calendar/GitHub, coding, 3D design, research, schedules/missions) OR asks for a deep explanation, technical/physics/engineering breakdown, multi-entity comparison, or market/data analysis that is far clearer as an interactive visual article (animated SVGs, flow diagrams, comparison charts, tables) than a long chat text wall.",
    };
    for (const t of openTasks.slice(0, 6)) {
      criteria[`task_${t.number}`] = `Follow-up, clarification, correction, or answer specifically for active work: "${t.title}" (${t.status}).`;
    }

    const inputText = recentContext
      ? `Recent conversation:\n${recentContext}\n\nLatest founder message: ${userMessage}`
      : `Founder message: ${userMessage}`;
    const answers = await this.decide(
      inputText,
      {
        route: {
          type: "choice",
          instructions: "Choose how the agent should handle this founder message.",
          criteria,
        },
      },
      signal,
    );
    const ans = answers?.route;
    if (!ans || typeof ans.value !== "string") return null;

    if (ans.value === "answer") return { kind: "answer", confidence: ans.confidence };
    if (ans.value === "new_task") return { kind: "new_task", confidence: ans.confidence };
    const m = /^task_(\d+)$/.exec(ans.value);
    if (m) {
      return { kind: "route_to_task", taskNumber: Number(m[1]), confidence: ans.confidence };
    }
    return null;
  }

  /** Match a conversation block to one of the shortlisted topics (or NEW_TOPIC / GENERAL). */
  async matchTopic(
    blockPreview: string,
    candidates: TopicChapter[],
    signal?: AbortSignal,
  ): Promise<{ action: "attach_existing" | "create_new" | "general"; topicId?: string; confidence: number } | null> {
    if (!this.isReady()) return null;

    const criteria: Record<string, string> = {
      general: "Pure greeting, small talk, or one-word acknowledgement with no substantive topic.",
      create_new: "Substantive new project, feature, or subject that does not fit any listed existing topic.",
    };
    for (const t of candidates.slice(0, 20)) {
      if (t.kind === "general") continue;
      criteria[t.id] = `${t.title}: ${t.summary || "ongoing conversation topic"}`;
    }

    const answers = await this.decide(
      blockPreview,
      {
        topic: {
          type: "choice",
          instructions: "Which topic should this conversation block be filed under?",
          criteria,
        },
      },
      signal,
    );
    const ans = answers?.topic;
    if (!ans || typeof ans.value !== "string") return null;
    if (ans.value === "general") return { action: "general", confidence: ans.confidence };
    if (ans.value === "create_new") return { action: "create_new", confidence: ans.confidence };
    return { action: "attach_existing", topicId: ans.value, confidence: ans.confidence };
  }
}
