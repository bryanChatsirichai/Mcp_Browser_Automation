// computer scroll_to, through runTool with a stand-in for `chrome`, and the function it runs on the
// element. Where the element ends up needs a real browser: docs/Status/How-it-works/mouse-keyboard.md.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const noEvents = { addListener() {}, removeListener() {} };
type Params = Record<string, any>;

let sent: Array<{ method: string; params: Params }> = [];
/** What the function reports: whether the element is shown. */
let shown = true;
let connected = true;

const REPLIES: Record<string, (params: Params) => unknown> = {
  "Page.getFrameTree": () => ({
    frameTree: {
      frame: { id: "main", loaderId: "L", url: "https://a.example/" },
    },
  }),
  "Accessibility.getFullAXTree": () => ({
    nodes: [
      { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] },
      {
        nodeId: "2",
        parentId: "1",
        role: { value: "heading" },
        name: { value: "Reviews" },
        backendDOMNodeId: 7,
        childIds: [],
      },
    ],
  }),
  "Page.createIsolatedWorld": () => ({ executionContextId: 1 }),
  "DOM.resolveNode": ({ executionContextId }) => ({
    object: { objectId: executionContextId ? "in our world" : "o" },
  }),
  "Runtime.evaluate": () => ({ result: { value: 1 } }),
  "Runtime.callFunctionOn": ({ functionDeclaration }) => ({
    result: {
      value: /isConnected/.test(functionDeclaration)
        ? connected
        : /scrollIntoView/.test(functionDeclaration)
          ? shown
          : { count: 0 },
    },
  }),
};

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
      attach: async () => {},
      sendCommand: async (_target: object, method: string, params: Params) => {
        sent.push({ method, params });
        return REPLIES[method]?.(params) ?? {};
      },
    },
    tabs: {
      onUpdated: noEvents,
      onCreated: noEvents,
      get: async () => ({ id: TAB, url: "https://a.example/" }),
      query: async () => [{ id: TAB, title: "A", url: "https://a.example/" }],
    },
    tabGroups: { query: async () => [{ id: 9 }] },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({}), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");
const { scrollToElement } =
  await import("../extension/dist/tools/page/injected/scroll.js");

const call = (tool: string, args: object) =>
  runTool(
    tool,
    { tabId: TAB, ...args },
    Date.now() + 60_000,
  ) as Promise<Params>;
const scrollTo = (args: object) =>
  call("computer", { action: "scroll_to", ...args });
const scrolls = () =>
  sent.filter(({ params }) =>
    /scrollIntoView/.test(params?.functionDeclaration ?? ""),
  );

async function refOfHeading(): Promise<string> {
  const { matches } = await call("find", { query: "reviews" });
  sent = [];
  return /ref_\d+/.exec(matches)![0];
}

beforeEach(() => {
  sent = [];
  shown = true;
  connected = true;
});

test("scroll_to scrolls to the element, and does not touch the mouse", async () => {
  const ref = await refOfHeading();
  assert.deepEqual(await scrollTo({ ref }), { tabId: TAB });
  assert.equal(scrolls().length, 1);
  // Where the page cannot replace scrollIntoView with its own.
  assert.equal(scrolls()[0].params.objectId, "in our world");
  assert.ok(!sent.some(({ method }) => method.startsWith("Input.")));
});

test("scroll_to without a ref, or with a coordinate instead, says that it needs a ref", async () => {
  for (const args of [{}, { coordinate: [10, 10] }]) {
    await assert.rejects(scrollTo(args), { code: "BAD_ARGS", message: /ref/ });
  }
  assert.equal(scrolls().length, 0);
});

test("scroll_to fails for an element that is hidden, gone or unknown", async () => {
  const ref = await refOfHeading();
  shown = false;
  await assert.rejects(scrollTo({ ref }), { code: "NOT_VISIBLE" });
  connected = false;
  await assert.rejects(scrollTo({ ref }), { code: "STALE_REF" });
  await assert.rejects(scrollTo({ ref: "ref_999" }), { code: "STALE_REF" });
});

/** Runs the function on an element of this size, in a window 1000 px wide and 800 px high. */
function scrolled(width: number, height: number, visible = true, top = 0) {
  const done: unknown[] = [];
  Object.assign(globalThis, {
    innerWidth: 1000,
    innerHeight: 800,
    scrollBy: (options: object) => done.push(options),
  });
  const result = scrollToElement.call({
    // Also false inside a closed <details>, where the element still has a size.
    checkVisibility: () => visible,
    // `top` is where it is once scrollIntoView has run.
    getBoundingClientRect: () => ({ width, height, top }),
    scrollIntoView: (options: object) => done.push(options),
  } as unknown as Element);
  return { result, done };
}

test("an element goes to the middle, away from fixed headers, without a slow scroll", () => {
  assert.deepEqual(scrolled(200, 30), {
    result: true,
    done: [{ block: "center", inline: "center", behavior: "instant" }],
  });
});

test("a tall one shows its beginning, below a fixed header", () => {
  // In the middle of this window, 700 px would begin at 50 px, where a header can cover it.
  for (const height of [700, 3000]) {
    const { done } = scrolled(1200, height);
    assert.deepEqual(done, [
      { block: "start", inline: "start", behavior: "instant" },
      { top: -160, behavior: "instant" },
    ]);
  }
});

test("a tall one at the end of the page is not pushed out of view", () => {
  // The page could not scroll further, so it begins at 240 px already.
  const { done } = scrolled(200, 560, true, 240);
  assert.deepEqual(done.at(-1), { top: 80, behavior: "instant" });
});

test("an element that is not shown is not scrolled to", () => {
  assert.deepEqual(scrolled(200, 30, false), { result: false, done: [] });
});
