import type {
  OfficePresentationResult,
  OfficeReadResult,
  OfficeSpreadsheetResult,
  OfficeWordResult,
} from "./office.ts";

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
  mtimeMs?: number;
  theme?: string;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp", ".ico", ".avif"]);
const MESH_3D_EXTS = new Set([".stl", ".obj"]);
const SHEET_EXTS = new Set([".csv", ".tsv"]);
const TEXT_CODE_EXTS = new Set([
  ".md",
  ".markdown",
  ".mmd",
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
html.is-embedded .neev-topbar {
  height: 38px;
  min-height: 38px;
  padding: 0 10px;
}
html.is-embedded .brand-mark,
html.is-embedded .path-badge,
html.is-embedded #btn-theme,
html.is-embedded .standalone-only {
  display: none !important;
}
html.is-embedded .neev-main,
html.is-embedded .office-body,
html.is-embedded .md-preview,
html.is-embedded .viewer-body,
html.is-embedded .doc-sheet {
  padding-bottom: 72px !important;
}
.neev-sel-bar {
  position: fixed;
  z-index: 95;
  display: none;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  background: var(--elevated);
  border: 1.5px solid var(--accent);
  border-radius: 999px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
}
.neev-sel-bar.open {
  display: inline-flex;
}
.neev-sel-bar button {
  border: none;
  background: transparent;
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 700;
  padding: 4px 9px;
  border-radius: 999px;
  cursor: pointer;
}
.neev-sel-bar button:hover {
  background: var(--accent-soft);
  color: var(--accent);
}
.neev-sel-bar button.primary {
  background: var(--accent);
  color: #fff;
}
.neev-sel-bar button.primary:hover {
  filter: brightness(1.06);
  color: #fff;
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
  const pop = document.getElementById("kiran-popover");
  const ctxFilePath = pop ? (pop.getAttribute("data-context") || "") : "";
  const ctxParts = ctxFilePath.split("/");
  const ctxRootId = ctxParts[0] || "workspace";
  let toastTimer = null;

  window.__neevToast = function(msg, kind) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.className = "neev-toast show" + (kind ? " " + kind : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.className = "neev-toast";
    }, 3000);
  };

  window.__neevReportContext = function(extra) {
    if (!window.parent || window.parent === window) return;
    try {
      window.parent.postMessage({
        source: "neev-viewer",
        method: "contextChanged",
        params: Object.assign({ rootId: ctxRootId, path: ctxFilePath }, extra || {})
      }, "*");
    } catch {}
  };

  window.__neevAskKiran = async function(payload) {
    const prompt = String((payload && payload.prompt) || "").trim();
    const selectionText = payload && payload.selectionText ? String(payload.selectionText).trim() : "";
    const rangeLabel = payload && payload.rangeLabel ? String(payload.rangeLabel).trim() : "";
    const label = payload && payload.label ? String(payload.label).trim() : "";
    if (!prompt && !selectionText) return;
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({
        source: "neev-viewer",
        method: "askKiran",
        prompt,
        params: {
          prompt,
          filePath: ctxFilePath,
          rangeLabel,
          selectionText,
          label,
        },
      }, "*");
      window.__neevToast("Added to chat composer", "ok");
      return;
    }
    const fullText = ctxFilePath
      ? "[File: " + ctxFilePath + (rangeLabel ? " · " + rangeLabel : "") + "]\\n" + (selectionText ? "> " + selectionText.slice(0, 300) + "\\n\\n" : "") + prompt
      : prompt;
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: fullText }),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || "Request failed (" + resp.status + ")");
    }
    window.__neevToast("Sent to Kiran", "ok");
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
      askSend.disabled = true;
      try {
        await window.__neevAskKiran({ prompt: q });
        askInput.value = "";
        pop.classList.remove("open");
      } catch (err) {
        window.__neevToast("Ask Kiran failed: " + (err && err.message ? err.message : String(err)), "err");
      } finally {
        askSend.disabled = false;
      }
    });
  }

  // Floating selection-to-agent pill + live Eye Sync selection reporting
  const selBar = document.createElement("div");
  selBar.className = "neev-sel-bar";
  selBar.innerHTML = '<button type="button" class="primary" data-sel-act="ask">✦ Ask Kiran</button><button type="button" data-sel-act="rewrite">✏️ Rewrite</button>';
  document.body.appendChild(selBar);
  let lastSelText = "";

  function hideSelBar() {
    selBar.classList.remove("open");
  }

  document.addEventListener("mouseup", () => {
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel ? String(sel.toString() || "").trim() : "";
      if (text.length < 3 || text.length > 2400) {
        hideSelBar();
        return;
      }
      if (pop && pop.contains(sel.anchorNode)) return;
      lastSelText = text;
      window.__neevReportContext({ selectionSnippet: text.slice(0, 400) });
      try {
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          const top = Math.max(44, rect.top - 42);
          const left = Math.min(window.innerWidth - 210, Math.max(12, rect.left + rect.width / 2 - 95));
          selBar.style.top = top + "px";
          selBar.style.left = left + "px";
          selBar.classList.add("open");
        }
      } catch {}
    }, 20);
  });

  document.addEventListener("mousedown", (e) => {
    if (!selBar.contains(e.target)) hideSelBar();
  });

  selBar.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest ? e.target.closest("button[data-sel-act]") : null;
    if (!btn || !lastSelText) return;
    const act = btn.getAttribute("data-sel-act");
    hideSelBar();
    void window.__neevAskKiran({
      selectionText: lastSelText,
      label: "Selection · " + (ctxParts[ctxParts.length - 1] || "Doc"),
      prompt: act === "rewrite" ? "Improve and tighten this highlighted section." : "",
    });
  });

  // Report document opened immediately for Eye Sync
  if (ctxFilePath) window.__neevReportContext({});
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
      ? `<a class="btn btn-subtle standalone-only" href="${escapeHtml(params.rawUrl)}" download="${escapeHtml(params.name)}">Save Copy</a>`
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
  const isReadOnly = opts.access !== "rw";
  const pdfSrc = `${opts.rawUrl}&t=${Math.round(opts.mtimeMs ?? Date.now())}#toolbar=1`;
  const pdfCfg = {
    rootId: opts.rootId,
    relPath: opts.relPath,
    name: opts.name,
    rawUrl: opts.rawUrl,
    readOnly: isReadOnly,
  };
  const extraControls = isReadOnly
    ? ""
    : `
    <button type="button" class="btn btn-subtle" id="btn-pdf-forms">📋 Fill Form</button>
    <button type="button" class="btn btn-subtle" id="btn-pdf-stamp">✏️ Add Note</button>
  `;
  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev PDF Studio</title>
  <style>
    ${SHARED_THEME_CSS}
    .pdf-layout { display: flex; flex: 1; min-height: 0; position: relative; }
    .pdf-frame {
      flex: 1;
      width: 100%;
      height: 100%;
      border: none;
      background: #2B2724;
      display: block;
    }
    .pdf-drawer {
      width: 310px;
      max-width: 85vw;
      background: var(--surface);
      border-left: 1.5px solid var(--border);
      display: none;
      flex-direction: column;
      overflow: hidden;
      flex-shrink: 0;
    }
    .pdf-drawer.open { display: flex; }
    .pdf-drawer-head {
      padding: 10px 12px;
      background: var(--rail);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 700;
      font-size: 12.5px;
    }
    .pdf-drawer-body {
      flex: 1;
      overflow: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pdf-field label {
      display: block;
      font-size: 11px;
      font-weight: 700;
      color: var(--secondary);
      margin-bottom: 4px;
    }
    .pdf-field input[type="text"],
    .pdf-field input[type="number"],
    .pdf-field select,
    .pdf-field textarea {
      width: 100%;
      padding: 6px 8px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--elevated);
      color: var(--ink);
      font: inherit;
      font-size: 12.5px;
    }
    .pdf-drawer-foot {
      padding: 10px 12px;
      border-top: 1px solid var(--border);
      background: var(--rail);
      display: flex;
      justify-content: flex-end;
      gap: 6px;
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
      extraControlsHtml: extraControls,
    })}
    <main class="neev-stage pdf-layout">
      <iframe class="pdf-frame" src="${escapeHtml(pdfSrc)}" id="pdf-frame" title="${escapeHtml(opts.name)}"></iframe>
      <aside id="pdf-forms-drawer" class="pdf-drawer" aria-label="PDF Form Fields">
        <div class="pdf-drawer-head">
          <span>📋 Fillable PDF Form Fields</span>
          <button type="button" class="btn btn-subtle" id="btn-close-forms" style="padding:2px 7px;">×</button>
        </div>
        <div id="pdf-forms-body" class="pdf-drawer-body">
          <div style="color:var(--muted);font-size:12px;">Loading form fields…</div>
        </div>
        <div class="pdf-drawer-foot">
          <button type="button" class="btn btn-accent" id="btn-save-forms">Save Form to PDF</button>
        </div>
      </aside>
      <aside id="pdf-stamp-drawer" class="pdf-drawer" aria-label="Add PDF Stamp or Note">
        <div class="pdf-drawer-head">
          <span>✏️ Add Note / Highlight to PDF</span>
          <button type="button" class="btn btn-subtle" id="btn-close-stamp" style="padding:2px 7px;">×</button>
        </div>
        <div class="pdf-drawer-body">
          <div class="pdf-field">
            <label for="stamp-page">Page Number</label>
            <input id="stamp-page" type="number" min="1" value="1" />
          </div>
          <div class="pdf-field">
            <label for="stamp-pos">Placement</label>
            <select id="stamp-pos">
              <option value="0.08,0.06">Top Left</option>
              <option value="0.62,0.06">Top Right</option>
              <option value="0.08,0.48">Middle Left</option>
              <option value="0.08,0.88">Bottom Left</option>
              <option value="0.58,0.88">Bottom Right</option>
            </select>
          </div>
          <div class="pdf-field">
            <label for="stamp-color">Color</label>
            <select id="stamp-color">
              <option value="terracotta">Terracotta</option>
              <option value="ink">Ink Black</option>
              <option value="emerald">Emerald Green</option>
              <option value="red">Crimson Red</option>
            </select>
          </div>
          <div class="pdf-field">
            <label for="stamp-text">Note / Stamp Text</label>
            <textarea id="stamp-text" rows="4" placeholder="e.g. Approved by Founder — Proceed with MOQ 500"></textarea>
          </div>
        </div>
        <div class="pdf-drawer-foot">
          <button type="button" class="btn btn-accent" id="btn-apply-stamp">Apply &amp; Save</button>
        </div>
      </aside>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const CFG = ${safeJsonForScript(pdfCfg)};
      const frame = document.getElementById("pdf-frame");
      const formsBtn = document.getElementById("btn-pdf-forms");
      const stampBtn = document.getElementById("btn-pdf-stamp");
      const formsDrawer = document.getElementById("pdf-forms-drawer");
      const stampDrawer = document.getElementById("pdf-stamp-drawer");
      const formsBody = document.getElementById("pdf-forms-body");
      let loadedFields = [];

      function reloadPdf() {
        frame.src = CFG.rawUrl + "&t=" + Date.now() + "#toolbar=1";
      }

      async function loadFields() {
        formsBody.innerHTML = '<div style="color:var(--muted);font-size:12px;">Inspecting AcroForm fields…</div>';
        try {
          const resp = await fetch("/api/files/pdf/fields?root=" + encodeURIComponent(CFG.rootId) + "&path=" + encodeURIComponent(CFG.relPath));
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || "Failed to inspect PDF");
          loadedFields = data.fields || [];
          const pageInput = document.getElementById("stamp-page");
          if (pageInput && data.pageCount) pageInput.max = String(data.pageCount);
          if (loadedFields.length === 0) {
            formsBody.innerHTML = '<div style="color:var(--muted);font-size:12.5px;line-height:1.5;">No interactive AcroForm fields in this PDF. Use <strong>✏️ Add Note</strong> to stamp text directly onto any page, or ask Kiran to edit it.</div>';
            return;
          }
          formsBody.innerHTML = "";
          loadedFields.forEach((f, idx) => {
            const wrap = document.createElement("div");
            wrap.className = "pdf-field";
            const lbl = document.createElement("label");
            lbl.textContent = f.name + " (" + f.type + ")";
            wrap.appendChild(lbl);
            if (f.type === "checkbox") {
              const chk = document.createElement("input");
              chk.type = "checkbox";
              chk.checked = Boolean(f.value);
              chk.dataset.fieldIdx = String(idx);
              wrap.appendChild(chk);
            } else if ((f.type === "dropdown" || f.type === "radio") && Array.isArray(f.options) && f.options.length > 0) {
              const sel = document.createElement("select");
              sel.dataset.fieldIdx = String(idx);
              f.options.forEach((opt) => {
                const o = document.createElement("option");
                o.value = opt;
                o.textContent = opt;
                if (String(f.value) === opt || (Array.isArray(f.value) && f.value.includes(opt))) o.selected = true;
                sel.appendChild(o);
              });
              wrap.appendChild(sel);
            } else {
              const inp = document.createElement("input");
              inp.type = "text";
              inp.value = Array.isArray(f.value) ? f.value.join(", ") : String(f.value || "");
              inp.dataset.fieldIdx = String(idx);
              wrap.appendChild(inp);
            }
            formsBody.appendChild(wrap);
          });
        } catch (err) {
          formsBody.innerHTML = '<div style="color:var(--crimson);font-size:12px;">' + (err && err.message ? err.message : String(err)) + '</div>';
        }
      }

      if (formsBtn && formsDrawer) {
        formsBtn.addEventListener("click", () => {
          stampDrawer.classList.remove("open");
          const open = formsDrawer.classList.toggle("open");
          if (open) void loadFields();
        });
      }
      if (stampBtn && stampDrawer) {
        stampBtn.addEventListener("click", () => {
          formsDrawer.classList.remove("open");
          stampDrawer.classList.toggle("open");
        });
      }
      const closeForms = document.getElementById("btn-close-forms");
      if (closeForms) closeForms.addEventListener("click", () => formsDrawer.classList.remove("open"));
      const closeStamp = document.getElementById("btn-close-stamp");
      if (closeStamp) closeStamp.addEventListener("click", () => stampDrawer.classList.remove("open"));

      const saveFormsBtn = document.getElementById("btn-save-forms");
      if (saveFormsBtn) {
        saveFormsBtn.addEventListener("click", async () => {
          if (loadedFields.length === 0) return;
          const ops = [];
          formsBody.querySelectorAll("[data-field-idx]").forEach((el) => {
            const f = loadedFields[Number(el.dataset.fieldIdx)];
            if (!f) return;
            const val = el.type === "checkbox" ? Boolean(el.checked) : el.value;
            ops.push({ kind: "form_field", fieldName: f.name, value: val });
          });
          saveFormsBtn.disabled = true;
          try {
            const resp = await fetch("/api/files/pdf/annotate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ rootId: CFG.rootId, relPath: CFG.relPath, operations: ops }),
            });
            const out = await resp.json();
            if (!resp.ok) throw new Error(out.error || "Failed to save PDF form");
            window.__neevToast("Saved " + out.applied + " PDF form field(s)", "ok");
            reloadPdf();
          } catch (err) {
            window.__neevToast(err && err.message ? err.message : String(err), "err");
          } finally {
            saveFormsBtn.disabled = false;
          }
        });
      }

      const applyStampBtn = document.getElementById("btn-apply-stamp");
      if (applyStampBtn) {
        applyStampBtn.addEventListener("click", async () => {
          const text = (document.getElementById("stamp-text").value || "").trim();
          if (!text) return window.__neevToast("Enter note text first.", "err");
          const page = Math.max(1, Number(document.getElementById("stamp-page").value || 1));
          const posParts = String(document.getElementById("stamp-pos").value || "0.08,0.06").split(",");
          const color = document.getElementById("stamp-color").value || "terracotta";
          applyStampBtn.disabled = true;
          try {
            const resp = await fetch("/api/files/pdf/annotate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                rootId: CFG.rootId,
                relPath: CFG.relPath,
                operations: [{ kind: "text", page, x: Number(posParts[0]), y: Number(posParts[1]), text, color, fontSize: 11 }],
              }),
            });
            const out = await resp.json();
            if (!resp.ok) throw new Error(out.error || "Failed to stamp PDF");
            document.getElementById("stamp-text").value = "";
            window.__neevToast("Added note to page " + page, "ok");
            reloadPdf();
          } catch (err) {
            window.__neevToast(err && err.message ? err.message : String(err), "err");
          } finally {
            applyStampBtn.disabled = false;
          }
        });
      }
    })();
  </script>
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
    mtimeMs: opts.mtimeMs ?? null,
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
            inp.addEventListener("focus", () => {
              if (window.__neevReportContext) {
                const rowText = (grid[rIdx] || []).join(" | ").slice(0, 180);
                window.__neevReportContext({ selectedRows: [rIdx + 1], selectionSnippet: "Row " + (rIdx + 1) + ": " + rowText });
              }
            });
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

      let lastMtimeMs = CFG.mtimeMs;
      async function saveSheet(forceOverwrite) {
        if (readOnly) {
          window.__neevToast("Cannot save: file is mounted read-only (RO).", "err");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
          const content = serializeDelimited(grid, sep);
          const payload = {
            rootId: CFG.rootId,
            relPath: CFG.relPath,
            content,
          };
          if (!forceOverwrite && typeof lastMtimeMs === "number") payload.baseMtimeMs = lastMtimeMs;
          if (forceOverwrite) payload.force = true;
          const resp = await fetch(CFG.saveApiUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.status === 409) {
            const ok = window.confirm((data.error || "File was modified externally.") + "\\n\\nOverwrite with your edits? Click Cancel to reload the latest version.");
            if (ok) {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save";
              return saveSheet(true);
            }
            window.location.reload();
            return;
          }
          if (!resp.ok) throw new Error(data.error || "Save failed (" + resp.status + ")");
          if (typeof data.mtimeMs === "number") lastMtimeMs = data.mtimeMs;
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

      if (saveBtn) saveBtn.addEventListener("click", () => saveSheet(false));
      if (filterInput) {
        filterInput.addEventListener("input", () => {
          filterText = filterInput.value;
          renderGrid();
        });
      }

      window.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          saveSheet(false);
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
    mtimeMs: opts.mtimeMs ?? null,
    content: opts.textContent ?? "",
  };

  const extraControls = `
    <div class="seg-group" role="tablist" aria-label="View mode">
      <button type="button" class="seg-btn active" id="tab-preview" role="tab" aria-selected="true">Preview</button>
      ${!isReadOnly ? '<button type="button" class="seg-btn" id="tab-split" role="tab" aria-selected="false">Split</button>' : ""}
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
    .text-stage {
      display: flex;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .doc-pane {
      flex: 1;
      overflow: auto;
      padding: 18px 22px 48px;
      background: var(--bg);
      min-width: 0;
    }
    .doc-sheet {
      max-width: 960px;
      margin: 0 auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 22px 26px;
      min-height: calc(100vh - 108px);
    }
    .md-body h1, .md-body h2, .md-body h3, .md-body h4 {
      margin-top: 1.25em;
      margin-bottom: 0.45em;
      line-height: 1.25;
      color: var(--ink);
    }
    .md-body h1 { font-size: 23px; border-bottom: 1.5px solid var(--border); padding-bottom: 6px; margin-top: 0; }
    .md-body h2 { font-size: 18.5px; }
    .md-body h3 { font-size: 15.5px; }
    .md-body p { margin: 0.65em 0; color: var(--secondary); }
    .md-body img { max-width: 100%; border-radius: 6px; border: 1px solid var(--border); margin: 8px 0; }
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
    .md-body li.task-item { list-style: none; margin-left: -18px; display: flex; align-items: flex-start; gap: 7px; }
    .md-body li.task-item input[type="checkbox"] { margin-top: 4px; accent-color: var(--accent); cursor: pointer; }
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
      min-width: 0;
      background: var(--surface);
    }
    .editor-pane.active { display: flex; }
    .text-stage.is-split .editor-pane { border-right: 1.5px solid var(--border); }
    .doc-pane.hidden { display: none; }
    .md-fmt-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 5px 10px;
      background: var(--rail);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .md-fmt-btn {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      font-size: 11.5px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 4px;
      cursor: pointer;
    }
    .md-fmt-btn:hover { border-color: var(--accent); color: var(--accent); }
    #code-editor {
      flex: 1;
      width: 100%;
      border: none;
      outline: none;
      resize: none;
      padding: 16px 20px;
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
    <main id="text-stage" class="neev-stage text-stage">
      <section id="editor-pane" class="editor-pane">
        ${
          isMarkdown && !isReadOnly
            ? `<div class="md-fmt-bar" aria-label="Markdown formatting">
                <button type="button" class="md-fmt-btn" data-md="h1">H1</button>
                <button type="button" class="md-fmt-btn" data-md="h2">H2</button>
                <button type="button" class="md-fmt-btn" data-md="bold"><strong>B</strong></button>
                <button type="button" class="md-fmt-btn" data-md="italic"><em>I</em></button>
                <button type="button" class="md-fmt-btn" data-md="list">• List</button>
                <button type="button" class="md-fmt-btn" data-md="check">☐ Task</button>
                <button type="button" class="md-fmt-btn" data-md="table">▦ Table</button>
                <button type="button" class="md-fmt-btn" data-md="code">&lt;/&gt;</button>
              </div>`
            : ""
        }
        <textarea id="code-editor" spellcheck="${isMarkdown ? "true" : "false"}" ${isReadOnly ? "readonly" : ""}></textarea>
        <div class="editor-footer mono">
          <span id="editor-stats">0 lines · 0 chars</span>
          <span>${isReadOnly ? "Read-Only Mount (saving disabled)" : "Ctrl+S / Cmd+S to save"}</span>
        </div>
      </section>
      <section id="preview-pane" class="doc-pane">
        <div id="preview-content" class="doc-sheet ${isMarkdown ? "md-body" : ""}"></div>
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
      let baseMtimeMs = CFG.mtimeMs;
      let dirty = false;
      let mode = "preview";

      const stage = document.getElementById("text-stage");
      const previewPane = document.getElementById("preview-pane");
      const previewContent = document.getElementById("preview-content");
      const editorPane = document.getElementById("editor-pane");
      const editor = document.getElementById("code-editor");
      const statsEl = document.getElementById("editor-stats");
      const tabPreview = document.getElementById("tab-preview");
      const tabSplit = document.getElementById("tab-split");
      const tabEdit = document.getElementById("tab-edit");
      const saveBtn = document.getElementById("btn-save");
      const fmtBtn = document.getElementById("btn-format-json");
      const dirtyDot = document.getElementById("dirty-dot");

      function esc(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
      }

      function markDirty() {
        dirty = true;
        if (dirtyDot) dirtyDot.classList.add("visible");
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
          s = s.replace(/!\\[([^\\]]*)\\]\\((https?:\\/\\/[^)\\s]+|\\/(?:api|view)[^)\\s]+)\\)/g, '<img alt="$1" src="$2" />');
          s = s.replace(/\`([^\`]+)\`/g, "<code>$1</code>");
          s = s.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
          s = s.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
          s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
          s = s.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
          return s;
        }

        function splitTableRow(raw) {
          return raw.trim().replace(/^\\|/, "").replace(/\\|$/, "").split("|").map((c) => c.trim());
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
          // GFM Table
          if (line.trim().startsWith("|") && i + 1 < lines.length && /^\\s*\\|?[\\s:-]+\\|[\\s|:-]*$/.test(lines[i + 1] || "")) {
            closeLists();
            const headers = splitTableRow(line);
            i += 2;
            const rows = [];
            while (i < lines.length && (lines[i] || "").trim().startsWith("|")) {
              rows.push(splitTableRow(lines[i]));
              i++;
            }
            i--;
            const ths = headers.map((h) => "<th>" + inlineFmt(h) + "</th>").join("");
            const trs = rows.map((r) => "<tr>" + headers.map((_, ci) => "<td>" + inlineFmt(r[ci] || "") + "</td>").join("") + "</tr>").join("");
            out.push("<table><thead><tr>" + ths + "</tr></thead><tbody>" + trs + "</tbody></table>");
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
          const taskMatch = /^\\s*[-*+]\\s+\\[([ xX])\\]\\s+(.+)$/.exec(line);
          if (taskMatch) {
            if (inOl) { out.push("</ol>"); inOl = false; }
            if (!inUl) { out.push("<ul>"); inUl = true; }
            const checked = taskMatch[1].toLowerCase() === "x";
            out.push('<li class="task-item"><input type="checkbox" data-task-line="' + i + '"' + (checked ? " checked" : "") + (readOnly ? " disabled" : "") + ' /><span>' + inlineFmt(taskMatch[2]) + "</span></li>");
            continue;
          }
          const ulMatch = /^\\s*[-*+]\\s+(.+)$/.exec(line);
          if (ulMatch) {
            if (inOl) { out.push("</ol>"); inOl = false; }
            if (!inUl) { out.push("<ul>"); inUl = true; }
            out.push("<li>" + inlineFmt(ulMatch[1]) + "</li>");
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
            /\\b(import|export|from|const|let|var|function|return|async|await|class|interface|type|if|else|for|while|try|catch|def|elif|with|as|pass|True|False|None|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE)\\b/g,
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
          previewContent.querySelectorAll("input[data-task-line]").forEach((chk) => {
            chk.addEventListener("change", () => {
              const lineIdx = Number(chk.getAttribute("data-task-line"));
              const lines = content.replace(/\\r\\n/g, "\\n").split("\\n");
              if (lines[lineIdx] !== undefined) {
                lines[lineIdx] = chk.checked
                  ? lines[lineIdx].replace(/\\[ \\]/, "[x]")
                  : lines[lineIdx].replace(/\\[[xX]\\]/, "[ ]");
                content = lines.join("\\n");
                editor.value = content;
                markDirty();
                updateStats();
              }
            });
          });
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

      function setMode(nextMode) {
        mode = nextMode;
        const showPreview = nextMode === "preview" || nextMode === "split";
        const showEdit = nextMode === "edit" || nextMode === "split";
        tabPreview.classList.toggle("active", nextMode === "preview");
        if (tabSplit) tabSplit.classList.toggle("active", nextMode === "split");
        tabEdit.classList.toggle("active", nextMode === "edit");
        stage.classList.toggle("is-split", nextMode === "split");
        previewPane.classList.toggle("hidden", !showPreview);
        editorPane.classList.toggle("active", showEdit);
        if (showPreview) renderPreview();
        if (showEdit) editor.focus();
      }

      function wrapSelection(prefix, suffix, placeholder) {
        const start = editor.selectionStart;
        const end = editor.selectionEnd;
        const sel = editor.value.slice(start, end) || placeholder;
        editor.value = editor.value.slice(0, start) + prefix + sel + suffix + editor.value.slice(end);
        editor.selectionStart = start + prefix.length;
        editor.selectionEnd = start + prefix.length + sel.length;
        content = editor.value;
        markDirty();
        updateStats();
        if (mode === "split") renderPreview();
        editor.focus();
      }

      document.querySelectorAll("[data-md]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const k = btn.getAttribute("data-md");
          if (k === "h1") wrapSelection("# ", "", "Heading");
          else if (k === "h2") wrapSelection("## ", "", "Section");
          else if (k === "bold") wrapSelection("**", "**", "bold text");
          else if (k === "italic") wrapSelection("*", "*", "italic text");
          else if (k === "list") wrapSelection("- ", "", "List item");
          else if (k === "check") wrapSelection("- [ ] ", "", "Action item");
          else if (k === "code") wrapSelection("\`\`\`\\n", "\\n\`\`\`", "code");
          else if (k === "table") wrapSelection("\\n| Column 1 | Column 2 |\\n| --- | --- |\\n| ", " | Value |\\n", "Item");
        });
      });

      async function saveText(force) {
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
              ...(baseMtimeMs ? { baseMtimeMs } : {}),
              ...(force ? { force: true } : {}),
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.status === 409 && !force) {
            const overwrite = window.confirm("This file was updated on disk (likely by Kiran). Click OK to overwrite with your version, or Cancel to keep editing / reload.");
            if (overwrite) return await saveText(true);
            return;
          }
          if (!resp.ok) throw new Error(data.error || "Save failed (" + resp.status + ")");
          if (typeof data.mtimeMs === "number") baseMtimeMs = data.mtimeMs;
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
        markDirty();
        updateStats();
        if (mode === "split") renderPreview();
      });

      editor.addEventListener("keydown", (ev) => {
        if (ev.key === "Tab" && !readOnly) {
          ev.preventDefault();
          const start = editor.selectionStart;
          const end = editor.selectionEnd;
          editor.value = editor.value.slice(0, start) + "  " + editor.value.slice(end);
          editor.selectionStart = editor.selectionEnd = start + 2;
          content = editor.value;
          markDirty();
          updateStats();
          if (mode === "split") renderPreview();
        }
      });

      tabPreview.addEventListener("click", () => setMode("preview"));
      if (tabSplit) tabSplit.addEventListener("click", () => setMode("split"));
      tabEdit.addEventListener("click", () => setMode("edit"));
      if (saveBtn) saveBtn.addEventListener("click", () => void saveText(false));
      if (fmtBtn) {
        fmtBtn.addEventListener("click", () => {
          try {
            content = JSON.stringify(JSON.parse(content), null, 2) + "\\n";
            editor.value = content;
            markDirty();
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
          void saveText(false);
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

      const normBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, n, gl.STATIC_DRAW);
      const aNorm = gl.getAttribLocation(prog, "aNorm");
      gl.enableVertexAttribArray(aNorm);

      // Build accurate triangle-edge buffer for crisp wireframe mode (3 edges = 6 verts per triangle)
      const wirePos = new Float32Array(mesh.triCount * 18);
      const wireNorm = new Float32Array(mesh.triCount * 18);
      for (let t = 0; t < mesh.triCount; t++) {
        const s = t * 9;
        const d = t * 18;
        // Edge 0-1
        wirePos[d]=p[s]; wirePos[d+1]=p[s+1]; wirePos[d+2]=p[s+2];
        wirePos[d+3]=p[s+3]; wirePos[d+4]=p[s+4]; wirePos[d+5]=p[s+5];
        // Edge 1-2
        wirePos[d+6]=p[s+3]; wirePos[d+7]=p[s+4]; wirePos[d+8]=p[s+5];
        wirePos[d+9]=p[s+6]; wirePos[d+10]=p[s+7]; wirePos[d+11]=p[s+8];
        // Edge 2-0
        wirePos[d+12]=p[s+6]; wirePos[d+13]=p[s+7]; wirePos[d+14]=p[s+8];
        wirePos[d+15]=p[s]; wirePos[d+16]=p[s+1]; wirePos[d+17]=p[s+2];
        for (let k = 0; k < 6; k++) {
          wireNorm[d + k * 3] = n[s];
          wireNorm[d + k * 3 + 1] = n[s + 1];
          wireNorm[d + k * 3 + 2] = n[s + 2];
        }
      }
      const wirePosBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, wirePosBuf);
      gl.bufferData(gl.ARRAY_BUFFER, wirePos, gl.STATIC_DRAW);
      const wireNormBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, wireNormBuf);
      gl.bufferData(gl.ARRAY_BUFFER, wireNorm, gl.STATIC_DRAW);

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
      const wireVertCount = mesh.triCount * 6;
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
        if (wireframe) {
          gl.bindBuffer(gl.ARRAY_BUFFER, wirePosBuf);
          gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, wireNormBuf);
          gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.LINES, 0, wireVertCount);
        } else {
          gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
          gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
          gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLES, 0, vertCount);
        }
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

function renderExcelCoEditor(
  opts: FileViewerOptions,
  data: OfficeSpreadsheetResult,
  theme: "limestone" | "basalt",
): string {
  const isXlsx = opts.ext.toLowerCase() === ".xlsx";
  const isReadOnly = opts.access !== "rw" || !isXlsx;
  const initialSheets = (data.sheets.length > 0 ? data.sheets : [{ name: "Sheet1", rowCount: 4, colCount: 4, rows: [], formulas: [] }]).map(
    (sh) => {
      const rCount = Math.max(sh.rows.length, sh.formulas?.length ?? 0, 5);
      let cCount = Math.max(sh.colCount, 4);
      for (const r of sh.rows) cCount = Math.max(cCount, r.length);
      for (const f of sh.formulas ?? []) cCount = Math.max(cCount, f.length);
      const raw: string[][] = [];
      for (let r = 0; r < rCount; r++) {
        const row: string[] = [];
        for (let c = 0; c < cCount; c++) {
          const formula = sh.formulas?.[r]?.[c] ?? "";
          const val = sh.rows?.[r]?.[c] ?? "";
          row.push(formula || val);
        }
        raw.push(row);
      }
      return { name: sh.name || "Sheet1", raw };
    },
  );

  const config = {
    rootId: opts.rootId,
    relPath: opts.relPath,
    name: opts.name,
    ext: opts.ext.toLowerCase(),
    access: opts.access,
    readOnly: isReadOnly,
    readOnlyReason: opts.access !== "rw" ? "Mounted read-only (RO)" : !isXlsx ? `Legacy ${opts.ext.toLowerCase()} (read-only)` : "",
    saveUrl: "/api/files/office/xlsx",
    mtimeMs: opts.mtimeMs ?? null,
    sheets: initialSheets,
  };

  const extraControls = `
    <button type="button" class="btn btn-subtle" id="btn-xl-row" ${isReadOnly ? "disabled" : ""}>+ Row</button>
    <button type="button" class="btn btn-subtle" id="btn-xl-col" ${isReadOnly ? "disabled" : ""}>+ Col</button>
    <button type="button" class="btn btn-subtle" id="btn-xl-sheet" ${isReadOnly ? "disabled" : ""}>+ Sheet</button>
    <button type="button" class="btn btn-subtle" id="btn-xl-ask-range" title="Send selected cells to Kiran">✦ Ask Range</button>
    <button type="button" class="btn btn-accent" id="btn-save" ${isReadOnly ? "disabled" : ""}>Save</button>
  `;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Excel</title>
  <style>
    ${SHARED_THEME_CSS}
    .xl-tabs-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 12px;
      background: var(--rail);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .xl-tabs { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; }
    .xl-tab {
      padding: 4px 10px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--secondary);
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .xl-tab.is-active {
      background: var(--accent);
      color: #fff;
      border-color: var(--accent);
    }
    .xl-search {
      padding: 4px 9px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      font-size: 12px;
      width: 190px;
    }
    .xl-fx-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }
    .xl-ref-pill {
      min-width: 72px;
      padding: 3px 8px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--rail);
      color: var(--ink);
      font-size: 11.5px;
      font-weight: 800;
      text-align: center;
    }
    .xl-fx-label {
      font-style: italic;
      font-weight: 800;
      color: var(--accent);
      font-size: 13px;
      user-select: none;
    }
    .xl-fx-input {
      flex: 1;
      padding: 4px 9px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--elevated);
      color: var(--ink);
      font-size: 12.5px;
      outline: none;
    }
    .xl-fx-input:focus { border-color: var(--accent); }
    .xl-meta {
      font-size: 11px;
      color: var(--muted);
      white-space: nowrap;
    }
    .xl-wrap {
      flex: 1;
      overflow: auto;
      background: var(--bg);
      padding: 8px 10px 24px;
    }
    table.xl-grid {
      border-collapse: separate;
      border-spacing: 0;
      width: max-content;
      min-width: 100%;
      background: var(--surface);
      border: 1px solid var(--border);
      font-size: 12.5px;
    }
    .xl-grid th, .xl-grid td {
      border-right: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
      padding: 0;
      min-width: 108px;
      max-width: 340px;
      vertical-align: middle;
    }
    .xl-grid thead th {
      position: sticky;
      top: 0;
      z-index: 5;
      background: var(--rail);
      color: var(--secondary);
      font-size: 11px;
      font-weight: 800;
      text-align: center;
      padding: 5px 8px;
      user-select: none;
    }
    .xl-grid .row-num {
      min-width: 48px;
      width: 48px;
      text-align: center;
      padding: 4px 6px;
      color: var(--muted);
      background: var(--rail);
      font-size: 11px;
      position: sticky;
      left: 0;
      z-index: 3;
      user-select: none;
    }
    .xl-grid thead .row-num { z-index: 6; }
    .xl-cell {
      width: 100%;
      min-height: 29px;
      padding: 4px 8px;
      border: 2px solid transparent;
      background: transparent;
      color: var(--ink);
      font: inherit;
      outline: none;
    }
    .xl-cell:focus {
      border-color: var(--accent);
      background: var(--elevated);
    }
    .xl-cell.is-formula {
      color: var(--cobalt);
      font-weight: 600;
    }
    td.is-selected {
      background: var(--accent-soft);
    }
    td.is-anchor {
      box-shadow: inset 0 0 0 1.5px var(--accent);
    }
    .row-del-btn {
      border: none;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      font-size: 11px;
      padding: 0 2px;
      opacity: 0.45;
    }
    tr:hover .row-del-btn { opacity: 1; }
    .row-del-btn:hover { color: var(--crimson); }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="excel">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: isReadOnly ? "ro" : opts.access,
      rawUrl: opts.rawUrl,
      theme,
      extraControlsHtml: extraControls,
    })}
    <div class="xl-tabs-bar">
      <div class="xl-tabs" id="xl-tabs" role="tablist"></div>
      <div style="display:flex;align-items:center;gap:10px;">
        <span class="xl-meta mono" id="xl-dims"></span>
        <input id="xl-filter" class="xl-search" type="search" placeholder="Filter rows…" />
      </div>
    </div>
    <div class="xl-fx-bar">
      <span class="xl-ref-pill mono" id="xl-ref">A1</span>
      <span class="xl-fx-label">fx</span>
      <input id="xl-fx" class="xl-fx-input mono" type="text" placeholder="Value or formula (=SUM(B2:B5), =B2*C2, =AVERAGE(...))" ${isReadOnly ? "readonly" : ""} />
      ${isReadOnly ? `<span class="xl-meta" style="color:var(--turmeric);font-weight:700;">${escapeHtml(config.readOnlyReason)}</span>` : '<span class="xl-meta">Shift+Click for range · Ctrl+S to save</span>'}
    </div>
    <main class="neev-stage">
      <div class="xl-wrap">
        <table class="xl-grid" id="xl-grid">
          <thead id="xl-head"></thead>
          <tbody id="xl-body"></tbody>
        </table>
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const CFG = ${safeJsonForScript(config)};
      const readOnly = !!CFG.readOnly;
      const sheets = CFG.sheets;
      let activeIdx = 0;
      let anchor = { r: 0, c: 0 };
      let selEnd = { r: 0, c: 0 };
      let filterText = "";
      let dirty = false;
      let lastMtimeMs = CFG.mtimeMs;

      const tabsEl = document.getElementById("xl-tabs");
      const headEl = document.getElementById("xl-head");
      const bodyEl = document.getElementById("xl-body");
      const refEl = document.getElementById("xl-ref");
      const fxEl = document.getElementById("xl-fx");
      const dimsEl = document.getElementById("xl-dims");
      const filterEl = document.getElementById("xl-filter");
      const dirtyDot = document.getElementById("dirty-dot");
      const saveBtn = document.getElementById("btn-save");
      const addRowBtn = document.getElementById("btn-xl-row");
      const addColBtn = document.getElementById("btn-xl-col");
      const addSheetBtn = document.getElementById("btn-xl-sheet");
      const askRangeBtn = document.getElementById("btn-xl-ask-range");

      function colToLetters(c) {
        let n = c + 1;
        let out = "";
        while (n > 0) {
          const rem = (n - 1) % 26;
          out = String.fromCharCode(65 + rem) + out;
          n = Math.floor((n - 1) / 26);
        }
        return out;
      }

      function lettersToCol(str) {
        let col = 0;
        const s = str.toUpperCase();
        for (let i = 0; i < s.length; i++) {
          col = col * 26 + (s.charCodeAt(i) - 64);
        }
        return col - 1;
      }

      function cellRef(r, c) {
        return colToLetters(c) + String(r + 1);
      }

      function parseCellRef(token) {
        const m = /^\\$?([A-Za-z]{1,3})\\$?(\\d{1,6})$/.exec(token.trim());
        if (!m) return null;
        return { r: Number(m[2]) - 1, c: lettersToCol(m[1]) };
      }

      function markDirty(next) {
        dirty = next;
        if (dirtyDot) dirtyDot.classList.toggle("visible", dirty);
      }

      // Safe recursive-descent formula evaluator (no eval / new Function)
      function tokenizeFormula(expr) {
        const tokens = [];
        let i = 0;
        while (i < expr.length) {
          const ch = expr[i];
          if (/\\s/.test(ch)) { i++; continue; }
          if (ch === '"') {
            let s = "";
            i++;
            while (i < expr.length) {
              if (expr[i] === '"') {
                if (expr[i + 1] === '"') { s += '"'; i += 2; continue; }
                i++;
                break;
              }
              s += expr[i++];
            }
            tokens.push({ t: "str", v: s });
            continue;
          }
          if (/[0-9.]/.test(ch)) {
            let num = "";
            while (i < expr.length && /[0-9.]/.test(expr[i])) num += expr[i++];
            tokens.push({ t: "num", v: Number(num) });
            continue;
          }
          if (/[A-Za-z_$]/.test(ch)) {
            let id = "";
            while (i < expr.length && /[A-Za-z0-9_$]/.test(expr[i])) id += expr[i++];
            tokens.push({ t: "id", v: id });
            continue;
          }
          const two = expr.slice(i, i + 2);
          if (two === "<=" || two === ">=" || two === "<>" || two === "!=") {
            tokens.push({ t: "op", v: two });
            i += 2;
            continue;
          }
          if ("+-*/(),:=<>".includes(ch)) {
            tokens.push({ t: "op", v: ch });
            i++;
            continue;
          }
          throw new Error("Unexpected char " + ch);
        }
        return tokens;
      }

      function evalCellValue(sheet, r, c, visited) {
        if (r < 0 || c < 0 || r >= sheet.raw.length || c >= (sheet.raw[r] || []).length) return "";
        const raw = String(sheet.raw[r][c] ?? "");
        if (!raw.startsWith("=")) {
          if (raw === "") return "";
          const n = Number(raw);
          return !Number.isNaN(n) && raw.trim() !== "" ? n : raw;
        }
        const key = r + ":" + c;
        if (visited.has(key)) return "#CYCLE!";
        visited.add(key);
        try {
          const val = evalFormulaExpr(sheet, raw.slice(1), visited);
          visited.delete(key);
          return val;
        } catch (err) {
          visited.delete(key);
          return err && err.message === "#DIV/0!" ? "#DIV/0!" : "#ERR";
        }
      }

      function toNum(v) {
        if (typeof v === "number") return Number.isFinite(v) ? v : 0;
        if (typeof v === "boolean") return v ? 1 : 0;
        const s = String(v ?? "").trim();
        if (!s) return 0;
        const n = Number(s);
        return Number.isFinite(n) ? n : 0;
      }

      function evalFormulaExpr(sheet, expr, visited) {
        const tokens = tokenizeFormula(expr);
        let pos = 0;
        const peek = (off) => tokens[pos + (off || 0)];
        const consume = () => tokens[pos++];

        function collectRange(aRef, bRef) {
          const r1 = Math.min(aRef.r, bRef.r);
          const r2 = Math.max(aRef.r, bRef.r);
          const c1 = Math.min(aRef.c, bRef.c);
          const c2 = Math.max(aRef.c, bRef.c);
          const out = [];
          for (let rr = r1; rr <= r2; rr++) {
            for (let cc = c1; cc <= c2; cc++) {
              out.push(evalCellValue(sheet, rr, cc, visited));
            }
          }
          return out;
        }

        function parseCompare() {
          let left = parseAddSub();
          while (peek() && peek().t === "op" && ["=", "!=", "<>", "<", ">", "<=", ">="].includes(peek().v)) {
            const op = consume().v;
            const right = parseAddSub();
            if (op === "=") left = left == right;
            else if (op === "!=" || op === "<>") left = left != right;
            else if (op === "<") left = toNum(left) < toNum(right);
            else if (op === ">") left = toNum(left) > toNum(right);
            else if (op === "<=") left = toNum(left) <= toNum(right);
            else if (op === ">=") left = toNum(left) >= toNum(right);
          }
          return left;
        }

        function parseAddSub() {
          let left = parseMulDiv();
          while (peek() && peek().t === "op" && (peek().v === "+" || peek().v === "-")) {
            const op = consume().v;
            const right = parseMulDiv();
            left = op === "+" ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
          }
          return left;
        }

        function parseMulDiv() {
          let left = parseUnary();
          while (peek() && peek().t === "op" && (peek().v === "*" || peek().v === "/")) {
            const op = consume().v;
            const right = parseUnary();
            if (op === "*") left = toNum(left) * toNum(right);
            else {
              const denom = toNum(right);
              if (denom === 0) throw new Error("#DIV/0!");
              left = toNum(left) / denom;
            }
          }
          return left;
        }

        function parseUnary() {
          if (peek() && peek().t === "op" && peek().v === "-") {
            consume();
            return -toNum(parseUnary());
          }
          if (peek() && peek().t === "op" && peek().v === "+") {
            consume();
            return toNum(parseUnary());
          }
          return parsePrimary();
        }

        function parsePrimary() {
          const tok = peek();
          if (!tok) return 0;
          if (tok.t === "num") { consume(); return tok.v; }
          if (tok.t === "str") { consume(); return tok.v; }
          if (tok.t === "op" && tok.v === "(") {
            consume();
            const val = parseCompare();
            if (peek() && peek().t === "op" && peek().v === ")") consume();
            return val;
          }
          if (tok.t === "id") {
            const id = consume().v;
            // Function call
            if (peek() && peek().t === "op" && peek().v === "(") {
              consume();
              const fn = id.toUpperCase();
              const args = [];
              if (!(peek() && peek().t === "op" && peek().v === ")")) {
                while (pos < tokens.length) {
                  // Range arg e.g. A1:C5
                  if (
                    peek() && peek().t === "id" &&
                    peek(1) && peek(1).t === "op" && peek(1).v === ":" &&
                    peek(2) && peek(2).t === "id"
                  ) {
                    const startRef = parseCellRef(consume().v);
                    consume(); // :
                    const endRef = parseCellRef(consume().v);
                    if (startRef && endRef) {
                      args.push({ isRange: true, values: collectRange(startRef, endRef) });
                    } else {
                      args.push({ isRange: false, value: 0 });
                    }
                  } else {
                    args.push({ isRange: false, value: parseCompare() });
                  }
                  if (peek() && peek().t === "op" && peek().v === ",") { consume(); continue; }
                  break;
                }
              }
              if (peek() && peek().t === "op" && peek().v === ")") consume();

              const flat = [];
              for (const a of args) {
                if (a.isRange) flat.push(...a.values);
                else flat.push(a.value);
              }
              const nums = flat.filter((v) => typeof v === "number" && Number.isFinite(v));
              if (fn === "SUM") return nums.reduce((a, b) => a + b, 0);
              if (fn === "AVERAGE" || fn === "AVG") return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
              if (fn === "MIN") return nums.length ? Math.min(...nums) : 0;
              if (fn === "MAX") return nums.length ? Math.max(...nums) : 0;
              if (fn === "COUNT") return nums.length;
              if (fn === "COUNTA") return flat.filter((v) => String(v ?? "").trim() !== "").length;
              if (fn === "ABS") return Math.abs(toNum(flat[0]));
              if (fn === "ROUND") {
                const digits = Math.max(0, Math.min(10, Math.round(toNum(flat[1] ?? 0))));
                const p = Math.pow(10, digits);
                return Math.round(toNum(flat[0]) * p) / p;
              }
              if (fn === "IF") return flat[0] ? (flat[1] ?? "") : (flat[2] ?? "");
              throw new Error("#NAME?");
            }
            if (id.toUpperCase() === "TRUE") return true;
            if (id.toUpperCase() === "FALSE") return false;
            const ref = parseCellRef(id);
            if (ref) return evalCellValue(sheet, ref.r, ref.c, visited);
            return id;
          }
          consume();
          return 0;
        }

        return parseCompare();
      }

      function formatDisplay(sheet, r, c) {
        const raw = String((sheet.raw[r] && sheet.raw[r][c]) ?? "");
        if (!raw.startsWith("=")) return raw;
        const val = evalCellValue(sheet, r, c, new Set());
        if (typeof val === "number") {
          const rounded = Math.round(val * 1e10) / 1e10;
          return String(rounded);
        }
        return String(val ?? "");
      }

      function getSelectionBounds() {
        return {
          r1: Math.min(anchor.r, selEnd.r),
          r2: Math.max(anchor.r, selEnd.r),
          c1: Math.min(anchor.c, selEnd.c),
          c2: Math.max(anchor.c, selEnd.c),
        };
      }

      function getSelectionRefLabel() {
        const b = getSelectionBounds();
        if (b.r1 === b.r2 && b.c1 === b.c2) return cellRef(b.r1, b.c1);
        return cellRef(b.r1, b.c1) + ":" + cellRef(b.r2, b.c2);
      }

      function getSelectionPreviewText() {
        const sh = sheets[activeIdx];
        const b = getSelectionBounds();
        const lines = [];
        for (let r = b.r1; r <= Math.min(b.r2, b.r1 + 24); r++) {
          const cells = [];
          for (let c = b.c1; c <= Math.min(b.c2, b.c1 + 12); c++) {
            const raw = (sh.raw[r] && sh.raw[r][c]) || "";
            const disp = formatDisplay(sh, r, c);
            cells.push(raw.startsWith("=") ? disp + " (" + raw + ")" : disp);
          }
          lines.push(cells.join(" | "));
        }
        return lines.join("\\n");
      }

      function syncSelectionUI() {
        const sh = sheets[activeIdx];
        const b = getSelectionBounds();
        const refLabel = getSelectionRefLabel();
        refEl.textContent = refLabel;
        fxEl.value = (sh.raw[anchor.r] && sh.raw[anchor.r][anchor.c]) || "";
        bodyEl.querySelectorAll("td[data-r]").forEach((td) => {
          const rr = Number(td.dataset.r);
          const cc = Number(td.dataset.c);
          const inSel = rr >= b.r1 && rr <= b.r2 && cc >= b.c1 && cc <= b.c2;
          td.classList.toggle("is-selected", inSel);
          td.classList.toggle("is-anchor", rr === anchor.r && cc === anchor.c);
        });
        if (window.__neevReportContext) {
          const rows = [];
          for (let r = b.r1; r <= Math.min(b.r2, b.r1 + 15); r++) rows.push(r + 1);
          window.__neevReportContext({
            selectedRows: rows,
            selectionSnippet: (sh.name + "!" + refLabel + ": " + getSelectionPreviewText()).slice(0, 220),
          });
        }
      }

      function refreshFormulaDisplays() {
        const sh = sheets[activeIdx];
        bodyEl.querySelectorAll("input.xl-cell").forEach((inp) => {
          if (document.activeElement === inp) return;
          const r = Number(inp.dataset.r);
          const c = Number(inp.dataset.c);
          const raw = (sh.raw[r] && sh.raw[r][c]) || "";
          inp.value = formatDisplay(sh, r, c);
          inp.classList.toggle("is-formula", raw.startsWith("="));
        });
      }

      function renderTabs() {
        tabsEl.innerHTML = "";
        sheets.forEach((sh, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "xl-tab" + (idx === activeIdx ? " is-active" : "");
          btn.textContent = sh.name + " (" + sh.raw.length + ")";
          btn.addEventListener("click", () => {
            activeIdx = idx;
            anchor = { r: 0, c: 0 };
            selEnd = { r: 0, c: 0 };
            renderTabs();
            renderGrid();
          });
          tabsEl.appendChild(btn);
        });
      }

      function renderGrid() {
        const sh = sheets[activeIdx];
        const colCount = Math.max(1, sh.raw.reduce((m, row) => Math.max(m, row.length), 0));
        sh.raw.forEach((row) => {
          while (row.length < colCount) row.push("");
        });
        dimsEl.textContent = sh.name + " · " + sh.raw.length + " rows × " + colCount + " cols";

        // Column letters header
        headEl.innerHTML = "";
        const htr = document.createElement("tr");
        const corner = document.createElement("th");
        corner.className = "row-num mono";
        corner.textContent = "#";
        htr.appendChild(corner);
        for (let c = 0; c < colCount; c++) {
          const th = document.createElement("th");
          th.className = "mono";
          th.textContent = colToLetters(c);
          htr.appendChild(th);
        }
        headEl.appendChild(htr);

        // Rows
        bodyEl.innerHTML = "";
        const q = filterText.trim().toLowerCase();
        for (let r = 0; r < sh.raw.length; r++) {
          const row = sh.raw[r];
          if (q) {
            const matched = row.some((v, c) => String(v).toLowerCase().includes(q) || formatDisplay(sh, r, c).toLowerCase().includes(q));
            if (!matched) continue;
          }
          const tr = document.createElement("tr");
          const numTd = document.createElement("td");
          numTd.className = "row-num mono";
          numTd.textContent = String(r + 1);
          if (!readOnly && sh.raw.length > 1) {
            const del = document.createElement("button");
            del.type = "button";
            del.className = "row-del-btn";
            del.title = "Delete row " + (r + 1);
            del.textContent = "×";
            del.addEventListener("click", () => {
              sh.raw.splice(r, 1);
              markDirty(true);
              renderTabs();
              renderGrid();
            });
            numTd.appendChild(document.createTextNode(" "));
            numTd.appendChild(del);
          }
          tr.appendChild(numTd);

          for (let c = 0; c < colCount; c++) {
            const td = document.createElement("td");
            td.dataset.r = String(r);
            td.dataset.c = String(c);
            const inp = document.createElement("input");
            inp.className = "xl-cell";
            const raw = row[c] || "";
            inp.value = formatDisplay(sh, r, c);
            if (raw.startsWith("=")) inp.classList.add("is-formula");
            if (readOnly) inp.readOnly = true;
            inp.dataset.r = String(r);
            inp.dataset.c = String(c);

            inp.addEventListener("mousedown", (ev) => {
              if (ev.shiftKey) {
                ev.preventDefault();
                selEnd = { r, c };
                syncSelectionUI();
              } else {
                anchor = { r, c };
                selEnd = { r, c };
                syncSelectionUI();
              }
            });
            inp.addEventListener("focus", () => {
              anchor = { r, c };
              const curRaw = sh.raw[r][c] || "";
              inp.value = curRaw;
              fxEl.value = curRaw;
              syncSelectionUI();
            });
            inp.addEventListener("input", () => {
              sh.raw[r][c] = inp.value;
              fxEl.value = inp.value;
              inp.classList.toggle("is-formula", inp.value.startsWith("="));
              markDirty(true);
              refreshFormulaDisplays();
            });
            inp.addEventListener("blur", () => {
              const curRaw = sh.raw[r][c] || "";
              inp.value = formatDisplay(sh, r, c);
              inp.classList.toggle("is-formula", curRaw.startsWith("="));
              refreshFormulaDisplays();
            });
            inp.addEventListener("keydown", (ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                const next = bodyEl.querySelector('input[data-r="' + (r + 1) + '"][data-c="' + c + '"]');
                if (next) {
                  anchor = { r: r + 1, c };
                  selEnd = { r: r + 1, c };
                  next.focus();
                } else {
                  inp.blur();
                }
              } else if (ev.key === "ArrowDown" && !ev.altKey) {
                const next = bodyEl.querySelector('input[data-r="' + (r + 1) + '"][data-c="' + c + '"]');
                if (next) { ev.preventDefault(); anchor = { r: r + 1, c }; selEnd = { r: r + 1, c }; next.focus(); }
              } else if (ev.key === "ArrowUp" && !ev.altKey) {
                const prev = bodyEl.querySelector('input[data-r="' + (r - 1) + '"][data-c="' + c + '"]');
                if (prev) { ev.preventDefault(); anchor = { r: r - 1, c }; selEnd = { r: r - 1, c }; prev.focus(); }
              }
            });
            td.appendChild(inp);
            tr.appendChild(td);
          }
          bodyEl.appendChild(tr);
        }
        syncSelectionUI();
      }

      if (fxEl) {
        fxEl.addEventListener("input", () => {
          if (readOnly) return;
          const sh = sheets[activeIdx];
          if (!sh.raw[anchor.r]) return;
          sh.raw[anchor.r][anchor.c] = fxEl.value;
          markDirty(true);
          refreshFormulaDisplays();
        });
        fxEl.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            refreshFormulaDisplays();
            const next = bodyEl.querySelector('input[data-r="' + (anchor.r + 1) + '"][data-c="' + anchor.c + '"]');
            if (next) { anchor = { r: anchor.r + 1, c: anchor.c }; selEnd = { ...anchor }; next.focus(); }
          }
        });
      }

      function coerceCellForSave(raw) {
        const s = String(raw ?? "");
        if (s === "") return "";
        if (s.startsWith("=")) return s;
        if (/^-?\\d+(\\.\\d+)?$/.test(s.trim())) {
          const n = Number(s.trim());
          if (Number.isFinite(n)) return n;
        }
        return s;
      }

      async function saveWorkbook(forceOverwrite) {
        if (readOnly) {
          window.__neevToast(CFG.readOnlyReason || "Workbook is read-only.", "err");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
          const payloadSheets = sheets.map((sh) => ({
            name: sh.name,
            rows: sh.raw.map((row) => row.map(coerceCellForSave)),
          }));
          const payload = {
            rootId: CFG.rootId,
            relPath: CFG.relPath,
            sheets: payloadSheets,
            preserveUntouchedSheets: false,
          };
          if (forceOverwrite === true) payload.force = true;
          else if (typeof lastMtimeMs === "number") payload.baseMtimeMs = lastMtimeMs;

          const resp = await fetch(CFG.saveUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const out = await resp.json().catch(() => ({}));
          if (resp.status === 409) {
            const ok = window.confirm((out.error || "Workbook was modified externally.") + "\\n\\nOverwrite with your edits? Click Cancel to reload.");
            if (ok) {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save";
              return saveWorkbook(true);
            }
            window.location.reload();
            return;
          }
          if (!resp.ok) throw new Error(out.error || "Save failed (" + resp.status + ")");
          if (typeof out.mtimeMs === "number") lastMtimeMs = out.mtimeMs;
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
          const sh = sheets[activeIdx];
          const cols = Math.max(1, sh.raw[0] ? sh.raw[0].length : 4);
          sh.raw.push(new Array(cols).fill(""));
          markDirty(true);
          renderTabs();
          renderGrid();
        });
      }
      if (addColBtn) {
        addColBtn.addEventListener("click", () => {
          if (readOnly) return;
          const sh = sheets[activeIdx];
          sh.raw.forEach((row) => row.push(""));
          markDirty(true);
          renderGrid();
        });
      }
      if (addSheetBtn) {
        addSheetBtn.addEventListener("click", () => {
          if (readOnly) return;
          const base = "Sheet" + (sheets.length + 1);
          sheets.push({ name: base, raw: [["Column A", "Column B", "Column C", "Column D"], ["", "", "", ""], ["", "", "", ""], ["", "", "", ""]] });
          activeIdx = sheets.length - 1;
          anchor = { r: 0, c: 0 };
          selEnd = { r: 0, c: 0 };
          markDirty(true);
          renderTabs();
          renderGrid();
        });
      }
      if (askRangeBtn) {
        askRangeBtn.addEventListener("click", () => {
          const sh = sheets[activeIdx];
          const rangeLabel = sh.name + "!" + getSelectionRefLabel();
          const preview = getSelectionPreviewText();
          window.__neevAskKiran({
            label: rangeLabel,
            rangeLabel,
            selectionText: preview,
            prompt: "Review " + rangeLabel + " in " + CFG.name + ":",
          });
        });
      }
      if (saveBtn) saveBtn.addEventListener("click", () => saveWorkbook(false));
      if (filterEl) {
        filterEl.addEventListener("input", () => {
          filterText = filterEl.value;
          renderGrid();
        });
      }
      window.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          saveWorkbook(false);
        }
      });

      renderTabs();
      renderGrid();
    })();
  </script>
</body>
</html>`;
}

function renderWordCoEditor(
  opts: FileViewerOptions,
  data: OfficeWordResult,
  theme: "limestone" | "basalt",
): string {
  const isReadOnly = opts.access !== "rw";
  const safeHtml = sanitizeOfficeHtml(
    data.html && data.html.trim()
      ? data.html
      : `<p>${escapeHtml(data.text || "").replace(/\n\n+/g, "</p><p>").replace(/\n/g, "<br/>")}</p>`,
  );

  const config = {
    rootId: opts.rootId,
    relPath: opts.relPath,
    name: opts.name,
    access: opts.access,
    readOnly: isReadOnly,
    saveUrl: "/api/files/office/docx",
    mtimeMs: opts.mtimeMs ?? null,
  };

  const extraControls = `
    <button type="button" class="btn btn-accent" id="btn-save" ${isReadOnly ? "disabled" : ""}>Save</button>
  `;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Word</title>
  <style>
    ${SHARED_THEME_CSS}
    .word-fmt-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      background: var(--rail);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .word-fmt-group {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .fmt-btn {
      padding: 4px 8px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .fmt-btn:hover { border-color: var(--accent); color: var(--accent); }
    .fmt-sep { width: 1px; height: 18px; background: var(--border); margin: 0 3px; }
    .word-meta { font-size: 11.5px; color: var(--muted); }
    .word-stage {
      flex: 1;
      overflow: auto;
      padding: 20px 18px 48px;
      background: var(--bg);
    }
    .office-doc {
      max-width: 800px;
      min-height: 70vh;
      margin: 0 auto;
      padding: 32px 40px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 2px 14px rgba(0, 0, 0, 0.04);
      line-height: 1.7;
      font-size: 14.5px;
      color: var(--ink);
      outline: none;
    }
    .office-doc:focus { border-color: var(--accent); }
    .office-doc h1 { font-size: 1.65em; margin: 0.4em 0 0.5em; line-height: 1.25; }
    .office-doc h2 { font-size: 1.32em; margin: 1.1em 0 0.4em; line-height: 1.3; }
    .office-doc h3 { font-size: 1.12em; margin: 1em 0 0.35em; line-height: 1.35; }
    .office-doc p { margin: 0.55em 0; }
    .office-doc ul, .office-doc ol { margin: 0.55em 0; padding-left: 24px; }
    .office-doc blockquote {
      margin: 0.8em 0;
      padding: 6px 14px;
      border-left: 3px solid var(--accent);
      background: var(--rail);
      color: var(--secondary);
    }
    .office-doc table { border-collapse: collapse; width: 100%; margin: 14px 0; }
    .office-doc td, .office-doc th {
      border: 1px solid var(--border);
      padding: 7px 10px;
      min-width: 60px;
      vertical-align: top;
    }
    .office-doc th { background: var(--rail); font-weight: 700; text-align: left; }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="word">
    ${renderTopBar({
      rootId: opts.rootId,
      relPath: opts.relPath,
      name: opts.name,
      access: opts.access,
      rawUrl: opts.rawUrl,
      theme,
      extraControlsHtml: extraControls,
    })}
    <div class="word-fmt-bar">
      <div class="word-fmt-group">
        ${
          !isReadOnly
            ? `
          <button type="button" class="fmt-btn" data-cmd="h1" title="Heading 1">H1</button>
          <button type="button" class="fmt-btn" data-cmd="h2" title="Heading 2">H2</button>
          <button type="button" class="fmt-btn" data-cmd="h3" title="Heading 3">H3</button>
          <button type="button" class="fmt-btn" data-cmd="p" title="Normal Paragraph">¶</button>
          <span class="fmt-sep"></span>
          <button type="button" class="fmt-btn" data-cmd="bold" title="Bold"><strong>B</strong></button>
          <button type="button" class="fmt-btn" data-cmd="italic" title="Italic"><em>I</em></button>
          <span class="fmt-sep"></span>
          <button type="button" class="fmt-btn" data-cmd="ul" title="Bullet List">• List</button>
          <button type="button" class="fmt-btn" data-cmd="ol" title="Numbered List">1. List</button>
          <button type="button" class="fmt-btn" data-cmd="quote" title="Quote">Quote</button>
          <button type="button" class="fmt-btn" data-cmd="table" title="Insert Table">+ Table</button>
        `
            : '<span class="word-meta" style="color:var(--turmeric);font-weight:700;">Read-Only Mount</span>'
        }
      </div>
      <div class="word-meta mono">
        <span id="doc-word-count">${data.wordCount.toLocaleString()} words</span>
        ${!isReadOnly ? " · Select text to Ask Kiran · Ctrl+S to save" : ""}
      </div>
    </div>
    <main class="neev-stage">
      <div class="word-stage">
        <article id="word-editor" class="office-doc" ${!isReadOnly ? 'contenteditable="true" spellcheck="true"' : ""}>${safeHtml}</article>
      </div>
    </main>
  </div>
  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const CFG = ${safeJsonForScript(config)};
      const readOnly = !!CFG.readOnly;
      const editor = document.getElementById("word-editor");
      const wordCountEl = document.getElementById("doc-word-count");
      const dirtyDot = document.getElementById("dirty-dot");
      const saveBtn = document.getElementById("btn-save");
      let dirty = false;
      let lastMtimeMs = CFG.mtimeMs;

      function markDirty(next) {
        dirty = next;
        if (dirtyDot) dirtyDot.classList.toggle("visible", dirty);
      }

      function updateWordCount() {
        const text = (editor.innerText || "").trim();
        const count = text ? text.split(/\\s+/).filter(Boolean).length : 0;
        if (wordCountEl) wordCountEl.textContent = count.toLocaleString() + " words";
      }

      function serializeInline(node) {
        if (node.nodeType === 3) return node.nodeValue || "";
        if (node.nodeType !== 1) return "";
        const tag = node.tagName.toUpperCase();
        if (tag === "BR") return "\\n";
        let inner = "";
        node.childNodes.forEach((ch) => { inner += serializeInline(ch); });
        if (!inner) return "";
        if (tag === "STRONG" || tag === "B") return "**" + inner + "**";
        if (tag === "EM" || tag === "I") return "*" + inner + "*";
        return inner;
      }

      function serializeDomToBlocks(root) {
        const blocks = [];
        function walk(container) {
          container.childNodes.forEach((node) => {
            if (node.nodeType === 3) {
              const t = (node.nodeValue || "").trim();
              if (t) blocks.push({ kind: "p", text: t });
              return;
            }
            if (node.nodeType !== 1) return;
            const tag = node.tagName.toUpperCase();
            if (tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4") {
              const kind = tag === "H1" ? "h1" : tag === "H2" ? "h2" : "h3";
              const text = serializeInline(node).trim();
              if (text) blocks.push({ kind, text });
            } else if (tag === "BLOCKQUOTE") {
              const text = serializeInline(node).trim();
              if (text) blocks.push({ kind: "quote", text });
            } else if (tag === "UL") {
              node.querySelectorAll(":scope > li").forEach((li) => {
                const text = serializeInline(li).trim();
                if (text) blocks.push({ kind: "li", text });
              });
            } else if (tag === "OL") {
              let idx = 1;
              node.querySelectorAll(":scope > li").forEach((li) => {
                const text = serializeInline(li).trim();
                if (text) blocks.push({ kind: "p", text: idx + ". " + text });
                idx++;
              });
            } else if (tag === "TABLE") {
              const rows = [];
              node.querySelectorAll("tr").forEach((tr) => {
                const cells = [];
                tr.querySelectorAll("th, td").forEach((cell) => {
                  cells.push(serializeInline(cell).replace(/\\s+/g, " ").trim());
                });
                if (cells.length > 0) rows.push(cells);
              });
              if (rows.length > 0) blocks.push({ kind: "table", rows });
            } else if (tag === "P" || tag === "PRE") {
              const text = serializeInline(node).trim();
              if (text) blocks.push({ kind: "p", text });
            } else if (tag === "DIV" || tag === "SECTION" || tag === "ARTICLE") {
              const hasBlockChild = Array.from(node.children).some((ch) =>
                ["H1", "H2", "H3", "H4", "P", "UL", "OL", "TABLE", "BLOCKQUOTE", "DIV"].includes(ch.tagName.toUpperCase()),
              );
              if (hasBlockChild) walk(node);
              else {
                const text = serializeInline(node).trim();
                if (text) blocks.push({ kind: "p", text });
              }
            } else {
              const text = serializeInline(node).trim();
              if (text) blocks.push({ kind: "p", text });
            }
          });
        }
        walk(root);
        return blocks.length > 0 ? blocks : [{ kind: "p", text: "" }];
      }

      document.querySelectorAll(".fmt-btn[data-cmd]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (readOnly) return;
          const cmd = btn.getAttribute("data-cmd");
          editor.focus();
          if (cmd === "h1" || cmd === "h2" || cmd === "h3" || cmd === "p" || cmd === "quote") {
            const tag = cmd === "quote" ? "BLOCKQUOTE" : cmd.toUpperCase();
            document.execCommand("formatBlock", false, tag);
          } else if (cmd === "bold") {
            document.execCommand("bold", false);
          } else if (cmd === "italic") {
            document.execCommand("italic", false);
          } else if (cmd === "ul") {
            document.execCommand("insertUnorderedList", false);
          } else if (cmd === "ol") {
            document.execCommand("insertOrderedList", false);
          } else if (cmd === "table") {
            const html = "<table><thead><tr><th>Column 1</th><th>Column 2</th><th>Column 3</th></tr></thead><tbody><tr><td>Value 1</td><td>Value 2</td><td>Value 3</td></tr></tbody></table><p></p>";
            document.execCommand("insertHTML", false, html);
          }
          markDirty(true);
          updateWordCount();
        });
      });

      editor.addEventListener("input", () => {
        if (readOnly) return;
        markDirty(true);
        updateWordCount();
      });

      let ctxTimer = null;
      document.addEventListener("selectionchange", () => {
        clearTimeout(ctxTimer);
        ctxTimer = setTimeout(() => {
          const sel = window.getSelection();
          const txt = sel ? String(sel.toString() || "").trim() : "";
          if (txt && window.__neevReportContext) {
            window.__neevReportContext({ selectionSnippet: txt.slice(0, 220) });
          }
        }, 220);
      });

      async function saveDocx(forceOverwrite) {
        if (readOnly) {
          window.__neevToast("Cannot save: mounted read-only (RO).", "err");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
          const blocks = serializeDomToBlocks(editor);
          const payload = { rootId: CFG.rootId, relPath: CFG.relPath, blocks };
          if (forceOverwrite === true) payload.force = true;
          else if (typeof lastMtimeMs === "number") payload.baseMtimeMs = lastMtimeMs;

          const resp = await fetch(CFG.saveUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const out = await resp.json().catch(() => ({}));
          if (resp.status === 409) {
            const ok = window.confirm((out.error || "Document was modified externally.") + "\\n\\nOverwrite with your edits? Click Cancel to reload.");
            if (ok) {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save";
              return saveDocx(true);
            }
            window.location.reload();
            return;
          }
          if (!resp.ok) throw new Error(out.error || "Save failed (" + resp.status + ")");
          if (typeof out.mtimeMs === "number") lastMtimeMs = out.mtimeMs;
          markDirty(false);
          window.__neevToast("Saved " + CFG.name, "ok");
        } catch (err) {
          window.__neevToast("Save failed: " + (err && err.message ? err.message : String(err)), "err");
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = "Save";
        }
      }

      if (saveBtn) saveBtn.addEventListener("click", () => saveDocx(false));
      window.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          saveDocx(false);
        }
      });
      updateWordCount();
    })();
  </script>
</body>
</html>`;
}

function renderSlidesCoEditor(
  opts: FileViewerOptions,
  data: OfficePresentationResult,
  theme: "limestone" | "basalt",
): string {
  const isReadOnly = opts.access !== "rw";
  const initialSlides =
    data.slides.length > 0
      ? data.slides.map((s) => ({
          title: s.title || "",
          body: s.body || "",
          notes: s.notes || "",
        }))
      : [{ title: opts.name.replace(/\.pptx$/i, ""), body: "", notes: "" }];

  const config = {
    rootId: opts.rootId,
    relPath: opts.relPath,
    name: opts.name,
    access: opts.access,
    readOnly: isReadOnly,
    saveUrl: "/api/files/office/pptx",
    mtimeMs: opts.mtimeMs ?? null,
    slides: initialSlides,
  };

  const extraControls = `
    <button type="button" class="btn btn-subtle" id="btn-slide-add" ${isReadOnly ? "disabled" : ""}>+ Slide</button>
    <button type="button" class="btn btn-subtle" id="btn-slide-present">▶ Present</button>
    <button type="button" class="btn btn-subtle" id="btn-slide-ask">✦ Ask Slide</button>
    <button type="button" class="btn btn-accent" id="btn-save" ${isReadOnly ? "disabled" : ""}>Save</button>
  `;

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.name)} — Neev Slides</title>
  <style>
    ${SHARED_THEME_CSS}
    .slides-layout {
      flex: 1;
      min-height: 0;
      display: flex;
      overflow: hidden;
      background: var(--bg);
    }
    .filmstrip {
      width: 215px;
      flex-shrink: 0;
      background: var(--rail);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .filmstrip-actions {
      display: flex;
      gap: 4px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .film-btn {
      flex: 1;
      padding: 4px 6px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }
    .film-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
    .film-btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .filmstrip-list {
      flex: 1;
      overflow-y: auto;
      padding: 10px 8px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .thumb-card {
      text-align: left;
      width: 100%;
      aspect-ratio: 16 / 9;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1.5px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 4px;
      overflow: hidden;
    }
    .thumb-card.is-active {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px var(--accent-soft);
    }
    .thumb-num { font-size: 10px; font-weight: 800; color: var(--accent); }
    .thumb-title { font-size: 11.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .thumb-body { font-size: 10px; color: var(--muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .slide-workspace {
      flex: 1;
      overflow: auto;
      padding: 20px 24px 36px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 16px;
    }
    .slide-canvas {
      width: min(860px, 100%);
      aspect-ratio: 16 / 9;
      background: var(--surface);
      border: 1.5px solid var(--border);
      border-radius: 10px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.06);
      padding: 28px 34px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .slide-canvas-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.08em;
      color: var(--accent);
    }
    .slide-title-input {
      width: 100%;
      border: none;
      border-bottom: 1px dashed var(--border);
      background: transparent;
      color: var(--ink);
      font-size: clamp(20px, 2.4vw, 30px);
      font-weight: 800;
      padding: 4px 0 8px;
      outline: none;
    }
    .slide-title-input:focus { border-bottom-color: var(--accent); }
    .slide-body-input {
      flex: 1;
      width: 100%;
      resize: none;
      border: none;
      background: transparent;
      color: var(--ink);
      font-family: inherit;
      font-size: clamp(14px, 1.35vw, 17px);
      line-height: 1.65;
      outline: none;
    }
    .notes-card {
      width: min(860px, 100%);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 14px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .notes-label { font-size: 11px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
    .notes-input {
      width: 100%;
      min-height: 62px;
      resize: vertical;
      border: 1px solid var(--border);
      border-radius: 5px;
      background: var(--elevated);
      color: var(--ink);
      font: inherit;
      font-size: 13px;
      padding: 7px 10px;
      outline: none;
    }
    .notes-input:focus { border-color: var(--accent); }
    .present-overlay {
      position: fixed;
      inset: 0;
      z-index: 100;
      background: #141413;
      color: #f4f3ef;
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 40px;
    }
    .present-overlay.open { display: flex; }
    .present-slide {
      width: min(1080px, 92vw);
      aspect-ratio: 16 / 9;
      background: #1d1c1a;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 14px;
      padding: 52px 64px;
      display: flex;
      flex-direction: column;
      gap: 24px;
      overflow: auto;
    }
    .present-title { font-size: clamp(28px, 3.6vw, 46px); font-weight: 800; line-height: 1.2; margin: 0; }
    .present-body { font-size: clamp(18px, 2vw, 24px); line-height: 1.6; white-space: pre-wrap; color: #e2e0d8; margin: 0; }
    .present-controls {
      margin-top: 20px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .present-btn {
      padding: 7px 14px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
    }
    .present-btn:hover { background: rgba(255, 255, 255, 0.18); }
  </style>
</head>
<body>
  <div class="neev-shell" data-viewer-kind="slides">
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
      <div class="slides-layout">
        <aside class="filmstrip">
          <div class="filmstrip-actions">
            <button type="button" class="film-btn" id="btn-slide-dup" ${isReadOnly ? "disabled" : ""}>Dup</button>
            <button type="button" class="film-btn" id="btn-slide-up" ${isReadOnly ? "disabled" : ""}>↑</button>
            <button type="button" class="film-btn" id="btn-slide-down" ${isReadOnly ? "disabled" : ""}>↓</button>
            <button type="button" class="film-btn" id="btn-slide-del" ${isReadOnly ? "disabled" : ""}>Del</button>
          </div>
          <div class="filmstrip-list" id="filmstrip-list"></div>
        </aside>
        <section class="slide-workspace">
          <div class="slide-canvas">
            <div class="slide-canvas-head mono">
              <span id="slide-counter">SLIDE 1 / 1</span>
              <span>16:9 · ${isReadOnly ? "READ-ONLY" : "LIVE EDIT"}</span>
            </div>
            <input id="slide-title-input" class="slide-title-input" type="text" placeholder="Slide Title" ${isReadOnly ? "readonly" : ""} />
            <textarea id="slide-body-input" class="slide-body-input" placeholder="Write slide points (one per line)…" ${isReadOnly ? "readonly" : ""}></textarea>
          </div>
          <div class="notes-card">
            <label class="notes-label" for="slide-notes-input">Speaker Notes</label>
            <textarea id="slide-notes-input" class="notes-input" placeholder="Talking points for this slide…" ${isReadOnly ? "readonly" : ""}></textarea>
          </div>
        </section>
      </div>
    </main>
  </div>

  <div class="present-overlay" id="present-overlay" role="dialog" aria-label="Presentation mode">
    <div class="present-slide">
      <h1 class="present-title" id="present-title"></h1>
      <div class="present-body" id="present-body"></div>
    </div>
    <div class="present-controls">
      <button type="button" class="present-btn" id="present-prev">← Prev</button>
      <span class="mono" id="present-counter" style="font-size:13px;opacity:0.85;">1 / 1</span>
      <button type="button" class="present-btn" id="present-next">Next →</button>
      <button type="button" class="present-btn" id="present-exit">Esc · Exit</button>
    </div>
  </div>

  <div id="neev-toast" class="neev-toast" role="status" aria-live="polite"></div>
  <script>${SHARED_UI_SCRIPT}</script>
  <script>
    (function() {
      const CFG = ${safeJsonForScript(config)};
      const readOnly = !!CFG.readOnly;
      const slides = CFG.slides;
      let activeIdx = 0;
      let dirty = false;
      let lastMtimeMs = CFG.mtimeMs;
      let presenting = false;

      const listEl = document.getElementById("filmstrip-list");
      const counterEl = document.getElementById("slide-counter");
      const titleEl = document.getElementById("slide-title-input");
      const bodyEl = document.getElementById("slide-body-input");
      const notesEl = document.getElementById("slide-notes-input");
      const dirtyDot = document.getElementById("dirty-dot");
      const saveBtn = document.getElementById("btn-save");
      const addBtn = document.getElementById("btn-slide-add");
      const dupBtn = document.getElementById("btn-slide-dup");
      const upBtn = document.getElementById("btn-slide-up");
      const downBtn = document.getElementById("btn-slide-down");
      const delBtn = document.getElementById("btn-slide-del");
      const presentBtn = document.getElementById("btn-slide-present");
      const askSlideBtn = document.getElementById("btn-slide-ask");

      const presentOverlay = document.getElementById("present-overlay");
      const presentTitle = document.getElementById("present-title");
      const presentBody = document.getElementById("present-body");
      const presentCounter = document.getElementById("present-counter");
      const presentPrev = document.getElementById("present-prev");
      const presentNext = document.getElementById("present-next");
      const presentExit = document.getElementById("present-exit");

      function markDirty(next) {
        dirty = next;
        if (dirtyDot) dirtyDot.classList.toggle("visible", dirty);
      }

      function renderFilmstrip() {
        listEl.innerHTML = "";
        slides.forEach((s, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "thumb-card" + (idx === activeIdx ? " is-active" : "");
          const num = document.createElement("div");
          num.className = "thumb-num mono";
          num.textContent = "SLIDE " + (idx + 1);
          const tit = document.createElement("div");
          tit.className = "thumb-title";
          tit.textContent = s.title || "(Untitled)";
          const bod = document.createElement("div");
          bod.className = "thumb-body";
          bod.textContent = s.body || "";
          btn.appendChild(num);
          btn.appendChild(tit);
          btn.appendChild(bod);
          btn.addEventListener("click", () => {
            activeIdx = idx;
            renderAll();
          });
          listEl.appendChild(btn);
        });
        if (!readOnly) {
          upBtn.disabled = activeIdx === 0;
          downBtn.disabled = activeIdx >= slides.length - 1;
          delBtn.disabled = slides.length <= 1;
        }
      }

      function renderActiveSlide() {
        const s = slides[activeIdx];
        counterEl.textContent = "SLIDE " + (activeIdx + 1) + " / " + slides.length;
        titleEl.value = s.title || "";
        bodyEl.value = s.body || "";
        notesEl.value = s.notes || "";
        if (presenting) renderPresentSlide();
        if (window.__neevReportContext) {
          window.__neevReportContext({
            page: activeIdx + 1,
            selectionSnippet: ("Slide " + (activeIdx + 1) + ": " + (s.title || "(Untitled)")).slice(0, 180),
          });
        }
      }

      function renderPresentSlide() {
        const s = slides[activeIdx];
        presentTitle.textContent = s.title || "(Untitled)";
        presentBody.textContent = s.body || "";
        presentCounter.textContent = (activeIdx + 1) + " / " + slides.length;
      }

      function renderAll() {
        renderFilmstrip();
        renderActiveSlide();
      }

      titleEl.addEventListener("input", () => {
        if (readOnly) return;
        slides[activeIdx].title = titleEl.value;
        markDirty(true);
        renderFilmstrip();
      });
      bodyEl.addEventListener("input", () => {
        if (readOnly) return;
        slides[activeIdx].body = bodyEl.value;
        markDirty(true);
        renderFilmstrip();
      });
      notesEl.addEventListener("input", () => {
        if (readOnly) return;
        slides[activeIdx].notes = notesEl.value;
        markDirty(true);
      });

      if (addBtn) {
        addBtn.addEventListener("click", () => {
          if (readOnly) return;
          slides.splice(activeIdx + 1, 0, { title: "New Slide", body: "- Key point 1\\n- Key point 2", notes: "" });
          activeIdx += 1;
          markDirty(true);
          renderAll();
          titleEl.focus();
          titleEl.select();
        });
      }
      if (dupBtn) {
        dupBtn.addEventListener("click", () => {
          if (readOnly) return;
          const cur = slides[activeIdx];
          slides.splice(activeIdx + 1, 0, { title: cur.title, body: cur.body, notes: cur.notes });
          activeIdx += 1;
          markDirty(true);
          renderAll();
        });
      }
      if (upBtn) {
        upBtn.addEventListener("click", () => {
          if (readOnly || activeIdx <= 0) return;
          const tmp = slides[activeIdx - 1];
          slides[activeIdx - 1] = slides[activeIdx];
          slides[activeIdx] = tmp;
          activeIdx -= 1;
          markDirty(true);
          renderAll();
        });
      }
      if (downBtn) {
        downBtn.addEventListener("click", () => {
          if (readOnly || activeIdx >= slides.length - 1) return;
          const tmp = slides[activeIdx + 1];
          slides[activeIdx + 1] = slides[activeIdx];
          slides[activeIdx] = tmp;
          activeIdx += 1;
          markDirty(true);
          renderAll();
        });
      }
      if (delBtn) {
        delBtn.addEventListener("click", () => {
          if (readOnly || slides.length <= 1) return;
          slides.splice(activeIdx, 1);
          activeIdx = Math.min(activeIdx, slides.length - 1);
          markDirty(true);
          renderAll();
        });
      }

      function setPresenting(open) {
        presenting = open;
        presentOverlay.classList.toggle("open", open);
        if (open) renderPresentSlide();
      }
      if (presentBtn) presentBtn.addEventListener("click", () => setPresenting(true));
      if (presentExit) presentExit.addEventListener("click", () => setPresenting(false));
      if (presentPrev) presentPrev.addEventListener("click", () => { if (activeIdx > 0) { activeIdx--; renderAll(); } });
      if (presentNext) presentNext.addEventListener("click", () => { if (activeIdx < slides.length - 1) { activeIdx++; renderAll(); } });

      if (askSlideBtn) {
        askSlideBtn.addEventListener("click", () => {
          const s = slides[activeIdx];
          const label = "Slide " + (activeIdx + 1);
          window.__neevAskKiran({
            label,
            rangeLabel: label,
            selectionText: (s.title + "\\n" + s.body + (s.notes ? "\\nNotes: " + s.notes : "")).trim(),
            prompt: "Improve " + label + " (" + (s.title || "Untitled") + ") in " + CFG.name + ":",
          });
        });
      }

      async function saveDeck(forceOverwrite) {
        if (readOnly) {
          window.__neevToast("Cannot save: mounted read-only (RO).", "err");
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
          const payload = { rootId: CFG.rootId, relPath: CFG.relPath, slides };
          if (forceOverwrite === true) payload.force = true;
          else if (typeof lastMtimeMs === "number") payload.baseMtimeMs = lastMtimeMs;

          const resp = await fetch(CFG.saveUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const out = await resp.json().catch(() => ({}));
          if (resp.status === 409) {
            const ok = window.confirm((out.error || "Presentation was modified externally.") + "\\n\\nOverwrite with your edits? Click Cancel to reload.");
            if (ok) {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save";
              return saveDeck(true);
            }
            window.location.reload();
            return;
          }
          if (!resp.ok) throw new Error(out.error || "Save failed (" + resp.status + ")");
          if (typeof out.mtimeMs === "number") lastMtimeMs = out.mtimeMs;
          markDirty(false);
          window.__neevToast("Saved " + CFG.name, "ok");
        } catch (err) {
          window.__neevToast("Save failed: " + (err && err.message ? err.message : String(err)), "err");
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = "Save";
        }
      }

      if (saveBtn) saveBtn.addEventListener("click", () => saveDeck(false));
      window.addEventListener("keydown", (ev) => {
        if (presenting) {
          if (ev.key === "Escape") { ev.preventDefault(); setPresenting(false); }
          else if (ev.key === "ArrowRight" || ev.key === " " || ev.key === "PageDown") {
            ev.preventDefault();
            if (activeIdx < slides.length - 1) { activeIdx++; renderAll(); }
          } else if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
            ev.preventDefault();
            if (activeIdx > 0) { activeIdx--; renderAll(); }
          }
          return;
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          saveDeck(false);
        }
      });

      renderAll();
    })();
  </script>
</body>
</html>`;
}

function renderOfficeViewer(opts: FileViewerOptions, theme: "limestone" | "basalt"): string {
  const data = opts.officeData!;
  if (data.kind === "spreadsheet") {
    return renderExcelCoEditor(opts, data, theme);
  }
  if (data.kind === "word") {
    return renderWordCoEditor(opts, data, theme);
  }
  return renderSlidesCoEditor(opts, data, theme);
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
