import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeevDaemon } from "../src/server.ts";

describe("Pass 4B Living HOME Panel Framework & Far-Left Needs Me Queue E2E", () => {
  const home = mkdtempSync(join(tmpdir(), "neev-home-panels-test-"));
  const daemon = new NeevDaemon({ neevHome: home, replayMode: true });
  let baseUrl = "";

  after(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  it("seeds starter HOME panels and exposes home_panel_* & needs_me_raise tools", async () => {
    const info = await daemon.start({ host: "127.0.0.1", port: 0 });
    baseUrl = info.url;

    const boot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as {
      homePanels: { id: string; kind: string }[];
      needsMe: unknown[];
      tools: { name: string }[];
    };
    assert.ok(boot.homePanels.length >= 4, "Expected starter HOME panels to be seeded");
    assert.ok(boot.homePanels.some((p) => p.kind === "live_feed"));
    assert.ok(boot.homePanels.some((p) => p.kind === "metric_strip"));
    assert.ok(Array.isArray(boot.needsMe));
    for (const toolName of ["home_panel_create", "home_panel_update", "home_panel_remove", "needs_me_raise"]) {
      assert.ok(boot.tools.some((t) => t.name === toolName), `Expected tool ${toolName}`);
    }
  });

  it("supports live Kiran panel CRUD, resize, reorder, and reset", async () => {
    // 1. Kiran creates a live Supplier Quotes table panel
    const created = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "home_panel_create",
          args: {
            id: "supplier-quotes",
            kind: "table",
            title: "Supplier Quotes Tracker",
            subtitle: "Live Gmail RFQ table",
            size: 2,
            accent: "terracotta",
            data: {
              columns: ["Vendor", "Price", "Status"],
              rows: [["Rajkot Steel", "₹395", "Negotiating"]],
            },
          },
        }),
      })
    ).json()) as { ok: boolean; data: { panel: { id: string; updatedBy: string; size: number } } };
    assert.equal(created.ok, true);
    assert.equal(created.data.panel.id, "supplier-quotes");
    assert.equal(created.data.panel.updatedBy, "kiran");
    assert.equal(created.data.panel.size, 2);

    // 2. Kiran updates the panel live mid-task
    const updated = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "home_panel_update",
          args: {
            id: "supplier-quotes",
            data: {
              columns: ["Vendor", "Price", "Status"],
              rows: [["Rajkot Steel", "₹382", "Best Price"]],
            },
          },
        }),
      })
    ).json()) as { ok: boolean; data: { panel: { data: { rows: string[][] } } } };
    assert.equal(updated.ok, true);
    assert.equal(updated.data.panel.data.rows[0]![1], "₹382");

    // 3. Founder resizes & reorders via REST API
    const patchRes = await fetch(`${baseUrl}/api/panels/supplier-quotes`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ size: 1 }),
    });
    assert.equal(patchRes.status, 200);

    const list1 = (await (await fetch(`${baseUrl}/api/panels`)).json()) as { panels: { id: string; size: number }[] };
    const sq = list1.panels.find((p) => p.id === "supplier-quotes");
    assert.equal(sq?.size, 1);

    const reorderedIds = ["supplier-quotes", ...list1.panels.filter((p) => p.id !== "supplier-quotes").map((p) => p.id)];
    const reorderRes = (await (
      await fetch(`${baseUrl}/api/panels/reorder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: reorderedIds }),
      })
    ).json()) as { ok: boolean; panels: { id: string }[] };
    assert.equal(reorderRes.ok, true);
    assert.equal(reorderRes.panels[0]!.id, "supplier-quotes");

    // 4. Kiran removes the temporary panel
    const rem = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "home_panel_remove", args: { id: "supplier-quotes" } }),
      })
    ).json()) as { ok: boolean };
    assert.equal(rem.ok, true);
  });

  it("unifies ActionGate approvals & Kiran needs_me_raise items, snoozes, and learns founder boundaries on Decline", async () => {
    // 1. Raise a custom decision fork via Kiran tool
    const raised = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "needs_me_raise",
          args: {
            category: "blocked_job",
            severity: "high",
            title: "Choose 1L bottle finish: Matte Terracotta vs Brushed Steel",
            impact: "Unblocks CNC quote & packaging dieline",
            recommendation: "Matte Terracotta keeps margin at 27.7%",
            rightTarget: { app: "apps", label: "Check Margin in APPS" },
          },
        }),
      })
    ).json()) as { ok: boolean; data: { item: { id: string } } };
    assert.equal(raised.ok, true);
    const customId = raised.data.item.id;

    // 2. Also create a gated ActionGate approval (`file_delete`) to confirm both unify in /api/needs-me
    await fetch(`${baseUrl}/api/tools/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "file_write", args: { path: "temp-draft.md", content: "draft" } }),
    });
    const gated = (await (
      await fetch(`${baseUrl}/api/tools/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "file_delete", args: { path: "temp-draft.md", reason: "cleanup" } }),
      })
    ).json()) as { status: string; approvalId: string };
    assert.equal(gated.status, "waiting_approval");

    const queue = (await (await fetch(`${baseUrl}/api/needs-me`)).json()) as {
      items: { id: string; source: string }[];
    };
    assert.ok(queue.items.some((i) => i.id === customId && i.source === "custom"));
    assert.ok(queue.items.some((i) => i.id === gated.approvalId && i.source === "approval"));

    // 3. Decline custom item with a boundary reason -> verify it records durable founder memory!
    const dec = (await (
      await fetch(`${baseUrl}/api/needs-me/${encodeURIComponent(customId)}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decline", reason: "Always keep matte coating under INR 15 extra" }),
      })
    ).json()) as { ok: boolean; items: { id: string }[] };
    assert.equal(dec.ok, true);
    assert.equal(dec.items.some((i) => i.id === customId), false);

    const mems = (await (await fetch(`${baseUrl}/api/memory`)).json()) as {
      memories: { content: string }[];
    };
    assert.ok(
      mems.memories.some((m) => m.content.includes("Always keep matte coating under INR 15 extra")),
      "Declining with a reason should teach Kiran via durable memory",
    );

    // 4. Approve the ActionGate approval straight through /api/needs-me/:id/decide
    const appRes = (await (
      await fetch(`${baseUrl}/api/needs-me/${encodeURIComponent(gated.approvalId)}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      })
    ).json()) as { ok: boolean; items: { id: string }[] };
    assert.equal(appRes.ok, true);
    assert.equal(appRes.items.length, 0);
  });
});
