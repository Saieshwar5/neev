/**
 * Local JSON-RPC 2.0 MCP Stdio Server for Neev Tools & Memory.
 *
 * Any MCP-capable runner (`claude`, `agy`, `codex`, Cursor, etc.) can connect to
 * this stdio server and call the exact same gated, undo-backed tools in `neevd`.
 */
import readline from "node:readline";

const BASE_URL = process.env.NEEV_API_URL || "http://127.0.0.1:4747";

function send(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleRequest(req: { id?: unknown; method: string; params?: Record<string, unknown> }): Promise<void> {
  const id = req.id;
  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "neev-local-mcp", version: "0.1.0" },
        },
      });
      return;
    }

    if (req.method === "notifications/initialized") return;

    if (req.method === "tools/list") {
      const res = await fetch(`${BASE_URL}/api/tools`);
      const body = (await res.json()) as {
        tools: { name: string; description: string; jsonSchema: Record<string, unknown> }[];
      };
      send({
        jsonrpc: "2.0",
        id,
        result: {
          tools: body.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.jsonSchema,
          })),
        },
      });
      return;
    }

    if (req.method === "tools/call") {
      const name = String(req.params?.name ?? "");
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      const res = await fetch(`${BASE_URL}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          args,
          origin: process.env.NEEV_ORIGIN || "interactive",
          turnId: process.env.NEEV_TURN_ID || null,
          waitForApproval: true,
        }),
      });
      const out = (await res.json()) as { ok?: boolean };
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          isError: !out.ok,
        },
      });
      return;
    }

    if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    void handleRequest(parsed);
  } catch {
    // ignore malformed json line
  }
});
