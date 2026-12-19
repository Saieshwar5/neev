import type { OfficeReadResult } from "./office.ts";

export interface FileViewerOptions {
  rootId: string;
  relPath: string;
  name: string;
  ext: string;
  access: "ro" | "rw";
  rawUrl: string;
  saveApiUrl: string;
  textContent?: string;
  officeData?: OfficeReadResult;
  theme?: string;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp", ".ico", ".avif"]);
const MESH_3D_EXTS = new Set([".stl", ".obj"]);
const SHEET_EXTS = new Set([".csv", ".tsv"]);
const TEXT_CODE_EXTS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".log",
  ".json",
  ".jsonl",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".yaml",
  ".yml",
  ".toml",
  ".html",
  ".htm",
  ".css",
  ".sh",
  ".sql",
  ".xml",
  ".env",
  ".ini",
  ".conf",
  ".rs",
  ".go",
  ".c",
  ".cpp",
  ".h",
  ".java",
]);

export function isTextViewerExt(ext: string): boolean {
  const lower = ext.toLowerCase();
  return SHEET_EXTS.has(lower) || TEXT_CODE_EXTS.has(lower);
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function resolveTheme(theme?: string): "limestone" | "basalt" {
  return theme === "basalt" ? "basalt" : "limestone";
}

const SHARED_THEME_CSS = `
:root,
[data-theme="limestone"] {
  --bg: #F5EFE6;
  --rail: #EFE7DA;
  --surface: #FFFDF9;
  --elevated: #FFFFFF;
  --ink: #1A1614;
  --secondary: #4A423C;
  --muted: #766D65;
  --border: #DDD3C5;
  --strong: #1A1614;
  --accent: #D95D24;
  --accent-soft: rgba(217, 93, 36, 0.11);
  --emerald: #157347;
  --emerald-soft: rgba(21, 115, 71, 0.12);
  --crimson: #C1121F;
  --crimson-soft: rgba(193, 18, 31, 0.12);
  --turmeric: #B45309;
  --turmeric-soft: rgba(180, 83, 9, 0.13);
  --checker-a: #EDE5D8;
  --checker-b: #F7F2E9;
}
[data-theme="basalt"] {
  --bg: #171412;
  --rail: #1C1815;
  --surface: #211D1A;
  --elevated: #2A2521;
  --ink: #F5EFE6;
  --secondary: #C4B9AD;
  --muted: #8D8378;
  --border: #3D352E;
  --strong: #E5DDD2;
  --accent: #E85D04;
  --accent-soft: rgba(232, 93, 4, 0.18);
  --emerald: #34D399;
  --emerald-soft: rgba(52, 211, 153, 0.14);
  --crimson: #F87171;
  --crimson-soft: rgba(248, 113, 113, 0.14);
  --turmeric: #FBBF24;
  --turmeric-soft: rgba(251, 191, 36, 0.14);
  --checker-a: #24201C;
  --checker-b: #1B1815;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  font-size: 13.5px;
  line-height: 1.5;
  overflow: hidden;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace;
}
html.is-embedded .neev-topbar,
html.is-embedded .topbar {
  display: none !important;
}
html.is-embedded .neev-main,
html.is-embedded .office-body,
html.is-embedded .md-preview,
html.is-embedded .viewer-body,
html.is-embedded .doc-sheet {
  padding-bottom: 72px !important;
}
.neev-shell {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}
.neev-topbar {
  height: 46px;
  min-height: 46px;
  padding: 0 12px;
  background: var(--rail);
  border-bottom: 1.5px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  position: relative;
  z-index: 20;
}
.topbar-left, .topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.brand-mark {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  background: var(--accent);
  color: #FFFDF9;
  border: 1.5px solid var(--strong);
  box-shadow: 1.5px 1.5px 0 var(--strong);
  font-weight: 900;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  letter-spacing: -0.02em;
}
.path-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--secondary);
  font-size: 12px;
  max-width: 44vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.path-badge strong {
  color: var(--ink);
  font-weight: 700;
}
.access-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 3px;
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  flex-shrink: 0;
}
.access-pill.rw {
  background: var(--emerald-soft);
  color: var(--emerald);
  border: 1px solid var(--emerald);
}
.access-pill.ro {
  background: var(--turmeric-soft);
  color: var(--turmeric);
  border: 1px solid var(--turmeric);
}
.dirty-dot {
  display: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}
.dirty-dot.visible { display: inline-block; }
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 4px;
  border: 1.5px solid var(--strong);
  background: var(--elevated);
  color: var(--ink);
  font-weight: 700;
  font-size: 12px;
  cursor: pointer;
  text-decoration: none;
  box-shadow: 1.5px 1.5px 0 var(--strong);
  transition: transform 80ms ease, background 120ms ease;
  white-space: nowrap;
}
.btn:hover:not(:disabled) {
  transform: translate(-0.5px, -0.5px);
}
.btn:active:not(:disabled) {
  transform: translate(1px, 1px);
  box-shadow: none;
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  box-shadow: none;
}
.btn-accent {
  background: var(--accent);
  color: #FFFDF9;
}
.btn-subtle {
  border: 1px solid var(--border);
  box-shadow: none;
  background: var(--surface);
  color: var(--secondary);
}
.btn-subtle:hover:not(:disabled) {
  color: var(--ink);
  border-color: var(--strong);
}
.seg-group {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--surface);
}
.seg-btn {
  padding: 4px 9px;
  border: none;
  background: transparent;
  color: var(--secondary);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
.seg-btn.active {
  background: var(--ink);
  color: var(--surface);
}
.neev-stage {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.neev-toast {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 90;
  padding: 9px 14px;
  border-radius: 5px;
  border: 1.5px solid var(--strong);
  background: var(--surface);
  color: var(--ink);
  box-shadow: 3px 3px 0 var(--strong);
  font-size: 12.5px;
  font-weight: 700;
  opacity: 0;
  pointer-events: none;
  transform: translateY(8px);
  transition: opacity 150ms ease, transform 150ms ease;
}
.neev-toast.show {
  opacity: 1;
  transform: translateY(0);
}
.neev-toast.ok { border-color: var(--emerald); color: var(--emerald); }
.neev-toast.err { border-color: var(--crimson); color: var(--crimson); }

/* Ask Kiran Popover */
.kiran-popover {
  position: fixed;
  top: 52px;
  right: 12px;
  width: min(400px, calc(100vw - 24px));
  background: var(--surface);
  border: 1.5px solid var(--strong);
  border-radius: 6px;
  box-shadow: 4px 4px 0 var(--strong);
  padding: 12px;
  z-index: 80;
  display: none;
  flex-direction: column;
  gap: 8px;
}
.kiran-popover.open { display: flex; }
.kiran-popover textarea {
  width: 100%;
  min-height: 76px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--elevated);
  color: var(--ink);
  font: inherit;
}
.kiran-popover-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
`;

const SHARED_UI_SCRIPT = `
(function() {
  const rootEl = document.documentElement;
  const themeBtn = document.getElementById("btn-theme");
  const toastEl = document.getElementById("neev-toast");
  let toastTimer = null;

  window.__neevToast = function(msg, kind) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.className = "neev-toast show" + (kind ? " " + kind : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.className = "neev-toast";
    }, 2800);
  };

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = rootEl.getAttribute("data-theme") === "basalt" ? "limestone" : "basalt";
      rootEl.setAttribute("data-theme", next);
      themeBtn.textContent = next === "basalt" ? "Limestone" : "Basalt";
      try { localStorage.setItem("neev.viewer.theme", next); } catch {}
    });
  }

  const askBtn = document.getElementById("btn-ask-kiran");
  const pop = document.getElementById("kiran-popover");
  const askInput = document.getElementById("kiran-prompt-input");
  const askSend = document.getElementById("btn-kiran-send");
  const askClose = document.getElementById("btn-kiran-close");

  if (askBtn && pop) {
    askBtn.addEventListener("click", () => {
      pop.classList.toggle("open");
      if (pop.classList.contains("open") && askInput) askInput.focus();
    });
  }
  if (askClose && pop) {
    askClose.addEventListener("click", () => pop.classList.remove("open"));
  }
  if (askSend && askInput && pop) {
    askSend.addEventListener("click", async () => {
      const q = askInput.value.trim();
      if (!q) return;
      const ctxLabel = pop.getAttribute("data-context") || "";
      const prompt = ctxLabel ? "[File: " + ctxLabel + "]\\n" + q : q;
      askSend.disabled = true;
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ source: "neev-viewer", method: "askKiran", prompt }, "*");
        }
        const resp = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: prompt }),
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}));
          throw new Error(errData.error || "Request failed (" + resp.status + ")");
        }
        askInput.value = "";
        pop.classList.remove("open");
        window.__neevToast("Sent to Kiran", "ok");
      } catch (err) {
        window.__neevToast("Ask Kiran failed: " + (err && err.message ? err.message : String(err)), "err");
      } finally {
        askSend.disabled = false;
      }
    });
  }
})();
`;

function renderTopBar(params: {
  rootId: string;
  relPath: string;
  name: string;
  access: "ro" | "rw";
  rawUrl: string;
  theme: "limestone" | "basalt";
  extraControlsHtml?: string;
  showSaveCopy?: boolean;
}): string {
  const accessLabel = params.access === "rw" ? "RW" : "RO · Read-Only";
  const saveCopyHtml =
    params.showSaveCopy !== false
      ? `<a class="btn btn-subtle" href="${escapeHtml(params.rawUrl)}" download="${escapeHtml(params.name)}">Save Copy</a>`
      : "";
  return `
  <script>if(window.self!==window.top){document.documentElement.classList.add("is-embedded");try{var pt=window.parent.document.documentElement.getAttribute("data-theme");if(pt)document.documentElement.setAttribute("data-theme",pt);}catch(e){}}</script>
  <header class="neev-topbar">
    <div class="topbar-left">
      <span class="brand-mark" title="Neev Drive">N</span>
      <span class="path-badge mono" title="${escapeHtml(params.rootId)}/${escapeHtml(params.relPath)}">
        <span>${escapeHtml(params.rootId)}/</span><strong>${escapeHtml(params.relPath)}</strong>
      </span>
      <span class="access-pill ${params.access}" data-access="${params.access}">${accessLabel}</span>
      <span id="dirty-dot" class="dirty-dot" title="Unsaved changes"></span>
    </div>
    <div class="topbar-right">
      ${params.extraControlsHtml ?? ""}
      ${saveCopyHtml}
      <button type="button" class="btn btn-accent" id="btn-ask-kiran">Ask Kiran</button>
      <button type="button" class="btn btn-subtle" id="btn-theme">${params.theme === "basalt" ? "Limestone" : "Basalt"}</button>
    </div>
  </header>
  <aside id="kiran-popover" class="kiran-popover" data-context="${escapeHtml(params.rootId)}/${escapeHtml(params.relPath)}">
    <div class="kiran-popover-head">
      <span>Ask Kiran about ${escapeHtml(params.name)}</span>
      <button type="button" class="btn btn-subtle" id="btn-kiran-close" style="padding:2px 6px;font-size:11px;">×</button>
    </div>
    <textarea id="kiran-prompt-input" placeholder="Summarize key numbers, find issues, or suggest edits..."></textarea>
    <div style="display:flex;justify-content:flex-end;gap:6px;">
      <button type="button" class="btn btn-accent" id="btn-kiran-send">Send to Kiran ↳</button>
    </div>
  </aside>
  `;
}

function renderPdfViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const pdfSrc = `${opts.rawUrl}#toolbar=1`;
  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Viewer</title>
  <style>
    ${SHARED_THEME_CSS}
    .pdf-frame {
      width: 100%;
      height: 100%;
      border: none;
      background: #2B2724;
      display: block;
    }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="pdf">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
    })}
    <main class="neev-stage">
      <iframe class="pdf-frame" src="${escapeHtml(pdfSrc)}" title="${escapeHtml(opts.name)}"></iframe>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
</body>
</html>`;
}

function renderSheetViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const isReadOnly = opts.access !== "rw";
  const delimiter = opts.ext.toLowerCase() === ".tsv" ? "\t" : ",";
  const config = {
    rootId: opts.rootId,
    relPath: opts.relPath,
    name: opts.name,
    ext: opts.ext.toLowerCase(),
    access: opts.access,
    saveApiUrl: opts.saveApiUrl,
    delimiter,
    content: opts.textContent ?? "",
  };

  const extraControls = `
    <button type="button" class="btn btn-subtle" id="btn-add-row" ${isReadOnly ? "disabled" : ""}>+ Row</button>
    <button type="button" class="btn btn-subtle" id="btn-add-col" ${isReadOnly ? "disabled" : ""}>+ Col</button>
    <button type="button" class="btn btn-accent" id="btn-save" ${isReadOnly ? "disabled" : ""}>Save</button>
  `;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Sheet</title>
  <style>
    ${SHARED_THEME_CSS}
    .sheet-subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 12px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      font-size: 12px;
    }
    .sheet-search {
      padding: 4px 9px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--elevated);
      color: var(--ink);
      font: inherit;
      width: 240px;
      max-width: 45vw;
    }
    .sheet-meta {
      color: var(--muted);
      font-size: 11.5px;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .sheet-wrap {
      flex: 1;
      overflow: auto;
      background: var(--bg);
      padding: 10px 12px 24px;
    }
    table.sheet-grid {
      border-collapse: separate;
      border-spacing: 0;
      width: max-content;
      min-width: 100%;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 5px;
      font-size: 13px;
    }
    .sheet-grid th, .sheet-grid td {
      border-right: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
      padding: 0;
      min-width: 110px;
      max-width: 420px;
      vertical-align: top;
    }
    .sheet-grid thead th {
      position: sticky;
      top: 0;
      z-index: 5;
      background: var(--rail);
      font-weight: 800;
      text-align: left;
    }
    .sheet-grid .row-num {
      min-width: 44px;
      width: 44px;
      text-align: center;
      padding: 6px 6px;
      color: var(--muted);
      background: var(--rail);
      font-size: 11px;
      user-select: none;
      position: sticky;
      left: 0;
      z-index: 3;
    }
    .sheet-grid thead .row-num { z-index: 6; }
    .cell-input {
      width: 100%;
      min-height: 31px;
      padding: 6px 9px;
      border: 2px solid transparent;
      background: transparent;
      color: var(--ink);
      font: inherit;
      outline: none;
    }
    .cell-input:focus {
      border-color: var(--accent);
      background: var(--elevated);
    }
    .cell-input[readonly] {
      cursor: default;
    }
    .sheet-grid tbody tr:hover td {
      background: var(--accent-soft);
    }
    .row-del-btn {
      border: none;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      font-size: 12px;
      padding: 0 3px;
    }
    .row-del-btn:hover { color: var(--crimson); }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="spreadsheet">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
      extraControlsHtml: extraControls,
    })}
    <div class="sheet-subbar">
      <input id="sheet-filter" class="sheet-search" type="search" placeholder="Filter rows..." />
      <div class="sheet-meta mono">
        <span id="sheet-dims">0 rows × 0 cols</span>
        <span>${opts.ext.toLowerCase() === ".tsv" ? "TSV (tab)" : "CSV (comma)"}</span>
        ${isReadOnly ? '<span style="color:var(--turmeric);font-weight:700;">Read-Only Mount</span>' : "<span>Click any cell to edit · Ctrl+S to save</span>"}
      </div>
    </div>
    <main class="neev-stage">
      <div class="sheet-wrap">
        <table class="sheet-grid" id="sheet-grid">
          <thead id="sheet-head"></thead>
          <tbody id="sheet-body"></tbody>
        </table>
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const CFG = ${safeJsonForScript(config)};
      const readOnly = CFG.access !== "rw";
      const sep = CFG.delimiter;
      let dirty = false;
      let filterText = "";

      function parseDelimited(text, delimiter) {
        const rows = [];
        let row = [];
        let field = "";
        let inQuotes = false;
        let i = 0;
        while (i < text.length) {
          const ch = text[i];
          if (inQuotes) {
            if (ch === '"') {
              if (text[i + 1] === '"') {
                field += '"';
                i += 2;
              } else {
                inQuotes = false;
                i += 1;
              }
            } else {
              field += ch;
              i += 1;
            }
          } else {
            if (ch === '"') {
              inQuotes = true;
              i += 1;
            } else if (ch === delimiter) {
              row.push(field);
              field = "";
              i += 1;
            } else if (ch === "\\r") {
              row.push(field);
              rows.push(row);
              row = [];
              field = "";
              i += text[i + 1] === "\\n" ? 2 : 1;
            } else if (ch === "\\n") {
              row.push(field);
              rows.push(row);
              row = [];
              field = "";
              i += 1;
            } else {
              field += ch;
              i += 1;
            }
          }
        }
        if (field.length > 0 || row.length > 0) {
          row.push(field);
          rows.push(row);
        }
        if (rows.length === 0) return [["Column 1", "Column 2"], ["", ""]];
        const maxCols = Math.max(1, ...rows.map((r) => r.length));
        return rows.map((r) => {
          const copy = r.slice();
          while (copy.length < maxCols) copy.push("");
          return copy;
        });
      }

      function serializeDelimited(rows, delimiter) {
        return rows.map((row) =>
          row.map((val) => {
            const s = String(val ?? "");
            if (s.includes(delimiter) || s.includes('"') || s.includes("\\n") || s.includes("\\r")) {
              return '"' + s.replace(/"/g, '""') + '"';
            }
            return s;
          }).join(delimiter)
        ).join("\\n") + "\\n";
      }

      let grid = parseDelimited(CFG.content, sep);
      const thead = document.getElementById("sheet-head");
      const tbody = document.getElementById("sheet-body");
      const dimsEl = document.getElementById("sheet-dims");
      const dirtyDot = document.getElementById("dirty-dot");
      const saveBtn = document.getElementById("btn-save");
      const addRowBtn = document.getElementById("btn-add-row");
      const addColBtn = document.getElementById("btn-add-col");
      const filterInput = document.getElementById("sheet-filter");

      function markDirty(state) {
        dirty = state;
        if (dirtyDot) dirtyDot.classList.toggle("visible", dirty);
      }

      function renderGrid() {
        const colCount = grid[0] ? grid[0].length : 0;
        const dataRows = Math.max(0, grid.length - 1);
        if (dimsEl) dimsEl.textContent = dataRows + " rows × " + colCount + " cols";

        thead.innerHTML = "";
        const htr = document.createElement("tr");
        const corner = document.createElement("th");
        corner.className = "row-num mono";
        corner.textContent = "#";
        htr.appendChild(corner);

        const headerRow = grid[0] || [];
        headerRow.forEach((cell, cIdx) => {
          const th = document.createElement("th");
          const inp = document.createElement("input");
          inp.className = "cell-input";
          inp.style.fontWeight = "800";
          inp.value = cell;
          if (readOnly) inp.readOnly = true;
          inp.dataset.row = "0";
          inp.dataset.col = String(cIdx);
          inp.addEventListener("input", () => {
            grid[0][cIdx] = inp.value;
            markDirty(true);
          });
          th.appendChild(inp);
          htr.appendChild(th);
        });
        thead.appendChild(htr);

        tbody.innerHTML = "";
        const needle = filterText.trim().toLowerCase();
        for (let rIdx = 1; rIdx < grid.length; rIdx++) {
          const row = grid[rIdx];
          if (needle && !row.some((c) => String(c).toLowerCase().includes(needle))) continue;
          const tr = document.createElement("tr");
          const numTd = document.createElement("td");
          numTd.className = "row-num mono";
          numTd.textContent = String(rIdx);
          if (!readOnly) {
            const del = document.createElement("button");
            del.type = "button";
            del.className = "row-del-btn";
            del.title = "Delete row";
            del.textContent = "×";
            del.addEventListener("click", () => {
              grid.splice(rIdx, 1);
              markDirty(true);
              renderGrid();
            });
            numTd.appendChild(document.createTextNode(" "));
            numTd.appendChild(del);
          }
          tr.appendChild(numTd);

          row.forEach((cell, cIdx) => {
            const td = document.createElement("td");
            const inp = document.createElement("input");
            inp.className = "cell-input";
            inp.value = cell;
            if (readOnly) inp.readOnly = true;
            inp.dataset.row = String(rIdx);
            inp.dataset.col = String(cIdx);
            inp.addEventListener("input", () => {
              grid[rIdx][cIdx] = inp.value;
              markDirty(true);
            });
            inp.addEventListener("keydown", (ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                const next = tbody.querySelector('input[data-row="' + (rIdx + 1) + '"][data-col="' + cIdx + '"]');
                if (next) next.focus();
              }
            });
            td.appendChild(inp);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
      }

      async function saveSheet() {
        if (readOnly) {
          window.__neevToast("Cannot save: file is mounted read-only (RO).", "err");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
          const content = serializeDelimited(grid, sep);
          const resp = await fetch(CFG.saveApiUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              rootId: CFG.rootId,
              relPath: CFG.relPath,
              content,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.error || "Save failed (" + resp.status + ")");
          markDirty(false);
          window.__neevToast("Saved " + CFG.name, "ok");
        } catch (err) {
          window.__neevToast("Save failed: " + (err && err.message ? err.message : String(err)), "err");
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = "Save";
        }
      }

      if (addRowBtn) {
        addRowBtn.addEventListener("click", () => {
          if (readOnly) return;
          const cols = Math.max(1, grid[0] ? grid[0].length : 1);
          grid.push(new Array(cols).fill(""));
          markDirty(true);
          renderGrid();
          const lastRow = grid.length - 1;
          const firstCell = tbody.querySelector('input[data-row="' + lastRow + '"][data-col="0"]');
          if (firstCell) firstCell.focus();
        });
      }

      if (addColBtn) {
        addColBtn.addEventListener("click", () => {
          if (readOnly) return;
          const nextIdx = (grid[0] ? grid[0].length : 0) + 1;
          grid[0].push("Column " + nextIdx);
          for (let i = 1; i < grid.length; i++) grid[i].push("");
          markDirty(true);
          renderGrid();
        });
      }

      if (saveBtn) saveBtn.addEventListener("click", saveSheet);
      if (filterInput) {
        filterInput.addEventListener("input", () => {
          filterText = filterInput.value;
          renderGrid();
        });
      }

      window.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          saveSheet();
        }
      });

      renderGrid();
    })();
  </script>
</body>
</html>`;
}

function renderTextCodeViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const isReadOnly = opts.access !== "rw";
  const ext = opts.ext.toLowerCase();
  const isMarkdown = ext === ".md" || ext === ".markdown";
  const isJson = ext === ".json";
  const config = {
    rootId: opts.rootId,
    relPath: opts.relPath,
    name: opts.name,
    ext,
    isMarkdown,
    isJson,
    access: opts.access,
    saveApiUrl: opts.saveApiUrl,
    content: opts.textContent ?? "",
  };

  const extraControls = `
    <div class="seg-group" role="tablist" aria-label="View mode">
      <button type="button" class="seg-btn active" id="tab-preview" role="tab" aria-selected="true">Preview</button>
      <button type="button" class="seg-btn" id="tab-edit" role="tab" aria-selected="false">Edit</button>
    </div>
    ${isJson && !isReadOnly ? '<button type="button" class="btn btn-subtle" id="btn-format-json">Format JSON</button>' : ""}
    <button type="button" class="btn btn-accent" id="btn-save" ${isReadOnly ? "disabled" : ""}>Save</button>
  `;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Editor</title>
  <style>
    ${SHARED_THEME_CSS}
    .doc-pane {
      flex: 1;
      overflow: auto;
      padding: 20px 24px 48px;
      background: var(--bg);
    }
    .doc-sheet {
      max-width: 960px;
      margin: 0 auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 24px 28px;
      min-height: calc(100vh - 108px);
    }
    .md-body h1, .md-body h2, .md-body h3, .md-body h4 {
      margin-top: 1.3em;
      margin-bottom: 0.5em;
      line-height: 1.25;
      color: var(--ink);
    }
    .md-body h1 { font-size: 24px; border-bottom: 1.5px solid var(--border); padding-bottom: 6px; margin-top: 0; }
    .md-body h2 { font-size: 19px; }
    .md-body h3 { font-size: 15.5px; }
    .md-body p { margin: 0.7em 0; color: var(--secondary); }
    .md-body code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.9em;
      padding: 1px 5px;
      border-radius: 3px;
      background: var(--rail);
      color: var(--accent);
    }
    .md-body pre {
      background: var(--rail);
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 12px 14px;
      overflow-x: auto;
    }
    .md-body pre code {
      background: transparent;
      color: var(--ink);
      padding: 0;
    }
    .md-body blockquote {
      margin: 10px 0;
      padding: 6px 14px;
      border-left: 3px solid var(--accent);
      background: var(--accent-soft);
      color: var(--secondary);
    }
    .md-body table {
      border-collapse: collapse;
      width: 100%;
      margin: 12px 0;
      font-size: 13px;
    }
    .md-body th, .md-body td {
      border: 1px solid var(--border);
      padding: 6px 10px;
      text-align: left;
    }
    .md-body th { background: var(--rail); font-weight: 700; }
    .md-body ul, .md-body ol { padding-left: 22px; color: var(--secondary); }
    .md-body hr { border: none; border-top: 1px solid var(--border); margin: 18px 0; }
    .md-body a { color: var(--accent); }

    .code-table {
      width: 100%;
      border-collapse: collapse;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
      line-height: 1.55;
    }
    .code-table td.ln {
      width: 48px;
      padding: 0 10px 0 0;
      text-align: right;
      color: var(--muted);
      user-select: none;
      vertical-align: top;
      border-right: 1px solid var(--border);
    }
    .code-table td.code-line {
      padding: 0 0 0 14px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .tok-kw { color: var(--accent); font-weight: 700; }
    .tok-str { color: var(--emerald); }
    .tok-num { color: var(--turmeric); }
    .tok-cmt { color: var(--muted); font-style: italic; }
    .tok-key { color: var(--accent); }

    .editor-pane {
      flex: 1;
      display: none;
      flex-direction: column;
      min-height: 0;
      background: var(--surface);
    }
    .editor-pane.active { display: flex; }
    .doc-pane.hidden { display: none; }
    #code-editor {
      flex: 1;
      width: 100%;
      border: none;
      outline: none;
      resize: none;
      padding: 18px 22px;
      background: var(--surface);
      color: var(--ink);
      font-family: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace;
      font-size: 13px;
      line-height: 1.6;
      tab-size: 2;
    }
    .editor-footer {
      height: 30px;
      padding: 0 14px;
      background: var(--rail);
      border-top: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="${isMarkdown ? "markdown" : "code"}">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
      extraControlsHtml: extraControls,
    })}
    <main class="neev-stage">
      <section id="preview-pane" class="doc-pane">
        <div id="preview-content" class="doc-sheet ${isMarkdown ? "md-body" : ""}"></div>
      </section>
      <section id="editor-pane" class="editor-pane">
        <textarea id="code-editor" spellcheck="false" ${isReadOnly ? "readonly" : ""}></textarea>
        <div class="editor-footer mono">
          <span id="editor-stats">0 lines · 0 chars</span>
          <span>${isReadOnly ? "Read-Only Mount (saving disabled)" : "Ctrl+S / Cmd+S to save"}</span>
        </div>
      </section>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const CFG = ${safeJsonForScript(config)};
      const readOnly = CFG.access !== "rw";
      let content = CFG.content;
      let dirty = false;

      const previewPane = document.getElementById("preview-pane");
      const previewContent = document.getElementById("preview-content");
      const editorPane = document.getElementById("editor-pane");
      const editor = document.getElementById("code-editor");
      const statsEl = document.getElementById("editor-stats");
      const tabPreview = document.getElementById("tab-preview");
      const tabEdit = document.getElementById("tab-edit");
      const saveBtn = document.getElementById("btn-save");
      const fmtBtn = document.getElementById("btn-format-json");
      const dirtyDot = document.getElementById("dirty-dot");

      function esc(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
      }

      function renderMarkdown(md) {
        const lines = md.replace(/\\r\\n/g, "\\n").split("\\n");
        const out = [];
        let inCode = false;
        let codeLines = [];
        let inUl = false;
        let inOl = false;

        function closeLists() {
          if (inUl) { out.push("</ul>"); inUl = false; }
          if (inOl) { out.push("</ol>"); inOl = false; }
        }

        function inlineFmt(raw) {
          let s = esc(raw);
          s = s.replace(/\`([^\`]+)\`/g, "<code>$1</code>");
          s = s.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
          s = s.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
          s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
          s = s.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
          return s;
        }

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line.trim().startsWith("\`\`\`")) {
            closeLists();
            if (!inCode) {
              inCode = true;
              codeLines = [];
            } else {
              out.push("<pre><code>" + esc(codeLines.join("\\n")) + "</code></pre>");
              inCode = false;
            }
            continue;
          }
          if (inCode) {
            codeLines.push(line);
            continue;
          }
          if (/^\\s*---+$/.test(line) || /^\\s*\\*\\*\\*+$/.test(line)) {
            closeLists();
            out.push("<hr />");
            continue;
          }
          const hMatch = /^(#{1,6})\\s+(.+)$/.exec(line);
          if (hMatch) {
            closeLists();
            const lvl = hMatch[1].length;
            out.push("<h" + lvl + ">" + inlineFmt(hMatch[2]) + "</h" + lvl + ">");
            continue;
          }
          if (line.trim().startsWith("> ")) {
            closeLists();
            out.push("<blockquote>" + inlineFmt(line.trim().slice(2)) + "</blockquote>");
            continue;
          }
          const ulMatch = /^\\s*[-*+]\\s+(.+)$/.exec(line);
          if (ulMatch) {
            if (inOl) { out.push("</ol>"); inOl = false; }
            if (!inUl) { out.push("<ul>"); inUl = true; }
            const item = ulMatch[1]
              .replace(/^\\[x\\]\\s+/i, "☑ ")
              .replace(/^\\[ \\]\\s+/, "☐ ");
            out.push("<li>" + inlineFmt(item) + "</li>");
            continue;
          }
          const olMatch = /^\\s*\\d+\\.\\s+(.+)$/.exec(line);
          if (olMatch) {
            if (inUl) { out.push("</ul>"); inUl = false; }
            if (!inOl) { out.push("<ol>"); inOl = true; }
            out.push("<li>" + inlineFmt(olMatch[1]) + "</li>");
            continue;
          }
          if (!line.trim()) {
            closeLists();
            continue;
          }
          closeLists();
          out.push("<p>" + inlineFmt(line) + "</p>");
        }
        if (inCode) out.push("<pre><code>" + esc(codeLines.join("\\n")) + "</code></pre>");
        closeLists();
        return out.join("\\n") || '<p style="color:var(--muted);">(Empty document)</p>';
      }

      function highlightLine(raw, ext) {
        let s = esc(raw);
        if (ext === ".json") {
          s = s.replace(/(&quot;(?:(?!&quot;).)*?&quot;)(\\s*:)/g, '<span class="tok-key">$1</span>$2');
          s = s.replace(/:\\s*(&quot;(?:(?!&quot;).)*?&quot;)/g, ': <span class="tok-str">$1</span>');
          s = s.replace(/\\b(true|false|null)\\b/g, '<span class="tok-kw">$1</span>');
          s = s.replace(/\\b(-?\\d+(?:\\.\\d+)?)\\b/g, '<span class="tok-num">$1</span>');
          return s;
        }
        if (/^\\s*(\\/\\/|#|--)/.test(raw)) {
          return '<span class="tok-cmt">' + s + "</span>";
        }
        s = s.replace(/(&quot;(?:(?!&quot;).)*?&quot;|&#39;(?:(?!&#39;).)*?&#39;)/g, '<span class="tok-str">$1</span>');
        if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".go", ".rs", ".css", ".sql"].includes(ext)) {
          s = s.replace(
            /\\b(import|export|from|const|let|var|function|return|async|await|class|interface|type|if|else|for|while|try|catch|def|class|elif|with|as|pass|True|False|None|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE)\\b/g,
            '<span class="tok-kw">$1</span>'
          );
        }
        if ([".yaml", ".yml", ".toml"].includes(ext)) {
          s = s.replace(/^(\\s*[A-Za-z0-9_.-]+)(\\s*[:=])/g, '<span class="tok-key">$1</span>$2');
        }
        s = s.replace(/\\b(\\d+(?:\\.\\d+)?)\\b/g, '<span class="tok-num">$1</span>');
        return s;
      }

      function renderPreview() {
        if (CFG.isMarkdown) {
          previewContent.innerHTML = renderMarkdown(content);
        } else {
          const lines = content.replace(/\\r\\n/g, "\\n").split("\\n");
          const rows = lines.map((ln, idx) =>
            '<tr><td class="ln">' + (idx + 1) + '</td><td class="code-line">' + (highlightLine(ln, CFG.ext) || " ") + "</td></tr>"
          ).join("");
          previewContent.innerHTML = '<table class="code-table"><tbody>' + rows + "</tbody></table>";
        }
      }

      function updateStats() {
        const lines = content.length ? content.split("\\n").length : 0;
        statsEl.textContent = lines + " lines · " + content.length + " chars";
      }

      function setMode(mode) {
        const editing = mode === "edit";
        tabPreview.classList.toggle("active", !editing);
        tabEdit.classList.toggle("active", editing);
        tabPreview.setAttribute("aria-selected", String(!editing));
        tabEdit.setAttribute("aria-selected", String(editing));
        previewPane.classList.toggle("hidden", editing);
        editorPane.classList.toggle("active", editing);
        if (!editing) renderPreview();
        else editor.focus();
      }

      async function saveText() {
        if (readOnly) {
          window.__neevToast("Cannot save: mounted read-only (RO).", "err");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
          const resp = await fetch(CFG.saveApiUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              rootId: CFG.rootId,
              relPath: CFG.relPath,
              content,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.error || "Save failed (" + resp.status + ")");
          dirty = false;
          if (dirtyDot) dirtyDot.classList.remove("visible");
          renderPreview();
          window.__neevToast("Saved " + CFG.name, "ok");
        } catch (err) {
          window.__neevToast("Save failed: " + (err && err.message ? err.message : String(err)), "err");
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = "Save";
        }
      }

      editor.value = content;
      updateStats();
      renderPreview();

      editor.addEventListener("input", () => {
        content = editor.value;
        dirty = true;
        if (dirtyDot) dirtyDot.classList.add("visible");
        updateStats();
      });

      editor.addEventListener("keydown", (ev) => {
        if (ev.key === "Tab" && !readOnly) {
          ev.preventDefault();
          const start = editor.selectionStart;
          const end = editor.selectionEnd;
          editor.value = editor.value.slice(0, start) + "  " + editor.value.slice(end);
          editor.selectionStart = editor.selectionEnd = start + 2;
          content = editor.value;
          dirty = true;
          if (dirtyDot) dirtyDot.classList.add("visible");
          updateStats();
        }
      });

      tabPreview.addEventListener("click", () => setMode("preview"));
      tabEdit.addEventListener("click", () => setMode("edit"));
      if (saveBtn) saveBtn.addEventListener("click", saveText);
      if (fmtBtn) {
        fmtBtn.addEventListener("click", () => {
          try {
            content = JSON.stringify(JSON.parse(content), null, 2) + "\\n";
            editor.value = content;
            dirty = true;
            if (dirtyDot) dirtyDot.classList.add("visible");
            updateStats();
            renderPreview();
            window.__neevToast("Formatted JSON", "ok");
          } catch (err) {
            window.__neevToast("Invalid JSON: " + (err && err.message ? err.message : String(err)), "err");
          }
        });
      }

      window.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          saveText();
        }
      });
    })();
  </script>
</body>
</html>`;
}

function renderImageViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const extraControls = `
    <div class="seg-group">
      <button type="button" class="seg-btn" id="btn-zoom-out" title="Zoom out">−</button>
      <button type="button" class="seg-btn mono" id="btn-zoom-reset" title="Reset zoom">Fit</button>
      <button type="button" class="seg-btn" id="btn-zoom-in" title="Zoom in">+</button>
    </div>
    <span id="img-dims" class="path-badge mono" style="max-width:none;">Loading dimensions...</span>
  `;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Studio Image</title>
  <style>
    ${SHARED_THEME_CSS}
    .canvas-stage {
      flex: 1;
      overflow: auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background-image:
        linear-gradient(45deg, var(--checker-a) 25%, transparent 25%),
        linear-gradient(-45deg, var(--checker-a) 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, var(--checker-a) 75%),
        linear-gradient(-45deg, transparent 75%, var(--checker-a) 75%);
      background-size: 20px 20px;
      background-position: 0 0, 0 10px, 10px -10px, -10px 0px;
      background-color: var(--checker-b);
    }
    .studio-img {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
      border: 1.5px solid var(--border);
      border-radius: 4px;
      background: var(--surface);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.14);
      transform-origin: center center;
      transition: transform 90ms ease-out;
      user-select: none;
    }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="image">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
      extraControlsHtml: extraControls,
    })}
    <main class="neev-stage">
      <div class="canvas-stage" id="canvas-stage">
        <img id="studio-img" class="studio-img" src="${escapeHtml(opts.rawUrl)}" alt="${escapeHtml(opts.name)}" />
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const img = document.getElementById("studio-img");
      const dims = document.getElementById("img-dims");
      const zoomIn = document.getElementById("btn-zoom-in");
      const zoomOut = document.getElementById("btn-zoom-out");
      const zoomReset = document.getElementById("btn-zoom-reset");
      const stage = document.getElementById("canvas-stage");
      let scale = 1;
      let fitMode = true;

      function applyZoom() {
        if (fitMode) {
          img.style.maxWidth = "100%";
          img.style.maxHeight = "100%";
          img.style.transform = "scale(1)";
          zoomReset.textContent = "Fit";
        } else {
          img.style.maxWidth = "none";
          img.style.maxHeight = "none";
          img.style.transform = "scale(" + scale.toFixed(2) + ")";
          zoomReset.textContent = Math.round(scale * 100) + "%";
        }
      }

      function updateDimensions() {
        if (img.naturalWidth && img.naturalHeight) {
          dims.textContent = img.naturalWidth + " × " + img.naturalHeight + " px";
        } else {
          dims.textContent = "Vector / Image";
        }
      }

      img.addEventListener("load", updateDimensions);
      if (img.complete) updateDimensions();

      zoomIn.addEventListener("click", () => {
        fitMode = false;
        scale = Math.min(8, scale * 1.25);
        applyZoom();
      });
      zoomOut.addEventListener("click", () => {
        fitMode = false;
        scale = Math.max(0.15, scale / 1.25);
        applyZoom();
      });
      zoomReset.addEventListener("click", () => {
        if (fitMode) {
          fitMode = false;
          scale = 1;
        } else {
          fitMode = true;
          scale = 1;
        }
        applyZoom();
      });
      stage.addEventListener("wheel", (ev) => {
        if (!ev.ctrlKey && !ev.metaKey) return;
        ev.preventDefault();
        fitMode = false;
        scale = ev.deltaY < 0 ? Math.min(8, scale * 1.15) : Math.max(0.15, scale / 1.15);
        applyZoom();
      }, { passive: false });
    })();
  </script>
</body>
</html>`;
}

function renderMetadataCardViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const badgeExt = (opts.ext.replace(/^\./, "") || "FILE").toUpperCase().slice(0, 6);
  const downloadHref = `${opts.rawUrl}${opts.rawUrl.includes("?") ? "&" : "?"}download=1`;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Drive</title>
  <style>
    ${SHARED_THEME_CSS}
    .meta-stage {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .meta-card {
      width: min(480px, 100%);
      background: var(--surface);
      border: 1.5px solid var(--strong);
      border-radius: 6px;
      box-shadow: 4px 4px 0 var(--strong);
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .ext-chip {
      width: 56px;
      height: 56px;
      border-radius: 6px;
      background: var(--accent-soft);
      border: 1.5px solid var(--accent);
      color: var(--accent);
      font-weight: 900;
      font-size: 13px;
      display: flex;
      align-items: center;
      justify-content: center;
      letter-spacing: 0.04em;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: 96px 1fr;
      gap: 6px 10px;
      font-size: 12.5px;
      padding: 12px;
      border-radius: 4px;
      background: var(--rail);
      border: 1px solid var(--border);
    }
    .meta-key { color: var(--muted); font-weight: 700; }
    .meta-val { color: var(--ink); word-break: break-all; }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="binary">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
      showSaveCopy: false,
    })}
    <main class="neev-stage">
      <div class="meta-stage">
        <section class="meta-card">
          <div style="display:flex;align-items:center;gap:14px;">
            <div class="ext-chip mono">${escapeHtml(badgeExt)}</div>
            <div style="min-width:0;">
              <h1 style="margin:0;font-size:18px;font-weight:800;word-break:break-word;">${escapeHtml(opts.name)}</h1>
              <div style="font-size:12px;color:var(--muted);margin-top:2px;">Binary or unsupported preview format</div>
            </div>
          </div>
          <div class="meta-grid mono">
            <div class="meta-key">Root</div>
            <div class="meta-val">${escapeHtml(opts.rootId)}</div>
            <div class="meta-key">Path</div>
            <div class="meta-val">${escapeHtml(opts.relPath)}</div>
            <div class="meta-key">Extension</div>
            <div class="meta-val">${escapeHtml(opts.ext || "(none)")}</div>
            <div class="meta-key">Access</div>
            <div class="meta-val">${opts.access === "rw" ? "Read / Write (rw)" : "Read-Only (ro)"}</div>
          </div>
          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <a class="btn btn-accent" href="${escapeHtml(downloadHref)}" download="${escapeHtml(opts.name)}">Download File</a>
          </div>
        </section>
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
</body>
</html>`;
}

function render3dMeshViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const title = `${opts.name} — Neev 3D Viewer`;
  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    ${SHARED_THEME_CSS}
    .cad-stage {
      position: relative;
      flex: 1;
      min-height: 0;
      background: radial-gradient(circle at 50% 35%, #23201D 0%, #141210 100%);
      overflow: hidden;
      user-select: none;
    }
    #cad-canvas {
      width: 100%;
      height: 100%;
      display: block;
      cursor: grab;
    }
    #cad-canvas:active { cursor: grabbing; }
    .cad-hud-top {
      position: absolute;
      top: 12px;
      left: 12px;
      right: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      pointer-events: none;
    }
    .cad-pill-group {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      pointer-events: auto;
    }
    .cad-pill {
      padding: 4px 9px;
      border-radius: 4px;
      border: 1px solid rgba(255,255,255,0.16);
      background: rgba(24, 21, 18, 0.82);
      color: #F5EFE6;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      backdrop-filter: blur(6px);
    }
    .cad-pill:hover { border-color: #D95D24; }
    .cad-pill.active { background: #D95D24; border-color: #D95D24; color: #fff; }
    .cad-hud-bottom {
      position: absolute;
      bottom: 12px;
      left: 12px;
      right: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      pointer-events: none;
    }
    .cad-readout {
      padding: 5px 10px;
      border-radius: 4px;
      border: 1px solid rgba(255,255,255,0.14);
      background: rgba(24, 21, 18, 0.84);
      color: #E5DDD2;
      font-size: 11px;
      pointer-events: auto;
    }
    .swatch {
      width: 16px;
      height: 16px;
      border-radius: 999px;
      border: 1.5px solid rgba(255,255,255,0.5);
      cursor: pointer;
    }
    .swatch.active { box-shadow: 0 0 0 2px #D95D24; }
    .cad-loading {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #F5EFE6;
      font-weight: 700;
      font-size: 13px;
      pointer-events: none;
    }
  </style>
</head>
<body data-viewer-kind="3d">
  <div class="neev-shell">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
      showSaveCopy: true,
    })}
    <main class="cad-stage">
      <canvas id="cad-canvas"></canvas>
      <div id="cad-loading" class="cad-loading mono">Loading 3D geometry…</div>
      <div class="cad-hud-top">
        <div class="cad-pill-group">
          <button class="cad-pill" data-cam="iso">ISO</button>
          <button class="cad-pill" data-cam="front">Front</button>
          <button class="cad-pill" data-cam="top">Top</button>
          <button class="cad-pill" data-cam="side">Side</button>
          <button class="cad-pill" id="btn-wire">Wireframe</button>
          <button class="cad-pill active" id="btn-spin">Auto-Spin</button>
        </div>
        <div class="cad-pill-group" style="background:rgba(24,21,18,0.82);padding:4px 8px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);">
          <button class="swatch active" data-mat="steel" title="Brushed 304 Steel" style="background:linear-gradient(135deg,#dce2e8,#7f8b96);"></button>
          <button class="swatch" data-mat="charcoal" title="Matte Charcoal Powder Coat" style="background:#2f3337;"></button>
          <button class="swatch" data-mat="terra" title="Terracotta Clay" style="background:#D95D24;"></button>
          <button class="swatch" data-mat="emerald" title="Anodized Emerald" style="background:#157347;"></button>
        </div>
      </div>
      <div class="cad-hud-bottom">
        <div id="cad-dims" class="cad-readout mono">Drag to orbit · Scroll to zoom · Double-click to reset</div>
        <div id="cad-tris" class="cad-readout mono">WebGL2 · 60 FPS</div>
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (async function() {
      const RAW_URL = ${safeJsonForScript(opts.rawUrl)};
      const EXT = ${safeJsonForScript(opts.ext.toLowerCase())};
      const canvas = document.getElementById("cad-canvas");
      const loadingEl = document.getElementById("cad-loading");
      const dimsEl = document.getElementById("cad-dims");
      const trisEl = document.getElementById("cad-tris");

      function parseBinaryStl(buf) {
        const dv = new DataView(buf);
        const triCount = dv.getUint32(80, true);
        const positions = new Float32Array(triCount * 9);
        const normals = new Float32Array(triCount * 9);
        let offset = 84;
        for (let i = 0; i < triCount; i++) {
          const nx = dv.getFloat32(offset, true);
          const ny = dv.getFloat32(offset + 4, true);
          const nz = dv.getFloat32(offset + 8, true);
          offset += 12;
          const base = i * 9;
          for (let v = 0; v < 3; v++) {
            positions[base + v * 3] = dv.getFloat32(offset, true);
            positions[base + v * 3 + 1] = dv.getFloat32(offset + 4, true);
            positions[base + v * 3 + 2] = dv.getFloat32(offset + 8, true);
            normals[base + v * 3] = nx;
            normals[base + v * 3 + 1] = ny;
            normals[base + v * 3 + 2] = nz;
            offset += 12;
          }
          offset += 2;
        }
        return { positions, normals, triCount };
      }

      function parseAsciiStl(text) {
        const pos = [];
        const norm = [];
        let cn = [0, 0, 1];
        for (const rawLine of text.split(/\\r?\\n/)) {
          const line = rawLine.trim();
          if (line.startsWith("facet normal")) {
            const p = line.split(/\\s+/);
            cn = [parseFloat(p[2]) || 0, parseFloat(p[3]) || 0, parseFloat(p[4]) || 1];
          } else if (line.startsWith("vertex")) {
            const p = line.split(/\\s+/);
            pos.push(parseFloat(p[1]) || 0, parseFloat(p[2]) || 0, parseFloat(p[3]) || 0);
            norm.push(cn[0], cn[1], cn[2]);
          }
        }
        return { positions: new Float32Array(pos), normals: new Float32Array(norm), triCount: Math.floor(pos.length / 9) };
      }

      function parseObj(text) {
        const verts = [];
        const pos = [];
        const norm = [];
        for (const rawLine of text.split(/\\r?\\n/)) {
          const line = rawLine.trim();
          if (line.startsWith("v ")) {
            const p = line.split(/\\s+/);
            verts.push([parseFloat(p[1]) || 0, parseFloat(p[2]) || 0, parseFloat(p[3]) || 0]);
          } else if (line.startsWith("f ")) {
            const tokens = line.split(/\\s+/).slice(1).map((t) => parseInt(t.split("/")[0], 10) - 1);
            for (let i = 1; i + 1 < tokens.length; i++) {
              const a = verts[tokens[0]], b = verts[tokens[i]], c = verts[tokens[i + 1]];
              if (!a || !b || !c) continue;
              const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
              const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
              let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
              const len = Math.hypot(nx, ny, nz) || 1;
              nx /= len; ny /= len; nz /= len;
              pos.push(...a, ...b, ...c);
              norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
            }
          }
        }
        return { positions: new Float32Array(pos), normals: new Float32Array(norm), triCount: Math.floor(pos.length / 9) };
      }

      function parseMesh(buf) {
        if (EXT === ".obj") {
          return parseObj(new TextDecoder().decode(buf));
        }
        if (buf.byteLength >= 84) {
          const dv = new DataView(buf);
          const count = dv.getUint32(80, true);
          if (84 + count * 50 === buf.byteLength) {
            return parseBinaryStl(buf);
          }
        }
        const head = new TextDecoder().decode(buf.slice(0, 256)).trimStart();
        if (head.startsWith("solid")) {
          const ascii = parseAsciiStl(new TextDecoder().decode(buf));
          if (ascii.triCount > 0) return ascii;
        }
        return parseBinaryStl(buf);
      }

      const res = await fetch(RAW_URL);
      if (!res.ok) {
        loadingEl.textContent = "Failed to load 3D file (HTTP " + res.status + ")";
        return;
      }
      const buf = await res.arrayBuffer();
      const mesh = parseMesh(buf);
      if (!mesh.triCount) {
        loadingEl.textContent = "No 3D triangles found in file.";
        return;
      }

      // Compute bounds, center, and recompute normals if zero
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const p = mesh.positions;
      const n = mesh.normals;
      for (let i = 0; i < p.length; i += 3) {
        if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
        if (p[i + 1] < minY) minY = p[i + 1]; if (p[i + 1] > maxY) maxY = p[i + 1];
        if (p[i + 2] < minZ) minZ = p[i + 2]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
      }
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
      const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
      const radius = Math.max(Math.hypot(sx, sy, sz) * 0.5, 1e-3);
      for (let i = 0; i < p.length; i += 9) {
        // Normalize & center (map Z-up CAD to Y-up viewer)
        for (let v = 0; v < 3; v++) {
          const x = (p[i + v * 3] - cx) / radius;
          const y = (p[i + v * 3 + 2] - cz) / radius;
          const z = -(p[i + v * 3 + 1] - cy) / radius;
          p[i + v * 3] = x;
          p[i + v * 3 + 1] = y;
          p[i + v * 3 + 2] = z;
        }
        const ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2];
        const bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        for (let v = 0; v < 3; v++) {
          n[i + v * 3] = nx;
          n[i + v * 3 + 1] = ny;
          n[i + v * 3 + 2] = nz;
        }
      }

      dimsEl.textContent = sx.toFixed(1) + " × " + sy.toFixed(1) + " × " + sz.toFixed(1) + " mm";
      trisEl.textContent = mesh.triCount.toLocaleString() + " tris · WebGL2";
      loadingEl.style.display = "none";

      const gl = canvas.getContext("webgl2", { antialias: true }) || canvas.getContext("webgl", { antialias: true });
      if (!gl) {
        loadingEl.style.display = "flex";
        loadingEl.textContent = "WebGL unavailable in this browser context.";
        return;
      }

      const vsSrc = \`
        attribute vec3 aPos;
        attribute vec3 aNorm;
        uniform mat4 uMvp;
        uniform mat3 uNormMat;
        varying vec3 vNorm;
        varying vec3 vPos;
        void main() {
          vNorm = normalize(uNormMat * aNorm);
          vPos = aPos;
          gl_Position = uMvp * vec4(aPos, 1.0);
        }\`;
      const fsSrc = \`
        precision mediump float;
        varying vec3 vNorm;
        varying vec3 vPos;
        uniform vec3 uBaseColor;
        uniform float uSpecPow;
        uniform float uSpecStr;
        void main() {
          vec3 N = normalize(vNorm);
          if (!gl_FrontFacing) N = -N;
          vec3 L1 = normalize(vec3(0.55, 0.85, 0.65));
          vec3 L2 = normalize(vec3(-0.75, 0.25, -0.45));
          vec3 L3 = normalize(vec3(0.0, -0.8, 0.4));
          vec3 V = normalize(vec3(0.0, 0.15, 1.0));
          float diff1 = max(dot(N, L1), 0.0);
          float diff2 = max(dot(N, L2), 0.0) * 0.38;
          float diff3 = max(dot(N, L3), 0.0) * 0.18;
          vec3 H1 = normalize(L1 + V);
          float spec = pow(max(dot(N, H1), 0.0), uSpecPow) * uSpecStr;
          float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.22;
          vec3 col = uBaseColor * (0.24 + diff1 * 0.72 + diff2 + diff3) + vec3(1.0, 0.98, 0.95) * (spec + rim);
          gl_FragColor = vec4(col, 1.0);
        }\`;

      function compile(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      }
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      gl.useProgram(prog);

      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, p, gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);

      const normBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, n, gl.STATIC_DRAW);
      const aNorm = gl.getAttribLocation(prog, "aNorm");
      gl.enableVertexAttribArray(aNorm);
      gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, 0, 0);

      const uMvp = gl.getUniformLocation(prog, "uMvp");
      const uNormMat = gl.getUniformLocation(prog, "uNormMat");
      const uBaseColor = gl.getUniformLocation(prog, "uBaseColor");
      const uSpecPow = gl.getUniformLocation(prog, "uSpecPow");
      const uSpecStr = gl.getUniformLocation(prog, "uSpecStr");

      const MATERIALS = {
        steel: { color: [0.76, 0.79, 0.83], pow: 48.0, str: 0.55 },
        charcoal: { color: [0.22, 0.24, 0.27], pow: 18.0, str: 0.22 },
        terra: { color: [0.85, 0.36, 0.14], pow: 20.0, str: 0.24 },
        emerald: { color: [0.10, 0.48, 0.30], pow: 36.0, str: 0.38 },
      };
      let activeMat = MATERIALS.steel;
      let yaw = 0.65, pitch = 0.32, dist = 2.85;
      let autoSpin = true;
      let wireframe = false;
      let dragging = false, lastX = 0, lastY = 0;

      function mul4(a, b) {
        const o = new Float32Array(16);
        for (let c = 0; c < 4; c++) {
          for (let r = 0; r < 4; r++) {
            o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
          }
        }
        return o;
      }

      function perspective(fov, aspect, near, far) {
        const f = 1 / Math.tan(fov / 2);
        const nf = 1 / (near - far);
        return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
      }

      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
      }

      canvas.addEventListener("pointerdown", (e) => {
        dragging = true; autoSpin = false;
        document.getElementById("btn-spin").classList.remove("active");
        lastX = e.clientX; lastY = e.clientY;
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        yaw += (e.clientX - lastX) * 0.01;
        pitch = Math.max(-1.45, Math.min(1.45, pitch + (e.clientY - lastY) * 0.01));
        lastX = e.clientX; lastY = e.clientY;
      });
      canvas.addEventListener("pointerup", () => { dragging = false; });
      canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        dist = Math.max(1.3, Math.min(8.0, dist * (1 + e.deltaY * 0.0012)));
      }, { passive: false });
      canvas.addEventListener("dblclick", () => { yaw = 0.65; pitch = 0.32; dist = 2.85; });

      document.querySelectorAll("[data-cam]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.getAttribute("data-cam");
          autoSpin = false;
          document.getElementById("btn-spin").classList.remove("active");
          if (mode === "iso") { yaw = 0.65; pitch = 0.32; dist = 2.85; }
          if (mode === "front") { yaw = 0; pitch = 0; dist = 2.7; }
          if (mode === "top") { yaw = 0; pitch = 1.44; dist = 2.7; }
          if (mode === "side") { yaw = Math.PI / 2; pitch = 0; dist = 2.7; }
        });
      });
      document.getElementById("btn-spin").addEventListener("click", (e) => {
        autoSpin = !autoSpin;
        e.currentTarget.classList.toggle("active", autoSpin);
      });
      document.getElementById("btn-wire").addEventListener("click", (e) => {
        wireframe = !wireframe;
        e.currentTarget.classList.toggle("active", wireframe);
      });
      document.querySelectorAll("[data-mat]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("[data-mat]").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          activeMat = MATERIALS[btn.getAttribute("data-mat")] || MATERIALS.steel;
        });
      });

      gl.enable(gl.DEPTH_TEST);
      const vertCount = mesh.triCount * 3;
      function frame() {
        resize();
        if (autoSpin) yaw += 0.0055;
        gl.clearColor(0.085, 0.075, 0.068, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        const cy = Math.cos(yaw), sy = Math.sin(yaw);
        const cp = Math.cos(pitch), sp = Math.sin(pitch);
        const rotY = new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]);
        const rotX = new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]);
        const model = mul4(rotX, rotY);
        const view = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -dist, 1]);
        const proj = perspective(0.72, canvas.width / Math.max(1, canvas.height), 0.1, 40.0);
        const mvp = mul4(proj, mul4(view, model));
        const normMat = new Float32Array([
          model[0], model[1], model[2],
          model[4], model[5], model[6],
          model[8], model[9], model[10],
        ]);
        gl.uniformMatrix4fv(uMvp, false, mvp);
        gl.uniformMatrix3fv(uNormMat, false, normMat);
        gl.uniform3fv(uBaseColor, activeMat.color);
        gl.uniform1f(uSpecPow, activeMat.pow);
        gl.uniform1f(uSpecStr, activeMat.str);
        gl.drawArrays(wireframe ? gl.LINES : gl.TRIANGLES, 0, vertCount);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })();
  </script>
</body>
</html>`;
}

function sanitizeOfficeHtml(html: string): string {
  return html
    .replace(/<\s*script[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, "")
    .replace(/<\s*(iframe|object|embed|style|link|meta)[^>]*>[\s\S]*?(<\s*\/\s*\1\s*>)?/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript\s*:/gi, "");
}

function renderOfficeViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const data = opts.officeData!;
  const downloadUrl = `${opts.rawUrl}${opts.rawUrl.includes("?") ? "&" : "?"}download=1`;
  const kindLabel =
    data.kind === "spreadsheet"
      ? `Excel · ${data.sheetNames.length} sheet${data.sheetNames.length === 1 ? "" : "s"}`
      : data.kind === "word"
        ? `Word · ${data.wordCount.toLocaleString()} words`
        : `Slides · ${data.slideCount} slide${data.slideCount === 1 ? "" : "s"}`;

  let bodyHtml = "";
  let extraScript = "";

  if (data.kind === "spreadsheet") {
    const tabsHtml = data.sheets
      .map(
        (sh, idx) =>
          `<button type="button" class="sheet-tab ${idx === 0 ? "is-active" : ""}" data-sheet-idx="${idx}">${escapeHtml(sh.name)} <span class="tab-dim">(${sh.rowCount})</span></button>`,
      )
      .join("");
    const panelsHtml = data.sheets
      .map((sh, idx) => {
        const header = sh.rows[0] ?? [];
        const rows = sh.rows.slice(1);
        const thead = header.length
          ? `<thead><tr><th class="row-num">#</th>${header.map((c) => `<th>${escapeHtml(c || "—")}</th>`).join("")}</tr></thead>`
          : "";
        const tbody = rows
          .map(
            (r, ri) =>
              `<tr><td class="row-num">${ri + 2}</td>${Array.from({ length: Math.max(header.length, r.length) }, (_, ci) => `<td>${escapeHtml(r[ci] ?? "")}</td>`).join("")}</tr>`,
          )
          .join("");
        return `<div class="sheet-panel ${idx === 0 ? "is-active" : ""}" data-sheet-panel="${idx}"><div class="table-wrap"><table class="office-table">${thead}<tbody>${tbody || `<tr><td colspan="12" style="color:var(--muted);padding:18px;">Empty sheet</td></tr>`}</tbody></table></div></div>`;
      })
      .join("");
    bodyHtml = `
      <div class="office-toolbar">
        <div class="sheet-tabs" role="tablist">${tabsHtml}</div>
        <input id="office-filter" class="office-search" type="search" placeholder="Filter rows…" />
      </div>
      <div class="office-body">${panelsHtml}</div>`;
    extraScript = `
      const tabs = document.querySelectorAll(".sheet-tab");
      const panels = document.querySelectorAll(".sheet-panel");
      tabs.forEach((btn) => btn.addEventListener("click", () => {
        const idx = btn.getAttribute("data-sheet-idx");
        tabs.forEach((t) => t.classList.toggle("is-active", t === btn));
        panels.forEach((p) => p.classList.toggle("is-active", p.getAttribute("data-sheet-panel") === idx));
      }));
      const filterInput = document.getElementById("office-filter");
      if (filterInput) {
        filterInput.addEventListener("input", () => {
          const q = filterInput.value.trim().toLowerCase();
          document.querySelectorAll(".sheet-panel.is-active tbody tr").forEach((tr) => {
            tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? "" : "none";
          });
        });
      }`;
  } else if (data.kind === "word") {
    const safeHtml = sanitizeOfficeHtml(data.html || `<pre>${escapeHtml(data.text)}</pre>`);
    bodyHtml = `<article class="office-doc">${safeHtml}</article>`;
  } else {
    const slidesHtml = data.slides
      .map(
        (s) => `
      <section class="slide-card">
        <div class="slide-head mono">SLIDE ${s.slide}</div>
        <div class="slide-body">${escapeHtml(s.text || "(empty slide)").replace(/\n/g, "<br/>")}</div>
        ${s.notes ? `<div class="slide-notes"><strong>Notes:</strong> ${escapeHtml(s.notes)}</div>` : ""}
      </section>`,
      )
      .join("");
    bodyHtml = `<div class="slides-deck">${slidesHtml || '<p style="color:var(--muted);">No slides found.</p>'}</div>`;
  }

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev</title>
  <style>
    ${SHARED_THEME_CSS}
    body { margin: 0; background: var(--bg); color: var(--ink); font-family: system-ui, -apple-system, sans-serif; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
    .topbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border); flex-shrink: 0; }
    .topbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .badge { font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); white-space: nowrap; }
    .path { font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .btn { padding: 6px 11px; border-radius: 6px; border: 1px solid var(--border); background: var(--elevated); color: var(--ink); font-size: 12px; font-weight: 600; cursor: pointer; text-decoration: none; }
    .btn:hover { border-color: var(--accent); color: var(--accent); }
    .office-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 16px; background: var(--rail); border-bottom: 1px solid var(--border); flex-shrink: 0; flex-wrap: wrap; }
    .sheet-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
    .sheet-tab { padding: 5px 11px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--secondary); font-size: 12px; font-weight: 600; cursor: pointer; }
    .sheet-tab.is-active { background: var(--accent); color: #fff; border-color: var(--accent); }
    .tab-dim { opacity: 0.72; font-size: 11px; }
    .office-search { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--ink); font-size: 12px; width: 200px; }
    .office-body { flex: 1; overflow: auto; }
    .sheet-panel { display: none; height: 100%; }
    .sheet-panel.is-active { display: block; }
    .table-wrap { width: 100%; overflow: auto; }
    .office-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .office-table th, .office-table td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; white-space: nowrap; max-width: 360px; overflow: hidden; text-overflow: ellipsis; }
    .office-table thead th { position: sticky; top: 0; background: var(--rail); font-weight: 700; z-index: 2; }
    .office-table .row-num { color: var(--muted); font-family: ui-monospace, monospace; font-size: 11px; text-align: right; width: 40px; background: var(--rail); }
    .office-doc { flex: 1; overflow: auto; max-width: 780px; width: 100%; margin: 20px auto; padding: 28px 34px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; line-height: 1.65; font-size: 14.5px; }
    .office-doc h1, .office-doc h2, .office-doc h3 { margin-top: 1.2em; }
    .office-doc table { border-collapse: collapse; width: 100%; margin: 12px 0; }
    .office-doc td, .office-doc th { border: 1px solid var(--border); padding: 6px 8px; }
    .slides-deck { flex: 1; overflow: auto; padding: 20px; display: flex; flex-direction: column; gap: 16px; max-width: 820px; width: 100%; margin: 0 auto; }
    .slide-card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 20px 24px; box-shadow: 0 2px 10px rgba(0,0,0,0.04); }
    .slide-head { font-size: 11px; font-weight: 800; letter-spacing: 0.08em; color: var(--accent); margin-bottom: 10px; }
    .slide-body { font-size: 14.5px; line-height: 1.6; }
    .slide-notes { margin-top: 14px; padding-top: 10px; border-top: 1px dashed var(--border); font-size: 12.5px; color: var(--secondary); }
  </style>
</head>
<body>
  <script>if(window.self!==window.top){document.documentElement.classList.add("is-embedded");try{var pt=window.parent.document.documentElement.getAttribute("data-theme");if(pt)document.documentElement.setAttribute("data-theme",pt);}catch(e){}}</script>
  <header class="topbar">
    <div class="topbar-left">
      <span class="badge">${escapeHtml(kindLabel)}</span>
      <span class="path" title="${escapeHtml(`${opts.rootId}/${opts.relPath}`)}">${escapeHtml(opts.name)}</span>
    </div>
    <div style="display:flex;gap:8px;">
      <a class="btn" href="${escapeHtml(downloadUrl)}">Download</a>
    </div>
  </header>
  ${bodyHtml}
  <script>(function(){${extraScript}})();</script>
</body>
</html>`;
}

export function renderFileViewerHtml(opts: FileViewerOptions): string {
  const ext = opts.ext.toLowerCase();
  const theme = resolveTheme(opts.theme);

  if (opts.officeData) {
    return renderOfficeViewer(opts, theme);
  }
  if (ext === ".pdf") {
    return renderPdfViewer(opts, theme);
  }
  if (SHEET_EXTS.has(ext)) {
    return renderSheetViewer(opts, theme);
  }
  if (TEXT_CODE_EXTS.has(ext)) {
    return renderTextCodeViewer(opts, theme);
  }
  if (IMAGE_EXTS.has(ext)) {
    return renderImageViewer(opts, theme);
  }
  if (MESH_3D_EXTS.has(ext)) {
    return render3dMeshViewer(opts, theme);
  }
  return renderMetadataCardViewer(opts, theme);
}

export function renderCustomAppTabHtml(appId: string, name: string, bundleCode: string, theme: string): string {
  const resolvedTheme = resolveTheme(theme);
  const isFullHtml = /^\s*<!doctype\s+html/i.test(bundleCode) || /<html[\s>]/i.test(bundleCode);

  const errorReporterHook = `
<script>
(function() {
  window.addEventListener("error", function(ev) {
    try {
      window.parent.postMessage({
        source: "neev-app-error",
        appId: ${safeJsonForScript(appId)},
        message: (ev && ev.message) || "Runtime error",
        stack: (ev && ev.error && ev.error.stack) || ""
      }, "*");
    } catch {}
  });
  window.addEventListener("unhandledrejection", function(ev) {
    try {
      var reason = ev && ev.reason;
      window.parent.postMessage({
        source: "neev-app-error",
        appId: ${safeJsonForScript(appId)},
        message: (reason && reason.message) ? reason.message : String(reason || "Unhandled promise rejection"),
        stack: (reason && reason.stack) || ""
      }, "*");
    } catch {}
  });
})();
</script>`;

  const appStyles = `
    ${SHARED_THEME_CSS}
    .app-frame {
      width: 100%;
      height: 100%;
      border: none;
      background: var(--bg);
      display: block;
    }
    .app-direct-root {
      flex: 1;
      overflow: auto;
      padding: 18px 20px;
      background: var(--bg);
    }
    .error-boundary {
      display: none;
      margin: 20px auto;
      max-width: 680px;
      background: var(--surface);
      border: 1.5px solid var(--crimson);
      border-radius: 6px;
      box-shadow: 4px 4px 0 var(--crimson);
      padding: 18px 20px;
    }
    .error-boundary.visible { display: block; }
    .error-boundary pre {
      margin: 10px 0 0;
      padding: 10px 12px;
      border-radius: 4px;
      background: var(--rail);
      border: 1px solid var(--border);
      overflow-x: auto;
      font-size: 12px;
      color: var(--crimson);
    }
    .lbl { font-size: 10px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin-bottom: 4px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 5px; padding: 14px; }
    .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 5px; padding: 10px 12px; }
    .kpi .val { font-size: 20px; font-weight: 800; font-family: ui-monospace, monospace; }
    .kpi .sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
  `;

  const topBarHtml = `
  <script>if(window.self!==window.top){document.documentElement.classList.add("is-embedded");try{var pt=window.parent.document.documentElement.getAttribute("data-theme");if(pt)document.documentElement.setAttribute("data-theme",pt);}catch(e){}}</script>
  <header class="neev-topbar">
    <div class="topbar-left">
      <span class="brand-mark" title="Neev Living App">N</span>
      <span class="path-badge">
        <span class="mono" style="color:var(--muted);">app/</span><strong>${escapeHtml(name)}</strong>
      </span>
      <span class="access-pill rw mono">${escapeHtml(appId)}</span>
    </div>
    <div class="topbar-right">
      <button type="button" class="btn btn-subtle" id="btn-app-sync">Sync</button>
      <button type="button" class="btn btn-subtle" id="btn-app-reload">Reload</button>
      <button type="button" class="btn btn-accent" id="btn-ask-kiran">Ask Kiran</button>
      <button type="button" class="btn btn-subtle" id="btn-theme">${resolvedTheme === "basalt" ? "Limestone" : "Basalt"}</button>
    </div>
  </header>
  <aside id="kiran-popover" class="kiran-popover" data-context="Custom App: ${escapeHtml(name)} (${escapeHtml(appId)})">
    <div class="kiran-popover-head">
      <span>Ask Kiran about ${escapeHtml(name)}</span>
      <button type="button" class="btn btn-subtle" id="btn-kiran-close" style="padding:2px 6px;font-size:11px;">×</button>
    </div>
    <textarea id="kiran-prompt-input" placeholder="Modify this app, add a metric, or analyze current numbers..."></textarea>
    <div style="display:flex;justify-content:flex-end;gap:6px;">
      <button type="button" class="btn btn-accent" id="btn-kiran-send">Send to Kiran ↳</button>
    </div>
  </aside>`;

  const errorBoundaryHtml = `
    <div id="neev-error-boundary" class="error-boundary" role="alert">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
        <strong style="color:var(--crimson);font-size:14px;">App Error Boundary · ${escapeHtml(name)}</strong>
        <button type="button" class="btn btn-subtle" id="btn-err-dismiss">Dismiss</button>
      </div>
      <p id="neev-error-message" style="margin:8px 0 0;color:var(--secondary);"></p>
      <pre id="neev-error-stack" class="mono"></pre>
    </div>`;

  if (isFullHtml) {
    const instrumented = bundleCode.includes("</head>")
      ? bundleCode.replace("</head>", `${errorReporterHook}</head>`)
      : `${errorReporterHook}${bundleCode}`;

    return `<!doctype html>
<html lang="en" data-theme="${resolvedTheme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(name)} — Neev App</title>
  <style>${appStyles}</style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="custom-app" data-app-id="${escapeHtml(appId)}">
    ${topBarHtml}
    <main class="neev-stage">
      ${errorBoundaryHtml}
      <iframe
        id="neev-app-frame"
        class="app-frame"
        sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
        title="${escapeHtml(name)}"
        srcdoc="${escapeHtml(instrumented)}"
      ></iframe>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const APP_ID = ${safeJsonForScript(appId)};
      const frame = document.getElementById("neev-app-frame");
      const errBox = document.getElementById("neev-error-boundary");
      const errMsg = document.getElementById("neev-error-message");
      const errStack = document.getElementById("neev-error-stack");
      const dismissBtn = document.getElementById("btn-err-dismiss");
      const syncBtn = document.getElementById("btn-app-sync");
      const reloadBtn = document.getElementById("btn-app-reload");

      function showBoundary(message, stack) {
        errMsg.textContent = message || "Unexpected runtime error inside custom app.";
        errStack.textContent = stack || "";
        errStack.style.display = stack ? "block" : "none";
        errBox.classList.add("visible");
      }

      if (dismissBtn) dismissBtn.addEventListener("click", () => errBox.classList.remove("visible"));
      if (reloadBtn) reloadBtn.addEventListener("click", () => window.location.reload());
      if (syncBtn) {
        syncBtn.addEventListener("click", async () => {
          syncBtn.disabled = true;
          try {
            const r = await fetch("/api/apps/" + encodeURIComponent(APP_ID) + "/sync", { method: "POST" });
            const d = await r.json().catch(() => ({}));
            if (!r.ok || d.ok === false) throw new Error(d.error || "Sync failed");
            window.__neevToast("Synced " + APP_ID, "ok");
          } catch (e) {
            window.__neevToast("Sync error: " + (e && e.message ? e.message : String(e)), "err");
          } finally {
            syncBtn.disabled = false;
          }
        });
      }

      window.addEventListener("message", async (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.source === "neev-app-error") {
          showBoundary(msg.message, msg.stack);
          return;
        }
        if (msg.source !== "neev-app" || !msg.reqId) return;
        const reply = (result, error) => {
          try {
            frame.contentWindow.postMessage({ source: "neev-host", reqId: msg.reqId, result, error }, "*");
          } catch {}
        };
        try {
          const base = "/api/apps/" + encodeURIComponent(APP_ID);
          if (msg.method === "getState") {
            const r = await fetch(base + "/state");
            const d = await r.json();
            reply(d.state ?? {});
          } else if (msg.method === "setState") {
            await fetch(base + "/state", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ state: (msg.params && msg.params.state) || {} }),
            });
            reply({ ok: true });
          } else if (msg.method === "sync") {
            const r = await fetch(base + "/sync", { method: "POST" });
            const d = await r.json();
            reply(d.data ?? d);
          } else if (msg.method === "askKiran") {
            const prompt = String((msg.params && msg.params.prompt) || "");
            await fetch("/api/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ text: prompt }),
            });
            window.__neevToast("Sent to Kiran", "ok");
            reply({ ok: true });
          } else if (msg.method === "createTask") {
            const r = await fetch("/api/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                title: String((msg.params && msg.params.title) || ""),
                priority: (msg.params && msg.params.priority) || "medium",
              }),
            });
            const d = await r.json();
            window.__neevToast("Task created", "ok");
            reply(d.task ?? d);
          } else {
            reply(undefined, "Unsupported bridge method: " + msg.method);
          }
        } catch (err) {
          reply(undefined, err && err.message ? err.message : String(err));
        }
      });
    })();
  </script>
</body>
</html>`;
  }

  // Standalone JS bundle execution mode with real HTTP neevBridge + error boundary
  const escapedBundle = bundleCode.replace(/<\/script>/gi, "<\\/script>");
  return `<!doctype html>
<html lang="en" data-theme="${resolvedTheme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(name)} — Neev App</title>
  <style>${appStyles}</style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="custom-app" data-app-id="${escapeHtml(appId)}">
    ${topBarHtml}
    <main class="neev-stage">
      ${errorBoundaryHtml}
      <div class="app-direct-root">
        <div id="root"></div>
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const APP_ID = ${safeJsonForScript(appId)};
      const base = "/api/apps/" + encodeURIComponent(APP_ID);
      const errBox = document.getElementById("neev-error-boundary");
      const errMsg = document.getElementById("neev-error-message");
      const errStack = document.getElementById("neev-error-stack");
      const dismissBtn = document.getElementById("btn-err-dismiss");
      const syncBtn = document.getElementById("btn-app-sync");
      const reloadBtn = document.getElementById("btn-app-reload");

      window.__neevAppError = function(err) {
        const message = err && err.message ? err.message : String(err || "Runtime error");
        const stack = err && err.stack ? err.stack : "";
        errMsg.textContent = message;
        errStack.textContent = stack;
        errStack.style.display = stack ? "block" : "none";
        errBox.classList.add("visible");
      };

      window.addEventListener("error", (ev) => window.__neevAppError(ev.error || ev.message));
      window.addEventListener("unhandledrejection", (ev) => window.__neevAppError(ev.reason));
      if (dismissBtn) dismissBtn.addEventListener("click", () => errBox.classList.remove("visible"));
      if (reloadBtn) reloadBtn.addEventListener("click", () => window.location.reload());

      window.neevBridge = {
        appId: APP_ID,
        getState: async () => {
          const r = await fetch(base + "/state");
          const d = await r.json();
          return d.state ?? {};
        },
        setState: async (state) => {
          await fetch(base + "/state", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state }),
          });
          return { ok: true };
        },
        sync: async () => {
          const r = await fetch(base + "/sync", { method: "POST" });
          const d = await r.json();
          return d.data ?? d;
        },
        askKiran: async (prompt) => {
          await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: String(prompt) }),
          });
          window.__neevToast("Sent to Kiran", "ok");
          return { ok: true };
        },
        createTask: async (title, priority) => {
          const r = await fetch("/api/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: String(title), priority: priority || "medium" }),
          });
          window.__neevToast("Task created", "ok");
          return r.json();
        },
      };

      if (syncBtn) {
        syncBtn.addEventListener("click", async () => {
          syncBtn.disabled = true;
          try {
            await window.neevBridge.sync();
            window.__neevToast("Synced " + APP_ID, "ok");
          } catch (e) {
            window.__neevToast("Sync error: " + (e && e.message ? e.message : String(e)), "err");
          } finally {
            syncBtn.disabled = false;
          }
        });
      }
    })();
  </script>
  <script>
    try {
${escapedBundle}
    } catch (err) {
      if (window.__neevAppError) window.__neevAppError(err);
    }
  </script>
</body>
</html>`;
}

export function renderViewerErrorHtml(statusCode: number, title: string, detail: string, theme?: string): string {
  const resolvedTheme = resolveTheme(theme);
  return `<!doctype html>
<html lang="en" data-theme="${resolvedTheme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${statusCode} ${escapeHtml(title)} — Neev</title>
  <style>
    ${SHARED_THEME_CSS}
    body { display: flex; align-items: center; justify-content: center; padding: 24px; }
    .err-card {
      width: min(460px, 100%);
      background: var(--surface);
      border: 1.5px solid var(--strong);
      border-radius: 6px;
      box-shadow: 4px 4px 0 var(--strong);
      padding: 22px 24px;
    }
    .code-badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 3px;
      background: var(--crimson-soft);
      border: 1px solid var(--crimson);
      color: var(--crimson);
      font-weight: 800;
      font-size: 11px;
      margin-bottom: 10px;
    }
  </style>
</head>
<body>
  <section class="err-card">
    <div class="code-badge mono">HTTP ${statusCode}</div>
    <h1 style="margin:0 0 8px;font-size:18px;font-weight:800;">${escapeHtml(title)}</h1>
    <p style="margin:0;color:var(--secondary);font-size:13px;">${escapeHtml(detail)}</p>
  </section>
</body>
</html>`;
}
