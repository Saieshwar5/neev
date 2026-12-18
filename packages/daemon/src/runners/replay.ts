import type { RunnerHealth } from "@neev/core";
import type { RunnerAdapter, RunnerCallbacks, RunnerRunRequest, RunnerRunResult } from "./types.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ReplayRunner implements RunnerAdapter {
  readonly id = "replay" as const;
  readonly label = "Offline Replay Simulator";
  readonly billingKind = "local" as const;

  async probe(cooldownUntil: number | null): Promise<RunnerHealth> {
    return {
      id: this.id,
      label: this.label,
      billingKind: this.billingKind,
      installed: true,
      authenticated: true,
      binaryPath: "in-memory-replay",
      version: "deterministic-v1",
      latencyMs: 0,
      models: [{ id: "replay-deterministic", label: "Deterministic Offline Replay" }],
      cooldownUntil,
    };
  }

  async run(req: RunnerRunRequest, cb: RunnerCallbacks): Promise<RunnerRunResult> {
    const started = Date.now();
    const lastMsg = req.prompt.messages[req.prompt.messages.length - 1]?.content ?? "";

    if (lastMsg.includes("/simulate-rate-limit")) {
      const err = "HTTP 429: Simulated rate limit reached. Try switching runner.";
      cb.onRaw?.(JSON.stringify({ event: "error", message: err }));
      return {
        text: "",
        inputTokens: 40,
        outputTokens: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: err,
        rateLimited: true,
        error: err,
      };
    }

    if (lastMsg.includes("/simulate-loop")) {
      let out = "";
      for (let i = 0; i < 160; i++) {
        if (req.signal.aborted) break;
        const chunk = `Let me click on e${i} to open the supplier portal now. `;
        out += chunk;
        cb.onDelta(chunk);
        cb.onRaw?.(JSON.stringify({ event: "delta", i }));
        await sleep(5);
      }
      return {
        text: out.trim(),
        inputTokens: 120,
        outputTokens: Math.ceil(out.length / 4),
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "[replay] simulated runaway loop",
      };
    }

    const slow = /\/simulate-slow(?:\s+(\d+))?/.exec(lastMsg);
    if (slow) {
      // Long-running deterministic task: streams a tick every 20ms until done or aborted.
      const total = Math.min(Number(slow[1] ?? 400), 60_000);
      let out = "";
      const until = Date.now() + total;
      let i = 0;
      while (Date.now() < until && !req.signal.aborted) {
        const chunk = `step ${i++} `;
        out += chunk;
        cb.onDelta(chunk);
        await sleep(20);
      }
      const ask = /\/simulate-ask/.test(lastMsg) && !/Founder notes|Founder follow-up|\[Founder note\]/.test(req.prompt.cliPrompt);
      const tail = ask ? "\nNEEDS_INPUT: Which city should I focus on?" : `\nFinished slow work (${i} steps).`;
      if (!req.signal.aborted) {
        out += tail;
        cb.onDelta(tail);
      }
      return {
        text: out.trim(),
        inputTokens: 10,
        outputTokens: Math.ceil(out.length / 4),
        costUsd: 0,
        durationMs: Date.now() - started,
        rawCli: "[replay] simulated slow task",
      };
    }

    const chunks = [
      `[Replay · ${req.model || "deterministic"}] `,
      `Received your prompt ("${lastMsg.slice(0, 64)}"). `,
      `Context loaded with ${req.prompt.slices.length} slices `,
      `(${req.prompt.slices.reduce((a, b) => a + b.approxTokens, 0)} approx tokens). `,
      "Ready for next move.",
    ];

    let full = "";
    for (const c of chunks) {
      if (req.signal.aborted) break;
      full += c;
      cb.onDelta(c);
      cb.onRaw?.(JSON.stringify({ event: "replay_delta", text: c }));
      await sleep(30);
    }

    return {
      text: full.trim(),
      inputTokens: req.prompt.slices.reduce((a, b) => a + b.approxTokens, 0),
      outputTokens: Math.ceil(full.length / 4),
      costUsd: 0,
      durationMs: Date.now() - started,
      rawCli: chunks.map((c, idx) => JSON.stringify({ step: idx, text: c })).join("\n"),
    };
  }
}
