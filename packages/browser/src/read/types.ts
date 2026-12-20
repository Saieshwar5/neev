/**
 * Shared types for @neev/browser's Read, Snapshot, Vision & Network layer.
 *
 * Zero external dependencies — structurally compatible with PipeConnection.
 */

export interface CdpClient {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>;
}

export type CdpEventListener = (params: Record<string, unknown>, sessionId: string) => void;

export interface CdpSubscribable extends CdpClient {
  on(event: string, handler: CdpEventListener): () => void;
}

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

/** Stable identity for an actionable element across snapshots and frames. */
export interface RefTarget {
  ref: string;
  backendNodeId: number;
  sessionId: string;
  role: string;
  name: string;
  box?: Box;
  frameId?: string;
}

/** An out-of-process iframe target attached to the tab's CDP connection. */
export interface AttachedFrame {
  sessionId: string;
  frameId: string;
  parentSessionId: string;
  url: string;
}

/** Frame geometry and session routing discovered for a page. */
export interface FrameInfo {
  sessionId: string;
  frameId: string;
  url: string;
  isRoot: boolean;
  isCrossOrigin: boolean;
  ownerBackendNodeId?: number;
  ownerSessionId: string;
  /** Top-left corner of this frame inside the top page's viewport. */
  at: Point;
  /** Top-left corner of this frame inside the top page's document (scroll included). */
  offset: Point;
  /** Scroll offset inside this frame itself. */
  scroll: Point;
}

/** Persistent per-tab snapshot state enabling stable `eN` refs and `--diff`. */
export interface SnapshotMemory {
  /** ref ("e1") -> target element metadata */
  refs: Map<string, RefTarget>;
  /** `${sessionId}:${backendNodeId}` -> stable ref ("e1") */
  byNode: Map<string, string>;
  /** `${sessionId}:${backendNodeId}` -> rendered snapshot line from last reading */
  lastLines: Map<string, string>;
  /** Plain/unkeyed lines from last reading for diffing */
  lastLoose: Set<string>;
  /** ref ("e1") -> last known on-screen page box (for Set-of-Marks) */
  boxes: Map<string, Box>;
  /** Monotonic ref counter */
  nextRef: number;
  /** Last discovered frame map for coordinate translation */
  frames: FrameInfo[];
}

export function nodeKey(sessionId: string, backendNodeId: number): string {
  return `${sessionId}:${backendNodeId}`;
}

export function createSnapshotMemory(): SnapshotMemory {
  return {
    refs: new Map(),
    byNode: new Map(),
    lastLines: new Map(),
    lastLoose: new Set(),
    boxes: new Map(),
    nextRef: 1,
    frames: [],
  };
}

export function resetSnapshotMemory(memory: SnapshotMemory): void {
  memory.refs.clear();
  memory.byNode.clear();
  memory.lastLines.clear();
  memory.lastLoose.clear();
  memory.boxes.clear();
  memory.nextRef = 1;
  memory.frames = [];
}

export interface SnapshotOptions {
  /** Include off-screen elements instead of viewport-first filtering. */
  full?: boolean;
  /** Return only + appeared / - gone / ~ changed lines vs previous reading. */
  diff?: boolean;
  /** Fallback viewport size if Runtime.evaluate cannot read innerWidth/innerHeight. */
  viewport?: { width: number; height: number };
  /** Optional header line (e.g. tab URL & title) prepended to output text. */
  header?: string;
  /** Out-of-process iframe sessions already attached to the tab. */
  attachedFrames?: AttachedFrame[];
}

export interface SnapshotOutput {
  text: string;
  memory: SnapshotMemory;
  refs: RefTarget[];
  viewport: Box;
  pageSize: { width: number; height: number };
  above: number;
  below: number;
  offside: number;
  truncated: boolean;
  isDiff: boolean;
  usedFallback: boolean;
}

export interface FormChoice {
  label: string;
  value?: string;
  checked: boolean;
  ref?: string;
}

export interface FormField {
  label: string;
  name: string;
  type: string;
  value: string;
  required: boolean;
  checked?: boolean;
  disabled?: boolean;
  options?: string[];
  choices?: FormChoice[];
  error?: string;
  ref?: string;
}

export interface FormButton {
  name: string;
  disabled: boolean;
  ref?: string;
}

export interface FormSummary {
  scope: "dialog" | "form" | "page";
  title: string;
  step: string;
  fields: FormField[];
  buttons: FormButton[];
  more: number;
  text: string;
}

export interface NetLogEntry {
  requestId: string;
  method: string;
  url: string;
  resourceType: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  status?: number;
  mimeType?: string;
  encodedDataLength?: number;
  errorText?: string;
  headers: Record<string, string>;
}

export type ChallengeWall = "captcha" | "otp" | "signin" | "oauth" | "rate" | "blocked";

export interface ChallengeSignal {
  detected: boolean;
  wall?: ChallengeWall;
  reason?: string;
  vendor?: string;
  oauthProvider?: "google" | "apple" | "microsoft" | "github" | "oauth";
  scopes?: string[];
  canOpenCleanChrome?: boolean;
  handoffPrompt?: string;
}

export interface ShotMeta {
  /** Crop region in top-page document coordinates (scroll included). */
  clip: Box;
  /** Screenshot pixels per CSS page pixel. */
  scale: number;
  /** Page URL when the screenshot was captured. */
  url: string;
  /** Viewport dimensions in CSS pixels when captured. */
  viewport: { width: number; height: number };
  /** Page scroll offset in CSS pixels when captured. */
  scroll: Point;
}

export interface Mark {
  ref: string;
  /** Element bounding box in viewport (screen) CSS pixels. */
  box: Box;
  role?: string;
  name?: string;
}
