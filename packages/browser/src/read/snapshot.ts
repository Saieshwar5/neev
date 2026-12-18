/**
 * Viewport-first Accessibility + DOMSnapshot page reading with stable `eN` refs,
 * `--diff` change summaries, cross-origin frame splicing, unnamed clickable
 * detection, scrollable region hints, and DOM+ShadowDOM fallback.
 *
 * Adapted from ocean-v1 for Neev's raw CDP PipeConnection.
 */
import { collectFrames, toPageCoords, toViewportCoords } from "./frames.ts";
import {
  nodeKey,
  type Box,
  type CdpClient,
  type FrameInfo,
  type RefTarget,
  type SnapshotMemory,
  type SnapshotOptions,
  type SnapshotOutput,
} from "./types.ts";

interface AxValue {
  value?: unknown;
}

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  /** Top-level AX value holding current input text or selected option. */
  value?: AxValue;
  properties?: { name: string; value: AxValue }[];
  childIds?: string[];
  backendDOMNodeId?: number;
}

interface AxTree {
  byId: Map<string, AxNode>;
  roots: AxNode[];
}

interface ClickableHint {
  tag: string;
  label: string;
  icon: boolean;
  hint: string;
  editable?: boolean;
  text?: string;
  asks?: string;
  inert?: boolean;
}

interface DomSnapshotDoc {
  nodes: {
    backendNodeId?: number[];
    nodeName?: number[];
    attributes?: number[][];
    parentIndex?: number[];
    nodeType?: number[];
    nodeValue?: number[];
    isClickable?: { index: number[] };
  };
  layout: {
    nodeIndex: number[];
    bounds: number[][];
    clientRects?: number[][];
    scrollRects?: number[][];
    styles?: number[][];
  };
  contentWidth?: number;
  contentHeight?: number;
  frameId?: number;
}

interface GeometryData {
  boxes: Map<string, Box>;
  scrolls: Map<string, "vertically" | "horizontally" | "both">;
  page: { width: number; height: number };
  secrets: Set<string>;
  files: Set<string>;
  clickables: Map<string, ClickableHint>;
  domSnapshotOk: boolean;
}

const ACTIONABLE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
]);

/** Actionable roles whose child options must still be walked. */
const HOLDS_OPTIONS = new Set(["listbox"]);

const LANDMARK_ROLES = new Set([
  "heading",
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "form",
  "dialog",
  "alertdialog",
  "alert",
  "region",
  "complementary",
  "search",
  "table",
  "list",
  "img",
  "image",
  "article",
  "figure",
]);

const NATIVE_TAGS = new Set([
  "A",
  "BUTTON",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "SUMMARY",
  "OPTION",
  "LABEL",
  "IFRAME",
  "FRAME",
]);

const MAX_TEXT = 160;
const MAX_LINES = 400;
const MAX_CLICKABLE_AREA = 260_000;
const MIN_CLICKABLE_SIDE = 6;

const axStr = (v: AxValue | undefined): string =>
  typeof v?.value === "string" ? v.value.replace(/\s+/g, " ").trim() : "";

const clip = (s: string, max = MAX_TEXT): string =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

function formatAxProps(node: AxNode): string {
  const out: string[] = [];
  for (const p of node.properties ?? []) {
    const v = p.value?.value;
    if (p.name === "level" && typeof v === "number") {
      out.push(`level=${v}`);
    } else if (
      (p.name === "checked" || p.name === "pressed" || p.name === "expanded" || p.name === "selected") &&
      v !== undefined
    ) {
      out.push(`${p.name}=${String(v)}`);
    } else if (
      (p.name === "disabled" || p.name === "required" || p.name === "focused") &&
      v === true
    ) {
      out.push(p.name);
    } else if (p.name === "invalid" && v && v !== "false") {
      out.push("invalid");
    }
  }
  return out.length ? ` ${out.join(" ")}` : "";
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
}

/**
 * Assign or preserve a stable `eN` ref in `memory` outside a full snapshot
 * (used by `find` and `form`).
 */
export function adoptRef(
  memory: SnapshotMemory,
  target: Omit<RefTarget, "ref">,
  line?: (ref: string) => string,
): RefTarget {
  const key = nodeKey(target.sessionId, target.backendNodeId);
  const ref = memory.byNode.get(key) ?? `e${memory.nextRef++}`;
  const full: RefTarget = { ...target, ref };
  memory.byNode.set(key, ref);
  memory.refs.set(ref, full);
  if (target.box) memory.boxes.set(ref, target.box);
  if (line && !memory.lastLines.has(key)) {
    memory.lastLines.set(key, line(ref));
  }
  return full;
}

/** Pure diff between two snapshot line sets (`+ appeared`, `- gone`, `~ changed`). */
export function diffSnapshotLines(
  beforeLines: Map<string, string>,
  beforeLoose: Set<string>,
  afterLines: Map<string, string>,
  afterLoose: Set<string>,
): string[] {
  const out: string[] = [];
  for (const [id, line] of afterLines) {
    const prev = beforeLines.get(id);
    if (prev === undefined) out.push(`+ ${line}`);
    else if (prev !== line) out.push(`~ ${line}   (was ${prev})`);
  }
  for (const [id, prev] of beforeLines) {
    if (!afterLines.has(id)) out.push(`- ${prev}`);
  }
  for (const line of afterLoose) {
    if (!beforeLoose.has(line)) out.push(`+ ${line}`);
  }
  for (const line of beforeLoose) {
    if (!afterLoose.has(line)) out.push(`- ${line}`);
  }
  return out;
}

/** Detect non-native interactive elements (pointer cursor, click listeners, contenteditable). */
export function detectUnnamedClickables(
  strings: string[],
  doc: DomSnapshotDoc,
  density = 1,
): Map<number, ClickableHint> {
  const out = new Map<number, ClickableHint>();
  const ids = doc.nodes.backendNodeId ?? [];
  const parents = doc.nodes.parentIndex ?? [];
  if (!parents.length) return out;
  const names = doc.nodes.nodeName ?? [];
  const attrs = doc.nodes.attributes ?? [];
  const types = doc.nodes.nodeType ?? [];
  const values = doc.nodes.nodeValue ?? [];
  const n = ids.length;

  const tagOf = (i: number): string => (strings[names[i] ?? -1] ?? "").toUpperCase();
  const attrOf = (i: number, want: string): string => {
    const a = attrs[i] ?? [];
    for (let j = 0; j + 1 < a.length; j += 2) {
      if (strings[a[j]!]?.toLowerCase() === want) return strings[a[j + 1]!] ?? "";
    }
    return "";
  };

  const pointer = new Array<boolean>(n).fill(false);
  const inert = new Array<boolean>(n).fill(false);
  const area = new Array<number>(n).fill(0);
  const hittable = new Array<boolean>(n).fill(false);

  for (const [li, ni] of (doc.layout.nodeIndex ?? []).entries()) {
    const b = doc.layout.bounds?.[li];
    if (b && b.length >= 4) {
      const w = b[2]! / density;
      const h = b[3]! / density;
      area[ni] = w * h;
      hittable[ni] = w >= MIN_CLICKABLE_SIDE && h >= MIN_CLICKABLE_SIDE;
    }
    const cursorIdx = doc.layout.styles?.[li]?.[2];
    if (cursorIdx !== undefined && strings[cursorIdx] === "pointer") pointer[ni] = true;
    const peIdx = doc.layout.styles?.[li]?.[3];
    if (peIdx !== undefined && strings[peIdx] === "none") inert[ni] = true;
  }

  const listens = new Set(doc.nodes.isClickable?.index ?? []);
  const native = new Array<boolean>(n).fill(false);
  const typeable: number[] = [];
  const inEditable = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const p = parents[i] ?? -1;
    if (p >= 0 && inEditable[p]) inEditable[i] = true;
    if (types[i] !== undefined && types[i] !== 1) continue;
    const role = attrOf(i, "role").toLowerCase();
    const hasAttr = (want: string) =>
      (attrs[i] ?? []).some((a, j) => j % 2 === 0 && strings[a]?.toLowerCase() === want);
    const editable =
      hasAttr("contenteditable") && attrOf(i, "contenteditable").toLowerCase() !== "false";
    native[i] = NATIVE_TAGS.has(tagOf(i)) || (role !== "" && ACTIONABLE_ROLES.has(role)) || editable;
    if (editable && !inEditable[i]) {
      inEditable[i] = true;
      const tag = tagOf(i);
      if (!(role !== "" && ACTIONABLE_ROLES.has(role)) && tag !== "HTML" && tag !== "BODY" && hittable[i]) {
        typeable.push(i);
      }
    }
  }

  const holdsNative = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (!native[i]) continue;
    for (let p = parents[i] ?? -1; p >= 0 && !holdsNative[p]; p = parents[p] ?? -1) {
      holdsNative[p] = true;
    }
  }

  const shadowed = new Array<boolean>(n).fill(false);
  const chosen = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    const p = parents[i] ?? -1;
    if (p >= 0 && (shadowed[p] || native[p] || chosen[p])) {
      shadowed[i] = true;
      continue;
    }
    if ((types[i] !== undefined && types[i] !== 1) || native[i] || holdsNative[i] || !hittable[i]) {
      continue;
    }
    const tag = tagOf(i);
    if (tag === "HTML" || tag === "BODY") continue;
    const byCursor = pointer[i] && !(p >= 0 && pointer[p]);
    const byListener = listens.has(i) && area[i]! <= MAX_CLICKABLE_AREA;
    if ((byCursor && area[i]! <= MAX_CLICKABLE_AREA * 2) || byListener) {
      chosen[i] = true;
    }
  }

  const textMap = new Map<number, string>();
  const iconSet = new Set<number>();
  for (let i = 0; i < n; i++) {
    const isText = types[i] === 3;
    const tag = isText ? "" : tagOf(i);
    const isIcon = tag === "SVG" || tag === "IMG" || tag === "I" || tag === "CANVAS";
    if (!isText && !isIcon) continue;
    for (let p = parents[i] ?? -1; p >= 0; p = parents[p] ?? -1) {
      if (!chosen[p]) continue;
      if (isIcon) iconSet.add(p);
      if (isText) {
        const words = (strings[values[i] ?? -1] ?? "").replace(/\s+/g, " ").trim();
        if (words && (textMap.get(p)?.length ?? 0) < MAX_TEXT) {
          textMap.set(p, `${textMap.get(p) ?? ""} ${words}`.trim());
        }
      } else if (tag === "IMG" && !textMap.get(p)) {
        const alt = attrOf(i, "alt").trim();
        if (alt) textMap.set(p, alt);
      }
      break;
    }
  }

  for (let i = 0; i < n; i++) {
    if (!chosen[i] || ids[i] === undefined) continue;
    const label = (
      attrOf(i, "aria-label") ||
      attrOf(i, "title") ||
      textMap.get(i) ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
    const hint = (
      attrOf(i, "data-testid") ||
      attrOf(i, "id") ||
      attrOf(i, "class").split(/\s+/)[0] ||
      ""
    ).slice(0, 40);
    const tag = tagOf(i).toLowerCase();
    const off =
      inert[i] ||
      attrOf(i, "aria-disabled") === "true" ||
      /(^|[\s_-])disabled?($|[\s_-])/i.test(attrOf(i, "class"));
    out.set(ids[i]!, {
      tag,
      label: label.slice(0, MAX_TEXT),
      icon: iconSet.has(i) || tag === "svg" || tag === "img",
      hint,
      ...(off ? { inert: true } : {}),
    });
  }

  const wordsOf = (i: number): string =>
    (strings[values[i] ?? -1] ?? "").replace(/\s+/g, " ").trim();
  for (const i of typeable) {
    if (ids[i] === undefined) continue;
    const label = (
      attrOf(i, "aria-label") ||
      attrOf(i, "placeholder") ||
      attrOf(i, "data-placeholder") ||
      attrOf(i, "aria-placeholder") ||
      attrOf(i, "title")
    )
      .replace(/\s+/g, " ")
      .trim();
    let text = "";
    for (let j = i + 1; j < n && inEditable[j] && text.length < MAX_TEXT; j++) {
      let up = j;
      while (up > i && up >= 0) up = parents[up] ?? -1;
      if (up !== i) break;
      if (types[j] === 3) text = `${text} ${wordsOf(j)}`.trim();
    }
    let asks = "";
    for (let j = i - 1, seen = 0; j >= 0 && seen < 60 && !asks; j--, seen++) {
      if (types[j] === 3 && !inEditable[j] && wordsOf(j).length >= 6) asks = wordsOf(j);
    }
    out.set(ids[i]!, {
      tag: tagOf(i).toLowerCase(),
      label: label.slice(0, MAX_TEXT),
      icon: false,
      hint: (attrOf(i, "id") || attrOf(i, "class").split(/\s+/)[0] || "").slice(0, 40),
      editable: true,
      ...(text ? { text: text.slice(0, MAX_TEXT) } : {}),
      ...(asks ? { asks: asks.slice(0, MAX_TEXT) } : {}),
    });
  }

  return out;
}

async function captureGeometry(
  cdp: CdpClient,
  rootSessionId: string,
  frames: FrameInfo[],
  density: number,
): Promise<GeometryData> {
  const boxes = new Map<string, Box>();
  const scrolls = new Map<string, "vertically" | "horizontally" | "both">();
  const secrets = new Set<string>();
  const files = new Set<string>();
  const clickables = new Map<string, ClickableHint>();
  let page = { width: 0, height: 0 };
  let domSnapshotOk = false;

  const uniqueSessions = [...new Set(frames.map((f) => f.sessionId))];
  for (const sessionId of uniqueSessions) {
    try {
      const snap = await cdp.send<{ strings?: string[]; documents?: DomSnapshotDoc[] }>(
        "DOMSnapshot.captureSnapshot",
        {
          computedStyles: ["overflow-x", "overflow-y", "cursor", "pointer-events"],
          includeDOMRects: true,
        },
        sessionId,
      );
      const strings = snap.strings ?? [];
      const docs = snap.documents ?? [];
      if (sessionId === rootSessionId && docs.length > 0) {
        domSnapshotOk = true;
      }

      for (const doc of docs) {
        for (const [id, c] of detectUnnamedClickables(strings, doc, density)) {
          clickables.set(nodeKey(sessionId, id), c);
        }

        const names = doc.nodes.nodeName ?? [];
        const attrs = doc.nodes.attributes ?? [];
        for (const [i, id] of (doc.nodes.backendNodeId ?? []).entries()) {
          if (strings[names[i] ?? -1] !== "INPUT") continue;
          const a = attrs[i] ?? [];
          for (let j = 0; j + 1 < a.length; j += 2) {
            if (strings[a[j]!]?.toLowerCase() !== "type") continue;
            const inputType = strings[a[j + 1]!]?.toLowerCase();
            if (inputType === "password") secrets.add(nodeKey(sessionId, id));
            if (inputType === "file") files.add(nodeKey(sessionId, id));
          }
        }

        const frameId = doc.frameId !== undefined ? strings[doc.frameId] : undefined;
        const frame =
          frames.find((f) => f.sessionId === sessionId && f.frameId === frameId) ??
          frames.find((f) => f.sessionId === sessionId);
        const ids = doc.nodes.backendNodeId ?? [];
        const layout = doc.layout;

        for (const [i, nodeIdx] of (layout?.nodeIndex ?? []).entries()) {
          const id = ids[nodeIdx];
          const rawBounds = layout?.bounds?.[i];
          if (id === undefined || !rawBounds || rawBounds.length < 4) continue;
          const b = rawBounds.map((n) => n / density);
          const pos = frame ? toPageCoords({ x: b[0]!, y: b[1]! }, frame) : { x: b[0]!, y: b[1]! };
          const key = nodeKey(sessionId, id);
          boxes.set(key, { x: pos.x, y: pos.y, width: b[2]!, height: b[3]! });

          const client = layout?.clientRects?.[i]?.map((n) => n / density);
          const scroll = layout?.scrollRects?.[i]?.map((n) => n / density);
          const style = layout?.styles?.[i];
          const overflowX = style?.[0] !== undefined ? strings[style[0]] : "";
          const overflowY = style?.[1] !== undefined ? strings[style[1]] : "";
          const scrollableCss = (v?: string) => v === "auto" || v === "scroll";
          if (client && scroll && client.length >= 4 && scroll.length >= 4) {
            const down = scrollableCss(overflowY) && scroll[3]! > client[3]! + 8;
            const across = scrollableCss(overflowX) && scroll[2]! > client[2]! + 8;
            if (down && across) scrolls.set(key, "both");
            else if (down) scrolls.set(key, "vertically");
            else if (across) scrolls.set(key, "horizontally");
          }
        }
      }

      if (sessionId === rootSessionId && docs[0]) {
        page = {
          width: Math.round((docs[0].contentWidth ?? 0) / density),
          height: Math.round((docs[0].contentHeight ?? 0) / density),
        };
      }
    } catch {
      // DOMSnapshot can fail on restricted pages; handled gracefully by fallback.
    }
  }

  return { boxes, scrolls, page, secrets, files, clickables, domSnapshotOk };
}

async function fetchAxTrees(
  cdp: CdpClient,
  frames: FrameInfo[],
): Promise<Map<string, AxTree>> {
  const out = new Map<string, AxTree>();
  await Promise.all(
    frames.map(async (frame) => {
      try {
        const params = frame.isCrossOrigin
          ? {}
          : frame.frameId
            ? { frameId: frame.frameId }
            : {};
        const res = await cdp.send<{ nodes?: AxNode[] }>(
          "Accessibility.getFullAXTree",
          params,
          frame.sessionId,
        );
        const nodes = res.nodes ?? [];
        if (!nodes.length) return;
        const byId = new Map(nodes.map((n) => [n.nodeId, n]));
        const childOf = new Set(nodes.flatMap((n) => n.childIds ?? []));
        const treeKey = frame.isCrossOrigin ? frame.sessionId : frame.frameId || frame.sessionId;
        out.set(treeKey, {
          byId,
          roots: nodes.filter((n) => !childOf.has(n.nodeId)),
        });
      } catch {
        // Detached or inaccessible frame is skipped.
      }
    }),
  );
  return out;
}

interface FallbackItem {
  role: string;
  name: string;
  value?: string;
  secret?: boolean;
  actionable: boolean;
  scrolls?: "vertically" | "horizontally" | "both";
  props?: string;
  box: Box;
  elIndex?: number;
}

const FALLBACK_DOM_WALK_SCRIPT = String.raw`(() => {
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim().slice(0, 160);
  const ACTION_ROLES = new Set([
    "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox",
    "listbox", "option", "menuitem", "tab", "switch", "slider", "spinbutton", "treeitem"
  ]);
  const LANDMARK_TAGS = {
    H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading",
    MAIN: "main", NAV: "navigation", FORM: "form", DIALOG: "dialog", ARTICLE: "article", TABLE: "table"
  };
  const items = [];
  const elements = [];
  const sx = window.scrollX || 0, sy = window.scrollY || 0;

  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  const roleOf = (el) => {
    const explicit = (el.getAttribute("role") || "").toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === "A" && el.hasAttribute("href")) return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "SELECT") return "combobox";
    if (tag === "OPTION") return "option";
    if (tag === "INPUT") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "hidden") return "";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "search") return "searchbox";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      if (t === "file") return "file";
      return "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return LANDMARK_TAGS[tag] || "";
  };

  const nameOf = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return clean(aria);
    const lby = el.getAttribute("aria-labelledby");
    if (lby) {
      const txt = lby.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
      if (clean(txt)) return clean(txt);
    }
    if (el.labels && el.labels.length) {
      const txt = [...el.labels].map((l) => l.innerText || l.textContent || "").join(" ");
      if (clean(txt)) return clean(txt);
    }
    return clean(
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      el.getAttribute("alt") ||
      (el.tagName === "INPUT" && ["submit", "button", "reset"].includes((el.type || "").toLowerCase()) ? el.value : "") ||
      el.innerText ||
      el.textContent ||
      ""
    );
  };

  const walk = (root) => {
    const children = root.children || [];
    for (const el of children) {
      if (items.length >= 360) return;
      const tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") continue;
      if (!visible(el)) continue;

      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const box = { x: r.left + sx, y: r.top + sy, width: r.width, height: r.height };
      const may = (v) => v === "auto" || v === "scroll";
      const down = may(cs.overflowY) && el.scrollHeight > el.clientHeight + 8;
      const across = may(cs.overflowX) && el.scrollWidth > el.clientWidth + 8;
      const scrolls = down && across ? "both" : down ? "vertically" : across ? "horizontally" : undefined;

      const role = roleOf(el);
      const isAction = role === "file" || ACTION_ROLES.has(role);
      const isLandmark = Boolean(LANDMARK_TAGS[tag]) || ["heading", "main", "navigation", "dialog", "alert", "form"].includes(role);

      if (isAction) {
        const idx = elements.push(el) - 1;
        const isPassword = tag === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "password";
        let value = "";
        if (tag === "SELECT") {
          value = clean(el.selectedOptions?.[0]?.textContent || el.value || "");
        } else if (tag === "INPUT" || tag === "TEXTAREA") {
          value = clean(el.value || "");
        } else if (el.isContentEditable) {
          value = clean(el.innerText || "");
        }
        const flags = [];
        if (el.disabled || el.getAttribute("aria-disabled") === "true") flags.push("disabled");
        if (el.required || el.getAttribute("aria-required") === "true") flags.push("required");
        if (el.checked === true || el.getAttribute("aria-checked") === "true") flags.push("checked=true");
        items.push({
          role,
          name: nameOf(el),
          value: value || undefined,
          secret: isPassword || undefined,
          actionable: true,
          scrolls,
          props: flags.length ? " " + flags.join(" ") : "",
          box,
          elIndex: idx,
        });
        if (role !== "listbox") {
          if (el.shadowRoot) walk(el.shadowRoot);
          continue;
        }
      } else if (isLandmark || scrolls) {
        const name = isLandmark ? nameOf(el) : "";
        const idx = scrolls ? elements.push(el) - 1 : undefined;
        items.push({
          role: role || "region",
          name,
          actionable: false,
          scrolls,
          props: /^H[1-6]$/.test(tag) ? " level=" + tag[1] : "",
          box,
          elIndex: idx,
        });
      }

      if (el.shadowRoot) walk(el.shadowRoot);
      walk(el);
    }
  };

  if (document.body) walk(document.body);
  globalThis.__neevFallbackEls = elements;
  return {
    items,
    pageWidth: document.documentElement?.scrollWidth || window.innerWidth,
    pageHeight: document.documentElement?.scrollHeight || window.innerHeight,
  };
})()`;

async function resolveFallbackBackendIds(
  cdp: CdpClient,
  sessionId: string,
  count: number,
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (count <= 0) return out;
  try {
    const arrObj = await cdp.send<{ result?: { objectId?: string } }>(
      "Runtime.evaluate",
      { expression: "globalThis.__neevFallbackEls", returnByValue: false },
      sessionId,
    );
    const objectId = arrObj.result?.objectId;
    if (!objectId) return out;
    const propsRes = await cdp.send<{
      result?: { name: string; value?: { objectId?: string } }[];
    }>("Runtime.getProperties", { objectId, ownProperties: true }, sessionId);

    const tasks: Promise<void>[] = [];
    for (const p of propsRes.result ?? []) {
      const idx = Number(p.name);
      const elObjId = p.value?.objectId;
      if (!Number.isInteger(idx) || idx < 0 || !elObjId) continue;
      tasks.push(
        cdp
          .send<{ node?: { backendNodeId?: number } }>(
            "DOM.describeNode",
            { objectId: elObjId },
            sessionId,
          )
          .then((desc) => {
            if (desc.node?.backendNodeId !== undefined) {
              out.set(idx, desc.node.backendNodeId);
            }
          })
          .catch(() => {}),
      );
    }
    await Promise.all(tasks);
  } catch {
    // ignore
  } finally {
    await cdp
      .send(
        "Runtime.evaluate",
        { expression: "delete globalThis.__neevFallbackEls", returnByValue: true },
        sessionId,
      )
      .catch(() => {});
  }
  return out;
}

/**
 * Capture a viewport-first, token-efficient snapshot of the page (with stable
 * `e1`, `e2`, ... refs, scrollable region hints, cross-origin frame splicing,
 * and optional `--diff` output).
 */
export async function capturePageSnapshot(
  cdp: CdpClient,
  rootSessionId: string,
  memory: SnapshotMemory,
  opts: SnapshotOptions = {},
): Promise<SnapshotOutput> {
  let sx = 0;
  let sy = 0;
  let vw = opts.viewport?.width ?? 1280;
  let vh = opts.viewport?.height ?? 800;
  let density = 1;
  let pageUrl = "";
  let pageTitle = "";

  try {
    const viewRes = await cdp.send<{ result?: { value?: (number | string)[] } }>(
      "Runtime.evaluate",
      {
        expression:
          "[window.scrollX || 0, window.scrollY || 0, window.innerWidth || 0, window.innerHeight || 0, window.devicePixelRatio || 1, location.href || '', document.title || '']",
        returnByValue: true,
      },
      rootSessionId,
    );
    const vals = viewRes.result?.value;
    if (Array.isArray(vals) && vals.length >= 5) {
      sx = Number(vals[0]) || 0;
      sy = Number(vals[1]) || 0;
      if (Number(vals[2]) > 0) vw = Number(vals[2]);
      if (Number(vals[3]) > 0) vh = Number(vals[3]);
      if (Number(vals[4]) > 0) density = Number(vals[4]);
      pageUrl = String(vals[5] ?? "");
      pageTitle = String(vals[6] ?? "");
    }
  } catch {
    // Use fallback viewport dimensions.
  }

  const viewport: Box = { x: sx, y: sy, width: vw, height: vh };
  const header =
    opts.header ??
    (pageUrl || pageTitle
      ? `url: ${pageUrl}${pageTitle ? ` · title: ${JSON.stringify(clip(pageTitle, 100))}` : ""}`
      : "");

  const frames = await collectFrames(cdp, rootSessionId, { x: sx, y: sy }, opts.attachedFrames ?? []);
  const [trees, geo] = await Promise.all([
    fetchAxTrees(cdp, frames),
    captureGeometry(cdp, rootSessionId, frames, density),
  ]);

  const topFrame = frames[0]!;
  const topTreeKey = topFrame.isCrossOrigin ? topFrame.sessionId : topFrame.frameId || topFrame.sessionId;
  const hasAxRoot = Boolean(trees.get(topTreeKey)?.roots.length);
  const useFallback = !geo.domSnapshotOk || !hasAxRoot;

  // Snapshot previous state for diff comparison before mutating memory.
  const prevLines = new Map(memory.lastLines);
  const prevLoose = new Set(memory.lastLoose);

  const nextRefs = new Map<string, RefTarget>();
  const nextBoxes = new Map<string, Box>();
  const produced = new Map<string, string>();
  const loose = new Set<string>();
  const lines: string[] = [];

  let above = 0;
  let below = 0;
  let offside = 0;
  let truncated = false;
  let pageSize = geo.page.height > 0 ? geo.page : { width: vw, height: vh };

  const onScreen = (box: Box | undefined): "in" | "above" | "below" | "side" | "unknown" => {
    if (!box || (box.width === 0 && box.height === 0)) return "unknown";
    if (box.x + box.width < 0 && box.x <= -1000) return "unknown";
    if (box.y + box.height < viewport.y) return "above";
    if (box.y > viewport.y + viewport.height) return "below";
    if (box.x + box.width < viewport.x || box.x > viewport.x + viewport.width) return "side";
    return "in";
  };

  const assignRef = (
    backendNodeId: number,
    sessionId: string,
    role: string,
    name: string,
    box?: Box,
    frameId?: string,
  ): string => {
    const key = nodeKey(sessionId, backendNodeId);
    const ref = memory.byNode.get(key) ?? `e${memory.nextRef++}`;
    memory.byNode.set(key, ref);
    const target: RefTarget = {
      ref,
      backendNodeId,
      sessionId,
      role,
      name,
      ...(box ? { box } : {}),
      ...(frameId ? { frameId } : {}),
    };
    nextRefs.set(ref, target);
    return ref;
  };

  if (useFallback) {
    // Graceful DOM + open Shadow DOM fallback when DOMSnapshot or AXTree fails.
    try {
      const fbRes = await cdp.send<{
        result?: {
          value?: { items: FallbackItem[]; pageWidth: number; pageHeight: number };
        };
      }>(
        "Runtime.evaluate",
        { expression: FALLBACK_DOM_WALK_SCRIPT, returnByValue: true },
        rootSessionId,
      );
      const fb = fbRes.result?.value;
      if (fb) {
        pageSize = {
          width: Math.max(vw, fb.pageWidth || vw),
          height: Math.max(vh, fb.pageHeight || vh),
        };
        const maxElIdx = fb.items.reduce(
          (m, it) => (it.elIndex !== undefined && it.elIndex > m ? it.elIndex : m),
          -1,
        );
        const backendIds = await resolveFallbackBackendIds(cdp, rootSessionId, maxElIdx + 1);

        for (const item of fb.items) {
          if (lines.length >= MAX_LINES) {
            truncated = true;
            break;
          }
          const backendId = item.elIndex !== undefined ? backendIds.get(item.elIndex) : undefined;
          const where = onScreen(item.box);
          let line = "";
          let ref: string | undefined;

          const scrollTag = item.scrolls
            ? ` [scrolls${item.scrolls === "vertically" ? "" : ` ${item.scrolls}`}]`
            : "";

          if (item.actionable && backendId !== undefined) {
            ref = assignRef(backendId, rootSessionId, item.role, item.name, item.box, topFrame.frameId);
            const val = !item.value
              ? ""
              : item.secret || /^•+$/.test(item.value)
                ? " value=(hidden)"
                : item.value !== item.name
                  ? ` value=${JSON.stringify(clip(item.value))}`
                  : "";
            line = `[${ref}] ${item.role}${item.name ? ` ${JSON.stringify(clip(item.name))}` : ""}${val}${item.props ?? ""}${scrollTag}`;
          } else if (item.scrolls && backendId !== undefined) {
            ref = assignRef(backendId, rootSessionId, item.role, item.name, item.box, topFrame.frameId);
            line = `[${ref}] ${item.role}${item.name ? ` ${JSON.stringify(clip(item.name))}` : ""}${scrollTag}`;
          } else {
            line = `${item.role}${item.name ? ` ${JSON.stringify(clip(item.name))}` : ""}${item.props ?? ""}${scrollTag}`;
          }

          if (backendId !== undefined) {
            produced.set(nodeKey(rootSessionId, backendId), line);
          } else {
            loose.add(line);
          }

          if (where === "in" || where === "unknown" || opts.full) {
            lines.push(line);
            if (ref && where === "in") nextBoxes.set(ref, item.box);
          } else if (where === "above") {
            above++;
          } else if (where === "below") {
            below++;
          } else {
            offside++;
          }
        }
      }
    } catch {
      // Page may not allow script evaluation either.
    }
  } else {
    // Primary path: Accessibility.getFullAXTree + DOMSnapshot.captureSnapshot.
    const framesByOwner = new Map<string, FrameInfo>();
    for (const f of frames) {
      if (f.ownerBackendNodeId !== undefined) {
        framesByOwner.set(nodeKey(f.ownerSessionId, f.ownerBackendNodeId), f);
      }
    }

    const reached = new Set<string>();
    const whereabouts = (box: Box | undefined): string => {
      if (!box) return "";
      const cx = box.x + box.width / 2 - viewport.x;
      const cy = box.y + box.height / 2 - viewport.y;
      const v = cy < viewport.height / 3 ? "top" : cy > (viewport.height * 2) / 3 ? "bottom" : "middle";
      const h = cx < viewport.width / 3 ? "left" : cx > (viewport.width * 2) / 3 ? "right" : "center";
      return v === "middle" && h === "center" ? "center" : `${v} ${h}`;
    };

    const formatClickable = (ref: string, c: ClickableHint, box: Box | undefined): string => {
      if (c.editable) {
        const name = c.label ? ` ${JSON.stringify(clip(c.label))}` : "";
        const held = c.text ? ` value=${JSON.stringify(clip(c.text))}` : "";
        const asks = !c.label && c.asks ? ` — answers ${JSON.stringify(clip(c.asks))}` : "";
        return `[${ref}] textbox${name}${held}${asks}`;
      }
      const off = c.inert ? " disabled" : "";
      if (c.label) return `[${ref}] clickable ${JSON.stringify(clip(c.label))}${off}`;
      const what = [c.icon ? "icon" : c.tag, c.hint ? `"${c.hint}"` : "", whereabouts(box)]
        .filter(Boolean)
        .join(", ");
      return `[${ref}] clickable (${what})${off}`;
    };

    const walk = (node: AxNode, depth: number, parentName: string, frame: FrameInfo): void => {
      if (lines.length >= MAX_LINES) {
        truncated = true;
        return;
      }
      const treeKey = frame.isCrossOrigin ? frame.sessionId : frame.frameId || frame.sessionId;
      const tree = trees.get(treeKey);
      const role = axStr(node.role);
      const name = axStr(node.name);
      const id = node.backendDOMNodeId;
      const key = id !== undefined ? nodeKey(frame.sessionId, id) : undefined;
      const box = key ? geo.boxes.get(key) : undefined;
      const where = onScreen(box);

      let shown = false;
      let line = "";
      let lineRef: string | undefined;
      const extra =
        key !== undefined && !ACTIONABLE_ROLES.has(role) ? geo.clickables.get(key) : undefined;

      if (extra && id !== undefined && key) {
        reached.add(key);
        const effRole = extra.editable ? "textbox" : "clickable";
        const effName = extra.label || extra.asks || extra.hint || extra.tag;
        lineRef = assignRef(id, frame.sessionId, effRole, effName, box, frame.frameId);
        line = formatClickable(lineRef, extra, box);
      } else if (!node.ignored) {
        const scrolls = key ? geo.scrolls.get(key) : undefined;
        const scrollHint = scrolls
          ? ` [scrolls${scrolls === "vertically" ? "" : ` ${scrolls}`}]`
          : "";

        if (ACTIONABLE_ROLES.has(role) && id !== undefined && key) {
          const shownRole = geo.files.has(key) ? "file" : role;
          lineRef = assignRef(id, frame.sessionId, shownRole, name, box, frame.frameId);
          // Read TOP-LEVEL AX value first (then properties fallback) so typed input & select values appear!
          const held =
            axStr(node.value) ||
            axStr((node.properties ?? []).find((p) => p.name === "value")?.value);
          const isSecret = geo.secrets.has(key) || /^•+$/.test(held);
          const valStr = !held
            ? ""
            : isSecret
              ? " value=(hidden)"
              : held !== name
                ? ` value=${JSON.stringify(clip(held))}`
                : "";
          line = `[${lineRef}] ${shownRole}${name ? ` ${JSON.stringify(clip(name))}` : ""}${valStr}${formatAxProps(node)}${scrollHint}`;
        } else if (LANDMARK_ROLES.has(role) && (name || role !== "region")) {
          if (scrolls && id !== undefined) {
            lineRef = assignRef(id, frame.sessionId, role, name, box, frame.frameId);
            line = `[${lineRef}] ${role}${name ? ` ${JSON.stringify(clip(name))}` : ""}${formatAxProps(node)}${scrollHint}`;
          } else {
            line = `${role}${name ? ` ${JSON.stringify(clip(name))}` : ""}${formatAxProps(node)}${scrollHint}`;
          }
        } else if (role === "StaticText" && name && name !== parentName) {
          line = JSON.stringify(clip(name));
        } else if (scrolls && id !== undefined) {
          lineRef = assignRef(id, frame.sessionId, "region", name, box, frame.frameId);
          line = `[${lineRef}] region${scrollHint}`;
        }
      }

      if (line) {
        shown = true;
        if (key) produced.set(key, line);
        else loose.add(line);

        if (where === "in" || where === "unknown" || opts.full) {
          lines.push(`${"  ".repeat(depth)}${line}`);
          if (lineRef && box && where === "in") {
            nextBoxes.set(lineRef, box);
          }
        } else if (where === "above") {
          above++;
        } else if (where === "below") {
          below++;
        } else {
          offside++;
        }
      }

      // Splice child iframe content at the exact point its owner element appears.
      const inner = key ? framesByOwner.get(key) : undefined;
      if (inner) {
        const innerKey = inner.isCrossOrigin ? inner.sessionId : inner.frameId || inner.sessionId;
        const innerTree = trees.get(innerKey);
        if (innerTree?.roots.length) {
          const urlTag = inner.url ? ` ${JSON.stringify(clip(shortUrl(inner.url)))}` : "";
          lines.push(`${"  ".repeat(depth)}frame${urlTag}`);
          for (const r of innerTree.roots) walk(r, depth + 1, "", inner);
        }
        return;
      }

      if (shown && (extra || (ACTIONABLE_ROLES.has(role) && !HOLDS_OPTIONS.has(role)))) return;
      for (const cid of node.childIds ?? []) {
        const child = tree?.byId.get(cid);
        if (child) walk(child, shown ? depth + 1 : depth, name || parentName, frame);
      }
    };

    for (const rootNode of trees.get(topTreeKey)?.roots ?? []) {
      walk(rootNode, 0, "", topFrame);
    }

    // List unnamed clickables that had no AX node at all.
    const stray: string[] = [];
    for (const [key, c] of geo.clickables) {
      if (reached.has(key) || produced.has(key) || lines.length + stray.length >= MAX_LINES) {
        continue;
      }
      const sep = key.lastIndexOf(":");
      const sessionId = key.slice(0, sep);
      const id = Number(key.slice(sep + 1));
      const box = geo.boxes.get(key);
      const where = onScreen(box);
      if (where !== "in" && !opts.full) continue;
      const effRole = c.editable ? "textbox" : "clickable";
      const effName = c.label || c.asks || c.hint || c.tag;
      const ref = assignRef(id, sessionId, effRole, effName, box);
      const line = formatClickable(ref, c, box);
      produced.set(key, line);
      stray.push(`  ${line}`);
      if (box && where === "in") nextBoxes.set(ref, box);
    }
    if (stray.length) {
      lines.push("also clickable:", ...stray);
    }
  }

  // Update memory in place so callers holding the same reference stay in sync.
  for (const [ref, target] of nextRefs) {
    memory.refs.set(ref, target);
  }
  memory.boxes = nextBoxes;
  memory.lastLines = produced;
  memory.lastLoose = loose;
  memory.frames = frames;

  // Format final output (diff vs viewport-first full listing).
  if (opts.diff && prevLines.size > 0) {
    const diffLines = diffSnapshotLines(prevLines, prevLoose, produced, loose);
    const body = diffLines.length
      ? diffLines.slice(0, MAX_LINES).join("\n") +
        (diffLines.length > MAX_LINES ? `\n… and ${diffLines.length - MAX_LINES} more changes` : "")
      : "(no changes)";
    const text = header ? `${header}\n${body}` : body;
    return {
      text,
      memory,
      refs: [...nextRefs.values()],
      viewport,
      pageSize,
      above,
      below,
      offside,
      truncated,
      isDiff: true,
      usedFallback: useFallback,
    };
  }

  const screens = viewport.height > 0 ? Math.max(1, Math.ceil(pageSize.height / viewport.height)) : 1;
  const screenNum = viewport.height > 0 ? Math.min(screens, Math.floor(viewport.y / viewport.height) + 1) : 1;
  const statusParts = [`viewport: screen ${screenNum} of ${screens}`];
  if (above) statusParts.push(`${above} above`);
  if (below) statusParts.push(`${below} below`);
  if (offside) statusParts.push(`${offside} offside`);
  if (!opts.full && (above || below || offside)) statusParts.push("use full:true for all");
  if (truncated) statusParts.push(`cut at ${MAX_LINES} lines`);

  if (!lines.length) {
    lines.push("(nothing readable in viewport — page may still be loading, canvas-rendered, or gated by a challenge)");
  }

  const outLines = [
    ...(header ? [header] : []),
    statusParts.join(" · "),
    ...lines,
  ];

  return {
    text: outLines.join("\n"),
    memory,
    refs: [...nextRefs.values()],
    viewport,
    pageSize,
    above,
    below,
    offside,
    truncated,
    isDiff: false,
    usedFallback: useFallback,
  };
}

function quadToBox(quad: number[]): Box | null {
  if (quad.length < 8) return null;
  const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
  const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= 0 && height <= 0) return null;
  return { x: minX, y: minY, width, height };
}

/**
 * Scroll a `RefTarget` into view if needed and return its live top-viewport
 * bounding box so clicking or typing always hits the exact current position.
 */
export async function resolveRefBox(
  cdp: CdpClient,
  target: RefTarget,
  frames?: FrameInfo[],
): Promise<Box | null> {
  const frame = frames?.find((f) => f.sessionId === target.sessionId);

  try {
    await cdp.send(
      "DOM.scrollIntoViewIfNeeded",
      { backendNodeId: target.backendNodeId },
      target.sessionId,
    );
  } catch {
    // Some nodes (e.g. inline SVG/shadow or detached) may reject scrollIntoViewIfNeeded.
  }

  // 1. Prefer DOM.getContentQuads (accurate for multi-line links & CSS transforms).
  try {
    const { quads } = await cdp.send<{ quads?: number[][] }>(
      "DOM.getContentQuads",
      { backendNodeId: target.backendNodeId },
      target.sessionId,
    );
    for (const q of quads ?? []) {
      const box = quadToBox(q);
      if (box) {
        const shifted = toViewportCoords({ x: box.x, y: box.y }, frame);
        return { x: shifted.x, y: shifted.y, width: box.width, height: box.height };
      }
    }
  } catch {
    // Fall through to getBoxModel.
  }

  // 2. Fallback to DOM.getBoxModel (content or border quad).
  try {
    const { model } = await cdp.send<{ model?: { content?: number[]; border?: number[] } }>(
      "DOM.getBoxModel",
      { backendNodeId: target.backendNodeId },
      target.sessionId,
    );
    const quad = model?.border ?? model?.content;
    if (quad) {
      const box = quadToBox(quad);
      if (box) {
        const shifted = toViewportCoords({ x: box.x, y: box.y }, frame);
        return { x: shifted.x, y: shifted.y, width: box.width, height: box.height };
      }
    }
  } catch {
    // Fall through to DOM.resolveNode + getBoundingClientRect.
  }

  // 3. Final live fallback via DOM.resolveNode + getBoundingClientRect.
  try {
    const resolved = await cdp.send<{ object?: { objectId?: string } }>(
      "DOM.resolveNode",
      { backendNodeId: target.backendNodeId },
      target.sessionId,
    );
    const objectId = resolved.object?.objectId;
    if (objectId) {
      const rectRes = await cdp.send<{ result?: { value?: Box | null } }>(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: `function() {
            const r = this.getBoundingClientRect?.();
            if (!r || (r.width === 0 && r.height === 0)) return null;
            return { x: r.left, y: r.top, width: r.width, height: r.height };
          }`,
          returnByValue: true,
        },
        target.sessionId,
      );
      const box = rectRes.result?.value;
      if (box) {
        const shifted = toViewportCoords({ x: box.x, y: box.y }, frame);
        return { x: shifted.x, y: shifted.y, width: box.width, height: box.height };
      }
    }
  } catch {
    // Node may be detached.
  }

  return target.box ?? null;
}
