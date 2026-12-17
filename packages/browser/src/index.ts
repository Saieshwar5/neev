/**
 * @neev/browser — Shared Raw-CDP Real Chromium Browser Seam.
 *
 * Milestone 1 establishes the engine-agnostic `BrowserDevice` contract aligned
 * with `ocean-v1`'s `packages/browser/` so Milestone 3 drops in the full CDP
 * driver, viewport auto-diff snapshots, cubic-Bézier hands, and Browser Control
 * with zero changes to `neevd`'s NodeTransport interface.
 */

export interface BrowserTabSummary {
  id: string;
  url: string;
  title: string;
  driver: "agent" | "user";
  private: boolean;
}

export interface BrowserDevice {
  readonly engine: "chromium" | "electron";
  status(): { running: boolean; tabs: BrowserTabSummary[] };
  closeAll(): Promise<void>;
}

export function createStubBrowserDevice(): BrowserDevice {
  return {
    engine: "chromium",
    status: () => ({ running: false, tabs: [] }),
    closeAll: async () => {},
  };
}
