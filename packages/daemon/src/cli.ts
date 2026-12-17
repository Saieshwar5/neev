import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NeevDaemon } from "./server.ts";

const args = new Set(process.argv.slice(2));
const safeMode = args.has("--safe-mode");
const replayMode = args.has("--replay") || process.env.NEEV_REPLAY === "1";
const portArg = process.argv.find((a) => a.startsWith("--port="))?.split("=")[1];
const port = Number(portArg ?? process.env.NEEV_PORT ?? 4747);
const host = process.env.NEEV_HOST ?? "127.0.0.1";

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
console.log(
  `[neevd] listening on ${info.url} (home=${daemon.paths.home}${safeMode ? " SAFE-MODE" : ""}${replayMode ? " REPLAY" : ""})`,
);

const shutdown = async (sig: string) => {
  console.log(`[neevd] received ${sig}, shutting down cleanly…`);
  await daemon.stop();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
