/**
 * Frame discovery and coordinate translation for same-origin and cross-origin
 * (OOPIF) iframes.
 *
 * Same-origin frames share the root tab's CDP sessionId; `DOM.getContentQuads`
 * on their nodes already returns top-viewport coordinates, though their
 * `Accessibility.getFullAXTree` must still be queried per `frameId`.
 *
 * Cross-origin (OOPIF) frames run in separate renderer processes with their own
 * CDP sessionId and 0,0-relative coordinates; every box and quad from an OOPIF
 * must be offset by where its owning `<iframe>` sits in the ancestor chain.
 */
import type { AttachedFrame, CdpClient, FrameInfo, Point } from "./types.ts";

interface CdpFrameTreeNode {
  frame: {
    id: string;
    parentId?: string;
    url: string;
    securityOrigin?: string;
  };
  childFrames?: CdpFrameTreeNode[];
}

/**
 * Discover the root frame, all same-origin child frames, and any attached OOPIF
 * child frame sessions, computing each frame's viewport (`at`) and document
 * (`offset`) coordinates plus internal scroll offset.
 */
export async function collectFrames(
  cdp: CdpClient,
  rootSessionId: string,
  pageScroll: Point = { x: 0, y: 0 },
  attached: AttachedFrame[] = [],
): Promise<FrameInfo[]> {
  const root: FrameInfo = {
    sessionId: rootSessionId,
    frameId: "",
    url: "",
    isRoot: true,
    isCrossOrigin: false,
    ownerSessionId: rootSessionId,
    at: { x: 0, y: 0 },
    offset: { x: 0, y: 0 },
    scroll: { x: 0, y: 0 },
  };
  const frames: FrameInfo[] = [root];

  let frameTree: CdpFrameTreeNode | undefined;
  try {
    const res = await cdp.send<{ frameTree?: CdpFrameTreeNode }>(
      "Page.getFrameTree",
      {},
      rootSessionId,
    );
    frameTree = res.frameTree;
  } catch {
    return frames;
  }

  if (frameTree) {
    root.frameId = frameTree.frame.id;
    root.url = frameTree.frame.url;
  }

  const sameOriginNodes: CdpFrameTreeNode[] = [];
  const walkTree = (node: CdpFrameTreeNode): void => {
    for (const child of node.childFrames ?? []) {
      sameOriginNodes.push(child);
      walkTree(child);
    }
  };
  if (frameTree) walkTree(frameTree);

  const byFrameId = new Map<string, FrameInfo>();
  if (root.frameId) byFrameId.set(root.frameId, root);

  const attachedByFrameId = new Map<string, AttachedFrame>();
  for (const a of attached) {
    attachedByFrameId.set(a.frameId, a);
  }

  for (const node of sameOriginNodes) {
    const oopif = attachedByFrameId.get(node.frame.id);
    const frame: FrameInfo = {
      sessionId: oopif ? oopif.sessionId : rootSessionId,
      frameId: node.frame.id,
      url: oopif?.url || node.frame.url,
      isRoot: false,
      isCrossOrigin: Boolean(oopif && oopif.sessionId !== rootSessionId),
      ownerSessionId: oopif ? oopif.parentSessionId : rootSessionId,
      at: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      scroll: { x: 0, y: 0 },
    };
    frames.push(frame);
    byFrameId.set(frame.frameId, frame);
  }

  // Cross-origin OOPIF targets may not appear in the parent's Page.getFrameTree.
  for (const a of attached) {
    if (byFrameId.has(a.frameId)) continue;
    const frame: FrameInfo = {
      sessionId: a.sessionId,
      frameId: a.frameId,
      url: a.url,
      isRoot: false,
      isCrossOrigin: a.sessionId !== rootSessionId,
      ownerSessionId: a.parentSessionId || rootSessionId,
      at: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      scroll: { x: 0, y: 0 },
    };
    frames.push(frame);
    byFrameId.set(frame.frameId, frame);
  }

  // Locate each non-root frame sequentially (parents precede children so parent.at is ready).
  for (const frame of frames) {
    if (frame.isRoot) continue;
    await locateFrame(cdp, frame, byFrameId, sameOriginNodes, attached, rootSessionId, pageScroll);
  }

  return frames;
}

async function locateFrame(
  cdp: CdpClient,
  frame: FrameInfo,
  byFrameId: Map<string, FrameInfo>,
  sameOriginNodes: CdpFrameTreeNode[],
  attached: AttachedFrame[],
  rootSessionId: string,
  pageScroll: Point,
): Promise<void> {
  const parentId = sameOriginNodes.find((n) => n.frame.id === frame.frameId)?.frame.parentId;
  const parentSessionId = frame.isCrossOrigin
    ? attached.find((a) => a.sessionId === frame.sessionId)?.parentSessionId || rootSessionId
    : byFrameId.get(parentId ?? "")?.sessionId ?? rootSessionId;
  const parent = parentId
    ? byFrameId.get(parentId)
    : [...byFrameId.values()].find((f) => f.sessionId === parentSessionId);

  try {
    const owner = await cdp.send<{ backendNodeId?: number }>(
      "DOM.getFrameOwner",
      { frameId: frame.frameId },
      parentSessionId,
    );
    if (owner.backendNodeId === undefined) return;
    frame.ownerBackendNodeId = owner.backendNodeId;
    frame.ownerSessionId = parentSessionId;

    const { quads } = await cdp.send<{ quads?: number[][] }>(
      "DOM.getContentQuads",
      { backendNodeId: owner.backendNodeId },
      parentSessionId,
    );
    const q = quads?.[0];
    if (q && q.length >= 2) {
      const parentAtX = parent?.isCrossOrigin ? parent.at.x : 0;
      const parentAtY = parent?.isCrossOrigin ? parent.at.y : 0;
      frame.at = {
        x: q[0]! + parentAtX,
        y: q[1]! + parentAtY,
      };
      frame.offset = {
        x: frame.at.x + pageScroll.x,
        y: frame.at.y + pageScroll.y,
      };
    }

    if (frame.isCrossOrigin) {
      const evalRes = await cdp.send<{ result?: { value?: (number | string)[] } }>(
        "Runtime.evaluate",
        {
          expression: "[window.scrollX || 0, window.scrollY || 0, location.href || '']",
          returnByValue: true,
        },
        frame.sessionId,
      );
      const [sx, sy, href] = evalRes.result?.value ?? [0, 0, ""];
      frame.scroll = { x: Number(sx) || 0, y: Number(sy) || 0 };
      if (!frame.url && typeof href === "string") {
        frame.url = href;
      }
    }
  } catch {
    // Frame may have detached or navigated mid-capture.
  }
}

/**
 * Translate a point measured inside `frame`'s document coordinates (e.g., from
 * `DOMSnapshot.captureSnapshot`) into top-page document coordinates.
 */
export function toPageCoords(point: Point, frame: FrameInfo): Point {
  if (frame.isRoot) return point;
  return {
    x: point.x + frame.offset.x - frame.scroll.x,
    y: point.y + frame.offset.y - frame.scroll.y,
  };
}

/**
 * Translate a viewport-relative point measured in `frame`'s CDP session (e.g.,
 * from `DOM.getContentQuads`) into top-page viewport coordinates.
 *
 * Same-origin frames already report top-viewport quads, so only cross-origin
 * OOPIF sessions need `frame.at` added.
 */
export function toViewportCoords(point: Point, frame: FrameInfo | undefined): Point {
  if (!frame || !frame.isCrossOrigin) return point;
  return {
    x: point.x + frame.at.x,
    y: point.y + frame.at.y,
  };
}
