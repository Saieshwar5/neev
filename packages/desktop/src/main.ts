import { app, BrowserWindow, ipcMain, shell } from "electron";
import { execFileSync, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { ElectronBrowserStage, type StageBounds } from "./browser-stage.ts";

const PORT = Number(process.env.NEEV_PORT ?? 4747);
const CDP_PORT = Number(process.env.NEEV_CDP_PORT ?? 9222);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let mainWindow: BrowserWindow | null = null;
let browserStage: ElectronBrowserStage | null = null;
let stageIpcRegistered = false;

// Single-instance desktop lock: clicking the Neev icon again focuses the existing window
// instead of spawning a duplicate 500 MB Electron app.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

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

/**
 * Attach to the always-on `neevd` OS daemon.
 * Never binds `neevd` lifecycle to this Electron window — closing Desktop leaves Tony running 24/7!
 */
async function ensureDaemon(): Promise<void> {
  if (await isDaemonUp()) return;

  // 1. Prefer starting the installed systemd user service if available on Linux
  if (process.platform === "linux") {
    try {
      execFileSync("systemctl", ["--user", "start", "neevd.service"], {
        stdio: "ignore",
        timeout: 4_000,
      });
      for (let i = 0; i < 35; i++) {
        if (await isDaemonUp()) return;
        await new Promise((r) => setTimeout(r, 150));
      }
    } catch {
      // systemd service not installed yet — fall back to detached background neevd
    }
  }

  // 2. Fallback: spawn `neevd` completely detached so closing Electron never kills the daemon!
  const repoRoot = join(dirname(__dirname), "..", "..");
  const cliEntry = join(repoRoot, "packages", "daemon", "src", "cli.ts");
  const detachedChild = spawn(process.execPath.includes("electron") ? "node" : process.execPath, [
    "--experimental-strip-types",
    cliEntry,
    `--port=${PORT}`,
  ], {
    cwd: repoRoot,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      NEEV_PORT: String(PORT),
      NEEV_ELECTRON_CDP_PORT: String(CDP_PORT),
    },
  });
  detachedChild.unref();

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

  mainWindow = win;
  browserStage?.destroy();
  browserStage = new ElectronBrowserStage(win, { daemonPort: PORT });

  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let recoveryAttempts = 0;

  const scheduleRecoveryReload = () => {
    if (win.isDestroyed() || recoveryTimer) return;
    const delayMs = Math.min(4_000, 600 + recoveryAttempts * 500);
    recoveryAttempts += 1;
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (win.isDestroyed()) return;
      void ensureDaemon()
        .catch(() => {
          // keep retrying if neevd is mid-restart
        })
        .then(() => {
          if (!win.isDestroyed()) {
            void win.loadURL(ORIGIN).catch(() => {
              scheduleRecoveryReload();
            });
          }
        });
    }, delayMs);
  };

  win.webContents.on("did-finish-load", () => {
    recoveryAttempts = 0;
    if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  });

  // Never drop onto Chromium's dark ERR_CONNECTION_REFUSED dead screen when neevd restarts
  win.webContents.on("did-fail-load", (_ev, errorCode, _desc, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (!validatedUrl || validatedUrl.startsWith(ORIGIN) || validatedUrl.startsWith("chrome-error://")) {
      scheduleRecoveryReload();
    }
  });

  // Auto-recover if the renderer crashes or hits GPU/OOM instead of staying permanently black
  win.webContents.on("render-process-gone", (_ev, details) => {
    if (details.reason === "clean-exit") return;
    scheduleRecoveryReload();
  });

  win.on("closed", () => {
    if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
    browserStage?.destroy();
    browserStage = null;
    if (mainWindow === win) mainWindow = null;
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
  // Only tear down the UI window's stage — ALWAYS keep the background `neevd` OS daemon alive!
  browserStage?.destroy();
  browserStage = null;
});
