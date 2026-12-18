import React, { useEffect, useMemo, useState } from "react";
import { SectionLabel } from "@neev/ui-kit";
import { api, type StudioFileSummary } from "../../api.ts";
import { MarkdownView } from "../MarkdownView.tsx";

interface Props {
  neevHome: string;
  deliverableCount: number;
  initialFilePath?: { id: number; path: string } | null;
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
  const [mode, setMode] = useState<"preview" | "edit">("preview");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // CSV interactive filter/sort
  const [csvQuery, setCsvQuery] = useState("");
  const [csvSortCol, setCsvSortCol] = useState<number | null>(null);
  const [csvSortAsc, setCsvSortAsc] = useState(true);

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
    try {
      const res = await api.studioReadFile(path);
      setActiveFile(res);
      setDraft(res.content ?? "");
      setMode("preview");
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

  async function handleCreateFile(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = newFileName.trim().replace(/^\/+/, "");
    if (!cleaned) return;
    const starter = cleaned.endsWith(".csv")
      ? "Item,Category,Cost,Price,Qty\nSample SKU,Core,420,1499,100\n"
      : cleaned.endsWith(".html")
        ? "<!doctype html><html><body style='font-family:sans-serif;padding:24px'><h1>Live Prototype</h1><p>Ask Kiran to design this page.</p></body></html>\n"
        : `# ${cleaned.replace(/\.[^.]+$/, "")}\n\n- Objective:\n- Key Decisions:\n`;
    await api.studioSaveFile(cleaned, starter);
    setNewOpen(false);
    setNewFileName("brief.md");
    await loadFiles(cleaned);
    setMode("edit");
    props.onRefresh();
  }

  const csvData = useMemo(() => {
    if (!activeFile || (activeFile.ext !== ".csv" && activeFile.ext !== ".tsv") || !activeFile.content) {
      return null;
    }
    const parsed = parseCsv(activeFile.content);
    const q = csvQuery.trim().toLowerCase();
    let rows = q
      ? parsed.rows.filter((r) => r.some((cell) => cell.toLowerCase().includes(q)))
      : [...parsed.rows];
    if (csvSortCol !== null) {
      rows.sort((a, b) => {
        const av = a[csvSortCol] ?? "";
        const bv = b[csvSortCol] ?? "";
        const an = Number(av.replace(/[,$₹%]/g, ""));
        const bn = Number(bv.replace(/[,$₹%]/g, ""));
        const cmp =
          Number.isFinite(an) && Number.isFinite(bn) && av !== "" && bv !== ""
            ? an - bn
            : av.localeCompare(bv);
        return csvSortAsc ? cmp : -cmp;
      });
    }
    const totals = parsed.headers.map((_, ci) => {
      const nums = rows
        .map((r) => Number((r[ci] ?? "").replace(/[,$₹%]/g, "")))
        .filter((n) => Number.isFinite(n));
      if (nums.length === 0 || nums.length < rows.length * 0.6) return null;
      return nums.reduce((acc, n) => acc + n, 0);
    });
    return { headers: parsed.headers, rows, totals };
  }, [activeFile, csvQuery, csvSortCol, csvSortAsc]);

  const isImage = Boolean(activeFile && [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(activeFile.ext));
  const isPdf = activeFile?.ext === ".pdf";
  const isHtml = Boolean(activeFile && [".html", ".htm", ".svg"].includes(activeFile.ext));
  const isMarkdown = Boolean(activeFile && [".md", ".markdown"].includes(activeFile.ext));

  return (
    <div className="right-viewport">
      {/* HEADER */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Universal Deliverable &amp; Live-Preview Workbench · ~/neev/files/</SectionLabel>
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
                "Create a structured Markdown company strategy brief or CSV model inside ~/neev/files/ so I can inspect it live in STUDIO.",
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
        <form className="neev-card" style={{ padding: 12, display: "flex", gap: 8, alignItems: "center" }} onSubmit={handleCreateFile}>
          <input
            className="neev-input"
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            placeholder="filename.md, pricing.csv, mockup.html…"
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
            <b>Your drafting table is empty.</b> Click <b>+ New File</b> or ask Kiran to write a spec (<code>.md</code>),
            pricing sheet (<code>.csv</code>), or HTML prototype (<code>.html</code>) to <code>~/neev/files/</code> — it
            appears here live!
          </div>
        )}
      </div>

      {/* ACTIVE FILE WORKBENCH */}
      {activeFile && (
        <div className="neev-card-quiet" style={{ padding: 0, overflow: "hidden", display: "flex", flexDirection: "column", flex: 1, minHeight: 420 }}>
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
                </div>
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
          <div style={{ flex: 1, overflow: "auto", padding: mode === "edit" || isHtml || isPdf ? 0 : 16 }}>
            {mode === "edit" && !activeFile.isBinary ? (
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
              <div style={{ textAlign: "center" }}>
                <img
                  src={`/api/studio/raw?path=${encodeURIComponent(activeFile.path)}`}
                  alt={activeFile.name}
                  style={{ maxWidth: "100%", maxHeight: "65vh", borderRadius: 4, border: "1px solid var(--border-subtle)" }}
                />
              </div>
            ) : isPdf ? (
              <iframe
                title={activeFile.name}
                src={`/api/studio/raw?path=${encodeURIComponent(activeFile.path)}`}
                style={{ width: "100%", height: "65vh", border: "none", display: "block" }}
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
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <input
                    className="neev-input"
                    style={{ maxWidth: 260, padding: "4px 9px", fontSize: 12 }}
                    placeholder="Filter table rows…"
                    value={csvQuery}
                    onChange={(e) => setCsvQuery(e.target.value)}
                  />
                  <span className="tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {csvData.rows.length} rows · click column header to sort
                  </span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                    <thead>
                      <tr>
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
                      {csvData.rows.map((row, ri) => (
                        <tr key={ri}>
                          {csvData.headers.map((_, ci) => (
                            <td
                              key={ci}
                              className="tabular"
                              style={{ padding: "6px 10px", borderBottom: "1px solid var(--border-subtle)" }}
                            >
                              {row[ci] ?? ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                    {csvData.totals.some((t) => t !== null) && (
                      <tfoot>
                        <tr style={{ background: "var(--bg-elevated)", fontWeight: 800 }}>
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
