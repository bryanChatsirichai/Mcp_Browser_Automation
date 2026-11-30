// Reading a page's content through CDP. checkToolCall has already checked the tab and its URL.
//
// Used by tools.ts:
//   getPageText      the page's readable text, MAX_TEXT characters at a time
//   readPage         the accessibility tree with a ref on each element (axtree.ts)
//   refPoint         the centre of the element a ref names, scrolled into view
//   captureViewport  a JPEG of the visible part of the page, in the frame (frame.ts)

import { sendCdpCommand } from "../../cdp/cdp.js";
import { ToolError } from "../../shared/errors.js";
import type { ToolImage } from "../../shared/protocol.js";
import type { CssPoint } from "../input/input.js";
import { printTree } from "./axtree.js";
import type { TreeOptions } from "./axtree.js";
import { frameOf } from "../input/frame.js";

/** Characters per call. A longer page is read in parts with offset and nextOffset. */
const MAX_TEXT = 50_000;

// Runs inside the page. Prefers the main content over menus and footers.
const PAGE_TEXT_SCRIPT = `(() => {
  const root = document.querySelector("main, article, [role=main]") || document.body;
  return { url: location.href, title: document.title, text: root ? root.innerText : "" };
})()`;

export interface PageText {
  url: string;
  title: string;
  text: string;
  /** Where the next part starts; absent on the last part. */
  nextOffset?: number;
}

/**
 * Up to MAX_TEXT characters of the page's readable text, starting at `offset`, with runs of
 * blank lines collapsed. Each call reads the page again. Throws SCRIPT_ERROR if the script fails.
 */
export async function getPageText(tabId: number, offset = 0): Promise<PageText> {
  const { result, exceptionDetails } = await sendCdpCommand(tabId, "Runtime.evaluate", {
    expression: PAGE_TEXT_SCRIPT,
    returnByValue: true,
  });
  if (exceptionDetails) {
    throw new ToolError("SCRIPT_ERROR", `Could not read the page text: ${exceptionDetails.text}`);
  }
  // The page can tamper with what the script returns, so coerce every field to a string.
  const page = (result.value ?? {}) as Record<string, unknown>;
  const text = String(page.text ?? "").replace(/\n{3,}/g, "\n\n").trim();
  const end = offset + MAX_TEXT;
  return {
    url: String(page.url ?? ""),
    title: String(page.title ?? ""),
    text: text.slice(offset, end),
    nextOffset: end < text.length ? end : undefined,
  };
}

/**
 * The refs of one tab's document, both ways. Refs are keyed by backendNodeId, which stays the
 * same for an element's life, so an element keeps its ref across reads.
 */
interface TabRefs {
  /** The document the refs belong to; a navigation gives a new one. */
  loaderId: string;
  backendNodeIdByRef: Record<string, number>;
  refByBackendNodeId: Record<number, string>;
}

/** Lost when Chrome stops the worker; a ref that is no longer known then fails with STALE_REF. */
const refsByTab: Record<number, TabRefs> = {};
/** Shared by all tabs and never reset, so an old ref can never name an element of another page. */
let nextRefNumber = 1;

/**
 * The page's accessibility tree as text, from the element `refId` names or from the top, ending
 * with the viewport size. Throws STALE_REF when `refId` is not on the page.
 */
export async function readPage(
  tabId: number,
  { refId, filter = "all", depth = 15, maxChars = 50_000 }: Partial<TreeOptions> & { refId?: string },
): Promise<string> {
  const { frameTree } = await sendCdpCommand(tabId, "Page.getFrameTree");
  let refs = refsByTab[tabId];
  if (refs?.loaderId !== frameTree.frame.loaderId) {
    refs = { loaderId: frameTree.frame.loaderId, backendNodeIdByRef: {}, refByBackendNodeId: {} };
    refsByTab[tabId] = refs;
  }
  const { nodes } = await sendCdpCommand(tabId, "Accessibility.getFullAXTree");
  let root = nodes.find((node) => node.parentId === undefined);
  if (refId !== undefined) {
    const backendNodeId = refs.backendNodeIdByRef[refId];
    root = backendNodeId === undefined ? undefined : nodes.find((node) => node.backendDOMNodeId === backendNodeId);
    if (!root) {
      throw staleRef(refId);
    }
  }
  if (!root) {
    throw new ToolError("CDP_ERROR", "Chrome returned no accessibility tree for the page.");
  }
  const refFor = (backendNodeId: number): string => {
    let ref = refs.refByBackendNodeId[backendNodeId];
    if (!ref) {
      ref = `ref_${nextRefNumber++}`;
      refs.refByBackendNodeId[backendNodeId] = ref;
      refs.backendNodeIdByRef[ref] = backendNodeId;
    }
    return ref;
  };
  const tree = printTree(nodes, root, refFor, { filter, depth, maxChars });
  const { cssVisualViewport: view } = await sendCdpCommand(tabId, "Page.getLayoutMetrics");
  return `${tree}\nViewport: ${view.clientWidth}x${view.clientHeight}`;
}

/**
 * The centre of the element `ref` names, in CSS px, after scrolling it into view.
 * Throws STALE_REF when the element is gone and NOT_VISIBLE when it has no box on screen.
 */
export async function refPoint(tabId: number, ref: string): Promise<CssPoint> {
  const refs = refsByTab[tabId];
  const backendNodeId = refs?.backendNodeIdByRef[ref];
  const { frameTree } = await sendCdpCommand(tabId, "Page.getFrameTree");
  if (backendNodeId === undefined || refs.loaderId !== frameTree.frame.loaderId) {
    throw staleRef(ref);
  }
  // Fails once the element has been garbage-collected.
  const { object } = await sendCdpCommand(tabId, "DOM.resolveNode", { backendNodeId }).catch(() => {
    throw staleRef(ref);
  });
  const objectId = object.objectId!;
  try {
    // A removed element can stay in memory while the page still holds it.
    const { result } = await sendCdpCommand(tabId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "function () { return this.isConnected; }",
      returnByValue: true,
    });
    if (result.value !== true) {
      throw staleRef(ref);
    }
    const quad = await sendCdpCommand(tabId, "DOM.scrollIntoViewIfNeeded", { objectId })
      .then(() => sendCdpCommand(tabId, "DOM.getContentQuads", { objectId }))
      .then(({ quads }) => quads[0])
      .catch(() => undefined);
    if (!quad) {
      throw new ToolError(
        "NOT_VISIBLE",
        `${ref} is on the page but not shown, for example inside a closed menu. Make it visible first.`,
      );
    }
    // A quad is four corners, [x1, y1, ..., x4, y4]; their average is the centre.
    return {
      x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
      y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4,
    };
  } finally {
    await sendCdpCommand(tabId, "Runtime.releaseObject", { objectId }).catch(() => undefined);
  }
}

function staleRef(ref: string): ToolError {
  return new ToolError(
    "STALE_REF",
    `${ref} is not on the page; it changed or navigated. Get fresh refs with read_page.`,
  );
}

export interface Screenshot {
  /** Sent to the model as an image part, not as JSON text. */
  image: ToolImage;
  /** The image's size: the frame times `scale`. */
  width: number;
  height: number;
  /** The full frame, which coordinates are always given in, whatever the scale. */
  frameWidth: number;
  frameHeight: number;
}

/**
 * A JPEG of the visible part of the page (not the browser window or the screen), at the frame's
 * size times `scale`. Measured fresh each call: scrolling and resizing change it.
 */
export async function captureViewport(tabId: number, scale = 1): Promise<Screenshot> {
  // The visible area in CSS px, and where the page is scrolled to.
  const { cssVisualViewport: view } = await sendCdpCommand(tabId, "Page.getLayoutMetrics");
  const { result } = await sendCdpCommand(tabId, "Runtime.evaluate", {
    expression: "devicePixelRatio",
    returnByValue: true,
  });
  const devicePixelRatio = Number(result.value) || 1;
  // The size the model sees and clicks in: the visible area shrunk to fit MAX_FRAME_EDGE.
  const frame = frameOf(view.clientWidth, view.clientHeight);
  const { data } = await sendCdpCommand(tabId, "Page.captureScreenshot", {
    format: "jpeg",
    quality: 80,
    // Chrome makes the image CSS px x clip scale x devicePixelRatio (measured at a scale
    // factor of 2), so divide by devicePixelRatio or HiDPI screens get double-size images.
    clip: {
      x: view.pageX,
      y: view.pageY,
      width: view.clientWidth,
      height: view.clientHeight,
      scale: (frame.ratio * scale) / devicePixelRatio,
    },
  });
  return {
    image: { data, mimeType: "image/jpeg" },
    width: Math.round(frame.width * scale),
    height: Math.round(frame.height * scale),
    frameWidth: frame.width,
    frameHeight: frame.height,
  };
}
