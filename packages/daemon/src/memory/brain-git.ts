/**
 * Git-Backed Brain Time-Travel (Letta Context Repositories Pattern).
 *
 * Maintains a tiny, isolated local Git repository at `~/neev/.brain-history/`
 * tracking clean copies of the agent's human-readable Markdown brain:
 *   ROLE.md, USER.md, COMPANY.md, MEMORY.md, DECISIONS.md, knowhow/*.md
 *
 * Why isolated inside `.brain-history`?
 *   - Never touches or collides with any user git repository in `~/neev`
 *   - Never tracks SQLite databases, secrets, or browser profiles
 *   - Enables instant 1-click diff & time-travel rollback from the Memory UI
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BrainHistoryCommit } from "@neev/core";
import { atomicWriteText, writeUserProfileText, type NeevPaths } from "../paths.ts";

const BRAIN_FILES: { name: string; pathOf: (p: NeevPaths) => string }[] = [
  { name: "ROLE.md", pathOf: (p) => p.roleMdPath },
  { name: "USER.md", pathOf: (p) => p.userMdPath },
  { name: "COMPANY.md", pathOf: (p) => p.companyMdPath },
  { name: "MEMORY.md", pathOf: (p) => p.memoryMdPath },
  { name: "DECISIONS.md", pathOf: (p) => p.decisionsMdPath },
];

function repoDir(paths: NeevPaths): string {
  return join(paths.home, ".brain-history");
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5_000,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Neev Brain",
      GIT_AUTHOR_EMAIL: "brain@neev.local",
      GIT_COMMITTER_NAME: "Neev Brain",
      GIT_COMMITTER_EMAIL: "brain@neev.local",
    },
  }).trim();
}

export function ensureBrainHistoryRepo(paths: NeevPaths): boolean {
  try {
    const dir = repoDir(paths);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(join(dir, ".git"))) {
      runGit(dir, ["init", "-q"]);
      runGit(dir, ["config", "user.name", "Neev Brain"]);
      runGit(dir, ["config", "user.email", "brain@neev.local"]);
    }
    return true;
  } catch {
    return false;
  }
}

function mirrorBrainToRepo(paths: NeevPaths, dir: string): void {
  for (const f of BRAIN_FILES) {
    const src = f.pathOf(paths);
    const dst = join(dir, f.name);
    if (existsSync(src)) {
      cpSync(src, dst, { force: true });
    }
  }
  const khDst = join(dir, "knowhow");
  if (existsSync(paths.knowhowDir)) {
    mkdirSync(khDst, { recursive: true });
    for (const entry of readdirSync(paths.knowhowDir)) {
      if (entry.endsWith(".md")) {
        cpSync(join(paths.knowhowDir, entry), join(khDst, entry), { force: true });
      }
    }
    const sitesSrc = join(paths.knowhowDir, "sites");
    if (existsSync(sitesSrc)) {
      const sitesDst = join(khDst, "sites");
      mkdirSync(sitesDst, { recursive: true });
      for (const entry of readdirSync(sitesSrc)) {
        if (entry.endsWith(".md")) {
          cpSync(join(sitesSrc, entry), join(sitesDst, entry), { force: true });
        }
      }
    }
  }
}

/** Commit a clean point-in-time snapshot of the Markdown brain if anything changed. */
export function commitBrainSnapshot(paths: NeevPaths, message: string): BrainHistoryCommit | null {
  if (!ensureBrainHistoryRepo(paths)) return null;
  const dir = repoDir(paths);
  try {
    mirrorBrainToRepo(paths, dir);
    runGit(dir, ["add", "-A"]);
    const status = runGit(dir, ["status", "--porcelain"]);
    if (!status) return null;
    const safeMsg = message.replace(/\s+/g, " ").trim().slice(0, 120) || "brain snapshot";
    runGit(dir, ["commit", "-q", "-m", safeMsg]);
    const head = runGit(dir, ["log", "-n", "1", "--format=%h|%cI|%s"]);
    const [sha, date, msg] = head.split("|");
    return sha ? { sha, date: date ?? new Date().toISOString(), message: msg ?? safeMsg } : null;
  } catch {
    return null;
  }
}

export function listBrainHistory(paths: NeevPaths, limit = 20): BrainHistoryCommit[] {
  const dir = repoDir(paths);
  if (!existsSync(join(dir, ".git"))) return [];
  try {
    const out = runGit(dir, ["log", "-n", String(Math.max(1, Math.min(limit, 50))), "--format=%h|%cI|%s"]);
    if (!out) return [];
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const idx1 = line.indexOf("|");
        const idx2 = line.indexOf("|", idx1 + 1);
        return {
          sha: line.slice(0, idx1),
          date: line.slice(idx1 + 1, idx2),
          message: line.slice(idx2 + 1),
        };
      });
  } catch {
    return [];
  }
}

export function restoreBrainSnapshot(paths: NeevPaths, sha: string): { ok: boolean; restoredFiles: string[]; error?: string } {
  const cleanSha = sha.trim();
  if (!/^[a-f0-9]{6,40}$/i.test(cleanSha)) {
    return { ok: false, restoredFiles: [], error: "Invalid commit hash" };
  }
  const dir = repoDir(paths);
  if (!existsSync(join(dir, ".git"))) {
    return { ok: false, restoredFiles: [], error: "No brain history repository found yet" };
  }
  try {
    // Save current state first so even a restore is reversible!
    commitBrainSnapshot(paths, `pre-restore backup before reverting to ${cleanSha}`);
    const tmpExport = join(dir, ".restore-tmp");
    rmSync(tmpExport, { recursive: true, force: true });
    mkdirSync(tmpExport, { recursive: true });
    const filesOut = runGit(dir, ["ls-tree", "-r", "--name-only", cleanSha]);
    const files = filesOut.split("\n").filter(Boolean);
    const restoredFiles: string[] = [];

    for (const rel of files) {
      const content = runGit(dir, ["show", `${cleanSha}:${rel}`]);
      if (rel === "USER.md") {
        writeUserProfileText(paths, content);
        restoredFiles.push(rel);
      } else if (rel === "ROLE.md") {
        atomicWriteText(paths.roleMdPath, content);
        restoredFiles.push(rel);
      } else if (rel === "COMPANY.md") {
        atomicWriteText(paths.companyMdPath, content);
        restoredFiles.push(rel);
      } else if (rel === "MEMORY.md") {
        atomicWriteText(paths.memoryMdPath, content);
        restoredFiles.push(rel);
      } else if (rel === "DECISIONS.md") {
        atomicWriteText(paths.decisionsMdPath, content);
        restoredFiles.push(rel);
      } else if (rel.startsWith("knowhow/") && rel.endsWith(".md") && !rel.includes("..")) {
        atomicWriteText(join(paths.home, rel), content);
        restoredFiles.push(rel);
      }
    }
    rmSync(tmpExport, { recursive: true, force: true });
    commitBrainSnapshot(paths, `restored brain snapshot ${cleanSha}`);
    return { ok: true, restoredFiles };
  } catch (err) {
    return { ok: false, restoredFiles: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export function getBrainCommitDiff(paths: NeevPaths, sha: string): string {
  const cleanSha = sha.trim();
  if (!/^[a-f0-9]{6,40}$/i.test(cleanSha)) return "";
  const dir = repoDir(paths);
  if (!existsSync(join(dir, ".git"))) return "";
  try {
    return runGit(dir, ["show", "--stat", "--patch", cleanSha]).slice(0, 8_000);
  } catch {
    return "";
  }
}

export function readBrainFileAtCommit(paths: NeevPaths, sha: string, relFile: string): string | null {
  const cleanSha = sha.trim();
  if (!/^[a-f0-9]{6,40}$/i.test(cleanSha) || relFile.includes("..")) return null;
  const dir = repoDir(paths);
  if (!existsSync(join(dir, ".git"))) return null;
  try {
    return runGit(dir, ["show", `${cleanSha}:${relFile}`]);
  } catch {
    return existsSync(join(paths.home, relFile)) ? readFileSync(join(paths.home, relFile), "utf8") : null;
  }
}
