import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";

test("MCP Server v2: tools/list, pack filtering, resources/read, and live webhook notifications/resources/updated push", async () => {
  const home = mkdtempSync(join(tmpdir(), "neev-mcp-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  const { url } = await daemon.start({ host: "127.0.0.1", port: 0 });

  try {
    const rpc = async (method: string, params?: Record<string, unknown>, id = 1) => {
      const r = await fetch(`${url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      assert.equal(r.status, 200);
      return (await r.json()) as { result?: Record<string, unknown>; error?: { message: string } };
    };

    // 1. Initialize handshake advertises tools.listChanged + resources.subscribe
    const init = await rpc("initialize", {}, 1);
    const caps = init.result?.capabilities as {
      tools?: { listChanged?: boolean };
      resources?: { subscribe?: boolean };
    };
    assert.equal(caps?.tools?.listChanged, true);
    assert.equal(caps?.resources?.subscribe, true);

    // 2. tools/list includes all Google Suite & GitHub tools
    const list1 = await rpc("tools/list", {}, 2);
    const tools1 = (list1.result?.tools as { name: string }[]) ?? [];
    const names1 = new Set(tools1.map((t) => t.name));
    assert.ok(names1.has("gmail_read_thread"), "gmail_read_thread exposed");
    assert.ok(names1.has("gdrive_search"), "gdrive_search exposed");
    assert.ok(names1.has("gdocs_read"), "gdocs_read exposed");
    assert.ok(names1.has("gsheets_read"), "gsheets_read exposed");
    assert.ok(names1.has("gslides_read"), "gslides_read exposed");
    assert.ok(names1.has("gtasks_list"), "gtasks_list exposed");
    assert.ok(names1.has("gcontacts_search"), "gcontacts_search exposed");
    assert.ok(names1.has("github_pr_details"), "github_pr_details exposed");
    assert.ok(names1.has("github_workflow_logs"), "github_workflow_logs exposed");

    // 3. Disabling google-drive pack removes gdrive_* tools from tools/list
    const toggleOff = await fetch(`${url}/api/mcp/packs/google-drive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(toggleOff.status, 200);
    const list2 = await rpc("tools/list", {}, 3);
    const names2 = new Set(((list2.result?.tools as { name: string }[]) ?? []).map((t) => t.name));
    assert.equal(names2.has("gdrive_search"), false, "gdrive_search hidden when pack disabled");

    // Re-enable pack
    await fetch(`${url}/api/mcp/packs/google-drive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    // 4. resources/list & resources/read
    const resList = await rpc("resources/list", {}, 4);
    const uris = ((resList.result?.resources as { uri: string }[]) ?? []).map((r) => r.uri);
    assert.ok(uris.includes("neev://events/live"));
    assert.ok(uris.includes("neev://gmail/inbox"));
    assert.ok(uris.includes("neev://github/notifications"));

    const resRead = await rpc("resources/read", { uri: "neev://events/live" }, 5);
    const contents = (resRead.result?.contents as { uri: string; text: string }[]) ?? [];
    assert.equal(contents[0]?.uri, "neev://events/live");

    // 5. Live MCP SSE subscription receives `notifications/resources/updated` on webhook push!
    const ac = new AbortController();
    const sseRes = await fetch(`${url}/mcp?subscribe=neev://github/notifications`, {
      headers: { Accept: "text/event-stream" },
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // Trigger instant live GitHub webhook
    const wh = await fetch(`${url}/api/webhooks/github`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-GitHub-Event": "workflow_run" },
      body: JSON.stringify({ action: "completed", repository: { full_name: "Saieshwar5/neev" } }),
    });
    assert.equal(wh.status, 202);

    let receivedPush = false;
    let buf = "";
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !receivedPush) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      if (buf.includes("notifications/resources/updated") && buf.includes("neev://github/notifications")) {
        receivedPush = true;
      }
    }
    ac.abort();
    assert.equal(receivedPush, true, "Live MCP SSE subscriber received notifications/resources/updated");
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
