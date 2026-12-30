// Working in a tab the user cannot see, through runTool with a stand-in for `chrome`. Chrome
// hardly draws such a tab: a menu is not in its place yet, and a screenshot can wait for ever.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const noEvents = { addListener() {}, removeListener() {} };
type Params = Record<string, any>;

let sent: Array<{ method: string; params: Params }> = [];
let sendEvent!: (source: object, method: string, params: object) => void;
/** Where the menu item is, and what the page does when the mouse moves. */
let item = { x: 600, y: 500 };
let onMouseMove = () => {};
let screenshotHangs = false;

const box = ({ x, y }: { x: number; y: number }) => [
  [x - 50, y - 10, x + 50, y - 10, x + 50, y + 10, x - 50, y + 10],
];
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
        role: { value: "link" },
        name: { value: "Download ZIP" },
        backendDOMNodeId: 7,
        childIds: [],
      },
    ],
  }),
  "Page.createIsolatedWorld": () => ({ executionContextId: 1 }),
  "DOM.resolveNode": () => ({ object: { objectId: "o" } }),
  "DOM.getContentQuads": () => ({ quads: box(item) }),
  "Runtime.callFunctionOn": ({ functionDeclaration }) => ({
    result: {
      value: /isConnected/.test(functionDeclaration) ? true : { count: 0 },
    },
  }),
  "Runtime.evaluate": () => ({ result: { value: 1 } }),
  "Page.getLayoutMetrics": () => ({
    cssVisualViewport: {
      clientWidth: 1000,
      clientHeight: 800,
      pageX: 0,
      pageY: 0,
    },
  }),
  "Input.dispatchMouseEvent": ({ type }) => {
    if (type === "mouseMoved") onMouseMove();
    return {};
  },
  "Page.captureScreenshot": () =>
    screenshotHangs ? new Promise(() => {}) : { data: "AAAA" },
};

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: {
        addListener: (listener: typeof sendEvent) => (sendEvent = listener),
      },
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

const call = (tool: string, args: object) =>
  runTool(
    tool,
    { tabId: TAB, ...args },
    Date.now() + 60_000,
  ) as Promise<Params>;
const count = (method: string) =>
  sent.filter((c) => c.method === method).length;
const pressed = () => {
  const press = sent.find(({ params }) => params?.type === "mousePressed");
  return press && { x: press.params.x, y: press.params.y };
};
/** Lets the promises that are ready run, while the clock stands still. */
const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise(setImmediate);
};

beforeEach(() => {
  sent = [];
  item = { x: 600, y: 500 };
  onMouseMove = () => {};
  screenshotHangs = false;
});
afterEach(() => mock.timers.reset());

async function refOfItem(): Promise<string> {
  const { matches } = await call("find", { query: "download zip" });
  return /ref_\d+/.exec(matches)![0];
}

// First, because the other tests leave the drawing on.
test("the tab is kept drawing from the first call until a while after the last", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  await call("find", { query: "zip" });
  await call("find", { query: "zip" });
  assert.equal(count("Page.startScreencast"), 1, "started once");
  assert.equal(count("Page.stopScreencast"), 0, "still on between calls");
  mock.timers.tick(60_000);
  await settle();
  assert.equal(count("Page.stopScreencast"), 1);
  await call("find", { query: "zip" });
  assert.equal(count("Page.startScreencast"), 2, "started again");
});

test("a click follows a menu item that moves when the mouse does", async () => {
  const ref = await refOfItem();
  onMouseMove = () => (item = { x: 300, y: 500 });
  await call("computer", { action: "left_click", ref });
  assert.deepEqual(pressed(), { x: 300, y: 500 });
});

test("a click on something that never stops moving is still made, within the limit", async () => {
  const ref = await refOfItem();
  onMouseMove = () => (item = { x: item.x + 5, y: 500 });
  const started = Date.now();
  await call("computer", { action: "left_click", ref });
  assert.ok(pressed());
  assert.ok(Date.now() - started < 4_000);
});

test("a click does not press when the item goes away as the mouse arrives", async () => {
  const ref = await refOfItem();
  onMouseMove = () => {
    REPLIES["DOM.getContentQuads"] = () => ({ quads: [] });
  };
  try {
    await assert.rejects(call("computer", { action: "left_click", ref }), {
      code: "NOT_VISIBLE",
    });
    assert.equal(pressed(), undefined);
  } finally {
    REPLIES["DOM.getContentQuads"] = () => ({ quads: box(item) });
  }
});

test("each picture is acknowledged, or Chrome stops drawing; one that is not wanted ends it", async () => {
  await call("find", { query: "zip" });
  sent = [];
  sendEvent({ tabId: TAB }, "Page.screencastFrame", {
    sessionId: 5,
    data: "x",
  });
  assert.deepEqual(sent, [
    { method: "Page.screencastFrameAck", params: { sessionId: 5 } },
  ]);
  sent = [];
  // As after Chrome restarted the worker: the pictures go on, but nobody will ever stop them.
  sendEvent({ tabId: 99 }, "Page.screencastFrame", { sessionId: 6, data: "x" });
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["Page.stopScreencast"],
  );
});

test("a screenshot that Chrome never delivers fails after 10 s instead of holding up the rest", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  screenshotHangs = true;
  const shot = call("computer", { action: "screenshot" });
  const failed = assert.rejects(shot, {
    code: "TIMEOUT",
    message: /read_page/,
  });
  await settle();
  mock.timers.tick(10_000);
  await failed;
});
