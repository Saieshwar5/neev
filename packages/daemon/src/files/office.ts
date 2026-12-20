/**
 * Native Office Document Engine (`.xlsx`, `.xls`, `.ods`, `.docx`, `.pptx`) + Fast File Metadata Inspector.
 *
 * Powers:
 *   - Agent tools (`doc_read`, `doc_write_xlsx`, `doc_patch_xlsx`, `doc_write_docx`, `doc_edit_docx`,
 *     `doc_write_pptx`, `doc_edit_pptx`) in both API Mode & Subscription CLI Mode
 *   - Live Chrome Viewport editors for Excel workbooks (with formula support), Word docs, and PowerPoint decks
 *   - SQLite FTS5 background content indexing (`files/indexer.ts`)
 *   - Chat upload metadata pills (pages, rows × cols, sheets, slides, image dimensions)
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, extname } from "node:path";
import * as XLSX from "xlsx";
import mammoth from "mammoth";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";

export interface ParsedSheet {
  name: string;
  rowCount: number;
  colCount: number;
  rows: string[][];
  /** Parallel grid of raw formulas (`=SUM(A1:A5)`) when present, else `""`. */
  formulas: string[][];
}

export interface OfficeSpreadsheetResult {
  kind: "spreadsheet";
  sheetNames: string[];
  sheets: ParsedSheet[];
  text: string;
}

export interface OfficeWordResult {
  kind: "word";
  wordCount: number;
  text: string;
  html: string;
}

export interface ParsedSlide {
  slide: number;
  title: string;
  body: string;
  text: string;
  notes: string;
}

export interface OfficePresentationResult {
  kind: "presentation";
  slideCount: number;
  slides: ParsedSlide[];
  text: string;
}

export type OfficeReadResult = OfficeSpreadsheetResult | OfficeWordResult | OfficePresentationResult;

export type DocxBlock =
  | { kind: "h1" | "h2" | "h3" | "p" | "li" | "quote"; text: string }
  | { kind: "table"; rows: string[][] };

export interface SlideDraft {
  title: string;
  body: string;
  notes?: string;
}

export interface XlsxCellPatch {
  sheetName?: string;
  /** A1 notation, e.g. `B4` */
  cell: string;
  value: string | number | boolean | null;
}

export interface FileQuickMeta {
  summary: string;
  pages?: number;
  rows?: number;
  cols?: number;
  sheets?: number;
  slides?: number;
  lines?: number;
  words?: number;
  width?: number;
  height?: number;
}

export const OFFICE_SPREADSHEET_EXTS = new Set([".xlsx", ".xls", ".ods"]);
export const OFFICE_WORD_EXTS = new Set([".docx"]);
export const OFFICE_PPT_EXTS = new Set([".pptx"]);

export function isOfficeExt(ext: string): boolean {
  const e = ext.toLowerCase();
  return OFFICE_SPREADSHEET_EXTS.has(e) || OFFICE_WORD_EXTS.has(e) || OFFICE_PPT_EXTS.has(e);
}

function escapeXml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function atomicWriteBuffer(absPath: string, buf: Buffer | Uint8Array): number {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmp = `${absPath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, absPath);
  return buf.byteLength;
}

function extractDrawingXmlText(xml: string): string {
  const paragraphs = xml.split(/<\/a:p>/i);
  const lines: string[] = [];
  for (const p of paragraphs) {
    const runs = [...p.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)].map((m) => decodeXmlEntities(m[1] ?? ""));
    const line = runs.join("").replace(/\s+/g, " ").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

function splitSlideTitleBody(rawText: string): { title: string; body: string } {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { title: "", body: "" };
  return { title: lines[0] ?? "", body: lines.slice(1).join("\n") };
}

function toXlsxCell(val: string | number | boolean | null | undefined): XLSX.CellObject {
  if (val === null || val === undefined || val === "") {
    return { t: "s", v: "" };
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return { t: "n", v: val };
  }
  if (typeof val === "boolean") {
    return { t: "b", v: val };
  }
  const str = String(val);
  if (str.startsWith("=") && str.length > 1) {
    return { t: "n", f: str.slice(1) };
  }
  // Auto-coerce clean finite numbers passed from UI strings unless leading zeros (like zip/SKU)
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(str.trim())) {
    const n = Number(str.trim());
    if (Number.isFinite(n)) return { t: "n", v: n };
  }
  return { t: "s", v: str };
}

function buildWorksheetFromRows(rows: (string | number | boolean | null)[][]): XLSX.WorkSheet {
  const ws: XLSX.WorkSheet = {};
  let maxRow = 0;
  let maxCol = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (r + 1 > maxRow) maxRow = r + 1;
    for (let c = 0; c < row.length; c++) {
      if (c + 1 > maxCol) maxCol = c + 1;
      const val = row[c];
      if (val === null || val === undefined || val === "") continue;
      const addr = XLSX.utils.encode_cell({ r, c });
      ws[addr] = toXlsxCell(val);
    }
  }
  if (maxRow > 0 && maxCol > 0) {
    ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxRow - 1, c: maxCol - 1 } });
  } else {
    ws["!ref"] = "A1:A1";
  }
  return ws;
}

function sanitizeSheetName(raw: string, fallbackIndex: number): string {
  return (raw || `Sheet${fallbackIndex + 1}`).replace(/[\\/?*[\]:]/g, "_").slice(0, 31) || `Sheet${fallbackIndex + 1}`;
}

export async function readOfficeDocument(
  absPath: string,
  opts: { sheetName?: string; maxRows?: number; maxChars?: number } = {},
): Promise<OfficeReadResult> {
  const ext = extname(absPath).toLowerCase();
  const maxRows = Math.max(10, Math.min(opts.maxRows ?? 250, 2000));
  const maxChars = Math.max(2000, opts.maxChars ?? 36_000);

  if (OFFICE_SPREADSHEET_EXTS.has(ext)) {
    const buf = readFileSync(absPath);
    const wb = XLSX.read(buf, { type: "buffer", cellDates: true, cellFormula: true, cellStyles: true });
    const targetNames = opts.sheetName
      ? wb.SheetNames.filter((n) => n.toLowerCase() === opts.sheetName!.toLowerCase())
      : wb.SheetNames;
    const chosen = targetNames.length > 0 ? targetNames : wb.SheetNames;

    const sheets: ParsedSheet[] = [];
    const textChunks: string[] = [];

    for (const name of chosen.slice(0, 12)) {
      const ws = wb.Sheets[name];
      if (!ws) continue;
      const ref = ws["!ref"];
      const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
      const totalRows = ref ? range.e.r - range.s.r + 1 : 0;
      const totalCols = ref ? Math.min(range.e.c - range.s.c + 1, 100) : 0;
      const clampedRows = Math.min(totalRows, maxRows);

      const rows: string[][] = [];
      const formulas: string[][] = [];
      const textLines: string[] = [];

      for (let rOff = 0; rOff < clampedRows; rOff++) {
        const r = range.s.r + rOff;
        const rowVals: string[] = [];
        const rowForms: string[] = [];
        const textCells: string[] = [];
        for (let cOff = 0; cOff < totalCols; cOff++) {
          const c = range.s.c + cOff;
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = ws[addr] as XLSX.CellObject | undefined;
          const formula = cell?.f ? `=${cell.f}` : "";
          let display = "";
          if (cell) {
            if (cell.w !== undefined && cell.w !== null) {
              display = String(cell.w);
            } else if (cell.v instanceof Date) {
              display = cell.v.toISOString().slice(0, 10);
            } else if (cell.v !== undefined && cell.v !== null) {
              display = String(cell.v);
            } else if (formula) {
              display = formula;
            }
          }
          display = display.replace(/\s+/g, " ").trim();
          rowVals.push(display);
          rowForms.push(formula);
          if (formula && display && display !== formula) {
            textCells.push(`${display} [${formula}]`);
          } else {
            textCells.push(formula || display);
          }
        }
        rows.push(rowVals);
        formulas.push(rowForms);
        textLines.push(textCells.join(" | "));
      }

      sheets.push({ name, rowCount: totalRows, colCount: totalCols, rows, formulas });
      textChunks.push(
        `## Sheet: ${name} (${totalRows} rows × ${totalCols} cols${totalRows > maxRows ? `, showing first ${maxRows}` : ""})\n` +
          textLines.join("\n"),
      );
    }

    return {
      kind: "spreadsheet",
      sheetNames: wb.SheetNames,
      sheets,
      text: textChunks.join("\n\n").slice(0, maxChars),
    };
  }

  if (OFFICE_WORD_EXTS.has(ext)) {
    const buf = readFileSync(absPath);
    const [rawRes, htmlRes] = await Promise.all([
      mammoth.extractRawText({ buffer: buf }),
      mammoth.convertToHtml({ buffer: buf }),
    ]);
    const text = (rawRes.value ?? "").replace(/\r\n/g, "\n").trim();
    const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
    return {
      kind: "word",
      wordCount,
      text: text.slice(0, maxChars),
      html: (htmlRes.value ?? "").slice(0, 180_000),
    };
  }

  if (OFFICE_PPT_EXTS.has(ext)) {
    const buf = readFileSync(absPath);
    const zip = await JSZip.loadAsync(buf);
    const slideFiles = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(/slide(\d+)\.xml/i.exec(a)?.[1] ?? 0);
        const nb = Number(/slide(\d+)\.xml/i.exec(b)?.[1] ?? 0);
        return na - nb;
      });

    const slides: ParsedSlide[] = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const slideKey = slideFiles[i]!;
      const slideNum = Number(/slide(\d+)\.xml/i.exec(slideKey)?.[1] ?? i + 1);
      const slideXml = await zip.file(slideKey)!.async("string");
      const text = extractDrawingXmlText(slideXml);
      const { title, body } = splitSlideTitleBody(text);

      // Resolve true notesSlide target via slide .rels first, falling back to notesSlideN.xml
      let notesKey = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      const relsFile = zip.file(`ppt/slides/_rels/slide${slideNum}.xml.rels`);
      if (relsFile) {
        const relsXml = await relsFile.async("string");
        const m = /Target="([^"]*notesSlides\/notesSlide\d+\.xml)"/i.exec(relsXml);
        if (m?.[1]) {
          notesKey = `ppt/${m[1].replace(/^\.\.\//, "")}`;
        }
      }
      const notesFile = zip.file(notesKey);
      const notes = notesFile ? extractDrawingXmlText(await notesFile.async("string")) : "";
      slides.push({ slide: i + 1, title, body, text, notes });
    }

    const combined = slides
      .map((s) => {
        const head = `## Slide ${s.slide}${s.title ? `: ${s.title}` : ""}`;
        const body = s.body || s.text || "(empty slide)";
        const notes = s.notes ? `\n[Speaker Notes]: ${s.notes}` : "";
        return `${head}\n${body}${notes}`;
      })
      .join("\n\n");

    return {
      kind: "presentation",
      slideCount: slides.length,
      slides,
      text: combined.slice(0, maxChars),
    };
  }

  throw new Error(`Unsupported office document extension: ${ext}`);
}

export function writeXlsxWorkbook(
  absPath: string,
  sheets: { name: string; rows: (string | number | boolean | null)[][] }[],
  opts: { preserveUntouchedSheets?: boolean } = {},
): { sheetCount: number; totalRows: number; sizeBytes: number } {
  let wb: XLSX.WorkBook;
  if (opts.preserveUntouchedSheets && existsSync(absPath)) {
    wb = XLSX.read(readFileSync(absPath), { type: "buffer", cellFormula: true, cellStyles: true });
  } else {
    wb = XLSX.utils.book_new();
  }

  let totalRows = 0;
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i]!;
    const safeName = sanitizeSheetName(sh.name, i);
    const ws = buildWorksheetFromRows(sh.rows);
    if (wb.SheetNames.includes(safeName)) {
      wb.Sheets[safeName] = ws;
    } else {
      XLSX.utils.book_append_sheet(wb, ws, safeName);
    }
    totalRows += sh.rows.length;
  }

  const outBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  const sizeBytes = atomicWriteBuffer(absPath, outBuf);
  return {
    sheetCount: wb.SheetNames.length,
    totalRows,
    sizeBytes,
  };
}

/**
 * Surgical cell/formula patch on an existing `.xlsx` workbook (creates the workbook if missing).
 * Preserves all untouched sheets, cells, and formulas.
 */
export function patchXlsxCells(
  absPath: string,
  patches: XlsxCellPatch[],
): { sheetNames: string[]; applied: number; sizeBytes: number } {
  const wb = existsSync(absPath)
    ? XLSX.read(readFileSync(absPath), { type: "buffer", cellFormula: true, cellStyles: true })
    : XLSX.utils.book_new();

  if (wb.SheetNames.length === 0) {
    XLSX.utils.book_append_sheet(wb, buildWorksheetFromRows([[""]]), "Sheet1");
  }

  let applied = 0;
  for (const patch of patches) {
    const targetSheet = patch.sheetName?.trim()
      ? sanitizeSheetName(patch.sheetName.trim(), wb.SheetNames.length)
      : wb.SheetNames[0]!;
    if (!wb.Sheets[targetSheet]) {
      XLSX.utils.book_append_sheet(wb, buildWorksheetFromRows([[""]]), targetSheet);
    }
    const ws = wb.Sheets[targetSheet]!;
    const cellAddr = patch.cell.trim().toUpperCase();
    if (!/^[A-Z]{1,3}\d{1,6}$/.test(cellAddr)) continue;
    const decoded = XLSX.utils.decode_cell(cellAddr);
    if (patch.value === null || patch.value === "") {
      delete ws[cellAddr];
    } else {
      ws[cellAddr] = toXlsxCell(patch.value);
    }
    const ref = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    ref.s.r = Math.min(ref.s.r, decoded.r);
    ref.s.c = Math.min(ref.s.c, decoded.c);
    ref.e.r = Math.max(ref.e.r, decoded.r);
    ref.e.c = Math.max(ref.e.c, decoded.c);
    ws["!ref"] = XLSX.utils.encode_range(ref);
    applied++;
  }

  const outBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  const sizeBytes = atomicWriteBuffer(absPath, outBuf);
  return { sheetNames: wb.SheetNames, applied, sizeBytes };
}

// ─── Native Word (`.docx`) OOXML Writer & Lossless XML Patcher ────────────────

function parseMarkdownToDocxBlocks(markdown: string): DocxBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: DocxBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    // GFM table
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? "")) {
      const tableRows: string[][] = [];
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      tableRows.push(parseRow(line));
      i += 2; // skip separator
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        tableRows.push(parseRow(lines[i]!));
        i++;
      }
      blocks.push({ kind: "table", rows: tableRows });
      continue;
    }
    const h = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (h) {
      const lvl = h[1]!.length;
      blocks.push({ kind: lvl === 1 ? "h1" : lvl === 2 ? "h2" : "h3", text: h[2]!.trim() });
      i++;
      continue;
    }
    if (trimmed.startsWith("> ")) {
      blocks.push({ kind: "quote", text: trimmed.slice(2).trim() });
      i++;
      continue;
    }
    const li = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (li) {
      blocks.push({ kind: "li", text: li[1]!.trim() });
      i++;
      continue;
    }
    blocks.push({ kind: "p", text: trimmed });
    i++;
  }
  return blocks;
}

function renderInlineWordRuns(text: string): string {
  // Support **bold** and *italic* runs inside paragraphs
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).filter(Boolean);
  if (parts.length === 0) return `<w:r><w:t xml:space="preserve"></w:t></w:r>`;
  return parts
    .map((part) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(part.slice(2, -2))}</w:t></w:r>`;
      }
      if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        return `<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">${escapeXml(part.slice(1, -1))}</w:t></w:r>`;
      }
      return `<w:r><w:t xml:space="preserve">${escapeXml(part)}</w:t></w:r>`;
    })
    .join("");
}

function renderDocxBlockXml(block: DocxBlock): string {
  if (block.kind === "table") {
    const trs = block.rows
      .map((row, rowIdx) => {
        const tcs = row
          .map((cell) => {
            const fill = rowIdx === 0 ? `<w:shd w:val="clear" w:color="auto" w:fill="EFE7DA"/>` : "";
            const bold = rowIdx === 0 ? `<w:rPr><w:b/></w:rPr>` : "";
            return `<w:tc><w:tcPr>${fill}</w:tcPr><w:p><w:r>${bold}<w:t xml:space="preserve">${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`;
          })
          .join("");
        return `<w:tr>${tcs}</w:tr>`;
      })
      .join("");
    return `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="DDDDDD"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="DDDDDD"/></w:tblBorders></w:tblPr>${trs}</w:tbl>`;
  }

  if (block.kind === "h1") {
    return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${renderInlineWordRuns(block.text)}</w:p>`;
  }
  if (block.kind === "h2") {
    return `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${renderInlineWordRuns(block.text)}</w:p>`;
  }
  if (block.kind === "h3") {
    return `<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr>${renderInlineWordRuns(block.text)}</w:p>`;
  }
  if (block.kind === "li") {
    return `<w:p><w:pPr><w:ind w:left="360"/></w:pPr><w:r><w:t xml:space="preserve">• </w:t></w:r>${renderInlineWordRuns(block.text)}</w:p>`;
  }
  if (block.kind === "quote") {
    return `<w:p><w:pPr><w:ind w:left="480"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="D95D24"/></w:pBdr></w:pPr><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">${escapeXml(block.text)}</w:t></w:r></w:p>`;
  }
  return `<w:p>${renderInlineWordRuns(block.text)}</w:p>`;
}

export async function writeDocxDocument(
  absPath: string,
  blocks: DocxBlock[],
): Promise<{ blockCount: number; wordCount: number; sizeBytes: number }> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:color w:val="1A1614"/></w:rPr>
    <w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="280" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="1A1614"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="220" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="D95D24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/><w:color w:val="4A423C"/></w:rPr>
  </w:style>
</w:styles>`,
  );

  const safeBlocks: DocxBlock[] = blocks.length > 0 ? blocks : [{ kind: "p", text: "" }];
  const bodyXml = safeBlocks.map(renderDocxBlockXml).join("");
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>
</w:document>`,
  );

  const outBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const sizeBytes = atomicWriteBuffer(absPath, outBuf);
  const allText = safeBlocks
    .map((b) => (b.kind === "table" ? b.rows.flat().join(" ") : b.text))
    .join(" ")
    .trim();
  const wordCount = allText ? allText.split(/\s+/).filter(Boolean).length : 0;
  return { blockCount: safeBlocks.length, wordCount, sizeBytes };
}

export async function writeDocxFromMarkdown(
  absPath: string,
  markdown: string,
): Promise<{ blockCount: number; wordCount: number; sizeBytes: number }> {
  return writeDocxDocument(absPath, parseMarkdownToDocxBlocks(markdown));
}

/**
 * Lossless surgical find/replace directly inside an existing `.docx`'s `word/document.xml`.
 * Preserves existing styles, headers, footers, images, tables, and untouched paragraphs.
 */
export async function patchDocxText(
  absPath: string,
  replacements: { find: string; replace: string; replaceAll?: boolean }[],
): Promise<{ applied: number; sizeBytes: number }> {
  const zip = await JSZip.loadAsync(readFileSync(absPath));
  const docFile = zip.file("word/document.xml");
  if (!docFile) throw new Error("Invalid .docx archive: missing word/document.xml");
  let xml = await docFile.async("string");
  let applied = 0;

  for (const rep of replacements) {
    if (!rep.find) continue;
    const escapedFind = escapeXml(rep.find);
    const escapedReplace = escapeXml(rep.replace);

    // Fast path: match directly inside existing <w:t> runs
    if (xml.includes(escapedFind)) {
      if (rep.replaceAll) {
        const parts = xml.split(escapedFind);
        applied += parts.length - 1;
        xml = parts.join(escapedReplace);
      } else {
        xml = xml.replace(escapedFind, escapedReplace);
        applied += 1;
      }
      continue;
    }

    // Paragraph-coalescing path: when Word splits one phrase across multiple <w:r><w:t> runs
    let replacedInPass = false;
    xml = xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (pXml) => {
      if (replacedInPass && !rep.replaceAll) return pXml;
      const runs = [...pXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)];
      if (runs.length === 0) return pXml;
      const fullText = runs.map((m) => decodeXmlEntities(m[1] ?? "")).join("");
      if (!fullText.includes(rep.find)) return pXml;

      const nextText = rep.replaceAll
        ? fullText.split(rep.find).join(rep.replace)
        : fullText.replace(rep.find, rep.replace);
      applied += 1;
      replacedInPass = true;

      // Preserve paragraph properties (<w:pPr>) and first run properties (<w:rPr>)
      const pOpen = /^<w:p\b[^>]*>/.exec(pXml)?.[0] ?? "<w:p>";
      const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(pXml)?.[0] ?? "";
      const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(pXml)?.[0] ?? "";
      return `${pOpen}${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(nextText)}</w:t></w:r></w:p>`;
    });
  }

  zip.file("word/document.xml", xml);
  const outBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const sizeBytes = atomicWriteBuffer(absPath, outBuf);
  return { applied, sizeBytes };
}

// ─── Native PowerPoint (`.pptx`) OOXML Writer & Slide Patcher ─────────────────

function renderPptxParagraphs(text: string, fontSizeHundredthsPt: number, bold: boolean, colorHex: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  return lines
    .map(
      (line) =>
        `<a:p><a:r><a:rPr lang="en-US" sz="${fontSizeHundredthsPt}"${bold ? ' b="1"' : ""} dirty="0"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill></a:rPr><a:t>${escapeXml(line)}</a:t></a:r></a:p>`,
    )
    .join("");
}

function buildSlideXml(slide: SlideDraft, index: number): string {
  const titleXml = renderPptxParagraphs(slide.title || `Slide ${index + 1}`, 3200, true, "1A1614");
  const bodyXml = renderPptxParagraphs(slide.body || "", 1800, false, "4A423C");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFDF9"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="457200"/><a:ext cx="10820400" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${titleXml}</p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="1752600"/><a:ext cx="10820400" cy="4572000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${bodyXml}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function buildNotesSlideXml(notes: string): string {
  const notesXml = renderPptxParagraphs(notes, 1400, false, "333333");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${notesXml}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

export async function writePptxPresentation(
  absPath: string,
  slides: SlideDraft[],
): Promise<{ slideCount: number; sizeBytes: number }> {
  const safeSlides: SlideDraft[] = slides.length > 0 ? slides : [{ title: "Untitled Deck", body: "" }];
  const zip = new JSZip();

  const slideContentOverrides = safeSlides
    .map((s, i) => {
      const idx = i + 1;
      const noteOverride = s.notes?.trim()
        ? `\n  <Override PartName="/ppt/notesSlides/notesSlide${idx}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        : "";
      return `  <Override PartName="/ppt/slides/slide${idx}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>${noteOverride}`;
    })
    .join("\n");

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${slideContentOverrides}
</Types>`,
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  );

  const presSlideIds = safeSlides
    .map((_s, i) => `    <p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`)
    .join("\n");
  const presSlideRels = safeSlides
    .map(
      (_s, i) =>
        `  <Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
    )
    .join("\n");

  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
${presSlideIds}
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
  );

  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${presSlideRels}
</Relationships>`,
  );

  zip.file(
    "ppt/slideMasters/slideMaster1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`,
  );

  zip.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
  );

  zip.file(
    "ppt/slideLayouts/slideLayout1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="obj">
  <p:cSld name="Title and Content"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`,
  );

  zip.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
  );

  zip.file(
    "ppt/theme/theme1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Neev">
  <a:themeElements>
    <a:clrScheme name="Neev">
      <a:dk1><a:srgbClr val="1A1614"/></a:dk1><a:lt1><a:srgbClr val="FFFDF9"/></a:lt1>
      <a:dk2><a:srgbClr val="4A423C"/></a:dk2><a:lt2><a:srgbClr val="F5EFE6"/></a:lt2>
      <a:accent1><a:srgbClr val="D95D24"/></a:accent1><a:accent2><a:srgbClr val="157347"/></a:accent2>
      <a:accent3><a:srgbClr val="B45309"/></a:accent3><a:accent4><a:srgbClr val="2B5B84"/></a:accent4>
      <a:accent5><a:srgbClr val="766D65"/></a:accent5><a:accent6><a:srgbClr val="C1121F"/></a:accent6>
      <a:hlink><a:srgbClr val="D95D24"/></a:hlink><a:folHlink><a:srgbClr val="766D65"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Neev">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Neev"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`,
  );

  for (let i = 0; i < safeSlides.length; i++) {
    const idx = i + 1;
    const s = safeSlides[i]!;
    zip.file(`ppt/slides/slide${idx}.xml`, buildSlideXml(s, i));
    const hasNotes = Boolean(s.notes && s.notes.trim());
    const notesRel = hasNotes
      ? `\n  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${idx}.xml"/>`
      : "";
    zip.file(
      `ppt/slides/_rels/slide${idx}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${notesRel}
</Relationships>`,
    );
    if (hasNotes) {
      zip.file(`ppt/notesSlides/notesSlide${idx}.xml`, buildNotesSlideXml(s.notes!.trim()));
    }
  }

  const outBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const sizeBytes = atomicWriteBuffer(absPath, outBuf);
  return { slideCount: safeSlides.length, sizeBytes };
}

export async function patchPptxSlides(
  absPath: string,
  edits: { slide?: number; title?: string; body?: string; notes?: string; action?: "update" | "append" | "delete" }[],
): Promise<{ slideCount: number; applied: number; sizeBytes: number }> {
  const existing = existsSync(absPath)
    ? ((await readOfficeDocument(absPath)) as OfficePresentationResult).slides.map((s) => ({
        title: s.title,
        body: s.body,
        notes: s.notes,
      }))
    : [];

  let applied = 0;
  for (const ed of edits) {
    const action = ed.action ?? (ed.slide !== undefined ? "update" : "append");
    if (action === "append") {
      existing.push({ title: ed.title ?? `Slide ${existing.length + 1}`, body: ed.body ?? "", notes: ed.notes ?? "" });
      applied++;
    } else if (action === "delete" && ed.slide !== undefined) {
      const idx = ed.slide - 1;
      if (idx >= 0 && idx < existing.length) {
        existing.splice(idx, 1);
        applied++;
      }
    } else if (ed.slide !== undefined) {
      const idx = ed.slide - 1;
      if (idx >= 0 && idx < existing.length) {
        const cur = existing[idx]!;
        existing[idx] = {
          title: ed.title !== undefined ? ed.title : cur.title,
          body: ed.body !== undefined ? ed.body : cur.body,
          notes: ed.notes !== undefined ? ed.notes : cur.notes,
        };
        applied++;
      }
    }
  }

  const res = await writePptxPresentation(absPath, existing);
  return { ...res, applied };
}

/** Zero-dependency PNG / JPEG / GIF dimension reader from file header bytes. */
export function readImageDimensions(buf: Buffer): { width: number; height: number } | null {
  try {
    // PNG: 8-byte signature + IHDR chunk (width at offset 16, height at offset 20)
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // GIF: width LE @ 6, height LE @ 8
    if (buf.length >= 10 && buf.subarray(0, 3).toString("ascii") === "GIF") {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    // JPEG: scan SOF0/SOF2 markers
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) break;
        const marker = buf[off + 1]!;
        const len = buf.readUInt16BE(off + 2);
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
        }
        if (len < 2) break;
        off += 2 + len;
      }
    }
  } catch {
    // ignore malformed image header
  }
  return null;
}

/** Fast metadata summary for uploaded / created files (pages, rows × cols, sheets, slides, dimensions). */
export async function extractFileQuickMeta(absPath: string): Promise<FileQuickMeta> {
  const ext = extname(absPath).toLowerCase();
  const sizeBytes = statSync(absPath).size;
  const sizeLabel =
    sizeBytes >= 1024 * 1024
      ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : sizeBytes >= 1024
        ? `${Math.round(sizeBytes / 1024)} KB`
        : `${sizeBytes} B`;

  try {
    if (ext === ".pdf" && sizeBytes <= 25 * 1024 * 1024) {
      const doc = await PDFDocument.load(readFileSync(absPath), { ignoreEncryption: true });
      const pages = doc.getPageCount();
      return { pages, summary: `${pages} page${pages === 1 ? "" : "s"} · ${sizeLabel}` };
    }
    if (ext === ".csv" || ext === ".tsv") {
      const text = readFileSync(absPath, "utf8").slice(0, 512_000);
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const sep = ext === ".tsv" ? "\t" : ",";
      const cols = lines[0] ? lines[0].split(sep).length : 0;
      return { rows: lines.length, cols, summary: `${lines.length} rows × ${cols} cols · ${sizeLabel}` };
    }
    if (OFFICE_SPREADSHEET_EXTS.has(ext) && sizeBytes <= 15 * 1024 * 1024) {
      const parsed = (await readOfficeDocument(absPath, { maxRows: 500 })) as OfficeSpreadsheetResult;
      const first = parsed.sheets[0];
      const rows = first?.rowCount ?? 0;
      const cols = first?.colCount ?? 0;
      return {
        sheets: parsed.sheetNames.length,
        rows,
        cols,
        summary: `${parsed.sheetNames.length} sheet${parsed.sheetNames.length === 1 ? "" : "s"} · ${rows} rows · ${sizeLabel}`,
      };
    }
    if (OFFICE_WORD_EXTS.has(ext) && sizeBytes <= 15 * 1024 * 1024) {
      const parsed = (await readOfficeDocument(absPath)) as OfficeWordResult;
      return { words: parsed.wordCount, summary: `${parsed.wordCount.toLocaleString()} words · ${sizeLabel}` };
    }
    if (OFFICE_PPT_EXTS.has(ext) && sizeBytes <= 25 * 1024 * 1024) {
      const parsed = (await readOfficeDocument(absPath)) as OfficePresentationResult;
      return { slides: parsed.slideCount, summary: `${parsed.slideCount} slide${parsed.slideCount === 1 ? "" : "s"} · ${sizeLabel}` };
    }
    if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".gif") {
      const dims = readImageDimensions(readFileSync(absPath).subarray(0, 65_536));
      if (dims) {
        return { width: dims.width, height: dims.height, summary: `${dims.width}×${dims.height} · ${sizeLabel}` };
      }
    }
    if ([".md", ".markdown", ".mmd", ".txt", ".json", ".ts", ".tsx", ".js", ".py", ".html", ".css", ".yaml", ".yml", ".sql"].includes(ext)) {
      const text = readFileSync(absPath, "utf8").slice(0, 512_000);
      const lines = text.split(/\r?\n/).length;
      return { lines, summary: `${lines} lines · ${sizeLabel}` };
    }
  } catch {
    // fall back to size-only summary
  }
  return { summary: sizeLabel };
}
