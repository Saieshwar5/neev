/**
 * Linux `bwrap` Command Sandbox + Process-Group Leash + `InProcessNodeTransport`.
 *
 * Adopted from `perpetual-v1` (sandbox + jobs.ts process groups) and Neev's
 * `NodeTransport` seam (Pattern #16 & #21).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type {
  NodeCapability,
  NodeDescriptor,
  NodeTransport,
  ShellExecRequest,
  ShellExecResult,
} from "@neev/core";

let cachedBwrap: string | null | undefined;

export function findBwrap(): string | null {
  if (cachedBwrap !== undefined) return cachedBwrap;
  try {
    const out = execFileSync("which", ["bwrap"], { encoding: "utf8", timeout: 2000 }).trim();
    cachedBwrap = out && existsSync(out) ? out : null;
  } catch {
    cachedBwrap = null;
  }
  return cachedBwrap;
}

/** Kill an entire detached process group cleanly (SIGTERM → SIGKILL fallback). */
export function killProcessGroup(child: ChildProcess, graceMs = 1500): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
    }
  }, graceMs);
  timer.unref();
}

export function buildBwrapArgs(workDir: string, command: string): string[] {
  const args: string[] = [
    "--unshare-pid",
    "--die-with-parent",
    "--ro-bind", "/usr", "/usr",
    "--ro-bind", "/bin", "/bin",
    "--ro-bind", "/lib", "/lib",
  ];
  if (existsSync("/lib64")) args.push("--ro-bind", "/lib64", "/lib64");
  if (existsSync("/etc/resolv.conf")) args.push("--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf");
  if (existsSync("/etc/ssl")) args.push("--ro-bind", "/etc/ssl", "/etc/ssl");
  args.push(
    "--proc", "/proc",
    "--dev", "/dev",
    "--tmpfs", "/tmp",
    "--bind", workDir, "/workspace",
    "--chdir", "/workspace",
    "--clearenv",
    "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
    "--setenv", "HOME", "/workspace",
    "/bin/bash", "-lc", command,
  );
  return args;
}

export class InProcessNodeTransport implements NodeTransport {
  private workspaceDir: string;
  private capabilities: Set<NodeCapability>;
  private activeChildren = new Set<ChildProcess>();

  constructor(workspaceDir: string, caps: NodeCapability[] = ["local-shell", "home-ip"]) {
    this.workspaceDir = workspaceDir;
    this.capabilities = new Set(caps);
  }

  updateCapabilities(caps: NodeCapability[]): void {
    this.capabilities = new Set(caps);
  }

  describe(): NodeDescriptor {
    return {
      nodeId: "local-in-process",
      label: "Local Laptop Node (in-process)",
      transport: "in-process",
      online: true,
      capabilities: [...this.capabilities],
      lastSeenAt: Date.now(),
    };
  }

  has(cap: NodeCapability): boolean {
    return this.capabilities.has(cap);
  }

  reapAll(): void {
    for (const child of this.activeChildren) {
      killProcessGroup(child, 500);
    }
    this.activeChildren.clear();
  }

  execShell(req: ShellExecRequest): Promise<ShellExecResult> {
    const started = Date.now();
    const cwd = req.cwd ?? this.workspaceDir;
    const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 30_000, 1_000), 120_000);
    const bwrap = req.sandbox !== false ? findBwrap() : null;

    return new Promise((resolve) => {
      const cmd = bwrap ?? "/bin/bash";
      const args = bwrap ? buildBwrapArgs(cwd, req.command) : ["-lc", req.command];
      const child = spawn(cmd, args, {
        cwd: bwrap ? undefined : cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: bwrap ? undefined : { ...process.env, ...(req.env ?? {}) },
      });
      this.activeChildren.add(child);

      let stdout = "";
      let stderr = "";
      const MAX_BYTES = 128 * 1024;
      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < MAX_BYTES) stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < MAX_BYTES) stderr += chunk.toString("utf8");
      });

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child, 500);
      }, timeoutMs);

      child.once("close", (code) => {
        clearTimeout(timer);
        this.activeChildren.delete(child);
        resolve({
          ok: !timedOut && code === 0,
          exitCode: code,
          stdout: stdout.trimEnd(),
          stderr: timedOut ? `${stderr}\n[neev: command timed out after ${timeoutMs}ms]`.trim() : stderr.trimEnd(),
          sandboxed: Boolean(bwrap),
          durationMs: Date.now() - started,
        });
      });

      child.once("error", (err) => {
        clearTimeout(timer);
        this.activeChildren.delete(child);
        resolve({
          ok: false,
          exitCode: -1,
          stdout,
          stderr: err.message,
          sandboxed: Boolean(bwrap),
          durationMs: Date.now() - started,
        });
      });
    });
  }
}
