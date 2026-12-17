import type {
  ActiveTurnState,
  AgentIdentity,
  DailySpendSummary,
  NeevConfig,
  NodeDescriptor,
  RunnerHealth,
  RunnerId,
  ServerNotice,
  ShellExecResult,
  TimelineEvent,
  TopicChapter,
} from "@neev/core";

export interface CredentialStatus {
  key: string;
  configured: boolean;
  hint: string | null;
  source: "vault" | "env" | "none";
}

export interface BootstrapPayload {
  version: string;
  safeMode: boolean;
  replayMode: boolean;
  neevHome: string;
  config: NeevConfig;
  identity: AgentIdentity;
  runners: RunnerHealth[];
  node: NodeDescriptor;
  browser: { running: boolean; tabs: unknown[] };
  spend: DailySpendSummary;
  credentials: CredentialStatus[];
  topics: TopicChapter[];
  chatEvents: TimelineEvent[];
  activityEvents: TimelineEvent[];
  activeTurn: ActiveTurnState | null;
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  bootstrap: () => req<BootstrapPayload>("/api/bootstrap"),
  events: (origin: "interactive" | "autonomous", topicId?: string | null) => {
    const qs = new URLSearchParams({ origin });
    if (topicId) qs.set("topicId", topicId);
    return req<{
      events: TimelineEvent[];
      topics: TopicChapter[];
      spend: DailySpendSummary;
      activeTurn: ActiveTurnState | null;
    }>(`/api/events?${qs.toString()}`);
  },
  search: (q: string) => req<{ results: TimelineEvent[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  sendChat: (payload: { text: string; runnerId: RunnerId; model: string; offRecord: boolean; origin?: "interactive" | "autonomous" }) =>
    req<{ ok: boolean; turnId: string }>("/api/chat", { method: "POST", body: JSON.stringify(payload) }),
  steerChat: (text: string) =>
    req<{ ok: boolean; steered: boolean }>("/api/chat/steer", { method: "POST", body: JSON.stringify({ text }) }),
  abortChat: () => req<{ ok: boolean }>("/api/chat/abort", { method: "POST" }),
  updateConfig: (patch: Partial<NeevConfig>) =>
    req<{ ok: boolean; config: NeevConfig }>("/api/config", { method: "PATCH", body: JSON.stringify(patch) }),
  updateIdentity: (identity: Partial<AgentIdentity>) =>
    req<{ ok: boolean; identity: AgentIdentity }>("/api/identity", { method: "PUT", body: JSON.stringify(identity) }),
  runDoctor: () => req<{ runners: RunnerHealth[]; node: NodeDescriptor }>("/api/doctor", { method: "POST" }),
  setCredential: (key: string, value: string) =>
    req<{ ok: boolean; credentials: CredentialStatus[] }>("/api/credentials", {
      method: "POST",
      body: JSON.stringify({ key, value }),
    }),
  setKillSwitch: (paused: boolean) =>
    req<{ ok: boolean; autonomousPaused: boolean }>("/api/kill-switch", {
      method: "POST",
      body: JSON.stringify({ paused }),
    }),
  clearOffRecord: () => req<{ ok: boolean; deleted: number }>("/api/off-record/clear", { method: "POST" }),
  testSandbox: (command: string) =>
    req<ShellExecResult>("/api/shell/test", { method: "POST", body: JSON.stringify({ command }) }),
};

export function subscribeStream(onNotice: (n: ServerNotice) => void): () => void {
  const es = new EventSource("/api/stream");
  es.onmessage = (ev) => {
    try {
      onNotice(JSON.parse(ev.data) as ServerNotice);
    } catch {
      // ignore malformed ping
    }
  };
  return () => es.close();
}
