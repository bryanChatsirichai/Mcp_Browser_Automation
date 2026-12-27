// Refs: read_page and find give each element a ref such as ref_4, and later calls act on it by
// that ref. checkToolCall has already checked the tab and its URL.
// Design: docs/Status/How-it-works/read-page-refs.md.
//
//   readPage      the accessibility tree with a ref on each element (axtree.ts)
//   findInPage    the elements and sentences that match a few words, with refs (find.ts)
//   refPoint      the centre of the element a ref names, scrolled into view, for clicks
//   setFormValue  sets a select, checkbox, radio, date, time or range field by its ref
//   withRef       turns a ref back into the live element, or fails with STALE_REF

import type { Protocol } from "devtools-protocol/types/protocol.js";
import { sendCdpCommand } from "../../cdp/cdp.js";
import { ToolError } from "../../shared/errors.js";
import type { CssPoint } from "../input/input.js";
import { printTree } from "./axtree.js";
import type { TreeOptions } from "./axtree.js";
import { searchTree } from "./find.js";
import type { FindResult } from "./find.js";
import { SET_FORM_VALUE } from "./injected/form.js";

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
  {
    refId,
    filter = "all",
    depth = 15,
    maxChars = 50_000,
  }: Partial<TreeOptions> & { refId?: string },
): Promise<string> {
  const { nodes, root, refFor } = await openTree(tabId, refId);
  const tree = printTree(nodes, root, refFor, { filter, depth, maxChars });
  const { cssVisualViewport: view } = await sendCdpCommand(
    tabId,
    "Page.getLayoutMetrics",
  );
  return `${tree}\nViewport: ${view.clientWidth}x${view.clientHeight}`;
}

/**
 * The elements and sentences that match `query`, inside the element `refId` names or on the whole
 * page. Finding nothing is a normal result, with a note. Throws STALE_REF as readPage does.
 */
export async function findInPage(
  tabId: number,
  query: string,
  refId?: string,
): Promise<FindResult> {
  const { nodes, root, refFor } = await openTree(tabId, refId);
  const { status } = await chrome.tabs.get(tabId);
  return searchTree(nodes, root, query, refFor, status === "loading");
}

/**
 * The page's accessibility tree, where to start in it, and refFor, which gives an element the ref
 * it already has or the next new one. Throws STALE_REF when `refId` is not on the page.
 */
async function openTree(
  tabId: number,
  refId: string | undefined,
): Promise<{
  nodes: Protocol.Accessibility.AXNode[];
  root: Protocol.Accessibility.AXNode;
  refFor: (backendNodeId: number) => string;
}> {
  const { frameTree } = await sendCdpCommand(tabId, "Page.getFrameTree");
  let refs = refsByTab[tabId];
  if (refs?.loaderId !== frameTree.frame.loaderId) {
    refs = {
      loaderId: frameTree.frame.loaderId,
      backendNodeIdByRef: {},
      refByBackendNodeId: {},
    };
    refsByTab[tabId] = refs;
  }
  const { nodes } = await sendCdpCommand(tabId, "Accessibility.getFullAXTree");
  let root = nodes.find((node) => node.parentId === undefined);
  if (refId !== undefined) {
    const backendNodeId = refs.backendNodeIdByRef[refId];
    root =
      backendNodeId === undefined
        ? undefined
        : nodes.find((node) => node.backendDOMNodeId === backendNodeId);
    if (!root) {
      throw staleRef(refId);
    }
  }
  if (!root) {
    throw new ToolError(
      "CDP_ERROR",
      "Chrome returned no accessibility tree for the page.",
    );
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
  return { nodes, root, refFor };
}

/**
 * The centre of the element `ref` names, in CSS px, after scrolling it into view.
 * Throws STALE_REF when the element is gone and NOT_VISIBLE when it has no box on screen.
 */
export async function refPoint(tabId: number, ref: string): Promise<CssPoint> {
  return withRef(tabId, ref, async (objectId) => {
    const quad = await sendCdpCommand(tabId, "DOM.scrollIntoViewIfNeeded", {
      objectId,
    })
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
  });
}

/**
 * Sets the form field `ref` names to `value` and fires the events a user's change would, then
 * returns the field's value afterwards. Throws WRONG_ELEMENT, NO_OPTION or BAD_VALUE as
 * injected/form.ts reports them, and STALE_REF when the element is gone.
 */
export async function setFormValue(
  tabId: number,
  ref: string,
  value: unknown,
): Promise<unknown> {
  return withRef(tabId, ref, async (objectId) => {
    const { result, exceptionDetails } = await sendCdpCommand(
      tabId,
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: SET_FORM_VALUE,
        arguments: [{ value }],
        returnByValue: true,
      },
    );
    if (exceptionDetails) {
      throw new ToolError(
        "SCRIPT_ERROR",
        `Could not set ${ref}: ${exceptionDetails.text}`,
      );
    }
    // The page can tamper with what the script returns, so coerce the error fields to strings.
    const outcome = (result.value ?? {}) as Record<string, unknown>;
    if (outcome.error !== undefined) {
      throw new ToolError(
        String(outcome.error),
        `${ref} ${String(outcome.message)}`,
      );
    }
    return outcome.value;
  });
}

/**
 * Runs `use` with a handle on the live element `ref` names, and releases the handle after.
 * Throws STALE_REF when the ref is unknown, from before a navigation, or its element is gone.
 */
async function withRef<T>(
  tabId: number,
  ref: string,
  use: (objectId: string) => Promise<T>,
): Promise<T> {
  const refs = refsByTab[tabId];
  const backendNodeId = refs?.backendNodeIdByRef[ref];
  const { frameTree } = await sendCdpCommand(tabId, "Page.getFrameTree");
  if (
    backendNodeId === undefined ||
    refs.loaderId !== frameTree.frame.loaderId
  ) {
    throw staleRef(ref);
  }
  // Fails once the element has been garbage-collected.
  const { object } = await sendCdpCommand(tabId, "DOM.resolveNode", {
    backendNodeId,
  }).catch(() => {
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
    return await use(objectId);
  } finally {
    await sendCdpCommand(tabId, "Runtime.releaseObject", { objectId }).catch(
      () => undefined,
    );
  }
}

function staleRef(ref: string): ToolError {
  return new ToolError(
    "STALE_REF",
    `${ref} is not on the page; it changed or navigated. Get fresh refs with read_page.`,
  );
}
