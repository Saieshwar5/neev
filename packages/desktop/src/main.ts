import { app, BrowserWindow, ipcMain, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { ElectronBrowserStage, type StageBounds } from "./browser-stage.ts";

const PORT = Number(process.env.NEEV_PORT ?? 4747);
const CDP_PORT = Number(process.env.NEEV_CDP_PORT ?? 9222);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let daemonProc: ChildProcess | null = null;
let browserStage: ElectronBrowserStage | null = null;
let stageIpcRegistered = false;

// Enable Electron's single Chromium CDP port BEFORE app.whenReady() so neevd /
// ocean-v1 can connect directly to the shared browser engine.
if (Number.isInteger(CDP_PORT) && CDP_PORT > 0) {
  app.commandLine.appendSwitch("remote-debugging-port", String(CDP_PORT));
}

function registerStageIpc(): void {
  if (stageIpcRegistered) return;
  stageIpcRegistered = true;

  ipcMain.handle("stage:open-tab", (_ev, url?: string) => {
    if (!browserStage) throw new Error("Browser stage not initialized");
    return browserStage.openTab(url);
  });

  ipcMain.handle("stage:select-tab", (_ev, id: string) => {
    if (!browserStage) return null;
    return browserStage.selectTab(id);
  });

  ipcMain.handle("stage:close-tab", (_ev, id: string) => {
    if (!browserStage) return [];
    return browserStage.closeTab(id);
  });

  ipcMain.handle("stage:navigate", (_ev, id: string, url: string) => {
    if (!browserStage) return null;
    return browserStage.navigate(id, url);
  });

  ipcMain.handle("stage:back", (_ev, id?: string) => {
    if (!browserStage) return false;
    return browserStage.back(id);
  });

  ipcMain.handle("stage:forward", (_ev, id?: string) => {
    if (!browserStage) return false;
    return browserStage.forward(id);
  });

  ipcMain.handle("stage:reload", (_ev, id?: string) => {
    if (!browserStage) return false;
    return browserStage.reload(id);
  });

  ipcMain.handle("stage:list-tabs", () => {
    if (!browserStage) return [];
    return browserStage.listTabs();
  });

  ipcMain.handle("stage:show", (_ev, bounds: StageBounds) => {
    browserStage?.show(bounds);
    return { ok: Boolean(browserStage) };
  });

  ipcMain.handle("stage:hide", () => {
    browserStage?.hide();
    return { ok: Boolean(browserStage) };
  });

  ipcMain.handle("stage:set-bounds", (_ev, bounds: StageBounds) => {
    browserStage?.setBounds(bounds);
    return { ok: Boolean(browserStage) };
  });

  ipcMain.handle("stage:set-suspended", (_ev, suspended: boolean) => {
    browserStage?.setSuspended(suspended);
    return { ok: Boolean(browserStage) };
  });

  ipcMain.handle("stage:capture-page", (_ev, rect?: StageBounds, tabId?: string) => {
    if (!browserStage) return null;
    return browserStage.capturePage(rect, tabId);
  });

  ipcMain.handle("stage:eval-codesign", (_ev, action: string, payload?: Record<string, unknown>) => {
    if (!browserStage) return { ok: false, error: "Browser stage not initialized" };
    return browserStage.executeCoDesign(action, payload);
  });
}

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
    env: {
      ...process.env,
      NEEV_PORT: String(PORT),
      NEEV_ELECTRON_CDP_PORT: String(CDP_PORT),
    },
  });

  for (let i = 0; i < 60; i++) {
    if (await isDaemonUp()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`neevd did not respond on ${ORIGIN} within 9 seconds`);
}

async function createMainWindow(): Promise<void> {
  await ensureDaemon();
  registerStageIpc();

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

  browserStage?.destroy();
  browserStage = new ElectronBrowserStage(win, { daemonPort: PORT });

  win.on("closed", () => {
    browserStage?.destroy();
    browserStage = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      // Never bounce Neev's own shell root URL out into an external browser
      if (url === ORIGIN || url === `${ORIGIN}/`) {
        return { action: "deny" };
      }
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
  browserStage?.destroy();
  browserStage = null;
  if (daemonProc) {
    daemonProc.kill("SIGTERM");
    daemonProc = null;
  }
});
