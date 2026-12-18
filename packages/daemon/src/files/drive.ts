import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { DriveFileEntry, FolderMount } from "@neev/core";
import { atomicWriteText, type NeevPaths } from "../paths.ts";

export const WORKSPACE_SUBDIRS = [
  "inbox",
  "docs",
  "downloads",
  "apps",
  "media",
  "products",
] as const;

export interface DriveRoot {
  id: string;
  label: string;
  hostPath: string;
  access: "ro" | "rw";
  builtin: boolean;
}

export interface ResolvedDrivePath {
  abs: string;
  rel: string;
  rootId: string;
  rootLabel: string;
  access: "ro" | "rw";
}

export class DriveError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "DriveError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".stl": "model/stl",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".step": "application/step",
  ".stp": "application/step",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".woff2": "font/woff2",
};

export function getMimeType(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? "application/octet-stream";
}

function isWithinDir(target: string, base: string): boolean {
  if (target === base) return true;
  const prefix = base.endsWith(sep) ? base : base + sep;
  return target.startsWith(prefix);
}

function toPosixRel(rootAbs: string, fullAbs: string): string {
  if (rootAbs === fullAbs) return "";
  return relative(rootAbs, fullAbs).split(sep).join("/");
}

function expandTilde(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function atomicWriteBuffer(filePath: string, data: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, filePath);
}

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_SEARCH_DEPTH = 4;
const MAX_SEARCH_RESULTS = 500;
const DEFAULT_MAX_TEXT_BYTES = 2 * 1024 * 1024;

export class NeevDrive {
  private readonly paths: NeevPaths;

  constructor(paths: NeevPaths) {
    this.paths = paths;
    this.ensureWorkspaceDirs();
  }

  private ensureWorkspaceDirs(): void {
    mkdirSync(this.paths.home, { recursive: true });
    mkdirSync(this.paths.filesDir, { recursive: true });
    mkdirSync(this.paths.workspaceDir, { recursive: true });
    for (const sub of WORKSPACE_SUBDIRS) {
      mkdirSync(join(this.paths.workspaceDir, sub), { recursive: true });
    }
    mkdirSync(this.paths.downloadsDir, { recursive: true });
    mkdirSync(this.paths.productsDir, { recursive: true });
  }

  private loadMountsFromDisk(): FolderMount[] {
    if (!existsSync(this.paths.mountsPath)) return [];
    try {
      const raw = JSON.parse(readFileSync(this.paths.mountsPath, "utf8")) as unknown;
      if (!Array.isArray(raw)) return [];
      const valid: FolderMount[] = [];
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const m = item as Partial<FolderMount>;
        if (
          typeof m.id === "string" &&
          m.id.trim() &&
          typeof m.hostPath === "string" &&
          m.hostPath.trim() &&
          (m.access === "ro" || m.access === "rw")
        ) {
          valid.push({
            id: m.id.trim(),
            label: typeof m.label === "string" && m.label.trim() ? m.label.trim() : basename(m.hostPath) || m.id,
            hostPath: resolve(m.hostPath),
            access: m.access,
            createdAt: typeof m.createdAt === "number" ? m.createdAt : Date.now(),
          });
        }
      }
      return valid;
    } catch {
      return [];
    }
  }

  private saveMountsToDisk(mounts: FolderMount[]): void {
    atomicWriteText(this.paths.mountsPath, JSON.stringify(mounts, null, 2) + "\n");
  }

  listRoots(): DriveRoot[] {
    const builtins: DriveRoot[] = [
      {
        id: "workspace",
        label: "Neev Drive",
        hostPath: resolve(this.paths.workspaceDir),
        access: "rw",
        builtin: true,
      },
      {
        id: "files",
        label: "Files",
        hostPath: resolve(this.paths.filesDir),
        access: "rw",
        builtin: true,
      },
    ];
    const mounted: DriveRoot[] = this.listMounts().map((m) => ({
      id: m.id,
      label: m.label,
      hostPath: m.hostPath,
      access: m.access,
      builtin: false,
    }));
    return [...builtins, ...mounted];
  }

  listMounts(): FolderMount[] {
    return this.loadMountsFromDisk();
  }

  addMount(hostPath: string, access: "ro" | "rw", label?: string): FolderMount {
    if (typeof hostPath !== "string" || !hostPath.trim()) {
      throw new DriveError(400, "INVALID_MOUNT_PATH", "Mount hostPath is required.");
    }
    if (access !== "ro" && access !== "rw") {
      throw new DriveError(400, "INVALID_ACCESS", `Invalid mount access "${String(access)}"; expected "ro" or "rw".`);
    }

    const expanded = resolve(expandTilde(hostPath));
    if (!existsSync(expanded)) {
      throw new DriveError(400, "MOUNT_NOT_FOUND", `Mount directory does not exist: ${expanded}`);
    }
    let st;
    try {
      st = statSync(expanded);
    } catch {
      throw new DriveError(400, "MOUNT_UNREADABLE", `Cannot inspect mount path: ${expanded}`);
    }
    if (!st.isDirectory()) {
      throw new DriveError(400, "MOUNT_NOT_DIR", `Mount path is not a directory: ${expanded}`);
    }

    const canonical = realpathSync(expanded);

    // Check against built-in roots and existing mounts for duplicates
    const builtinCanonicals = [this.paths.workspaceDir, this.paths.filesDir]
      .filter((p) => existsSync(p))
      .map((p) => realpathSync(p));
    if (builtinCanonicals.includes(canonical)) {
      throw new DriveError(409, "MOUNT_DUPLICATE", `Directory is already a built-in Neev root: ${canonical}`);
    }

    const mounts = this.loadMountsFromDisk();
    for (const existing of mounts) {
      let existingCanon = resolve(existing.hostPath);
      try {
        existingCanon = realpathSync(existing.hostPath);
      } catch {
        // existing mount may currently be unmounted/missing on disk
      }
      if (existingCanon === canonical) {
        throw new DriveError(409, "MOUNT_DUPLICATE", `Directory is already mounted as "${existing.label}" (${existing.id}).`);
      }
    }

    const finalLabel = label?.trim() || basename(canonical) || canonical;
    const slug = finalLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "folder";
    const id = `mnt_${slug}_${randomBytes(3).toString("hex")}`;

    const mount: FolderMount = {
      id,
      label: finalLabel,
      hostPath: canonical,
      access,
      createdAt: Date.now(),
    };
    mounts.push(mount);
    this.saveMountsToDisk(mounts);
    return mount;
  }

  updateMountAccess(mountId: string, access: "ro" | "rw"): FolderMount {
    if (access !== "ro" && access !== "rw") {
      throw new DriveError(400, "INVALID_ACCESS", `Invalid mount access "${String(access)}"; expected "ro" or "rw".`);
    }
    if (mountId === "workspace" || mountId === "files") {
      throw new DriveError(403, "BUILTIN_ROOT", `Cannot change access mode of built-in root "${mountId}".`);
    }
    const mounts = this.loadMountsFromDisk();
    const target = mounts.find((m) => m.id === mountId);
    if (!target) {
      throw new DriveError(404, "MOUNT_NOT_FOUND", `Mount not found: ${mountId}`);
    }
    target.access = access;
    this.saveMountsToDisk(mounts);
    return target;
  }

  removeMount(mountId: string): boolean {
    if (mountId === "workspace" || mountId === "files") {
      return false;
    }
    const mounts = this.loadMountsFromDisk();
    const next = mounts.filter((m) => m.id !== mountId);
    if (next.length === mounts.length) return false;
    this.saveMountsToDisk(next);
    return true;
  }

  private getRootOrThrow(rootId: string): DriveRoot {
    const root = this.listRoots().find((r) => r.id === rootId);
    if (!root) {
      throw new DriveError(404, "ROOT_NOT_FOUND", `Unknown drive root: "${rootId}"`);
    }
    return root;
  }

  private resolveSafeCandidate(root: DriveRoot, relPath: string): {
    rootReal: string;
    lexicalAbs: string;
    finalAbs: string;
  } {
    if (relPath.includes("\0")) {
      throw new DriveError(403, "PATH_TRAVERSAL", "Invalid path: null byte is forbidden.");
    }
    if (!existsSync(root.hostPath)) {
      throw new DriveError(404, "ROOT_UNAVAILABLE", `Drive root directory is unavailable: ${root.label}`);
    }
    const rootReal = realpathSync(root.hostPath);

    const unified = relPath.replace(/\\/g, "/").trim();
    const cleaned = unified === "" || unified === "/" || unified === "." ? "" : unified.replace(/^\/+/, "");
    const lexicalAbs = cleaned ? resolve(rootReal, cleaned) : rootReal;

    if (!isWithinDir(lexicalAbs, rootReal)) {
      throw new DriveError(403, "PATH_TRAVERSAL", `Path traversal denied: "${relPath}" escapes root "${root.id}".`);
    }

    // Check symlink containment for existing paths, broken symlinks, and new-file ancestors
    let finalAbs = lexicalAbs;
    let lstatEntry: Stats | null = null;
    try {
      lstatEntry = lstatSync(lexicalAbs);
    } catch {
      lstatEntry = null;
    }

    if (lstatEntry) {
      if (lstatEntry.isSymbolicLink()) {
        try {
          const targetReal = realpathSync(lexicalAbs);
          if (!isWithinDir(targetReal, rootReal)) {
            throw new DriveError(403, "SYMLINK_ESCAPE", `Symlink escape denied: "${relPath}" points outside root "${root.id}".`);
          }
          finalAbs = targetReal;
        } catch (err) {
          if (err instanceof DriveError) throw err;
          // Dangling symlink: inspect link target and nearest existing ancestor
          let linkTarget = "";
          try {
            linkTarget = readlinkSync(lexicalAbs);
          } catch {
            throw new DriveError(403, "SYMLINK_ESCAPE", `Unresolvable symlink denied: "${relPath}".`);
          }
          const resolvedLink = resolve(dirname(lexicalAbs), linkTarget);
          if (!isWithinDir(resolvedLink, rootReal)) {
            throw new DriveError(403, "SYMLINK_ESCAPE", `Dangling symlink escape denied: "${relPath}" points outside root "${root.id}".`);
          }
          const verified = this.verifyNearestAncestorWithin(resolvedLink, rootReal, relPath, root.id);
          finalAbs = verified;
        }
      } else {
        const real = realpathSync(lexicalAbs);
        if (!isWithinDir(real, rootReal)) {
          throw new DriveError(403, "SYMLINK_ESCAPE", `Symlink escape denied: "${relPath}" resolves outside root "${root.id}".`);
        }
        finalAbs = real;
      }
    } else {
      finalAbs = this.verifyNearestAncestorWithin(lexicalAbs, rootReal, relPath, root.id);
    }

    return { rootReal, lexicalAbs, finalAbs };
  }

  private verifyNearestAncestorWithin(targetAbs: string, rootReal: string, origRel: string, rootId: string): string {
    let cur = dirname(targetAbs);
    while (cur && cur !== dirname(cur)) {
      if (existsSync(cur)) {
        const realAncestor = realpathSync(cur);
        if (!isWithinDir(realAncestor, rootReal)) {
          throw new DriveError(
            403,
            "SYMLINK_ESCAPE",
            `Symlink escape denied: parent of "${origRel}" resolves outside root "${rootId}".`,
          );
        }
        const suffix = relative(cur, targetAbs);
        const rebuilt = resolve(realAncestor, suffix);
        if (!isWithinDir(rebuilt, rootReal)) {
          throw new DriveError(
            403,
            "PATH_TRAVERSAL",
            `Path traversal denied: "${origRel}" escapes root "${rootId}".`,
          );
        }
        return rebuilt;
      }
      cur = dirname(cur);
    }
    if (!isWithinDir(targetAbs, rootReal)) {
      throw new DriveError(403, "PATH_TRAVERSAL", `Path traversal denied: "${origRel}" escapes root "${rootId}".`);
    }
    return targetAbs;
  }

  resolvePath(rootId: string, relPath: string, requireWrite = false): ResolvedDrivePath {
    const root = this.getRootOrThrow(rootId);
    const { rootReal, finalAbs } = this.resolveSafeCandidate(root, relPath);

    if (requireWrite && root.access !== "rw") {
      throw new DriveError(
        403,
        "RO_ACCESS_DENIED",
        `Write denied: "${root.label}" (${root.id}) is mounted read-only (ro).`,
      );
    }

    return {
      abs: finalAbs,
      rel: toPosixRel(rootReal, finalAbs),
      rootId: root.id,
      rootLabel: root.label,
      access: root.access,
    };
  }

  private buildEntry(root: DriveRoot, rootReal: string, fullAbs: string, st: Stats): DriveFileEntry {
    const isDir = st.isDirectory();
    const name = basename(fullAbs);
    return {
      name,
      path: fullAbs,
      relPath: toPosixRel(rootReal, fullAbs),
      rootId: root.id,
      rootLabel: root.label,
      access: root.access,
      kind: isDir ? "dir" : "file",
      ext: isDir ? "" : extname(name).toLowerCase(),
      sizeBytes: isDir ? 0 : st.size,
      mtimeMs: st.mtimeMs,
    };
  }

  private sortEntries(entries: DriveFileEntry[]): DriveFileEntry[] {
    return entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
      return a.name.localeCompare(b.name);
    });
  }

  private walkRootSearch(
    root: DriveRoot,
    startDir: string,
    rootReal: string,
    needle: string,
    out: DriveFileEntry[],
  ): void {
    const visited = new Set<string>();
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_SEARCH_DEPTH || out.length >= MAX_SEARCH_RESULTS) return;
      let dirReal: string;
      try {
        dirReal = realpathSync(dir);
      } catch {
        return;
      }
      if (!isWithinDir(dirReal, rootReal) || visited.has(dirReal)) return;
      visited.add(dirReal);

      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }

      for (const name of names) {
        if (out.length >= MAX_SEARCH_RESULTS) return;
        if (SKIP_DIRS.has(name)) continue;

        const child = join(dir, name);
        let lst: Stats;
        let st: Stats;
        try {
          lst = lstatSync(child);
          st = lst.isSymbolicLink() ? statSync(child) : lst;
        } catch {
          continue;
        }

        const isDir = st.isDirectory();
        if (isDir && name.startsWith(".")) continue;
        if (!isDir && name === ".DS_Store") continue;

        let childReal: string;
        try {
          childReal = realpathSync(child);
        } catch {
          continue;
        }
        if (!isWithinDir(childReal, rootReal)) continue;

        const entry = this.buildEntry(root, rootReal, childReal, st);
        if (
          entry.name.toLowerCase().includes(needle) ||
          entry.relPath.toLowerCase().includes(needle)
        ) {
          out.push(entry);
        }

        if (isDir && depth < MAX_SEARCH_DEPTH) {
          walk(childReal, depth + 1);
        }
      }
    };

    walk(startDir, 0);
  }

  listDir(rootId?: string, relPath = "", query?: string): DriveFileEntry[] {
    const q = (query ?? "").trim().toLowerCase();

    // Cross-root search when rootId is "all" or omitted with a search query
    if (rootId === "all" || (!rootId && q)) {
      const results: DriveFileEntry[] = [];
      for (const root of this.listRoots()) {
        if (!existsSync(root.hostPath)) continue;
        let rootReal: string;
        try {
          rootReal = realpathSync(root.hostPath);
        } catch {
          continue;
        }
        if (q) {
          this.walkRootSearch(root, rootReal, rootReal, q, results);
        } else {
          // If rootId === "all" without query, list top-level entries across roots
          results.push(...this.listImmediateDir(root, rootReal, rootReal));
        }
      }
      return this.sortEntries(results);
    }

    const effectiveRootId = rootId || "workspace";
    const root = this.getRootOrThrow(effectiveRootId);
    const { rootReal, finalAbs } = this.resolveSafeCandidate(root, relPath);

    if (!existsSync(finalAbs)) {
      throw new DriveError(404, "NOT_FOUND", `Directory not found: ${effectiveRootId}/${relPath}`);
    }
    const st = statSync(finalAbs);
    if (!st.isDirectory()) {
      throw new DriveError(400, "NOT_A_DIRECTORY", `Path is not a directory: ${effectiveRootId}/${relPath}`);
    }

    if (q) {
      const results: DriveFileEntry[] = [];
      this.walkRootSearch(root, finalAbs, rootReal, q, results);
      return this.sortEntries(results);
    }

    return this.sortEntries(this.listImmediateDir(root, rootReal, finalAbs));
  }

  private listImmediateDir(root: DriveRoot, rootReal: string, dirAbs: string): DriveFileEntry[] {
    const out: DriveFileEntry[] = [];
    let names: string[];
    try {
      names = readdirSync(dirAbs);
    } catch {
      return out;
    }

    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const child = join(dirAbs, name);
      let lst: Stats;
      let st: Stats;
      try {
        lst = lstatSync(child);
        st = lst.isSymbolicLink() ? statSync(child) : lst;
      } catch {
        continue;
      }
      const isDir = st.isDirectory();
      if (isDir && name.startsWith(".")) continue;
      if (!isDir && name === ".DS_Store") continue;

      let childReal: string;
      try {
        childReal = realpathSync(child);
      } catch {
        continue;
      }
      if (!isWithinDir(childReal, rootReal)) continue;

      out.push(this.buildEntry(root, rootReal, childReal, st));
    }
    return out;
  }

  readFileText(
    rootId: string,
    relPath: string,
    maxBytes = DEFAULT_MAX_TEXT_BYTES,
  ): { content: string; sizeBytes: number; ext: string; relPath: string; rootId: string; access: "ro" | "rw" } {
    const resolved = this.resolvePath(rootId, relPath, false);
    if (!existsSync(resolved.abs)) {
      throw new DriveError(404, "NOT_FOUND", `File not found: ${resolved.rootId}/${resolved.rel}`);
    }
    const st = statSync(resolved.abs);
    if (!st.isFile()) {
      throw new DriveError(400, "NOT_A_FILE", `Path is a directory, not a file: ${resolved.rootId}/${resolved.rel}`);
    }

    const limit = Math.max(0, Math.floor(maxBytes));
    let content: string;
    if (st.size <= limit) {
      content = readFileSync(resolved.abs, "utf8");
    } else {
      const fd = openSync(resolved.abs, "r");
      try {
        const buf = Buffer.allocUnsafe(limit);
        const bytesRead = readSync(fd, buf, 0, limit, 0);
        content = buf.subarray(0, bytesRead).toString("utf8");
      } finally {
        closeSync(fd);
      }
    }

    return {
      content,
      sizeBytes: st.size,
      ext: extname(resolved.abs).toLowerCase(),
      relPath: resolved.rel,
      rootId: resolved.rootId,
      access: resolved.access,
    };
  }

  readFileBuffer(rootId: string, relPath: string): { buffer: Buffer; mime: string; name: string; ext: string } {
    const resolved = this.resolvePath(rootId, relPath, false);
    if (!existsSync(resolved.abs)) {
      throw new DriveError(404, "NOT_FOUND", `File not found: ${resolved.rootId}/${resolved.rel}`);
    }
    const st = statSync(resolved.abs);
    if (!st.isFile()) {
      throw new DriveError(400, "NOT_A_FILE", `Path is a directory, not a file: ${resolved.rootId}/${resolved.rel}`);
    }
    const ext = extname(resolved.abs).toLowerCase();
    return {
      buffer: readFileSync(resolved.abs),
      mime: getMimeType(ext),
      name: basename(resolved.abs),
      ext,
    };
  }

  writeFileText(rootId: string, relPath: string, content: string): DriveFileEntry {
    const resolved = this.resolvePath(rootId, relPath, true);
    if (!resolved.rel) {
      throw new DriveError(400, "INVALID_PATH", "File path cannot be empty or point to the drive root.");
    }
    if (existsSync(resolved.abs) && statSync(resolved.abs).isDirectory()) {
      throw new DriveError(400, "IS_A_DIRECTORY", `Cannot overwrite directory with file: ${resolved.rel}`);
    }
    atomicWriteText(resolved.abs, content);
    const root = this.getRootOrThrow(resolved.rootId);
    const rootReal = realpathSync(root.hostPath);
    const realFile = realpathSync(resolved.abs);
    return this.buildEntry(root, rootReal, realFile, statSync(realFile));
  }

  uploadBase64(rootId: string, relPath: string, dataBase64: string): DriveFileEntry {
    const resolved = this.resolvePath(rootId, relPath, true);
    if (!resolved.rel) {
      throw new DriveError(400, "INVALID_PATH", "Upload target path cannot be empty.");
    }
    if (existsSync(resolved.abs) && statSync(resolved.abs).isDirectory()) {
      throw new DriveError(400, "IS_A_DIRECTORY", `Cannot overwrite directory with uploaded file: ${resolved.rel}`);
    }
    const commaIdx = dataBase64.startsWith("data:") ? dataBase64.indexOf(",") : -1;
    const rawB64 = commaIdx >= 0 ? dataBase64.slice(commaIdx + 1) : dataBase64;
    const buffer = Buffer.from(rawB64.trim(), "base64");
    atomicWriteBuffer(resolved.abs, buffer);

    const root = this.getRootOrThrow(resolved.rootId);
    const rootReal = realpathSync(root.hostPath);
    const realFile = realpathSync(resolved.abs);
    return this.buildEntry(root, rootReal, realFile, statSync(realFile));
  }

  createFolder(rootId: string, relPath: string): DriveFileEntry {
    const resolved = this.resolvePath(rootId, relPath, true);
    if (!resolved.rel) {
      throw new DriveError(400, "INVALID_PATH", "Folder path cannot be empty.");
    }
    if (existsSync(resolved.abs) && !statSync(resolved.abs).isDirectory()) {
      throw new DriveError(409, "FILE_EXISTS", `A file already exists at: ${resolved.rel}`);
    }
    mkdirSync(resolved.abs, { recursive: true });
    const root = this.getRootOrThrow(resolved.rootId);
    const rootReal = realpathSync(root.hostPath);
    const realDir = realpathSync(resolved.abs);
    return this.buildEntry(root, rootReal, realDir, statSync(realDir));
  }

  deleteEntry(rootId: string, relPath: string): void {
    const root = this.getRootOrThrow(rootId);
    const { rootReal, lexicalAbs, finalAbs } = this.resolveSafeCandidate(root, relPath);

    if (root.access !== "rw") {
      throw new DriveError(
        403,
        "RO_ACCESS_DENIED",
        `Delete denied: "${root.label}" (${root.id}) is mounted read-only (ro).`,
      );
    }

    const rel = toPosixRel(rootReal, finalAbs);
    if (!rel || finalAbs === rootReal || lexicalAbs === rootReal) {
      throw new DriveError(403, "ROOT_PROTECTED", `Cannot delete drive root "${root.id}".`);
    }

    let lst: Stats;
    try {
      lst = lstatSync(lexicalAbs);
    } catch {
      throw new DriveError(404, "NOT_FOUND", `Entry not found: ${root.id}/${relPath}`);
    }

    if (lst.isSymbolicLink()) {
      unlinkSync(lexicalAbs);
      return;
    }

    rmSync(finalAbs, { recursive: true, force: false });
  }

  moveEntry(rootId: string, fromRel: string, toRel: string): DriveFileEntry {
    const from = this.resolvePath(rootId, fromRel, true);
    const to = this.resolvePath(rootId, toRel, true);

    if (!from.rel || !to.rel) {
      throw new DriveError(403, "ROOT_PROTECTED", "Cannot move drive root directory.");
    }
    if (!existsSync(from.abs)) {
      throw new DriveError(404, "NOT_FOUND", `Source entry not found: ${from.rootId}/${from.rel}`);
    }
    if (from.abs === to.abs) {
      const root = this.getRootOrThrow(from.rootId);
      const rootReal = realpathSync(root.hostPath);
      return this.buildEntry(root, rootReal, from.abs, statSync(from.abs));
    }
    if (isWithinDir(to.abs, from.abs)) {
      throw new DriveError(400, "INVALID_MOVE", "Cannot move a directory inside itself.");
    }

    mkdirSync(dirname(to.abs), { recursive: true });
    try {
      renameSync(from.abs, to.abs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EXDEV") {
        const st = statSync(from.abs);
        if (st.isFile()) {
          copyFileSync(from.abs, to.abs);
          unlinkSync(from.abs);
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    const root = this.getRootOrThrow(to.rootId);
    const rootReal = realpathSync(root.hostPath);
    const realDest = realpathSync(to.abs);
    return this.buildEntry(root, rootReal, realDest, statSync(realDest));
  }

  importDownload(sourcePath: string, suggestedName?: string): DriveFileEntry {
    if (typeof sourcePath !== "string" || !sourcePath.trim()) {
      throw new DriveError(400, "INVALID_PATH", "sourcePath is required.");
    }
    const srcAbs = resolve(expandTilde(sourcePath));
    if (!existsSync(srcAbs) || !statSync(srcAbs).isFile()) {
      throw new DriveError(404, "NOT_FOUND", `Download source file not found: ${srcAbs}`);
    }

    mkdirSync(this.paths.downloadsDir, { recursive: true });
    const rawName = (suggestedName?.trim() || basename(srcAbs))
      .replace(/\\/g, "/")
      .split("/")
      .pop()
      ?.replace(/\0/g, "")
      .trim();

    const safeBase = !rawName || rawName === "." || rawName === ".." ? "download.bin" : rawName;
    const ext = extname(safeBase);
    const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;

    let candidateName = safeBase;
    let destAbs = join(this.paths.downloadsDir, candidateName);
    let counter = 2;
    while (existsSync(destAbs)) {
      candidateName = `${stem}-${counter}${ext}`;
      destAbs = join(this.paths.downloadsDir, candidateName);
      counter++;
    }

    const tmpDest = `${destAbs}.${randomBytes(4).toString("hex")}.tmp`;
    copyFileSync(srcAbs, tmpDest);
    renameSync(tmpDest, destAbs);

    const root = this.getRootOrThrow("workspace");
    const rootReal = realpathSync(root.hostPath);
    const realDest = realpathSync(destAbs);
    return this.buildEntry(root, rootReal, realDest, statSync(realDest));
  }
}
