import type { RunnerHealth, RunnerId } from "@neev/core";
import type { AssembledPrompt } from "../context.ts";

export interface RunnerRunRequest {
  prompt: AssembledPrompt;
  model: string;
  cwd: string;
  signal: AbortSignal;
  env?: Record<string, string>;
}

export interface RunnerCallbacks {
  onDelta: (text: string) => void;
  onRaw?: (line: string) => void;
}

export interface RunnerRunResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  rawCli: string;
  rateLimited?: boolean;
  error?: string;
}

export interface RunnerAdapter {
  readonly id: RunnerId;
  readonly label: string;
  readonly billingKind: "subscription" | "api" | "local";
  probe(cooldownUntil: number | null): Promise<RunnerHealth>;
  run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult>;
}

const RATE_LIMIT_RE =
  /\b(429|rate[ -]?limit|quota exceeded|too many requests|usage limit|overloaded|capacity exhausted|try again in)\b/i;

export function looksRateLimited(text: string): boolean {
  return RATE_LIMIT_RE.test(text);
}
