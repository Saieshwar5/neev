/**
 * Structured form reader for dialogs, active forms, and page-level fields.
 *
 * Adapted from ocean-v1: reads every field with its human label, type, name,
 * current value, required flag, options/choices, validation error, and links
 * each field/button to its matching `eN` ref in `SnapshotMemory`.
 */
import { adoptRef } from "./snapshot.ts";
import type {
  CdpClient,
  FormButton,
  FormChoice,
  FormField,
  FormSummary,
  SnapshotMemory,
} from "./types.ts";

export const MAX_FORM_FIELDS = 60;

interface RawFormChoice {
  label: string;
  value?: string;
  checked: boolean;
  elIndex: number;
}

interface RawFormField {
  label: string;
  name: string;
  type: string;
  value: string;
  required: boolean;
  checked?: boolean;
  disabled?: boolean;
  options?: string[];
  choices?: RawFormChoice[];
  error?: string;
  elIndex?: number;
}

interface RawFormButton {
  name: string;
  disabled: boolean;
  elIndex: number;
}

interface RawFormPayload {
  scope: "dialog" | "form" | "page";
  title: string;
  step: string;
  fields: RawFormField[];
  buttons: RawFormButton[];
  more: number;
  elCount: number;
}

const UNCHOSEN_RE = /^(select|choose|pick|please|--|—|-)\b|^\s*$|^select an option$/i;

const FORM_READER_SCRIPT = String.raw`(() => {
  const MAX = ${MAX_FORM_FIELDS};
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const strip = (s) => clean(
    clean(s)
      .replace(/\s*\*+\s*$/, "")
      .replace(/\s*\(?\s*required\s*\)?\s*$/i, "")
      .replace(/\s*\*+\s*$/, "")
  );
  const seen = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
  };
  const textOf = (el) => clean(el ? (el.innerText || el.textContent) : "");
  const byIds = (ids) => clean(
    (ids || "").split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(textOf).join(" ")
  );
  const labelWords = (label) => {
    const c = label.cloneNode(true);
    c.querySelectorAll("input, select, textarea, option, button").forEach((x) => x.remove());
    return clean(c.textContent);
  };
  const before = (el) => {
    let at = el;
    for (let up = 0; up < 4 && at && at !== document.body; up++, at = at.parentElement) {
      for (let s = at.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.matches("input, select, textarea, button")) break;
        const t = textOf(s);
        if (t && t.length <= 200) return t;
        if (t) break;
      }
    }
    return "";
  };
  const labelOf = (el) => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = byIds(lb); if (t) return t; }
    const al = el.getAttribute("aria-label");
    if (al && clean(al)) return clean(al);
    if (el.labels && el.labels.length) {
      const t = clean([...el.labels].map(labelWords).join(" "));
      if (t) return t;
    }
    const wrap = el.closest("label");
    if (wrap) { const t = labelWords(wrap); if (t) return t; }
    for (const a of ["placeholder", "data-placeholder", "title"]) {
      const v = el.getAttribute(a);
      if (v && clean(v)) return clean(v);
    }
    return before(el) || clean(el.getAttribute("name") || "");
  };
  const groupLabel = (first, group) => {
    const box = first.closest("fieldset, [role=radiogroup], [role=group]");
    if (box) {
      const legend = box.tagName === "FIELDSET" ? box.querySelector("legend") : null;
      if (legend) { const t = labelWords(legend); if (t) return t; }
      const lb = box.getAttribute("aria-labelledby");
      if (lb) { const t = byIds(lb); if (t) return t; }
      const al = box.getAttribute("aria-label");
      if (al && clean(al)) return clean(al);
      const t = before(box);
      if (t) return t;
    }
    return before(group[0].closest("label") || group[0]) || clean(first.getAttribute("name") || "");
  };
  const errorNear = (el) => {
    const ids = [
      el.getAttribute("aria-errormessage"),
      el.getAttribute("aria-invalid") === "true" ? el.getAttribute("aria-describedby") : "",
    ].filter(Boolean).join(" ");
    const said = byIds(ids);
    if (said) return said.slice(0, 200);
    let at = el.parentElement;
    for (let up = 0; up < 3 && at && at !== document.body; up++, at = at.parentElement) {
      const bad = [...at.querySelectorAll("[role=alert], [class*=error i], [class*=invalid i], [aria-live=assertive]")]
        .find((x) => x !== el && !x.contains(el) && seen(x) && textOf(x) && textOf(x).length <= 200);
      if (bad) return textOf(bad);
    }
    return "";
  };
  const requiredOf = (el, label) =>
    el.required === true ||
    el.getAttribute("aria-required") === "true" ||
    /\*\s*$/.test(label) ||
    /\brequired\b/i.test(label);

  const queryAllDeep = (root, selector) => {
    const out = [];
    const visit = (node) => {
      if (!node || !node.querySelectorAll) return;
      for (const el of node.querySelectorAll(selector)) out.push(el);
      for (const el of node.querySelectorAll("*")) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(root);
    return out;
  };

  const dialogs = queryAllDeep(document, "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]").filter(seen);
  const focusIn = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const countIn = (root) =>
    queryAllDeep(root, "input:not([type=hidden]), select, textarea, [contenteditable]:not([contenteditable=false]), [role=combobox], [role=radio], [role=checkbox], [role=textbox]").length;

  let scope = null;
  let kind = "page";
  if (dialogs.length) {
    scope = dialogs.find((d) => focusIn && d.contains(focusIn)) || dialogs[dialogs.length - 1];
    while (true) {
      const inner = dialogs.find((d) => d !== scope && scope.contains(d));
      if (!inner) break;
      scope = inner;
    }
    kind = "dialog";
  } else {
    const forms = queryAllDeep(document, "form").filter(seen);
    scope = (focusIn && focusIn.closest("form")) || forms.sort((a, b) => countIn(b) - countIn(a))[0] || null;
    if (scope && countIn(scope)) kind = "form";
    else { scope = document.body; kind = "page"; }
  }

  const heading = scope ? scope.querySelector("h1, h2, h3, [role=heading]") : null;
  const title = scope
    ? strip(byIds(scope.getAttribute("aria-labelledby")) || scope.getAttribute("aria-label") || textOf(heading) || (kind === "page" ? document.title : "")).slice(0, 120)
    : "";

  let step = "";
  const bar = scope ? scope.querySelector("[role=progressbar], progress") : null;
  if (bar) {
    const now = bar.getAttribute("aria-valuenow") || bar.getAttribute("value");
    const max = bar.getAttribute("aria-valuemax") || bar.getAttribute("max");
    step = clean(bar.getAttribute("aria-valuetext") || bar.getAttribute("aria-label") || (now ? now + (max && max !== "100" ? " of " + max : "%") : ""));
  }
  if (!step && scope) {
    const words = textOf(scope);
    const m =
      /\b(step|page|question|section)\s+(\d+)\s*(?:of|\/)\s*(\d+)/i.exec(words) ||
      /\b(\d+)\s*(?:of|\/)\s*(\d+)\s+(steps?|pages?|questions?|sections?)\b/i.exec(words);
    if (m) step = clean(m[0]);
  }

  const found = [];
  const keep = (el) => { found.push(el); return found.length - 1; };
  const clickableTarget = (input) =>
    (input.getClientRects().length === 0 || getComputedStyle(input).visibility === "hidden")
      ? ((input.labels && input.labels[0]) || input.closest("label") || input)
      : input;

  const fields = [];
  const done = new Set();
  let more = 0;
  const all = scope
    ? queryAllDeep(scope, "input, select, textarea, [contenteditable]:not([contenteditable=false]), [role=combobox], [role=textbox], [role=radio], [role=checkbox], [role=switch]")
    : [];

  for (const el of all) {
    if (done.has(el)) continue;
    done.add(el);
    const tag = el.tagName;
    const inputType = (el.getAttribute("type") || "").toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (tag === "INPUT" && ["hidden", "submit", "button", "reset", "image"].includes(inputType)) continue;
    if (el.parentElement && el.parentElement.closest("[contenteditable]:not([contenteditable=false])") && el.isContentEditable) continue;

    const isRadio = (tag === "INPUT" && inputType === "radio") || role === "radio";
    const isCheck = (tag === "INPUT" && inputType === "checkbox") || role === "checkbox" || role === "switch";
    const target = isRadio || isCheck ? clickableTarget(el) : el;
    if (!seen(target) && !(tag === "INPUT" && inputType === "file")) continue;
    if (fields.length >= MAX) { more++; continue; }

    const fieldName = clean(el.getAttribute("name") || el.getAttribute("id") || "");

    if (isRadio) {
      const box = el.closest("[role=radiogroup], fieldset");
      const rName = el.getAttribute("name");
      const group = all.filter((x) =>
        ((x.tagName === "INPUT" && (x.getAttribute("type") || "").toLowerCase() === "radio") || x.getAttribute("role") === "radio") &&
        (rName ? x.getAttribute("name") === rName : box ? box.contains(x) : x === el)
      );
      group.forEach((x) => done.add(x));
      const raw = groupLabel(el, group);
      const choices = group.map((x) => ({
        label: strip(labelOf(x)) || clean(x.value),
        value: clean(x.value || ""),
        checked: x.checked === true || x.getAttribute("aria-checked") === "true",
        elIndex: keep(clickableTarget(x)),
      }));
      fields.push({
        label: strip(raw),
        name: fieldName,
        type: "radio",
        required: group.some((x) => requiredOf(x, raw)) || Boolean(box && box.getAttribute("aria-required") === "true"),
        value: (choices.find((c) => c.checked) || { label: "" }).label,
        choices,
        error: errorNear(box || el) || undefined,
        disabled: group.every((x) => x.disabled) || undefined,
      });
      continue;
    }

    const raw = labelOf(el);
    const base = {
      label: strip(raw),
      name: fieldName,
      required: requiredOf(el, raw),
      error: errorNear(el) || undefined,
      disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true" || undefined,
    };

    if (isCheck) {
      const on = el.checked === true || el.getAttribute("aria-checked") === "true";
      fields.push({ ...base, type: role === "switch" ? "switch" : "checkbox", value: on ? "checked" : "", checked: on, elIndex: keep(target) });
    } else if (tag === "SELECT") {
      const opts = [...el.options].map((o) => clean(o.textContent));
      const chosen = el.multiple
        ? [...el.selectedOptions].map((o) => clean(o.textContent)).join(", ")
        : clean(el.selectedOptions[0] ? el.selectedOptions[0].textContent : "");
      fields.push({ ...base, type: "select", value: chosen, options: opts.slice(0, 40), elIndex: keep(el) });
    } else if (tag === "INPUT" && inputType === "file") {
      const names = el.files ? [...el.files].map((x) => x.name).join(", ") : "";
      fields.push({ ...base, type: "file", value: names, elIndex: keep(el) });
    } else if (role === "combobox" && tag !== "INPUT" && tag !== "TEXTAREA") {
      fields.push({ ...base, type: "dropdown", value: clean(el.getAttribute("aria-valuetext") || textOf(el)).slice(0, 120), elIndex: keep(el) });
    } else {
      const auto = role === "combobox" || el.hasAttribute("list") || (el.getAttribute("aria-autocomplete") || "none") !== "none";
      const isPassword = tag === "INPUT" && inputType === "password";
      const val = isPassword ? (el.value ? "(hidden)" : "") : el.isContentEditable ? textOf(el) : clean(el.value);
      const t = isPassword ? "password" : auto ? "combobox" : tag === "TEXTAREA" ? "textarea" : (inputType || "text");
      fields.push({ ...base, type: t, value: val.slice(0, 200), elIndex: keep(el) });
    }
  }

  const buttons = (scope ? queryAllDeep(scope, "button, [role=button], input[type=submit], input[type=button]") : [])
    .filter((b) => seen(b) && !b.closest("[role=combobox], [role=listbox]"))
    .map((b) => ({ b, name: clean(b.innerText || b.getAttribute("aria-label") || b.value || b.getAttribute("title") || "") }))
    .filter((x) => x.name)
    .slice(-10)
    .map((x) => ({
      name: x.name.slice(0, 80),
      disabled: x.b.disabled === true || x.b.getAttribute("aria-disabled") === "true",
      elIndex: keep(x.b),
    }));

  globalThis.__neevFormEls = found;
  return { scope: kind, title, step, fields, buttons, more, elCount: found.length };
})()`;

async function resolveFormRefs(
  cdp: CdpClient,
  sessionId: string,
  memory: SnapshotMemory | undefined,
  count: number,
  metaByIndex: Map<number, { role: string; name: string }>,
): Promise<Map<number, string>> {
  const refByIndex = new Map<number, string>();
  if (count <= 0) return refByIndex;

  try {
    const arrRes = await cdp.send<{ result?: { objectId?: string } }>(
      "Runtime.evaluate",
      { expression: "globalThis.__neevFormEls", returnByValue: false },
      sessionId,
    );
    const objectId = arrRes.result?.objectId;
    if (!objectId) return refByIndex;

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
            const backendNodeId = desc.node?.backendNodeId;
            if (backendNodeId === undefined || !memory) return;
            const meta = metaByIndex.get(idx) ?? { role: "textbox", name: "" };
            const target = adoptRef(memory, {
              backendNodeId,
              sessionId,
              role: meta.role,
              name: meta.name,
            });
            refByIndex.set(idx, target.ref);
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
        { expression: "delete globalThis.__neevFormEls", returnByValue: true },
        sessionId,
      )
      .catch(() => {});
  }

  return refByIndex;
}

export function isFieldUnanswered(f: FormField): boolean {
  if (f.type === "checkbox" || f.type === "switch") return !f.checked;
  if (f.type === "select" || f.type === "dropdown") return UNCHOSEN_RE.test(f.value);
  return !f.value.trim();
}

/** Format a `FormSummary` into compact agent-readable text. */
export function formatFormSummary(r: Omit<FormSummary, "text">): string {
  const q = (s: string) => JSON.stringify(s);
  const where =
    r.scope === "dialog" ? "dialog" : r.scope === "form" ? "form" : "page";
  const lines = [
    `form${r.title ? ` ${q(r.title)}` : ""} (${where}${r.step ? ` · ${r.step}` : ""})`,
  ];

  if (!r.fields.length) {
    lines.push("  (no visible form fields)");
  }

  for (const f of r.fields) {
    const flags = [f.required ? "required" : "", f.disabled ? "disabled" : ""]
      .filter(Boolean)
      .join(" ");
    const refPart = f.ref ? `[${f.ref}] ` : "";
    const namePart = f.name && f.name !== f.label ? ` name=${q(f.name)}` : "";
    const head = `  ${refPart}${f.type} ${q(f.label || "(no label)")}${namePart}${flags ? ` ${flags}` : ""}`;

    if (f.type === "radio" && f.choices) {
      const choices = f.choices
        .map((c) => `${c.ref ? `[${c.ref}] ` : ""}${q(c.label)}${c.checked ? " (chosen)" : ""}`)
        .join(" · ");
      lines.push(`${head} — ${choices}`);
    } else if (f.type === "select") {
      const opts = (f.options ?? []).map(q).join(", ");
      lines.push(`${head} chosen=${q(f.value)}${opts ? ` — options: ${opts}` : ""}`);
    } else if (f.type === "checkbox" || f.type === "switch") {
      lines.push(`${head} ${f.checked ? "checked" : "unchecked"}`);
    } else if (f.type === "file") {
      lines.push(`${head}${f.value ? ` file=${q(f.value)}` : " (no file attached)"}`);
    } else {
      lines.push(`${head}${f.value ? ` value=${q(f.value)}` : ""}`);
    }

    if (f.error) lines.push(`    ! ${q(f.error)}`);
  }

  if (r.more > 0) lines.push(`  … and ${r.more} more field(s)`);

  if (r.buttons.length) {
    lines.push(
      `buttons: ${r.buttons
        .map((b) => `${b.ref ? `[${b.ref}] ` : ""}${q(b.name)}${b.disabled ? " (disabled)" : ""}`)
        .join(" · ")}`,
    );
  }

  const unanswered = r.fields.filter((f) => f.required && isFieldUnanswered(f) && f.type !== "file");
  if (unanswered.length) {
    lines.push(`required unanswered: ${unanswered.map((f) => q(f.label || f.name)).join(", ")}`);
  }

  return lines.join("\n");
}

/**
 * Read structured form fields from the active dialog, focused/largest form, or
 * page, matching every field and button to its `eN` ref when `memory` is passed.
 */
export async function readFormFields(
  cdp: CdpClient,
  sessionId: string,
  memory?: SnapshotMemory,
): Promise<FormSummary> {
  const res = await cdp.send<{ result?: { value?: RawFormPayload } }>(
    "Runtime.evaluate",
    { expression: FORM_READER_SCRIPT, returnByValue: true },
    sessionId,
  );

  const raw = res.result?.value;
  if (!raw) {
    const empty = { scope: "page" as const, title: "", step: "", fields: [], buttons: [], more: 0 };
    return { ...empty, text: formatFormSummary(empty) };
  }

  const metaByIndex = new Map<number, { role: string; name: string }>();
  for (const f of raw.fields) {
    if (f.elIndex !== undefined) {
      metaByIndex.set(f.elIndex, { role: f.type, name: f.label || f.name });
    }
    for (const c of f.choices ?? []) {
      metaByIndex.set(c.elIndex, { role: "radio", name: c.label });
    }
  }
  for (const b of raw.buttons) {
    metaByIndex.set(b.elIndex, { role: "button", name: b.name });
  }

  const refByIndex = await resolveFormRefs(cdp, sessionId, memory, raw.elCount, metaByIndex);

  const fields: FormField[] = raw.fields.map((f) => {
    const choices: FormChoice[] | undefined = f.choices?.map((c) => ({
      label: c.label,
      ...(c.value ? { value: c.value } : {}),
      checked: c.checked,
      ...(refByIndex.get(c.elIndex) ? { ref: refByIndex.get(c.elIndex) } : {}),
    }));
    const ref = f.elIndex !== undefined ? refByIndex.get(f.elIndex) : undefined;
    return {
      label: f.label,
      name: f.name,
      type: f.type,
      value: f.value,
      required: f.required,
      ...(f.checked !== undefined ? { checked: f.checked } : {}),
      ...(f.disabled ? { disabled: true } : {}),
      ...(f.options ? { options: f.options } : {}),
      ...(choices ? { choices } : {}),
      ...(f.error ? { error: f.error } : {}),
      ...(ref ? { ref } : {}),
    };
  });

  const buttons: FormButton[] = raw.buttons.map((b) => ({
    name: b.name,
    disabled: b.disabled,
    ...(refByIndex.get(b.elIndex) ? { ref: refByIndex.get(b.elIndex) } : {}),
  }));

  const summary = {
    scope: raw.scope,
    title: raw.title,
    step: raw.step,
    fields,
    buttons,
    more: raw.more,
  };

  return {
    ...summary,
    text: formatFormSummary(summary),
  };
}
