import { app, BrowserWindow, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";

const PORT = Number(process.env.NEEV_PORT ?? 4747);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let daemonProc: ChildProcess | null = null;

async function isDaemonUp(): Promise<boolean> {
  try {
    const res = await fetch(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureDaemon(): Promise<void> {
  if (await isDaemonUp()) return;
  const repoRoot = join(dirname(__dirname), "..", "..");
  const cliEntry = join(repoRoot, "packages", "daemon", "src", "cli.ts");
  daemonProc = spawn(process.execPath.includes("electron") ? "node" : process.execPath, [
    "--experimental-strip-types",
    cliEntry,
    `--port=${PORT}`,
  ], {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, NEEV_PORT: String(PORT) },
  });

  for (let i = 0; i < 60; i++) {
    if (await isDaemonUp()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`neevd did not respond on ${ORIGIN} within 9 seconds`);
}

async function createMainWindow(): Promise<void> {
  await ensureDaemon();

  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    title: "Neev (नींव)",
    backgroundColor: "#F4EFE6",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (ev, url) => {
    if (!url.startsWith(ORIGIN)) {
      ev.preventDefault();
      if (url.startsWith("https://") || url.startsWith("http://")) {
        void shell.openExternal(url);
      }
    }
  });

  await win.loadURL(ORIGIN);
}

app.whenReady().then(() => {
  void createMainWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  if (daemonProc) {
    daemonProc.kill("SIGTERM");
    daemonProc = null;
  }
});
