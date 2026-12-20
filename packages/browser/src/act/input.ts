/**
 * Human-like "Hands" input engine for @neev/browser.
 *
 * Adapted from `ocean-v1`: Fitts's-law travel duration, randomized cubic Bézier
 * pointer paths with subtle overshoot & correction, off-center landing points,
 * digraph-timed keystrokes with accurate US-keyboard virtual key codes, and
 * eased multi-notch wheel scrolling — all delivered via raw CDP `Input.*`.
 */
import type { PipeConnection } from "../pipe.ts";

/** How hurried the hand is. */
export type Pace = "fast" | "natural" | "careful";

export interface PaceRules {
  /** Between one action and the next, on the same site. */
  gapMs: [number, number];
  /** How long the pointer takes to cross the screen, scaled by distance. */
  travel: number;
  /** Between a press and its release. */
  holdMs: [number, number];
  /** After the pointer arrives, before it presses. */
  settleMs: [number, number];
}

export const PACE: Record<Pace, PaceRules> = {
  fast: { gapMs: [0, 0], travel: 0.45, holdMs: [40, 70], settleMs: [20, 60] },
  natural: { gapMs: [300, 900], travel: 1, holdMs: [60, 130], settleMs: [80, 220] },
  careful: { gapMs: [1500, 4000], travel: 1.6, holdMs: [80, 160], settleMs: [200, 500] },
};

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A step of a path: where to be, and how long to wait before the next one. */
export interface Step extends Point {
  after: number;
}

/** Injectable PRNG for deterministic tests; defaults to Math.random. */
export type Random = () => number;

export type ScrollDirection = "up" | "down" | "left" | "right";

export interface ClickOptions {
  pace?: Pace;
  button?: "left" | "right";
  clickCount?: number;
  random?: Random;
}

export interface TypeOptions {
  pace?: Pace;
  clear?: boolean;
  enter?: boolean;
  corrections?: boolean;
  random?: Random;
}

export interface KeyOptions {
  code?: string;
  vk?: number;
  text?: string;
  modifiers?: number;
  commands?: string[];
  holdMs?: number;
}

const between = (r: Random, lo: number, hi: number): number => lo + r() * (hi - lo);
const pick = (r: Random, [lo, hi]: [number, number]): number => between(r, lo, hi);
const sleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fitts's-law duration for a pointer move of `distance` to a target of `targetSize`.
 *
 * Short hops land around ~120ms, screen-crossing moves around ~500ms, scaled by
 * pace and jittered so no two identical moves take the exact same time.
 */
export function travelMs(
  distance: number,
  targetSize: number,
  pace: Pace = "natural",
  r: Random = Math.random,
): number {
  const index = Math.log2((2 * Math.max(distance, 1)) / Math.max(targetSize, 8) + 1);
  const base = 90 + 110 * index;
  return Math.round(base * PACE[pace].travel * between(r, 0.85, 1.25));
}

/**
 * Randomized cubic Bézier pointer trajectory between two points, with subtle
 * arm-arc curvature, acceleration/deceleration easing, and occasional overshoot
 * + correction on longer moves.
 */
export function curvedPath(
  from: Point,
  to: Point,
  targetSize = 24,
  pace: Pace = "natural",
  r: Random = Math.random,
): Step[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return [{ x: to.x, y: to.y, after: 0 }];

  const ms = travelMs(distance, targetSize, pace, r);
  const steps = Math.max(4, Math.min(40, Math.round(distance / 12) + 4));

  // Leave the straight line by 5–20% of distance to a random side.
  const side = r() < 0.5 ? 1 : -1;
  const bend = distance * between(r, 0.05, 0.2) * side;
  const nx = -dy / distance;
  const ny = dx / distance;
  const c1: Point = {
    x: from.x + dx * between(r, 0.2, 0.4) + nx * bend,
    y: from.y + dy * between(r, 0.2, 0.4) + ny * bend,
  };
  const c2: Point = {
    x: from.x + dx * between(r, 0.6, 0.8) + nx * bend * between(r, 0.4, 1),
    y: from.y + dy * between(r, 0.6, 0.8) + ny * bend * between(r, 0.4, 1),
  };

  // Far targets occasionally overshoot and pull back like a real hand.
  const overshoots = distance > 220 && r() < 0.35;
  const end: Point = overshoots
    ? {
        x: to.x + (dx / distance) * between(r, 8, 24),
        y: to.y + (dy / distance) * between(r, 8, 24),
      }
    : to;

  const out: Step[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push({
      x: u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * end.x,
      y: u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * end.y,
      // Slower at start and finish: accelerate away, decelerate into target.
      after: Math.max(1, Math.round((ms / steps) * (1 + Math.sin(t * Math.PI) * 0.6))),
    });
  }

  if (overshoots) {
    const back = Math.max(2, Math.round(steps / 6));
    for (let i = 1; i <= back; i++) {
      const t = i / back;
      out.push({
        x: end.x + (to.x - end.x) * t,
        y: end.y + (to.y - end.y) * t,
        after: Math.round(between(r, 12, 26)),
      });
    }
  }
  return out;
}

/**
 * Picks a natural click target inside `box` — inset away from fragile edges,
 * yet never clicking the exact dead-center pixel every time.
 */
export function landingPoint(box: Box, r: Random = Math.random): Point {
  const w = Math.max(0, box.width);
  const h = Math.max(0, box.height);
  if (w <= 2 || h <= 2) {
    return { x: box.x + w / 2, y: box.y + h / 2 };
  }
  const inset = (size: number): number => Math.min(size / 2 - 1, Math.max(2, size * 0.18));
  const ix = inset(w);
  const iy = inset(h);
  let x = box.x + between(r, ix, Math.max(ix, w - ix));
  let y = box.y + between(r, iy, Math.max(iy, h - iy));

  // Nudge off exact mathematical center if a random draw lands squarely on it.
  const cx = box.x + w / 2;
  const cy = box.y + h / 2;
  if (Math.abs(x - cx) < 0.5 && Math.abs(y - cy) < 0.5 && w > 6 && h > 6) {
    const dir = r() < 0.5 ? 1 : -1;
    x = Math.min(box.x + w - ix, Math.max(box.x + ix, cx + dir * Math.min(3, w * 0.08)));
  }
  return { x, y };
}

/** Pause after arriving before pressing down. */
export const settleMs = (pace: Pace = "natural", r: Random = Math.random): number =>
  Math.round(pick(r, PACE[pace].settleMs));

/** How long the mouse button stays held down. */
export const holdMs = (pace: Pace = "natural", r: Random = Math.random): number =>
  Math.round(pick(r, PACE[pace].holdMs));

/** Inter-action pause on the same site. */
export const gapMs = (pace: Pace = "natural", r: Random = Math.random): number =>
  Math.round(pick(r, PACE[pace].gapMs));

/** Minimum human reaction time after a page change before acting. */
export const SINCE_CHANGE_MS = 150;

/**
 * Log-normal (long-tailed) delay: mostly short with occasional longer pauses,
 * avoiding the machine fingerprint of uniform intervals.
 */
export function tailed(lo: number, hi: number, r: Random = Math.random): number {
  const u = Math.max(1e-9, r());
  const v = r();
  const normal = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  const median = lo + (hi - lo) * 0.35;
  const spread = 0.45;
  return Math.max(lo * 0.6, Math.round(median * Math.exp(normal * spread)));
}

/** How long a person pauses to skim `words` on a newly loaded view. */
export function readingMs(words: number, pace: Pace = "natural", r: Random = Math.random): number {
  const scale = pace === "fast" ? 0.4 : pace === "careful" ? 1.5 : 1;
  const cap = pace === "fast" ? 1_200 : 4_000;
  const base = 200 + Math.min(words, 180) * 15;
  return Math.min(cap, Math.round(tailed(base * 0.8, base * 1.4, r) * scale));
}

/**
 * Bursty human pacing per tab: 2–5 quick actions followed by a longer pause.
 */
export class Rhythm {
  private left: number;
  private r: Random;
  private pace: Pace;

  constructor(pace: Pace = "natural", r: Random = Math.random) {
    this.pace = pace;
    this.r = r;
    this.left = this.burst();
  }

  private burst(): number {
    return 2 + Math.floor(this.r() * 4);
  }

  at(pace: Pace): void {
    if (pace !== this.pace) {
      this.pace = pace;
      this.left = this.burst();
    }
  }

  next(): number {
    const [lo, hi] = PACE[this.pace].gapMs;
    if (hi === 0) return 0;
    this.left--;
    if (this.left > 0) {
      return tailed(lo * 0.5, lo + (hi - lo) * 0.35, this.r);
    }
    this.left = this.burst();
    return tailed(lo + (hi - lo) * 0.6, hi * 1.3, this.r);
  }
}

const ROWS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
const LEFT_HAND = new Set("12345qwertasdfgzxcvb");

function keyCoord(ch: string): { row: number; col: number } | null {
  const c = ch.toLowerCase();
  for (const [row, keys] of ROWS.entries()) {
    const col = keys.indexOf(c);
    if (col !== -1) return { row, col };
  }
  return null;
}

/** Hand travel distance between two keys, normalized 0..1 (alternating hands is faster). */
export function reach(a: string, b: string): number {
  const from = keyCoord(a);
  const to = keyCoord(b);
  if (!from || !to) return 0.5;
  const rows = Math.abs(from.row - to.row) / 3;
  const cols = Math.abs(from.col - to.col) / 9;
  const sameHand = LEFT_HAND.has(a.toLowerCase()) === LEFT_HAND.has(b.toLowerCase());
  const distance = Math.min(1, Math.sqrt(rows * rows + cols * cols));
  return sameHand ? distance : distance * 0.55;
}

export interface Keystroke {
  /** Character to type, or `null` for a Backspace correction. */
  key: string | null;
  /** Delay in ms before pressing this key. */
  after: number;
}

/** Per-character typing delays (simple non-digraph variant). */
export function typingDelays(text: string, pace: Pace = "natural", r: Random = Math.random): number[] {
  const scale = pace === "fast" ? 0.35 : pace === "careful" ? 1.6 : 1;
  return [...text].map((ch) => {
    const base = /\s/.test(ch)
      ? between(r, 120, 240)
      : /[.,;:!?/@]/.test(ch)
        ? between(r, 140, 260)
        : between(r, 60, 180);
    return Math.max(8, Math.round(base * scale));
  });
}

/**
 * Digraph-timed keystroke schedule for a phrase, with optional rare typo+backspace
 * corrections (off by default to avoid breaking live-validating forms).
 */
export function keystrokes(
  text: string,
  pace: Pace = "natural",
  opts: { corrections?: boolean; r?: Random } = {},
): Keystroke[] {
  const r = opts.r ?? Math.random;
  const scale = pace === "fast" ? 0.35 : pace === "careful" ? 1.5 : 1;
  const chars = [...text];
  const out: Keystroke[] = [];
  const allDigits = /^[\d\s-]+$/.test(text);
  const mayCorrect = Boolean(opts.corrections) && chars.length >= 12 && !allDigits;

  for (const [i, ch] of chars.entries()) {
    const previous = chars[i - 1] ?? "";
    const boundary = /\s/.test(ch) || /[.,;:!?/@]/.test(ch);
    const travel = previous ? reach(previous, ch) : 0.4;
    const base = boundary ? 130 + travel * 140 : 55 + travel * 150;
    const delay = Math.max(8, Math.round(tailed(base * 0.8, base * 1.6, r) * scale));

    if (mayCorrect && i > 3 && i < chars.length - 3 && r() < 0.02) {
      const row = ROWS[1] ?? "qwertyuiop";
      const wrong = row[Math.floor(r() * row.length)] ?? "e";
      out.push({ key: wrong, after: delay });
      out.push({ key: null, after: Math.round(tailed(180, 520, r) * scale) });
      out.push({ key: ch, after: Math.round(tailed(90, 220, r) * scale) });
      continue;
    }
    out.push({ key: ch, after: delay });
  }

  const last = out.at(-1);
  if (last && chars.length > 6) {
    last.after += Math.round(tailed(150, 700, r) * scale);
  }
  return out;
}

/**
 * Eased multi-notch wheel deltas for `distance` px (signed).
 */
export function wheelSteps(distance: number, pace: Pace = "natural", r: Random = Math.random): Step[] {
  if (distance === 0) return [];
  const notch = pace === "fast" ? 240 : pace === "careful" ? 90 : 140;
  const steps = Math.max(1, Math.min(24, Math.round(Math.abs(distance) / notch)));
  const sign = distance < 0 ? -1 : 1;
  const out: Step[] = [];
  let sent = 0;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const want = Math.round(Math.abs(distance) * (1 - Math.pow(1 - t, 2)));
    const delta = want - sent;
    sent = want;
    out.push({
      x: sign * delta,
      y: sign * delta,
      after: Math.round(between(r, 28, 70) * (pace === "careful" ? 2.2 : pace === "fast" ? 0.5 : 1)),
    });
  }

  const last = out.at(-1);
  if (last) {
    last.after += Math.round(between(r, 120, 400) * (pace === "careful" ? 2.5 : 1));
  }
  return out;
}

const OEM: Record<string, [number, string, boolean]> = {
  ";": [186, "Semicolon", false],
  ":": [186, "Semicolon", true],
  "=": [187, "Equal", false],
  "+": [187, "Equal", true],
  ",": [188, "Comma", false],
  "<": [188, "Comma", true],
  "-": [189, "Minus", false],
  "_": [189, "Minus", true],
  ".": [190, "Period", false],
  ">": [190, "Period", true],
  "/": [191, "Slash", false],
  "?": [191, "Slash", true],
  "`": [192, "Backquote", false],
  "~": [192, "Backquote", true],
  "[": [219, "BracketLeft", false],
  "{": [219, "BracketLeft", true],
  "\\": [220, "Backslash", false],
  "|": [220, "Backslash", true],
  "]": [221, "BracketRight", false],
  "}": [221, "BracketRight", true],
  "'": [222, "Quote", false],
  '"': [222, "Quote", true],
  " ": [32, "Space", false],
};

const SHIFTED_DIGITS = ")!@#$%^&*(";

const NAMED_KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  Home: { key: "Home", code: "Home", vk: 36 },
  End: { key: "End", code: "End", vk: 35 },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
};

/**
 * Maps a single character to its accurate US-keyboard `key`, `code`,
 * `windowsVirtualKeyCode`, `text`, and `shift` flag.
 *
 * Avoids the classic charCode bug where `.` (46) fires Delete or `'` (39)
 * fires ArrowRight in rich text editors.
 */
export function keyFor(ch: string): { key: string; code: string; vk: number; text: string; shift: boolean } {
  if (/^[a-z]$/i.test(ch)) {
    const upper = ch.toUpperCase();
    return {
      key: ch,
      code: `Key${upper}`,
      vk: upper.charCodeAt(0),
      text: ch,
      shift: ch === upper && ch !== ch.toLowerCase(),
    };
  }
  if (/^\d$/.test(ch)) {
    return { key: ch, code: `Digit${ch}`, vk: ch.charCodeAt(0), text: ch, shift: false };
  }
  const digit = SHIFTED_DIGITS.indexOf(ch);
  if (digit >= 0) {
    return { key: ch, code: `Digit${digit}`, vk: 48 + digit, text: ch, shift: true };
  }
  const oem = OEM[ch];
  if (oem) {
    return { key: ch, code: oem[1], vk: oem[0], text: ch, shift: oem[2] };
  }
  return { key: ch, code: "", vk: 0, text: ch, shift: false };
}

/**
 * Dispatches a single named or character key press (`keyDown` + `keyUp`) via CDP.
 */
export async function pressKey(
  cdp: PipeConnection,
  sessionId: string,
  key: string,
  opts: KeyOptions = {},
): Promise<void> {
  const named = NAMED_KEYS[key];
  const resolvedKey = named?.key ?? key;
  const code = opts.code ?? named?.code ?? "";
  const vk = opts.vk ?? named?.vk ?? 0;
  const text = opts.text ?? named?.text;
  const modifiers = opts.modifiers ?? 0;

  await cdp.send(
    "Input.dispatchKeyEvent",
    {
      type: text !== undefined ? "keyDown" : "rawKeyDown",
      key: resolvedKey,
      ...(code ? { code } : {}),
      ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
      ...(text !== undefined ? { text, unmodifiedText: text } : {}),
      ...(modifiers ? { modifiers } : {}),
      ...(opts.commands?.length ? { commands: opts.commands } : {}),
    },
    sessionId,
  );

  if (opts.holdMs && opts.holdMs > 0) {
    await sleep(opts.holdMs);
  }

  await cdp.send(
    "Input.dispatchKeyEvent",
    {
      type: "keyUp",
      key: resolvedKey,
      ...(code ? { code } : {}),
      ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
      ...(modifiers ? { modifiers } : {}),
    },
    sessionId,
  );
}

/**
 * Moves the pointer along a human-like Bézier curve from `from` to a natural
 * off-center point inside `box`, settles briefly, and clicks via real CDP
 * mouse events. Returns the final pointer coordinates.
 */
export async function moveAndClick(
  cdp: PipeConnection,
  sessionId: string,
  from: Point,
  box: Box,
  opts: ClickOptions = {},
): Promise<Point> {
  const pace = opts.pace ?? "natural";
  const button = opts.button ?? "left";
  const clickCount = Math.max(1, opts.clickCount ?? 1);
  const r = opts.random ?? Math.random;

  const target = landingPoint(box, r);
  const targetSize = Math.max(8, Math.min(box.width || 24, box.height || 24));
  const steps = curvedPath(from, target, targetSize, pace, r);

  for (const step of steps) {
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseMoved",
        x: Math.round(step.x * 10) / 10,
        y: Math.round(step.y * 10) / 10,
      },
      sessionId,
    );
    await sleep(step.after);
  }

  await sleep(settleMs(pace, r));

  const buttonsMask = button === "right" ? 2 : 1;
  const x = Math.round(target.x * 10) / 10;
  const y = Math.round(target.y * 10) / 10;

  for (let c = 1; c <= clickCount; c++) {
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mousePressed",
        x,
        y,
        button,
        buttons: buttonsMask,
        clickCount: c,
      },
      sessionId,
    );
    await sleep(holdMs(pace, r));
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseReleased",
        x,
        y,
        button,
        buttons: 0,
        clickCount: c,
      },
      sessionId,
    );
    if (c < clickCount) {
      await sleep(Math.round(between(r, 35, 85)));
    }
  }

  return target;
}

/**
 * Types text into the currently focused control with natural digraph-timed
 * keystrokes. Safely handles React/Vue controlled inputs (including `clear: true`
 * via real select-all + Backspace) and Unicode characters (via `Input.insertText`).
 */
export async function typeHuman(
  cdp: PipeConnection,
  sessionId: string,
  text: string,
  opts: TypeOptions = {},
): Promise<void> {
  const pace = opts.pace ?? "natural";
  const r = opts.random ?? Math.random;

  if (opts.clear) {
    // Select all using real OS modifier (Meta=4 on macOS, Ctrl=2 on Linux/Windows)
    // plus Chromium's `selectAll` editing command so controlled inputs & contenteditables
    // always select cleanly before Backspace.
    const selectAllModifier = process.platform === "darwin" ? 4 : 2;
    await pressKey(cdp, sessionId, "a", {
      code: "KeyA",
      vk: 65,
      modifiers: selectAllModifier,
      commands: ["selectAll"],
      holdMs: Math.round(between(r, 15, 35)),
    });
    await sleep(Math.round(between(r, 25, 65)));
    await pressKey(cdp, sessionId, "Backspace", {
      holdMs: Math.round(between(r, 15, 35)),
    });
    await sleep(Math.round(between(r, 30, 80)));
  }

  const schedule = keystrokes(text, pace, { corrections: opts.corrections, r });
  const keyHoldRange: [number, number] = pace === "fast" ? [6, 16] : pace === "careful" ? [25, 55] : [12, 32];

  for (const ks of schedule) {
    await sleep(ks.after);

    if (ks.key === null) {
      await pressKey(cdp, sessionId, "Backspace", { holdMs: Math.round(pick(r, keyHoldRange)) });
      continue;
    }

    if (ks.key === "\n" || ks.key === "\r") {
      await pressKey(cdp, sessionId, "Enter", { holdMs: Math.round(pick(r, keyHoldRange)) });
      continue;
    }

    if (ks.key === "\t") {
      await pressKey(cdp, sessionId, "Tab", { holdMs: Math.round(pick(r, keyHoldRange)) });
      continue;
    }

    const mapped = keyFor(ks.key);
    if (mapped.vk > 0) {
      const modifiers = mapped.shift ? 8 : 0;
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyDown",
          key: mapped.key,
          code: mapped.code,
          windowsVirtualKeyCode: mapped.vk,
          nativeVirtualKeyCode: mapped.vk,
          text: mapped.text,
          unmodifiedText: mapped.text,
          ...(modifiers ? { modifiers } : {}),
        },
        sessionId,
      );
      await sleep(Math.round(pick(r, keyHoldRange)));
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyUp",
          key: mapped.key,
          code: mapped.code,
          windowsVirtualKeyCode: mapped.vk,
          nativeVirtualKeyCode: mapped.vk,
          ...(modifiers ? { modifiers } : {}),
        },
        sessionId,
      );
    } else {
      // Non-ASCII / Unicode (emoji, accented chars, CJK): insertText dispatches
      // proper beforeinput/input events in Chromium.
      await cdp.send("Input.insertText", { text: ks.key }, sessionId);
    }
  }

  if (opts.enter) {
    const preEnterScale = pace === "fast" ? 0.35 : pace === "careful" ? 1.5 : 1;
    await sleep(Math.round(between(r, 70, 160) * preEnterScale));
    await pressKey(cdp, sessionId, "Enter", { holdMs: Math.round(pick(r, keyHoldRange)) });
  }
}

/**
 * Smoothly scrolls in `direction` by `amountPx` using eased real CDP
 * `mouseWheel` ticks at `atPoint` (defaults to `{ x: 400, y: 300 }`).
 */
export async function scrollSmooth(
  cdp: PipeConnection,
  sessionId: string,
  direction: ScrollDirection,
  amountPx: number,
  atPoint: Point = { x: 400, y: 300 },
  pace: Pace = "natural",
  r: Random = Math.random,
): Promise<void> {
  const absAmount = Math.abs(amountPx);
  if (absAmount < 1) return;

  const signed = direction === "up" || direction === "left" ? -absAmount : absAmount;
  const horizontal = direction === "left" || direction === "right";
  const ticks = wheelSteps(signed, pace, r);

  const x = Math.round(atPoint.x * 10) / 10;
  const y = Math.round(atPoint.y * 10) / 10;

  for (const tick of ticks) {
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseWheel",
        x,
        y,
        deltaX: horizontal ? tick.x : 0,
        deltaY: horizontal ? 0 : tick.y,
      },
      sessionId,
    );
    await sleep(tick.after);
  }
}

/**
 * Smoothly moves the pointer along a Bézier curve to hover over `box` without clicking.
 */
export async function moveHover(
  cdp: PipeConnection,
  sessionId: string,
  from: Point,
  box: Box,
  opts: { pace?: Pace; random?: Random } = {},
): Promise<Point> {
  const pace = opts.pace ?? "natural";
  const r = opts.random ?? Math.random;
  const target = landingPoint(box, r);
  const targetSize = Math.max(8, Math.min(box.width || 24, box.height || 24));
  const steps = curvedPath(from, target, targetSize, pace, r);

  for (const step of steps) {
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseMoved",
        x: Math.round(step.x * 10) / 10,
        y: Math.round(step.y * 10) / 10,
      },
      sessionId,
    );
    await sleep(step.after);
  }
  await sleep(Math.min(120, settleMs(pace, r)));
  return target;
}

const KEY_ALIASES: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
};

/**
 * Dispatches a key or shortcut combo like `"Escape"`, `"Tab"`, `"Cmd+K"`,
 * `"Ctrl+A"`, `"Shift+Tab"`, or `"Alt+ArrowLeft"` via CDP.
 */
export async function pressKeyCombo(
  cdp: PipeConnection,
  sessionId: string,
  combo: string,
  pace: Pace = "natural",
): Promise<string> {
  const parts = combo
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error("press requires a key or combo (e.g. Escape, Enter, Tab, Cmd+K, Ctrl+A).");
  }

  let modifiers = 0; // Alt=1, Ctrl=2, Meta=4, Shift=8
  const rawKey = parts[parts.length - 1]!;
  for (const mod of parts.slice(0, -1)) {
    const lower = mod.toLowerCase();
    if (lower === "alt" || lower === "option") modifiers |= 1;
    else if (lower === "ctrl" || lower === "control") modifiers |= 2;
    else if (lower === "cmd" || lower === "meta" || lower === "super" || lower === "command") {
      modifiers |= process.platform === "darwin" ? 4 : 2;
    } else if (lower === "shift") modifiers |= 8;
  }

  const alias = KEY_ALIASES[rawKey.toLowerCase()];
  const hold = pace === "fast" ? 18 : pace === "careful" ? 50 : 30;
  if (alias && NAMED_KEYS[alias]) {
    await pressKey(cdp, sessionId, alias, { modifiers, holdMs: hold });
    return parts.length > 1 ? `${parts.slice(0, -1).join("+")}+${alias}` : alias;
  }

  if (rawKey.length === 1) {
    const mapped = keyFor(rawKey);
    const effectiveMods = modifiers | (mapped.shift ? 8 : 0);
    const isCtrlOrMeta = (effectiveMods & 2) !== 0 || (effectiveMods & 4) !== 0;
    const commands: string[] = [];
    if (isCtrlOrMeta && rawKey.toLowerCase() === "a") commands.push("selectAll");
    else if (isCtrlOrMeta && rawKey.toLowerCase() === "c") commands.push("copy");
    else if (isCtrlOrMeta && rawKey.toLowerCase() === "v") commands.push("paste");
    else if (isCtrlOrMeta && rawKey.toLowerCase() === "z") commands.push((effectiveMods & 8) ? "redo" : "undo");

    await pressKey(cdp, sessionId, mapped.key, {
      code: mapped.code,
      vk: mapped.vk,
      text: isCtrlOrMeta ? undefined : mapped.text,
      modifiers: effectiveMods,
      commands: commands.length ? commands : undefined,
      holdMs: hold,
    });
    return combo;
  }

  await pressKey(cdp, sessionId, rawKey, { modifiers, holdMs: hold });
  return combo;
}
