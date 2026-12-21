import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyChallenge } from "@neev/browser";
import { NeevDaemon } from "../src/server.ts";
import { TASK_WORKER_PROTOCOL } from "../src/engine/task-engine.ts";

describe("Universal Chat-Native UI Primitives & 503 False-Handoff Guard", () => {
  it("ignores transient HTTP 502/503/504 Service Unavailable pages in classifyChallenge", () => {
    const amazon503 = classifyChallenge({
      url: "https://www.amazon.in/s?k=adidas+duramo+sl",
      title: "503 - Service Unavailable Error",
      text: "Sorry, something went wrong on our end. Please try again.",
      status: 503,
    });
    assert.equal(amazon503.detected, false);

    const gateway502 = classifyChallenge({
      url: "https://example.com/",
      title: "502 Bad Gateway",
      text: "nginx",
    });
    assert.equal(gateway502.detected, false);
  });

  it("registers show_cards, show_itinerary, show_form, and show_tracker and emits structured chatPrimitive events", async () => {
    const dir = mkdtempSync(join(tmpdir(), "neev-chat-primitives-"));
    const daemon = new NeevDaemon({ neevHome: dir, replayMode: true });
    try {
      const { url } = await daemon.start({ port: 0 });
      const invoke = async (name: string, args: Record<string, unknown>) =>
        fetch(`${url}/api/tools/invoke`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, args }),
        }).then((r) => r.json() as Promise<{ ok: boolean; result?: { summary?: string } }>);

      const cardsRes = await invoke("show_cards", {
        title: "Top Running Shoes Under ₹5,000 (UK 8)",
        kind: "shopping",
        items: [
          {
            id: "duramo-speed",
            brand: "Adidas",
            title: "Duramo Speed M",
            imageUrl: "https://rukminim2.flixcart.com/image/shoe.jpg",
            price: "₹3,885",
            mrp: "₹8,999",
            discount: "56% off",
            rating: "4.5 ★",
            store: "Flipkart",
            badge: "⭐ Top Pick",
            recommended: true,
            url: "https://www.flipkart.com/duramo-speed",
          },
        ],
      });
      assert.equal(cardsRes.ok, true);

      const itinRes = await invoke("show_itinerary", {
        title: "Hyderabad → Bengaluru",
        items: [
          {
            id: "6e418",
            title: "IndiGo 6E-418",
            departTime: "7:15 PM",
            departPlace: "HYD",
            arriveTime: "8:30 PM",
            arrivePlace: "BLR",
            duration: "1h 15m",
            price: "₹4,290",
          },
        ],
      });
      assert.equal(itinRes.ok, true);

      const formRes = await invoke("show_form", {
        title: "Adept Global Screening",
        prefilledSummary: "Name, Email, Resume",
        fields: [{ id: "ctc", label: "Current CTC", defaultValue: "14 LPA" }],
      });
      assert.equal(formRes.ok, true);

      const trackerRes = await invoke("show_tracker", {
        title: "Live Orders & Train",
        items: [
          {
            id: "ord_1",
            title: "Adidas Duramo Speed M",
            statusBadge: "Out for Delivery",
            steps: [
              { label: "Ordered", state: "done" },
              { label: "Out for Delivery", state: "active" },
            ],
          },
        ],
      });
      assert.equal(trackerRes.ok, true);

      const evs = daemon.store.listEvents({ limit: 20 });
      const kinds = evs
        .map((e) => (e.meta?.chatPrimitive as { kind?: string } | undefined)?.kind)
        .filter(Boolean);
      assert.ok(kinds.includes("cards"));
      assert.ok(kinds.includes("itinerary"));
      assert.ok(kinds.includes("form"));
      assert.ok(kinds.includes("tracker"));

      assert.match(TASK_WORKER_PROTOCOL, /show_cards/);
      assert.match(TASK_WORKER_PROTOCOL, /NEVER write a static `write_article` for shopping requests/i);
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
