import type { RunnerHealth, RunnerId } from "@neev/core";
import type { CredentialStore } from "../credentials.ts";
import type { NeevStore } from "../store.ts";
import { AgyRunner } from "./agy.ts";
import { ClaudeRunner } from "./claude.ts";
import { CodexRunner } from "./codex.ts";
import { PiOpenRouterRunner } from "./pi-openrouter.ts";
import { ReplayRunner } from "./replay.ts";
import type { RunnerAdapter } from "./types.ts";

export class RunnerRegistry {
  private adapters = new Map<RunnerId, RunnerAdapter>();
  private store: NeevStore;
  private lastDoctor: RunnerHealth[] = [];

  constructor(store: NeevStore, creds: CredentialStore) {
    this.store = store;
    const list: RunnerAdapter[] = [
      new AgyRunner(),
      new CodexRunner(),
      new ClaudeRunner(),
      new PiOpenRouterRunner(creds),
      new ReplayRunner(),
    ];
    for (const adapter of list) {
      this.adapters.set(adapter.id, adapter);
    }
  }

  get(id: RunnerId): RunnerAdapter {
    const a = this.adapters.get(id);
    if (!a) throw new Error(`Unknown runner: ${id}`);
    return a;
  }

  get cachedDoctor(): RunnerHealth[] {
    return this.lastDoctor;
  }

  async runDoctor(): Promise<RunnerHealth[]> {
    const all = [...this.adapters.values()];
    const results = await Promise.all(
      all.map((adapter) => adapter.probe(this.store.getRunnerCooldown(adapter.id))),
    );
    this.lastDoctor = results;
    return results;
  }
}
