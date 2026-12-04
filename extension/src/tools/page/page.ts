// Reading a page's content through CDP. checkToolCall has already checked the tab and its URL.
//
// Used by tools.ts:
//   getPageText      the page's readable text, MAX_TEXT characters at a time
//   readPage         the accessibility tree with a ref on each element (axtree.ts)
//   refPoint         the centre of the element a ref names, scrolled into view
//   setFormValue     sets a select, checkbox, radio, date, time or range field by its ref
//   captureViewport  a JPEG of the visible part of the page, in the frame (frame.ts)
//   runJavaScript    runs the model's code in the page, like the DevTools console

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
export async function getPageText(
  tabId: number,
  offset = 0,
): Promise<PageText> {
  const { result, exceptionDetails } = await sendCdpCommand(
    tabId,
    "Runtime.evaluate",
    {
      expression: PAGE_TEXT_SCRIPT,
      returnByValue: true,
    },
  );
  if (exceptionDetails) {
    throw new ToolError(
      "SCRIPT_ERROR",
      `Could not read the page text: ${exceptionDetails.text}`,
    );
  }
  // The page can tamper with what the script returns, so coerce every field to a string.
  const page = (result.value ?? {}) as Record<string, unknown>;
  const text = String(page.text ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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
  {
    refId,
    filter = "all",
    depth = 15,
    maxChars = 50_000,
  }: Partial<TreeOptions> & { refId?: string },
): Promise<string> {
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
  const tree = printTree(nodes, root, refFor, { filter, depth, maxChars });
  const { cssVisualViewport: view } = await sendCdpCommand(
    tabId,
    "Page.getLayoutMetrics",
  );
  return `${tree}\nViewport: ${view.clientWidth}x${view.clientHeight}`;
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

// Runs inside the page with `this` as the field. Returns { value } (the field's value afterwards)
// or { error, message }, where message follows the ref in the tool error.
const SET_FORM_VALUE = `function (value) {
  const el = this;
  const type = el.tagName === "SELECT" ? "select" : el.tagName === "INPUT" ? el.type : "";
  const formats = { date: "YYYY-MM-DD", time: "HH:MM", "datetime-local": "YYYY-MM-DDTHH:MM",
    month: "YYYY-MM", week: "YYYY-Www", range: "a number from " + (el.min || 0) + " to " + (el.max || 100) + " in steps of " + (el.step || 1) };
  if (type !== "select" && type !== "checkbox" && type !== "radio" && !(type in formats)) {
    const what = el.tagName.toLowerCase() + (el.type ? ' type="' + el.type + '"' : "");
    return { error: "WRONG_ELEMENT", message: "is a <" + what + ">, not a select, checkbox, radio, date, time or " +
      "range input. Use computer type_text for text boxes and computer left_click for other controls." };
  }
  if (el.disabled || el.readOnly) {
    return { error: "WRONG_ELEMENT", message: "is disabled or read-only, so its value cannot be changed." };
  }
  if (type === "checkbox" || type === "radio") {
    if (typeof value !== "boolean") {
      return { error: "BAD_VALUE", message: "is a " + type + ": value must be true or false." };
    }
    if (type === "radio" && !value) {
      return { error: "BAD_VALUE", message: "is a radio button, which cannot be unticked: set another one in its group to true." };
    }
    // click() fires click, input and change as a user's click does; React listens to click on these.
    if (el.checked !== value) el.click();
    // A page handler can cancel the click, which leaves the box as it was.
    if (el.checked !== value) {
      return { error: "WRONG_ELEMENT", message: "did not change: the page blocked the click. Try computer left_click on it." };
    }
    return { value: el.checked };
  }
  if (type === "select") {
    const wanted = Array.isArray(value) ? value.map(String) : [String(value)];
    if (wanted.length !== 1 && !el.multiple) {
      return { error: "BAD_VALUE", message: "is a single-choice select: give one option, not an array." };
    }
    const options = [...el.options].filter((o) => !o.disabled);
    const picked = [];
    for (const want of wanted) {
      const option = options.find((o) => o.value === want) || options.find((o) => o.text.trim() === want);
      if (!option) {
        const list = options.map((o) => JSON.stringify(o.value) + (o.value === o.text.trim() ? "" : " (" + o.text.trim() + ")"));
        return { error: "NO_OPTION", message: "has no option " + JSON.stringify(want) + ". Its options: " + list.join(", ") + "." };
      }
      picked.push(option);
    }
    for (const option of el.options) option.selected = picked.includes(option);
  } else {
    // Frameworks such as React wrap the element's own value setter to track changes, so an
    // input event after it is ignored. The prototype's setter goes around that wrapper.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const before = el.value;
    setValue.call(el, String(value));
    // The browser empties or rounds a value that does not fit the field, without an error.
    // A range also rewrites numbers ("5.0" becomes "5"), so compare those as numbers.
    // An empty value is refused first: Number("") is 0, which could equal the default.
    const kept = type === "range"
      ? String(value).trim() !== "" && Number(el.value) === Number(value)
      : el.value === String(value);
    if (!kept) {
      setValue.call(el, before);
      return { error: "BAD_VALUE", message: "is a " + type + " input and does not accept " + JSON.stringify(String(value)) +
        ". Give " + formats[type] + "." };
    }
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { value: el.multiple ? [...el.selectedOptions].map((o) => o.value) : el.value };
}`;

/**
 * Sets the form field `ref` names to `value` and fires the events a user's change would, then
 * returns the field's value afterwards. Throws WRONG_ELEMENT, NO_OPTION or BAD_VALUE as
 * SET_FORM_VALUE reports them, and STALE_REF when the element is gone.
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

/** devicePixelRatio is the screen's scale times the zoom level (25% to 500% in Chrome). */
const MIN_DEVICE_PIXEL_RATIO = 0.25;
const MAX_DEVICE_PIXEL_RATIO = 10;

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
export async function captureViewport(
  tabId: number,
  scale = 1,
): Promise<Screenshot> {
  // The visible area in CSS px, and where the page is scrolled to.
  const { cssVisualViewport: view } = await sendCdpCommand(
    tabId,
    "Page.getLayoutMetrics",
  );
  const { result } = await sendCdpCommand(tabId, "Runtime.evaluate", {
    expression: "devicePixelRatio",
    returnByValue: true,
  });
  // The page can overwrite window.devicePixelRatio, and a tiny value would make Chrome render a
  // huge image (the clip scale divides by it). Clamped to what real screens and zoom levels give.
  const devicePixelRatio = Math.min(
    Math.max(Number(result.value) || 1, MIN_DEVICE_PIXEL_RATIO),
    MAX_DEVICE_PIXEL_RATIO,
  );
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

/**
 * Longest the model's code is allowed to run. Under the 120 s limit on every call (calls.ts),
 * so the model gets this tool's own timeout message.
 */
const JS_TIME_LIMIT_MS = 45_000;
/**
 * Characters of result text; longer results are cut, to keep the model's context small.
 * No offset input, unlike get_page_text: the cut note tells the model to run its code again
 * with .slice(), so it can read the rest.
 */
const MAX_JS_OUTPUT = 25_000;

/**
 * Runs `code` in the page like the DevTools console: top-level await works and the last
 * expression's value is returned, as text. Throws JS_ERROR when the code throws, TIMEOUT after 45 s.
 */
export async function runJavaScript(
  tabId: number,
  code: string,
): Promise<string> {
  let { result, exceptionDetails } = await evaluate(tabId, code, true);
  // Top-level `return` is a syntax error; run it again inside an async function.
  if (
    exceptionDetails &&
    errorText(exceptionDetails).includes("Illegal return")
  ) {
    ({ result, exceptionDetails } = await evaluate(
      tabId,
      `(async () => {\n${code}\n})()`,
      false,
    ));
  }
  if (exceptionDetails) {
    // The message plus two stack frames.
    throw new ToolError(
      "JS_ERROR",
      errorText(exceptionDetails).split("\n").slice(0, 3).join("\n"),
    );
  }
  const text =
    result.type === "string"
      ? String(result.value)
      : result.value !== undefined
        ? JSON.stringify(result.value)
        : (result.unserializableValue ?? result.description ?? result.type);
  // Too long: send the first part, plus a note telling the model how to read the rest.
  return text.length > MAX_JS_OUTPUT
    ? `${text.slice(0, MAX_JS_OUTPUT)}\n[TRUNCATED: ${text.length - MAX_JS_OUTPUT} more characters. ` +
        `To read on, run the code again with .slice(${MAX_JS_OUTPUT}) on the result.]`
    : text;
}

async function evaluate(tabId: number, expression: string, replMode: boolean) {
  const run = sendCdpCommand(tabId, "Runtime.evaluate", {
    expression,
    replMode,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
    // Stops a busy loop such as while (true) {}; the race below covers a promise that never settles.
    timeout: JS_TIME_LIMIT_MS,
  });
  run.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeLimit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ToolError(
            "TIMEOUT",
            `The code ran longer than ${JS_TIME_LIMIT_MS / 1000} s. It may still be running in the page: check its effects before ` +
              "running more. For long jobs, start them without await and poll a window variable.",
          ),
        ),
      JS_TIME_LIMIT_MS,
    );
  });
  try {
    return await Promise.race([run, timeLimit]);
  } finally {
    clearTimeout(timer);
  }
}

function errorText(details: {
  text: string;
  exception?: { description?: string; value?: unknown };
}): string {
  // A thrown non-Error, such as throw "oops", has no description, only a value.
  return (
    details.exception?.description ??
    String(details.exception?.value ?? details.text)
  );
}
