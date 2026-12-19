/**
 * File upload & download manager for @neev/browser.
 *
 * Adapted from `ocean-v1`: validates local files before uploading via
 * `DOM.setFileInputFiles`, configures `Browser.setDownloadBehavior`
 * (`allowAndName` + `eventsEnabled: true`), tracks `Browser.downloadWillBegin`
 * and `Browser.downloadProgress`, and assigns collision-free filenames.
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { basename, isAbsolute, join, parse, resolve, sep } from "node:path";
import type { PipeConnection } from "../pipe.ts";

/** Maximum number of tracked downloads retained per tracker instance. */
export const MAX_DOWNLOADS = 50;

export interface UploadFilesResult {
  uploaded: string[];
  count: number;
}

export interface TrackedDownload {
  guid: string;
  url: string;
  suggestedFilename: string;
  filePath: string;
  totalBytes: number;
  receivedBytes: number;
  state: "inProgress" | "completed" | "canceled";
  startedAt: number;
  completedAt?: number;
}

export interface DownloadTrackerOptions {
  /** Optional CDP browserContextId (defaults to the default browser context). */
  browserContextId?: string;
  /** Maximum tracked download entries retained in memory. */
  maxDownloads?: number;
}

/** Human-readable byte size (e.g. `42 KB`, `3.4 MB`). */
export function formatFileSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} bytes`;
}

/** Total bytes currently stored inside `dir`. */
export function dirBytes(dir: string): number {
  let total = 0;
  try {
    for (const name of readdirSync(dir)) {
      try {
        total += statSync(join(dir, name)).size;
      } catch {
        // file removed mid-scan
      }
    }
  } catch {
    // directory does not exist yet
  }
  return total;
}

/**
 * Generates a collision-free file path inside `dir`: `invoice.pdf`, then
 * `invoice (2).pdf`, `invoice (3).pdf`, etc.
 */
export function freeName(dir: string, filename: string): string {
  const safeBase = basename(filename || "download").replace(/[\\/\0]/g, "_") || "download";
  const { name, ext } = parse(safeBase);
  let candidate = join(dir, `${name}${ext}`);
  for (let n = 2; existsSync(candidate) && n < 1000; n++) {
    candidate = join(dir, `${name} (${n})${ext}`);
  }
  return candidate;
}

/**
 * Validates that every path in `filePaths` exists as a regular file on disk,
 * then assigns them to an `<input type="file">` node via `DOM.setFileInputFiles`.
 */
export async function uploadFilesToInput(
  cdp: PipeConnection,
  sessionId: string,
  backendNodeId: number,
  filePaths: string[],
  allowedRoots?: string[],
): Promise<UploadFilesResult> {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new Error("uploadFilesToInput: at least one file path is required.");
  }

  const normalizedRoots = (allowedRoots ?? [])
    .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
    .map((r) => {
      const absRoot = resolve(r);
      try {
        return existsSync(absRoot) ? realpathSync(absRoot) : absRoot;
      } catch {
        return absRoot;
      }
    });

  const resolved: string[] = [];
  for (const rawPath of filePaths) {
    const candidate =
      !isAbsolute(rawPath) && normalizedRoots.length > 0
        ? resolve(normalizedRoots[0]!, rawPath)
        : resolve(rawPath);
    if (!existsSync(candidate)) {
      throw new Error(`uploadFilesToInput: file does not exist: ${candidate}`);
    }
    const real = realpathSync(candidate);
    const baseLower = basename(real).toLowerCase();
    if (
      baseLower === ".env" ||
      (baseLower.startsWith(".env.") && !baseLower.endsWith(".example") && !baseLower.endsWith(".sample")) ||
      /\.(pem|key|p12|pfx)$/i.test(baseLower) ||
      baseLower === "secrets.json" ||
      baseLower === "vault.enc.json" ||
      baseLower === "id_rsa" ||
      baseLower === "id_ed25519"
    ) {
      throw new Error(`uploadFilesToInput: blocked upload of sensitive secret/key file (${basename(real)}).`);
    }
    if (normalizedRoots.length > 0) {
      const inside = normalizedRoots.some((root) => real === root || real.startsWith(root + sep));
      if (!inside) {
        throw new Error(
          `uploadFilesToInput: blocked upload outside allowed workspace/files roots (${rawPath}). Move or copy the file into ~/neev/files/ first.`,
        );
      }
    }
    const st = statSync(real);
    if (!st.isFile()) {
      throw new Error(`uploadFilesToInput: path is not a regular file: ${real}`);
    }
    resolved.push(real);
  }

  await cdp.send(
    "DOM.setFileInputFiles",
    {
      backendNodeId,
      files: resolved,
    },
    sessionId,
  );

  return { uploaded: resolved, count: resolved.length };
}

/**
 * Configures Chromium's `Browser.setDownloadBehavior` (`allowAndName` +
 * `eventsEnabled: true`) and tracks `Browser.downloadWillBegin` /
 * `Browser.downloadProgress` events into a bounded list.
 */
export class DownloadTracker {
  private cdp: PipeConnection;
  readonly downloadPath: string;
  private browserContextId?: string;
  private maxDownloads: number;
  private downloads = new Map<string, TrackedDownload>();
  private unsubscribers: (() => void)[] = [];

  constructor(
    cdp: PipeConnection,
    downloadPath: string,
    opts: DownloadTrackerOptions = {},
  ) {
    this.cdp = cdp;
    this.downloadPath = resolve(downloadPath);
    this.browserContextId = opts.browserContextId;
    this.maxDownloads = opts.maxDownloads ?? MAX_DOWNLOADS;
    this.attach();
  }

  /** Attaches CDP listeners for download lifecycle events (idempotent). */
  attach(): void {
    if (this.unsubscribers.length > 0) return;

    const offBegin = this.cdp.on("Browser.downloadWillBegin", (params) => {
      const guid = String(params.guid ?? "");
      if (!guid) return;
      const url = String(params.url ?? "");
      const suggestedFilename = String(params.suggestedFilename ?? "download");
      const entry: TrackedDownload = {
        guid,
        url,
        suggestedFilename,
        filePath: join(this.downloadPath, guid),
        totalBytes: 0,
        receivedBytes: 0,
        state: "inProgress",
        startedAt: Date.now(),
      };
      this.record(entry);
    });

    const offProgress = this.cdp.on("Browser.downloadProgress", (params) => {
      const guid = String(params.guid ?? "");
      if (!guid) return;
      const stateRaw = String(params.state ?? "inProgress");
      const state: TrackedDownload["state"] =
        stateRaw === "completed" || stateRaw === "canceled" ? stateRaw : "inProgress";
      const totalBytes = typeof params.totalBytes === "number" ? params.totalBytes : 0;
      const receivedBytes = typeof params.receivedBytes === "number" ? params.receivedBytes : 0;
      const reportedPath = typeof params.filePath === "string" && params.filePath ? params.filePath : undefined;

      const existing = this.downloads.get(guid);
      const entry: TrackedDownload = existing ?? {
        guid,
        url: "",
        suggestedFilename: reportedPath ? basename(reportedPath) : guid,
        filePath: reportedPath ?? join(this.downloadPath, guid),
        totalBytes,
        receivedBytes,
        state,
        startedAt: Date.now(),
      };

      entry.totalBytes = totalBytes || entry.totalBytes;
      entry.receivedBytes = receivedBytes;
      entry.state = state;
      if (reportedPath) {
        entry.filePath = reportedPath;
      }

      if (state === "completed") {
        entry.completedAt = Date.now();
        // With `allowAndName`, Chromium writes the file named after its `guid`.
        // Rename to a collision-free human filename if the guid file exists.
        const guidFile = join(this.downloadPath, guid);
        if (entry.suggestedFilename && existsSync(guidFile) && entry.filePath === guidFile) {
          const dest = freeName(this.downloadPath, entry.suggestedFilename);
          try {
            renameSync(guidFile, dest);
            entry.filePath = dest;
          } catch {
            // Keep guid path if rename fails (e.g. file already moved).
          }
        }
      } else if (state === "canceled") {
        entry.completedAt = Date.now();
      }

      this.record(entry);
    });

    this.unsubscribers.push(offBegin, offProgress);
  }

  /**
   * Ensures `downloadPath` exists, attaches listeners, and configures
   * `Browser.setDownloadBehavior` on the CDP connection.
   */
  async enable(): Promise<void> {
    mkdirSync(this.downloadPath, { recursive: true });
    this.attach();
    await this.cdp.send("Browser.setDownloadBehavior", {
      behavior: "allowAndName",
      downloadPath: this.downloadPath,
      eventsEnabled: true,
      ...(this.browserContextId ? { browserContextId: this.browserContextId } : {}),
    });
  }

  /** Detaches all CDP download event listeners. */
  detach(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
  }

  /** Returns a shallow snapshot of all tracked downloads, oldest to newest. */
  listDownloads(): TrackedDownload[] {
    return Array.from(this.downloads.values()).map((d) => ({ ...d }));
  }

  /** Looks up a single download by GUID. */
  getDownload(guid: string): TrackedDownload | undefined {
    const found = this.downloads.get(guid);
    return found ? { ...found } : undefined;
  }

  /** Removes completed and canceled downloads from the in-memory list. */
  clearCompleted(): void {
    for (const [guid, item] of this.downloads) {
      if (item.state !== "inProgress") {
        this.downloads.delete(guid);
      }
    }
  }

  private record(entry: TrackedDownload): void {
    this.downloads.set(entry.guid, entry);
    while (this.downloads.size > this.maxDownloads) {
      const oldestKey = this.downloads.keys().next().value;
      if (oldestKey === undefined) break;
      this.downloads.delete(oldestKey);
    }
  }
}
