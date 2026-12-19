import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { ClaudeStreamSession } from "../src/engine/claude-stream.ts";
import { CodexAppServerConnection, CodexAppServerSession } from "../src/engine/codex-app-server.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "neev-transport-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const dummyPrompt = (msg: string) => ({
  systemPrefix: "You are Tony.",
  dynamicContext: "",
  cliPrompt: msg,
  messages: [{ role: "user" as const, content: msg }],
  slices: [],
});

describe("Warm Native Provider Transports (codex app-server & claude stream-json)", () => {
  it("CodexAppServerSession runs multi-turn JSON-RPC threads, injects Neev MCP on workers, and streams deltas", async () => {
    const dir = makeTempDir();
    const fakeBin = join(dir, "fake-codex.mjs");
    writeFileSync(
      fakeBin,
      `#!${process.execPath}
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let turnNum = 0;
let lastThreadConfig = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "fake-codex" } }) + "\\n");
  } else if (msg.method === "thread/start") {
    lastThreadConfig = msg.params;
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr_test_123" } } }) + "\\n");
  } else if (msg.method === "turn/start") {
    turnNum += 1;
    const tid = msg.params.threadId;
    const turnId = "turn_" + turnNum;
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: turnId } } }) + "\\n");
    const mcpUrl = lastThreadConfig?.config?.mcp_servers?.neev?.url ?? "none";
    const text = "turn=" + turnNum + " mcp=" + mcpUrl + " input=" + (msg.params.input?.[0]?.text ?? "");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: tid, turnId, itemId: "i1", delta: text } }) + "\\n");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: tid, turnId, tokenUsage: { last: { inputTokens: 12, outputTokens: 8 } } } }) + "\\n");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: tid, turn: { id: turnId, status: "completed" } } }) + "\\n");
  }
});
`,
      "utf8",
    );
    chmodSync(fakeBin, 0o755);

    const conn = new CodexAppServerConnection({ binPath: fakeBin, cwd: dir });
    await conn.start();
    try {
      const worker = new CodexAppServerSession({
        conn,
        cwd: dir,
        model: "gpt-6-luna",
        noTools: false,
        mcpUrl: "http://127.0.0.1:4747/mcp",
      });

      const deltas1: string[] = [];
      const r1 = await worker.send(
        {
          text: "first hello",
          buildFullPrompt: () => dummyPrompt("first hello"),
          model: "gpt-6-luna",
          signal: new AbortController().signal,
        },
        { onDelta: (d) => deltas1.push(d) },
      );

      assert.equal(r1.error, undefined);
      assert.equal(worker.sessionId, "thr_test_123");
      assert.equal(worker.turns, 1);
      assert.equal(r1.inputTokens, 12);
      assert.equal(r1.outputTokens, 8);
      assert.match(r1.text, /turn=1 mcp=http:\/\/127\.0\.0\.1:4747\/mcp/);
      assert.equal(deltas1.join(""), r1.text);

      // Turn 2 reuses the exact warm thread without recreating it
      const r2 = await worker.send(
        {
          text: "follow-up note",
          buildFullPrompt: () => {
            throw new Error("should not rebuild full prompt on turn 2");
          },
          model: "gpt-6-luna",
          signal: new AbortController().signal,
        },
        { onDelta: () => {} },
      );

      assert.equal(r2.error, undefined);
      assert.equal(worker.turns, 2);
      assert.match(r2.text, /turn=2.*follow-up note/);
      worker.close();
    } finally {
      conn.dispose();
    }
  });

  it("ClaudeStreamSession keeps one persistent process across turns with distinct Front Desk vs Worker flags", async () => {
    const dir = makeTempDir();
    const fakeBin = join(dir, "fake-claude.mjs");
    writeFileSync(
      fakeBin,
      `#!${process.execPath}
import readline from "node:readline";
const argv = process.argv.slice(2);
const rl = readline.createInterface({ input: process.stdin });
let turn = 0;
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "claude_sess_42" }) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  turn += 1;
  const msg = JSON.parse(line);
  const reply = "pid=" + process.pid + " turn=" + turn + " restricted=" + argv.includes("--restricted") + " hasMcp=" + argv.includes("--mcp-config") + " text=" + msg.message.content;
  process.stdout.write(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: reply } } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", session_id: "claude_sess_42", is_error: false, result: reply, usage: { input_tokens: 20, output_tokens: 10 } }) + "\\n");
});
`,
      "utf8",
    );
    chmodSync(fakeBin, 0o755);

    // 1) Front Desk profile: restricted, zero tools, warm across 2 turns in same PID
    const fd = new ClaudeStreamSession({
      binPath: fakeBin,
      cwd: dir,
      env: {},
      model: "haiku",
      noTools: true,
      mcpUrl: null,
    });
    try {
      const t1 = await fd.send(
        {
          text: "hi",
          buildFullPrompt: () => dummyPrompt("hi"),
          model: "haiku",
          signal: new AbortController().signal,
        },
        { onDelta: () => {} },
      );
      const t2 = await fd.send(
        {
          text: "again",
          buildFullPrompt: () => {
            throw new Error("should not call buildFullPrompt on turn 2");
          },
          model: "haiku",
          signal: new AbortController().signal,
        },
        { onDelta: () => {} },
      );
      assert.equal(fd.sessionId, "claude_sess_42");
      assert.match(t1.text, /turn=1 restricted=true hasMcp=false/);
      assert.match(t2.text, /turn=2 restricted=true hasMcp=false/);
      const pid1 = /pid=(\d+)/.exec(t1.text)?.[1];
      const pid2 = /pid=(\d+)/.exec(t2.text)?.[1];
      assert.ok(pid1 && pid1 === pid2, "Front Desk turns must reuse the exact same warm Claude process");
    } finally {
      fd.close();
    }

    // 2) Worker profile: injects Neev HTTP MCP server, not restricted
    const worker = new ClaudeStreamSession({
      binPath: fakeBin,
      cwd: dir,
      env: {},
      model: "sonnet",
      noTools: false,
      mcpUrl: "http://127.0.0.1:4747/mcp",
    });
    try {
      const w1 = await worker.send(
        {
          text: "do work",
          buildFullPrompt: () => dummyPrompt("do work"),
          model: "sonnet",
          signal: new AbortController().signal,
        },
        { onDelta: () => {} },
      );
      assert.match(w1.text, /restricted=false hasMcp=true/);
    } finally {
      worker.close();
    }
  });
});
