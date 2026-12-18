/**
 * Structured page content extraction (`text`, `links`, `tables`, `markdown`).
 *
 * Adapted from ocean-v1: reads the page cleanly in one CDP round-trip with no
 * CSS selectors required, stripping nav/footer/script chrome and returning
 * compact structured output.
 */
import type { CdpClient } from "./types.ts";

export type ExtractMode = "text" | "links" | "tables" | "markdown";

export interface ExtractedLink {
  text: string;
  href: string;
  external: boolean;
}

export interface ExtractedTable {
  caption: string;
  headers: string[];
  totalRows: number;
  rows: Record<string, string>[];
}

export interface ExtractResult {
  mode: ExtractMode;
  title: string;
  url: string;
  text: string;
  wordCount?: number;
  links?: ExtractedLink[];
  tables?: ExtractedTable[];
}

interface RawExtractPayload {
  title: string;
  url: string;
  content?: string;
  wordCount?: number;
  links?: ExtractedLink[];
  tables?: ExtractedTable[];
}

function buildExtractScript(mode: ExtractMode, maxItems: number, maxChars: number): string {
  return String.raw`(() => {
    const MODE = ${JSON.stringify(mode)};
    const MAX_ITEMS = ${Math.max(1, Math.min(500, Math.floor(maxItems)))};
    const MAX_CHARS = ${Math.max(500, Math.min(100_000, Math.floor(maxChars)))};
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const rendered = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden" && el.getClientRects().length > 0;
    };
    const textOf = (el) => clean(el ? (el.innerText || el.textContent) : "");
    const abs = (u) => { try { return new URL(u, location.href).href; } catch { return u || ""; } };
    const SKIP = "nav, header, footer, aside, script, style, noscript, template, [role=navigation], [role=banner], [role=contentinfo], [aria-hidden=true]";

    const findMainRoot = () => {
      const cands = [...document.querySelectorAll("article, main, [role=main]")].filter(rendered);
      let root = cands.sort((a, b) => textOf(b).length - textOf(a).length)[0];
      if (!root) {
        let best = null, most = 0;
        for (const p of document.querySelectorAll("p")) {
          const parent = p.parentElement;
          if (!parent) continue;
          const len = [...parent.querySelectorAll(":scope > p")].reduce((a, q) => a + textOf(q).length, 0);
          if (len > most) { most = len; best = parent; }
        }
        root = best || document.body;
      }
      return root || document.body;
    };

    const title = clean(document.querySelector("h1") ? textOf(document.querySelector("h1")) : document.title);
    const url = location.href;

    if (MODE === "links") {
      const seen = new Set();
      const links = [];
      const host = location.host;
      for (const a of document.querySelectorAll("a[href]")) {
        if (links.length >= MAX_ITEMS) break;
        if (!rendered(a)) continue;
        const rawHref = a.getAttribute("href") || "";
        if (!rawHref || rawHref.startsWith("javascript:") || rawHref === "#") continue;
        const href = abs(rawHref);
        if (seen.has(href)) continue;
        seen.add(href);
        const label = clean(textOf(a) || a.getAttribute("aria-label") || a.getAttribute("title") || href).slice(0, 140);
        let external = false;
        try { external = new URL(href).host !== host; } catch {}
        links.push({ text: label, href, external });
      }
      return { title, url, links };
    }

    if (MODE === "tables") {
      const tables = [];
      const cells = (row) => [
        ...row.querySelectorAll(":scope > th, :scope > td, :scope > [role=cell], :scope > [role=gridcell], :scope > [role=columnheader], :scope > [role=rowheader]")
      ].map((c) => textOf(c).slice(0, 200));

      for (const t of document.querySelectorAll("table, [role=table], [role=grid]")) {
        if (!rendered(t) || (t.parentElement && t.parentElement.closest("table, [role=table], [role=grid]"))) continue;
        const rows = [...t.querySelectorAll("tr, [role=row]")].filter((r) => r.closest("table, [role=table], [role=grid]") === t);
        if (rows.length < 2) continue;
        const headRow = rows.find((r) => r.querySelector("th, [role=columnheader]")) || rows[0];
        const headers = cells(headRow).map((h, i) => h || "col" + (i + 1));
        const body = rows.filter((r) => r !== headRow).map(cells).filter((c) => c.some(Boolean));
        const caption = t.querySelector("caption");
        tables.push({
          caption: caption ? textOf(caption) : (t.getAttribute("aria-label") || ""),
          headers,
          totalRows: body.length,
          rows: body.slice(0, MAX_ITEMS).map((c) => Object.fromEntries(headers.map((h, i) => [h, c[i] ?? ""]))),
        });
        if (tables.length >= 10) break;
      }
      return { title, url, tables };
    }

    const root = findMainRoot();
    if (!root) return { title, url, content: "", wordCount: 0 };

    if (MODE === "text") {
      const blocks = [...root.querySelectorAll("h1, h2, h3, h4, p, li, blockquote, pre")]
        .filter((b) => !b.closest(SKIP) && rendered(b) && !b.querySelector("p, li"))
        .map((b) => {
          const t = b.tagName === "PRE" ? (b.textContent || "").trim() : textOf(b);
          if (!t) return "";
          if (/^H\d$/.test(b.tagName)) return "#".repeat(Number(b.tagName[1])) + " " + t;
          if (b.tagName === "LI") return "- " + t;
          if (b.tagName === "BLOCKQUOTE") return "> " + t;
          return t;
        })
        .filter((s) => s.replace(/^[#>\-\s]+/, "").length > 1);
      const raw = (blocks.length ? blocks.join("\n") : textOf(root)).slice(0, MAX_CHARS);
      return { title, url, content: raw, wordCount: raw.split(/\s+/).filter(Boolean).length };
    }

    // MODE === "markdown"
    const inlineMd = (el) => {
      const parts = [];
      for (const child of el.childNodes) {
        if (child.nodeType === 3) {
          parts.push((child.textContent || "").replace(/\s+/g, " "));
        } else if (child.nodeType === 1) {
          const tag = child.tagName;
          if (tag === "A" && child.hasAttribute("href")) {
            const txt = clean(child.textContent || "");
            const href = abs(child.getAttribute("href") || "");
            parts.push(txt ? "[" + txt + "](" + href + ")" : href);
          } else if (tag === "CODE") {
            const bt = String.fromCharCode(96);
            parts.push(bt + clean(child.textContent || "") + bt);
          } else if (tag === "STRONG" || tag === "B") {
            const t = clean(child.textContent || "");
            if (t) parts.push("**" + t + "**");
          } else if (tag === "EM" || tag === "I") {
            const t = clean(child.textContent || "");
            if (t) parts.push("*" + t + "*");
          } else if (tag === "BR") {
            parts.push("\n");
          } else {
            parts.push(inlineMd(child));
          }
        }
      }
      return parts.join("").replace(/[ \t]+/g, " ").trim();
    };

    const mdBlocks = [];
    for (const b of root.querySelectorAll("h1, h2, h3, h4, p, li, blockquote, pre, table")) {
      if (b.closest(SKIP) || !rendered(b)) continue;
      if (b.tagName !== "TABLE" && b.closest("table")) continue;
      if ((b.tagName === "P" || b.tagName === "LI") && b.querySelector("p, li")) continue;
      if (/^H[1-4]$/.test(b.tagName)) {
        const t = clean(b.textContent || "");
        if (t) mdBlocks.push("#".repeat(Number(b.tagName[1])) + " " + t);
      } else if (b.tagName === "PRE") {
        const code = (b.textContent || "").trim();
        const fence = String.fromCharCode(96, 96, 96);
        if (code) mdBlocks.push(fence + "\n" + code.slice(0, 2000) + "\n" + fence);
      } else if (b.tagName === "BLOCKQUOTE") {
        const t = inlineMd(b);
        if (t) mdBlocks.push("> " + t);
      } else if (b.tagName === "LI") {
        const t = inlineMd(b);
        if (t) mdBlocks.push("- " + t);
      } else if (b.tagName === "P") {
        const t = inlineMd(b);
        if (t) mdBlocks.push(t);
      } else if (b.tagName === "TABLE") {
        const rows = [...b.querySelectorAll("tr")].slice(0, 30).map((r) =>
          [...r.querySelectorAll(":scope > th, :scope > td")].map((c) => textOf(c).replace(/\|/g, "\\|").slice(0, 80))
        ).filter((r) => r.some(Boolean));
        if (rows.length >= 2) {
          const cols = rows[0].length;
          const head = "| " + rows[0].join(" | ") + " |";
          const sep = "| " + Array(cols).fill("---").join(" | ") + " |";
          const body = rows.slice(1).map((r) => "| " + rows[0].map((_, i) => r[i] ?? "").join(" | ") + " |");
          mdBlocks.push([head, sep, ...body].join("\n"));
        }
      }
    }

    const md = (mdBlocks.length ? mdBlocks.join("\n\n") : textOf(root)).slice(0, MAX_CHARS);
    return { title, url, content: md, wordCount: md.split(/\s+/).filter(Boolean).length };
  })()`;
}

function formatTables(tables: ExtractedTable[]): string {
  if (!tables.length) return "(no visible tables found on page)";
  const sections: string[] = [];
  for (const t of tables) {
    const heading = t.caption
      ? `Table: ${t.caption} (${t.totalRows} rows)`
      : `Table (${t.totalRows} rows)`;
    const headLine = `| ${t.headers.map((h) => h.replace(/\|/g, "\\|")).join(" | ")} |`;
    const sepLine = `| ${t.headers.map(() => "---").join(" | ")} |`;
    const rowLines = t.rows.map(
      (row) => `| ${t.headers.map((h) => String(row[h] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`,
    );
    const trunc = t.totalRows > t.rows.length ? `\n(showing ${t.rows.length} of ${t.totalRows} rows)` : "";
    sections.push(`${heading}\n${headLine}\n${sepLine}\n${rowLines.join("\n")}${trunc}`);
  }
  return sections.join("\n\n");
}

function formatLinks(links: ExtractedLink[]): string {
  if (!links.length) return "(no visible links found on page)";
  return links
    .map((l, i) => `${i + 1}. [${l.text}](${l.href})${l.external ? " (external)" : ""}`)
    .join("\n");
}

/**
 * Extract compact structured content from the current page in one of four modes:
 * `"text"`, `"links"`, `"tables"`, or `"markdown"`.
 */
export async function extractPageContent(
  cdp: CdpClient,
  sessionId: string,
  mode: ExtractMode = "text",
  opts: { maxItems?: number; maxChars?: number } = {},
): Promise<ExtractResult> {
  const maxItems = opts.maxItems ?? 80;
  const maxChars = opts.maxChars ?? 12_000;

  const res = await cdp.send<{ result?: { value?: RawExtractPayload } }>(
    "Runtime.evaluate",
    {
      expression: buildExtractScript(mode, maxItems, maxChars),
      returnByValue: true,
    },
    sessionId,
  );

  const raw = res.result?.value ?? { title: "", url: "" };

  if (mode === "links") {
    const links = raw.links ?? [];
    return {
      mode,
      title: raw.title,
      url: raw.url,
      links,
      text: `Links on "${raw.title || raw.url}" (${links.length}):\n${formatLinks(links)}`,
    };
  }

  if (mode === "tables") {
    const tables = raw.tables ?? [];
    return {
      mode,
      title: raw.title,
      url: raw.url,
      tables,
      text: formatTables(tables),
    };
  }

  const content = raw.content ?? "";
  return {
    mode,
    title: raw.title,
    url: raw.url,
    wordCount: raw.wordCount ?? 0,
    text: content || "(no readable content extracted)",
  };
}
