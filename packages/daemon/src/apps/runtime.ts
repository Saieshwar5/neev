/**
 * Living Software Custom Apps Runtime (`~/neev/apps/<id>/`).
 *
 * Compiles bespoke company micro-apps (manifest.json + App.tsx / index.html + optional sync.ts)
 * in ~40-80ms via `esbuild` into a self-contained HTML bundle that runs inside
 * `<iframe sandbox="allow-scripts">` with Neev's Modernist Indian theme tokens and
 * `window.neevBridge` (persistent SQLite state, zero-LLM sync, Ask Kiran, Create Task).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as esbuild from "esbuild";
import { atomicWriteText, type NeevPaths } from "../paths.ts";
import type { NeevStore } from "../store.ts";

const execFileAsync = promisify(execFile);

export interface CustomAppManifest {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  version: string;
  hasSync: boolean;
  entryFile: string;
  updatedAt: number;
}

const STARTER_UNIT_ECONOMICS_MANIFEST = {
  id: "unit-economics",
  name: "Unit Economics Simulator",
  description: "Interactive margin, GST, CAC, return-rate & break-even ROAS calculator — built bespoke for solo founders.",
  category: "Finance",
  icon: "₹",
  version: "1.0.0",
};

const STARTER_UNIT_ECONOMICS_APP = `
const DEFAULTS = {
  currency: "₹",
  price: 1499,
  cogs: 420,
  shipping: 110,
  gstPct: 12,
  gatewayPct: 2.5,
  cac: 320,
  returnPct: 8,
  monthlyOrders: 250,
};

let state = { ...DEFAULTS };

function render() {
  const gross = state.price;
  const gst = gross * (state.gstPct / (100 + state.gstPct));
  const netRev = gross - gst;
  const gateway = gross * (state.gatewayPct / 100);
  const returnDrag = (state.shipping * 1.6 + gateway) * (state.returnPct / 100);
  const contrib = netRev - state.cogs - state.shipping - gateway - returnDrag;
  const netProfit = contrib - state.cac;
  const marginPct = gross > 0 ? (netProfit / gross) * 100 : 0;
  const beRoas = contrib > 0 ? gross / contrib : 0;
  const monthlyProfit = netProfit * state.monthlyOrders;
  const healthy = netProfit > 0;

  const root = document.getElementById("root");
  root.innerHTML = \`
    <div style="display:flex;flex-direction:column;gap:14px;">
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:10px;flex-wrap:wrap;">
        <div>
          <div class="lbl">BESPOKE NEEV APP · 0 LLM TOKENS · PERSISTED TO SQLITE</div>
          <h2 style="margin:0;font-size:20px;font-weight:800;">Unit Economics &amp; Margin Simulator</h2>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn" id="btn-reset">Reset</button>
          <button class="btn btn-accent" id="btn-kiran">Ask Kiran to Optimize ↳</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;">
        <div class="kpi">
          <div class="lbl">Net Profit / Order</div>
          <div class="val" style="color:\${healthy ? 'var(--emerald)' : 'var(--crimson)'}">\${state.currency}\${Math.round(netProfit).toLocaleString()}</div>
          <div class="sub">\${marginPct.toFixed(1)}% net margin</div>
        </div>
        <div class="kpi">
          <div class="lbl">Break-Even ROAS</div>
          <div class="val">\${beRoas > 0 ? beRoas.toFixed(2) + 'x' : 'N/A'}</div>
          <div class="sub">Contrib: \${state.currency}\${Math.round(contrib)}</div>
        </div>
        <div class="kpi">
          <div class="lbl">Monthly Profit</div>
          <div class="val" style="color:\${healthy ? 'var(--emerald)' : 'var(--crimson)'}">\${state.currency}\${Math.round(monthlyProfit).toLocaleString()}</div>
          <div class="sub">at \${state.monthlyOrders} orders/mo</div>
        </div>
        <div class="kpi">
          <div class="lbl">GST + Return Drag</div>
          <div class="val">\${state.currency}\${Math.round(gst + returnDrag)}</div>
          <div class="sub">GST \${state.currency}\${Math.round(gst)} · RTO \${state.currency}\${Math.round(returnDrag)}</div>
        </div>
      </div>

      <div class="card" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;">
        \${slider("price", "Selling Price (MRP)", 200, 10000, 50, state.currency)}
        \${slider("cogs", "COGS / Manufacturing", 50, 5000, 10, state.currency)}
        \${slider("shipping", "Forward Shipping", 0, 600, 10, state.currency)}
        \${slider("cac", "Ad CAC / Order", 0, 2000, 10, state.currency)}
        \${slider("gstPct", "GST %", 0, 28, 1, "%")}
        \${slider("returnPct", "RTO / Return Rate %", 0, 40, 1, "%")}
        \${slider("monthlyOrders", "Monthly Orders", 10, 5000, 10, "")}
      </div>
    </div>
  \`;

  for (const key of ["price","cogs","shipping","cac","gstPct","returnPct","monthlyOrders"]) {
    const el = document.getElementById("rng-" + key);
    if (el) {
      el.oninput = (e) => {
        state[key] = Number(e.target.value);
        window.neevBridge.setState(state);
        render();
      };
    }
  }
  document.getElementById("btn-reset").onclick = () => {
    state = { ...DEFAULTS };
    window.neevBridge.setState(state);
    render();
  };
  document.getElementById("btn-kiran").onclick = () => {
    window.neevBridge.askKiran(
      \`Analyze my product unit economics: MRP \${state.currency}\${state.price}, COGS \${state.currency}\${state.cogs}, Shipping \${state.currency}\${state.shipping}, CAC \${state.currency}\${state.cac}, GST \${state.gstPct}%, RTO \${state.returnPct}%. Current net profit is \${state.currency}\${Math.round(netProfit)}/order (\${marginPct.toFixed(1)}% margin, break-even ROAS \${beRoas.toFixed(2)}x). Give me the top 3 concrete levers to increase monthly profit at \${state.monthlyOrders} orders/mo.\`
    );
  };
}

function slider(key, label, min, max, step, unit) {
  const val = state[key];
  const display = unit === "%" ? val + "%" : unit ? unit + val : val;
  return \`
    <label style="display:flex;flex-direction:column;gap:4px;">
      <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;">
        <span>\${label}</span>
        <span class="mono" style="color:var(--accent)">\${display}</span>
      </div>
      <input id="rng-\${key}" type="range" min="\${min}" max="\${max}" step="\${step}" value="\${val}" style="accent-color:var(--accent);cursor:pointer;" />
    </label>
  \`;
}

window.neevBridge.getState().then((saved) => {
  if (saved && typeof saved === "object") state = { ...DEFAULTS, ...saved };
  render();
});
`;

export class CustomAppPlatform {
  private paths: NeevPaths;
  private store: NeevStore;
  private bundleCache = new Map<string, { mtimeMs: number; html: string }>();

  constructor(paths: NeevPaths, store: NeevStore) {
    this.paths = paths;
    this.store = store;
    mkdirSync(this.paths.appsDir, { recursive: true });
    this.seedStarterAppsIfEmpty();
  }

  private seedStarterAppsIfEmpty(): void {
    try {
      const existing = readdirSync(this.paths.appsDir).filter((n) => !n.startsWith("."));
      if (existing.length > 0) return;
      const appDir = join(this.paths.appsDir, "unit-economics");
      mkdirSync(appDir, { recursive: true });
      atomicWriteText(join(appDir, "manifest.json"), JSON.stringify(STARTER_UNIT_ECONOMICS_MANIFEST, null, 2) + "\n");
      atomicWriteText(join(appDir, "App.tsx"), STARTER_UNIT_ECONOMICS_APP.trim() + "\n");
    } catch {
      // ignore seed errors
    }
  }

  private resolveAppDir(appId: string): string {
    const clean = appId.toLowerCase().replace(/[^a-z0-9-_]/g, "");
    if (!clean) throw new Error("Invalid app ID");
    const dir = resolve(this.paths.appsDir, clean);
    if (!dir.startsWith(resolve(this.paths.appsDir) + "/")) {
      throw new Error("Invalid app path");
    }
    return dir;
  }

  listApps(): CustomAppManifest[] {
    if (!existsSync(this.paths.appsDir)) return [];
    const out: CustomAppManifest[] = [];
    for (const entry of readdirSync(this.paths.appsDir)) {
      if (entry.startsWith(".")) continue;
      const dir = join(this.paths.appsDir, entry);
      try {
        if (!statSync(dir).isDirectory()) continue;
        const manifestPath = join(dir, "manifest.json");
        let meta: Partial<CustomAppManifest> = {};
        if (existsSync(manifestPath)) {
          meta = JSON.parse(readFileSync(manifestPath, "utf8")) as Partial<CustomAppManifest>;
        }
        const entryFile = existsSync(join(dir, "App.tsx"))
          ? "App.tsx"
          : existsSync(join(dir, "App.ts"))
            ? "App.ts"
            : existsSync(join(dir, "App.js"))
              ? "App.js"
              : existsSync(join(dir, "index.html"))
                ? "index.html"
                : "";
        if (!entryFile) continue;
        const st = statSync(join(dir, entryFile));
        out.push({
          id: meta.id || entry,
          name: meta.name || entry,
          description: meta.description || "Custom Neev micro-app",
          category: meta.category || "Custom",
          icon: meta.icon || "■",
          version: meta.version || "1.0.0",
          hasSync: existsSync(join(dir, "sync.ts")) || existsSync(join(dir, "sync.js")),
          entryFile,
          updatedAt: st.mtimeMs,
        });
      } catch {
        // skip broken folder
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  saveApp(input: {
    id: string;
    name: string;
    description?: string;
    category?: string;
    icon?: string;
    code: string;
    entryFile?: "App.tsx" | "index.html";
    syncCode?: string;
  }): CustomAppManifest {
    const cleanId = input.id.toLowerCase().replace(/[^a-z0-9-_]/g, "-").replace(/^-+|-+$/g, "") || `app-${Date.now()}`;
    const dir = this.resolveAppDir(cleanId);
    mkdirSync(dir, { recursive: true });
    const entryFile = input.entryFile === "index.html" ? "index.html" : "App.tsx";
    const manifest = {
      id: cleanId,
      name: input.name.trim() || cleanId,
      description: input.description?.trim() || "Custom AI-built Neev app",
      category: input.category?.trim() || "Custom",
      icon: input.icon?.trim() || "■",
      version: "1.0.0",
    };
    atomicWriteText(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    atomicWriteText(join(dir, entryFile), input.code);
    if (input.syncCode !== undefined) {
      atomicWriteText(join(dir, "sync.ts"), input.syncCode);
    }
    this.bundleCache.delete(cleanId);
    return this.listApps().find((a) => a.id === cleanId)!;
  }

  deleteApp(appId: string): boolean {
    const dir = this.resolveAppDir(appId);
    if (!existsSync(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    this.bundleCache.delete(appId);
    return true;
  }

  readAppSource(appId: string): { manifest: CustomAppManifest; code: string; syncCode?: string } {
    const app = this.listApps().find((a) => a.id === appId);
    if (!app) throw new Error(`Custom app "${appId}" not found`);
    const dir = this.resolveAppDir(appId);
    const code = readFileSync(join(dir, app.entryFile), "utf8");
    const syncPath = existsSync(join(dir, "sync.ts")) ? join(dir, "sync.ts") : join(dir, "sync.js");
    const syncCode = existsSync(syncPath) ? readFileSync(syncPath, "utf8") : undefined;
    return { manifest: app, code, syncCode };
  }

  getAppState(appId: string): Record<string, unknown> {
    const raw = this.store.getKv(`app_state:${appId}`);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  setAppState(appId: string, state: Record<string, unknown>): void {
    this.store.setKv(`app_state:${appId}`, JSON.stringify(state));
  }

  async runSync(appId: string): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    const dir = this.resolveAppDir(appId);
    const syncPath = existsSync(join(dir, "sync.ts"))
      ? join(dir, "sync.ts")
      : existsSync(join(dir, "sync.js"))
        ? join(dir, "sync.js")
        : null;
    if (!syncPath) return { ok: true, data: this.getAppState(appId) };
    try {
      const { stdout } = await execFileAsync(process.execPath, ["--experimental-strip-types", syncPath], {
        cwd: dir,
        encoding: "utf8",
        timeout: 15_000,
      });
      const trimmed = stdout.trim();
      const parsed = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
      this.store.setKv(`app_sync:${appId}`, JSON.stringify({ data: parsed, syncedAt: Date.now() }));
      return { ok: true, data: parsed };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async compileAppHtml(appId: string, theme: "limestone" | "basalt" = "limestone"): Promise<string> {
    const app = this.listApps().find((a) => a.id === appId);
    if (!app) throw new Error(`Custom app "${appId}" not found`);
    const dir = this.resolveAppDir(appId);
    const entryPath = join(dir, app.entryFile);
    const mtimeMs = statSync(entryPath).mtimeMs;
    const cacheKey = `${appId}:${theme}`;
    const cached = this.bundleCache.get(cacheKey);
    if (cached && cached.mtimeMs === mtimeMs) return cached.html;

    const palette =
      theme === "basalt"
        ? {
            bg: "#171412",
            surface: "#211D1A",
            elevated: "#2A2521",
            ink: "#F5EFE6",
            secondary: "#C4B9AD",
            muted: "#8D8378",
            border: "#3D352E",
            strong: "#E5DDD2",
            accent: "#E85D04",
            emerald: "#34D399",
            crimson: "#F87171",
          }
        : {
            bg: "#F5EFE6",
            surface: "#FFFDF9",
            elevated: "#FFFFFF",
            ink: "#1A1614",
            secondary: "#4A423C",
            muted: "#766D65",
            border: "#DDD3C5",
            strong: "#1A1614",
            accent: "#D95D24",
            emerald: "#157347",
            crimson: "#C1121F",
          };

    const bridgeScript = `
      <script>
        (function() {
          const pending = new Map();
          let seq = 1;
          window.addEventListener("message", (ev) => {
            const msg = ev.data;
            if (!msg || msg.source !== "neev-host" || !msg.reqId) return;
            const h = pending.get(msg.reqId);
            if (!h) return;
            pending.delete(msg.reqId);
            if (msg.error) h.reject(new Error(msg.error));
            else h.resolve(msg.result);
          });
          function callHost(method, params) {
            const reqId = "r_" + (seq++);
            return new Promise((resolve, reject) => {
              pending.set(reqId, { resolve, reject });
              window.parent.postMessage({ source: "neev-app", appId: ${JSON.stringify(appId)}, reqId, method, params }, "*");
              setTimeout(() => {
                if (pending.has(reqId)) {
                  pending.delete(reqId);
                  reject(new Error("Bridge timeout: " + method));
                }
              }, 10000);
            });
          }
          window.neevBridge = {
            appId: ${JSON.stringify(appId)},
            getState: () => callHost("getState"),
            setState: (state) => callHost("setState", { state }),
            sync: () => callHost("sync"),
            askKiran: (prompt) => callHost("askKiran", { prompt }),
            createTask: (title, priority) => callHost("createTask", { title, priority }),
          };
        })();
      </script>
    `;

    const baseStyles = `
      <style>
        :root {
          --bg: ${palette.bg};
          --surface: ${palette.surface};
          --elevated: ${palette.elevated};
          --ink: ${palette.ink};
          --secondary: ${palette.secondary};
          --muted: ${palette.muted};
          --border: ${palette.border};
          --strong: ${palette.strong};
          --accent: ${palette.accent};
          --emerald: ${palette.emerald};
          --crimson: ${palette.crimson};
        }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 16px;
          background: var(--bg);
          color: var(--ink);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
          font-size: 13.5px;
          line-height: 1.5;
        }
        .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .lbl { font-size: 10px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin-bottom: 4px; }
        .card { background: var(--surface); border: 1px solid var(--border); border-radius: 5px; padding: 14px; }
        .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 5px; padding: 10px 12px; }
        .kpi .val { font-size: 20px; font-weight: 800; font-family: ui-monospace, monospace; }
        .kpi .sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
        .btn { padding: 6px 11px; border-radius: 4px; border: 1.5px solid var(--strong); background: var(--elevated); color: var(--ink); font-weight: 700; font-size: 12px; cursor: pointer; box-shadow: 2px 2px 0 var(--strong); }
        .btn-accent { background: var(--accent); color: #FFFDF9; }
        input[type="text"], input[type="number"], textarea, select {
          padding: 6px 9px; border-radius: 4px; border: 1px solid var(--border); background: var(--elevated); color: var(--ink); font: inherit;
        }
      </style>
    `;

    let html: string;
    if (app.entryFile === "index.html") {
      const raw = readFileSync(entryPath, "utf8");
      html = raw.includes("</head>")
        ? raw.replace("</head>", `${baseStyles}${bridgeScript}</head>`)
        : `<!doctype html><html><head><meta charset="utf-8">${baseStyles}${bridgeScript}</head><body>${raw}</body></html>`;
    } else {
      const built = await esbuild.build({
        entryPoints: [entryPath],
        bundle: true,
        write: false,
        format: "iife",
        target: "es2022",
        loader: { ".tsx": "tsx", ".ts": "ts", ".jsx": "jsx", ".js": "js" },
      });
      const jsCode = built.outputFiles[0]?.text ?? "";
      const escapedJs = jsCode.replace(/<\/script>/gi, "<\\/script>");
      html = `<!doctype html><html><head><meta charset="utf-8">${baseStyles}${bridgeScript}</head><body><div id="root"></div><script>${escapedJs}</script></body></html>`;
    }

    this.bundleCache.set(cacheKey, { mtimeMs, html });
    return html;
  }
}
