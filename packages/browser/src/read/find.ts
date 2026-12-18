/**
 * Fast search across `SnapshotMemory` refs and live page DOM / Shadow DOM,
 * plus optional CSS Custom Highlight API highlighting adapted from ocean-v1.
 */
import { adoptRef } from "./snapshot.ts";
import { nodeKey, type Box, type CdpClient, type RefTarget, type SnapshotMemory } from "./types.ts";

export interface RefMatch {
  ref: string;
  role: string;
  name: string;
  line: string;
  source: "memory" | "page";
  box?: Box;
}

export interface TextSnippetMatch {
  snippet: string;
  tag: string;
}

export interface FindResult {
  query: string;
  refMatches: RefMatch[];
  textMatches: TextSnippetMatch[];
  total: number;
  text: string;
}

interface RawPageFindPayload {
  elements: { role: string; name: string; box: Box; elIndex: number }[];
  snippets: TextSnippetMatch[];
  elCount: number;
}

const HIGHLIGHT_NAME = "neev-find";
const HIGHLIGHT_ACTIVE = "neev-find-active";

function rankMatch(haystack: string, needle: string, tokens: string[]): number {
  const lower = haystack.toLowerCase();
  if (lower === needle) return 100;
  if (lower.startsWith(needle)) return 80;
  if (lower.includes(needle)) return 60;
  if (tokens.length > 1 && tokens.every((t) => lower.includes(t))) return 40;
  return 0;
}

function buildPageFindScript(query: string, limit: number): string {
  return String.raw`(() => {
    const Q = ${JSON.stringify(query.toLowerCase())};
    const TOKENS = Q.split(/\s+/).filter(Boolean);
    const LIMIT = ${Math.max(1, Math.min(50, limit))};
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const matches = (s) => {
      const l = s.toLowerCase();
      return l.includes(Q) || (TOKENS.length > 1 && TOKENS.every((t) => l.includes(t)));
    };
    const visible = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const sx = window.scrollX || 0, sy = window.scrollY || 0;
    const foundEls = [];
    const elements = [];
    const snippets = [];
    const seenSnippets = new Set();

    const INTERACTIVE = "a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=menuitem], [role=tab], [role=checkbox], [role=radio], [role=combobox], [role=option], [contenteditable]:not([contenteditable=false])";

    const visit = (root) => {
      if (!root || !root.querySelectorAll) return;
      for (const el of root.querySelectorAll(INTERACTIVE)) {
        if (elements.length >= LIMIT) break;
        if (!visible(el)) continue;
        const name = clean(
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.getAttribute("title") ||
          el.innerText ||
          el.value ||
          ""
        ).slice(0, 140);
        if (!name || !matches(name)) continue;
        const r = el.getBoundingClientRect();
        const role = (el.getAttribute("role") || el.tagName).toLowerCase();
        const idx = foundEls.push(el) - 1;
        elements.push({
          role,
          name,
          box: { x: r.left + sx, y: r.top + sy, width: r.width, height: r.height },
          elIndex: idx,
        });
      }

      for (const el of root.querySelectorAll("h1, h2, h3, h4, p, li, td, th, label, span, div")) {
        if (snippets.length >= LIMIT) break;
        if (!visible(el) || el.children.length > 3) continue;
        const txt = clean(el.innerText || "");
        if (!txt || txt.length > 260 || !matches(txt)) continue;
        if (seenSnippets.has(txt)) continue;
        seenSnippets.add(txt);
        snippets.push({ snippet: txt.slice(0, 180), tag: el.tagName.toLowerCase() });
      }

      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };

    if (document.body) visit(document.body);
    globalThis.__neevFindEls = foundEls;
    return { elements, snippets, elCount: foundEls.length };
  })()`;
}

/**
 * Highlight all visible text occurrences on the page using the CSS Custom
 * Highlight API (no DOM mutations). Adapted from ocean-v1 `find.ts`.
 */
export async function highlightPageText(
  cdp: CdpClient,
  sessionId: string,
  query: string,
  activeIndex: number | null = null,
): Promise<{ total: number; index: number }> {
  const script = `((query, want) => {
    const NAME = ${JSON.stringify(HIGHLIGHT_NAME)};
    const ACTIVE = ${JSON.stringify(HIGHLIGHT_ACTIVE)};
    const registry = CSS.highlights;
    if (!registry) return { total: 0, index: 0 };
    const ours = (sheet) => [...sheet.cssRules].some((r) => String(r.selectorText || r.cssText).includes(NAME));
    const clear = () => {
      registry.delete(NAME);
      registry.delete(ACTIVE);
      const kept = document.adoptedStyleSheets.filter((s) => !ours(s));
      if (kept.length !== document.adoptedStyleSheets.length) document.adoptedStyleSheets = kept;
    };
    const fold = (c) => { if (/\\s/.test(c)) return " "; const l = c.toLowerCase(); return l.length === 1 ? l : c; };
    let words = "";
    for (const c of String(query)) {
      const f = fold(c);
      if (!(f === " " && words.endsWith(" "))) words += f;
    }
    if (!words.trim()) { clear(); return { total: 0, index: 0 }; }

    const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "OPTION", "HEAD", "TITLE"]);
    const root = document.body || document.documentElement;
    if (!root) return { total: 0, index: 0 };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = "", from = [], at = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || SKIP.has(p.tagName) || !n.data) continue;
      if (typeof p.checkVisibility === "function" && !p.checkVisibility({ visibilityProperty: true })) continue;
      const idx = nodes.push(n) - 1;
      for (let k = 0; k < n.data.length; k++) {
        const f = fold(n.data[k]);
        if (f === " " && text.endsWith(" ")) continue;
        text += f; from.push(idx); at.push(k);
      }
    }

    const ranges = [];
    for (let i = text.indexOf(words); i !== -1 && ranges.length < 1000; i = text.indexOf(words, i + words.length)) {
      const j = i + words.length - 1;
      const r = document.createRange();
      r.setStart(nodes[from[i]], at[i]);
      r.setEnd(nodes[from[j]], at[j] + 1);
      if (r.getClientRects().length) ranges.push(r);
    }
    if (!ranges.length) { clear(); return { total: 0, index: 0 }; }

    let index;
    if (typeof want === "number") index = ((want % ranges.length) + ranges.length) % ranges.length;
    else { index = ranges.findIndex((r) => r.getBoundingClientRect().bottom >= 0); if (index < 0) index = 0; }

    if (!document.adoptedStyleSheets.some(ours)) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        "::highlight(" + NAME + ") { background-color: #fde047; color: #111; }" +
        "::highlight(" + ACTIVE + ") { background-color: #c2410c; color: #fff; }"
      );
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    registry.set(NAME, new Highlight(...ranges));
    const current = new Highlight(ranges[index]);
    current.priority = 1;
    registry.set(ACTIVE, current);

    const b = ranges[index].getBoundingClientRect();
    if (b.bottom < 0 || b.top > innerHeight) {
      ranges[index].startContainer.parentElement?.scrollIntoView({ block: "center", behavior: "instant" });
    }
    return { total: ranges.length, index: index + 1 };
  })(${JSON.stringify(query)}, ${JSON.stringify(activeIndex)})`;

  try {
    const res = await cdp.send<{ result?: { value?: { total: number; index: number } } }>(
      "Runtime.evaluate",
      { expression: script, returnByValue: true },
      sessionId,
    );
    return res.result?.value ?? { total: 0, index: 0 };
  } catch {
    return { total: 0, index: 0 };
  }
}

/** Clear CSS Custom Highlights previously set by `highlightPageText`. */
export async function clearPageHighlights(cdp: CdpClient, sessionId: string): Promise<void> {
  await highlightPageText(cdp, sessionId, "", null);
}

/**
 * Find matching `eN` refs in `SnapshotMemory` first, then search the live page
 * DOM + open Shadow DOM (adopting newly discovered interactive controls into
 * `memory` with stable `eN` refs).
 */
export async function findInMemoryOrPage(
  cdp: CdpClient,
  sessionId: string,
  memory: SnapshotMemory,
  query: string,
  opts: { limit?: number; highlight?: boolean } = {},
): Promise<FindResult> {
  const trimmed = query.trim();
  const limit = opts.limit ?? 15;
  if (!trimmed) {
    return { query: "", refMatches: [], textMatches: [], total: 0, text: "(empty query)" };
  }

  const needle = trimmed.toLowerCase();
  const tokens = needle.split(/\s+/).filter(Boolean);

  // 1. Fast search in SnapshotMemory refs & lines.
  const scored: { score: number; match: RefMatch }[] = [];
  const seenRefs = new Set<string>();

  for (const target of memory.refs.values()) {
    const key = nodeKey(target.sessionId, target.backendNodeId);
    const line = memory.lastLines.get(key) ?? `[${target.ref}] ${target.role} ${JSON.stringify(target.name)}`;
    const score = Math.max(
      rankMatch(target.name, needle, tokens),
      rankMatch(`${target.role} ${target.name}`, needle, tokens) - 5,
      rankMatch(line, needle, tokens) - 10,
    );
    if (score > 0) {
      seenRefs.add(target.ref);
      scored.push({
        score,
        match: {
          ref: target.ref,
          role: target.role,
          name: target.name,
          line,
          source: "memory",
          box: target.box ?? memory.boxes.get(target.ref),
        },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const refMatches: RefMatch[] = scored.slice(0, limit).map((s) => s.match);
  const textMatches: TextSnippetMatch[] = [];

  // 2. Live DOM + Shadow DOM search (adds off-screen / newly rendered controls & text snippets).
  try {
    const res = await cdp.send<{ result?: { value?: RawPageFindPayload } }>(
      "Runtime.evaluate",
      { expression: buildPageFindScript(trimmed, limit), returnByValue: true },
      sessionId,
    );
    const payload = res.result?.value;
    if (payload) {
      if (payload.elCount > 0 && refMatches.length < limit) {
        try {
          const arrObj = await cdp.send<{ result?: { objectId?: string } }>(
            "Runtime.evaluate",
            { expression: "globalThis.__neevFindEls", returnByValue: false },
            sessionId,
          );
          const objectId = arrObj.result?.objectId;
          if (objectId) {
            const props = await cdp.send<{
              result?: { name: string; value?: { objectId?: string } }[];
            }>("Runtime.getProperties", { objectId, ownProperties: true }, sessionId);

            const byIndex = new Map<number, string>();
            for (const p of props.result ?? []) {
              const idx = Number(p.name);
              if (Number.isInteger(idx) && p.value?.objectId) byIndex.set(idx, p.value.objectId);
            }

            await Promise.all(
              payload.elements.map(async (el) => {
                const elObjId = byIndex.get(el.elIndex);
                if (!elObjId) return;
                try {
                  const desc = await cdp.send<{ node?: { backendNodeId?: number } }>(
                    "DOM.describeNode",
                    { objectId: elObjId },
                    sessionId,
                  );
                  const backendNodeId = desc.node?.backendNodeId;
                  if (backendNodeId === undefined) return;
                  const adopted: RefTarget = adoptRef(
                    memory,
                    {
                      backendNodeId,
                      sessionId,
                      role: el.role,
                      name: el.name,
                      box: el.box,
                    },
                    (ref) => `[${ref}] ${el.role} ${JSON.stringify(el.name)}`,
                  );
                  if (!seenRefs.has(adopted.ref) && refMatches.length < limit) {
                    seenRefs.add(adopted.ref);
                    refMatches.push({
                      ref: adopted.ref,
                      role: adopted.role,
                      name: adopted.name,
                      line: `[${adopted.ref}] ${adopted.role} ${JSON.stringify(adopted.name)}`,
                      source: "page",
                      box: el.box,
                    });
                  }
                } catch {
                  // ignore detached element
                }
              }),
            );
          }
        } finally {
          await cdp
            .send(
              "Runtime.evaluate",
              { expression: "delete globalThis.__neevFindEls", returnByValue: true },
              sessionId,
            )
            .catch(() => {});
        }
      }

      for (const s of payload.snippets.slice(0, limit)) {
        textMatches.push(s);
      }
    }
  } catch {
    // Live page query failed; return memory matches only.
  }

  if (opts.highlight) {
    await highlightPageText(cdp, sessionId, trimmed, null);
  }

  const lines: string[] = [];
  if (refMatches.length) {
    lines.push(`Matching refs for ${JSON.stringify(trimmed)} (${refMatches.length}):`);
    for (const m of refMatches) lines.push(`  ${m.line}`);
  }
  if (textMatches.length) {
    lines.push(`Page text matches (${textMatches.length}):`);
    for (const t of textMatches.slice(0, 8)) {
      lines.push(`  <${t.tag}> ${JSON.stringify(t.snippet)}`);
    }
  }
  if (!lines.length) {
    lines.push(`No matches found for ${JSON.stringify(trimmed)}.`);
  }

  return {
    query: trimmed,
    refMatches,
    textMatches,
    total: refMatches.length + textMatches.length,
    text: lines.join("\n"),
  };
}
