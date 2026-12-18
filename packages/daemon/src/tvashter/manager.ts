import { execFile, spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TvashterStatus, UiFeedbackChip } from "@neev/core";
import type { NeevPaths } from "../paths.ts";

const execFileAsync = promisify(execFile);

const DEFAULT_PORT = 7421;
const DEFAULT_POLL_INTERVAL_MS = 2_500;
const STARTUP_TIMEOUT_MS = 15_000;
const STARTUP_POLL_MS = 250;

export interface TvashterManagerOptions {
  paths: NeevPaths;
  defaultPort?: number;
  /** Override detected Tvashter repository directory (pass `null` to disable auto-detection). */
  repoDir?: string | null;
  /** Override detected `tvashter` CLI executable (pass `null` to simulate uninstalled state). */
  tvashterBin?: string | null;
  pollIntervalMs?: number;
  onStatusChange?: (status: TvashterStatus) => void;
  onPinChip?: (chip: UiFeedbackChip) => void;
  fetchImpl?: typeof fetch;
}

export interface CreateTvashterProjectResult {
  name: string;
  dir: string;
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function slugifyProjectName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "smart-enclosure";
}

function parsePoint3(raw: unknown): [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length < 3) return undefined;
  const x = Number(raw[0]);
  const y = Number(raw[1]);
  const z = Number(raw[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
  return [Number(x.toFixed(2)), Number(y.toFixed(2)), Number(z.toFixed(2))];
}

function parseCreatedAt(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

/**
 * Pure helper converting a Tvashter SpatialPin record (3D pin, pencil sketch,
 * area highlight, or move ghost) into a Neev `UiFeedbackChip`.
 */
export function tvashterPinToChip(
  pin: Record<string, unknown>,
  fallbackBadge: number,
): UiFeedbackChip {
  const rawBadge =
    typeof pin.badge_number === "number" && Number.isFinite(pin.badge_number) && pin.badge_number > 0
      ? Math.trunc(pin.badge_number)
      : typeof pin.badge === "number" && Number.isFinite(pin.badge) && pin.badge > 0
        ? Math.trunc(pin.badge)
        : Math.max(1, Math.trunc(fallbackBadge));

  const rawId = typeof pin.id === "string" && pin.id.trim() ? pin.id.trim() : `pin_${rawBadge}`;
  const id = rawId.startsWith("tvashter_") ? rawId : `tvashter_${rawId}`;

  const partId =
    typeof pin.part_id === "string" && pin.part_id.trim()
      ? pin.part_id.trim()
      : typeof pin.partId === "string" && pin.partId.trim()
        ? pin.partId.trim()
        : "assembly";

  const pinKind =
    typeof pin.kind === "string" && pin.kind.trim() ? pin.kind.trim().toLowerCase() : "pin";

  const pointMm = parsePoint3(pin.point_mm ?? pin.pointMm);
  const moveTargetMm = parsePoint3(pin.move_target_mm ?? pin.moveTargetMm);

  const rawNote = typeof pin.note === "string" ? pin.note.trim() : "";
  let note = rawNote;
  if (!note) {
    if (pinKind === "sketch") {
      note = `Freehand 3D sketch overlay on ${partId}`;
    } else if (pinKind === "move_ghost" && moveTargetMm) {
      note = `Move ${partId} to (${moveTargetMm[0]}, ${moveTargetMm[1]}, ${moveTargetMm[2]} mm)`;
    } else if (pinKind === "area") {
      note = `Area highlight on ${partId}`;
    } else {
      note = `3D pin on ${partId}`;
    }
  }

  let label: string;
  if (pinKind === "sketch") {
    label = `3D Sketch · ${partId}`;
  } else if (pinKind === "move_ghost") {
    label = moveTargetMm
      ? `Move Ghost · ${partId} → (${moveTargetMm[0]}, ${moveTargetMm[1]}, ${moveTargetMm[2]} mm)`
      : `Move Ghost · ${partId}`;
  } else if (pinKind === "area") {
    label = `3D Area · ${partId}`;
  } else if (pointMm) {
    label = `3D Pin · ${partId} (${pointMm[0]}, ${pointMm[1]}, ${pointMm[2]} mm)`;
  } else {
    label = `3D Pin · ${partId}`;
  }

  const semanticTag =
    typeof pin.semantic_tag === "string" && pin.semantic_tag.trim()
      ? pin.semantic_tag.trim()
      : undefined;

  const sketchImage =
    typeof pin.sketch_image === "string" && pin.sketch_image.trim()
      ? pin.sketch_image.trim()
      : undefined;

  const chip: UiFeedbackChip = {
    id,
    badge: rawBadge,
    kind: "tvashter_3d",
    label,
    source: "tvashter",
    partId,
    note,
    tag: pinKind,
    createdAt: parseCreatedAt(pin.created_at ?? pin.createdAt),
    ...(pointMm ? { pointMm } : {}),
    ...(semanticTag ? { selector: semanticTag } : {}),
    ...(sketchImage ? { imageRelPath: sketchImage } : {}),
  };

  return chip;
}

function detectRepoDir(explicit?: string | null): string | null {
  if (explicit === null) return null;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicit,
    process.env.NEEV_TVASHTER_DIR,
    "/home/sai-eshwar/Projects/tvashter",
    join(homedir(), "Projects", "tvashter"),
    resolve(here, "../../../../../tvashter"),
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const dir of candidates) {
    const resolved = resolve(dir);
    if (existsSync(join(resolved, "pyproject.toml")) || existsSync(join(resolved, "src", "tvashter"))) {
      return resolved;
    }
  }
  return null;
}

function findOnPath(binName: string): string | null {
  const dirs = [
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
    join(homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/usr/bin",
  ];
  const seen = new Set<string>();
  for (const dir of dirs) {
    const candidate = join(dir, binName);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function detectTvashterBinary(repoDir: string | null, explicit?: string | null): string | null {
  if (explicit === null) return null;
  if (explicit && isExecutable(explicit)) return explicit;

  const envBin = process.env.NEEV_TVASHTER_BIN;
  if (envBin && isExecutable(envBin)) return envBin;

  if (repoDir) {
    const venvCandidates = [
      join(repoDir, ".venv", "bin", "tvashter"),
      join(repoDir, "venv", "bin", "tvashter"),
    ];
    for (const candidate of venvCandidates) {
      if (isExecutable(candidate)) return candidate;
    }
  }

  return findOnPath("tvashter");
}

function detectVenvPython(repoDir: string | null, tvashterBin: string | null): string | null {
  if (tvashterBin) {
    const siblingPy = join(dirname(tvashterBin), "python");
    if (isExecutable(siblingPy)) return siblingPy;
    const siblingPy3 = join(dirname(tvashterBin), "python3");
    if (isExecutable(siblingPy3)) return siblingPy3;
  }
  if (repoDir) {
    for (const rel of [".venv/bin/python", ".venv/bin/python3", "venv/bin/python"]) {
      const candidate = join(repoDir, rel);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function scaffoldFallbackProject(dir: string, displayName: string, template: string): void {
  for (const rel of [
    "specs",
    "mech",
    "mech/imports",
    "elec/datasheets",
    "lab",
    ".tvashter/build",
    ".tvashter/renders",
    ".tvashter/pins",
    ".tvashter/snapshots",
  ]) {
    mkdirSync(join(dir, rel), { recursive: true });
  }

  const safeTpl = template.replace(/[^a-zA-Z0-9_-]/g, "") || "smart-enclosure";
  const safeName = displayName.replace(/"/g, "'");

  writeFileSync(
    join(dir, "tvashter.yaml"),
    [
      'version: "0.2"',
      "project:",
      `  name: "${safeName}"`,
      `  template: "${safeTpl}"`,
      "  built: true",
      '  units: "mm"',
      "agents:",
      "  - claude",
      "  - codex",
      "  - antigravity",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(dir, "specs", "params.yaml"),
    [
      "parameters:",
      "  case_length_mm:",
      "    value: 78.0",
      "    min: 60.0",
      "    max: 95.0",
      "    step: 1.0",
      '    unit: "mm"',
      '    label: "Case Length (X)"',
      "    locked_by_human: false",
      "  case_depth_mm:",
      "    value: 52.0",
      "    min: 42.0",
      "    max: 75.0",
      "    step: 1.0",
      '    unit: "mm"',
      '    label: "Case Depth (Y)"',
      "    locked_by_human: false",
      "  case_height_mm:",
      "    value: 24.0",
      "    min: 14.0",
      "    max: 36.0",
      "    step: 1.0",
      '    unit: "mm"',
      '    label: "Case Height (Z)"',
      "    locked_by_human: false",
      "  wall_thickness_mm:",
      "    value: 2.2",
      "    min: 0.8",
      "    max: 4.0",
      "    step: 0.1",
      '    unit: "mm"',
      '    label: "Wall Thickness"',
      "    locked_by_human: false",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(dir, "specs", "requirements.yaml"),
    [
      "requirements:",
      "  max_mass_g: 140.0",
      "  min_wall_thickness_mm: 1.4",
      "  min_internal_clearance_mm: 1.0",
      "  max_port_misalignment_mm: 0.35",
      "  max_envelope_mm:",
      "    length_x: 95.0",
      "    depth_y: 75.0",
      "    height_z: 36.0",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(dir, "specs", "interfaces.yaml"),
    [
      "pcb:",
      "  length_x_mm: 44.0",
      "  depth_y_mm: 38.0",
      "  thickness_mm: 1.6",
      '  mounting_screw: "M2.5"',
      "usbc_port:",
      '  edge: "-X"',
      "  width_y_mm: 9.0",
      "  height_z_mm: 3.4",
      "  depth_x_mm: 7.4",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(dir, "mech", "assembly.py"),
    [
      '"""Parametric mechanical assembly recipe."""',
      "",
      "from __future__ import annotations",
      "",
      "from typing import Any",
      "",
      "from tvashter.engine.geometry import build_parts_for_template",
      "from tvashter.schema import Box3D",
      "",
      "",
      "def build_parts(",
      "    params: dict[str, Any],",
      "    locks: dict[str, bool],",
      "    interfaces: dict[str, Any],",
      ") -> list[Box3D]:",
      `    parts, _ = build_parts_for_template(${JSON.stringify(safeTpl)}, params, locks, interfaces)`,
      "    return parts",
      "",
    ].join("\n"),
    "utf8",
  );
}

export class TvashterManager {
  private readonly paths: NeevPaths;
  private readonly repoDir: string | null;
  private readonly tvashterBin: string | null;
  private readonly pythonBin: string | null;
  private readonly pollIntervalMs: number;
  private readonly onStatusChange?: (status: TvashterStatus) => void;
  private readonly onPinChip?: (chip: UiFeedbackChip) => void;
  private readonly fetchImpl: typeof fetch;

  private port: number;
  private running = false;
  private activeProject: string | null = null;
  private lastError: string | null = null;
  private child: ChildProcess | null = null;
  private stopping = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private seenPinIds = new Set<string>();

  constructor(opts: TvashterManagerOptions) {
    this.paths = opts.paths;
    this.port = opts.defaultPort ?? DEFAULT_PORT;
    this.repoDir = detectRepoDir(opts.repoDir);
    this.tvashterBin = detectTvashterBinary(this.repoDir, opts.tvashterBin);
    this.pythonBin = detectVenvPython(this.repoDir, this.tvashterBin);
    this.pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.onStatusChange = opts.onStatusChange;
    this.onPinChip = opts.onPinChip;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  }

  listProjects(): string[] {
    if (!existsSync(this.paths.productsDir)) return [];
    try {
      return readdirSync(this.paths.productsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => d.name)
        .sort();
    } catch {
      return [];
    }
  }

  status(): TvashterStatus {
    const url = `http://127.0.0.1:${this.port}`;
    return {
      installed: Boolean(this.tvashterBin),
      running: this.running,
      port: this.port,
      url,
      embedUrl: `${url}/?embed=neev`,
      mcpUrl: `${url}/mcp`,
      repoDir: this.repoDir,
      activeProject: this.activeProject,
      projects: this.listProjects(),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async createProject(name: string, template = "smart-enclosure"): Promise<CreateTvashterProjectResult> {
    const displayName = name.trim() || "smart-enclosure";
    const slug = slugifyProjectName(displayName);
    const tpl = template.trim() || "smart-enclosure";
    const dir = join(this.paths.productsDir, slug);
    mkdirSync(this.paths.productsDir, { recursive: true });

    const alreadyInitialized =
      existsSync(join(dir, "tvashter.yaml")) || existsSync(join(dir, "specs", "params.yaml"));

    if (!alreadyInitialized) {
      let initialized = false;
      if (this.pythonBin && tpl !== "smart-enclosure") {
        try {
          await execFileAsync(
            this.pythonBin,
            [
              "-c",
              "import sys; from pathlib import Path; from tvashter.workspace import init_project; init_project(Path(sys.argv[1]), name=sys.argv[2], template=sys.argv[3])",
              dir,
              displayName,
              tpl,
            ],
            { cwd: this.paths.productsDir, timeout: 15_000 },
          );
          initialized = existsSync(join(dir, "specs", "params.yaml"));
        } catch {
          initialized = false;
        }
      }

      if (!initialized && this.tvashterBin) {
        try {
          await execFileAsync(this.tvashterBin, ["init", dir, "--name", displayName], {
            cwd: this.paths.productsDir,
            timeout: 15_000,
          });
          initialized = existsSync(join(dir, "specs", "params.yaml"));
        } catch {
          initialized = false;
        }
      }

      if (!initialized) {
        scaffoldFallbackProject(dir, displayName, tpl);
      }
    }

    this.onStatusChange?.(this.status());
    return { name: slug, dir };
  }

  private async probeHealthy(port: number): Promise<boolean> {
    const base = `http://127.0.0.1:${port}`;
    try {
      const res = await this.fetchImpl(`${base}/healthz`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (res.ok) return true;
      if (res.status !== 404) return false;
    } catch {
      return false;
    }

    try {
      const res = await this.fetchImpl(`${base}/api/status`, {
        signal: AbortSignal.timeout(2_500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async selectProjectOverHttp(port: number, projectDir: string): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${port}/api/projects/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: projectDir }),
        signal: AbortSignal.timeout(4_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private startPinWatcher(): void {
    this.stopPinWatcher();
    this.pollTimer = setInterval(() => {
      void this.pollPins();
    }, this.pollIntervalMs);
    this.pollTimer.unref();
  }

  private stopPinWatcher(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async seedSeenPins(): Promise<void> {
    this.seenPinIds.clear();
    const existing = await this.fetchPins();
    for (const chip of existing) {
      this.seenPinIds.add(chip.id);
    }
  }

  async start(projectName?: string, port?: number): Promise<TvashterStatus> {
    const targetPort =
      typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536
        ? port
        : this.port;

    const existingProjects = this.listProjects();
    const targetProject = projectName?.trim()
      ? slugifyProjectName(projectName)
      : this.activeProject && existingProjects.includes(this.activeProject)
        ? this.activeProject
        : existingProjects[0] ?? "smart-enclosure";

    const { dir: projectDir } = await this.createProject(targetProject);

    // If already running on the same port and healthy, optionally switch active project live
    if (this.running && this.port === targetPort && (await this.probeHealthy(targetPort))) {
      if (this.activeProject !== targetProject) {
        const switched = await this.selectProjectOverHttp(targetPort, projectDir);
        if (switched) {
          this.activeProject = targetProject;
          await this.seedSeenPins();
          this.onStatusChange?.(this.status());
          return this.status();
        }
        await this.stop();
      } else {
        return this.status();
      }
    } else if (this.running) {
      await this.stop();
    }

    // If an external Tvashter Studio is already healthy on targetPort, adopt it cleanly
    if (await this.probeHealthy(targetPort)) {
      await this.selectProjectOverHttp(targetPort, projectDir);
      this.port = targetPort;
      this.running = true;
      this.activeProject = targetProject;
      this.lastError = null;
      await this.seedSeenPins();
      this.startPinWatcher();
      this.onStatusChange?.(this.status());
      return this.status();
    }

    if (!this.tvashterBin) {
      this.running = false;
      this.lastError =
        "Tvashter Studio CLI is not installed. Set NEEV_TVASHTER_DIR or install tvashter into .venv.";
      this.onStatusChange?.(this.status());
      return this.status();
    }

    this.port = targetPort;
    this.activeProject = targetProject;
    this.lastError = null;
    this.stopping = false;

    const args = ["dev", "--root", projectDir, "--host", "127.0.0.1", "--port", String(targetPort)];
    const child = spawn(this.tvashterBin, args, {
      cwd: projectDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });
    this.child = child;

    let outputTail = "";
    const appendTail = (chunk: Buffer | string) => {
      outputTail = (outputTail + String(chunk)).slice(-4_000);
    };
    child.stdout?.on("data", appendTail);
    child.stderr?.on("data", appendTail);

    let earlyExitCode: number | null = null;
    let spawnError: Error | null = null;

    child.once("error", (err) => {
      spawnError = err;
    });

    child.once("exit", (code, signal) => {
      earlyExitCode = code ?? (signal ? 1 : 0);
      if (this.child === child) {
        this.child = null;
      }
      this.stopPinWatcher();
      const wasRunning = this.running;
      this.running = false;
      if (!this.stopping && wasRunning) {
        this.lastError = `Tvashter Studio exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`;
        this.onStatusChange?.(this.status());
      }
    });

    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (spawnError) {
        this.lastError = `Failed to spawn Tvashter Studio: ${(spawnError as Error).message}`;
        this.running = false;
        this.onStatusChange?.(this.status());
        return this.status();
      }
      if (earlyExitCode !== null) {
        const detail = outputTail.trim().split("\n").slice(-4).join(" | ");
        this.lastError = `Tvashter Studio exited during startup (code=${earlyExitCode})${detail ? `: ${detail}` : ""}`;
        this.running = false;
        this.onStatusChange?.(this.status());
        return this.status();
      }
      if (await this.probeHealthy(targetPort)) {
        this.running = true;
        this.lastError = null;
        await this.seedSeenPins();
        this.startPinWatcher();
        this.onStatusChange?.(this.status());
        return this.status();
      }
      await new Promise((r) => setTimeout(r, STARTUP_POLL_MS));
    }

    await this.stop();
    const detail = outputTail.trim().split("\n").slice(-4).join(" | ");
    this.lastError = `Timed out waiting for Tvashter Studio on port ${targetPort}${detail ? `: ${detail}` : ""}`;
    this.onStatusChange?.(this.status());
    return this.status();
  }

  async stop(): Promise<void> {
    this.stopPinWatcher();
    const proc = this.child;
    this.child = null;
    this.stopping = true;

    if (proc && proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolveStop) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(killTimer);
          resolveStop();
        };
        proc.once("exit", finish);
        const killTimer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // already exited
          }
          finish();
        }, 3_000);
        killTimer.unref();
        try {
          proc.kill("SIGTERM");
        } catch {
          finish();
        }
      });
    }

    this.running = false;
    this.stopping = false;
    this.polling = false;
    this.seenPinIds.clear();
    this.onStatusChange?.(this.status());
  }

  async fetchPins(): Promise<UiFeedbackChip[]> {
    const base = `http://127.0.0.1:${this.port}`;
    let rawPins: unknown = null;

    try {
      const res = await this.fetchImpl(`${base}/api/pins`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        const body = (await res.json()) as Record<string, unknown> | unknown[];
        rawPins = Array.isArray(body) ? body : body.pins;
      }
    } catch {
      rawPins = null;
    }

    if (!Array.isArray(rawPins)) {
      try {
        const res = await this.fetchImpl(`${base}/api/status`, {
          signal: AbortSignal.timeout(3_500),
        });
        if (res.ok) {
          const body = (await res.json()) as Record<string, unknown>;
          rawPins = body.pins;
        }
      } catch {
        return [];
      }
    }

    if (!Array.isArray(rawPins)) return [];

    const chips: UiFeedbackChip[] = [];
    let idx = 0;
    for (const item of rawPins) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (rec.status === "resolved") continue;
      idx += 1;
      chips.push(tvashterPinToChip(rec, idx));
    }
    return chips;
  }

  async pollPins(): Promise<UiFeedbackChip[]> {
    if (!this.running || this.polling) return [];
    this.polling = true;
    try {
      const chips = await this.fetchPins();
      const newlyDetected: UiFeedbackChip[] = [];
      for (const chip of chips) {
        if (this.seenPinIds.has(chip.id)) continue;
        this.seenPinIds.add(chip.id);
        newlyDetected.push(chip);
        try {
          this.onPinChip?.(chip);
        } catch {
          // isolate listener failures
        }
      }
      return newlyDetected;
    } finally {
      this.polling = false;
    }
  }
}
