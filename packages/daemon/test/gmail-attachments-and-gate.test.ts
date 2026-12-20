import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRfc2822Message, guessAttachmentMimeType } from "../src/connectors/google.ts";
import { isNoActionReply } from "../src/engine/task-engine.ts";
import { EventBroker } from "../src/events-bus.ts";
import { ActionGate, BURST_CAP_PER_TURN } from "../src/gate.ts";
import { bootstrapNeevHome, resolvePaths } from "../src/paths.ts";
import { NeevStore } from "../src/store.ts";
import { buildConnectorTools } from "../src/tools/connector-tools.ts";

describe("Gmail MIME Multipart Attachments & Read-Only Burst Guard Fix", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "neev-gmail-att-test-"));

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("builds plain RFC 2822 when no attachments and valid multipart/mixed Base64 MIME when attachments exist", () => {
    const plain = buildRfc2822Message({
      to: "founder@example.com",
      subject: "Quick update",
      body: "All good!",
    });
    assert.match(plain, /Content-Type: text\/plain; charset=UTF-8/);
    assert.ok(!plain.includes("multipart/mixed"));

    const imgPath = join(tmpDir, "render.jpg");
    const stepPath = join(tmpDir, "vessel-750.step");
    const csvPath = join(tmpDir, "bom.csv");
    const imgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    writeFileSync(imgPath, imgBytes);
    writeFileSync(stepPath, "ISO-10303-21;\nHEADER;\nENDSEC;\n", "utf8");
    writeFileSync(csvPath, "part,qty,cost\nbody,1,180\n", "utf8");

    assert.equal(guessAttachmentMimeType("render.jpg"), "image/jpeg");
    assert.equal(guessAttachmentMimeType("vessel-750.step"), "application/step");
    assert.equal(guessAttachmentMimeType("bom.csv"), "text/csv");

    const mime = buildRfc2822Message({
      to: "partner@example.com",
      cc: "ops@example.com",
      subject: "Vessel 750 Package",
      body: "Attached are the render, STEP CAD, and BOM.",
      attachments: [
        { filename: "render.jpg", path: imgPath },
        { filename: "vessel-750.step", path: stepPath },
        { filename: "bom.csv", path: csvPath },
      ],
    });

    assert.match(mime, /Content-Type: multipart\/mixed; boundary="----neev_mime_[a-f0-9]+"/);
    assert.match(mime, /Cc: ops@example\.com/);
    assert.match(mime, /Content-Type: image\/jpeg; name="render\.jpg"/);
    assert.match(mime, /Content-Disposition: attachment; filename="vessel-750\.step"/);
    assert.match(mime, /Content-Type: text\/csv; name="bom\.csv"/);
    assert.ok(mime.includes(imgBytes.toString("base64")), "Expected exact Base64 image bytes inside MIME");

    assert.throws(
      () =>
        buildRfc2822Message({
          to: "partner@example.com",
          subject: "Missing",
          body: "hi",
          attachments: [{ filename: "ghost.pdf", path: join(tmpDir, "ghost.pdf") }],
        }),
      /Attachment file not found/,
    );
  });

  it("exposes attachments parameter on gmail_send and gmail_create_draft tools", () => {
    const tools = buildConnectorTools();
    const sendTool = tools.find((t) => t.name === "gmail_send")!;
    const draftTool = tools.find((t) => t.name === "gmail_create_draft")!;
    assert.ok(sendTool && draftTool);

    const parsed = sendTool.schema.parse({
      to: "partner@example.com",
      subject: "Vessel 750",
      body: "Files attached",
      attachments: ["products/vessel-750/render.jpg", "bom.csv"],
    });
    assert.equal(parsed.attachments?.length, 2);
    assert.match(sendTool.summarize(parsed), /\+ 2 attachments/);

    const draftParsed = draftTool.schema.parse({
      to: "partner@example.com",
      subject: "Vessel 750 Draft",
      body: "Draft with files",
      attachments: ["vessel-750.step"],
    });
    assert.match(draftTool.summarize(draftParsed), /\+ 1 attachment/);
  });

  it("exempts read-only calls from ActionGate burst guard while still capping rapid mutating writes", () => {
    const home = join(tmpDir, "neev-home");
    const paths = resolvePaths(home);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const broker = new EventBroker();
    const gate = new ActionGate(store, broker);

    try {
      // 50 rapid read calls must NEVER trigger an approval block
      for (let i = 0; i < 50; i++) {
        const res = gate.requiresApproval("read", "autonomous");
        assert.equal(res.needs, false, `Read call #${i + 1} should never be blocked by burst guard`);
      }

      // Mutating write calls still trip the runaway burst guard after BURST_CAP_PER_TURN
      for (let i = 0; i < BURST_CAP_PER_TURN; i++) {
        assert.equal(gate.requiresApproval("write", "turn_x").needs, false);
      }
      const tripped = gate.requiresApproval("write", "turn_x");
      assert.equal(tripped.needs, true);
      assert.match(tripped.reason ?? "", /Burst guard/);
    } finally {
      store.close();
    }
  });

  it("deduplicates identical waiting approvals, sweeps zombies on startup, and maps human-readable Needs Me items", () => {
    const home = join(tmpDir, "neev-home-approvals");
    const paths = resolvePaths(home);
    bootstrapNeevHome(paths);
    const store = new NeevStore(paths.dbPath);
    const broker = new EventBroker();
    const gate = new ActionGate(store, broker);

    try {
      const first = gate.hold({
        origin: "interactive",
        toolName: "gmail_send",
        actionKind: "send",
        summary: 'Send Gmail to partner@example.com: "Vessel 750"',
        payload: { to: "partner@example.com", subject: "Vessel 750", body: "Attached files." },
        reason: "Sending an email requires your approval before it goes out.",
        taskTitle: "Send Vessel 750 package",
      });
      assert.ok(!first.deduplicated);

      // Retrying the exact same call reuses the waiting approval instead of spawning a duplicate card
      const dup = gate.hold({
        origin: "interactive",
        toolName: "gmail_send",
        actionKind: "send",
        summary: 'Send Gmail to partner@example.com: "Vessel 750"',
        payload: { to: "partner@example.com", subject: "Vessel 750", body: "Attached files." },
      });
      assert.equal(dup.id, first.id);
      assert.equal(dup.deduplicated, true);

      const items = store.listNeedsMeItems();
      assert.equal(items.length, 1);
      assert.equal(items[0]!.category, "blocked_job");
      assert.equal(items[0]!.kind, "action_approval");
      assert.equal(items[0]!.primaryLabel, "Send Email");
      assert.match(items[0]!.impact, /Send Vessel 750 package/);
      assert.doesNotMatch(items[0]!.impact, /Gated by ActionGate/);

      // Money approvals still map to money_commitment / money_approval
      gate.hold({
        origin: "interactive",
        toolName: "stripe_refund",
        actionKind: "money",
        summary: "Refund $49 to customer",
        payload: { amount: 49, currency: "USD" },
      });
      const moneyItem = store.listNeedsMeItems().find((i) => i.toolName === "stripe_refund");
      assert.ok(moneyItem);
      assert.equal(moneyItem.category, "money_commitment");
      assert.equal(moneyItem.kind, "money_approval");
      assert.equal(moneyItem.primaryLabel, "Approve Payment");

      // Startup sweep expires all orphaned waiting approvals from a prior daemon run
      const swept = gate.expireOrphanedOnStartup();
      assert.equal(swept, 2);
      assert.equal(store.listNeedsMeItems().length, 0);
    } finally {
      store.close();
    }
  });

  it("suppresses single-line, multi-line, repeated, and markdown-wrapped NO_ACTION replies without hiding real prose", () => {
    assert.equal(isNoActionReply("NO_ACTION"), true);
    assert.equal(isNoActionReply("NO_ACTION\n\nNO_ACTION"), true);
    assert.equal(isNoActionReply("`NO_ACTION`"), true);
    assert.equal(isNoActionReply("**NO_ACTION** — automated newsletter"), true);
    assert.equal(isNoActionReply("  no_action  \n  NO_ACTION.  "), true);
    assert.equal(isNoActionReply(""), false);
    assert.equal(isNoActionReply("Done! Everything is uploaded and sent."), false);
    assert.equal(
      isNoActionReply("NO_ACTION\n\nActually, Alice asked for updated pricing before 5 PM."),
      false,
    );
  });
});
