// Refs: read_page and find give each element a ref such as ref_4, and later calls act on it by
// that ref. checkToolCall has already checked the tab and its URL.
// Design: docs/Status/How-it-works/read-page-refs.md.
//
//   readPage      the accessibility tree with a ref on each element (axtree.ts)
//   findInPage    the elements and sentences that match a few words, with refs (find.ts)
//   refPoint      the centre of the element a ref names, scrolled into view, for clicks
//   scrollToRef   brings the element a ref names into view, without the mouse
//   setFormValue  sets a select, checkbox, radio, date, time or range field by its ref
//   iframeOf      which iframe a ref's element is in
//   withRef       turns a ref back into the live element, or fails with STALE_REF
//
// All of them work inside iframes too, as far as iframes.ts can read those.

import { sendCdpCommand } from "../../cdp/cdp.js";
import { ToolError } from "../../shared/errors.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import { hover } from "../input/input.js";
import type { CssPoint } from "../input/input.js";
import { callOn } from "../wait/world.js";
import { printTree } from "./axtree.js";
import type { RefFor, TreeOptions } from "./axtree.js";
import { searchTree } from "./find.js";
import type { FindResult } from "./find.js";
import { checkFrame, listFrames, readTree, toPagePoint } from "./iframes.js";
import type { PageFrame, PageTree } from "./iframes.js";
import { SET_FORM_VALUE } from "./injected/form.js";
import { MOUSE_ARRIVED } from "./injected/mouse.js";
import { SCROLL_TO_ELEMENT } from "./injected/scroll.js";

/** How long to wait for the mouse to reach an element in an iframe before clicking anyway. */
const MOUSE_LIMIT_MS = 1_500;
const MOUSE_POLL_MS = 30;

/** The element a ref names, and the document it is in: the page or an iframe. */
interface RefTarget {
  backendNodeId: number;
  frameId: string;
  loaderId: string;
}

/**
 * The refs of the page a tab shows and its iframes, both ways. An element's backendNodeId stays the
 * same for its life, so it keeps its ref across reads. The key has the frame's id too: iframes with
 * their own session have ids of their own.
 */
interface TabRefs {
  /** The page's own document; a navigation gives a new one. */
  loaderId: string;
  targetByRef: Record<string, RefTarget>;
  refByElement: Record<string, string>;
}

/** Lost when Chrome stops the worker; a ref that is no longer known then fails with STALE_REF. */
const refsByTab: Record<number, TabRefs> = {};
/**
 * Shared by all tabs, and kept in session storage because Chrome may stop the worker: a number given
 * twice would let an old ref name another element. Only a reload of the extension or a restart of
 * the browser starts it again at 1.
 */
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
  const { nodes, root, iframes, missed, refFor } = await openTree(tabId, refId);
  const options = { filter, depth, maxChars };
  const tree = printTree(nodes, root, refFor, options, iframes);
  await saveRefNumber();
  const note = missed ? `\n[${missed}]` : "";
  const { cssVisualViewport: view } = await sendCdpCommand(
    tabId,
    "Page.getLayoutMetrics",
  );
  return `${tree}${note}\nViewport: ${view.clientWidth}x${view.clientHeight}`;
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
  const { nodes, root, iframes, missed, refFor } = await openTree(tabId, refId);
  const { status } = await chrome.tabs.get(tabId);
  const loading = status === "loading";
  const result = searchTree(nodes, root, query, refFor, loading, iframes);
  await saveRefNumber();
  const note = [result.note, missed].filter(Boolean).join(" ") || undefined;
  return { ...result, note };
}

/** The id of the iframe the element is in; undefined for one of the page itself or an unknown ref. */
export function iframeOf(tabId: number, ref: string): string | undefined {
  const refs = refsByTab[tabId];
  const target = refs?.targetByRef[ref];
  return target?.loaderId === refs?.loaderId ? undefined : target?.frameId;
}

/** The larger one: a call that a dialog interrupted can still be giving refs. */
async function loadRefNumber(): Promise<void> {
  const stored = await chrome.storage.session.get<{ nextRefNumber?: number }>(
    "nextRefNumber",
  );
  nextRefNumber = Math.max(nextRefNumber, stored.nextRefNumber ?? 1);
}

/** Call before new refs are returned: the worker may stop at any time after that. */
async function saveRefNumber(): Promise<void> {
  await chrome.storage.session.set({ nextRefNumber });
}

/**
 * The page's accessibility tree with its iframes, where to start in it, and refFor, which gives an
 * element the ref it already has or the next new one: call saveRefNumber after using it.
 * Throws STALE_REF when `refId` is not on the page, and BLOCKED when it is in an iframe the site
 * policy refuses.
 */
async function openTree(
  tabId: number,
  refId: string | undefined,
): Promise<PageTree & { refFor: RefFor }> {
  await loadRefNumber();
  const { frames } = await listFrames(tabId);
  const { loaderId } = frames[0];
  let refs = refsByTab[tabId];
  if (refs?.loaderId !== loaderId) {
    refs = { loaderId, targetByRef: {}, refByElement: {} };
    refsByTab[tabId] = refs;
  }
  const tree = await readTree(frames);
  if (refId !== undefined) {
    const target = await findTarget(tabId, refId, frames);
    const root = tree.nodes.find(
      (node) =>
        node.backendDOMNodeId === target.backendNodeId &&
        tree.frameOf.get(node) === target.frame,
    );
    if (!root) {
      throw staleRef(refId);
    }
    tree.root = root;
    // That note is about the whole page.
    tree.missed = "";
  }
  const refFor: RefFor = (backendNodeId, node) => {
    const { id: frameId, loaderId } = tree.frameOf.get(node)!;
    const element = `${frameId}:${backendNodeId}`;
    let ref = refs.refByElement[element];
    // An iframe that navigated while it was being read left a ref with its old document's id.
    if (!ref || refs.targetByRef[ref].loaderId !== loaderId) {
      ref = `ref_${nextRefNumber++}`;
      refs.refByElement[element] = ref;
      refs.targetByRef[ref] = { backendNodeId, frameId, loaderId };
    }
    return ref;
  };
  return { ...tree, refFor };
}

/**
 * The element `ref` names. Throws STALE_REF when the ref is unknown or its document is gone, which
 * for an iframe the page's own loaderId does not show. Throws BLOCKED when the iframe, or one
 * around it, is now on a site the policy refuses.
 */
async function findTarget(
  tabId: number,
  ref: string,
  frames: PageFrame[],
): Promise<{ backendNodeId: number; frame: PageFrame }> {
  const refs = refsByTab[tabId];
  const target = refs?.targetByRef[ref];
  const frame = frames.find(
    ({ id, loaderId }) =>
      id === target?.frameId && loaderId === target.loaderId,
  );
  if (!target || !frame || refs.loaderId !== frames[0].loaderId) {
    throw staleRef(ref);
  }
  if (frame.parent) {
    checkFrame(frame, await loadSettings());
  }
  return { backendNodeId: target.backendNodeId, frame };
}

/**
 * The centre of the element `ref` names, in CSS px, after scrolling it into view.
 * Throws STALE_REF when the element is gone and NOT_VISIBLE when it has no box on screen.
 */
export async function refPoint(tabId: number, ref: string): Promise<CssPoint> {
  return withRef(tabId, ref, async (objectId, frame, backendNodeId) => {
    const { target } = frame;
    const centre = async (): Promise<CssPoint> => {
      try {
        const { quads } = await sendCdpCommand(target, "DOM.getContentQuads", {
          objectId,
        });
        // Four corners, [x1, y1, ..., x4, y4]; their average is the centre.
        const [x1, y1, x2, y2, x3, y3, x4, y4] = quads[0];
        return await toPagePoint(frame, {
          x: (x1 + x2 + x3 + x4) / 4,
          y: (y1 + y2 + y3 + y4) / 4,
        });
      } catch {
        // The element, or an iframe around it, has no box.
        throw notVisible(ref);
      }
    };
    // Fails for an element without a box too, which centre() then reports.
    await sendCdpCommand(target, "DOM.scrollIntoViewIfNeeded", {
      objectId,
    }).catch(() => undefined);
    return target === tabId
      ? moveOnto(tabId, centre)
      : moveInto(tabId, frame, backendNodeId, centre);
  });
}

/**
 * Brings the element `ref` names into view; injected/scroll.ts says where it ends up.
 * Throws STALE_REF when the element is gone and NOT_VISIBLE when it is not shown.
 */
export async function scrollToRef(tabId: number, ref: string): Promise<void> {
  await withRef(tabId, ref, async (_, { target, id }, backendNodeId) => {
    if (!(await callOn(target, id, backendNodeId, SCROLL_TO_ELEMENT))) {
      throw notVisible(ref);
    }
  });
}

function notVisible(ref: string): ToolError {
  return new ToolError(
    "NOT_VISIBLE",
    `${ref} is on the page but not shown, for example inside a closed menu. Make it visible first.`,
  );
}

/**
 * Moves the mouse to `centre` until it is still there afterwards, and returns the point. A menu may
 * move to its place only when the mouse does, and a click where it was would press something else.
 * Gives up after MOUSE_LIMIT_MS, for an element that never stops moving.
 */
async function moveOnto(
  tabId: number,
  centre: () => Promise<CssPoint>,
): Promise<CssPoint> {
  const endBy = Date.now() + MOUSE_LIMIT_MS;
  let point = await centre();
  for (;;) {
    await hover(tabId, point);
    const now = await centre();
    const moved = Math.hypot(now.x - point.x, now.y - point.y) >= 1;
    if (!moved || Date.now() >= endBy) {
      return now;
    }
    point = now;
  }
}

/**
 * Moves the mouse to `centre` until the iframe has seen it there, and returns the point. Right
 * after a scroll Chrome still sends the mouse to where an iframe with its own session was before,
 * and a click would miss. Gives up after MOUSE_LIMIT_MS, as something may cover the element.
 */
async function moveInto(
  tabId: number,
  { target, id }: PageFrame,
  backendNodeId: number,
  centre: () => Promise<CssPoint>,
): Promise<CssPoint> {
  // In the extension's own world, where the page cannot see the listener.
  const arrived = () => callOn(target, id, backendNodeId, MOUSE_ARRIVED);
  const endBy = Date.now() + MOUSE_LIMIT_MS;
  await arrived(); // starts the watch
  for (;;) {
    const point = await centre();
    await hover(tabId, point);
    if ((await arrived()) || Date.now() >= endBy) {
      return point;
    }
    await sleep(MOUSE_POLL_MS);
  }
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
  return withRef(tabId, ref, async (objectId, { target }) => {
    const { result, exceptionDetails } = await sendCdpCommand(
      target,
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
 * Throws STALE_REF when the ref is unknown, from before a navigation, or its element is gone, and
 * BLOCKED when it is in an iframe the site policy refuses.
 */
async function withRef<T>(
  tabId: number,
  ref: string,
  use: (
    objectId: string,
    frame: PageFrame,
    backendNodeId: number,
  ) => Promise<T>,
): Promise<T> {
  const { frames } = await listFrames(tabId);
  const { backendNodeId, frame } = await findTarget(tabId, ref, frames);
  const { target } = frame;
  // Fails once the element has been garbage-collected.
  const { object } = await sendCdpCommand(target, "DOM.resolveNode", {
    backendNodeId,
  }).catch(() => {
    throw staleRef(ref);
  });
  const objectId = object.objectId!;
  try {
    // A removed element can stay in memory while the page still holds it.
    const { result } = await sendCdpCommand(target, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "function () { return this.isConnected; }",
      returnByValue: true,
    });
    if (result.value !== true) {
      throw staleRef(ref);
    }
    return await use(objectId, frame, backendNodeId);
  } finally {
    await sendCdpCommand(target, "Runtime.releaseObject", { objectId }).catch(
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
