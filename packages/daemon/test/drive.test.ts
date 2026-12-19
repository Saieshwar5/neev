import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { CustomAppPlatform } from "../src/apps/runtime.ts";
import { DriveError, NeevDrive, WORKSPACE_SUBDIRS } from "../src/files/drive.ts";
import { renderCustomAppTabHtml, renderFileViewerHtml } from "../src/files/viewer.ts";
import { handleDriveRoutes } from "../src/files/routes.ts";

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

describe("NeevDrive, Standalone Viewers & Drive Routes", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "neev-drive-suite-"));
  const homeDir = join(tmpRoot, "neev-home");
  const mountDir = join(tmpRoot, "external-docs");
  const outsideDir = join(tmpRoot, "outside-secret");
  const downloadSrcDir = join(tmpRoot, "dl-src");

  mkdirSync(mountDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(downloadSrcDir, { recursive: true });
  writeFileSync(join(outsideDir, "secret.txt"), "TOP-SECRET-OUTSIDE", "utf8");
  writeFileSync(join(mountDir, "supplier-quote.txt"), "Unit price: Rs 420\n", "utf8");
  writeFileSync(join(mountDir, "budget-2026.csv"), "Item,Amount\nTooling,50000\n", "utf8");
  mkdirSync(join(mountDir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(mountDir, "node_modules", "pkg", "budget-hidden.txt"), "skip me", "utf8");
  mkdirSync(join(mountDir, ".git"), { recursive: true });
  writeFileSync(join(mountDir, ".git", "budget-git.txt"), "skip me", "utf8");
  mkdirSync(join(mountDir, ".cache"), { recursive: true });
  writeFileSync(join(mountDir, ".cache", "budget-dot.txt"), "skip me", "utf8");

  const paths = resolvePaths(homeDir);
  bootstrapNeevHome(paths);
  const drive = new NeevDrive(paths);
  const store = new NeevStore(paths.dbPath);
  const apps = new CustomAppPlatform(paths, store);

  after(() => {
    store.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("bootstraps workspace subdirectories and built-in roots", () => {
    for (const sub of WORKSPACE_SUBDIRS) {
      assert.equal(existsSync(join(paths.workspaceDir, sub)), true, `workspace/${sub} should exist`);
    }

    const roots = drive.listRoots();
    const ws = roots.find((r) => r.id === "workspace");
    const files = roots.find((r) => r.id === "files");
    assert.ok(ws && ws.builtin && ws.access === "rw");
    assert.ok(files && files.builtin && files.access === "rw");

    const topEntries = drive.listDir("workspace");
    const names = new Set(topEntries.map((e) => e.name));
    for (const sub of WORKSPACE_SUBDIRS) {
      assert.ok(names.has(sub), `listDir(workspace) should include ${sub}`);
    }
    assert.ok(topEntries.every((e) => e.kind === "dir"));
  });

  it("enforces read-only mount permissions and upgrades cleanly to read-write", () => {
    const mount = drive.addMount(mountDir, "ro", "Supplier Docs");
    assert.equal(mount.access, "ro");
    assert.equal(mount.label, "Supplier Docs");

    // Duplicate mount is rejected
    assert.throws(() => drive.addMount(mountDir, "rw"), (err: unknown) => {
      assert.ok(err instanceof DriveError);
      assert.equal(err.code, "MOUNT_DUPLICATE");
      return true;
    });

    // Persistence verified via fresh NeevDrive instance
    const reloaded = new NeevDrive(paths);
    assert.equal(reloaded.listMounts().length, 1);
    assert.equal(reloaded.listMounts()[0]!.id, mount.id);

    // Reading from ro mount works
    const listed = drive.listDir(mount.id);
    assert.ok(listed.some((e) => e.name === "supplier-quote.txt" && e.access === "ro"));
    const read = drive.readFileText(mount.id, "supplier-quote.txt");
    assert.match(read.content, /Unit price: Rs 420/);
    assert.equal(read.access, "ro");
    const buf = drive.readFileBuffer(mount.id, "supplier-quote.txt");
    assert.equal(buf.mime, "text/plain; charset=utf-8");

    // Writing, uploading, mkdir, moving, and deleting are all REJECTED on ro mount
    assert.throws(() => drive.writeFileText(mount.id, "new.txt", "blocked"), /read-only/i);
    assert.throws(() => drive.uploadBase64(mount.id, "up.bin", Buffer.from("abc").toString("base64")), /read-only/i);
    assert.throws(() => drive.createFolder(mount.id, "nested"), /read-only/i);
    assert.throws(() => drive.moveEntry(mount.id, "supplier-quote.txt", "renamed.txt"), /read-only/i);
    assert.throws(() => drive.deleteEntry(mount.id, "supplier-quote.txt"), /read-only/i);

    // Upgrade mount to rw
    const upgraded = drive.updateMountAccess(mount.id, "rw");
    assert.equal(upgraded.access, "rw");

    // Now write, edit, upload, mkdir, move, and delete all succeed
    const folder = drive.createFolder(mount.id, "contracts/2026");
    assert.equal(folder.kind, "dir");
    assert.equal(folder.relPath, "contracts/2026");

    const written = drive.writeFileText(mount.id, "contracts/2026/terms.md", "# Terms\nNet 30\n");
    assert.equal(written.kind, "file");
    assert.equal(written.ext, ".md");
    assert.match(drive.readFileText(mount.id, "contracts/2026/terms.md").content, /Net 30/);

    const uploaded = drive.uploadBase64(
      mount.id,
      "uploads/logo.png",
      "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
    );
    assert.equal(uploaded.sizeBytes, 4);
    assert.equal(drive.readFileBuffer(mount.id, "uploads/logo.png").mime, "image/png");

    const moved = drive.moveEntry(mount.id, "contracts/2026/terms.md", "contracts/2026/terms-v2.md");
    assert.equal(moved.relPath, "contracts/2026/terms-v2.md");

    drive.deleteEntry(mount.id, "contracts/2026/terms-v2.md");
    assert.throws(() => drive.readFileText(mount.id, "contracts/2026/terms-v2.md"), /not found/i);

    // Refuses deleting root itself
    assert.throws(() => drive.deleteEntry(mount.id, ""), /cannot delete drive root/i);
    assert.throws(() => drive.deleteEntry("workspace", "/"), /cannot delete drive root/i);
  });

  it("strictly rejects path traversal and symlink escapes", () => {
    assert.throws(() => drive.resolvePath("workspace", "../../etc/passwd"), (err: unknown) => {
      assert.ok(err instanceof DriveError);
      assert.equal(err.code, "PATH_TRAVERSAL");
      return true;
    });
    assert.throws(() => drive.readFileText("workspace", "docs/../../../etc/passwd"), /traversal/i);
    assert.throws(() => drive.writeFileText("workspace", "../escape.txt", "bad"), /traversal/i);
    assert.throws(() => drive.resolvePath("workspace", "docs/\0evil.txt"), /null byte/i);

    // Symlink pointing outside workspace
    const evilLink = join(paths.workspaceDir, "docs", "evil-link");
    symlinkSync(outsideDir, evilLink);
    assert.throws(() => drive.readFileText("workspace", "docs/evil-link/secret.txt"), /symlink escape/i);
    assert.throws(() => drive.writeFileText("workspace", "docs/evil-link/new.txt", "pwn"), /symlink escape/i);

    // Dangling symlink pointing to non-existent file outside workspace
    const danglingLink = join(paths.workspaceDir, "docs", "dangling-escape");
    symlinkSync(join(outsideDir, "would-create.txt"), danglingLink);
    assert.throws(() => drive.writeFileText("workspace", "docs/dangling-escape", "pwn"), /symlink escape/i);
    assert.equal(existsSync(join(outsideDir, "would-create.txt")), false);

    // Clean up symlinks safely (should unlink symlink itself, NOT outsideDir!)
    rmSync(evilLink, { force: true });
    rmSync(danglingLink, { force: true });
    assert.equal(existsSync(join(outsideDir, "secret.txt")), true);
  });

  it("searches across workspace and mounts while skipping node_modules, .git, and hidden dot-dirs", () => {
    drive.writeFileText("workspace", "docs/budget-q4.csv", "Dept,Spend\nOps,12000\n");
    drive.writeFileText("workspace", "inbox/budget-notes.md", "# Q4 Budget\n");

    const allMatches = drive.listDir("all", "", "budget");
    const rels = allMatches.map((e) => `${e.rootId}:${e.relPath}`);
    assert.ok(rels.some((r) => r === "workspace:docs/budget-q4.csv"));
    assert.ok(rels.some((r) => r === "workspace:inbox/budget-notes.md"));
    assert.ok(rels.some((r) => r.endsWith(":budget-2026.csv")), "should find file inside mounted folder");

    // Ensure skipped directories never leak into search results
    assert.equal(allMatches.some((e) => e.relPath.includes("node_modules")), false);
    assert.equal(allMatches.some((e) => e.relPath.includes(".git")), false);
    assert.equal(allMatches.some((e) => e.relPath.includes(".cache")), false);

    // Omitting rootId with query also searches across all roots
    const implicitAll = drive.listDir(undefined, "", "budget");
    assert.equal(implicitAll.length, allMatches.length);
  });

  it("imports downloads safely with unique collision suffixes", () => {
    const src = join(downloadSrcDir, "invoice.pdf");
    writeFileSync(src, "%PDF-1.4\n%test\n", "utf8");

    const first = drive.importDownload(src, "invoice.pdf");
    assert.equal(first.relPath, "downloads/invoice.pdf");
    const second = drive.importDownload(src, "invoice.pdf");
    assert.equal(second.relPath, "downloads/invoice-2.pdf");
    const third = drive.importDownload(src, "invoice.pdf");
    assert.equal(third.relPath, "downloads/invoice-3.pdf");
    assert.equal(readFileSync(second.path, "utf8"), "%PDF-1.4\n%test\n");
  });

  it("renders standalone interactive HTML viewers for CSV, PDF, Markdown/code, images, binary, and custom apps", () => {
    // Editable CSV spreadsheet (rw)
    const csvHtml = renderFileViewerHtml({
      rootId: "workspace",
      relPath: "docs/budget-q4.csv",
      name: "budget-q4.csv",
      ext: ".csv",
      access: "rw",
      rawUrl: "/api/files/raw?root=workspace&path=docs%2Fbudget-q4.csv",
      saveApiUrl: "/api/files/content",
      textContent: 'SKU,Notes\nA1,"</script><b>safe</b>"\n',
    });
    assert.match(csvHtml, /data-viewer-kind="spreadsheet"/);
    assert.match(csvHtml, /id="sheet-grid"/);
    assert.match(csvHtml, /id="btn-add-row"/);
    assert.match(csvHtml, /\/api\/files\/content/);
    assert.equal(csvHtml.includes("</script><b>safe</b>"), false, "inline script data must be escaped");

    // Read-only CSV disables Save and Add Row
    const roCsvHtml = renderFileViewerHtml({
      rootId: "mnt_1",
      relPath: "budget.csv",
      name: "budget.csv",
      ext: ".csv",
      access: "ro",
      rawUrl: "/api/files/raw?root=mnt_1&path=budget.csv",
      saveApiUrl: "/api/files/content",
      textContent: "A,B\n1,2\n",
    });
    assert.match(roCsvHtml, /RO · Read-Only/);
    assert.match(roCsvHtml, /id="btn-save" disabled/);

    // PDF native embed
    const pdfHtml = renderFileViewerHtml({
      rootId: "workspace",
      relPath: "downloads/invoice.pdf",
      name: "invoice.pdf",
      ext: ".pdf",
      access: "rw",
      rawUrl: "/api/files/raw?root=workspace&path=downloads%2Finvoice.pdf",
      saveApiUrl: "/api/files/content",
    });
    assert.match(pdfHtml, /data-viewer-kind="pdf"/);
    assert.match(pdfHtml, /<iframe class="pdf-frame" src="[^"]+#toolbar=1"/);
    assert.match(pdfHtml, /Save Copy/);
    assert.match(pdfHtml, /Ask Kiran/);

    // Markdown & code Preview + Edit toggle
    const mdHtml = renderFileViewerHtml({
      rootId: "workspace",
      relPath: "docs/plan.md",
      name: "plan.md",
      ext: ".md",
      access: "rw",
      rawUrl: "/api/files/raw?root=workspace&path=docs%2Fplan.md",
      saveApiUrl: "/api/files/content",
      textContent: "# Launch Plan\n- Ship drive\n",
    });
    assert.match(mdHtml, /data-viewer-kind="markdown"/);
    assert.match(mdHtml, /id="tab-preview"/);
    assert.match(mdHtml, /id="tab-edit"/);
    assert.match(mdHtml, /id="code-editor"/);

    // Image studio canvas with dimensions readout
    const imgHtml = renderFileViewerHtml({
      rootId: "workspace",
      relPath: "media/render.png",
      name: "render.png",
      ext: ".png",
      access: "rw",
      rawUrl: "/api/files/raw?root=workspace&path=media%2Frender.png",
      saveApiUrl: "/api/files/content",
    });
    assert.match(imgHtml, /data-viewer-kind="image"/);
    assert.match(imgHtml, /id="img-dims"/);
    assert.match(imgHtml, /naturalWidth/);

    // Interactive WebGL2 3D STL viewer
    const stlHtml = renderFileViewerHtml({
      rootId: "workspace",
      relPath: "products/enclosure.stl",
      name: "enclosure.stl",
      ext: ".stl",
      access: "rw",
      rawUrl: "/api/files/raw?root=workspace&path=products%2Fenclosure.stl",
      saveApiUrl: "/api/files/content",
    });
    assert.match(stlHtml, /data-viewer-kind="3d"/);
    assert.match(stlHtml, /parseBinaryStl/);

    // Other binary file metadata card
    const binHtml = renderFileViewerHtml({
      rootId: "workspace",
      relPath: "products/firmware.bin",
      name: "firmware.bin",
      ext: ".bin",
      access: "rw",
      rawUrl: "/api/files/raw?root=workspace&path=products%2Ffirmware.bin",
      saveApiUrl: "/api/files/content",
    });
    assert.match(binHtml, /data-viewer-kind="binary"/);
    assert.match(binHtml, /Download File/);

    // Standalone Custom App tab HTML (raw JS bundle mode + Basalt theme)
    const appHtml = renderCustomAppTabHtml(
      "margin-calc",
      "Margin Calc",
      `document.getElementById("root").textContent = "Ready";`,
      "basalt",
    );
    assert.match(appHtml, /data-theme="basalt"/);
    assert.match(appHtml, /id="neev-error-boundary"/);
    assert.match(appHtml, /window\.neevBridge/);
    assert.match(appHtml, /Margin Calc/);
  });

  it("handles full HTTP round-trips across all Drive REST, /view, and /app routes", async () => {
    const notifications: (string | undefined)[] = [];
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const handled = await handleDriveRoutes(req, res, url, {
        drive,
        apps,
        theme: "limestone",
        readJson,
        sendJson,
        notifyChanged: (rootId) => notifications.push(rootId),
      });
      if (!handled) {
        sendJson(res, 404, { error: "Unmatched route" });
      }
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Unmatched route returns false -> server returns 404
      const unmatched = await fetch(`${base}/api/unrelated`);
      assert.equal(unmatched.status, 404);

      // GET /api/files/roots
      const rootsRes = (await (await fetch(`${base}/api/files/roots`)).json()) as {
        ok: boolean;
        roots: { id: string }[];
      };
      assert.equal(rootsRes.ok, true);
      assert.ok(rootsRes.roots.some((r) => r.id === "workspace"));

      // Mount second folder via POST /api/files/mounts
      const extraMountDir = join(tmpRoot, "http-mount");
      mkdirSync(extraMountDir, { recursive: true });
      writeFileSync(join(extraMountDir, "readme.md"), "# External\n", "utf8");

      const postMount = await fetch(`${base}/api/files/mounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hostPath: extraMountDir, access: "ro", label: "HTTP Mount" }),
      });
      assert.equal(postMount.status, 201);
      const createdMount = ((await postMount.json()) as { mount: { id: string; access: string } }).mount;
      assert.equal(createdMount.access, "ro");

      // PUT /api/files/content onto RO mount returns 403
      const deniedPut = await fetch(`${base}/api/files/content`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rootId: createdMount.id, relPath: "fail.txt", content: "nope" }),
      });
      assert.equal(deniedPut.status, 403);

      // PATCH /api/files/mounts/:id -> upgrade to rw
      const patchMount = await fetch(`${base}/api/files/mounts/${encodeURIComponent(createdMount.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access: "rw" }),
      });
      assert.equal(patchMount.status, 200);

      // POST /api/files/mkdir, PUT /api/files/content, GET /api/files/content
      const mkRes = await fetch(`${base}/api/files/mkdir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rootId: "workspace", relPath: "docs/roundtrip" }),
      });
      assert.equal(mkRes.status, 201);

      const putRes = await fetch(`${base}/api/files/content`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          relPath: "docs/roundtrip/sales.csv",
          content: "Month,Revenue\nJan,125000\nFeb,148000\n",
        }),
      });
      assert.equal(putRes.status, 200);

      const getRes = (await (
        await fetch(`${base}/api/files/content?root=workspace&path=${encodeURIComponent("docs/roundtrip/sales.csv")}`)
      ).json()) as { ok: boolean; content: string; access: string };
      assert.equal(getRes.ok, true);
      assert.equal(getRes.access, "rw");
      assert.match(getRes.content, /Feb,148000/);

      // POST /api/files/upload + GET /api/files/raw
      const pdfBytes = Buffer.from("%PDF-1.4\n%%EOF\n");
      const upRes = await fetch(`${base}/api/files/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          relPath: "docs/roundtrip/deck.pdf",
          dataBase64: pdfBytes.toString("base64"),
        }),
      });
      assert.equal(upRes.status, 201);

      const rawRes = await fetch(`${base}/api/files/raw?root=workspace&path=${encodeURIComponent("docs/roundtrip/deck.pdf")}`);
      assert.equal(rawRes.status, 200);
      assert.equal(rawRes.headers.get("content-type"), "application/pdf");
      assert.equal(Buffer.from(await rawRes.arrayBuffer()).toString("utf8"), "%PDF-1.4\n%%EOF\n");

      // GET /api/files/list
      const listRes = (await (
        await fetch(`${base}/api/files/list?root=workspace&path=${encodeURIComponent("docs/roundtrip")}`)
      ).json()) as { ok: boolean; entries: { name: string }[] };
      assert.equal(listRes.ok, true);
      assert.ok(listRes.entries.some((e) => e.name === "sales.csv"));
      assert.ok(listRes.entries.some((e) => e.name === "deck.pdf"));

      // GET /view/:rootId/* for CSV and PDF
      const viewCsv = await fetch(`${base}/view/workspace/docs/roundtrip/sales.csv`);
      assert.equal(viewCsv.status, 200);
      assert.match(viewCsv.headers.get("content-type") ?? "", /text\/html/);
      const viewCsvBody = await viewCsv.text();
      assert.match(viewCsvBody, /data-viewer-kind="spreadsheet"/);
      assert.match(viewCsvBody, /148000/);

      const viewPdf = await fetch(`${base}/view/workspace/docs/roundtrip/deck.pdf`);
      assert.equal(viewPdf.status, 200);
      assert.match(await viewPdf.text(), /<iframe class="pdf-frame"/);

      // Path traversal via HTTP rejected with 403 (query param, encoded slash, and raw HTTP wire paths)
      const badContent = await fetch(`${base}/api/files/content?root=workspace&path=${encodeURIComponent("../../etc/passwd")}`);
      assert.equal(badContent.status, 403);
      const badViewSlash = await fetch(`${base}/view/workspace/docs%2f..%2f..%2fetc%2fpasswd`);
      assert.equal(badViewSlash.status, 403);

      const rawGetStatus = (rawPath: string) =>
        new Promise<number>((resolveStatus, rejectStatus) => {
          const r = httpRequest({ hostname: "127.0.0.1", port: addr.port, path: rawPath, method: "GET" }, (resp) => {
            resp.resume();
            resolveStatus(resp.statusCode ?? 0);
          });
          r.on("error", rejectStatus);
          r.end();
        });
      assert.equal(await rawGetStatus("/view/workspace/../../etc/passwd"), 403);
      assert.equal(await rawGetStatus("/view/workspace/%2e%2e/%2e%2e/etc/passwd"), 403);

      // POST /api/files/move & DELETE /api/files/entry
      const mvRes = await fetch(`${base}/api/files/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rootId: "workspace",
          fromRel: "docs/roundtrip/sales.csv",
          toRel: "docs/roundtrip/sales-final.csv",
        }),
      });
      assert.equal(mvRes.status, 200);

      const delRes = await fetch(
        `${base}/api/files/entry?root=workspace&path=${encodeURIComponent("docs/roundtrip/sales-final.csv")}`,
        { method: "DELETE" },
      );
      assert.equal(delRes.status, 200);

      // GET /app/:appId renders starter unit-economics custom app standalone tab
      const appTab = await fetch(`${base}/app/unit-economics?theme=basalt`);
      assert.equal(appTab.status, 200);
      const appTabHtml = await appTab.text();
      assert.match(appTabHtml, /data-theme="basalt"/);
      assert.match(appTabHtml, /data-viewer-kind="custom-app"/);
      assert.match(appTabHtml, /Unit Economics/);
      assert.match(appTabHtml, /id="neev-error-boundary"/);

      // DELETE /api/files/mounts/:id
      const delMount = await fetch(`${base}/api/files/mounts/${encodeURIComponent(createdMount.id)}`, {
        method: "DELETE",
      });
      assert.equal(delMount.status, 200);
      assert.ok(notifications.length >= 6);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  it("resolves file://, relative, bare filenames, mounted folders, and articles while blocking escapes & secrets", async () => {
    // Seed files across workspace, legacy files, mounted folder, and articles
    drive.writeFileText("workspace", "docs/bengaluru-ai-jobs.csv", "Company,Role\nTestsigma,Applied AI\n");
    drive.writeFileText("workspace", "docs/my resume 2026.pdf", "%PDF-1.4\n%%EOF\n");
    drive.writeFileText("workspace", ".env", "API_KEY=super-secret\n");
    drive.writeFileText("workspace", "docs/private.pem", "-----BEGIN PRIVATE KEY-----\n");
    drive.writeFileText("files", "steel-bottle/vessel-750.stl", "solid bottle\nendsolid bottle\n");
    drive.writeFileText("files", "steel-bottle/render.png", "PNGDATA");
    mkdirSync(paths.articlesDir, { recursive: true });
    writeFileSync(join(paths.articlesDir, "art_future_cities_1234.html"), "<!doctype html><title>Cities</title>", "utf8");

    const existingMount = drive.listMounts().find((m) => m.hostPath === mountDir);
    const mount = existingMount ?? drive.addMount(mountDir, "ro", "Mounted Docs");
    const createdLocalMount = !existingMount;

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      void handleDriveRoutes(req, res, url, {
        drive,
        apps,
        listenUrl: "http://127.0.0.1:4747",
        readJson,
        sendJson,
        notifyChanged: () => {},
      }).then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false, error: "not handled" });
      });
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const absCsv = join(paths.workspaceDir, "docs", "bengaluru-ai-jobs.csv");
      const absSpacePdf = join(paths.workspaceDir, "docs", "my resume 2026.pdf");
      const absArticle = join(paths.articlesDir, "art_future_cities_1234.html");

      // 1. file:// URL with line hash fragment
      const r1 = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent(`file://${absCsv}#L1-L20`)}`)
      ).json()) as Record<string, unknown>;
      assert.equal(r1.ok, true);
      assert.equal(r1.kind, "file");
      assert.equal(r1.rootId, "workspace");
      assert.equal(r1.relPath, "docs/bengaluru-ai-jobs.csv");
      assert.equal(r1.viewPath, "/view/workspace/docs/bengaluru-ai-jobs.csv");
      assert.equal(r1.viewportKind, "document");

      // 2. file:// URL with percent-encoded spaces via /api/drive/resolve alias
      const r2 = (await (
        await fetch(`${base}/api/drive/resolve?path=${encodeURIComponent(`file://${encodeURI(absSpacePdf)}`)}`)
      ).json()) as Record<string, unknown>;
      assert.equal(r2.ok, true);
      assert.equal(r2.relPath, "docs/my resume 2026.pdf");
      assert.equal(r2.viewportKind, "document");

      // 3. Bare filename lookup across workspace & legacy files (CSV, STL 3D, PNG image)
      const r3 = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("bengaluru-ai-jobs.csv")}`)
      ).json()) as Record<string, unknown>;
      assert.equal(r3.ok, true);
      assert.equal(r3.rootId, "workspace");
      assert.equal(r3.relPath, "docs/bengaluru-ai-jobs.csv");

      const rStl = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("vessel-750.stl")}`)
      ).json()) as Record<string, unknown>;
      assert.equal(rStl.ok, true);
      assert.equal(rStl.rootId, "files");
      assert.equal(rStl.relPath, "steel-bottle/vessel-750.stl");
      assert.equal(rStl.viewportKind, "product");

      const rImg = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("steel-bottle/render.png")}`)
      ).json()) as Record<string, unknown>;
      assert.equal(rImg.ok, true);
      assert.equal(rImg.viewportKind, "image");

      // 4. Local /view/ URL & mounted folder file
      const rView = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("http://127.0.0.1:4747/view/workspace/docs/bengaluru-ai-jobs.csv")}`)
      ).json()) as Record<string, unknown>;
      assert.equal(rView.ok, true);
      assert.equal(rView.relPath, "docs/bengaluru-ai-jobs.csv");

      const rMount = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("supplier-quote.txt")}`)
      ).json()) as Record<string, unknown>;
      assert.equal(rMount.ok, true);
      assert.equal(rMount.rootId, mount.id);
      assert.equal(rMount.relPath, "supplier-quote.txt");

      // 5. Neev Article resolution (absolute file:// and bare filename)
      const rArt1 = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent(`file://${absArticle}`)}`)
      ).json()) as Record<string, unknown>;
      assert.equal(rArt1.ok, true);
      assert.equal(rArt1.kind, "article");
      assert.equal(rArt1.articleId, "art_future_cities_1234");

      const rArt2 = (await (
        await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("art_future_cities_1234.html")}`)
      ).json()) as Record<string, unknown>;
      assert.equal(rArt2.ok, true);
      assert.equal(rArt2.kind, "article");
      assert.equal(rArt2.articleId, "art_future_cities_1234");

      // 6. Missing file inside workspace -> 404
      const missingRes = await fetch(
        `${base}/api/files/resolve?path=${encodeURIComponent(`file://${join(paths.workspaceDir, "docs", "missing.csv")}`)}`,
      );
      assert.equal(missingRes.status, 404);

      // 7. Outside-drive host path -> 403 OUTSIDE_DRIVE
      const outsideRes = await fetch(
        `${base}/api/files/resolve?path=${encodeURIComponent(`file://${join(outsideDir, "secret.txt")}`)}`,
      );
      assert.equal(outsideRes.status, 403);
      assert.equal(((await outsideRes.json()) as { code?: string }).code, "OUTSIDE_DRIVE");

      // 8. Secret files (.env, private.pem, secrets.json) -> 403 SECRET_FILE_BLOCKED (both resolve & /view/)
      const envRes = await fetch(
        `${base}/api/files/resolve?path=${encodeURIComponent(`file://${join(paths.workspaceDir, ".env")}`)}`,
      );
      assert.equal(envRes.status, 403);
      assert.equal(((await envRes.json()) as { code?: string }).code, "SECRET_FILE_BLOCKED");

      const pemRes = await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("docs/private.pem")}`);
      assert.equal(pemRes.status, 403);
      assert.equal(((await pemRes.json()) as { code?: string }).code, "SECRET_FILE_BLOCKED");

      const pemViewRes = await fetch(`${base}/view/workspace/docs/private.pem`);
      assert.equal(pemViewRes.status, 403);

      // 9. Traversal attempts -> 403 PATH_TRAVERSAL
      const travRes = await fetch(`${base}/api/files/resolve?path=${encodeURIComponent("../../etc/passwd")}`);
      assert.equal(travRes.status, 403);
      const viewTravRes = await fetch(
        `${base}/api/files/resolve?path=${encodeURIComponent("/view/workspace/../../etc/passwd")}`,
      );
      assert.equal(viewTravRes.status, 403);
    } finally {
      if (createdLocalMount) drive.removeMount(mount.id);
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
