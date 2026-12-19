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
  type FSWatcher,
  type Stats,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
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

export type ResolvedLocalReference =
  | {
      kind: "file";
      rootId: string;
      rootLabel: string;
      relPath: string;
      name: string;
      ext: string;
      sizeBytes: number;
      access: "ro" | "rw";
    }
  | {
      kind: "article";
      articleId: string;
      name: string;
    };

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

const SECRET_EXACT_NAMES = new Set([
  ".env",
  "secrets.json",
  "vault.enc.json",
  ".npmrc",
  ".netrc",
  ".pypirc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "credentials.json",
  "service-account.json",
  "token.json",
]);

const SAFE_ENV_SAMPLES = new Set([".env.example", ".env.sample", ".env.template", ".env.dist"]);

/** Returns true if a file path looks like a local secret/credential file that must never be exposed to prompts or uploads. */
export function isSecretFileName(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
  for (const seg of parts) {
    const lower = seg.toLowerCase();
    if (lower === ".ssh" || lower === ".gnupg" || lower === ".aws") return true;
  }
  const base = (parts[parts.length - 1] ?? "").toLowerCase();
  if (!base) return false;
  if (SAFE_ENV_SAMPLES.has(base)) return false;
  if (SECRET_EXACT_NAMES.has(base)) return true;
  if (base.startsWith(".env.")) return true;
  if (/\.(pem|key|p12|pfx|jks|keystore)$/i.test(base)) return true;
  return false;
}

export function assertNotSecretFile(relPath: string): void {
  if (isSecretFileName(relPath)) {
    throw new DriveError(
      403,
      "SECRET_FILE_BLOCKED",
      `Access blocked by Neev secret-file guard: "${relPath}" looks like a private key or credential file.`,
    );
  }
}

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

  /**
   * Smart unified resolver across `workspace`, legacy `files`, and any mounted root.
   * Accepts `workspace/inbox/doc.pdf`, `files/contract.pdf`, `mnt_xxx/a.md`, or a bare relative path
   * (`inbox/doc.pdf` or `contract.pdf`). When reading and not found in `preferredRootId` (default `workspace`),
   * automatically falls back to `files` so legacy and new paths work seamlessly together.
   */
  resolveAnyPath(
    pathOrRel: string,
    preferredRootId?: string,
    requireWrite = false,
  ): ResolvedDrivePath {
    const cleaned = pathOrRel.replace(/\\/g, "/").trim().replace(/^\/+/, "");
    const knownRootIds = new Set(this.listRoots().map((r) => r.id));

    let explicitRoot = preferredRootId?.trim() || undefined;
    let rel = cleaned;

    // Strip leading rootId prefix if embedded in path (e.g. "workspace/inbox/a.pdf" or "files/bom.csv")
    if (!explicitRoot) {
      const slashIdx = cleaned.indexOf("/");
      if (slashIdx > 0) {
        const prefix = cleaned.slice(0, slashIdx);
        if (knownRootIds.has(prefix)) {
          explicitRoot = prefix;
          rel = cleaned.slice(slashIdx + 1);
        }
      }
    } else if (cleaned.startsWith(`${explicitRoot}/`)) {
      rel = cleaned.slice(explicitRoot.length + 1);
    }

    if (explicitRoot) {
      return this.resolvePath(explicitRoot, rel, requireWrite);
    }

    const wsResolved = this.resolvePath("workspace", rel, requireWrite);
    if (requireWrite || existsSync(wsResolved.abs)) {
      return wsResolved;
    }

    // Read fallback to legacy `files` root so existing files like `founder-contract.pdf` or `steel-bottle/` still resolve
    const legacyResolved = this.resolvePath("files", rel, false);
    if (existsSync(legacyResolved.abs)) {
      return legacyResolved;
    }

    return wsResolved;
  }

  /**
   * Smart read-only resolver for in-chat document/file links and inline filename references.
   * Safely resolves `file://...`, absolute host paths inside Neev Drive/mounts/articles,
   * `/view/<root>/<rel>`, `/api/files/raw?root=...&path=...`, relative workspace paths
   * (`docs/bengaluru-ai-jobs.csv`), and bare filenames (`bengaluru-ai-jobs.csv`) while
   * strictly enforcing Drive root containment and the secret-file guard.
   */
  resolveLocalReference(rawInput: string): ResolvedLocalReference {
    const trimmed = typeof rawInput === "string" ? rawInput.trim() : "";
    if (!trimmed) {
      throw new DriveError(400, "INVALID_PATH", "File path is required.");
    }
    if (trimmed.includes("\0")) {
      throw new DriveError(403, "PATH_TRAVERSAL", "Invalid path: null byte is forbidden.");
    }

    const toFileRef = (resolved: ResolvedDrivePath): ResolvedLocalReference => {
      assertNotSecretFile(resolved.rel);
      if (!existsSync(resolved.abs)) {
        throw new DriveError(404, "NOT_FOUND", `File not found in Neev Drive: ${resolved.rootId}/${resolved.rel}`);
      }
      const st = statSync(resolved.abs);
      if (!st.isFile()) {
        throw new DriveError(400, "NOT_A_FILE", `Path is a directory, not a file: ${resolved.rootId}/${resolved.rel}`);
      }
      const name = basename(resolved.abs);
      return {
        kind: "file",
        rootId: resolved.rootId,
        rootLabel: resolved.rootLabel,
        relPath: resolved.rel,
        name,
        ext: extname(name).toLowerCase(),
        sizeBytes: st.size,
        access: resolved.access,
      };
    };

    const stripHash = (s: string): string => {
      const idx = s.indexOf("#");
      return idx >= 0 ? s.slice(0, idx) : s;
    };

    // 1. Local raw download URL: (/api/files/raw?root=...&path=...)
    const rawApiMatch = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/api\/files\/raw\?(.+)$/i.exec(
      stripHash(trimmed),
    );
    if (rawApiMatch) {
      const qs = new URLSearchParams(rawApiMatch[1]!);
      const rootId = (qs.get("root") || "workspace").trim();
      const relPath = (qs.get("path") || "").trim();
      if (!relPath) {
        throw new DriveError(400, "INVALID_PATH", "Missing file path in raw URL.");
      }
      return toFileRef(this.resolvePath(rootId, relPath, false));
    }

    // 2. Local viewer URL: (/view/:rootId/* with optional local daemon origin)
    const noHash = stripHash(trimmed);
    const noQuery = noHash.includes("?") ? noHash.slice(0, noHash.indexOf("?")) : noHash;
    const viewMatch = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/view\/([^/]+)\/(.+)$/i.exec(noQuery);
    if (viewMatch) {
      let rootId: string;
      let relPath: string;
      try {
        rootId = decodeURIComponent(viewMatch[1]!);
        relPath = viewMatch[2]!
          .split("/")
          .map((seg) => decodeURIComponent(seg))
          .join("/");
      } catch {
        throw new DriveError(400, "INVALID_PATH", "Malformed URI encoding in viewer path.");
      }
      if (/(^|[\\/])\.\.([\\/]|$)/.test(viewMatch[2]!) || /(^|[\\/])\.\.([\\/]|$)/.test(relPath)) {
        throw new DriveError(403, "PATH_TRAVERSAL", "Path traversal denied.");
      }
      return toFileRef(this.resolvePath(rootId, relPath, false));
    }

    // 3. Convert file:// URLs into host paths
    let candidate = noQuery;
    if (/^file:\/\//i.test(candidate)) {
      try {
        candidate = fileURLToPath(candidate);
      } catch {
        try {
          candidate = decodeURIComponent(candidate.replace(/^file:\/\/(?:localhost)?/i, ""));
        } catch {
          candidate = candidate.replace(/^file:\/\/(?:localhost)?/i, "");
        }
      }
    } else if (/^\/files\/(.+)$/i.test(candidate)) {
      // Handle legacy `/files/<rel>` URLs
      const legacyRel = candidate.slice("/files/".length);
      try {
        candidate = legacyRel
          .split("/")
          .map((seg) => decodeURIComponent(seg))
          .join("/");
      } catch {
        candidate = legacyRel;
      }
      candidate = `files/${candidate}`;
    }

    candidate = expandTilde(candidate.trim());
    if (!candidate) {
      throw new DriveError(400, "INVALID_PATH", "File path is required.");
    }

    // 4. Absolute host path — must reside inside Neev articlesDir or a registered Drive root
    if (isAbsolute(candidate)) {
      const lexicalAbs = resolve(candidate);
      const existsOnDisk = existsSync(lexicalAbs);
      let canon = lexicalAbs;
      if (existsOnDisk) {
        try {
          canon = realpathSync(lexicalAbs);
        } catch {
          canon = lexicalAbs;
        }
      }

      // Check Neev Articles directory first (e.g. ~/neev/articles/art_...html)
      if (existsSync(this.paths.articlesDir)) {
        const articlesReal = realpathSync(this.paths.articlesDir);
        if (isWithinDir(canon, articlesReal)) {
          if (!existsOnDisk || !statSync(canon).isFile()) {
            throw new DriveError(404, "NOT_FOUND", `Article not found: ${basename(canon)}`);
          }
          const name = basename(canon);
          if (extname(name).toLowerCase() === ".html") {
            return {
              kind: "article",
              articleId: basename(name, ".html"),
              name,
            };
          }
        }
      }

      // Check registered Drive roots (`workspace`, `files`, and mounted folders)
      let matchedRootForMissing = false;
      for (const root of this.listRoots()) {
        if (!existsSync(root.hostPath)) continue;
        let rootReal: string;
        try {
          rootReal = realpathSync(root.hostPath);
        } catch {
          continue;
        }
        if (isWithinDir(canon, rootReal)) {
          const rel = toPosixRel(rootReal, canon);
          assertNotSecretFile(rel);
          if (!existsOnDisk) {
            matchedRootForMissing = true;
            break;
          }
          const resolved = this.resolvePath(root.id, rel, false);
          return toFileRef(resolved);
        }
      }

      if (matchedRootForMissing) {
        throw new DriveError(404, "NOT_FOUND", `File not found in Neev Drive: ${basename(lexicalAbs)}`);
      }
      if (isSecretFileName(canon)) {
        throw new DriveError(
          403,
          "SECRET_FILE_BLOCKED",
          `Access blocked by Neev secret-file guard: "${basename(canon)}" looks like a private key or credential file.`,
        );
      }
      throw new DriveError(
        403,
        "OUTSIDE_DRIVE",
        `Path "${basename(lexicalAbs)}" is outside Neev Drive and your mounted folders.`,
      );
    }

    // 5. Relative path or bare filename
    const unified = candidate.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    if (!unified || /(^|\/)\.\.(\/|$)/.test(unified)) {
      throw new DriveError(403, "PATH_TRAVERSAL", `Path traversal denied: "${candidate}".`);
    }
    assertNotSecretFile(unified);

    // Check article reference (e.g. `art_singularity-...html` or `articles/art_...html`)
    const articleRel = unified.startsWith("articles/") ? unified.slice("articles/".length) : unified;
    if (/^art_[a-zA-Z0-9_-]+\.html$/i.test(articleRel) && existsSync(this.paths.articlesDir)) {
      const articleAbs = resolve(this.paths.articlesDir, articleRel);
      const articlesReal = realpathSync(this.paths.articlesDir);
      if (isWithinDir(articleAbs, articlesReal) && existsSync(articleAbs) && statSync(articleAbs).isFile()) {
        return {
          kind: "article",
          articleId: basename(articleAbs, ".html"),
          name: basename(articleAbs),
        };
      }
    }

    // Direct lookup across workspace, explicit root prefix (`files/...`, `mnt_xxx/...`), and legacy `files`
    try {
      const direct = this.resolveAnyPath(unified, undefined, false);
      if (existsSync(direct.abs) && statSync(direct.abs).isFile()) {
        return toFileRef(direct);
      }
    } catch (err) {
      if (err instanceof DriveError && (err.code === "SECRET_FILE_BLOCKED" || err.code === "PATH_TRAVERSAL")) {
        throw err;
      }
    }

    // Direct lookup across mounted folders
    for (const root of this.listRoots()) {
      if (root.builtin) continue;
      try {
        const mounted = this.resolvePath(root.id, unified, false);
        if (existsSync(mounted.abs) && statSync(mounted.abs).isFile()) {
          return toFileRef(mounted);
        }
      } catch {
        // continue searching other roots
      }
    }

    // Smart search across all roots by exact path-suffix or exact bare filename
    const normNeedle = unified.replace(/^neev\/(?:workspace|files)\//i, "").toLowerCase();
    const baseNeedle = basename(normNeedle);
    const isBareName = !normNeedle.includes("/");
    if (baseNeedle) {
      const candidates = this.listDir("all", "", baseNeedle).filter(
        (e) => e.kind === "file" && !isSecretFileName(e.relPath),
      );
      const rootRank = (rootId: string) => (rootId === "workspace" ? 0 : rootId === "files" ? 1 : 2);
      const scored = candidates
        .map((e) => {
          const relLower = e.relPath.toLowerCase();
          const nameLower = e.name.toLowerCase();
          if (relLower === normNeedle || relLower.endsWith(`/${normNeedle}`)) {
            return { entry: e, tier: 0 };
          }
          if (isBareName && nameLower === baseNeedle) {
            return { entry: e, tier: 1 };
          }
          return null;
        })
        .filter((x): x is { entry: DriveFileEntry; tier: number } => x !== null)
        .sort((a, b) => {
          if (a.tier !== b.tier) return a.tier - b.tier;
          const rDiff = rootRank(a.entry.rootId) - rootRank(b.entry.rootId);
          if (rDiff !== 0) return rDiff;
          return b.entry.mtimeMs - a.entry.mtimeMs;
        });

      const best = scored[0]?.entry;
      if (best) {
        return {
          kind: "file",
          rootId: best.rootId,
          rootLabel: best.rootLabel,
          relPath: best.relPath,
          name: best.name,
          ext: best.ext,
          sizeBytes: best.sizeBytes,
          access: best.access,
        };
      }
    }

    throw new DriveError(404, "NOT_FOUND", `File not found in Neev Drive: ${candidate}`);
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
    opts?: { allowSecret?: boolean },
  ): { content: string; sizeBytes: number; ext: string; relPath: string; rootId: string; access: "ro" | "rw" } {
    const resolved = this.resolvePath(rootId, relPath, false);
    if (!opts?.allowSecret) assertNotSecretFile(resolved.rel);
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

  /** Line-range reader for large text/CSV/code files without truncating at fixed byte caps. */
  readFileLines(
    rootId: string,
    relPath: string,
    opts: { startLine?: number; endLine?: number; maxChars?: number } = {},
  ): {
    content: string;
    startLine: number;
    endLine: number;
    totalLines: number;
    truncated: boolean;
    sizeBytes: number;
    ext: string;
    relPath: string;
    rootId: string;
  } {
    const file = this.readFileText(rootId, relPath, DEFAULT_MAX_TEXT_BYTES);
    const lines = file.content.split(/\r?\n/);
    const totalLines = lines.length;
    const start = Math.max(1, Math.min(totalLines, Math.floor(opts.startLine ?? 1)));
    const defaultEnd = Math.min(totalLines, start + 249);
    const end = Math.max(start, Math.min(totalLines, Math.floor(opts.endLine ?? defaultEnd)));
    const maxChars = Math.max(1000, opts.maxChars ?? 36_000);

    const slice = lines.slice(start - 1, end);
    let out = slice.map((line, i) => `${start + i}: ${line}`).join("\n");
    let truncated = end < totalLines;
    if (out.length > maxChars) {
      out = out.slice(0, maxChars);
      truncated = true;
    }
    return {
      content: out,
      startLine: start,
      endLine: end,
      totalLines,
      truncated,
      sizeBytes: file.sizeBytes,
      ext: file.ext,
      relPath: file.relPath,
      rootId: file.rootId,
    };
  }

  /** Surgical exact search-and-replace inside an existing text file (atomic write, returns previous content for Undo). */
  editFileText(
    rootId: string,
    relPath: string,
    oldText: string,
    newText: string,
    replaceAll = false,
  ): { entry: DriveFileEntry; replacements: number; beforeContent: string } {
    const resolved = this.resolvePath(rootId, relPath, true);
    assertNotSecretFile(resolved.rel);
    if (!existsSync(resolved.abs) || !statSync(resolved.abs).isFile()) {
      throw new DriveError(404, "NOT_FOUND", `File not found: ${resolved.rootId}/${resolved.rel}`);
    }
    if (!oldText) {
      throw new DriveError(400, "INVALID_EDIT", "oldText must be a non-empty string.");
    }
    const beforeContent = readFileSync(resolved.abs, "utf8");
    const firstIdx = beforeContent.indexOf(oldText);
    if (firstIdx < 0) {
      throw new DriveError(409, "EDIT_TARGET_NOT_FOUND", `Could not find target snippet in ${resolved.rootId}/${resolved.rel}.`);
    }

    let nextContent: string;
    let replacements = 0;
    if (replaceAll) {
      const parts = beforeContent.split(oldText);
      replacements = parts.length - 1;
      nextContent = parts.join(newText);
    } else {
      const secondIdx = beforeContent.indexOf(oldText, firstIdx + oldText.length);
      if (secondIdx >= 0) {
        throw new DriveError(
          409,
          "EDIT_TARGET_AMBIGUOUS",
          `Target snippet appears multiple times in ${resolved.rootId}/${resolved.rel}. Include more surrounding context or set replaceAll=true.`,
        );
      }
      replacements = 1;
      nextContent = beforeContent.slice(0, firstIdx) + newText + beforeContent.slice(firstIdx + oldText.length);
    }

    atomicWriteText(resolved.abs, nextContent);
    const root = this.getRootOrThrow(resolved.rootId);
    const rootReal = realpathSync(root.hostPath);
    const realFile = realpathSync(resolved.abs);
    return {
      entry: this.buildEntry(root, rootReal, realFile, statSync(realFile)),
      replacements,
      beforeContent,
    };
  }

  readFileBuffer(
    rootId: string,
    relPath: string,
    opts?: { allowSecret?: boolean },
  ): { buffer: Buffer; mime: string; name: string; ext: string } {
    const resolved = this.resolvePath(rootId, relPath, false);
    if (!opts?.allowSecret) assertNotSecretFile(resolved.rel);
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

  /**
   * Watch `workspace/` (and legacy `files/`) for external disk changes (CLI edits, user edits in IDE)
   * and invoke `onChange` after a 350ms debounce so UI & FTS5 content index stay live.
   */
  startWatcher(onChange: (rootId: string, relPath?: string) => void): () => void {
    const watchers: FSWatcher[] = [];
    const timers = new Map<string, ReturnType<typeof setTimeout>>();

    const schedule = (rootId: string, filename?: string | Buffer | null) => {
      const rel = typeof filename === "string" ? filename.replace(/\\/g, "/") : "";
      if (rel && (rel.endsWith(".tmp") || rel.includes("node_modules/") || rel.includes(".git/"))) return;
      const key = `${rootId}:${rel}`;
      const existing = timers.get(key);
      if (existing) clearTimeout(existing);
      const t = setTimeout(() => {
        timers.delete(key);
        onChange(rootId, rel || undefined);
      }, 350);
      t.unref?.();
      timers.set(key, t);
    };

    const watchDir = (rootId: string, dir: string) => {
      if (!existsSync(dir)) return;
      try {
        const w = watch(dir, { recursive: true }, (_ev, filename) => schedule(rootId, filename));
        w.on("error", () => {});
        watchers.push(w);
      } catch {
        // Fallback: watch top-level & standard subdirs if recursive fs.watch is unsupported on this OS
        try {
          const w = watch(dir, (_ev, filename) => schedule(rootId, filename));
          w.on("error", () => {});
          watchers.push(w);
        } catch {
          // ignore
        }
      }
    };

    watchDir("workspace", this.paths.workspaceDir);
    watchDir("files", this.paths.filesDir);

    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
    };
  }
}
