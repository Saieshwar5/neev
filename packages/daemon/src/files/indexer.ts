/**
 * Incremental Local Full-Text File Content Indexer (`file_index` + SQLite FTS5).
 *
 * Indexes text, code, CSV, PDF, Excel (.xlsx/.xls), Word (.docx), and PowerPoint (.pptx)
 * across Neev Drive (`workspace`, `files`, and mounted folders) while strictly skipping:
 *   - secret / credential files (`isSecretFileName`)
 *   - `node_modules`, `.git`, hidden dot-directories
 *   - files larger than 15 MB
 *
 * Uses `(sizeBytes, mtimeMs)` change detection so unchanged files are skipped in < 1 ms.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import type { NeevStore } from "../store.ts";
import { readPdfPages } from "../tools/pdf.ts";
import { isSecretFileName, type DriveRoot, type NeevDrive } from "./drive.ts";
import { isOfficeExt, readOfficeDocument } from "./office.ts";

const TEXT_INDEX_EXTS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".sql",
  ".sh",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".log",
]);

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "__pycache__", ".venv", "venv"]);
const MAX_INDEX_DEPTH = 4;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_INDEXED_CHARS = 64_000;

export interface FileContentHit {
  rootId: string;
  relPath: string;
  name: string;
  ext: string;
  snippet: string;
  sizeBytes: number;
  mtimeMs: number;
}

export class NeevFileIndexer {
  private readonly drive: NeevDrive;
  private readonly store: NeevStore;
  private lastFullSyncAt = 0;
  private syncInFlight: Promise<number> | null = null;

  constructor(drive: NeevDrive, store: NeevStore) {
    this.drive = drive;
    this.store = store;
  }

  private isIndexableExt(ext: string): boolean {
    const lower = ext.toLowerCase();
    return TEXT_INDEX_EXTS.has(lower) || lower === ".pdf" || isOfficeExt(lower);
  }

  private async extractText(absPath: string, ext: string): Promise<string> {
    const lower = ext.toLowerCase();
    if (TEXT_INDEX_EXTS.has(lower)) {
      return readFileSync(absPath, "utf8").slice(0, MAX_INDEXED_CHARS);
    }
    if (lower === ".pdf") {
      const pdf = await readPdfPages(absPath, { startPage: 1, endPage: 25, maxCharsPerPage: 3000 });
      return pdf.pages
        .map((p) => p.text)
        .filter(Boolean)
        .join("\n\n")
        .slice(0, MAX_INDEXED_CHARS);
    }
    if (isOfficeExt(lower)) {
      const doc = await readOfficeDocument(absPath, { maxRows: 300, maxChars: MAX_INDEXED_CHARS });
      return doc.text.slice(0, MAX_INDEXED_CHARS);
    }
    return "";
  }

  /** Index or update a single file (called on live watcher events). */
  async indexSingleFile(rootId: string, relPath: string): Promise<boolean> {
    if (!relPath || isSecretFileName(relPath)) return false;
    try {
      const resolved = this.drive.resolvePath(rootId, relPath, false);
      if (!existsSync(resolved.abs)) {
        this.store.deleteFileIndex(resolved.rootId, resolved.rel);
        return false;
      }
      const st = statSync(resolved.abs);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return false;
      const ext = extname(resolved.abs).toLowerCase();
      if (!this.isIndexableExt(ext)) return false;

      const stamp = this.store.getFileIndexStamp(resolved.rootId, resolved.rel);
      const mtimeMs = Math.floor(st.mtimeMs);
      if (stamp && stamp.sizeBytes === st.size && stamp.mtimeMs === mtimeMs) {
        return false;
      }

      const content = await this.extractText(resolved.abs, ext);
      this.store.upsertFileIndex({
        rootId: resolved.rootId,
        relPath: resolved.rel,
        name: basename(resolved.abs),
        ext,
        sizeBytes: st.size,
        mtimeMs,
        content,
      });
      return true;
    } catch {
      return false;
    }
  }

  private collectRootFiles(root: DriveRoot): { abs: string; rel: string; sizeBytes: number; mtimeMs: number; ext: string }[] {
    const out: { abs: string; rel: string; sizeBytes: number; mtimeMs: number; ext: string }[] = [];
    if (!existsSync(root.hostPath)) return out;
    let rootReal: string;
    try {
      rootReal = realpathSync(root.hostPath);
    } catch {
      return out;
    }

    const visited = new Set<string>();
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_INDEX_DEPTH || out.length >= 1200) return;
      let dirReal: string;
      try {
        dirReal = realpathSync(dir);
      } catch {
        return;
      }
      if (dirReal !== rootReal && !dirReal.startsWith(rootReal + sep)) return;
      if (visited.has(dirReal)) return;
      visited.add(dirReal);

      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }

      for (const name of names) {
        if (out.length >= 1200) return;
        if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
        const child = join(dir, name);
        let st;
        try {
          const lst = lstatSync(child);
          st = lst.isSymbolicLink() ? statSync(child) : lst;
        } catch {
          continue;
        }
        let childReal: string;
        try {
          childReal = realpathSync(child);
        } catch {
          continue;
        }
        if (childReal !== rootReal && !childReal.startsWith(rootReal + sep)) continue;

        if (st.isDirectory()) {
          walk(childReal, depth + 1);
          continue;
        }
        if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;

        const rel = relative(rootReal, childReal).split(sep).join("/");
        if (isSecretFileName(rel)) continue;
        const ext = extname(name).toLowerCase();
        if (!this.isIndexableExt(ext)) continue;

        out.push({ abs: childReal, rel, sizeBytes: st.size, mtimeMs: Math.floor(st.mtimeMs), ext });
      }
    };

    walk(rootReal, 0);
    return out;
  }

  /** Incrementally sync all Drive roots and prune deleted files from `file_index`. */
  async syncAll(): Promise<number> {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = (async () => {
      let updated = 0;
      const roots = this.drive.listRoots();
      for (const root of roots) {
        const files = this.collectRootFiles(root);
        const liveRels = new Set<string>();
        for (const f of files) {
          liveRels.add(f.rel);
          const stamp = this.store.getFileIndexStamp(root.id, f.rel);
          if (stamp && stamp.sizeBytes === f.sizeBytes && stamp.mtimeMs === f.mtimeMs) continue;
          try {
            const content = await this.extractText(f.abs, f.ext);
            this.store.upsertFileIndex({
              rootId: root.id,
              relPath: f.rel,
              name: basename(f.abs),
              ext: f.ext,
              sizeBytes: f.sizeBytes,
              mtimeMs: f.mtimeMs,
              content,
            });
            updated += 1;
          } catch {
            // skip unreadable/corrupted file cleanly
          }
        }
        for (const oldRel of this.store.listIndexedFileRels(root.id)) {
          if (!liveRels.has(oldRel)) {
            this.store.deleteFileIndex(root.id, oldRel);
          }
        }
      }
      this.lastFullSyncAt = Date.now();
      return updated;
    })().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  async search(query: string, opts: { rootId?: string; limit?: number } = {}): Promise<FileContentHit[]> {
    const clean = query.trim();
    if (!clean) return [];
    // Refresh incrementally if index hasn't synced in the last 12 seconds
    if (Date.now() - this.lastFullSyncAt > 12_000) {
      await this.syncAll();
    }
    return this.store.searchFileContents(clean, opts);
  }
}
