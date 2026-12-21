import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AgentArticle } from "@neev/core";
import type { NeevPaths } from "./paths.ts";

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function estimateReadMinutes(html: string): number {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = text ? text.split(" ").length : 0;
  return Math.max(1, Math.round(words / 210));
}

export function detectHighlights(html: string): string {
  const parts: string[] = [];
  const svgCount = (html.match(/<svg\b/gi) ?? []).length;
  const imgCount = (html.match(/<img\b/gi) ?? []).length;
  const tableCount = (html.match(/<table\b/gi) ?? []).length;
  const hasBarChart = /class="[^"]*\bbar-chart\b/i.test(html);
  const hasAnimated = /@keyframes|anim-flow|anim-pulse|anim-float|<animate\b/i.test(html);
  const hasInteractive = /<(input|select|button|canvas)\b|neev-tabs|data-tab=/i.test(html);
  if (svgCount > 0) parts.push(`${svgCount} diagram${svgCount === 1 ? "" : "s"}`);
  if (hasBarChart) parts.push("charts");
  if (imgCount > 0) parts.push(`${imgCount} image${imgCount === 1 ? "" : "s"}`);
  if (tableCount > 0) parts.push(`${tableCount} table${tableCount === 1 ? "" : "s"}`);
  if (hasAnimated) parts.push("animated");
  if (hasInteractive) parts.push("interactive");
  return parts.length > 0 ? parts.join(" · ") : "Visual guide";
}

export function makeArticleId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const rand = randomBytes(4).toString("hex");
  return `art_${slug ? `${slug}_` : ""}${rand}`;
}

export function saveArticleHtml(paths: NeevPaths, id: string, html: string): string {
  mkdirSync(paths.articlesDir, { recursive: true });
  const filePath = join(paths.articlesDir, `${id}.html`);
  writeFileSync(filePath, html, "utf8");
  return filePath;
}

export function readArticleHtml(article: AgentArticle): string {
  if (!article.filePath || !existsSync(article.filePath)) return "";
  return readFileSync(article.filePath, "utf8");
}

export function deleteArticleFile(article: AgentArticle): void {
  if (article.filePath && existsSync(article.filePath)) {
    try {
      unlinkSync(article.filePath);
    } catch {
      // ignore
    }
  }
}

/**
 * Wraps an agent-authored HTML body in Neev's editorial design system
 * (Limestone Day & Smoked Basalt Night variables, serif display headings,
 * responsive tables, KPI stat grids, callouts, diagram containers,
 * live theme/font-size/scroll postMessage sync, and crisp @media print PDF rules).
 */
export function renderArticleDocument(
  article: AgentArticle,
  rawHtml: string,
  theme: "limestone" | "basalt" = "limestone",
): string {
  const isFullDoc = /^\s*<!doctype\s+html/i.test(rawHtml) || /^\s*<html[\s>]/i.test(rawHtml);
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob: 'self' http://127.0.0.1:4747; font-src data: 'self';";

  if (isFullDoc) {
    // Inject CSP + tiny scroll/theme bridge into an already-complete standalone HTML document
    const bridge = `<meta http-equiv="Content-Security-Policy" content="${csp}">
<script>
  window.addEventListener('scroll', function() {
    var d = document.documentElement;
    var max = Math.max(1, d.scrollHeight - d.clientHeight);
    window.parent && window.parent.postMessage({ type: 'neev-article-progress', pct: Math.min(100, (d.scrollTop / max) * 100) }, '*');
  }, { passive: true });
</script>`;
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>\n${bridge}`);
  }

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<title>${escHtml(article.title)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  :root, html[data-theme="limestone"] {
    --paper: #FBF9F5;
    --well: #F2EEE7;
    --card: #FFFFFF;
    --rim: rgba(34, 31, 28, 0.10);
    --ink: #221F1C;
    --ink2: #4A433C;
    --muted: #787067;
    --accent: #B05A3E;
    --accent-soft: rgba(176, 90, 62, 0.11);
    --sage: #2F6F56;
    --sage-soft: rgba(47, 111, 86, 0.11);
    --ochre: #9A7230;
    --ochre-soft: rgba(169, 126, 56, 0.13);
    --vermilion: #B84A39;
    --vermilion-soft: rgba(184, 74, 57, 0.12);
    --font-size: 15.5px;
  }
  html[data-theme="basalt"] {
    --paper: #1B1917;
    --well: #252220;
    --card: #221F1D;
    --rim: rgba(255, 245, 235, 0.10);
    --ink: #F2EDE6;
    --ink2: #C8BFB4;
    --muted: #938A80;
    --accent: #C77457;
    --accent-soft: rgba(199, 116, 87, 0.18);
    --sage: #58A485;
    --sage-soft: rgba(88, 164, 133, 0.18);
    --ochre: #CFA256;
    --ochre-soft: rgba(207, 162, 86, 0.17);
    --vermilion: #D96B59;
    --vermilion-soft: rgba(217, 107, 89, 0.18);
  }
  html {
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
    -webkit-overflow-scrolling: touch;
  }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: var(--paper);
    color: var(--ink2);
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
    font-size: var(--font-size);
    line-height: 1.72;
    -webkit-font-smoothing: antialiased;
    transition: background 180ms ease, color 180ms ease;
  }
  .page {
    max-width: 680px;
    margin: 0 auto;
    padding: 36px 28px 64px;
  }
  .art-header {
    padding-bottom: 22px;
    margin-bottom: 26px;
    border-bottom: 1px solid var(--rim);
  }
  h1, h2, h3 {
    font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, serif;
    color: var(--ink);
    letter-spacing: -0.015em;
    margin: 0;
  }
  h1 { font-size: 1.95em; line-height: 1.2; font-weight: 700; }
  h2 { font-size: 1.35em; line-height: 1.3; font-weight: 700; margin-top: 30px; margin-bottom: 10px; }
  h3 { font-size: 1.12em; line-height: 1.35; font-weight: 700; margin-top: 22px; margin-bottom: 8px; }
  .subtitle {
    margin: 12px 0 0;
    font-size: 1.04em;
    line-height: 1.55;
    color: var(--muted);
  }
  p { margin: 0 0 14px; }
  strong { color: var(--ink); font-weight: 700; }
  a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
  ul, ol { margin: 0 0 16px; padding-left: 22px; }
  li { margin-bottom: 6px; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.88em;
    background: var(--well);
    padding: 2px 6px;
    border-radius: 6px;
    color: var(--ink);
  }
  pre {
    background: var(--well);
    border: 1px solid var(--rim);
    border-radius: 14px;
    padding: 14px 16px;
    overflow-x: auto;
    margin: 16px 0;
  }
  pre code { background: transparent; padding: 0; font-size: 0.84em; line-height: 1.55; }
  img { max-width: 100%; height: auto; border-radius: 14px; display: block; margin: 18px 0; border: 1px solid var(--rim); }
  svg { max-width: 100%; height: auto; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 18px 0;
    font-size: 0.88em;
    border: 1px solid var(--rim);
    border-radius: 14px;
    overflow: hidden;
  }
  th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--rim); }
  thead th { background: var(--well); color: var(--muted); font-weight: 700; font-size: 0.85em; text-transform: uppercase; letter-spacing: 0.04em; }
  tbody tr:last-child td { border-bottom: none; }
  blockquote, .callout {
    margin: 18px 0;
    padding: 14px 16px;
    border-radius: 14px;
    background: var(--sage-soft);
    border-left: 3.5px solid var(--sage);
    color: var(--ink2);
    font-size: 0.94em;
  }
  .callout.accent { background: var(--accent-soft); border-left-color: var(--accent); }
  .callout.ochre { background: var(--ochre-soft); border-left-color: var(--ochre); }
  .diagram-box, .card {
    background: var(--well);
    border: 1px solid var(--rim);
    border-radius: 16px;
    padding: 16px;
    margin: 18px 0;
    overflow-x: auto;
  }
  .stat-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
    margin: 20px 0;
  }
  .stat-card {
    background: var(--well);
    border: 1px solid var(--rim);
    border-radius: 16px;
    padding: 14px 16px;
  }
  .stat-label { font-size: 0.72em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .stat-value { font-size: 1.65em; font-weight: 700; color: var(--accent); margin-top: 4px; line-height: 1.15; }
  .stat-sub { font-size: 0.78em; color: var(--muted); margin-top: 3px; }
  .compare-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 12px;
    margin: 20px 0;
  }
  .compare-card {
    background: var(--card);
    border: 1px solid var(--rim);
    border-radius: 16px;
    padding: 15px 16px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.72em;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--well);
    color: var(--ink2);
    border: 1px solid var(--rim);
  }
  .badge.accent { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
  .badge.sage { background: var(--sage-soft); color: var(--sage); border-color: transparent; }
  .badge.ochre { background: var(--ochre-soft); color: var(--ochre); border-color: transparent; }
  .bar-chart { display: flex; flex-direction: column; gap: 11px; margin: 18px 0; }
  .bar-row { display: grid; grid-template-columns: minmax(90px, 140px) 1fr auto; align-items: center; gap: 10px; font-size: 0.88em; }
  .bar-label { color: var(--ink); font-weight: 600; }
  .bar-track { height: 11px; border-radius: 999px; background: var(--well); border: 1px solid var(--rim); overflow: hidden; }
  .bar-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--accent), var(--ochre));
    transform-origin: left center;
    animation: neevBarGrow 750ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .bar-fill.sage { background: linear-gradient(90deg, var(--sage), #499474); }
  .bar-val { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--ink); font-size: 0.9em; }
  .neev-tabs { margin: 20px 0; }
  .neev-tab-bar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .neev-tab-btn {
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid var(--rim);
    background: var(--well);
    color: var(--ink2);
    font-size: 0.84em;
    font-weight: 600;
    cursor: pointer;
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .neev-tab-btn.active { background: var(--accent); color: #FFFFFF; border-color: var(--accent); }
  .neev-tab-panel { display: none; }
  .neev-tab-panel.active { display: block; animation: neevFadeIn 220ms ease both; }
  .anim-flow { stroke-dasharray: 8 6; animation: neevDashFlow 1.4s linear infinite; }
  .anim-flow-slow { stroke-dasharray: 10 8; animation: neevDashFlow 2.8s linear infinite; }
  .anim-pulse { animation: neevPulse 2.2s ease-in-out infinite; }
  .anim-float { animation: neevFloat 3.4s ease-in-out infinite; }
  @keyframes neevDashFlow { to { stroke-dashoffset: -28; } }
  @keyframes neevPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.48; } }
  @keyframes neevFloat { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-4px); } }
  @keyframes neevBarGrow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  @keyframes neevFadeIn { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
  @media (prefers-reduced-motion: reduce) {
    .anim-flow, .anim-flow-slow, .anim-pulse, .anim-float, .bar-fill, .neev-tab-panel.active { animation: none !important; }
  }
  button, input[type="range"], select { font: inherit; }
  @media print {
    html, body { background: #FFFFFF !important; color: #1A1A1A !important; --paper: #FFFFFF; --well: #F6F4F0; --ink: #111111; --ink2: #222222; --muted: #555555; --rim: #DDDDDD; }
    .page { max-width: 100%; padding: 0; }
    .card, .diagram-box, .stat-card, table, blockquote, .callout { break-inside: avoid; }
    h1, h2, h3 { break-after: avoid; }
  }
</style>
</head>
<body>
  <article class="page" id="neev-article-root">
    <header class="art-header">
      <h1>${escHtml(article.title)}</h1>
      ${article.subtitle ? `<p class="subtitle">${escHtml(article.subtitle)}</p>` : ""}
    </header>
    <div class="art-body">
      ${rawHtml}
    </div>
  </article>
  <script>
    (function() {
      function postProgress() {
        var d = document.documentElement;
        var top = window.scrollY || d.scrollTop || document.body.scrollTop || 0;
        var max = Math.max(1, d.scrollHeight - d.clientHeight);
        var pct = Math.min(100, Math.max(0, (top / max) * 100));
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'neev-article-progress', pct: pct }, '*');
        }
      }
      window.addEventListener('scroll', postProgress, { passive: true });
      document.addEventListener('scroll', postProgress, { passive: true });
      window.addEventListener('message', function(e) {
        if (!e.data || typeof e.data !== 'object') return;
        if (e.data.type === 'neev-article-theme') {
          document.documentElement.setAttribute('data-theme', e.data.theme === 'basalt' ? 'basalt' : 'limestone');
        } else if (e.data.type === 'neev-article-font') {
          document.documentElement.style.setProperty('--font-size', Number(e.data.size || 15.5) + 'px');
        } else if (e.data.type === 'neev-article-copy') {
          var el = document.getElementById('neev-article-root');
          window.parent && window.parent.postMessage({ type: 'neev-article-text', text: el ? el.innerText : '' }, '*');
        } else if (e.data.type === 'neev-article-print') {
          window.print();
        }
      });
      // Wire built-in .neev-tabs interactive switchers automatically
      document.querySelectorAll('.neev-tabs').forEach(function(group) {
        var btns = group.querySelectorAll('[data-tab]');
        var panels = group.querySelectorAll('[data-tab-panel]');
        btns.forEach(function(btn) {
          btn.addEventListener('click', function() {
            var key = btn.getAttribute('data-tab');
            btns.forEach(function(b) { b.classList.toggle('active', b === btn); });
            panels.forEach(function(p) { p.classList.toggle('active', p.getAttribute('data-tab-panel') === key); });
          });
        });
      });
    })();
  </script>
</body>
</html>`;
}
