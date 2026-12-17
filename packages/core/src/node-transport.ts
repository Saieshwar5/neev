/**
 * NodeTransport Seam (Pattern #21).
 *
 * Separates the Authoritative Brain (`neevd`) from Local Machine Capabilities
 * (`neev-node`: residential real Chromium browser, GPU/CAD apps, local bwrap
 * shell, and locally authenticated BYOS CLIs).
 *
 * - In v0.1: `InProcessNodeTransport` runs inside `neevd` with zero network hop.
 * - In v0.2+: `RemoteWssNodeTransport` runs over outbound encrypted WSS / Tailscale
 *   with zero rewrite of runners, browser driver, or UI.
 */

export type NodeCapability =
  | "browser"
  | "gpu"
  | "cad"
  | "local-shell"
  | "byos-agy"
  | "byos-codex"
  | "byos-claude"
  | "home-ip";

export type ExecutionLocality = "anywhere" | "local-node-only";

export interface NodeDescriptor {
  nodeId: string;
  label: string;
  transport: "in-process" | "wss-tailscale";
  online: boolean;
  capabilities: NodeCapability[];
  lastSeenAt: number;
}

export interface ShellExecRequest {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  sandbox?: boolean;
  env?: Record<string, string>;
}

export interface ShellExecResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  sandboxed: boolean;
  durationMs: number;
}

export interface NodeTransport {
  describe(): NodeDescriptor;
  has(cap: NodeCapability): boolean;
  execShell(req: ShellExecRequest): Promise<ShellExecResult>;
}
