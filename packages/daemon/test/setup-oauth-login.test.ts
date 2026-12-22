import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDesktopSessionEnv, runProviderLogin } from "../src/setup/catalog.ts";

test("resolveDesktopSessionEnv preserves existing display vars and resolves Linux graphical session from bare daemon env", () => {
  const preserved = resolveDesktopSessionEnv({
    HOME: "/tmp",
    WAYLAND_DISPLAY: "wayland-custom",
    DISPLAY: ":9",
    XDG_RUNTIME_DIR: "/run/user/9999",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/9999/bus",
  });
  assert.equal(preserved.WAYLAND_DISPLAY, "wayland-custom");
  assert.equal(preserved.DISPLAY, ":9");

  // Bare systemd-like environment should never throw and should enrich on Linux desktops when available
  const bare = resolveDesktopSessionEnv({ HOME: process.env.HOME, PATH: process.env.PATH });
  assert.equal(bare.HOME, process.env.HOME);
});

test("runProviderLogin keeps stdin open, detects manual auth-code prompt (even without trailing newline), and completes when code is submitted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-oauth-stdin-"));
  try {
    // Mock CLI mimicking `agy login` manual code-entry flow (prints URL, prompts without newline, reads stdin)
    const mockCli = join(dir, "mock-agy");
    writeFileSync(
      mockCli,
      `#!/usr/bin/env node
process.stdout.write("Browser sign-in isn't available here; switching to manual code entry.\\n");
process.stdout.write("Open this URL in a browser to sign in with Google:\\n");
process.stdout.write("https://accounts.google.com/o/oauth2/auth?state=test123\\n");
process.stdout.write("Paste the authorization code (or full callback URL) and press Enter: ");
process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  if (buf.includes("\\n")) {
    const code = buf.trim();
    if (code === "valid-oauth-code-999") {
      process.stdout.write("Signed in successfully!\\n");
      process.exit(0);
    } else {
      process.stderr.write("Error: invalid code: " + code + "\\n");
      process.exit(1);
    }
  }
});
process.stdin.on("end", () => {
  process.stderr.write("Error: login cancelled: no authorization code was entered\\n");
  process.exit(1);
});
`,
      "utf8",
    );
    chmodSync(mockCli, 0o755);

    const urls: string[] = [];
    const prompts: string[] = [];
    let sendInputFn: ((v: string) => boolean) | null = null;

    const result = await runProviderLogin("agy", mockCli, {
      interactive: false,
      timeoutMs: 10_000,
      envOverride: { PATH: process.env.PATH, HOME: dir },
      onUrl: (u) => urls.push(u),
      onStdinReady: (fn) => {
        sendInputFn = fn;
      },
      onInputPrompt: (line) => {
        prompts.push(line);
        // Simulate user pasting code in the Web UI 50ms later
        setTimeout(() => {
          assert.ok(sendInputFn, "onStdinReady must register a stdin writer");
          const ok = sendInputFn!("valid-oauth-code-999");
          assert.equal(ok, true);
        }, 50);
      },
    });

    assert.equal(result.ok, true, `Expected login to succeed, got error: ${result.error}`);
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /accounts\.google\.com\/o\/oauth2\/auth/);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /Paste the authorization code/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
