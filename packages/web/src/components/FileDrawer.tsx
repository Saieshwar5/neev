import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DriveFileEntry, FolderMount } from "@neev/core";
import { SectionLabel } from "@neev/ui-kit";
import { api, type DriveRootPayload } from "../api.ts";

export interface FileDrawerProps {
  open: boolean;
  sidebarCollapsed: boolean;
  embedded?: boolean;
  roots: DriveRootPayload[];
  mounts: FolderMount[];
  refreshSeq: number;
  onClose: () => void;
  onOpenFileInBrowser: (rootId: string, relPath: string) => void;
  onAttachFileToChat: (entry: DriveFileEntry) => void;
  onRefreshBootstrap: () => void;
}

const WORKSPACE_FOLDERS = [
  { label: "Root", path: "" },
  { label: "inbox/", path: "inbox" },
  { label: "docs/", path: "docs" },
  { label: "downloads/", path: "downloads" },
  { label: "apps/", path: "apps" },
  { label: "media/", path: "media" },
] as const;

function iconForEntry(entry: DriveFileEntry): string {
  if (entry.kind === "dir") return "📁";
  const ext = entry.ext.toLowerCase();
  if (ext === ".pdf") return "📄";
  if (ext === ".csv" || ext === ".tsv" || ext === ".xlsx" || ext === ".xls" || ext === ".ods") return "📊";
  if (ext === ".docx" || ext === ".doc" || ext === ".rtf") return "📃";
  if (ext === ".pptx" || ext === ".ppt") return "📽️";
  if (ext === ".md" || ext === ".markdown" || ext === ".txt" || ext === ".mmd") return "📝";
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp", ".avif", ".ico"].includes(ext)) return "🖼";
  if ([".stl", ".obj", ".glb", ".gltf", ".3mf", ".step", ".stp"].includes(ext)) {
    return "🧊";
  }
  return "📄";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function FileDrawer(props: FileDrawerProps) {
  const [activeRoot, setActiveRoot] = useState<string>("workspace");
  const [subPath, setSubPath] = useState<string>("");
  const [query, setQuery] = useState<string>("");
  const [entries, setEntries] = useState<DriveFileEntry[]>([]);
  const [roots, setRoots] = useState<DriveRootPayload[]>(props.roots);
  const [mounts, setMounts] = useState<FolderMount[]>(props.mounts);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Mount form state
  const [showMountForm, setShowMountForm] = useState(false);
  const [mountHostPath, setMountHostPath] = useState("");
  const [mountLabel, setMountLabel] = useState("");
  const [mountAccess, setMountAccess] = useState<"ro" | "rw">("ro");
  const [mountBusy, setMountBusy] = useState(false);

  // New folder inline state
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [mkdirBusy, setMkdirBusy] = useState(false);

  // New document inline state
  const [showNewDoc, setShowNewDoc] = useState(false);
  const [newDocName, setNewDocName] = useState("");
  const [newDocKind, setNewDocKind] = useState<"md" | "xlsx" | "docx" | "pptx" | "csv" | "mmd">("md");
  const [createDocBusy, setCreateDocBusy] = useState(false);

  // Inside-file full-text search hits
  const [contentHits, setContentHits] = useState<
    { rootId: string; relPath: string; name: string; ext: string; snippet: string }[]
  >([]);

  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRoots(props.roots);
  }, [props.roots]);

  useEffect(() => {
    setMounts(props.mounts);
  }, [props.mounts]);

  const currentRootObj = useMemo(
    () => (activeRoot === "all" ? null : roots.find((r) => r.id === activeRoot) ?? null),
    [activeRoot, roots],
  );

  const canWriteActive = useMemo(() => {
    if (activeRoot === "workspace") return true;
    if (activeRoot === "all") return false;
    return currentRootObj?.access === "rw";
  }, [activeRoot, currentRootObj]);

  const loadList = useCallback(async () => {
    if (!props.open) return;
    setLoading(true);
    setErrorMsg(null);
    const trimmedQ = query.trim();
    try {
      const [listRes, rootsRes, mountsRes, contentRes] = await Promise.all([
        api.driveList({
          root: activeRoot,
          path: activeRoot === "all" ? "" : subPath,
          q: trimmedQ || undefined,
        }),
        api.driveRoots().catch(() => null),
        api.driveMounts().catch(() => null),
        trimmedQ.length >= 2
          ? api
              .driveSearchContent(trimmedQ, {
                root: activeRoot === "all" ? undefined : activeRoot,
                limit: 8,
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      setEntries(listRes.entries);
      setContentHits(contentRes?.results ?? []);
      if (rootsRes?.roots) setRoots(rootsRes.roots);
      if (mountsRes?.mounts) setMounts(mountsRes.mounts);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [props.open, activeRoot, subPath, query]);

  useEffect(() => {
    if (!props.open) return;
    const t = setTimeout(() => {
      void loadList();
    }, query ? 120 : 0);
    return () => clearTimeout(t);
  }, [props.open, loadList, props.refreshSeq, query]);

  useEffect(() => {
    if (!statusMsg) return;
    const t = setTimeout(() => setStatusMsg(null), 3200);
    return () => clearTimeout(t);
  }, [statusMsg]);

  async function handleAddMount(e: React.FormEvent) {
    e.preventDefault();
    const trimmedPath = mountHostPath.trim();
    if (!trimmedPath) return;
    setMountBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.driveAddMount({
        hostPath: trimmedPath,
        access: mountAccess,
        ...(mountLabel.trim() ? { label: mountLabel.trim() } : {}),
      });
      setMounts(res.mounts);
      setRoots(res.roots);
      setMountHostPath("");
      setMountLabel("");
      setMountAccess("ro");
      setShowMountForm(false);
      setActiveRoot(res.mount.id);
      setSubPath("");
      setStatusMsg(`Mounted "${res.mount.label}" (${res.mount.access.toUpperCase()})`);
      props.onRefreshBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setMountBusy(false);
    }
  }

  async function handleToggleMountAccess(mount: FolderMount) {
    const next: "ro" | "rw" = mount.access === "ro" ? "rw" : "ro";
    setErrorMsg(null);
    try {
      const res = await api.driveUpdateMount(mount.id, next);
      setMounts(res.mounts);
      setRoots(res.roots);
      setStatusMsg(`${mount.label}: switched to ${next.toUpperCase()}`);
      props.onRefreshBootstrap();
      void loadList();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRemoveMount(mount: FolderMount) {
    setErrorMsg(null);
    try {
      const res = await api.driveRemoveMount(mount.id);
      setMounts(res.mounts);
      setRoots(res.roots);
      if (activeRoot === mount.id) {
        setActiveRoot("workspace");
        setSubPath("");
      }
      setStatusMsg(`Unmounted "${mount.label}"`);
      props.onRefreshBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0) return;
    const targetRootId = activeRoot === "all" ? "workspace" : activeRoot;
    const targetRoot = roots.find((r) => r.id === targetRootId);
    if (targetRoot && targetRoot.access !== "rw") {
      setErrorMsg(`"${targetRoot.label}" is Read-Only (RO). Switch to RW or Neev Drive to upload.`);
      return;
    }
    const baseDir = activeRoot === "all" ? "inbox" : subPath;
    setUploading(true);
    setErrorMsg(null);
    let uploaded = 0;
    try {
      for (const file of files) {
        const dataBase64 = await fileToBase64(file);
        const relPath = baseDir ? `${baseDir}/${file.name}` : file.name;
        await api.driveUpload({ rootId: targetRootId, relPath, dataBase64 });
        uploaded += 1;
      }
      setStatusMsg(
        `Uploaded ${uploaded} ${uploaded === 1 ? "file" : "files"} to ${targetRootId}/${baseDir || ""}`,
      );
      props.onRefreshBootstrap();
      await loadList();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = newFolderName.trim().replace(/^\/+|\/+$/g, "");
    if (!cleaned || !canWriteActive) return;
    setMkdirBusy(true);
    setErrorMsg(null);
    try {
      const relPath = subPath ? `${subPath}/${cleaned}` : cleaned;
      await api.driveMkdir({ rootId: activeRoot, relPath });
      setNewFolderName("");
      setShowNewFolder(false);
      setStatusMsg(`Created folder "${cleaned}"`);
      props.onRefreshBootstrap();
      await loadList();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setMkdirBusy(false);
    }
  }

  async function handleCreateDocument(e: React.FormEvent) {
    e.preventDefault();
    const rawName = newDocName.trim().replace(/^\/+|\/+$/g, "");
    if (!rawName) return;
    const targetRootId = activeRoot === "all" ? "workspace" : activeRoot;
    const targetRoot = roots.find((r) => r.id === targetRootId);
    if (targetRoot && targetRoot.access !== "rw") {
      setErrorMsg(`"${targetRoot.label}" is Read-Only (RO). Switch to RW or Neev Drive to create documents.`);
      return;
    }
    const baseDir = activeRoot === "all" ? "docs" : subPath;
    const ext = `.${newDocKind}`;
    const fileName = rawName.toLowerCase().endsWith(ext) ? rawName : `${rawName}${ext}`;
    const relPath = baseDir ? `${baseDir}/${fileName}` : fileName;
    const title = rawName.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();

    setCreateDocBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.driveCreateDocument({
        rootId: targetRootId,
        relPath,
        kind: newDocKind,
        title: title || undefined,
      });
      setNewDocName("");
      setShowNewDoc(false);
      setStatusMsg(`Created ${res.name}`);
      props.onRefreshBootstrap();
      await loadList();
      props.onOpenFileInBrowser(res.rootId, res.relPath);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreateDocBusy(false);
    }
  }

  async function handleDeleteEntry(entry: DriveFileEntry) {
    if (entry.access !== "rw") return;
    setErrorMsg(null);
    try {
      await api.driveDelete(entry.rootId, entry.relPath);
      setStatusMsg(`Deleted ${entry.name}`);
      props.onRefreshBootstrap();
      await loadList();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  function handleNavigateUp() {
    if (!subPath) return;
    const parts = subPath.split("/").filter(Boolean);
    parts.pop();
    setSubPath(parts.join("/"));
  }

  if (!props.open && !props.embedded) return null;

  const leftOffset = props.sidebarCollapsed ? 56 : 196;

  return (
    <aside
      className={`${props.embedded ? "embedded-os-panel" : "left-slide-drawer"} ${dragOver ? "is-drag-over" : ""}`}
      style={props.embedded ? undefined : { left: leftOffset, width: 336 }}
      role={props.embedded ? "region" : "dialog"}
      aria-label="Neev Drive"
      onDragEnter={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragOver(false);
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length > 0) void uploadFiles(dropped);
      }}
    >
      {/* Top Bar */}
      <div className="drawer-header">
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          <span style={{ fontSize: 14 }}>📁</span>
          <span style={{ fontWeight: 800, fontSize: 13, letterSpacing: "0.01em" }}>Neev Drive</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <button
            type="button"
            className={`micro-action-btn ${showMountForm ? "is-active-pill" : ""}`}
            style={{
              border: "1px solid var(--border-subtle)",
              padding: "3px 7px",
              fontSize: 10.5,
              fontWeight: 800,
            }}
            onClick={() => setShowMountForm((v) => !v)}
            title="Mount a local folder into Neev Drive"
          >
            + Mount Folder
          </button>
          {!props.embedded && (
          <button
            type="button"
            className="micro-action-btn"
            style={{ padding: "3px 6px", fontSize: 12 }}
            onClick={props.onClose}
            title="Close Files (Esc)"
          >
            ✕
          </button>
          )}
        </div>
      </div>

      {/* Inline Mount Folder Form */}
      {showMountForm && (
        <form className="drawer-subform" onSubmit={handleAddMount}>
          <SectionLabel>Mount Local Folder</SectionLabel>
          <input
            autoFocus
            className="neev-input"
            style={{ fontSize: 12, padding: "5px 8px" }}
            placeholder="~/Projects/my-brand"
            value={mountHostPath}
            onChange={(e) => setMountHostPath(e.target.value)}
          />
          <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
            <input
              className="neev-input"
              style={{ fontSize: 12, padding: "5px 8px", flex: 1 }}
              placeholder="Label (optional)"
              value={mountLabel}
              onChange={(e) => setMountLabel(e.target.value)}
            />
            <div className="segmented" style={{ flexShrink: 0 }}>
              <button
                type="button"
                className={mountAccess === "ro" ? "active" : ""}
                style={{ padding: "4px 8px", fontSize: 10 }}
                onClick={() => setMountAccess("ro")}
                title="Read-Only: Kiran and viewers can read, never write or delete"
              >
                RO
              </button>
              <button
                type="button"
                className={mountAccess === "rw" ? "active" : ""}
                style={{ padding: "4px 8px", fontSize: 10 }}
                onClick={() => setMountAccess("rw")}
                title="Read-Write: Allow editing, uploading, and creating files"
              >
                RW
              </button>
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => setShowMountForm(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="neev-btn neev-btn-accent"
              style={{ padding: "4px 10px", fontSize: 11 }}
              disabled={mountBusy || !mountHostPath.trim()}
            >
              {mountBusy ? "Mounting…" : "Mount"}
            </button>
          </div>
        </form>
      )}

      {/* Root Filter Pills */}
      <div className="drawer-section-strip">
        <div className="drawer-pill-row">
          <button
            type="button"
            className={`drawer-pill ${activeRoot === "all" ? "is-active" : ""}`}
            onClick={() => {
              setActiveRoot("all");
              setSubPath("");
            }}
          >
            All
          </button>
          <button
            type="button"
            className={`drawer-pill ${activeRoot === "workspace" ? "is-active" : ""}`}
            onClick={() => {
              setActiveRoot("workspace");
              setSubPath("");
            }}
          >
            Neev Drive
          </button>
          {mounts.map((m) => {
            const selected = activeRoot === m.id;
            return (
              <div
                key={m.id}
                className={`drawer-mount-pill ${selected ? "is-active" : ""}`}
                title={`${m.hostPath} (${m.access.toUpperCase()})`}
              >
                <button
                  type="button"
                  className="drawer-mount-name"
                  onClick={() => {
                    setActiveRoot(m.id);
                    setSubPath("");
                  }}
                >
                  {m.label}
                </button>
                <button
                  type="button"
                  className={`access-tag ${m.access === "rw" ? "is-rw" : "is-ro"}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleToggleMountAccess(m);
                  }}
                  title={`Click to switch ${m.label} to ${m.access === "ro" ? "RW" : "RO"}`}
                >
                  {m.access.toUpperCase()}
                </button>
                <button
                  type="button"
                  className="drawer-mount-remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRemoveMount(m);
                  }}
                  title={`Unmount ${m.label}`}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>

        {/* Workspace Folder Quick-Pills */}
        {activeRoot === "workspace" && (
          <div className="drawer-subpill-row">
            {WORKSPACE_FOLDERS.map((folder) => {
              const isCurrent = subPath === folder.path;
              return (
                <button
                  key={folder.label}
                  type="button"
                  className={`drawer-subpill tabular ${isCurrent ? "is-active" : ""}`}
                  onClick={() => setSubPath(folder.path)}
                >
                  {folder.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Instant Search + Drag-Drop Upload Strip */}
      <div className="drawer-search-zone">
        <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
          <input
            className="neev-input"
            style={{ fontSize: 12, padding: "5px 8px", flex: 1 }}
            placeholder="Filter files or drag & drop here..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="micro-action-btn"
              onClick={() => setQuery("")}
              title="Clear filter"
            >
              ✕
            </button>
          )}
        </div>

        <div className="drawer-utility-row">
          <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
            {subPath && activeRoot !== "all" && (
              <button
                type="button"
                className="micro-action-btn tabular"
                style={{ border: "1px solid var(--border-subtle)", fontSize: 10 }}
                onClick={handleNavigateUp}
                title="Parent folder"
              >
                ↑ Up
              </button>
            )}
            <span className="tabular drawer-path-crumb" title={`${activeRoot}/${subPath}`}>
              {activeRoot === "all" ? "All Roots" : `/${subPath}`}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            {(canWriteActive || activeRoot === "all") && (
              <button
                type="button"
                className={`micro-action-btn ${showNewDoc ? "is-active-pill" : ""}`}
                style={{ border: "1px solid var(--border-subtle)", fontSize: 10.5, fontWeight: 700 }}
                onClick={() => {
                  setShowNewDoc((v) => !v);
                  setShowNewFolder(false);
                }}
                title="Create a new live-editable document (Markdown, Excel, Word, Slides, CSV, Diagram)"
              >
                + New Doc
              </button>
            )}
            {canWriteActive && (
              <button
                type="button"
                className="micro-action-btn"
                style={{ fontSize: 10.5 }}
                onClick={() => {
                  setShowNewFolder((v) => !v);
                  setShowNewDoc(false);
                }}
                title="Create new folder"
              >
                + Folder
              </button>
            )}
            <button
              type="button"
              className="micro-action-btn"
              style={{ border: "1px solid var(--border-subtle)", fontSize: 10.5 }}
              disabled={uploading || (activeRoot !== "all" && !canWriteActive)}
              onClick={() => fileInputRef.current?.click()}
              title="Upload files from disk"
            >
              {uploading ? "Uploading…" : "↑ Upload"}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (picked.length > 0) void uploadFiles(picked);
              }}
            />
          </div>
        </div>

        {/* Inline + New Document creator */}
        {showNewDoc && (canWriteActive || activeRoot === "all") && (
          <form
            onSubmit={handleCreateDocument}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              marginTop: 7,
              padding: "7px 8px",
              borderRadius: 6,
              border: "1px solid var(--border-subtle)",
              background: "var(--surface-elevated)",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {(
                [
                  { id: "md", label: "📝 MD" },
                  { id: "xlsx", label: "📊 Excel" },
                  { id: "docx", label: "📃 Word" },
                  { id: "pptx", label: "📽️ Slides" },
                  { id: "csv", label: "📋 CSV" },
                  { id: "mmd", label: "🔀 Diagram" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`drawer-subpill ${newDocKind === opt.id ? "is-active" : ""}`}
                  style={{ fontSize: 10.5, padding: "2px 7px" }}
                  onClick={() => setNewDocKind(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 5 }}>
              <input
                autoFocus
                className="neev-input"
                style={{ fontSize: 11.5, padding: "4px 7px", flex: 1 }}
                placeholder={`Document name (.${newDocKind})…`}
                value={newDocName}
                onChange={(e) => setNewDocName(e.target.value)}
              />
              <button
                type="submit"
                className="neev-btn neev-btn-accent"
                style={{ padding: "3px 9px", fontSize: 10.5 }}
                disabled={createDocBusy || !newDocName.trim()}
              >
                {createDocBusy ? "Creating…" : "Create & Open"}
              </button>
            </div>
          </form>
        )}

        {/* Inline + New Folder input */}
        {showNewFolder && canWriteActive && (
          <form
            onSubmit={handleCreateFolder}
            style={{ display: "flex", gap: 5, marginTop: 6 }}
          >
            <input
              autoFocus
              className="neev-input"
              style={{ fontSize: 11.5, padding: "4px 7px", flex: 1 }}
              placeholder="New folder name…"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
            />
            <button
              type="submit"
              className="neev-btn neev-btn-accent"
              style={{ padding: "3px 8px", fontSize: 10.5 }}
              disabled={mkdirBusy || !newFolderName.trim()}
            >
              Create
            </button>
          </form>
        )}
      </div>

      {/* Notices */}
      {errorMsg && <div className="drawer-banner is-error">{errorMsg}</div>}
      {statusMsg && <div className="drawer-banner is-ok">{statusMsg}</div>}

      {/* Drag Overlay Hint */}
      {dragOver && (
        <div className="drawer-drop-overlay">
          <div className="drawer-drop-box">
            <div style={{ fontSize: 22 }}>📥</div>
            <div style={{ fontWeight: 800, fontSize: 12.5 }}>Drop files to upload</div>
            <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
              Destination: {activeRoot === "all" ? "workspace/inbox" : `${activeRoot}/${subPath || ""}`}
            </div>
          </div>
        </div>
      )}

      {/* File List */}
      <div className="drawer-body">
        {/* Inside-File Content Matches (MD, DOCX, XLSX, PPTX, PDF) */}
        {query.trim().length >= 2 && contentHits.length > 0 && (
          <div style={{ marginBottom: 8, paddingBottom: 6, borderBottom: "1px dashed var(--border-subtle)" }}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                color: "var(--ink-muted)",
                padding: "4px 8px 3px",
              }}
            >
              Matches inside documents ({contentHits.length})
            </div>
            {contentHits.map((hit) => (
              <div key={`hit:${hit.rootId}:${hit.relPath}`} className="file-row">
                <button
                  type="button"
                  className="file-row-main"
                  onClick={() => props.onOpenFileInBrowser(hit.rootId, hit.relPath)}
                  title={`Open ${hit.relPath} in Viewport`}
                >
                  <span className="file-row-icon">🔎</span>
                  <div className="file-row-meta">
                    <div className="file-row-name">{hit.name}</div>
                    <div
                      className="file-row-sub"
                      style={{
                        whiteSpace: "normal",
                        lineHeight: 1.35,
                        color: "var(--ink-secondary)",
                        marginTop: 2,
                      }}
                    >
                      {hit.snippet}
                    </div>
                  </div>
                </button>
              </div>
            ))}
          </div>
        )}

        {loading && entries.length === 0 && contentHits.length === 0 ? (
          <div className="drawer-empty">Loading files…</div>
        ) : entries.length === 0 && contentHits.length === 0 ? (
          <div className="drawer-empty">
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              {query.trim() ? `No matches for "${query}"` : "Folder is empty"}
            </div>
            <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              Click <b>+ New Doc</b>, drag &amp; drop files here, or click <b>↑ Upload</b>.
            </div>
          </div>
        ) : (
          entries.map((entry) => {
            const isDir = entry.kind === "dir";
            return (
              <div
                key={`${entry.rootId}:${entry.relPath}`}
                className={`file-row ${isDir ? "is-dir" : ""}`}
              >
                <button
                  type="button"
                  className="file-row-main"
                  onClick={() => {
                    if (isDir) {
                      setActiveRoot(entry.rootId);
                      setSubPath(entry.relPath);
                      setQuery("");
                    } else {
                      props.onOpenFileInBrowser(entry.rootId, entry.relPath);
                    }
                  }}
                  title={isDir ? `Open folder ${entry.relPath}` : `Open ${entry.relPath} in Right Browser`}
                >
                  <span className="file-row-icon">{iconForEntry(entry)}</span>
                  <div className="file-row-meta">
                    <div className="file-row-name">{entry.name}</div>
                    <div className="file-row-sub tabular">
                      {activeRoot === "all" && (
                        <span className="file-root-tag">{entry.rootLabel}</span>
                      )}
                      <span className="file-rel-path">{entry.relPath}</span>
                      {!isDir && <span>· {formatBytes(entry.sizeBytes)}</span>}
                    </div>
                  </div>
                </button>

                <div className="file-row-actions">
                  {!isDir && (
                    <>
                      <button
                        type="button"
                        className="file-action-btn is-open"
                        onClick={() => props.onOpenFileInBrowser(entry.rootId, entry.relPath)}
                        title="Open in Right Browser viewer"
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        className="file-action-btn is-chat"
                        onClick={() => props.onAttachFileToChat(entry)}
                        title="Attach file reference to Kiran's chat composer"
                      >
                        @Chat
                      </button>
                    </>
                  )}
                  {entry.access === "rw" && (
                    <button
                      type="button"
                      className="file-action-del"
                      onClick={() => void handleDeleteEntry(entry)}
                      title={`Delete ${entry.name}`}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
