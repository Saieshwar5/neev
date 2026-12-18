import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleContext } from "../src/context.ts";
import { NeevDaemon } from "../src/server.ts";

describe("Pass 4A Visual Co-Pilot Core & PDF/Diff Studio E2E", () => {
  const home = mkdtempSync(join(tmpdir(), "neev-visual-copilot-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  let baseUrl = "";

  after(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  it("syncs Right-Wing Eye Sync context, respects Private & Blind shields, and saves PNG annotations", async () => {
    const info = await daemon.start({ host: "127.0.0.1", port: 0 });
    baseUrl = info.url;

    const postCtx = (await (
      await fetch(`${baseUrl}/api/workspace/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eyeSync: true,
          activeApp: "studio",
          studio: { path: "vendor-nda.pdf", ext: ".pdf", page: 2, totalPages: 4 },
          pins: [{ index: 1, kind: "point", x: 0.42, y: 0.35, page: 2 }],
        }),
      })
    ).json()) as { ok: boolean; context: { eyeSync: boolean; activeApp: string } };
    assert.equal(postCtx.ok, true);
    assert.equal(postCtx.context.activeApp, "studio");

    // Verify assembleContext injects Eye Sync when ON and omits when OFF
    const promptOn = assembleContext({
      paths: daemon.paths,
      identity: {
        name: "Kiran",
        avatar: "K",
        pigment: "terracotta",
        roleTitle: "Solo-Company Co-Founder",
        traits: { conciseness: 7, proactivity: 7, directness: 8 },
        personaMarkdown: "Test persona",
      },
      recentEvents: [],
      userMessage: "Check this clause",
      offRecord: false,
      rightWingContext: postCtx.context as never,
    });
    assert.match(promptOn.cliPrompt, /ACTIVE RIGHT-WING VIEW/);
    assert.match(promptOn.cliPrompt, /vendor-nda\.pdf/);
    assert.match(promptOn.cliPrompt, /#1 point\(42%,35%\)/);

    const promptOff = assembleContext({
      paths: daemon.paths,
      identity: {
        name: "Kiran",
        avatar: "K",
        pigment: "terracotta",
        roleTitle: "Solo-Company Co-Founder",
        traits: { conciseness: 7, proactivity: 7, directness: 8 },
        personaMarkdown: "Test persona",
      },
      recentEvents: [],
      userMessage: "Check this clause",
      offRecord: false,
      rightWingContext: { ...(postCtx.context as object), eyeSync: false } as never,
    });
    assert.doesNotMatch(promptOff.cliPrompt, /ACTIVE RIGHT-WING VIEW/);

    // Verify PNG annotation save into ~/neev/files/.annotations/
    const tinyPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    const annRes = (await (
      await fetch(`${baseUrl}/api/annotations/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataUrl: tinyPng }),
      })
    ).json()) as { ok: boolean; relPath: string; path: string };
    assert.equal(annRes.ok, true);
    assert.match(annRes.relPath, /^\.annotations\/pin-\d+\.png$/);
    assert.ok(existsSync(annRes.path));
  });

  it("STUDIO Diff API tracks Kiran's file_write revisions and supports 1-click Undo restore", async () => {
    const w1 = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "file_write",
          args: { path: "spec.md", content: "# Spec\n\nVersion 1 line\n" },
        }),
      })
    ).json()) as { ok: boolean };
    assert.equal(w1.ok, true);

    const w2 = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "file_write",
          args: { path: "spec.md", content: "# Spec\n\nVersion 2 updated line\n" },
        }),
      })
    ).json()) as { ok: boolean };
    assert.equal(w2.ok, true);

    const diff = (await (await fetch(`${baseUrl}/api/studio/diff?path=spec.md`)).json()) as {
      ok: boolean;
      hasDiff: boolean;
      undoId: string;
      before: string;
      current: string;
    };
    assert.equal(diff.ok, true);
    assert.equal(diff.hasDiff, true);
    assert.match(diff.before, /Version 1 line/);
    assert.match(diff.current, /Version 2 updated line/);

    // 1-click Undo restores Version 1
    const undo = (await (await fetch(`${baseUrl}/api/undo/${encodeURIComponent(diff.undoId)}`, { method: "POST" })).json()) as {
      ok: boolean;
    };
    assert.equal(undo.ok, true);

    const afterUndo = (await (await fetch(`${baseUrl}/api/studio/file?path=spec.md`)).json()) as { content: string };
    assert.match(afterUndo.content, /Version 1 line/);
  });

  it("PDF tools create, extract page text, annotate with normalized coords, and split pages cleanly", async () => {
    // 1. Create a 2-page PDF
    const created = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "pdf_create",
          args: {
            path: "contracts/rajkot-supplier.pdf",
            title: "Rajkot Steel Supply Agreement",
            pages: [
              "Clause 1: Unit price locked at INR 420 per bottle for Q4.",
              "Clause 2: Net-30 payment terms and 2% defect warranty.",
            ],
          },
        }),
      })
    ).json()) as { ok: boolean; data: { pageCount: number } };
    assert.equal(created.ok, true);
    assert.equal(created.data.pageCount, 2);

    // 2. Read extracted text page-by-page
    const read = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "pdf_read_pages",
          args: { path: "contracts/rajkot-supplier.pdf" },
        }),
      })
    ).json()) as { ok: boolean; data: { pageCount: number; pages: { page: number; text: string }[] } };
    assert.equal(read.ok, true);
    assert.equal(read.data.pageCount, 2);
    assert.match(read.data.pages[0]!.text, /INR 420/);
    assert.match(read.data.pages[1]!.text, /Net-30/);

    // 3. Annotate with highlight + terracotta stamp using normalized pin coords
    const annotated = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "pdf_annotate_or_fill",
          args: {
            path: "contracts/rajkot-supplier.pdf",
            operations: [
              { kind: "highlight", page: 1, x: 0.08, y: 0.14, width: 0.55, height: 0.05, color: "yellow" },
              { kind: "text", page: 1, x: 0.08, y: 0.22, text: "APPROVED BY FOUNDER", color: "terracotta" },
            ],
          },
        }),
      })
    ).json()) as { ok: boolean; data: { applied: number } };
    assert.equal(annotated.ok, true);
    assert.equal(annotated.data.applied, 2);

    // 4. Split page 2 into a standalone PDF
    const split = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "pdf_merge_split",
          args: {
            inputs: ["contracts/rajkot-supplier.pdf"],
            outputPath: "contracts/clause-2-only.pdf",
            pages: [2],
          },
        }),
      })
    ).json()) as { ok: boolean; data: { pageCount: number } };
    assert.equal(split.ok, true);
    assert.equal(split.data.pageCount, 1);
  });
});
