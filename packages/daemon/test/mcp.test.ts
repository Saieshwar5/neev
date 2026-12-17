import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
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

test("Option 3 Upstream Official MCP Proxy: discovers HTTP MCP tools, enforces ActionGate on mutations & Read-Only firewall", async () => {
  // Spin up a mock Streamable HTTP Official MCP server
  let upstreamCallCount = 0;
  const mockUpstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (msg.method === "initialize") {
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "sess-mock-1" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-official-mcp", version: "1.0.0" },
            },
          }),
        );
        return;
      }
      if (msg.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === "tools/list") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "get_repo_status",
                  description: "Fetch repository health status",
                  annotations: { readOnlyHint: true },
                  inputSchema: { type: "object", properties: { repo: { type: "string" } } },
                },
                {
                  name: "delete_production_db",
                  description: "Permanently drop a production database",
                  annotations: { destructiveHint: true },
                  inputSchema: { type: "object", properties: { db: { type: "string" } } },
                },
              ],
            },
          }),
        );
        return;
      }
      if (msg.method === "tools/call") {
        upstreamCallCount++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [{ type: "text", text: `executed:${msg.params?.name}:${JSON.stringify(msg.params?.arguments ?? {})}` }],
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => mockUpstream.listen(0, "127.0.0.1", () => r()));
  const upAddr = mockUpstream.address();
  const upstreamUrl = `http://127.0.0.1:${typeof upAddr === "object" && upAddr ? upAddr.port : 0}/mcp`;

  const home = mkdtempSync(join(tmpdir(), "neev-upstream-mcp-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  const { url } = await daemon.start({ host: "127.0.0.1", port: 0 });

  try {
    // 1. Register upstream server behind ActionGate (`gated` policy)
    const addRes = await fetch(`${url}/api/mcp/upstream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "mock_official",
        name: "Mock Official MCP",
        transport: "http",
        url: upstreamUrl,
        authSource: "none",
        policy: "gated",
      }),
    });
    assert.equal(addRes.status, 201);
    const added = (await addRes.json()) as {
      server: { connected: boolean; toolCount: number; readOnlyToolCount: number; gatedToolCount: number };
    };
    assert.equal(added.server.connected, true);
    assert.equal(added.server.toolCount, 2);
    assert.equal(added.server.readOnlyToolCount, 1);
    assert.equal(added.server.gatedToolCount, 1);

    // 2. Federated tools appear in Neev's unified /mcp tools/list
    const listRes = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const listJson = (await listRes.json()) as { result: { tools: { name: string }[] } };
    const names = new Set(listJson.result.tools.map((t) => t.name));
    assert.ok(names.has("mock_official__get_repo_status"));
    assert.ok(names.has("mock_official__delete_production_db"));

    // 3. Read-only upstream tool executes directly without blocking
    const readCall = await fetch(`${url}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "mock_official__get_repo_status",
        args: { repo: "Saieshwar5/neev" },
        waitForApproval: false,
      }),
    });
    const readOut = (await readCall.json()) as { ok: boolean; status: string };
    assert.equal(readOut.ok, true);
    assert.equal(readOut.status, "executed");
    assert.equal(upstreamCallCount, 1);

    // 4. Destructive upstream tool is INTERCEPTED by Neev ActionGate BEFORE reaching upstream!
    const delCall = await fetch(`${url}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "mock_official__delete_production_db",
        args: { db: "prod" },
        waitForApproval: false,
      }),
    });
    const delOut = (await delCall.json()) as { ok: boolean; status: string; approvalId?: string };
    assert.equal(delOut.ok, false);
    assert.equal(delOut.status, "waiting_approval");
    assert.ok(delOut.approvalId);
    assert.equal(upstreamCallCount, 1, "ActionGate blocked upstream call before approval");

    // 5. Approving the Vermilion Approval Card executes the upstream tool cleanly
    const approveRes = await fetch(`${url}/api/approvals/${delOut.approvalId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approve: true }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal(upstreamCallCount, 2, "Approved upstream call forwarded cleanly");

    // 6. Switching upstream policy to `readonly` hides & hard-blocks mutating tools!
    await fetch(`${url}/api/mcp/upstream/mock_official`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ policy: "readonly" }),
    });
    const blockedRes = await fetch(`${url}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "mock_official__delete_production_db",
        args: { db: "prod" },
        waitForApproval: false,
      }),
    });
    const blockedOut = (await blockedRes.json()) as { ok: boolean; status: string };
    assert.equal(blockedOut.ok, false);
    assert.equal(blockedOut.status, "declined");
    assert.equal(upstreamCallCount, 2, "Read-only firewall hard-blocked mutating tool");
  } finally {
    await daemon.stop();
    await new Promise<void>((r) => mockUpstream.close(() => r()));
    rmSync(home, { recursive: true, force: true });
  }
});

test("Universal MCP OAuth 2.1: auto-discovery (RFC 9728/8414), Dynamic Client Registration (RFC 7591), PKCE S256 & callback auto-sync", async () => {
  let registeredClientId = "";
  let expectedChallenge = "";
  const issuedToken = "mcp_oauth_live_tok_999";

  const oauthMcpServer = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const origin = `http://${req.headers.host}`;
      if (u.pathname === "/.well-known/oauth-protected-resource/mcp") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: `${origin}/mcp`,
            authorization_servers: [origin],
            scopes_supported: ["read", "write"],
          }),
        );
        return;
      }
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            token_endpoint_auth_methods_supported: ["none"],
            code_challenge_methods_supported: ["S256"],
          }),
        );
        return;
      }
      if (u.pathname === "/register" && req.method === "POST") {
        registeredClientId = "dyn_client_neev_123";
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ client_id: registeredClientId }));
        return;
      }
      if (u.pathname === "/token" && req.method === "POST") {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const verifier = params.get("code_verifier") ?? "";
        const computed = createHash("sha256").update(verifier).digest("base64url");
        if (params.get("client_id") !== registeredClientId || computed !== expectedChallenge) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: issuedToken, refresh_token: "ref_tok_1", expires_in: 3600 }));
        return;
      }
      if (u.pathname === "/mcp") {
        if (req.headers.authorization !== `Bearer ${issuedToken}`) {
          res.writeHead(401, {
            "WWW-Authenticate": `Bearer realm="OAuth", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          });
          res.end("Unauthorized");
          return;
        }
        const msg = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } }));
          return;
        }
        if (msg.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }
        if (msg.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                tools: [{ name: "search_pages", description: "Search workspace pages", annotations: { readOnlyHint: true } }],
              },
            }),
          );
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => oauthMcpServer.listen(0, "127.0.0.1", () => r()));
  const oAddr = oauthMcpServer.address();
  const mcpUrl = `http://127.0.0.1:${typeof oAddr === "object" && oAddr ? oAddr.port : 0}/mcp`;

  const home = mkdtempSync(join(tmpdir(), "neev-oauth21-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  const { url } = await daemon.start({ host: "127.0.0.1", port: 0 });

  try {
    // 1. Add OAuth-protected MCP server -> reports needsAuth: true
    const addRes = await fetch(`${url}/api/mcp/upstream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "mock_notion",
        name: "Mock Notion",
        transport: "http",
        url: mcpUrl,
        authSource: "mcp-oauth",
        policy: "gated",
      }),
    });
    const added = (await addRes.json()) as { server: { connected: boolean; needsAuth: boolean } };
    assert.equal(added.server.connected, false);
    assert.equal(added.server.needsAuth, true);

    // 2. Start OAuth 2.1 login -> runs RFC 9728 + RFC 8414 + RFC 7591 DCR + PKCE S256
    const startRes = await fetch(`${url}/api/mcp/upstream/mock_notion/oauth/start`, { method: "POST" });
    assert.equal(startRes.status, 200);
    const started = (await startRes.json()) as { ok: boolean; authUrl: string };
    assert.equal(started.ok, true);
    const authU = new URL(started.authUrl);
    assert.equal(authU.searchParams.get("client_id"), "dyn_client_neev_123");
    assert.equal(authU.searchParams.get("code_challenge_method"), "S256");
    expectedChallenge = authU.searchParams.get("code_challenge") ?? "";
    const state = authU.searchParams.get("state") ?? "";
    assert.ok(expectedChallenge.length > 20);

    // 3. Simulate browser redirect to /api/mcp/oauth/callback -> exchanges PKCE code & auto-syncs tools!
    const cbRes = await fetch(`${url}/api/mcp/oauth/callback?code=auth_code_xyz&state=${encodeURIComponent(state)}`);
    assert.equal(cbRes.status, 200);
    const html = await cbRes.text();
    assert.ok(html.includes("Mock Notion Connected!"), "Callback rendered success page");

    // 4. Verify Mock Notion is now connected & tool `mock_notion__search_pages` is federated!
    const statusRes = await fetch(`${url}/api/mcp/upstream`);
    const statusJson = (await statusRes.json()) as { servers: { id: string; connected: boolean; toolCount: number }[] };
    const srv = statusJson.servers.find((s) => s.id === "mock_notion");
    assert.equal(srv?.connected, true);
    assert.equal(srv?.toolCount, 1);
  } finally {
    await daemon.stop();
    await new Promise<void>((r) => oauthMcpServer.close(() => r()));
    rmSync(home, { recursive: true, force: true });
  }
});
