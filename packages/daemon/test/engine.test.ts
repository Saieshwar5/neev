import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";
import { FRONT_DESK_PROTOCOL, RouteHeaderParser, parseExplicitRoute } from "../src/engine/front-desk.ts";
import { TASK_WORKER_PROTOCOL, extractProgressLine, stripProgressMarkers } from "../src/engine/task-engine.ts";
import { detectHighlights, renderArticleDocument } from "../src/articles.ts";
import { naturalLanguageToCron } from "../src/engine/nl-cron.ts";
import { NeevStore } from "../src/store.ts";
import type { AgentTask, ServerNotice } from "@neev/core";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function j(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, init);
  return res.json();
}
const post = (url: string, body: unknown = {}) =>
  j(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 6000, step = 25): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error("waitFor timed out");
    await sleep(step);
  }
}

describe("Async Agent Engine — pure helpers", () => {
  it("parses streaming ROUTE headers and falls back to answer", () => {
    const tasks: Record<string, AgentTask> = { "4": { id: "task_x", number: 4, title: "Roles" } as AgentTask };
    const find = (ref: string) => tasks[ref.replace("#", "")] ?? null;

    let p = new RouteHeaderParser(find);
    assert.equal(p.feed("ROUTE: new_"), "");
    assert.equal(p.feed("task | Find AI roles\nOn it"), "On it");
    assert.equal(p.decision?.kind, "new_task");
    assert.equal(p.decision?.title, "Find AI roles");

    p = new RouteHeaderParser(find);
    assert.equal(p.feed("ROUTE: task 4 | adds remote preference\nPassed on."), "Passed on.");
    assert.equal(p.decision?.kind, "route_to_task");
    assert.equal(p.decision?.taskId, "task_x");

    p = new RouteHeaderParser(find);
    assert.equal(p.feed("Hello there, it's sunny"), "Hello there, it's sunny");
    assert.equal(p.decision?.kind, "answer");
    assert.equal(p.decision?.via, "fallback");

    p = new RouteHeaderParser(find);
    p.feed("**ROUTE: answer**\n");
    assert.equal(p.feed("Tomorrow you have 2 meetings."), "Tomorrow you have 2 meetings.");
    assert.equal(p.decision?.kind, "answer");

    // unknown task number → new task (never drop the message)
    p = new RouteHeaderParser(find);
    p.feed("ROUTE: task 99\nok");
    assert.equal(p.decision?.kind, "new_task");

    assert.equal(parseExplicitRoute("/task research competitors", find)?.decision.kind, "new_task");
    assert.equal(parseExplicitRoute("#4 also remote-friendly", find)?.decision.taskId, "task_x");
    assert.equal(parseExplicitRoute("#4 also remote-friendly", find)?.body, "also remote-friendly");
    assert.equal(parseExplicitRoute("what's up", find), null);
  });

  it("supports visual-first article routing, protocol rules, and animated/interactive article helpers", () => {
    const p = new RouteHeaderParser(() => null);
    assert.equal(p.feed("ROUTE: new_task | Rail Freight Comparison [visual_article]\nBuilding a visual breakdown!"), "Building a visual breakdown!");
    assert.equal(p.decision?.kind, "new_task");
    assert.equal(p.decision?.title, "Rail Freight Comparison");
    assert.match(p.decision?.reason ?? "", /visual article/i);

    assert.match(FRONT_DESK_PROTOCOL, /animated SVGs/i);
    assert.match(TASK_WORKER_PROTOCOL, /write_article/);
    assert.match(TASK_WORKER_PROTOCOL, /Automatically publish a rich visual article via `write_article`/i);

    const sampleHtml = `
      <div class="diagram-box"><svg><path class="anim-flow" d="M0 0 L10 10"/></svg></div>
      <div class="bar-chart"><div class="bar-row"><span class="bar-label">India</span><div class="bar-track"><div class="bar-fill" style="width:60%"></div></div><span class="bar-val">60%</span></div></div>
      <div class="neev-tabs"><div class="neev-tab-bar"><button class="neev-tab-btn active" data-tab="a">A</button></div><div class="neev-tab-panel active" data-tab-panel="a">Panel A</div></div>
    `;
    const highlights = detectHighlights(sampleHtml);
    assert.match(highlights, /1 diagram/);
    assert.match(highlights, /charts/);
    assert.match(highlights, /animated/);
    assert.match(highlights, /interactive/);

    const doc = renderArticleDocument(
      {
        id: "art_test",
        title: "Double-Decker Rail Freight",
        subtitle: "India vs China vs USA",
        category: "Engineering",
        summary: "Test",
        highlights,
        readMinutes: 3,
        filePath: "/tmp/art_test.html",
        coverSvg: null,
        messageEventId: null,
        taskId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      sampleHtml,
    );
    assert.match(doc, /@keyframes neevDashFlow/);
    assert.match(doc, /\.compare-grid/);
    assert.match(doc, /\.bar-chart/);
    assert.match(doc, /document\.querySelectorAll\('\.neev-tabs'\)/);
  });

  it("converts natural-language schedules to cron", () => {
    assert.equal(naturalLanguageToCron("every day at 9am")?.cronExpr, "0 9 * * *");
    assert.equal(naturalLanguageToCron("weekdays at 8:30")?.cronExpr, "30 8 * * 1-5");
    assert.equal(naturalLanguageToCron("every monday and thursday at 6pm")?.cronExpr, "0 18 * * 1,4");
    assert.equal(naturalLanguageToCron("every 15 minutes")?.cronExpr, "*/15 * * * *");
    assert.equal(naturalLanguageToCron("every 2 hours")?.cronExpr, "0 */2 * * *");
    assert.equal(naturalLanguageToCron("every morning")?.cronExpr, "0 9 * * *");
    assert.equal(naturalLanguageToCron("on the 1st of every month at 10")?.cronExpr, "0 10 1 * *");
    assert.equal(naturalLanguageToCron("weekends at 11am")?.cronExpr, "0 11 * * 0,6");
    assert.equal(naturalLanguageToCron("banana"), null);
  });

  it("extracts and strips raw [progress N%] lines cleanly while keeping final summary prose", () => {
    assert.deepEqual(extractProgressLine("[progress 35%] Submitted 3 roles 🚀"), {
      pct: 35,
      note: "Submitted 3 roles 🚀",
    });
    assert.deepEqual(extractProgressLine("[progress 25%]"), { pct: 25, note: "" });
    assert.equal(extractProgressLine("Normal reply text"), null);

    const raw = [
      "[progress 25%]",
      "[progress 35%] Submitted Testsigma, Flam & RhythmX AI.",
      "[progress 100%] Done — all 8 applications submitted! 🚀",
      "",
      "Here is the summary.",
    ].join("\n");
    const cleaned = stripProgressMarkers(raw);
    assert.doesNotMatch(cleaned, /\[progress/i);
    assert.doesNotMatch(cleaned, /Submitted Testsigma/);
    assert.match(cleaned, /Done — all 8 applications submitted! 🚀/);
    assert.match(cleaned, /Here is the summary\./);
  });
});

describe("Async Agent Engine — daemon E2E (replay runner)", () => {
  const home = mkdtempSync(join(tmpdir(), "neev-engine-test-"));
  let daemon: NeevDaemon;
  let url = "";
  const notices: ServerNotice[] = [];

  before(async () => {
    daemon = new NeevDaemon({ neevHome: home, replayMode: true });
    daemon.broker.onNotice((n) => notices.push(n));
    url = (await daemon.start({ port: 0 })).url;
  });

  after(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  const tasks = async (): Promise<AgentTask[]> => (await j(`${url}/api/agent-tasks`)).tasks;

  it("runs at most 3 tasks in parallel and queues the rest", async () => {
    for (let i = 1; i <= 5; i++) {
      const r = await post(`${url}/api/chat`, { text: `/task Job ${i} /simulate-slow 600` });
      assert.equal(r.ok, true);
    }
    const snapshot = await waitFor(async () => {
      const t = await tasks();
      return t.length === 5 && t.filter((x) => x.status === "running").length === 3 ? t : null;
    });
    assert.equal(snapshot.filter((t) => t.status === "queued").length, 2);
    const engine = await j(`${url}/api/engine`);
    assert.equal(engine.maxParallel, 3);
    assert.equal(engine.running, 3);

    // Chat never blocks: a direct question is answered while 3 tasks run.
    const chat = await post(`${url}/api/chat`, { text: "quick hello while busy" });
    assert.equal(chat.ok, true);
    await waitFor(async () => {
      const ev = await j(`${url}/api/events?origin=interactive&limit=200`);
      return ev.events.some((e: { role: string; meta?: { frontDesk?: boolean }; content: string }) => e.role === "assistant" && e.meta?.frontDesk && e.content.includes("quick hello"));
    });

    const done = await waitFor(async () => {
      const t = await tasks();
      return t.every((x) => x.status === "done") ? t : null;
    }, 10_000);
    assert.equal(done.length, 5);
    assert.ok(done.every((t) => (t.resultSummary ?? "").includes("Finished slow work")));
    // Each finished task posted a result into the chat timeline linked by taskId,
    // and ZERO robotic deterministic canned acks were fabricated!
    const ev = await j(`${url}/api/events?origin=interactive&limit=300`);
    assert.equal(
      ev.events.some(
        (e: { role: string; content: string }) =>
          e.role === "assistant" && /handle that and get back to you here shortly|folding that into/i.test(e.content),
      ),
      false,
      "Must never post robotic deterministic canned ack bubbles",
    );
    for (const t of done) {
      assert.ok(ev.events.some((e: { meta?: { taskId?: string; taskEvent?: string } }) => e.meta?.taskId === t.id && e.meta?.taskEvent === "finished"));
    }
    assert.ok(notices.some((n) => n.type === "task_created"));
    assert.ok(notices.some((n) => n.type === "task_finished"));
    assert.ok(notices.some((n) => n.type === "task_progress"));
  });

  it("chat_progress posts a live milestone note and throttles rapid spam", async () => {
    const first = await post(`${url}/api/tools/invoke`, {
      name: "chat_progress",
      args: { message: "3 down on LinkedIn — Testsigma, Flam & RhythmX AI submitted 🚀", percent: 40 },
    });
    assert.equal(first.ok, true);
    const d1 = first.data ?? first.result?.data;
    assert.equal(d1?.posted, true);

    const evs = await j(`${url}/api/events?origin=interactive&limit=50`);
    assert.ok(
      evs.events.some(
        (e: { role: string; content: string; meta?: { taskEvent?: string } }) =>
          e.role === "assistant" &&
          e.meta?.taskEvent === "progress" &&
          e.content.includes("Testsigma, Flam & RhythmX AI"),
      ),
      "chat_progress must post a live progress bubble in chat",
    );

    // Immediate back-to-back call is throttled silently so chat is never spammed
    const second = await post(`${url}/api/tools/invoke`, {
      name: "chat_progress",
      args: { message: "Clicking next button now", percent: 42 },
    });
    assert.equal(second.ok, true);
    const d2 = second.data ?? second.result?.data;
    assert.equal(d2?.posted, false);
    assert.equal(d2?.throttled, true);
  });

  it("routes a follow-up message to an existing task and supports reroute (make it a new task)", async () => {
    const created = await post(`${url}/api/chat`, { text: "/task Find Bengaluru AI roles /simulate-slow 800" });
    const userEventId = created.userEvent.id as string;
    const task = await waitFor(async () => (await tasks()).find((t) => t.sourceEventId === userEventId && t.status === "running"));

    // Founder addresses Task #N explicitly → routed note (not a new task).
    const note = await post(`${url}/api/chat`, { text: `#${task.number} prefer remote-friendly ones` });
    const noteEventId = note.userEvent.id as string;
    const routed = await waitFor(async () => notices.find((n) => n.type === "task_routed" && n.eventId === noteEventId));
    assert.equal(routed.type === "task_routed" && routed.decision.kind, "route_to_task");
    assert.equal(routed.type === "task_routed" && routed.taskId, task.id);
    const withNote = await j(`${url}/api/agent-tasks/${task.id}`);
    assert.ok(withNote.messages.some((m: { role: string; content: string }) => m.role === "note" && m.content.includes("remote-friendly")));
    // The user message is tagged with its routing decision for the UI chip.
    const evs = await j(`${url}/api/events?origin=interactive&limit=300`);
    const tagged = evs.events.find((e: { id: string }) => e.id === noteEventId);
    assert.equal(tagged.meta.route.kind, "route_to_task");
    assert.equal(tagged.meta.taskId, task.id);

    // 1-click undo: make it a new task.
    const rr = await post(`${url}/api/agent-tasks/${task.id}/reroute`, { eventId: noteEventId });
    assert.equal(rr.ok, true);
    assert.notEqual(rr.task.id, task.id);
    assert.equal(rr.previousTaskId, task.id);
    const back = await waitFor(async () => notices.find((n) => n.type === "task_routed" && n.eventId === noteEventId && n.decision.kind === "new_task"));
    assert.ok(back);

    // Original task finishes; it applied the note mid-flight only if not undone.
    await waitFor(async () => (await tasks()).find((t) => t.id === task.id && t.status === "done"), 8000);
  });

  it("cancels running and queued tasks", async () => {
    const r = await post(`${url}/api/agent-tasks`, { prompt: "Long thing /simulate-slow 5000", providerId: "replay" });
    assert.equal(r.ok, true);
    await waitFor(async () => (await tasks()).find((t) => t.id === r.task.id && t.status === "running"));
    const c = await post(`${url}/api/agent-tasks/${r.task.id}/cancel`);
    assert.equal(c.task.status, "cancelled");
    await sleep(120);
    const after1 = (await tasks()).find((t) => t.id === r.task.id)!;
    assert.equal(after1.status, "cancelled");
    assert.equal(daemon.tasks.runningCount, 0);
  });

  it("pauses on NEEDS_INPUT (waiting_on_you) and resumes when the founder answers", async () => {
    const r = await post(`${url}/api/agent-tasks`, { prompt: "Shortlist roles /simulate-slow 60 /simulate-ask" });
    const waiting = await waitFor(async () => (await tasks()).find((t) => t.id === r.task.id && t.status === "waiting_on_you"));
    assert.match(waiting.question ?? "", /Which city/);
    await post(`${url}/api/chat`, { text: `#${waiting.number} Bengaluru please` });
    const done = await waitFor(async () => (await tasks()).find((t) => t.id === r.task.id && t.status === "done"), 8000);
    assert.ok(done);
  });

  it("PATCH sets a per-task provider override", async () => {
    const r = await post(`${url}/api/agent-tasks`, { prompt: "Override me /simulate-slow 50" });
    const p = await j(`${url}/api/agent-tasks/${r.task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId: "replay", model: "replay-deterministic" }),
    });
    assert.equal(p.task.providerOverride, true);
    assert.equal(p.task.providerId, "replay");
    const bad = await fetch(`${url}/api/agent-tasks/${r.task.id}`, { method: "PATCH", body: JSON.stringify({ providerId: "nope" }) });
    assert.equal(bad.status, 400);
  });

  it("runs schedules as tasks (origin schedule) and lets the agent create schedules in plain English", async () => {
    const created = await post(`${url}/api/autonomy/schedules`, {
      name: "Price watch",
      when: "weekdays at 9am",
      prompt: "Check steel prices /simulate-slow 40",
    });
    assert.equal(created.ok, true);
    assert.equal(created.schedule.cronExpr, "0 9 * * 1-5");
    assert.equal(created.schedule.createdBy, "user");
    const run = await post(`${url}/api/autonomy/schedules/${created.schedule.id}/run`, { force: true });
    assert.equal(run.ok, true);
    assert.ok(run.taskId);
    const t = await waitFor(async () => (await tasks()).find((x) => x.id === run.taskId && x.status === "done"));
    assert.equal(t.origin, "schedule");
    assert.equal(t.scheduleId, created.schedule.id);

    const tool = await post(`${url}/api/tools/invoke`, {
      name: "schedule_create",
      args: { name: "Weekly review", when: "every friday at 5pm", prompt: "Summarize my week" },
    });
    const sched = tool.data?.schedule ?? tool.result?.data?.schedule;
    assert.ok(sched, JSON.stringify(tool));
    assert.equal(sched.cronExpr, "0 17 * * 5");
    assert.equal(sched.createdBy, "agent");
  });

  it("bootstrap exposes agentTasks + engine status", async () => {
    const boot = await j(`${url}/api/bootstrap`);
    assert.ok(Array.isArray(boot.agentTasks));
    assert.ok(boot.agentTasks.length >= 5);
    assert.equal(boot.engine.maxParallel, 3);
  });
});

describe("Async Agent Engine — crash reconciliation", () => {
  it("requeues tasks that were running when the daemon died and resumes them on boot", async () => {
    const home = mkdtempSync(join(tmpdir(), "neev-engine-crash-"));
    try {
      // Simulate a crash: a task row left in `running`.
      const first = new NeevDaemon({ neevHome: home, replayMode: true });
      const store = first.store;
      const t = store.createAgentTask({ title: "Interrupted", prompt: "Resume me /simulate-slow 40", providerId: "replay", model: "", origin: "interactive" });
      store.updateAgentTask(t.id, { status: "running", startedAt: Date.now() - 5000 });
      store.close();

      const reopened = new NeevStore(join(home, "index.sqlite"));
      assert.equal(reopened.getAgentTask(t.id)?.status, "running");
      reopened.close();

      const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
      const { url } = await daemon.start({ port: 0 });
      try {
        const done = await waitFor(async () => {
          const list: AgentTask[] = (await j(`${url}/api/agent-tasks`)).tasks;
          return list.find((x) => x.id === t.id && x.status === "done");
        });
        assert.ok(done.attempts >= 1);
        const msgs = (await j(`${url}/api/agent-tasks/${t.id}`)).messages as { role: string }[];
        assert.ok(msgs.some((m) => m.role === "assistant"));
      } finally {
        await daemon.stop();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
