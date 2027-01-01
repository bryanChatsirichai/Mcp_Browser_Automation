// computer left_click_drag, through runTool with a stand-in for `chrome`: the mouse events the page
// gets, and that the button never stays pressed.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const noEvents = { addListener() {}, removeListener() {} };
type Params = Record<string, any>;

let mouse: Params[] = [];
let sendEvent!: (source: object, method: string, params: object) => void;
/** What the page does at each mouse event. */
let onMouse: (params: Params) => void = () => {};

/** A 3136x1764 viewport, so 2 CSS px to a frame px. */
const REPLIES: Record<string, (params: Params) => unknown> = {
  "Page.getFrameTree": () => ({
    frameTree: {
      frame: { id: "main", loaderId: "L", url: "https://a.example/" },
    },
  }),
  "Page.getLayoutMetrics": () => ({
    cssVisualViewport: {
      clientWidth: 3136,
      clientHeight: 1764,
      pageX: 0,
      pageY: 0,
    },
  }),
  "Input.dispatchMouseEvent": (params) => {
    mouse.push({ ...params, at: Date.now() });
    onMouse(params);
  },
};

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: {
        addListener: (listener: typeof sendEvent) => (sendEvent = listener),
      },
      attach: async () => {},
      sendCommand: async (_target: object, method: string, params: Params) =>
        REPLIES[method]?.(params) ?? {},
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

const drag = (args: object) =>
  runTool(
    "computer",
    { tabId: TAB, action: "left_click_drag", ...args },
    Date.now() + 60_000,
  ) as Promise<Params>;
const FROM_TO = { startCoordinate: [100, 50], coordinate: [300, 250] };
const last = () => mouse.at(-1)!;

beforeEach(() => {
  mouse = [];
  onMouse = () => {};
});

test("a drag presses at the start, moves in steps with the button held, and lets go at the end", async () => {
  assert.deepEqual(await drag(FROM_TO), { tabId: TAB });

  const [arrive, press, ...moves] = mouse;
  const release = moves.pop()!;
  const ends = [arrive, press, moves.at(-1)!, release];
  assert.deepEqual(
    ends.map(({ type, x, y }) => [type, x, y]),
    [
      ["mouseMoved", 200, 100],
      ["mousePressed", 200, 100],
      ["mouseMoved", 600, 500],
      ["mouseReleased", 600, 500],
    ],
  );
  assert.ok(moves.length >= 5, "one jump is ignored by many pages");
  for (const { type, button, buttons } of moves) {
    // Without buttons, Chrome does not treat the move as a drag.
    assert.deepEqual([type, button, buttons], ["mouseMoved", "left", 1]);
  }
  assert.equal(release.buttons, 0);
});

test("the button is held before the first move, and there is time between the moves", async () => {
  await drag(FROM_TO);
  const [, press, ...moves] = mouse;
  // Timers may fire a millisecond early.
  assert.ok(moves[0].at - press.at >= 295);
  for (let i = 1; i < moves.length; i++) {
    assert.ok(moves[i].at - moves[i - 1].at >= 10);
  }
});

test("the button is released when a move fails", async () => {
  onMouse = ({ type, buttons }) => {
    if (type === "mouseMoved" && buttons === 1) throw new Error("gone");
  };
  await assert.rejects(drag(FROM_TO), /gone/);
  assert.equal(last().type, "mouseReleased");
});

test("a dialog that opens halfway ends the drag there, with the button released", async () => {
  onMouse = ({ type, buttons }) => {
    if (type === "mouseMoved" && buttons === 1) {
      sendEvent({ tabId: TAB }, "Page.javascriptDialogOpening", {
        type: "alert",
        message: "Stop",
      });
    }
  };
  const result = await drag(FROM_TO);
  assert.equal(result.dialog.message, "Stop");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(
    mouse.map(({ type }) => type),
    ["mouseMoved", "mousePressed", "mouseMoved", "mouseReleased"],
  );
  assert.notDeepEqual([last().x, last().y], [600, 500]);
  sendEvent({ tabId: TAB }, "Page.javascriptDialogClosed", {});
});

test("a drag without both points, or with one outside the frame, presses nothing", async () => {
  const { startCoordinate, coordinate } = FROM_TO;
  for (const args of [
    { coordinate },
    { startCoordinate },
    { startCoordinate, ref: "ref_1" },
    { startCoordinate, coordinate: [1600, 10] },
    { startCoordinate: [-1, 10], coordinate },
  ]) {
    await assert.rejects(
      drag(args),
      { code: "BAD_ARGS" },
      JSON.stringify(args),
    );
  }
  assert.deepEqual(mouse, []);
});
