/**
 * Native Office Document Engine (`.xlsx`, `.xls`, `.docx`, `.pptx`) + Fast File Metadata Inspector.
 *
 * Powers:
 *   - Agent tools (`doc_read`, `doc_write_xlsx`) in both API Mode (`pi-dev`) & Subscription CLI Mode
 *   - Interactive Right-Browser previews for Excel workbooks, Word documents, and PowerPoint decks
 *   - SQLite FTS5 background content indexing (`files/indexer.ts`)
 *   - Chat upload metadata pills (pages, rows × cols, sheets, slides, image dimensions)
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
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

export interface OfficePresentationResult {
  kind: "presentation";
  slideCount: number;
  slides: { slide: number; text: string; notes: string }[];
  text: string;
}

export type OfficeReadResult = OfficeSpreadsheetResult | OfficeWordResult | OfficePresentationResult;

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

export async function readOfficeDocument(
  absPath: string,
  opts: { sheetName?: string; maxRows?: number; maxChars?: number } = {},
): Promise<OfficeReadResult> {
  const ext = extname(absPath).toLowerCase();
  const maxRows = Math.max(10, Math.min(opts.maxRows ?? 250, 2000));
  const maxChars = Math.max(2000, opts.maxChars ?? 36_000);

  if (OFFICE_SPREADSHEET_EXTS.has(ext)) {
    const buf = readFileSync(absPath);
    const wb = XLSX.read(buf, { type: "buffer", cellDates: true });
    const targetNames = opts.sheetName
      ? wb.SheetNames.filter((n) => n.toLowerCase() === opts.sheetName!.toLowerCase())
      : wb.SheetNames;
    const chosen = targetNames.length > 0 ? targetNames : wb.SheetNames;

    const sheets: ParsedSheet[] = [];
    const textChunks: string[] = [];

    for (const name of chosen.slice(0, 12)) {
      const ws = wb.Sheets[name];
      if (!ws) continue;
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: false });
      const rowCount = aoa.length;
      const trimmed = aoa.slice(0, maxRows).map((row) =>
        (Array.isArray(row) ? row : []).map((cell) => {
          if (cell instanceof Date) return cell.toISOString().slice(0, 10);
          return String(cell ?? "").replace(/\s+/g, " ").trim();
        }),
      );
      const colCount = trimmed.reduce((max, r) => Math.max(max, r.length), 0);
      sheets.push({ name, rowCount, colCount, rows: trimmed });

      const previewLines = trimmed.map((r) => r.join(" | "));
      textChunks.push(
        `## Sheet: ${name} (${rowCount} rows × ${colCount} cols${rowCount > maxRows ? `, showing first ${maxRows}` : ""})\n` +
          previewLines.join("\n"),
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

    const slides: { slide: number; text: string; notes: string }[] = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const slideKey = slideFiles[i]!;
      const slideNum = Number(/slide(\d+)\.xml/i.exec(slideKey)?.[1] ?? i + 1);
      const slideXml = await zip.file(slideKey)!.async("string");
      const text = extractDrawingXmlText(slideXml);
      const notesKey = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      const notesFile = zip.file(notesKey);
      const notes = notesFile ? extractDrawingXmlText(await notesFile.async("string")) : "";
      slides.push({ slide: slideNum, text, notes });
    }

    const combined = slides
      .map((s) => {
        const head = `## Slide ${s.slide}`;
        const body = s.text || "(empty slide)";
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
): { sheetCount: number; totalRows: number; sizeBytes: number } {
  const wb = XLSX.utils.book_new();
  let totalRows = 0;
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i]!;
    const safeName = (sh.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, "_").slice(0, 31) || `Sheet${i + 1}`;
    const ws = XLSX.utils.aoa_to_sheet(sh.rows);
    XLSX.utils.book_append_sheet(wb, ws, safeName);
    totalRows += sh.rows.length;
  }
  const outBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  mkdirSync(dirname(absPath), { recursive: true });
  const tmp = `${absPath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, outBuf);
  renameSync(tmp, absPath);
  return {
    sheetCount: sheets.length,
    totalRows,
    sizeBytes: outBuf.byteLength,
  };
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
    if ([".md", ".txt", ".json", ".ts", ".tsx", ".js", ".py", ".html", ".css", ".yaml", ".yml", ".sql"].includes(ext)) {
      const text = readFileSync(absPath, "utf8").slice(0, 512_000);
      const lines = text.split(/\r?\n/).length;
      return { lines, summary: `${lines} lines · ${sizeLabel}` };
    }
  } catch {
    // fall back to size-only summary
  }
  return { summary: sizeLabel };
}
