/**
 * Shared zero-dependency HTTP + Unix Domain Socket client for Neev local CLIs
 * (`neev-browser`, `neev-view`, `neev-tool`).
 *
 * Tries `NEEV_SOCKET_PATH` (or `~/neev/neevd.sock`) cleanly whenever HTTP loopback
 * (`127.0.0.1:4747`) is blocked by an agent's network sandbox, or directly if
 * `NEEV_PREFER_SOCKET=1`.
 */
import http from "node:http";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function getBaseUrl() {
  return (process.env.NEEV_API_URL || "http://127.0.0.1:4747").replace(/\/+$/, "");
}

export function getSocketPath() {
  if (process.env.NEEV_SOCKET_PATH) return process.env.NEEV_SOCKET_PATH;
  const home = process.env.NEEV_HOME || join(homedir(), "neev");
  return join(home, "neevd.sock");
}

function buildCliHeaders(payload, extraHeaders) {
  const taskId = process.env.NEEV_TASK_ID || process.env.NEEV_JOB_ID || "";
  return {
    "X-Neev-Caller": "agent",
    ...(taskId ? { "X-Neev-Task-Id": taskId } : {}),
    ...(payload !== undefined
      ? {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload)),
        }
      : {}),
    ...(extraHeaders || {}),
  };
}

function requestViaUnixSocket(socketPath, reqPath, { method = "GET", body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        socketPath,
        path: reqPath,
        method,
        headers: buildCliHeaders(payload, headers),
        timeout: 60_000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const rawText = Buffer.concat(chunks).toString("utf8");
          let data = null;
          try {
            data = rawText ? JSON.parse(rawText) : null;
          } catch {
            // non-JSON
          }
          const status = res.statusCode || 500;
          resolve({ ok: status >= 200 && status < 300, status, rawText, data });
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Unix socket request timed out")));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function requestViaHttp(baseUrl, reqPath, { method = "GET", body, headers } = {}) {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  const reqHeaders = buildCliHeaders(payload, headers);
  delete reqHeaders["Content-Length"];
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const rawText = await res.text();
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    // non-JSON
  }
  return { ok: res.ok, status: res.status, rawText, data };
}

/**
 * Sends a JSON request to `neevd`. Uses Unix socket automatically if preferred
 * or if HTTP loopback fails (e.g. inside network-sandboxed runner shells).
 */
export async function neevRequest(reqPath, opts = {}) {
  const baseUrl = getBaseUrl();
  const socketPath = getSocketPath();
  const hasSocket = Boolean(socketPath && existsSync(socketPath));

  // If socket exists and no explicit non-local NEEV_API_URL is set, prefer socket
  // ONLY when NEEV_API_URL is unset or default loopback, falling back to HTTP seamlessly.
  const isDefaultLoopback = !process.env.NEEV_API_URL || /^http:\/\/(127\.0\.0\.1|localhost):4747\/?$/.test(process.env.NEEV_API_URL);
  if (hasSocket && isDefaultLoopback) {
    try {
      return await requestViaUnixSocket(socketPath, reqPath, opts);
    } catch {
      // fall through to HTTP
    }
  }

  try {
    return await requestViaHttp(baseUrl, reqPath, opts);
  } catch (httpErr) {
    if (hasSocket) {
      try {
        return await requestViaUnixSocket(socketPath, reqPath, opts);
      } catch {
        // rethrow original error below
      }
    }
    throw httpErr;
  }
}
