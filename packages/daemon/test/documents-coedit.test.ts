import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { NeevDaemon } from "../src/server.ts";
import {
  patchDocxText,
  patchPptxSlides,
  patchXlsxCells,
  readOfficeDocument,
  writeDocxFromMarkdown,
  writePptxPresentation,
  writeXlsxWorkbook,
} from "../src/files/office.ts";
import { annotateOrFillPdf, createPdfFromText, listPdfFormFields } from "../src/tools/pdf.ts";
import { renderFileViewerHtml } from "../src/files/viewer.ts";

describe("Live Chrome Document Co-Editing, Office/PDF Engines & Collaboration Bus", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "neev-docs-coedit-"));

  after(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("Excel engine preserves formulas, supports surgical cell patching, and preserves untouched sheets", async () => {
    const xlsxPath = join(tmpRoot, "pricing.xlsx");
    writeXlsxWorkbook(xlsxPath, [
      {
        name: "Margins",
        rows: [
          ["SKU", "Qty", "UnitCost", "Total"],
          ["VSL-750", 100, 320, "=B2*C2"],
          ["VSL-1000", 50, 410, "=B3*C3"],
          ["GrandTotal", "", "", "=SUM(D2:D3)"],
        ],
      },
      {
        name: "Assumptions",
        rows: [
          ["Key", "Value"],
          ["GST", 0.18],
        ],
      },
    ]);

    const parsed = await readOfficeDocument(xlsxPath);
    assert.equal(parsed.kind, "spreadsheet");
    assert.deepEqual(parsed.sheetNames, ["Margins", "Assumptions"]);
    assert.equal(parsed.sheets[0]!.formulas[1]![3], "=B2*C2");
    assert.equal(parsed.sheets[0]!.formulas[3]![3], "=SUM(D2:D3)");

    // Surgical cell patch keeps formulas and untouched sheet intact
    const patchRes = patchXlsxCells(xlsxPath, [
      { sheetName: "Margins", cell: "C2", value: 300 },
      { sheetName: "Margins", cell: "D5", value: "=AVERAGE(D2:D3)" },
    ]);
    assert.equal(patchRes.applied, 2);

    // Rewriting only Margins with preserveUntouchedSheets: true preserves Assumptions
    writeXlsxWorkbook(
      xlsxPath,
      [
        {
          name: "Margins",
          rows: [
            ["SKU", "Qty", "UnitCost", "Total"],
            ["VSL-750", 100, 300, "=B2*C2"],
            ["GrandTotal", "", "", "=SUM(D2:D2)"],
          ],
        },
      ],
      { preserveUntouchedSheets: true },
    );
    const parsed2 = await readOfficeDocument(xlsxPath);
    assert.equal(parsed2.kind, "spreadsheet");
    assert.deepEqual(parsed2.sheetNames, ["Margins", "Assumptions"]);
    assert.equal(parsed2.sheets[0]!.rows[1]![2], "300");
    assert.equal(parsed2.sheets[0]!.formulas[1]![3], "=B2*C2");
    assert.equal(parsed2.sheets[1]!.rows[1]![0], "GST");
  });

  it("Word (.docx) engine round-trips headings, inline formatting, tables, and lossless XML find/replace", async () => {
    const docxPath = join(tmpRoot, "brand-brief.docx");
    await writeDocxFromMarkdown(
      docxPath,
      [
        "# Q3 Launch Brief",
        "",
        "Our **hero SKU** targets *premium hydration* across India.",
        "",
        "- Direct D2C store launch",
        "- Blinkit pilot in Bengaluru",
        "",
        "> Keep landed cost below Rs. 350 per unit.",
        "",
        "| Channel | Target Units | Margin |",
        "| --- | --- | --- |",
        "| D2C | 2500 | 58% |",
        "| Blinkit | 1500 | 44% |",
      ].join("\n"),
    );

    const parsed = await readOfficeDocument(docxPath);
    assert.equal(parsed.kind, "word");
    assert.ok(parsed.text.includes("Q3 Launch Brief"));
    assert.ok(parsed.text.includes("Blinkit pilot in Bengaluru"));
    assert.ok(parsed.html.includes("<table>"));
    assert.ok(parsed.html.includes("<strong>hero SKU</strong>"));

    const patched = await patchDocxText(docxPath, [
      { find: "Bengaluru", replace: "Hyderabad" },
      { find: "2500", replace: "3200" },
    ]);
    assert.equal(patched.applied, 2);

    const parsedAfter = await readOfficeDocument(docxPath);
    assert.equal(parsedAfter.kind, "word");
    assert.ok(parsedAfter.text.includes("Blinkit pilot in Hyderabad"));
    assert.ok(parsedAfter.text.includes("3200"));
    assert.ok(parsedAfter.html.includes("<table>"), "Table structure should survive lossless XML patch");
  });

  it("PowerPoint (.pptx) engine writes 16:9 slides with speaker notes and supports slide patches", async () => {
    const pptxPath = join(tmpRoot, "investor-deck.pptx");
    await writePptxPresentation(pptxPath, [
      { title: "Seed Deck", body: "Building India's modern consumer brand", notes: "Open with traction hook" },
      { title: "Unit Economics", body: "- Gross Margin: 62%\n- CAC Payback: 2.1 months", notes: "Highlight repeat rate" },
    ]);

    const parsed = await readOfficeDocument(pptxPath);
    assert.equal(parsed.kind, "presentation");
    assert.equal(parsed.slideCount, 2);
    assert.equal(parsed.slides[0]!.title, "Seed Deck");
    assert.equal(parsed.slides[0]!.notes, "Open with traction hook");
    assert.ok(parsed.slides[1]!.body.includes("Gross Margin: 62%"));

    await patchPptxSlides(pptxPath, [
      { action: "update", slide: 2, title: "Updated Economics", body: "- Gross Margin: 65%", notes: "Updated Q3 numbers" },
      { action: "append", title: "The Ask", body: "Raising $1.2M Seed", notes: "18 months runway" },
    ]);
    const parsed2 = await readOfficeDocument(pptxPath);
    assert.equal(parsed2.kind, "presentation");
    assert.equal(parsed2.slideCount, 3);
    assert.equal(parsed2.slides[1]!.title, "Updated Economics");
    assert.equal(parsed2.slides[1]!.notes, "Updated Q3 numbers");
    assert.equal(parsed2.slides[2]!.title, "The Ask");

    await patchPptxSlides(pptxPath, [{ action: "delete", slide: 1 }]);
    const parsed3 = await readOfficeDocument(pptxPath);
    assert.equal(parsed3.kind, "presentation");
    assert.equal(parsed3.slideCount, 2);
    assert.equal(parsed3.slides[0]!.title, "Updated Economics");
  });

  it("PDF engine sanitizes ₹/Unicode, auto-wraps & paginates long text, and lists/fills AcroForm fields", async () => {
    const wrappedPdf = join(tmpRoot, "wrapped-rupee.pdf");
    const longParagraph = Array.from({ length: 65 }, (_, i) => `Line ${i + 1}: Unit price ₹${350 + i} — GST 18% included for standard D2C fulfillment across metro hubs.`).join("\n");
    const created = await createPdfFromText(wrappedPdf, "Pricing Schedule ₹2026", [longParagraph]);
    assert.ok(created.pageCount >= 2, `Expected automatic multi-page overflow pagination, got ${created.pageCount} page(s)`);

    // Create a PDF with real AcroForm fields (text + checkbox)
    const formPdf = join(tmpRoot, "vendor-kyc.pdf");
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText("Vendor KYC Form", { x: 40, y: 790, size: 16, font });
    const form = doc.getForm();
    const nameField = form.createTextField("vendor_name");
    nameField.addToPage(page, { x: 40, y: 730, width: 240, height: 24 });
    const gstCheck = form.createCheckBox("gst_registered");
    gstCheck.addToPage(page, { x: 40, y: 690, width: 18, height: 18 });
    writeFileSync(formPdf, await doc.save());

    const listed = await listPdfFormFields(formPdf);
    assert.equal(listed.pageCount, 1);
    assert.equal(listed.fields.length, 2);
    assert.ok(listed.fields.some((f) => f.name === "vendor_name" && f.type === "text"));
    assert.ok(listed.fields.some((f) => f.name === "gst_registered" && f.type === "checkbox"));

    const filled = await annotateOrFillPdf(formPdf, formPdf, [
      { kind: "form_field", fieldName: "vendor_name", value: "Rajkot Steel Works ₹420" },
      { kind: "form_field", fieldName: "gst_registered", value: "true" },
      { kind: "text", page: 1, x: 40, y: 640, text: "Approved by Ops ✓" },
    ]);
    assert.equal(filled.applied, 3);

    const afterFill = await listPdfFormFields(formPdf);
    const vName = afterFill.fields.find((f) => f.name === "vendor_name");
    const gst = afterFill.fields.find((f) => f.name === "gst_registered");
    assert.equal(vName?.value, "Rajkot Steel Works Rs.420");
    assert.equal(gst?.value, true);
  });

  it("Daemon HTTP routes, optimistic 409 conflict lock, binary Undo, live Chrome viewers, and Collaboration Bus work end-to-end", async () => {
    const home = mkdtempSync(join(tmpdir(), "neev-docs-daemon-"));
    const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
    const { url } = await daemon.start({ port: 0 });
    try {
      // 1. Tvashter routes are completely removed (404)
      const tvRes = await fetch(`${url}/api/tvashter/status`);
      assert.equal(tvRes.status, 404);

      // 2. POST /api/files/create for md, xlsx, docx, pptx
      for (const item of [
        { relPath: "docs/plan.md", kind: "md" },
        { relPath: "docs/budget.xlsx", kind: "xlsx" },
        { relPath: "docs/sop.docx", kind: "docx" },
        { relPath: "docs/pitch.pptx", kind: "pptx" },
      ] as const) {
        const resp = await fetch(`${url}/api/files/create`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rootId: "workspace", relPath: item.relPath, kind: item.kind }),
        });
        assert.equal(resp.status, 201, `Create ${item.kind} should return 201`);
        const json = (await resp.json()) as { ok: boolean; viewUrl: string; mtimeMs: number };
        assert.equal(json.ok, true);
        assert.ok(json.viewUrl.startsWith("/view/workspace/"));
        assert.equal(typeof json.mtimeMs, "number");
      }

      // 3. PUT /api/files/office/xlsx + 409 Conflict Lock + Binary Undo
      const xlEdit1 = await fetch(`${url}/api/files/office/xlsx`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          relPath: "docs/budget.xlsx",
          sheets: [
            {
              name: "Budget",
              rows: [
                ["Item", "Qty", "Price", "Total"],
                ["Packaging", 200, 15, "=B2*C2"],
              ],
            },
          ],
          preserveUntouchedSheets: false,
        }),
      });
      assert.equal(xlEdit1.status, 200);
      const xlData1 = (await xlEdit1.json()) as { ok: boolean; mtimeMs: number; undoId?: string };
      assert.equal(xlData1.ok, true);
      assert.ok(xlData1.undoId);

      // Stale baseMtimeMs returns 409 CONFLICT
      const xlConflict = await fetch(`${url}/api/files/office/xlsx`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          relPath: "docs/budget.xlsx",
          sheets: [{ name: "Budget", rows: [["Stale"]] }],
          baseMtimeMs: xlData1.mtimeMs - 5000,
        }),
      });
      assert.equal(xlConflict.status, 409);

      // Binary Undo restores original created workbook ("Sample Item")!
      const undoResp = await fetch(`${url}/api/undo/${encodeURIComponent(xlData1.undoId!)}`, { method: "POST" });
      assert.equal(undoResp.status, 200);
      const restored = await readOfficeDocument(join(daemon.paths.workspaceDir, "docs", "budget.xlsx"));
      assert.equal(restored.kind, "spreadsheet");
      assert.ok(restored.text.includes("Sample Item"), "Binary undo should restore pre-edit Excel workbook");

      // 4. PUT /api/files/office/docx & PUT /api/files/office/pptx
      const docxPut = await fetch(`${url}/api/files/office/docx`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          relPath: "docs/sop.docx",
          blocks: [
            { kind: "h1", text: "Packing SOP" },
            { kind: "p", text: "Inspect **every lid** before sealing." },
          ],
        }),
      });
      assert.equal(docxPut.status, 200);

      const pptxPut = await fetch(`${url}/api/files/office/pptx`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          relPath: "docs/pitch.pptx",
          slides: [{ title: "Traction", body: "- 4x YoY growth", notes: "Mention retention" }],
        }),
      });
      assert.equal(pptxPut.status, 200);

      // 5. GET /view/workspace/... renders real interactive live Chrome editors (and keeps embedded toolbar visible!)
      const mdHtml = await (await fetch(`${url}/view/workspace/docs/plan.md`)).text();
      assert.ok(mdHtml.includes("tab-split"), "Markdown viewer should include Split editor mode");
      assert.ok(!mdHtml.includes("html.is-embedded .neev-topbar { display: none"), "Embedded iframe must keep compact toolbar visible");

      const xlsxHtml = await (await fetch(`${url}/view/workspace/docs/budget.xlsx`)).text();
      assert.ok(xlsxHtml.includes("id=\"xl-fx\""), "Excel viewer should render live formula bar");
      assert.ok(xlsxHtml.includes("btn-xl-ask-range"), "Excel viewer should include Ask Range button");

      const docxHtml = await (await fetch(`${url}/view/workspace/docs/sop.docx`)).text();
      assert.ok(docxHtml.includes("id=\"word-editor\"") && docxHtml.includes("contenteditable=\"true\""), "Word viewer should render live contenteditable editor");

      const pptxHtml = await (await fetch(`${url}/view/workspace/docs/pitch.pptx`)).text();
      assert.ok(pptxHtml.includes("id=\"slide-title-input\"") && pptxHtml.includes("btn-slide-present"), "Slides viewer should render 16:9 Slide Studio + Present mode");

      // Also check fixed 3D wireframe mesh viewer renders wirePosBuf
      const stlHtml = renderFileViewerHtml({
        rootId: "workspace",
        relPath: "media/part.stl",
        name: "part.stl",
        ext: ".stl",
        access: "rw",
        rawUrl: "/api/files/raw?root=workspace&path=media%2Fpart.stl",
        saveApiUrl: "/api/files/content",
      });
      assert.ok(stlHtml.includes("wirePosBuf"), "3D mesh viewer should use dedicated edge wireframe buffer");

      // 6. Agent tools: doc_patch_xlsx, doc_write_docx, doc_edit_docx, doc_write_pptx, doc_edit_pptx
      const patchTool = await daemon.tools.invoke(
        "doc_patch_xlsx",
        { path: "docs/budget.xlsx", patches: [{ cell: "B2", value: 25 }] },
        { origin: "interactive" },
      );
      assert.equal(patchTool.ok, true);

      const writeDocxTool = await daemon.tools.invoke(
        "doc_write_docx",
        { path: "docs/agent-brief.docx", markdown: "# Agent Brief\n\nTarget MOQ: 500 units." },
        { origin: "interactive" },
      );
      assert.equal(writeDocxTool.ok, true);
      assert.ok(existsSync(join(daemon.paths.workspaceDir, "docs", "agent-brief.docx")));

      const editDocxTool = await daemon.tools.invoke(
        "doc_edit_docx",
        { path: "docs/agent-brief.docx", replacements: [{ find: "500 units", replace: "750 units" }] },
        { origin: "interactive" },
      );
      assert.equal(editDocxTool.ok, true);
      const docxCheck = await readOfficeDocument(join(daemon.paths.workspaceDir, "docs", "agent-brief.docx"));
      assert.equal(docxCheck.kind, "word");
      assert.ok(docxCheck.text.includes("750 units"));

      const writePptxTool = await daemon.tools.invoke(
        "doc_write_pptx",
        { path: "docs/agent-deck.pptx", slides: [{ title: "Overview", body: "Key points", notes: "Speak slowly" }] },
        { origin: "interactive" },
      );
      assert.equal(writePptxTool.ok, true);

      const editPptxTool = await daemon.tools.invoke(
        "doc_edit_pptx",
        { path: "docs/agent-deck.pptx", edits: [{ action: "append", title: "Roadmap", body: "Q4 Milestones" }] },
        { origin: "interactive" },
      );
      assert.equal(editPptxTool.ok, true);
      const pptxCheck = await readOfficeDocument(join(daemon.paths.workspaceDir, "docs", "agent-deck.pptx"));
      assert.equal(pptxCheck.kind, "presentation");
      assert.equal(pptxCheck.slideCount, 2);

      // 7. Collaboration Bus: workspace context (Document Eye Sync) + locked UI + feedbackChips flow into TaskEngine
      const ctxRes = await fetch(`${url}/api/workspace/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activeApp: "studio",
          studio: {
            path: "workspace/docs/budget.xlsx",
            ext: ".xlsx",
            selectionSnippet: "Sheet1!B2:D2: Sample Item | 25",
            selectedRows: [2],
          },
        }),
      });
      assert.equal(ctxRes.status, 200);

      // Verify TaskEngine stores & formats doc_selection feedbackChips without dropping them
      const createdTask = daemon.tasks.create({
        title: "Update budget formulas",
        prompt: "Add 18% GST column",
        origin: "interactive",
        announce: false,
        feedbackChips: [
          {
            id: "chip-1",
            badge: 1,
            kind: "doc_selection",
            label: "Sheet1!B2:D2",
            source: "document",
            filePath: "workspace/docs/budget.xlsx",
            rangeLabel: "Sheet1!B2:D2",
            selectionText: "Sample Item | 25 | 100 | =B2*C2",
            note: "Add GST column",
            createdAt: Date.now(),
          },
        ],
      });
      assert.ok(createdTask.prompt.includes("[DOC SELECTION]"), "TaskEngine.create must preserve doc_selection feedbackChips in worker prompt");
      assert.ok(createdTask.prompt.includes("workspace/docs/budget.xlsx"));
      assert.ok(createdTask.prompt.includes("Sheet1!B2:D2"));

      // Verify deliverNote also preserves feedbackChips on queued note messages
      const noteTask = daemon.tasks.deliverNote(
        createdTask.id,
        "Also update total row",
        null,
        [
          {
            id: "chip-2",
            badge: 2,
            kind: "doc_selection",
            label: "Sheet1!D3",
            source: "document",
            filePath: "workspace/docs/budget.xlsx",
            rangeLabel: "Sheet1!D3",
            selectionText: "=SUM(D2:D2)",
            createdAt: Date.now(),
          },
        ],
      );
      assert.ok(noteTask, "deliverNote should return updated task");
      const taskMsgs = daemon.store.listAgentTaskMessages(createdTask.id);
      assert.ok(
        taskMsgs.some((m) => m.role === "note" && m.content.includes("[DOC SELECTION]") && m.content.includes("Sheet1!D3")),
        "deliverNote must preserve doc_selection feedbackChips in task notes",
      );

      // Verify raw download URL (previously 404 on /api/drive/raw) returns 200
      const rawDl = await fetch(`${url}/api/files/raw?root=workspace&path=docs%2Fplan.md&download=1`);
      assert.equal(rawDl.status, 200);
      assert.ok((rawDl.headers.get("content-disposition") || "").includes("attachment"));
      const rawText = await rawDl.text();
      assert.ok(rawText.includes("plan"));
      void readFileSync;
    } finally {
      await daemon.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
