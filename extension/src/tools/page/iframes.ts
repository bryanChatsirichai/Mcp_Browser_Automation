// The documents of a tab: the page itself and the iframes inside it.
// Design: docs/Status/How-it-works/iframes.md.
//
//   listFrames    every document of the tab, the page first
//   seenIframes   the iframes a user can see, with why one may not be read
//   checkFrame    throws BLOCKED when the site policy refuses an iframe or one around it
//   readTree      the page's accessibility tree with each readable iframe's tree inside it
//   toPagePoint   a point in an iframe as a point on the page, for the mouse
//   checkPoint    throws BLOCKED when a point is in an iframe the site policy refuses
//
// Chrome runs most iframes from other sites, and sandboxed ones, in a process of their own. Such an
// iframe has its own CDP session: commands about it must go there, and its points start at its own
// corner. The iframes inside it share that session or have yet another.

import type { Protocol } from "devtools-protocol/types/protocol.js";
import { listIframeSessions, sendCdpCommand } from "../../cdp/cdp.js";
import type { CdpTarget } from "../../cdp/cdp.js";
import { checkUrl } from "../../policy/policy.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import type { CssPoint } from "../input/input.js";
import { callIn } from "../wait/world.js";
import { isIframe } from "./axtree.js";
import type { IframeInfo } from "./axtree.js";

type AXNode = Protocol.Accessibility.AXNode;

export const STILL_LOADING = "still loading, try again";

/** How many iframes deep to read (browser-use: 5 too), so that a page cannot nest them endlessly. */
const MAX_LEVEL = 5;
/** An iframe thinner or lower than this is a tracker, not something a user sees (browser-use: 10). */
const MIN_EDGE_PX = 10;
/** An iframe that does not say what it shows within this time is left out as still loading. */
const LIST_LIMIT_MS = 250;

/** One document. Not to be confused with input/frame.ts, the pixel space of screenshots. */
export interface PageFrame {
  id: string;
  url: string;
  /** Changes when the document is replaced, by a reload or a navigation. */
  loaderId: string;
  /** The session its commands go to; the same value for all documents of a session. */
  target: CdpTarget;
  /** The document that holds the iframe; undefined for the page itself. */
  parent?: PageFrame;
  /** 0 for the page itself. */
  level: number;
}

export interface PageTree {
  /** The nodes of every document that was read. */
  nodes: AXNode[];
  /** The page's own root. */
  root: AXNode;
  iframes: Map<AXNode, IframeInfo>;
  /** The document a node belongs to. */
  frameOf: Map<AXNode, PageFrame>;
  /** A sentence on the embedded pages that have no line in the tree, or "". */
  missed: string;
}

/** `complete` is false when an iframe did not say what it shows, as while it loads. */
export async function listFrames(
  tabId: number,
): Promise<{ frames: PageFrame[]; complete: boolean }> {
  const frames = new Map<string, PageFrame>();
  const add = (tree: Protocol.Page.FrameTree, target: CdpTarget): void => {
    const { id, url, loaderId, parentId } = tree.frame;
    const parent = frames.get(parentId ?? "");
    const level = parent ? parent.level + 1 : 0;
    frames.set(id, { id, url, loaderId, target, parent, level });
    tree.childFrames?.forEach((child) => add(child, target));
  };
  add((await sendCdpCommand(tabId, "Page.getFrameTree")).frameTree, tabId);
  const targets = await listIframeSessions(tabId);
  const replies = await Promise.all(
    targets.map((target) =>
      Promise.race([
        sendCdpCommand(target, "Page.getFrameTree"),
        sleep(LIST_LIMIT_MS),
      ]).catch(() => undefined),
    ),
  );
  let complete = true;
  replies.forEach((reply, index) => {
    // Without its parent, which did not reply, nothing is known of where it is.
    if (reply && frames.has(reply.frameTree.frame.parentId ?? "")) {
      add(reply.frameTree, targets[index]);
    } else {
      complete = false;
    }
  });
  return { frames: [...frames.values()], complete };
}

/** An iframe a user can see. */
export interface SeenIframe {
  frame: PageFrame;
  /** The backendNodeId of its element, in the session around it. */
  ownerId?: number;
  site: string;
  /** Why it may not be read; undefined when it may. */
  unread?: string;
}

/** The iframes a user can see, each after the one it is in; none from inside one left unread. */
export async function seenIframes(
  frames: PageFrame[],
  policy: SitePolicy,
): Promise<SeenIframe[]> {
  const seen: SeenIframe[] = [];
  const readable = new Set([frames[0]]);
  for (const frame of frames.slice(1)) {
    if (!readable.has(frame.parent!)) {
      continue;
    }
    const { ownerId, visible } = await holderOf(frame);
    if (!visible) {
      continue;
    }
    const unread = reasonNotToRead(frame, policy);
    if (!unread) {
      readable.add(frame);
    }
    seen.push({ frame, ownerId, site: siteOf(frame), unread });
  }
  return seen;
}

/**
 * Throws BLOCKED when the policy refuses the iframe's URL or that of one around it. The page's own
 * URL is left to checkToolCall, which checks it before every call.
 */
export function checkFrame(frame: PageFrame, policy: SitePolicy): void {
  if (frame.parent) {
    checkFrame(frame.parent, policy);
    checkUrl(contentUrl(frame), policy);
  }
}

/**
 * The page's accessibility tree with the trees of its iframes in place. An iframe that cannot be
 * read never fails the whole: its line says why instead.
 */
export async function readTree(frames: PageFrame[]): Promise<PageTree> {
  const nodes: AXNode[] = [];
  const iframes = new Map<AXNode, IframeInfo>();
  const frameOf = new Map<AXNode, PageFrame>();
  const policy = await loadSettings();
  let tooSmall = 0;
  const unlisted: string[] = [];

  const addFrame = async (frame: PageFrame): Promise<AXNode> => {
    const { nodes: own } = await sendCdpCommand(
      frame.target,
      "Accessibility.getFullAXTree",
      ...(frame.parent ? [{ frameId: frame.id }] : []),
    );
    const root = own.find((node) => node.parentId === undefined);
    if (!root) {
      throw new ToolError(
        "CDP_ERROR",
        "Chrome returned no accessibility tree for the page.",
      );
    }
    for (const node of own) {
      if (frame.parent) {
        // Node ids may repeat between documents, and these lists are looked up as one.
        node.nodeId = `${frame.id}:${node.nodeId}`;
        node.childIds = node.childIds?.map((id) => `${frame.id}:${id}`);
      }
      nodes.push(node);
      frameOf.set(node, frame);
    }

    const holders = new Map(
      own
        .filter((node) => !node.ignored && isIframe(node))
        .map((node) => [node.backendDOMNodeId, node]),
    );
    for (const child of frames.filter(({ parent }) => parent === frame)) {
      const { ownerId, visible } = await holderOf(child);
      const holder = holders.get(ownerId);
      holders.delete(ownerId);
      const site = siteOf(child);
      if (!holder) {
        // <object> and <embed>, or an iframe hidden from screen readers.
        if (visible) {
          unlisted.push(site);
        }
        continue;
      }
      if (!visible) {
        tooSmall++;
        // Gives it no line.
        holder.ignored = true;
        continue;
      }
      const unread = reasonNotToRead(child, policy);
      if (unread) {
        iframes.set(holder, { site, unread });
        continue;
      }
      try {
        iframes.set(holder, { site, content: await addFrame(child) });
      } catch {
        iframes.set(holder, { site, unread: STILL_LOADING });
      }
    }
    for (const holder of holders.values()) {
      iframes.set(holder, { site: "", unread: STILL_LOADING });
    }
    return root;
  };

  const root = await addFrame(frames[0]);
  return {
    nodes,
    root,
    iframes,
    frameOf,
    missed: missedNote(tooSmall, unlisted),
  };
}

/** The id of the element that holds the iframe, and whether a user could see it. */
async function holderOf(
  frame: PageFrame,
): Promise<{ ownerId?: number; visible: boolean }> {
  const { target } = frame.parent!;
  let ownerId: number | undefined;
  try {
    ({ backendNodeId: ownerId } = await sendCdpCommand(
      target,
      "DOM.getFrameOwner",
      { frameId: frame.id },
    ));
    const { model } = await sendCdpCommand(target, "DOM.getBoxModel", {
      backendNodeId: ownerId,
    });
    const visible = model.width >= MIN_EDGE_PX && model.height >= MIN_EDGE_PX;
    return { ownerId, visible };
  } catch {
    // Removed meanwhile, or without a box, as with display: none.
    return { ownerId, visible: false };
  }
}

function reasonNotToRead(
  frame: PageFrame,
  policy: SitePolicy,
): string | undefined {
  if (frame.url.startsWith("chrome-error:")) {
    return "it did not load";
  }
  if (isBlocked(frame, policy)) {
    return "blocked by the site policy, do not use";
  }
  return frame.level > MAX_LEVEL ? "nested too deep" : undefined;
}

function isBlocked(frame: PageFrame, policy: SitePolicy): boolean {
  try {
    checkFrame(frame, policy);
    return false;
  } catch {
    return true;
  }
}

/** The URL of the site that wrote the iframe's content: often not in the iframe's own URL. */
function contentUrl({ url, parent }: PageFrame): string {
  if (parent && /^($|about:(srcdoc|blank)\b|data:|blob:null)/.test(url)) {
    return contentUrl(parent);
  }
  return url.replace(/^blob:/, "");
}

/** The host the iframe's content comes from, or "" when it has none. */
function siteOf(frame: PageFrame): string {
  const url = new URL(contentUrl(frame));
  return url.protocol === "chrome-error:" ? "" : url.host;
}

/** The document at the top of a document's session: the page, or an iframe with its own. */
function topOf(frame: PageFrame): PageFrame {
  const { parent, target } = frame;
  return parent && parent.target === target ? topOf(parent) : frame;
}

/** Where a session's top iframe is in the session around it: its corner, and one of its px right and down. */
async function placeOf(
  top: PageFrame,
): Promise<{ corner: CssPoint; right: CssPoint; down: CssPoint }> {
  const outer = top.parent!.target;
  const { backendNodeId } = await sendCdpCommand(outer, "DOM.getFrameOwner", {
    frameId: top.id,
  });
  // The content box: DOM.getContentQuads would count the iframe's border and padding too.
  const { model } = await sendCdpCommand(outer, "DOM.getBoxModel", {
    backendNodeId,
  });
  const [x1, y1, x2, y2, , , x4, y4] = model.content;
  // Not Page.getLayoutMetrics: it leaves out the scrollbars.
  const [width, height] = (await callIn(
    top.target,
    top.id,
    "function () { return [innerWidth, innerHeight]; }",
  )) as [number, number];
  // The size of a px differs from 1 when the page scales the iframe.
  return {
    corner: { x: x1, y: y1 },
    right: { x: (x2 - x1) / width, y: (y2 - y1) / width },
    down: { x: (x4 - x1) / height, y: (y4 - y1) / height },
  };
}

/** A point in the frame's session as a point on the page, where mouse events take it. */
export async function toPagePoint(
  frame: PageFrame,
  { x, y }: CssPoint,
): Promise<CssPoint> {
  const top = topOf(frame);
  if (!top.parent) {
    return { x, y };
  }
  const { corner, right, down } = await placeOf(top);
  return toPagePoint(top.parent, {
    x: corner.x + x * right.x + y * down.x,
    y: corner.y + x * right.y + y * down.y,
  });
}

/**
 * Throws BLOCKED when what is at a point on the page belongs to an iframe the site policy refuses.
 * An iframe that has only just appeared may not be known yet.
 */
export async function checkPoint(
  tabId: number,
  point: CssPoint,
): Promise<void> {
  const { frames } = await listFrames(tabId);
  const policy = await loadSettings();
  if (!frames.some((frame) => isBlocked(frame, policy))) {
    return;
  }

  const checkIn = async (top: PageFrame, { x, y }: CssPoint): Promise<void> => {
    const { cssLayoutViewport: view } = await sendCdpCommand(
      top.target,
      "Page.getLayoutMetrics",
    );
    const hit = await sendCdpCommand(top.target, "DOM.getNodeForLocation", {
      x: Math.round(x + view.pageX),
      y: Math.round(y + view.pageY),
    }).catch(() => undefined);
    if (!hit) {
      return;
    }
    // Chrome looks into the iframes of the session, and stops at the element of any other.
    const { node } = await sendCdpCommand(top.target, "DOM.describeNode", {
      backendNodeId: hit.backendNodeId,
    });
    const inner = frames.find(({ id }) => id === node.frameId);
    const frame = inner ?? frames.find(({ id }) => id === hit.frameId);
    if (frame) {
      checkFrame(frame, policy);
    }
    if (inner && inner.target !== top.target) {
      const { corner, right, down } = await placeOf(inner);
      const [dx, dy] = [x - corner.x, y - corner.y];
      const area = right.x * down.y - right.y * down.x;
      await checkIn(inner, {
        x: (dx * down.y - dy * down.x) / area,
        y: (dy * right.x - dx * right.y) / area,
      });
    }
  };
  await checkIn(frames[0], point);
}

function missedNote(tooSmall: number, unlisted: string[]): string {
  const parts = [];
  if (tooSmall > 0) {
    parts.push(`${tooSmall} too small to see`);
  }
  if (unlisted.length > 0) {
    const sites = [...new Set(unlisted)].join(", ");
    parts.push(`${unlisted.length} not in this list (${sites})`);
  }
  return parts.length > 0
    ? `Embedded pages not read: ${parts.join("; ")}.`
    : "";
}
