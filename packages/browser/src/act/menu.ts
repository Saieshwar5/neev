/**
 * Native `<select>` & custom ARIA/React dropdown option selector.
 *
 * Adapted from `ocean-v1`: exact-first then unique partial case-insensitive
 * matching (refusing ambiguous queries so forms never get the wrong choice),
 * React/Vue-safe native `<select>` value updates with real `input` + `change`
 * events, and click-open + scan + click-option handling for custom ARIA
 * `combobox` / `listbox` / `menu` dropdowns.
 */
import type { PipeConnection } from "../pipe.ts";
import { moveAndClick, pressKey, type Box, type Pace, type Point } from "./input.ts";

/** One row of a native or custom menu. */
export interface MenuOption {
  index: number;
  text: string;
  value: string;
  selected: boolean;
  disabled: boolean;
  box: Box | null;
  group?: string;
}

/** Structural description of a `<select>` or custom dropdown trigger. */
export interface MenuShape {
  tag: string;
  role: string;
  multiple: boolean;
  selectedIndex: number;
  options: MenuOption[];
  size?: number;
  box: Box | null;
  controlsIds: string[];
}

export interface SelectOptionOptions {
  pace?: Pace;
  /** Max time to wait for a custom dropdown's options to appear after clicking (ms). */
  openTimeoutMs?: number;
}

export interface SelectOptionResult {
  selected: string;
  value: string;
  kind: "native" | "custom";
  pointer: Point;
}

/** Enough of a menu to report without printing an entire country list. */
export const MAX_OPTIONS = 40;
/** Beyond this many rows away, type-ahead is preferred over arrow keys. */
export const TYPEAHEAD_AFTER = 8;
export const TYPEAHEAD_CHARS = 8;
/** Hard cap on arrow-key traversal steps. */
export const MAX_STEPS = 200;

const sleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Matches `want` against `options`:
 * 1. Case-insensitive exact match on `text` or `value`
 * 2. Case-insensitive unique substring match on `text` or `value`
 * Refuses empty, missing, or ambiguous matches with a clear error message.
 */
export function matchOption(
  options: MenuOption[],
  want: string,
): { option: MenuOption } | { error: string } {
  const w = want.trim().toLowerCase();
  if (!w) return { error: "An empty option query is not a valid choice." };

  const exact = options.filter(
    (o) => o.text.trim().toLowerCase() === w || o.value.trim().toLowerCase() === w,
  );
  if (exact.length === 1) return { option: exact[0]! };
  if (exact.length > 1) {
    const enabledExact = exact.filter((o) => !o.disabled);
    if (enabledExact.length >= 1) return { option: enabledExact[0]! };
    return { option: exact[0]! };
  }

  const partial = options.filter(
    (o) => o.text.toLowerCase().includes(w) || o.value.toLowerCase().includes(w),
  );
  if (partial.length === 1) return { option: partial[0]! };
  if (partial.length > 1) {
    return {
      error:
        `${JSON.stringify(want)} matches ${partial.length} options ` +
        `(${partial.slice(0, 5).map((o) => JSON.stringify(o.text)).join(", ")}) — be more specific.`,
    };
  }

  const sample = options
    .slice(0, 6)
    .map((o) => JSON.stringify(o.text))
    .join(", ");
  return {
    error:
      `No option matching ${JSON.stringify(want)}.` +
      (sample ? ` Available: ${sample}${options.length > 6 ? `, … (${options.length} total)` : ""}.` : ""),
  };
}

/**
 * Computes keyboard navigation route between `from` and `to` indices.
 */
export function routeOption(
  from: number,
  to: number,
  text: string,
): { type: string; steps: number; way: "arrowdown" | "arrowup" } {
  const far = from < 0 || Math.abs(to - from) > TYPEAHEAD_AFTER;
  return {
    type: far ? text.slice(0, TYPEAHEAD_CHARS) : "",
    steps: Math.min(Math.abs(to - from), MAX_STEPS),
    way: to >= from ? "arrowdown" : "arrowup",
  };
}

const INSPECT_MENU_FN = `function () {
  const el = this;
  const tag = (el.tagName || "").toLowerCase();
  const role = ((el.getAttribute && el.getAttribute("role")) || "").toLowerCase();
  const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
  const box = rect && rect.width > 0 && rect.height > 0
    ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
    : null;
  const ctrlRaw = [
    el.getAttribute && el.getAttribute("aria-controls"),
    el.getAttribute && el.getAttribute("aria-owns"),
  ].filter(Boolean).join(" ");
  const controlsIds = ctrlRaw.split(/\\s+/).filter(Boolean);

  if (tag === "select") {
    const opts = Array.from(el.options || []).map((opt, index) => {
      const or = opt.getBoundingClientRect ? opt.getBoundingClientRect() : null;
      const obox = or && or.width > 0 && or.height > 0
        ? { x: or.left, y: or.top, width: or.width, height: or.height }
        : null;
      const parent = opt.parentElement;
      const group = parent && parent.tagName && parent.tagName.toLowerCase() === "optgroup"
        ? (parent.label || "")
        : undefined;
      return {
        index,
        text: (opt.textContent || opt.label || "").replace(/\\s+/g, " ").trim(),
        value: String(opt.value ?? ""),
        selected: Boolean(opt.selected),
        disabled: Boolean(opt.disabled || (parent && parent.disabled)),
        box: obox,
        ...(group ? { group } : {}),
      };
    });
    return {
      tag,
      role: role || "combobox",
      multiple: Boolean(el.multiple),
      selectedIndex: typeof el.selectedIndex === "number" ? el.selectedIndex : -1,
      size: typeof el.size === "number" ? el.size : 0,
      options: opts,
      box,
      controlsIds,
    };
  }

  return {
    tag,
    role,
    multiple: (el.getAttribute && el.getAttribute("aria-multiselectable")) === "true",
    selectedIndex: -1,
    options: [],
    box,
    controlsIds,
  };
}`;

const SCROLL_AND_BOX_FN = `function () {
  if (this.scrollIntoView) {
    this.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  }
  const r = this.getBoundingClientRect();
  return r && r.width > 0 && r.height > 0
    ? { x: r.left, y: r.top, width: r.width, height: r.height }
    : null;
}`;

const SET_NATIVE_SELECT_FN = `function (targetIndex, targetValue) {
  const el = this;
  if (el.scrollIntoView) {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  }
  if (el.focus) el.focus();
  const opt = el.options && el.options[targetIndex];
  if (!opt) return { ok: false, error: "Option index out of bounds" };
  if (el.multiple) {
    opt.selected = true;
  } else {
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    if (desc && desc.set) {
      desc.set.call(el, targetValue);
    } else {
      el.value = targetValue;
    }
    el.selectedIndex = targetIndex;
    opt.selected = true;
  }
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  return { ok: true, value: String(el.value ?? ""), selectedIndex: el.selectedIndex };
}`;

const SCAN_CUSTOM_OPTIONS_FN = `function (controlsIds) {
  const isVisible = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const s = getComputedStyle(node);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) return false;
    const r = node.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };

  const collectFrom = (root) => {
    const nodes = root.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');
    const list = nodes.length > 0 ? Array.from(nodes) : Array.from(root.querySelectorAll("li, button"));
    const items = [];
    for (const el of list) {
      if (!isVisible(el)) continue;
      // Avoid picking container elements that wrap other option nodes.
      if (el.querySelector && el.querySelector('[role="option"], [role="menuitem"]')) continue;
      const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      if (!text) continue;
      const r = el.getBoundingClientRect();
      const val = (el.getAttribute && (el.getAttribute("data-value") || el.getAttribute("value"))) || text;
      const disabled = Boolean(
        el.disabled
        || (el.getAttribute && el.getAttribute("aria-disabled") === "true")
      );
      const selected = Boolean(
        el.getAttribute && (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-checked") === "true")
      );
      items.push({
        index: items.length,
        text: text.slice(0, 120),
        value: String(val).slice(0, 120),
        selected,
        disabled,
        box: { x: r.left, y: r.top, width: r.width, height: r.height },
      });
    }
    return items;
  };

  // 1. Check explicitly linked aria-controls / aria-owns containers first.
  for (const id of controlsIds || []) {
    const target = document.getElementById(id);
    if (target && isVisible(target)) {
      const found = collectFrom(target);
      if (found.length > 0) return { scope: "controls", containerId: id, options: found };
    }
  }

  // 2. Check visible ARIA listbox / menu popups anywhere in the document.
  const popups = Array.from(document.querySelectorAll('[role="listbox"], [role="menu"]')).filter(isVisible);
  for (const popup of popups.reverse()) {
    const found = collectFrom(popup);
    if (found.length > 0) return { scope: "popup", containerId: popup.id || "", options: found };
  }

  // 3. Fallback: any visible standalone [role="option"] elements in the DOM.
  const direct = Array.from(document.querySelectorAll('[role="option"]')).filter(isVisible);
  if (direct.length > 0) {
    const items = direct.map((el, index) => {
      const r = el.getBoundingClientRect();
      const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      const val = (el.getAttribute && (el.getAttribute("data-value") || el.getAttribute("value"))) || text;
      return {
        index,
        text: text.slice(0, 120),
        value: String(val).slice(0, 120),
        selected: Boolean(el.getAttribute && el.getAttribute("aria-selected") === "true"),
        disabled: Boolean(el.disabled || (el.getAttribute && el.getAttribute("aria-disabled") === "true")),
        box: { x: r.left, y: r.top, width: r.width, height: r.height },
      };
    }).filter((o) => o.text.length > 0);
    if (items.length > 0) return { scope: "document", containerId: "", options: items };
  }

  // 4. Fallback: visible floating dropdown UL/LI near the trigger element.
  const triggerRect = this.getBoundingClientRect ? this.getBoundingClientRect() : null;
  if (triggerRect) {
    const uls = Array.from(document.querySelectorAll("ul, [data-radix-popper-content-wrapper], [data-floating-ui-portal]")).filter(isVisible);
    let bestItems = [];
    let bestDist = Infinity;
    for (const ul of uls) {
      const ur = ul.getBoundingClientRect();
      const dist = Math.hypot(ur.left - triggerRect.left, ur.top - triggerRect.bottom);
      if (dist > 360) continue;
      const found = collectFrom(ul);
      if (found.length > 0 && dist < bestDist) {
        bestDist = dist;
        bestItems = found;
      }
    }
    if (bestItems.length > 0) return { scope: "nearby", containerId: "", options: bestItems };
  }

  return { scope: "none", containerId: "", options: [] };
}`;

const SCROLL_CUSTOM_OPTION_FN = `function (controlsIds, scope, containerId, targetText) {
  const isVisible = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const s = getComputedStyle(node);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) return false;
    const r = node.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  let root = document;
  if (scope === "controls" && containerId) {
    root = document.getElementById(containerId) || document;
  } else if (scope === "popup") {
    const popups = Array.from(document.querySelectorAll('[role="listbox"], [role="menu"]')).filter(isVisible);
    root = popups[popups.length - 1] || document;
  }
  const candidates = root.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], li, button');
  const needle = targetText.trim().toLowerCase();
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    if (el.querySelector && el.querySelector('[role="option"], [role="menuitem"]')) continue;
    const txt = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase();
    if (txt === needle) {
      if (el.scrollIntoView) {
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0
        ? { x: r.left, y: r.top, width: r.width, height: r.height }
        : null;
    }
  }
  return null;
}`;

async function releaseObject(cdp: PipeConnection, sessionId: string, objectId?: string): Promise<void> {
  if (!objectId) return;
  await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch(() => {});
}

/**
 * Selects an option matching `optionQuery` on either a native `<select>` or a
 * custom ARIA/React dropdown (`combobox`, `listbox`, `menu`, popover button).
 *
 * - Native `<select>`: sets value via the native `HTMLSelectElement` setter and
 *   dispatches real bubbling `input` + `change` events (React/Vue compatible).
 * - Custom dropdown: clicks the trigger via `moveAndClick`, scans visible
 *   options (`[role="option"]`, `[role="menuitem"]`, `li`), matches
 *   case-insensitively, and clicks the matching option.
 */
export async function selectOption(
  cdp: PipeConnection,
  sessionId: string,
  backendNodeId: number,
  optionQuery: string,
  pointer: Point,
  opts: SelectOptionOptions = {},
): Promise<SelectOptionResult> {
  const pace = opts.pace ?? "natural";
  const openTimeoutMs = opts.openTimeoutMs ?? 700;
  let currentPointer = pointer;

  const resolved = await cdp.send<{ object?: { objectId?: string } }>(
    "DOM.resolveNode",
    { backendNodeId },
    sessionId,
  );
  const objectId = resolved.object?.objectId;
  if (!objectId) {
    throw new Error(`selectOption: could not resolve backendNodeId ${backendNodeId}`);
  }

  try {
    const inspectRes = await cdp.send<{ result?: { value?: MenuShape } }>(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: INSPECT_MENU_FN,
        returnByValue: true,
      },
      sessionId,
    );
    const shape = inspectRes.result?.value;
    if (!shape) {
      throw new Error(`selectOption: failed to inspect node ${backendNodeId}`);
    }

    // ─── Native <select> ───────────────────────────────────────────────────
    if (shape.tag === "select") {
      const matched = matchOption(shape.options, optionQuery);
      if ("error" in matched) {
        throw new Error(`selectOption: ${matched.error}`);
      }
      if (matched.option.disabled) {
        throw new Error(`selectOption: option ${JSON.stringify(matched.option.text)} is disabled.`);
      }

      const setRes = await cdp.send<{ result?: { value?: { ok: boolean; error?: string } } }>(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: SET_NATIVE_SELECT_FN,
          arguments: [{ value: matched.option.index }, { value: matched.option.value }],
          returnByValue: true,
        },
        sessionId,
      );
      if (!setRes.result?.value?.ok) {
        throw new Error(`selectOption: ${setRes.result?.value?.error ?? "failed to update <select>"}`);
      }

      return {
        selected: matched.option.text,
        value: matched.option.value,
        kind: "native",
        pointer: currentPointer,
      };
    }

    // ─── Custom ARIA / React dropdown ──────────────────────────────────────
    const boxRes = await cdp.send<{ result?: { value?: Box | null } }>(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: SCROLL_AND_BOX_FN,
        returnByValue: true,
      },
      sessionId,
    );
    const triggerBox = boxRes.result?.value ?? shape.box;
    if (!triggerBox) {
      throw new Error(`selectOption: dropdown element ${backendNodeId} has no visible bounding box.`);
    }

    currentPointer = await moveAndClick(cdp, sessionId, currentPointer, triggerBox, { pace });

    // Poll briefly for the dropdown menu to render/animate open.
    const deadline = Date.now() + openTimeoutMs;
    let scanned: { scope: string; containerId: string; options: MenuOption[] } = {
      scope: "none",
      containerId: "",
      options: [],
    };
    while (Date.now() <= deadline) {
      await sleep(100);
      const scanRes = await cdp.send<{
        result?: { value?: { scope: string; containerId: string; options: MenuOption[] } };
      }>(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: SCAN_CUSTOM_OPTIONS_FN,
          arguments: [{ value: shape.controlsIds }],
          returnByValue: true,
        },
        sessionId,
      );
      if (scanRes.result?.value && scanRes.result.value.options.length > 0) {
        scanned = scanRes.result.value;
        break;
      }
    }

    if (scanned.options.length === 0) {
      throw new Error(
        `selectOption: opened custom dropdown (${shape.tag}${shape.role ? `[role=${shape.role}]` : ""}) but found no visible options.`,
      );
    }

    const matched = matchOption(scanned.options, optionQuery);
    if ("error" in matched) {
      await pressKey(cdp, sessionId, "Escape").catch(() => {});
      throw new Error(`selectOption: ${matched.error}`);
    }
    if (matched.option.disabled) {
      await pressKey(cdp, sessionId, "Escape").catch(() => {});
      throw new Error(`selectOption: option ${JSON.stringify(matched.option.text)} is disabled.`);
    }

    // Refresh option box (scrolling inside long virtual/scrollable lists if needed).
    const optBoxRes = await cdp.send<{ result?: { value?: Box | null } }>(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: SCROLL_CUSTOM_OPTION_FN,
        arguments: [
          { value: shape.controlsIds },
          { value: scanned.scope },
          { value: scanned.containerId },
          { value: matched.option.text },
        ],
        returnByValue: true,
      },
      sessionId,
    );
    const optionBox = optBoxRes.result?.value ?? matched.option.box;
    if (!optionBox) {
      await pressKey(cdp, sessionId, "Escape").catch(() => {});
      throw new Error(`selectOption: matched option ${JSON.stringify(matched.option.text)} is not visible.`);
    }

    currentPointer = await moveAndClick(cdp, sessionId, currentPointer, optionBox, { pace });

    return {
      selected: matched.option.text,
      value: matched.option.value,
      kind: "custom",
      pointer: currentPointer,
    };
  } finally {
    await releaseObject(cdp, sessionId, objectId);
  }
}
