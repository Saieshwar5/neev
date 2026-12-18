import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerNotice, TvashterStatus, UiFeedbackChip } from "@neev/core";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { TvashterManager, slugifyProjectName, tvashterPinToChip } from "../src/tvashter/manager.ts";
import { handleTvashterRoutes } from "../src/tvashter/routes.ts";

async function listenEphemeral(server: Server): Promise<{ port: number; url: string }> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { port: addr.port, url: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("Tvashter Studio Integration (tvashterPinToChip, TvashterManager, handleTvashterRoutes)", () => {
  const tempHomes: string[] = [];

  function makeTempHome(): ReturnType<typeof resolvePaths> {
    const dir = mkdtempSync(join(tmpdir(), "neev-tvashter-test-"));
    tempHomes.push(dir);
    const paths = resolvePaths(dir);
    bootstrapNeevHome(paths);
    return paths;
  }

  after(() => {
    for (const dir of tempHomes) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("converts 3D pins, pencil sketches, area highlights, and move ghosts via tvashterPinToChip", () => {
    // 1. Standard 3D Pin
    const pinChip = tvashterPinToChip(
      {
        id: "pin_001",
        part_id: "enclosure_lid",
        semantic_tag: "top_lid_edge",
        point_mm: [14.25, -3.5, 24.0],
        note: "Add 1.5mm chamfer along lip",
        kind: "pin",
        badge_number: 1,
        created_at: "2026-12-18T09:15:00Z",
      },
      99,
    );
    assert.equal(pinChip.id, "tvashter_pin_001");
    assert.equal(pinChip.badge, 1);
    assert.equal(pinChip.kind, "tvashter_3d");
    assert.equal(pinChip.source, "tvashter");
    assert.equal(pinChip.partId, "enclosure_lid");
    assert.deepEqual(pinChip.pointMm, [14.25, -3.5, 24]);
    assert.equal(pinChip.note, "Add 1.5mm chamfer along lip");
    assert.equal(pinChip.selector, "top_lid_edge");
    assert.equal(pinChip.tag, "pin");
    assert.match(pinChip.label, /3D Pin.*enclosure_lid/);
    assert.equal(pinChip.createdAt, Date.parse("2026-12-18T09:15:00Z"));

    // 2. Pencil Sketch
    const sketchChip = tvashterPinToChip(
      {
        id: "pin_002",
        part_id: "front_bezel",
        note: "Curved intake louver profile",
        kind: "sketch",
        sketch_image: ".tvashter/pins/pin_002_sketch.png",
      },
      2,
    );
    assert.equal(sketchChip.id, "tvashter_pin_002");
    assert.equal(sketchChip.badge, 2);
    assert.equal(sketchChip.kind, "tvashter_3d");
    assert.equal(sketchChip.source, "tvashter");
    assert.equal(sketchChip.partId, "front_bezel");
    assert.equal(sketchChip.note, "Curved intake louver profile");
    assert.equal(sketchChip.imageRelPath, ".tvashter/pins/pin_002_sketch.png");
    assert.equal(sketchChip.tag, "sketch");
    assert.match(sketchChip.label, /3D Sketch.*front_bezel/);

    // 3. Move Ghost
    const ghostChip = tvashterPinToChip(
      {
        id: "pin_003",
        part_id: "usbc_port",
        note: "Move USB-C port by ΔX=4.0mm, ΔZ=1.5mm",
        point_mm: [-39.0, 0.0, 8.5],
        move_target_mm: [-35.0, 0.0, 10.0],
        kind: "move_ghost",
        badge_number: 3,
      },
      3,
    );
    assert.equal(ghostChip.id, "tvashter_pin_003");
    assert.equal(ghostChip.badge, 3);
    assert.equal(ghostChip.kind, "tvashter_3d");
    assert.equal(ghostChip.source, "tvashter");
    assert.equal(ghostChip.partId, "usbc_port");
    assert.deepEqual(ghostChip.pointMm, [-39, 0, 8.5]);
    assert.equal(ghostChip.note, "Move USB-C port by ΔX=4.0mm, ΔZ=1.5mm");
    assert.equal(ghostChip.tag, "move_ghost");
    assert.match(ghostChip.label, /Move Ghost.*usbc_port.*-35, 0, 10 mm/);

    // 4. Area Highlight (empty note fallback)
    const areaChip = tvashterPinToChip(
      {
        id: "pin_004",
        part_id: "side_wall",
        kind: "area",
        note: "",
      },
      4,
    );
    assert.equal(areaChip.kind, "tvashter_3d");
    assert.equal(areaChip.source, "tvashter");
    assert.equal(areaChip.tag, "area");
    assert.match(areaChip.label, /3D Area.*side_wall/);
    assert.match(areaChip.note ?? "", /Area highlight.*side_wall/);
  });

  it("reports status(), creates fallback product projects in temp Neev home, and slugifies safely", async () => {
    const paths = makeTempHome();
    const mgr = new TvashterManager({
      paths,
      repoDir: null,
      tvashterBin: null,
    });

    const initial = mgr.status();
    assert.equal(initial.installed, false);
    assert.equal(initial.running, false);
    assert.equal(initial.port, 7421);
    assert.equal(initial.url, "http://127.0.0.1:7421");
    assert.equal(initial.embedUrl, "http://127.0.0.1:7421/?embed=neev");
    assert.equal(initial.mcpUrl, "http://127.0.0.1:7421/mcp");
    assert.equal(initial.repoDir, null);
    assert.equal(initial.activeProject, null);
    assert.deepEqual(initial.projects, []);

    assert.equal(slugifyProjectName("Air Quality Sensor v2!"), "air-quality-sensor-v2");

    const created = await mgr.createProject("Air Quality Sensor v2!", "desk-lamp");
    assert.equal(created.name, "air-quality-sensor-v2");
    assert.equal(created.dir, join(paths.productsDir, "air-quality-sensor-v2"));
    assert.ok(existsSync(join(created.dir, "tvashter.yaml")));
    assert.ok(existsSync(join(created.dir, "specs", "params.yaml")));
    assert.ok(existsSync(join(created.dir, "mech", "assembly.py")));
    assert.match(readFileSync(join(created.dir, "mech", "assembly.py"), "utf8"), /desk-lamp/);

    const afterCreate = mgr.status();
    assert.deepEqual(afterCreate.projects, ["air-quality-sensor-v2"]);

    // Starting when uninstalled returns structured error without crashing
    const failedStart = await mgr.start("air-quality-sensor-v2", 17429);
    assert.equal(failedStart.running, false);
    assert.match(failedStart.error ?? "", /not installed/i);
  });

  it("handles REST routes, emits onStarted hook, polls newly created 3D pins, and stops cleanly", async () => {
    const paths = makeTempHome();
    const mockPins: Record<string, unknown>[] = [
      {
        id: "pin_001",
        part_id: "battery_bay",
        point_mm: [10, 2, 6],
        note: "Existing seed pin",
        kind: "pin",
        badge_number: 1,
        status: "open",
      },
    ];
    let selectedPath = "";

    // Mock Tvashter Studio HTTP backend
    const mockTvashter = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (reqUrl.pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", version: "2.0.0" }));
        return;
      }
      if (reqUrl.pathname === "/api/pins") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ pins: mockPins }));
        return;
      }
      if (reqUrl.pathname === "/api/projects/select" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => {
          raw += String(c);
        });
        req.on("end", () => {
          try {
            selectedPath = String((JSON.parse(raw) as { path?: string }).path ?? "");
          } catch {
            selectedPath = "";
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const mockInfo = await listenEphemeral(mockTvashter);

    const emittedChips: UiFeedbackChip[] = [];
    const notices: ServerNotice[] = [];
    let startedHookStatus: TvashterStatus | null = null;
    let stoppedHookCalled = false;

    const mgr = new TvashterManager({
      paths,
      repoDir: null,
      tvashterBin: null,
      defaultPort: mockInfo.port,
      pollIntervalMs: 60_000,
      onPinChip: (chip) => emittedChips.push(chip),
    });

    const apiServer = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      void handleTvashterRoutes(req, res, reqUrl, {
        tvashter: mgr,
        broker: {
          publish: (n) => notices.push(n),
        },
        onStarted: (st) => {
          startedHookStatus = st;
        },
        onStopped: () => {
          stoppedHookCalled = true;
        },
      }).then((handled) => {
        if (!handled) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "not_found" }));
        }
      });
    });

    const apiInfo = await listenEphemeral(apiServer);

    try {
      // 1. GET /api/tvashter/status
      const stRes = await fetch(`${apiInfo.url}/api/tvashter/status`);
      assert.equal(stRes.status, 200);
      const stJson = (await stRes.json()) as { ok: boolean; status: TvashterStatus };
      assert.equal(stJson.ok, true);
      assert.equal(stJson.status.running, false);

      // 2. POST /api/tvashter/projects validation & creation
      const badProj = await fetch(`${apiInfo.url}/api/tvashter/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "   " }),
      });
      assert.equal(badProj.status, 400);

      const goodProj = await fetch(`${apiInfo.url}/api/tvashter/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Pocket Sensor" }),
      });
      assert.equal(goodProj.status, 201);
      const goodProjJson = (await goodProj.json()) as {
        ok: boolean;
        project: { name: string; dir: string };
        status: TvashterStatus;
      };
      assert.equal(goodProjJson.project.name, "pocket-sensor");
      assert.ok(goodProjJson.status.projects.includes("pocket-sensor"));

      // 3. POST /api/tvashter/start (adopts mock server, calls onStarted)
      const startRes = await fetch(`${apiInfo.url}/api/tvashter/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: "pocket-sensor", port: mockInfo.port }),
      });
      assert.equal(startRes.status, 200);
      const startJson = (await startRes.json()) as { ok: boolean; status: TvashterStatus };
      assert.equal(startJson.ok, true);
      assert.equal(startJson.status.running, true);
      assert.equal(startJson.status.activeProject, "pocket-sensor");
      assert.equal(startJson.status.embedUrl, `http://127.0.0.1:${mockInfo.port}/?embed=neev`);
      assert.equal(startJson.status.mcpUrl, `http://127.0.0.1:${mockInfo.port}/mcp`);
      assert.ok(startedHookStatus !== null);
      assert.equal((startedHookStatus as TvashterStatus).mcpUrl, `http://127.0.0.1:${mockInfo.port}/mcp`);
      assert.equal(selectedPath, join(paths.productsDir, "pocket-sensor"));

      // Existing pin_001 was seeded on start so it didn't fire as new
      assert.equal(emittedChips.length, 0);

      // 4. Add a new sketch pin in mock Tvashter -> pollPins detects & emits once
      mockPins.push({
        id: "pin_002",
        part_id: "top_shell",
        note: "Add speaker grille holes here",
        kind: "sketch",
        badge_number: 2,
        sketch_image: ".tvashter/pins/pin_002_sketch.png",
        status: "open",
      });
      const newlyPolled = await mgr.pollPins();
      assert.equal(newlyPolled.length, 1);
      assert.equal(emittedChips.length, 1);
      assert.equal(emittedChips[0]?.id, "tvashter_pin_002");
      assert.equal(emittedChips[0]?.kind, "tvashter_3d");
      assert.equal(emittedChips[0]?.source, "tvashter");

      // Second poll does NOT duplicate
      const secondPoll = await mgr.pollPins();
      assert.equal(secondPoll.length, 0);
      assert.equal(emittedChips.length, 1);

      // 5. GET /api/tvashter/pins returns all open pins as chips
      const pinsRes = await fetch(`${apiInfo.url}/api/tvashter/pins`);
      assert.equal(pinsRes.status, 200);
      const pinsJson = (await pinsRes.json()) as { ok: boolean; pins: UiFeedbackChip[] };
      assert.equal(pinsJson.ok, true);
      assert.equal(pinsJson.pins.length, 2);
      assert.equal(pinsJson.pins[1]?.partId, "top_shell");

      // 6. POST /api/tvashter/stop
      const stopRes = await fetch(`${apiInfo.url}/api/tvashter/stop`, { method: "POST" });
      assert.equal(stopRes.status, 200);
      const stopJson = (await stopRes.json()) as { ok: boolean; status: TvashterStatus };
      assert.equal(stopJson.status.running, false);
      assert.equal(stoppedHookCalled, true);

      // 7. Unmatched route returns 404 (handleTvashterRoutes returned false)
      const unknownRes = await fetch(`${apiInfo.url}/api/other/route`);
      assert.equal(unknownRes.status, 404);

      assert.ok(notices.some((n) => n.type === "tvashter_changed"));
    } finally {
      await mgr.stop();
      await closeServer(apiServer);
      await closeServer(mockTvashter);
    }
  });
});
