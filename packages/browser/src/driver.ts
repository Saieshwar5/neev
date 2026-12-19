/**
 * Unified AI Browser Driver (`neev-browser` CLI + MCP + Right-Wing `WEB`).
 *
 * Orchestrates `read/` (Viewport AXTree + DOMSnapshot stable `eN` refs, `--diff`,
 * OOPIF frames, form/extract/find, Set-of-Marks `--marks`/`--zoom`, NetLog, Challenge)
 * and `act/` (Fitts's-law Bézier hands, React-safe typing, overlay/dismiss,
 * post-action scene/submission guard, menus, dialogs, uploads/downloads) over
 * Neev's shared real Chromium pipe.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { PipeConnection } from "./pipe.ts";
import {
  capturePageSnapshot,
  collectFrames,
  detectChallenge,
  extractPageContent,
  findInMemoryOrPage,
  injectMarksOverlay,
  marksFromMemory,
  parseCoords,
  readFormFields,
  removeMarksOverlay,
  resolveRefBox,
  zoomClip,
  type AttachedFrame,
  type Box,
  type ChallengeSignal,
  type ExtractMode,
  type NetLog,
  type RefTarget,
  type ShotMeta,
  type SnapshotMemory,
} from "./read/index.ts";
import {
  captureScene,
  describeSceneChanges,
  dismissBlockingOverlay,
  formatDialogNotes,
  formatFileSize,
  moveAndClick,
  scrollSmooth,
  selectOption,
  typeHuman,
  uploadFilesToInput,
  type DialogTracker,
  type DownloadTracker,
  type Pace,
  type Point,
  type ScrollDirection,
} from "./act/index.ts";

export interface BrowserCommandRequest {
  verb: string;
  args?: Record<string, unknown>;
  tabId?: string;
  caller?: "agent" | "user";
}

export interface BrowserCommandActionEvent {
  kind: "click" | "type" | "navigate" | "read";
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  label: string;
  tabId: string;
}

export interface BrowserCommandResult {
  ok: boolean;
  verb: string;
  tabId?: string;
  text: string;
  data?: Record<string, unknown>;
  imagePath?: string;
  imageRelPath?: string;
  challenge?: ChallengeSignal;
  error?: string;
}

export interface DriverTabRuntime {
  targetId: string;
  sessionId: string;
  url: string;
  title: string;
  driver: "agent" | "user";
  private: boolean;
  memory: SnapshotMemory;
  pointer: Point;
  netLog: NetLog;
  dialogs: DialogTracker;
  attachedFrames: AttachedFrame[];
  lastShot?: ShotMeta;
}

export interface DriverHost {
  cdp: PipeConnection;
  viewport: { width: number; height: number };
  filesRootDir: string;
  downloads: DownloadTracker;
  listTabs(): { id: string; url: string; title: string; driver: "agent" | "user"; private: boolean; active: boolean }[];
  getTab(tabId?: string): DriverTabRuntime;
  openTab(url: string, opts: { driver: "agent" | "user" }): Promise<DriverTabRuntime>;
  selectTab(tabId: string): Promise<DriverTabRuntime>;
  navigateTab(tabId: string, url: string, caller: "agent" | "user"): Promise<DriverTabRuntime>;
  navBack(tabId: string): Promise<void>;
  navForward(tabId: string): Promise<void>;
  navReload(tabId: string): Promise<void>;
  assertAllowed(tab: DriverTabRuntime, caller: "agent" | "user", action: "read" | "navigate" | "click" | "type"): void;
  setDriver(tabId: string, driver: "agent" | "user"): void;
  emitAction(ev: BrowserCommandActionEvent): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function parsePace(raw: unknown): Pace {
  return raw === "fast" || raw === "careful" ? raw : "natural";
}

async function resolveTarget(
  host: DriverHost,
  tab: DriverTabRuntime,
  rawTarget: string,
): Promise<{ ref?: RefTarget; box: Box; label: string }> {
  const t = rawTarget.trim();
  if (!t) throw new Error("Target is required (e.g. e7, \"Sign In\", or x,y).");

  // 1. Direct coordinates "x,y"
  const xy = parseCoords(t, 2);
  if (xy) {
    return {
      box: { x: xy[0]! - 4, y: xy[1]! - 4, width: 8, height: 8 },
      label: `(${Math.round(xy[0]!)}, ${Math.round(xy[1]!)})`,
    };
  }

  // 2. Stable ref e1, e2, ... (or @e1)
  const cleanRef = t.startsWith("@") ? t.slice(1) : t;
  if (/^e\d+$/i.test(cleanRef)) {
    const key = cleanRef.toLowerCase();
    let refTarget = tab.memory.refs.get(key);
    if (!refTarget) {
      await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
        viewport: host.viewport,
        attachedFrames: tab.attachedFrames,
      });
      refTarget = tab.memory.refs.get(key);
    }
    if (!refTarget) {
      throw new Error(`Element ref "${key}" not found on "${tab.title}". Run \`neev-browser read\` to refresh refs.`);
    }
    const frames = await collectFrames(host.cdp, tab.sessionId, undefined, tab.attachedFrames);
    const box = await resolveRefBox(host.cdp, refTarget, frames);
    if (!box) {
      throw new Error(`Element ${key} (${refTarget.name || refTarget.role}) is no longer visible on screen.`);
    }
    return {
      ref: refTarget,
      box,
      label: refTarget.name ? `${refTarget.name.slice(0, 32)} (${key})` : `${refTarget.role} (${key})`,
    };
  }

  // 3. Semantic query lookup via findInMemoryOrPage
  const found = await findInMemoryOrPage(host.cdp, tab.sessionId, tab.memory, t, { highlight: false });
  const best = found.refMatches[0];
  if (!best) {
    throw new Error(`No interactive element matching "${t}" on "${tab.title}". Run \`neev-browser read\` to see refs.`);
  }
  const refTarget = tab.memory.refs.get(best.ref);
  if (!refTarget) throw new Error(`Matched ref ${best.ref} could not be resolved.`);
  const frames = await collectFrames(host.cdp, tab.sessionId, undefined, tab.attachedFrames);
  const box = await resolveRefBox(host.cdp, refTarget, frames);
  if (!box) throw new Error(`Matched element ${best.ref} ("${best.name}") has no visible layout box.`);
  return {
    ref: refTarget,
    box,
    label: best.name ? `${best.name.slice(0, 32)} (${best.ref})` : `${best.role} (${best.ref})`,
  };
}

function appendNotes(lines: string[], extra: string[]): string {
  return [...lines, ...extra].filter(Boolean).join("\n");
}

export async function executeBrowserCommand(
  host: DriverHost,
  req: BrowserCommandRequest,
): Promise<BrowserCommandResult> {
  const verb = String(req.verb ?? "").trim().toLowerCase();
  const args = req.args ?? {};
  const caller = req.caller ?? "agent";

  if (!verb || verb === "help") {
    return {
      ok: true,
      verb: "help",
      text: "Use: open <url> | read [--full|--diff] | click <eN> | type <eN> <text> [--enter] | select <eN> <opt> | scroll <dir> [--in eN] | form | find <q> | extract [mode] | dismiss | see [--marks] | upload <eN> <file> | downloads | net | tabs",
    };
  }

  // Tab management verbs
  if (verb === "tabs") {
    const tabs = host.listTabs();
    const text = tabs
      .map((t, i) => `${t.active ? "*" : " "} [${i + 1}] ${t.id} | ${t.driver}${t.private ? " 🔒" : ""} | ${t.title} — ${t.url}`)
      .join("\n");
    return { ok: true, verb, text: text || "No open tabs.", data: { tabs } };
  }

  if (verb === "tab") {
    const rawId = String(args.id ?? args.tabId ?? "").trim();
    const tabs = host.listTabs();
    const idx = /^\d+$/.test(rawId) ? Number(rawId) - 1 : -1;
    const match = idx >= 0 ? tabs[idx] : tabs.find((t) => t.id === rawId || t.id.startsWith(rawId));
    if (!match) return { ok: false, verb, text: `Tab not found: ${rawId}`, error: `Tab not found: ${rawId}` };
    const tab = await host.selectTab(match.id);
    return { ok: true, verb, tabId: tab.targetId, text: `Switched to tab ${tab.targetId}: ${tab.title} (${tab.url})` };
  }

  if (verb === "downloads") {
    const list = host.downloads.listDownloads();
    const text =
      list.length === 0
        ? `No downloads yet (directory: ${host.downloads.downloadPath}).`
        : list
            .map((d) => `- [${d.state}] ${d.suggestedFilename} (${formatFileSize(d.receivedBytes || d.totalBytes)}) -> ${d.filePath}`)
            .join("\n");
    return { ok: true, verb, text, data: { downloads: list } };
  }

  if (verb === "wait") {
    const ms = Math.max(50, Math.min(10_000, Number(args.ms ?? 1000)));
    await sleep(ms);
    return { ok: true, verb, text: `Waited ${ms}ms.` };
  }

  if (verb === "open") {
    const url = String(args.url ?? "").trim();
    if (!url) return { ok: false, verb, text: "open requires a URL.", error: "URL required" };
    const wantNew = args.newTab === true;
    let tab: DriverTabRuntime;
    const tabs = host.listTabs();
    if (wantNew || tabs.length === 0) {
      tab = await host.openTab(url, { driver: caller });
    } else {
      const current = host.getTab(req.tabId);
      if (caller === "agent" && current.url === "about:blank" && !current.private) {
        host.setDriver(current.targetId, "agent");
        tab = await host.navigateTab(current.targetId, url, caller);
      } else if (caller === "agent" && (current.driver === "user" || current.private)) {
        // Polite co-working: never hijack a tab the founder is actively driving or marked Private!
        tab = await host.openTab(url, { driver: "agent" });
      } else {
        tab = await host.navigateTab(current.targetId, url, caller);
      }
    }
    host.emitAction({ kind: "navigate", label: `Opened ${tab.url.slice(0, 56)}`, tabId: tab.targetId });
    await sleep(320);

    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const challenge = await detectChallenge(host.cdp, tab.sessionId, tab.url, tab.title, { text: snap.text });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), false);

    if (challenge.detected) {
      host.setDriver(tab.targetId, "user");
      return {
        ok: true,
        verb,
        tabId: tab.targetId,
        challenge,
        text: appendNotes(
          [
            `Opened ${tab.url} — "${tab.title}"`,
            `[HUMAN HANDOFF REQUIRED · ${(challenge.wall ?? "challenge").toUpperCase()}] ${challenge.handoffPrompt}`,
            "Tab switched to You Driving. Wait for founder to complete verification and hand control back.",
          ],
          dialogNotes,
        ),
        data: { url: tab.url, title: tab.title, challenge },
      };
    }

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes([`Opened ${tab.url} — "${tab.title}"`, snap.text], dialogNotes),
      data: { url: tab.url, title: tab.title, refCount: snap.refs.length },
    };
  }

  // All remaining verbs operate on an active/specified tab
  const tab = host.getTab(req.tabId);

  if (verb === "back" || verb === "forward" || verb === "reload") {
    host.assertAllowed(tab, caller, "navigate");
    if (verb === "back") await host.navBack(tab.targetId);
    else if (verb === "forward") await host.navForward(tab.targetId);
    else await host.navReload(tab.targetId);
    await sleep(300);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return { ok: true, verb, tabId: tab.targetId, text: `${verb} -> ${tab.url}\n${snap.text}` };
  }

  if (verb === "read") {
    host.assertAllowed(tab, caller, "read");
    host.emitAction({ kind: "read", label: `Reading "${tab.title.slice(0, 44)}"`, tabId: tab.targetId });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      full: args.full === true,
      diff: args.diff === true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const challenge = await detectChallenge(host.cdp, tab.sessionId, tab.url, tab.title, { text: snap.text });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), false);
    if (challenge.detected) {
      host.setDriver(tab.targetId, "user");
      return {
        ok: true,
        verb,
        tabId: tab.targetId,
        challenge,
        text: appendNotes(
          [
            `[HUMAN HANDOFF REQUIRED · ${(challenge.wall ?? "challenge").toUpperCase()}] ${challenge.handoffPrompt}`,
            snap.text,
          ],
          dialogNotes,
        ),
        data: { url: tab.url, title: tab.title, challenge },
      };
    }
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes([`${tab.title} (${tab.url})`, snap.text], dialogNotes),
      data: { url: tab.url, title: tab.title, refCount: snap.refs.length },
    };
  }

  if (verb === "click") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const resolved = await resolveTarget(host, tab, targetStr);
    const pace = parsePace(args.pace);
    const sceneBefore = await captureScene(host.cdp, tab.sessionId);

    const cx = resolved.box.x + resolved.box.width / 2;
    const cy = resolved.box.y + resolved.box.height / 2;
    host.emitAction({
      kind: "click",
      x: cx,
      y: cy,
      viewportWidth: host.viewport.width,
      viewportHeight: host.viewport.height,
      label: `Clicked ${resolved.label}`,
      tabId: tab.targetId,
    });

    tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, {
      pace,
      clickCount: args.double === true ? 2 : 1,
    });
    await sleep(220);

    const sceneAfter = await captureScene(host.cdp, tab.sessionId);
    const sceneNotes = describeSceneChanges(sceneBefore, sceneAfter);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), true);
    const challenge = await detectChallenge(host.cdp, tab.sessionId, sceneAfter.url || tab.url, sceneAfter.title || tab.title, {
      text: snap.text,
    });
    if (challenge.detected) {
      host.setDriver(tab.targetId, "user");
    }

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      ...(challenge.detected ? { challenge } : {}),
      text: appendNotes(
        [
          `Clicked ${resolved.label}`,
          ...sceneNotes,
          ...(challenge.detected ? [`[HUMAN HANDOFF REQUIRED · ${(challenge.wall ?? "challenge").toUpperCase()}] ${challenge.handoffPrompt}`] : []),
          snap.text,
        ],
        dialogNotes,
      ),
      data: { label: resolved.label, x: Math.round(cx), y: Math.round(cy) },
    };
  }

  if (verb === "type") {
    host.assertAllowed(tab, caller, "type");
    const targetStr = String(args.target ?? "").trim();
    const textVal = String(args.text ?? "");
    if (!textVal) return { ok: false, verb, text: "type requires text to enter.", error: "text required" };
    const pace = parsePace(args.pace);
    const sceneBefore = await captureScene(host.cdp, tab.sessionId);

    let label = "focused field";
    if (targetStr) {
      const resolved = await resolveTarget(host, tab, targetStr);
      label = resolved.label;
      const cx = resolved.box.x + resolved.box.width / 2;
      const cy = resolved.box.y + resolved.box.height / 2;
      host.emitAction({
        kind: "click",
        x: cx,
        y: cy,
        viewportWidth: host.viewport.width,
        viewportHeight: host.viewport.height,
        label: `Typing into ${label}`,
        tabId: tab.targetId,
      });
      tab.pointer = await moveAndClick(host.cdp, tab.sessionId, tab.pointer, resolved.box, { pace });
      await sleep(60);
    } else {
      host.emitAction({ kind: "type", label: `Typed "${textVal.slice(0, 30)}"`, tabId: tab.targetId });
    }

    await typeHuman(host.cdp, tab.sessionId, textVal, {
      pace,
      clear: args.clear === true,
      enter: args.enter === true,
    });
    await sleep(args.enter ? 260 : 120);

    const sceneAfter = await captureScene(host.cdp, tab.sessionId);
    const sceneNotes = describeSceneChanges(sceneBefore, sceneAfter);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    const dialogNotes = formatDialogNotes(tab.dialogs.drainDialogs(), true);

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: appendNotes([`Typed ${textVal.length} char(s) into ${label}${args.enter ? " + Enter" : ""}`, ...sceneNotes, snap.text], dialogNotes),
    };
  }

  if (verb === "select") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const optionQuery = String(args.option ?? "").trim();
    if (!targetStr || !optionQuery) {
      return { ok: false, verb, text: "select requires <target> and <option>.", error: "target and option required" };
    }
    const resolved = await resolveTarget(host, tab, targetStr);
    if (!resolved.ref) {
      return { ok: false, verb, text: "select requires an element ref (e.g. e5) or label, not raw coordinates.", error: "element ref required" };
    }
    const pace = parsePace(args.pace);
    const sel = await selectOption(host.cdp, tab.sessionId, resolved.ref.backendNodeId, optionQuery, tab.pointer, { pace });
    tab.pointer = sel.pointer;
    host.emitAction({ kind: "click", label: `Selected "${sel.selected || optionQuery}"`, tabId: tab.targetId });
    await sleep(160);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `Selected "${sel.selected}" (${sel.kind})\n${snap.text}`,
    };
  }

  if (verb === "scroll") {
    host.assertAllowed(tab, caller, "click");
    const rawDir = String(args.direction ?? "down").toLowerCase();
    const dir: ScrollDirection =
      rawDir === "up" || rawDir === "left" || rawDir === "right" ? rawDir : "down";
    const amount = Math.max(80, Math.min(3000, Number(args.amount ?? 520)));
    let atPoint: Point = { x: Math.round(host.viewport.width / 2), y: Math.round(host.viewport.height / 2) };
    if (typeof args.in === "string" && args.in.trim()) {
      const resolved = await resolveTarget(host, tab, args.in.trim());
      atPoint = {
        x: Math.round(resolved.box.x + resolved.box.width / 2),
        y: Math.round(resolved.box.y + resolved.box.height / 2),
      };
    }
    await scrollSmooth(host.cdp, tab.sessionId, dir, amount, atPoint, parsePace(args.pace));
    await sleep(180);
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return { ok: true, verb, tabId: tab.targetId, text: `Scrolled ${dir} ${amount}px\n${snap.text}` };
  }

  if (verb === "form") {
    host.assertAllowed(tab, caller, "read");
    const form = await readFormFields(host.cdp, tab.sessionId, tab.memory);
    return { ok: true, verb, tabId: tab.targetId, text: form.text, data: { fieldCount: form.fields.length } };
  }

  if (verb === "find") {
    host.assertAllowed(tab, caller, "read");
    const query = String(args.query ?? "").trim();
    if (!query) return { ok: false, verb, text: "find requires a query.", error: "query required" };
    const found = await findInMemoryOrPage(host.cdp, tab.sessionId, tab.memory, query, { highlight: false });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: found.text || `No matches for "${query}" on "${tab.title}".`,
      data: { refs: found.refMatches, snippets: found.textMatches },
    };
  }

  if (verb === "extract") {
    host.assertAllowed(tab, caller, "read");
    const rawMode = String(args.mode ?? "text").toLowerCase();
    const mode: ExtractMode =
      rawMode === "links" || rawMode === "tables" || rawMode === "markdown" ? rawMode : "text";
    const out = await extractPageContent(host.cdp, tab.sessionId, mode);
    return { ok: true, verb, tabId: tab.targetId, text: out.text, data: { mode, wordCount: out.wordCount } };
  }

  if (verb === "dismiss") {
    host.assertAllowed(tab, caller, "click");
    const res = await dismissBlockingOverlay(host.cdp, tab.sessionId, tab.pointer, { pace: parsePace(args.pace) });
    tab.pointer = res.pointer;
    host.emitAction({ kind: "click", label: res.dismissed ? `Dismissed ${res.overlayName ?? "overlay"}` : "No overlay", tabId: tab.targetId });
    const snap = await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
      diff: true,
      viewport: host.viewport,
      attachedFrames: tab.attachedFrames,
    });
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `${res.reason}\n${snap.text}`,
      data: { dismissed: res.dismissed, overlayName: res.overlayName },
    };
  }

  if (verb === "see") {
    host.assertAllowed(tab, caller, "read");
    const wantMarks = args.marks === true;
    const zoomRaw = typeof args.zoom === "string" ? parseCoords(args.zoom, 4) : null;
    let marksCount = 0;

    const scrollRes = await host.cdp
      .send<{ result?: { value?: { x: number; y: number } } }>(
        "Runtime.evaluate",
        { expression: "({ x: window.scrollX || 0, y: window.scrollY || 0 })", returnByValue: true },
        tab.sessionId,
      )
      .catch(() => ({ result: { value: { x: 0, y: 0 } } }));
    const scrollPt: Point = scrollRes.result?.value ?? { x: 0, y: 0 };

    if (wantMarks) {
      if (tab.memory.refs.size === 0) {
        await capturePageSnapshot(host.cdp, tab.sessionId, tab.memory, {
          viewport: host.viewport,
          attachedFrames: tab.attachedFrames,
        });
      }
      const marks = marksFromMemory(tab.memory, scrollPt, host.viewport);
      marksCount = await injectMarksOverlay(host.cdp, tab.sessionId, marks);
    }

    let clipParam: { x: number; y: number; width: number; height: number; scale: number } | undefined;
    if (zoomRaw && tab.lastShot) {
      const clipped = zoomClip(tab.lastShot, { x: zoomRaw[0]!, y: zoomRaw[1]!, width: zoomRaw[2]!, height: zoomRaw[3]! });
      if (clipped) clipParam = { ...clipped, scale: 1 };
    }

    let dataBase64 = "";
    try {
      const shot = await host.cdp.send<{ data: string }>(
        "Page.captureScreenshot",
        { format: "png", ...(clipParam ? { clip: clipParam } : {}) },
        tab.sessionId,
      );
      dataBase64 = shot.data;
    } finally {
      if (wantMarks) {
        await removeMarksOverlay(host.cdp, tab.sessionId).catch(() => {});
      }
    }

    const annDir = join(host.filesRootDir, ".annotations");
    mkdirSync(annDir, { recursive: true });
    const fileName = `see-${Date.now()}.png`;
    const absPath = join(annDir, fileName);
    writeFileSync(absPath, Buffer.from(dataBase64, "base64"));
    const relPath = relative(host.filesRootDir, absPath);

    tab.lastShot = {
      clip: clipParam
        ? { x: clipParam.x, y: clipParam.y, width: clipParam.width, height: clipParam.height }
        : { x: scrollPt.x, y: scrollPt.y, width: host.viewport.width, height: host.viewport.height },
      scale: 1,
      url: tab.url,
      viewport: host.viewport,
      scroll: scrollPt,
    };

    host.emitAction({
      kind: "read",
      label: wantMarks ? `Captured ${marksCount} Set-of-Marks` : "Captured visual screenshot",
      tabId: tab.targetId,
    });

    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      imagePath: absPath,
      imageRelPath: relPath,
      text: `Saved ${wantMarks ? `Set-of-Marks (${marksCount} marks) ` : ""}screenshot to ~/neev/files/${relPath} (${tab.url})`,
      data: { marksCount, imagePath: absPath, imageRelPath: relPath },
    };
  }

  if (verb === "upload") {
    host.assertAllowed(tab, caller, "click");
    const targetStr = String(args.target ?? "").trim();
    const filePath = String(args.filePath ?? args.path ?? "").trim();
    if (!targetStr || !filePath) {
      return { ok: false, verb, text: "upload requires <target> and <filePath>.", error: "target and filePath required" };
    }
    const resolved = await resolveTarget(host, tab, targetStr);
    if (!resolved.ref) {
      return { ok: false, verb, text: "upload requires a file input ref (e.g. e9).", error: "element ref required" };
    }
    const allowedUploadRoots = [host.filesRootDir, join(host.filesRootDir, "..", "workspace")];
    const up = await uploadFilesToInput(host.cdp, tab.sessionId, resolved.ref.backendNodeId, [filePath], allowedUploadRoots);
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: `Uploaded ${up.count} file(s) (${up.uploaded.join(", ")}) into ${resolved.label}`,
      data: { uploaded: up.uploaded, count: up.count },
    };
  }

  if (verb === "net") {
    host.assertAllowed(tab, caller, "read");
    const limit = Math.max(1, Math.min(80, Number(args.limit ?? 20)));
    const text = tab.netLog.renderNetLog(limit);
    return {
      ok: true,
      verb,
      tabId: tab.targetId,
      text: text || "No XHR/fetch network activity recorded on this tab yet.",
      data: { entries: tab.netLog.entries().slice(-limit) },
    };
  }

  return { ok: false, verb, text: `Unknown neev-browser verb: "${verb}". Run \`neev-browser help\`.`, error: `Unknown verb: ${verb}` };
}
