import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export interface ResolvedBinary {
  path: string;
  version: string;
  skippedShims: string[];
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a CLI binary cleanly across PATH and standard directories.
 * Automatically tests `--version` and skips broken wrapper shims
 * (such as mise shim recursion loops on Omarchy).
 */
export function resolveWorkingBinary(name: string): ResolvedBinary | null {
  const dirs = [
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
    join(homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/usr/bin",
  ];
  const seen = new Set<string>();
  const skippedShims: string[] = [];

  for (const dir of dirs) {
    const candidate = join(dir, name);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (!isExecutable(candidate)) continue;

    try {
      const out = execFileSync(candidate, ["--version"], {
        encoding: "utf8",
        timeout: 4_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const firstLine = out.trim().split("\n")[0]?.trim() ?? "installed";
      if (/mise ERROR|shim fallback recursion/i.test(firstLine)) {
        skippedShims.push(candidate);
        continue;
      }
      return { path: candidate, version: firstLine, skippedShims };
    } catch {
      skippedShims.push(candidate);
    }
  }
  return null;
}
