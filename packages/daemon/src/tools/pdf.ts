/**
 * Real PDF Workbench Engine for Neev (`pdf-lib` + `pdfjs-dist`).
 *
 * Powers Kiran's PDF tools (`pdf_read_pages`, `pdf_list_fields`, `pdf_annotate_or_fill`,
 * `pdf_merge_split`, `pdf_create`) and interactive PDF form/annotation editing inside the Viewport.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFTextField,
  StandardFonts,
  rgb,
  type PDFFont,
} from "pdf-lib";

export interface PdfPageText {
  page: number;
  text: string;
}

export interface PdfReadResult {
  pageCount: number;
  pages: PdfPageText[];
}

export interface PdfFormFieldInfo {
  name: string;
  type: "text" | "checkbox" | "dropdown" | "radio" | "option_list" | "other";
  value: string | boolean | string[];
  options?: string[];
}

/**
 * Safely maps common Unicode business symbols (₹, smart quotes, dashes, arrows, bullets)
 * into WinAnsi-compatible text so `StandardFonts.Helvetica` never throws on real-world docs.
 */
export function sanitizePdfText(input: string): string {
  return String(input ?? "")
    .replace(/₹/g, "Rs.")
    .replace(/€/g, "EUR ")
    .replace(/£/g, "GBP ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/—/g, "--")
    .replace(/–/g, "-")
    .replace(/…/g, "...")
    .replace(/•|▪|◦/g, "-")
    .replace(/→/g, "->")
    .replace(/←/g, "<-")
    .replace(/↔/g, "<->")
    .replace(/×/g, "x")
    .replace(/✓|✔|☑/g, "[x]")
    .replace(/☐/g, "[ ]")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");
}

function atomicWritePdf(outputAbs: string, bytes: Uint8Array): void {
  mkdirSync(dirname(outputAbs), { recursive: true });
  const tmp = `${outputAbs}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, outputAbs);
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

export async function listPdfFormFields(absPath: string): Promise<{ pageCount: number; fields: PdfFormFieldInfo[] }> {
  const doc = await PDFDocument.load(readFileSync(absPath), { ignoreEncryption: true });
  const fields: PdfFormFieldInfo[] = [];
  try {
    const form = doc.getForm();
    for (const field of form.getFields()) {
      const name = field.getName();
      if (field instanceof PDFTextField) {
        fields.push({ name, type: "text", value: field.getText() ?? "" });
      } else if (field instanceof PDFCheckBox) {
        fields.push({ name, type: "checkbox", value: field.isChecked() });
      } else if (field instanceof PDFDropdown) {
        fields.push({ name, type: "dropdown", value: field.getSelected(), options: field.getOptions() });
      } else if (field instanceof PDFRadioGroup) {
        fields.push({ name, type: "radio", value: field.getSelected() ?? "", options: field.getOptions() });
      } else if (field instanceof PDFOptionList) {
        fields.push({ name, type: "option_list", value: field.getSelected(), options: field.getOptions() });
      } else {
        fields.push({ name, type: "other", value: "" });
      }
    }
  } catch {
    // PDF has no AcroForm dictionary
  }
  return { pageCount: doc.getPageCount(), fields };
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
  value?: string | boolean;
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
  const doc = await PDFDocument.load(readFileSync(inputAbs), { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  let applied = 0;

  for (const op of ops) {
    if (op.kind === "form_field" && op.fieldName) {
      try {
        const form = doc.getForm();
        const field = form.getField(op.fieldName);
        if (field instanceof PDFTextField) {
          field.setText(sanitizePdfText(String(op.value ?? "")));
          applied++;
        } else if (field instanceof PDFCheckBox) {
          const checked =
            typeof op.value === "boolean"
              ? op.value
              : /^(true|1|yes|on|checked|x)$/i.test(String(op.value ?? "").trim());
          if (checked) field.check();
          else field.uncheck();
          applied++;
        } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
          field.select(String(op.value ?? ""));
          applied++;
        } else if (field instanceof PDFRadioGroup) {
          field.select(String(op.value ?? ""));
          applied++;
        }
      } catch {
        // skip missing or incompatible field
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
      page.drawText(sanitizePdfText(op.text), {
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

  atomicWritePdf(outputAbs, await doc.save());
  return { pageCount: pages.length, applied };
}

export async function mergeOrSplitPdf(
  inputPaths: string[],
  outputAbs: string,
  pageNumbers?: number[],
): Promise<{ pageCount: number }> {
  const outDoc = await PDFDocument.create();
  if (inputPaths.length === 1 && pageNumbers && pageNumbers.length > 0) {
    const src = await PDFDocument.load(readFileSync(inputPaths[0]!), { ignoreEncryption: true });
    const indices = pageNumbers
      .map((p) => p - 1)
      .filter((i) => i >= 0 && i < src.getPageCount());
    const copied = await outDoc.copyPages(src, indices);
    for (const p of copied) outDoc.addPage(p);
  } else {
    for (const filePath of inputPaths) {
      const src = await PDFDocument.load(readFileSync(filePath), { ignoreEncryption: true });
      const copied = await outDoc.copyPages(src, src.getPageIndices());
      for (const p of copied) outDoc.addPage(p);
    }
  }
  atomicWritePdf(outputAbs, await outDoc.save());
  return { pageCount: outDoc.getPageCount() };
}

function wrapTextToWidth(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const clean = sanitizePdfText(text);
  if (!clean.trim()) return [""];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // Break super-long unspaced tokens cleanly
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let chunk = "";
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function createPdfFromText(
  outputAbs: string,
  title: string,
  pagesText: string[],
): Promise<{ pageCount: number }> {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const pageWidth = 595; // A4
  const pageHeight = 842;
  const marginX = 48;
  const maxWidth = pageWidth - marginX * 2;
  const bottomLimit = 56;

  const sections = pagesText.length > 0 ? pagesText : [""];
  let isFirstPageOverall = true;

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    let page = doc.addPage([pageWidth, pageHeight]);
    let y = pageHeight - 58;

    if (isFirstPageOverall) {
      const titleLines = wrapTextToWidth(title, fontBold, 18, maxWidth);
      for (const tl of titleLines) {
        page.drawText(tl, { x: marginX, y, size: 18, font: fontBold, color: rgb(0.1, 0.09, 0.08) });
        y -= 24;
      }
      page.drawLine({
        start: { x: marginX, y: y + 8 },
        end: { x: pageWidth - marginX, y: y + 8 },
        thickness: 1.5,
        color: rgb(0.85, 0.36, 0.14),
      });
      y -= 14;
      isFirstPageOverall = false;
    }

    const rawLines = (sections[sIdx] ?? "").replace(/\r\n/g, "\n").split("\n");
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        y -= 10;
        if (y < bottomLimit) {
          page = doc.addPage([pageWidth, pageHeight]);
          y = pageHeight - 58;
        }
        continue;
      }

      const h1 = /^#\s+(.+)$/.exec(trimmed);
      const h2 = /^#{2,3}\s+(.+)$/.exec(trimmed);
      const isBullet = /^[-*+]\s+(.+)$/.exec(trimmed);
      const useFont = h1 || h2 ? fontBold : font;
      const fontSize = h1 ? 15 : h2 ? 12.5 : 10.8;
      const lineStep = h1 ? 21 : h2 ? 18 : 15.5;
      const indent = isBullet ? 14 : 0;
      const textBody = h1 ? h1[1]! : h2 ? h2[1]! : isBullet ? `- ${isBullet[1]!}` : trimmed;
      const textColor = h2 ? rgb(0.85, 0.36, 0.14) : h1 ? rgb(0.1, 0.09, 0.08) : rgb(0.16, 0.15, 0.14);

      if (h1 || h2) y -= 4;
      const wrapped = wrapTextToWidth(textBody, useFont, fontSize, maxWidth - indent);
      for (const wl of wrapped) {
        if (y < bottomLimit) {
          page = doc.addPage([pageWidth, pageHeight]);
          y = pageHeight - 58;
        }
        page.drawText(wl, {
          x: marginX + indent,
          y,
          size: fontSize,
          font: useFont,
          color: textColor,
        });
        y -= lineStep;
      }
    }
  }

  // Stamp consistent page numbers after automatic pagination
  const allPages = doc.getPages();
  const totalPages = allPages.length;
  for (let i = 0; i < totalPages; i++) {
    allPages[i]!.drawText(`Page ${i + 1} of ${totalPages}`, {
      x: marginX,
      y: 26,
      size: 9,
      font,
      color: rgb(0.45, 0.42, 0.39),
    });
  }

  atomicWritePdf(outputAbs, await doc.save());
  return { pageCount: totalPages };
}
