import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pkgJsonPath = require.resolve("electron/package.json");
const electronDir = dirname(pkgJsonPath);
const { version } = require(pkgJsonPath);
const distDir = join(electronDir, "dist");
const pathTxt = join(electronDir, "path.txt");
const binPath = join(distDir, "electron");

if (existsSync(pathTxt) && existsSync(binPath)) {
  process.exit(0);
}

// First let electron's own install.js download the zip into ~/.cache/electron
try {
  execFileSync(process.execPath, [join(electronDir, "install.js")], {
    cwd: electronDir,
    stdio: "inherit",
  });
} catch {
  // continue to cache fallback
}

if (existsSync(pathTxt) && existsSync(binPath)) {
  process.exit(0);
}

// Node 26 + extract-zip workaround: locate cached zip and extract with system unzip
const cacheRoot = process.env.electron_config_cache ?? join(homedir(), ".cache", "electron");
const zipName = `electron-v${version}-${process.platform}-${process.arch}.zip`;

function findZip(dir, depth = 0) {
  if (!existsSync(dir) || depth > 3) return null;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (entry === zipName) return full;
    try {
      if (statSync(full).isDirectory()) {
        const hit = findZip(full, depth + 1);
        if (hit) return hit;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

const zipPath = findZip(cacheRoot);
if (!zipPath) {
  console.error(`[neev/desktop] Could not find cached ${zipName} under ${cacheRoot}`);
  process.exit(1);
}

console.log(`[neev/desktop] Extracting Electron v${version} from ${zipPath}…`);
mkdirSync(distDir, { recursive: true });
execFileSync("unzip", ["-oq", zipPath, "-d", distDir], { stdio: "inherit" });
writeFileSync(pathTxt, "electron", "utf8");
console.log(`[neev/desktop] Electron v${version} ready.`);
