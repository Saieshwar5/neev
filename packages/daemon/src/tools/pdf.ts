/**
 * Real PDF Workbench Engine for Neev (`pdf-lib` + `pdfjs-dist`).
 *
 * Powers Kiran's PDF tools (`pdf_read_pages`, `pdf_annotate_or_fill`, `pdf_merge_split`)
 * and STUDIO's multi-page PDF inspection & editing inside `~/neev/files/`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export interface PdfPageText {
  page: number;
  text: string;
}

export interface PdfReadResult {
  pageCount: number;
  pages: PdfPageText[];
}

export async function readPdfPages(
  absPath: string,
  opts?: { startPage?: number; endPage?: number; maxCharsPerPage?: number },
): Promise<PdfReadResult> {
  const bytes = new Uint8Array(readFileSync(absPath));
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as {
    getDocument: (src: { data: Uint8Array; useSystemFonts?: boolean; isEvalSupported?: boolean }) => {
      promise: Promise<{
        numPages: number;
        getPage: (n: number) => Promise<{
          getTextContent: () => Promise<{ items: { str?: string; hasEOL?: boolean }[] }>;
        }>;
        destroy: () => Promise<void>;
      }>;
    };
  };

  const loadingTask = pdfjs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false });
  const doc = await loadingTask.promise;
  try {
    const total = doc.numPages;
    const start = Math.max(1, opts?.startPage ?? 1);
    const end = Math.min(total, opts?.endPage ?? Math.min(total, start + 19));
    const maxChars = opts?.maxCharsPerPage ?? 6000;
    const pages: PdfPageText[] = [];

    for (let i = start; i <= end; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const chunks: string[] = [];
      for (const item of tc.items) {
        if (typeof item.str === "string") {
          chunks.push(item.str);
          if (item.hasEOL) chunks.push("\n");
          else chunks.push(" ");
        }
      }
      const text = chunks
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim()
        .slice(0, maxChars);
      pages.push({ page: i, text });
    }
    return { pageCount: total, pages };
  } finally {
    const maybeDestroy = (doc as unknown as { destroy?: () => Promise<void> }).destroy;
    if (typeof maybeDestroy === "function") await maybeDestroy.call(doc);
    else {
      const taskDestroy = (loadingTask as unknown as { destroy?: () => Promise<void> }).destroy;
      if (typeof taskDestroy === "function") await taskDestroy.call(loadingTask);
    }
  }
}

export interface PdfAnnotationOp {
  kind: "text" | "highlight" | "form_field";
  /** 1-based page number (required for text & highlight) */
  page?: number;
  /** Normalized 0..1 coordinates from top-left (converted to PDF bottom-left automatically), or raw PDF points if > 1 */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  fontSize?: number;
  color?: "terracotta" | "ink" | "emerald" | "yellow" | "red";
  fieldName?: string;
  value?: string;
}

function pickColor(name?: PdfAnnotationOp["color"]) {
  switch (name) {
    case "terracotta":
      return rgb(0.85, 0.36, 0.14);
    case "emerald":
      return rgb(0.08, 0.45, 0.28);
    case "yellow":
      return rgb(0.96, 0.78, 0.18);
    case "red":
      return rgb(0.76, 0.07, 0.12);
    case "ink":
    default:
      return rgb(0.1, 0.09, 0.08);
  }
}

export async function annotateOrFillPdf(
  inputAbs: string,
  outputAbs: string,
  ops: PdfAnnotationOp[],
): Promise<{ pageCount: number; applied: number }> {
  const doc = await PDFDocument.load(readFileSync(inputAbs));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  let applied = 0;

  for (const op of ops) {
    if (op.kind === "form_field" && op.fieldName) {
      const form = doc.getForm();
      try {
        const tf = form.getTextField(op.fieldName);
        tf.setText(op.value ?? "");
        applied++;
      } catch {
        // fallback skip missing field
      }
      continue;
    }

    const pageIdx = Math.max(0, Math.min(pages.length - 1, (op.page ?? 1) - 1));
    const page = pages[pageIdx];
    if (!page) continue;
    const { width: pw, height: ph } = page.getSize();

    const rawX = op.x ?? 0.08;
    const rawY = op.y ?? 0.1;
    const px = rawX <= 1 ? rawX * pw : rawX;
    // Top-left normalized y -> PDF bottom-left coordinate
    const pyTop = rawY <= 1 ? rawY * ph : rawY;

    if (op.kind === "text" && op.text) {
      const size = op.fontSize ?? 11;
      const py = Math.max(12, ph - pyTop - size);
      page.drawText(op.text, {
        x: px,
        y: py,
        size,
        font,
        color: pickColor(op.color ?? "terracotta"),
        maxWidth: Math.max(120, pw - px - 24),
      });
      applied++;
    } else if (op.kind === "highlight") {
      const rawW = op.width ?? 0.25;
      const rawH = op.height ?? 0.04;
      const rw = rawW <= 1 ? rawW * pw : rawW;
      const rh = rawH <= 1 ? rawH * ph : rawH;
      const py = Math.max(0, ph - pyTop - rh);
      page.drawRectangle({
        x: px,
        y: py,
        width: rw,
        height: rh,
        color: pickColor(op.color ?? "yellow"),
        opacity: 0.28,
        borderColor: pickColor(op.color ?? "terracotta"),
        borderWidth: 1,
      });
      applied++;
    }
  }

  mkdirSync(dirname(outputAbs), { recursive: true });
  writeFileSync(outputAbs, await doc.save());
  return { pageCount: pages.length, applied };
}

export async function mergeOrSplitPdf(
  inputPaths: string[],
  outputAbs: string,
  pageNumbers?: number[],
): Promise<{ pageCount: number }> {
  const outDoc = await PDFDocument.create();
  if (inputPaths.length === 1 && pageNumbers && pageNumbers.length > 0) {
    const src = await PDFDocument.load(readFileSync(inputPaths[0]!));
    const indices = pageNumbers
      .map((p) => p - 1)
      .filter((i) => i >= 0 && i < src.getPageCount());
    const copied = await outDoc.copyPages(src, indices);
    for (const p of copied) outDoc.addPage(p);
  } else {
    for (const filePath of inputPaths) {
      const src = await PDFDocument.load(readFileSync(filePath));
      const copied = await outDoc.copyPages(src, src.getPageIndices());
      for (const p of copied) outDoc.addPage(p);
    }
  }
  mkdirSync(dirname(outputAbs), { recursive: true });
  writeFileSync(outputAbs, await outDoc.save());
  return { pageCount: outDoc.getPageCount() };
}

export async function createPdfFromText(
  outputAbs: string,
  title: string,
  pagesText: string[],
): Promise<{ pageCount: number }> {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < Math.max(1, pagesText.length); i++) {
    const page = doc.addPage([595, 842]); // A4
    const { height } = page.getSize();
    if (i === 0) {
      page.drawText(title, { x: 48, y: height - 64, size: 18, font: fontBold, color: rgb(0.1, 0.09, 0.08) });
      page.drawLine({ start: { x: 48, y: height - 76 }, end: { x: 547, y: height - 76 }, thickness: 1.5, color: rgb(0.85, 0.36, 0.14) });
    }
    const body = pagesText[i] ?? "";
    const lines = body.split(/\r?\n/);
    let y = i === 0 ? height - 104 : height - 64;
    for (const line of lines) {
      if (y < 52) break;
      page.drawText(line.slice(0, 96), { x: 48, y, size: 11, font, color: rgb(0.15, 0.14, 0.13) });
      y -= 17;
    }
    page.drawText(`Page ${i + 1} of ${Math.max(1, pagesText.length)}`, {
      x: 48,
      y: 28,
      size: 9,
      font,
      color: rgb(0.45, 0.42, 0.39),
    });
  }

  mkdirSync(dirname(outputAbs), { recursive: true });
  writeFileSync(outputAbs, await doc.save());
  return { pageCount: doc.getPageCount() };
}
