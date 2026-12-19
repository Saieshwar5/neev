import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { NeevDaemon } from "../src/server.ts";
import { isSecretFileName } from "../src/files/drive.ts";
import { readOfficeDocument } from "../src/files/office.ts";
import { buildMultimodalUserContent } from "../src/engine/pi-session.ts";

// Minimal valid 1x1 PNG bytes
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("Unified Neev File System v2: unified PDFs, drive_edit+Undo, gated delete, secret guard, Office docs, FTS5 content search & multimodal vision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "neev-files-v2-"));
  const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
  try {
    const { url } = await daemon.start({ port: 0 });

    // 1. Secret-file guard blocks .env & keys but permits .env.example
    assert.equal(isSecretFileName(".env"), true);
    assert.equal(isSecretFileName("sub/.env.local"), true);
    assert.equal(isSecretFileName("keys/server.pem"), true);
    assert.equal(isSecretFileName(".ssh/id_rsa"), true);
    assert.equal(isSecretFileName(".env.example"), false);

    writeFileSync(join(daemon.paths.workspaceDir, ".env"), "OPENAI_API_KEY=sk-secret-123456\n");
    writeFileSync(join(daemon.paths.workspaceDir, ".env.example"), "OPENAI_API_KEY=replace-me\n");
    assert.throws(() => daemon.drive.readFileText("workspace", ".env"), /secret-file guard/i);
    assert.ok(daemon.drive.readFileText("workspace", ".env.example").content.includes("replace-me"));

    // 2. Unified PDF tools work directly on workspace/inbox/ (previously broke!)
    const pdfCreate = await daemon.tools.invoke(
      "pdf_create",
      { path: "inbox/supplier-quote.pdf", title: "Rajkot Steel Quote", pages: ["MOQ is 500 units at INR 320 per bottle."] },
      { origin: "interactive" },
    );
    assert.equal(pdfCreate.ok, true);
    assert.ok(existsSync(join(daemon.paths.workspaceDir, "inbox", "supplier-quote.pdf")));

    const pdfRead = await daemon.tools.invoke(
      "pdf_read_pages",
      { path: "inbox/supplier-quote.pdf" },
      { origin: "interactive" },
    );
    assert.equal(pdfRead.ok, true);
    const pdfText = JSON.stringify(pdfRead.data);
    assert.ok(pdfText.includes("MOQ is 500 units"));

    // 3. drive_write + drive_edit + 1-click Undo + Deliverables + inline fileRef
    const wr = await daemon.tools.invoke(
      "drive_write",
      { relPath: "docs/notes.md", content: "# Launch Notes\nTarget price: 499 INR\nCity: Hyderabad\n" },
      { origin: "interactive" },
    );
    assert.equal(wr.ok, true);
    assert.ok(wr.undoId);

    const ed = await daemon.tools.invoke(
      "drive_edit",
      { relPath: "docs/notes.md", oldText: "Target price: 499 INR", newText: "Target price: 549 INR" },
      { origin: "interactive" },
    );
    assert.equal(ed.ok, true);
    assert.ok(ed.undoId);
    assert.ok(daemon.drive.readFileText("workspace", "docs/notes.md").content.includes("549 INR"));

    // Undo restores previous content cleanly!
    const undone = await daemon.tools.undoSnapshot(ed.undoId!);
    assert.equal(undone.ok, true);
    assert.ok(daemon.drive.readFileText("workspace", "docs/notes.md").content.includes("499 INR"));

    // Check inline tool event carries fileRef for clickable chat File Cards
    const toolEvents = daemon.store.listEvents({ origin: "interactive", limit: 40 }).filter((e) => e.role === "tool");
    assert.ok(toolEvents.some((e) => (e.meta?.fileRef as { relPath?: string } | undefined)?.relPath === "docs/notes.md"));

    // 4. drive_delete is ActionGate-protected (requires approval before deleting!)
    const delHold = await daemon.tools.invoke(
      "drive_delete",
      { rootId: "workspace", relPath: "docs/notes.md" },
      { origin: "interactive" },
    );
    assert.equal(delHold.status, "waiting_approval");
    assert.ok(delHold.approvalId);
    assert.equal(existsSync(join(daemon.paths.workspaceDir, "docs", "notes.md")), true);

    await daemon.tools.decideApproval(delHold.approvalId!, true);
    assert.equal(existsSync(join(daemon.paths.workspaceDir, "docs", "notes.md")), false);

    // 5. Native Office Engine: Excel (.xlsx) write, read, and interactive Right-Browser viewer tab!
    const xlsxRes = await daemon.tools.invoke(
      "doc_write_xlsx",
      {
        path: "docs/vendor-quotes.xlsx",
        sheets: [
          {
            name: "Bottles",
            rows: [
              ["Vendor", "SKU", "UnitPriceINR"],
              ["Rajkot Metals", "VSL-750", 315],
              ["Pune Steel", "VSL-1000", 390],
            ],
          },
        ],
      },
      { origin: "interactive" },
    );
    assert.equal(xlsxRes.ok, true);

    const xlsxRead = await daemon.tools.invoke(
      "doc_read",
      { path: "docs/vendor-quotes.xlsx" },
      { origin: "interactive" },
    );
    assert.equal(xlsxRead.ok, true);
    assert.ok(JSON.stringify(xlsxRead.data).includes("Rajkot Metals"));
    assert.ok(JSON.stringify(xlsxRead.data).includes("VSL-750"));

    const viewXlsx = await fetch(`${url}/view/workspace/docs/vendor-quotes.xlsx`);
    assert.equal(viewXlsx.status, 200);
    const viewHtml = await viewXlsx.text();
    assert.ok(viewHtml.includes("Bottles") && viewHtml.includes("Rajkot Metals"));

    // Synthetic PowerPoint (.pptx) deck parsing
    const pptZip = new JSZip();
    pptZip.file(
      "ppt/slides/slide1.xml",
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:t>Q4 Launch Roadmap</a:t></a:p><a:p><a:t>Target 10k units</a:t></a:p></p:sld>`,
    );
    pptZip.file(
      "ppt/notesSlides/notesSlide1.xml",
      `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:t>Emphasize margin improvement</a:t></a:p></p:notes>`,
    );
    const pptAbs = join(daemon.paths.workspaceDir, "docs", "pitch.pptx");
    writeFileSync(pptAbs, await pptZip.generateAsync({ type: "nodebuffer" }));
    const pptParsed = await readOfficeDocument(pptAbs);
    assert.equal(pptParsed.kind, "presentation");
    assert.equal(pptParsed.slideCount, 1);
    assert.ok(pptParsed.text.includes("Q4 Launch Roadmap"));
    assert.ok(pptParsed.text.includes("margin improvement"));

    // 6. Full-Text SQLite FTS5 File Content Search across PDF, Excel & PPTX (never indexes .env!)
    const searchRes = await fetch(`${url}/api/files/search-content?q=Rajkot`);
    assert.equal(searchRes.status, 200);
    const searchJson = (await searchRes.json()) as { ok: boolean; results: { relPath: string }[] };
    assert.equal(searchJson.ok, true);
    assert.ok(searchJson.results.some((r) => r.relPath === "inbox/supplier-quote.pdf"));
    assert.ok(searchJson.results.some((r) => r.relPath === "docs/vendor-quotes.xlsx"));

    const secretSearch = await daemon.fileIndex.search("sk-secret-123456");
    assert.equal(secretSearch.length, 0);

    // 7. Upload quick metadata + Multimodal Image Vision for pi-dev API Mode
    const upPng = await fetch(`${url}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rootId: "workspace", relPath: "inbox/sample.png", dataBase64: TINY_PNG_B64 }),
    });
    assert.equal(upPng.status, 201);
    const upPngJson = (await upPng.json()) as { ok: boolean; meta?: { summary: string; width?: number; height?: number } };
    assert.equal(upPngJson.ok, true);
    assert.equal(upPngJson.meta?.width, 1);
    assert.equal(upPngJson.meta?.height, 1);

    const mm = buildMultimodalUserContent("[Attached Files: workspace/inbox/sample.png]\n\nWhat color is this?", daemon.drive);
    assert.ok(Array.isArray(mm));
    assert.equal(mm.length, 2);
    assert.equal(mm[1]!.type, "image");
    assert.equal((mm[1] as { mimeType: string }).mimeType, "image/png");

    const imgTool = await daemon.tools.invoke(
      "drive_inspect_image",
      { path: "inbox/sample.png" },
      { origin: "interactive" },
    );
    assert.equal(imgTool.ok, true);
    assert.ok((imgTool.data as { _neevImage?: { data?: string } })?._neevImage?.data);
  } finally {
    await daemon.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
