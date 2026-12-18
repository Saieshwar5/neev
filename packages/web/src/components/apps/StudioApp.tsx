import React, { useEffect, useMemo, useRef, useState } from "react";
import type { RightWingContext, VisualPin } from "@neev/core";
import { SectionLabel } from "@neev/ui-kit";
import { api, type StudioDiffPayload, type StudioFileSummary } from "../../api.ts";
import { MarkdownView } from "../MarkdownView.tsx";
import { PinOverlay } from "../PinOverlay.tsx";
import { PdfWorkbench } from "./PdfWorkbench.tsx";

interface Props {
  neevHome: string;
  deliverableCount: number;
  initialFilePath?: { id: number; path: string } | null;
  onStudioContextChange?: (studio: RightWingContext["studio"], pins?: VisualPin[]) => void;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { headers: [], rows: [] };
  const splitRow = (line: string) => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if ((ch === "," || ch === "\t") && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitRow(lines[0]!);
  const rows = lines.slice(1).map(splitRow);
  return { headers, rows };
}

function serializeCsv(headers: string[], rows: string[][]): string {
  const esc = (cell: string) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
  return [headers.map(esc).join(","), ...rows.map((r) => headers.map((_, ci) => esc(r[ci] ?? "")).join(","))].join("\n") + "\n";
}

interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText ? beforeText.split(/\r?\n/) : [];
  const b = afterText ? afterText.split(/\r?\n/) : [];
  const maxN = 400;
  const al = a.slice(0, maxN);
  const bl = b.slice(0, maxN);
  const n = al.length;
  const m = bl.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = al[i] === bl[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (al[i] === bl[j]) {
      out.push({ kind: "same", text: al[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", text: al[i]! });
      i++;
    } else {
      out.push({ kind: "add", text: bl[j]! });
      j++;
    }
  }
  while (i < n) out.push({ kind: "del", text: al[i++]! });
  while (j < m) out.push({ kind: "add", text: bl[j++]! });
  return out;
}

export function StudioApp(props: Props) {
  const [files, setFiles] = useState<StudioFileSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<{
    path: string;
    name: string;
    ext: string;
    sizeBytes: number;
    isBinary: boolean;
    content: string | null;
  } | null>(null);
  const [diffInfo, setDiffInfo] = useState<StudioDiffPayload | null>(null);
  const [mode, setMode] = useState<"preview" | "edit" | "diff">("preview");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pdfReloadKey, setPdfReloadKey] = useState(1);

  // CSV interactive filter/sort/edit/selection
  const [csvQuery, setCsvQuery] = useState("");
  const [csvSortCol, setCsvSortCol] = useState<number | null>(null);
  const [csvSortAsc, setCsvSortAsc] = useState(true);
  const [csvRowsEdit, setCsvRowsEdit] = useState<string[][] | null>(null);
  const [csvHeadersEdit, setCsvHeadersEdit] = useState<string[]>([]);
  const [csvDirty, setCsvDirty] = useState(false);
  const [selectedCsvRows, setSelectedCsvRows] = useState<number[]>([]);
  const [editingCell, setEditingCell] = useState<{ ri: number; ci: number } | null>(null);

  // Image Pin mode
  const [imgPinMode, setImgPinMode] = useState(false);
  const [imgPins, setImgPins] = useState<VisualPin[]>([]);
  const imgPreviewRef = useRef<HTMLImageElement | null>(null);

  // New file creation
  const [newOpen, setNewOpen] = useState(false);
  const [newFileName, setNewFileName] = useState("strategy-note.md");

  async function loadFiles(selectPath?: string) {
    setLoadingList(true);
    try {
      const res = await api.studioListFiles();
      setFiles(res.files);
      const target = selectPath ?? activePath ?? res.files[0]?.path ?? null;
      if (target && res.files.some((f) => f.path === target)) {
        await openFile(target);
      } else if (!target) {
        setActivePath(null);
        setActiveFile(null);
        setDiffInfo(null);
        props.onStudioContextChange?.(undefined, []);
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingList(false);
    }
  }

  async function openFile(path: string) {
    setActivePath(path);
    setNotice(null);
    setCsvQuery("");
    setCsvSortCol(null);
    setSelectedCsvRows([]);
    setEditingCell(null);
    setCsvDirty(false);
    setImgPinMode(false);
    setImgPins([]);
    try {
      const res = await api.studioReadFile(path);
      setActiveFile(res);
      setDraft(res.content ?? "");
      setMode("preview");
      setPdfReloadKey((k) => k + 1);
      if ((res.ext === ".csv" || res.ext === ".tsv") && res.content) {
        const parsed = parseCsv(res.content);
        setCsvHeadersEdit(parsed.headers);
        setCsvRowsEdit(parsed.rows);
      } else {
        setCsvRowsEdit(null);
        setCsvHeadersEdit([]);
      }
      props.onStudioContextChange?.({ path: res.path, ext: res.ext }, []);
      if (!res.isBinary) {
        const d = await api.studioDiff(path).catch(() => null);
        setDiffInfo(d);
      } else {
        setDiffInfo(null);
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void loadFiles();
  }, [props.deliverableCount]);

  useEffect(() => {
    if (props.initialFilePath?.path) {
      void loadFiles(props.initialFilePath.path);
    }
  }, [props.initialFilePath?.id]);

  // Sync CSV row selection to Eye Sync
  useEffect(() => {
    if (!activeFile || (activeFile.ext !== ".csv" && activeFile.ext !== ".tsv")) return;
    const snippet =
      selectedCsvRows.length > 0 && csvRowsEdit
        ? selectedCsvRows
            .map((ri) => `Row ${ri + 1}: ${(csvRowsEdit[ri] ?? []).join(" | ")}`)
            .join("\n")
        : undefined;
    props.onStudioContextChange?.({
      path: activeFile.path,
      ext: activeFile.ext,
      selectedRows: selectedCsvRows.map((r) => r + 1),
      selectionSnippet: snippet,
    });
  }, [selectedCsvRows, activeFile?.path]);

  async function handleSave() {
    if (!activePath) return;
    setSaving(true);
    try {
      await api.studioSaveFile(activePath, draft);
      setNotice(`Saved ${activePath}`);
      await loadFiles(activePath);
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCsv() {
    if (!activePath || !csvRowsEdit) return;
    setSaving(true);
    try {
      const content = serializeCsv(csvHeadersEdit, csvRowsEdit);
      await api.studioSaveFile(activePath, content);
      setCsvDirty(false);
      setNotice(`Saved ${csvRowsEdit.length} rows to ${activePath}`);
      await loadFiles(activePath);
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleUndoKiranEdit() {
    if (!diffInfo?.undoId || !activePath) return;
    setUndoing(true);
    try {
      const res = await api.undoSnapshot(diffInfo.undoId);
      setNotice(res.summary);
      await loadFiles(activePath);
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setUndoing(false);
    }
  }

  async function handleCreateFile(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = newFileName.trim().replace(/^\/+/, "");
    if (!cleaned) return;
    if (cleaned.toLowerCase().endsWith(".pdf")) {
      await api.invokeTool("pdf_create", {
        path: cleaned,
        title: cleaned.replace(/\.pdf$/i, ""),
        pages: [
          "Executive Summary\n\nPrepared in Neev Studio.\nUse Pin Page to drop numbered pins directly on this PDF and ask Kiran to review, highlight, or stamp edits.",
          "Appendix & Next Actions\n\n1. Review key clauses and pricing terms.\n2. Drop a pin on any section to annotate with Kiran.",
        ],
      });
      setNewOpen(false);
      setNewFileName("brief.md");
      await loadFiles(cleaned);
      props.onRefresh();
      return;
    }

    const starter = cleaned.endsWith(".csv")
      ? "SKU,Category,Cost,Price,Qty\nBottle-1L,Core,420,1499,120\nTumbler-350ml,Core,260,899,85\n"
      : cleaned.endsWith(".html")
        ? "<!doctype html><html><body style='font-family:sans-serif;padding:24px'><h1>Live Prototype</h1><p>Ask Kiran to design this page.</p></body></html>\n"
        : `# ${cleaned.replace(/\.[^.]+$/, "")}\n\n- Objective:\n- Key Decisions:\n`;
    await api.studioSaveFile(cleaned, starter);
    setNewOpen(false);
    setNewFileName("brief.md");
    await loadFiles(cleaned);
    if (!cleaned.endsWith(".csv")) setMode("edit");
    props.onRefresh();
  }

  const csvData = useMemo(() => {
    if (!activeFile || (activeFile.ext !== ".csv" && activeFile.ext !== ".tsv") || !csvRowsEdit) {
      return null;
    }
    const q = csvQuery.trim().toLowerCase();
    const indexed = csvRowsEdit.map((row, origIdx) => ({ row, origIdx }));
    let rows = q ? indexed.filter((item) => item.row.some((cell) => cell.toLowerCase().includes(q))) : [...indexed];
    if (csvSortCol !== null) {
      rows.sort((a, b) => {
        const av = a.row[csvSortCol] ?? "";
        const bv = b.row[csvSortCol] ?? "";
        const an = Number(av.replace(/[,$₹%]/g, ""));
        const bn = Number(bv.replace(/[,$₹%]/g, ""));
        const cmp =
          Number.isFinite(an) && Number.isFinite(bn) && av !== "" && bv !== ""
            ? an - bn
            : av.localeCompare(bv);
        return csvSortAsc ? cmp : -cmp;
      });
    }
    const totals = csvHeadersEdit.map((_, ci) => {
      const nums = rows
        .map((r) => Number((r.row[ci] ?? "").replace(/[,$₹%]/g, "")))
        .filter((n) => Number.isFinite(n));
      if (nums.length === 0 || nums.length < rows.length * 0.6) return null;
      return nums.reduce((acc, n) => acc + n, 0);
    });
    return { headers: csvHeadersEdit, rows, totals };
  }, [activeFile, csvRowsEdit, csvHeadersEdit, csvQuery, csvSortCol, csvSortAsc]);

  const diffLines = useMemo(() => {
    if (!diffInfo?.hasDiff) return [];
    return computeLineDiff(diffInfo.before, diffInfo.current);
  }, [diffInfo]);

  const isImage = Boolean(activeFile && [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(activeFile.ext));
  const isPdf = activeFile?.ext === ".pdf";
  const isHtml = Boolean(activeFile && [".html", ".htm", ".svg"].includes(activeFile.ext));
  const isMarkdown = Boolean(activeFile && [".md", ".markdown"].includes(activeFile.ext));

  return (
    <div className="right-viewport">
      {/* HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Visual Co-Pilot Workbench · PDF · Diff · Spreadsheets · ~/neev/files/</SectionLabel>
          <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>Studio</h2>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="neev-btn" onClick={() => setNewOpen((v) => !v)}>
            + New File
          </button>
          <button
            className="neev-btn neev-btn-accent"
            onClick={() =>
              props.onDraftToChat(
                "Create a structured Markdown strategy brief, CSV pricing sheet, or multi-page PDF inside ~/neev/files/ so we can review and edit it together in STUDIO.",
              )
            }
          >
            Ask Kiran to Draft ↳
          </button>
        </div>
      </div>

      {notice && (
        <div className="neev-card-quiet" style={{ padding: "7px 11px", fontSize: 12, fontWeight: 600, display: "flex", justifyContent: "space-between" }}>
          <span>{notice}</span>
          <button className="micro-action-btn" onClick={() => setNotice(null)}>✕</button>
        </div>
      )}

      {newOpen && (
        <form className="neev-card" style={{ padding: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }} onSubmit={handleCreateFile}>
          <input
            className="neev-input"
            style={{ flex: "1 1 200px" }}
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            placeholder="brief.md, bom.csv, vendor-agreement.pdf, mockup.html…"
            autoFocus
          />
          <button type="submit" className="neev-btn neev-btn-accent" style={{ flexShrink: 0 }}>
            Create
          </button>
          <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setNewOpen(false)}>
            Cancel
          </button>
        </form>
      )}

      {/* FILE PILL BAR */}
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
        {files.map((f) => {
          const active = f.path === activePath;
          return (
            <button
              key={f.path}
              type="button"
              onClick={() => void openFile(f.path)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "5px 10px",
                borderRadius: 4,
                border: active ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                background: active ? "var(--bg-elevated)" : "var(--bg-surface)",
                color: "var(--ink-primary)",
                fontSize: 12,
                fontWeight: active ? 800 : 600,
                cursor: "pointer",
                flexShrink: 0,
                boxShadow: active ? "var(--shadow-step-sm)" : "none",
              }}
            >
              <span className="tabular" style={{ fontSize: 9.5, color: "var(--agent-accent)", fontWeight: 800 }}>
                {(f.ext.slice(1) || "TXT").toUpperCase()}
              </span>
              <span>{f.path}</span>
              <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                {formatSize(f.sizeBytes)}
              </span>
            </button>
          );
        })}
        {!loadingList && files.length === 0 && (
          <div className="neev-card-quiet" style={{ padding: 18, width: "100%", textAlign: "center", fontSize: 13, color: "var(--ink-secondary)" }}>
            <b>Your drafting table is empty.</b> Click <b>+ New File</b> (try <code>contract.pdf</code>,{" "}
            <code>bom.csv</code>, or <code>plan.md</code>) or ask Kiran to draft a deliverable to{" "}
            <code>~/neev/files/</code>.
          </div>
        )}
      </div>

      {/* ACTIVE FILE WORKBENCH */}
      {activeFile && (
        <div className="neev-card-quiet" style={{ padding: 0, overflow: "hidden", display: "flex", flexDirection: "column", flex: 1, minHeight: 440 }}>
          {/* File Toolbar */}
          <div
            style={{
              padding: "9px 13px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontWeight: 800, fontSize: 13.5 }}>{activeFile.path}</span>
              <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                {formatSize(activeFile.sizeBytes)}
              </span>
              {diffInfo?.hasDiff && (
                <span className="neev-badge tabular" style={{ fontSize: 10, color: "var(--agent-accent)" }}>
                  Kiran edited
                </span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {!activeFile.isBinary && (
                <div className="segmented" style={{ fontSize: 11 }}>
                  <button className={mode === "preview" ? "active" : ""} onClick={() => setMode("preview")}>
                    Preview
                  </button>
                  <button className={mode === "edit" ? "active" : ""} onClick={() => setMode("edit")}>
                    Edit
                  </button>
                  {diffInfo?.hasDiff && (
                    <button className={mode === "diff" ? "active" : ""} onClick={() => setMode("diff")}>
                      Diff
                    </button>
                  )}
                </div>
              )}

              {diffInfo?.hasDiff && diffInfo.undoId && (
                <button
                  type="button"
                  className="neev-btn"
                  style={{ padding: "3px 9px", fontSize: 11 }}
                  disabled={undoing}
                  onClick={() => void handleUndoKiranEdit()}
                  title={diffInfo.label ?? "Revert Kiran's latest edit"}
                >
                  {undoing ? "Reverting…" : "↺ Undo Kiran's Edit"}
                </button>
              )}

              {isImage && (
                <button
                  type="button"
                  className="micro-action-btn"
                  style={{
                    border: imgPinMode ? "1.5px solid var(--border-strong)" : "1px solid var(--border-subtle)",
                    padding: "3px 8px",
                    background: imgPinMode ? "var(--agent-accent)" : undefined,
                    color: imgPinMode ? "#FAF7F1" : undefined,
                    fontWeight: imgPinMode ? 800 : 600,
                  }}
                  onClick={() => setImgPinMode((v) => !v)}
                >
                  {imgPinMode ? `🎯 Pinning (${imgPins.length})` : "🎯 Pin Image"}
                </button>
              )}

              {mode === "edit" && (
                <button className="neev-btn neev-btn-accent" style={{ padding: "3px 10px", fontSize: 11.5 }} disabled={saving} onClick={handleSave}>
                  {saving ? "Saving…" : "Save"}
                </button>
              )}

              <button
                className="micro-action-btn"
                style={{ border: "1px solid var(--border-subtle)" }}
                onClick={() =>
                  props.onDraftToChat(
                    `Review ~/neev/files/${activeFile.path} and help me refine or expand it.`,
                  )
                }
              >
                Ask Kiran ↳
              </button>
              <button
                className="micro-action-btn"
                style={{ color: "var(--danger-crimson)" }}
                onClick={async () => {
                  await api.studioDeleteFile(activeFile.path);
                  setActivePath(null);
                  setActiveFile(null);
                  await loadFiles();
                  props.onRefresh();
                }}
                title="Delete file"
              >
                Delete
              </button>
            </div>
          </div>

          {/* File Content Renderer */}
          <div style={{ flex: 1, overflow: "auto", padding: mode === "edit" || isHtml ? 0 : isPdf ? 10 : 16 }}>
            {mode === "diff" && diffInfo?.hasDiff ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                  <span style={{ fontWeight: 700 }}>
                    Visual Diff vs Pre-Edit Snapshot ({diffLines.filter((l) => l.kind === "add").length} added ·{" "}
                    {diffLines.filter((l) => l.kind === "del").length} removed)
                  </span>
                  <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {diffInfo.createdAt ? new Date(diffInfo.createdAt).toLocaleTimeString() : ""}
                  </span>
                </div>
                <div
                  style={{
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 4,
                    overflow: "hidden",
                    fontFamily: "var(--font-mono)",
                    fontSize: 12,
                    lineHeight: 1.55,
                  }}
                >
                  {diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: "1px 10px",
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                        background:
                          line.kind === "add"
                            ? "rgba(21, 115, 71, 0.13)"
                            : line.kind === "del"
                              ? "rgba(193, 18, 31, 0.12)"
                              : "transparent",
                        color:
                          line.kind === "add"
                            ? "var(--status-emerald)"
                            : line.kind === "del"
                              ? "var(--danger-crimson)"
                              : "var(--ink-primary)",
                      }}
                    >
                      <span style={{ display: "inline-block", width: 16, fontWeight: 800, userSelect: "none" }}>
                        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                      </span>
                      {line.text || " "}
                    </div>
                  ))}
                </div>
              </div>
            ) : mode === "edit" && !activeFile.isBinary ? (
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                style={{
                  width: "100%",
                  height: "100%",
                  minHeight: 420,
                  border: "none",
                  outline: "none",
                  padding: 14,
                  background: "var(--bg-surface)",
                  color: "var(--ink-primary)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  lineHeight: 1.6,
                  resize: "none",
                }}
              />
            ) : isImage ? (
              <div style={{ display: "flex", justifyContent: "center" }}>
                <div style={{ position: "relative", display: "inline-block" }}>
                  <img
                    ref={imgPreviewRef}
                    src={`/api/studio/raw?path=${encodeURIComponent(activeFile.path)}`}
                    alt={activeFile.name}
                    style={{ maxWidth: "100%", maxHeight: "65vh", borderRadius: 4, border: "1px solid var(--border-subtle)", display: "block" }}
                  />
                  <PinOverlay
                    active={imgPinMode}
                    pins={imgPins}
                    sourceLabel={`Image ~/neev/files/${activeFile.path}`}
                    captureBaseElement={() => imgPreviewRef.current}
                    onChangePins={(next) => {
                      setImgPins(next);
                      props.onStudioContextChange?.({ path: activeFile.path, ext: activeFile.ext }, next);
                    }}
                    onSendToKiran={(prompt) => {
                      props.onDraftToChat(prompt);
                      setImgPinMode(false);
                    }}
                    onExit={() => setImgPinMode(false)}
                  />
                </div>
              </div>
            ) : isPdf ? (
              <PdfWorkbench
                filePath={activeFile.path}
                rawUrl={`/api/studio/raw?path=${encodeURIComponent(activeFile.path)}`}
                reloadKey={pdfReloadKey}
                onPageInfoChange={(page, totalPages) =>
                  props.onStudioContextChange?.({ path: activeFile.path, ext: activeFile.ext, page, totalPages })
                }
                onSyncPins={(pins) =>
                  props.onStudioContextChange?.({ path: activeFile.path, ext: activeFile.ext }, pins)
                }
                onDraftToChat={props.onDraftToChat}
              />
            ) : isHtml ? (
              <iframe
                title={activeFile.name}
                sandbox="allow-scripts"
                srcDoc={activeFile.content ?? ""}
                style={{ width: "100%", height: "65vh", border: "none", display: "block", background: "#FFFFFF" }}
              />
            ) : csvData ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <input
                      className="neev-input"
                      style={{ maxWidth: 210, padding: "4px 9px", fontSize: 12 }}
                      placeholder="Filter rows…"
                      value={csvQuery}
                      onChange={(e) => setCsvQuery(e.target.value)}
                    />
                    <button
                      type="button"
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)", padding: "4px 8px" }}
                      onClick={() => {
                        if (!csvRowsEdit) return;
                        const blank = csvHeadersEdit.map((_, idx) => (idx === 0 ? "New Row" : ""));
                        setCsvRowsEdit([...csvRowsEdit, blank]);
                        setCsvDirty(true);
                      }}
                    >
                      + Add Row
                    </button>
                    {csvDirty && (
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        style={{ padding: "3px 10px", fontSize: 11.5 }}
                        disabled={saving}
                        onClick={() => void handleSaveCsv()}
                      >
                        {saving ? "Saving…" : "Save CSV"}
                      </button>
                    )}
                    {selectedCsvRows.length > 0 && (
                      <button
                        type="button"
                        className="neev-btn neev-btn-accent"
                        style={{ padding: "3px 10px", fontSize: 11.5 }}
                        onClick={() => {
                          const picked = selectedCsvRows
                            .map((ri) => `- Row ${ri + 1}: ${(csvRowsEdit?.[ri] ?? []).join(" | ")}`)
                            .join("\n");
                          props.onDraftToChat(
                            `In ~/neev/files/${activeFile.path}, look at these selected rows (${csvHeadersEdit.join(" | ")}):\n${picked}\n\nAnalyze or update them:`,
                          );
                        }}
                      >
                        Ask Kiran ({selectedCsvRows.length} row{selectedCsvRows.length > 1 ? "s" : ""}) ↳
                      </button>
                    )}
                  </div>
                  <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {csvData.rows.length} rows · click any cell to edit
                  </span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                    <thead>
                      <tr>
                        <th style={{ width: 28, padding: "7px 6px", borderBottom: "1.5px solid var(--border-strong)" }}>
                          <input
                            type="checkbox"
                            checked={selectedCsvRows.length > 0 && selectedCsvRows.length === (csvRowsEdit?.length ?? 0)}
                            onChange={(e) =>
                              setSelectedCsvRows(e.target.checked ? (csvRowsEdit ?? []).map((_, idx) => idx) : [])
                            }
                          />
                        </th>
                        {csvData.headers.map((h, i) => (
                          <th
                            key={`${h}-${i}`}
                            onClick={() => {
                              if (csvSortCol === i) setCsvSortAsc((v) => !v);
                              else {
                                setCsvSortCol(i);
                                setCsvSortAsc(true);
                              }
                            }}
                            style={{
                              textAlign: "left",
                              padding: "7px 10px",
                              borderBottom: "1.5px solid var(--border-strong)",
                              cursor: "pointer",
                              whiteSpace: "nowrap",
                              fontWeight: 800,
                            }}
                          >
                            {h} {csvSortCol === i ? (csvSortAsc ? "▴" : "▾") : ""}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {csvData.rows.map(({ row, origIdx }) => {
                        const checked = selectedCsvRows.includes(origIdx);
                        return (
                          <tr key={origIdx} style={{ background: checked ? "var(--agent-accent-soft)" : undefined }}>
                            <td style={{ padding: "5px 6px", borderBottom: "1px solid var(--border-subtle)" }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedCsvRows((prev) =>
                                    e.target.checked ? [...prev, origIdx] : prev.filter((x) => x !== origIdx),
                                  )
                                }
                              />
                            </td>
                            {csvData.headers.map((_, ci) => {
                              const isEd = editingCell?.ri === origIdx && editingCell?.ci === ci;
                              return (
                                <td
                                  key={ci}
                                  className="tabular"
                                  onClick={() => setEditingCell({ ri: origIdx, ci })}
                                  style={{
                                    padding: isEd ? "2px 4px" : "6px 10px",
                                    borderBottom: "1px solid var(--border-subtle)",
                                    cursor: "text",
                                  }}
                                >
                                  {isEd ? (
                                    <input
                                      autoFocus
                                      className="neev-input tabular"
                                      style={{ padding: "3px 6px", fontSize: 12, width: "100%" }}
                                      value={row[ci] ?? ""}
                                      onChange={(e) => {
                                        if (!csvRowsEdit) return;
                                        const next = csvRowsEdit.map((r, rIdx) =>
                                          rIdx === origIdx ? r.map((c, cIdx) => (cIdx === ci ? e.target.value : c)) : r,
                                        );
                                        setCsvRowsEdit(next);
                                        setCsvDirty(true);
                                      }}
                                      onBlur={() => setEditingCell(null)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === "Escape") setEditingCell(null);
                                      }}
                                    />
                                  ) : (
                                    row[ci] ?? ""
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                    {csvData.totals.some((t) => t !== null) && (
                      <tfoot>
                        <tr style={{ background: "var(--bg-elevated)", fontWeight: 800 }}>
                          <td style={{ borderTop: "1.5px solid var(--border-strong)" }} />
                          {csvData.totals.map((tot, ci) => (
                            <td
                              key={ci}
                              className="tabular"
                              style={{ padding: "7px 10px", borderTop: "1.5px solid var(--border-strong)" }}
                            >
                              {ci === 0 && tot === null ? "TOTAL" : tot !== null ? tot.toLocaleString(undefined, { maximumFractionDigits: 2 }) : ""}
                            </td>
                          ))}
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            ) : isMarkdown ? (
              <MarkdownView content={activeFile.content ?? ""} />
            ) : (
              <pre
                style={{
                  margin: 0,
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  lineHeight: 1.6,
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {activeFile.content ?? "(Binary file — open directly from ~/neev/files/)"}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
