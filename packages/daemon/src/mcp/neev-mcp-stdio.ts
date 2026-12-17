/**
 * Neev Local MCP Server v2 — Stdio Bridge with Live Resource Push Notifications.
 *
 * Any MCP-capable runner or IDE (`claude`, `agy`, `codex`, Cursor, Claude Desktop)
 * can spawn this stdio server to:
 *   - Call ALL gated, undo-backed Google Suite, GitHub & Neev core tools
 *   - Read live `neev://...` resources (Gmail, Calendar, Drive, Tasks, GitHub, Live Events)
 *   - Subscribe (`resources/subscribe`) and receive real-time JSON-RPC
 *     `notifications/resources/updated` & `notifications/tools/list_changed` on stdout!
 */
import readline from "node:readline";

const BASE_URL = (process.env.NEEV_API_URL || "http://127.0.0.1:4747").replace(/\/+$/, "");
const subscribedUris = new Set<string>();
let sseConnected = false;

function send(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function startLiveNotificationBridge(): Promise<void> {
  if (sseConnected) return;
  sseConnected = true;
  try {
    const res = await fetch(`${BASE_URL}/mcp`, {
      headers: { Accept: "text/event-stream" },
    });
    if (!res.ok || !res.body) {
      sseConnected = false;
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        let eventName = "message";
        let dataLine = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
        }
        if (eventName !== "message" || !dataLine) continue;
        try {
          const msg = JSON.parse(dataLine) as { method?: string; params?: { uri?: string } };
          if (msg.method === "notifications/resources/updated") {
            const uri = msg.params?.uri;
            if (uri && (subscribedUris.size === 0 || subscribedUris.has(uri))) {
              send(msg as Record<string, unknown>);
            }
          } else if (msg.method === "notifications/tools/list_changed") {
            send(msg as Record<string, unknown>);
          }
        } catch {
          // ignore non-json SSE comment
        }
      }
    }
  } catch {
    // reconnect lazily on next subscription
  } finally {
    sseConnected = false;
  }
}

async function handleRequest(req: { id?: unknown; method: string; params?: Record<string, unknown> }): Promise<void> {
  if (req.method === "resources/subscribe") {
    const uri = String(req.params?.uri ?? "");
    if (uri) subscribedUris.add(uri);
    void startLiveNotificationBridge();
  } else if (req.method === "resources/unsubscribe") {
    const uri = String(req.params?.uri ?? "");
    if (uri) subscribedUris.delete(uri);
  } else if (req.method === "initialize") {
    void startLiveNotificationBridge();
  }

  try {
    const res = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Neev-Origin": process.env.NEEV_ORIGIN || "interactive",
        ...(process.env.NEEV_TURN_ID ? { "X-Neev-Turn-Id": process.env.NEEV_TURN_ID } : {}),
      },
      body: JSON.stringify(req),
    });
    if (res.status === 204) return;
    const body = (await res.json()) as Record<string, unknown> | null;
    if (body && req.id !== undefined) {
      send(body);
    }
  } catch (err) {
    if (req.id !== undefined) {
      send({
        jsonrpc: "2.0",
        id: req.id,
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
