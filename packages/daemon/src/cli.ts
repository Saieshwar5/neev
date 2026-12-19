import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePaths } from "./paths.ts";
import { NeevDaemon } from "./server.ts";

const args = new Set(process.argv.slice(2));
const safeMode = args.has("--safe-mode");
const replayMode = args.has("--replay") || process.env.NEEV_REPLAY === "1";
const portArg = process.argv.find((a) => a.startsWith("--port="))?.split("=")[1];
const port = Number(portArg ?? process.env.NEEV_PORT ?? 4747);
const host = process.env.NEEV_HOST ?? "127.0.0.1";

const paths = resolvePaths();
const logsDir = join(paths.home, "logs");
const logFilePath = join(logsDir, "neevd.log");
const pidFilePath = join(paths.home, "neevd.pid");
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function writeLogLine(level: "INFO" | "WARN" | "ERR", message: string): void {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  if (level === "ERR") console.error(line);
  else console.log(line);
  try {
    mkdirSync(logsDir, { recursive: true });
    if (existsSync(logFilePath) && statSync(logFilePath).size >= MAX_LOG_BYTES) {
      renameSync(logFilePath, `${logFilePath}.1`);
    }
    appendFileSync(logFilePath, `${line}\n`, "utf8");
  } catch {
    // non-fatal if log dir unavailable
  }
}

async function checkExistingDaemon(url: string): Promise<{ pid?: number; version?: string } | null> {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(900) });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; pid?: number; version?: string };
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

const targetUrl = `http://${host}:${port}`;
const alreadyRunning = await checkExistingDaemon(targetUrl);
if (alreadyRunning) {
  writeLogLine(
    "INFO",
    `[neevd] already running on ${targetUrl} (pid=${alreadyRunning.pid ?? "unknown"}) — exiting cleanly.`,
  );
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const webDistDir = join(here, "../../web/dist");

const daemon = new NeevDaemon({
  host,
  port,
  safeMode,
  replayMode,
  webDistDir,
});

const info = await daemon.start({ host, port });

try {
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(pidFilePath, `${process.pid}\n`, "utf8");
} catch {
  // ignore pid write failures
}

const managedBySystemd = Boolean(process.env.INVOCATION_ID);
writeLogLine(
  "INFO",
  `[neevd] listening on ${info.url} (pid=${process.pid}, home=${daemon.paths.home}${managedBySystemd ? ", systemd" : ""}${safeMode ? ", SAFE-MODE" : ""}${replayMode ? ", REPLAY" : ""})`,
);

let shuttingDown = false;
const shutdown = async (sig: string, exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  writeLogLine("INFO", `[neevd] received ${sig}, shutting down cleanly…`);
  try {
    await daemon.stop();
  } catch (err) {
    writeLogLine("ERR", `[neevd] error during stop: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    if (existsSync(pidFilePath)) unlinkSync(pidFilePath);
  } catch {
    // ignore
  }
  process.exit(exitCode);
};

process.on("SIGINT", () => void shutdown("SIGINT", 0));
process.on("SIGTERM", () => void shutdown("SIGTERM", 0));
process.on("unhandledRejection", (reason) => {
  writeLogLine("ERR", `[neevd] unhandledRejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
});
process.on("uncaughtException", (err) => {
  writeLogLine("ERR", `[neevd] uncaughtException: ${err.stack || err.message}`);
  void shutdown("uncaughtException", 1);
});
