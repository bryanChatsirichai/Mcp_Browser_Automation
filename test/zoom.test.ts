// computer screenshot and zoom, through runTool with a stand-in for `chrome`: what Chrome is asked
// to capture, and what the model gets back.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const noEvents = { addListener() {}, removeListener() {} };
type Params = Record<string, any>;

let captures: Params[] = [];
let mouse: Params[] = [];
/** The browser zoom, set with Ctrl and + or -. The protocol lets Chrome leave it out. */
let browserZoom: number | undefined;
/** A 3136x1764 viewport, so 2 CSS px to a frame px, on a HiDPI screen and scrolled down. */
const REPLIES: Record<string, (params: Params) => unknown> = {
  "Page.getFrameTree": () => ({
    frameTree: {
      frame: { id: "main", loaderId: "L", url: "https://a.example/" },
    },
  }),
  "Runtime.evaluate": () => ({ result: { value: 2 * (browserZoom ?? 1) } }),
  "Page.getLayoutMetrics": () => ({
    cssVisualViewport: {
      clientWidth: 3136,
      clientHeight: 1764,
      pageX: 10,
      pageY: 5000,
      zoom: browserZoom,
    },
  }),
  "Input.dispatchMouseEvent": (params) => {
    mouse.push(params);
  },
  "Page.captureScreenshot": (params) => {
    captures.push(params);
    return { data: "AAAA" };
  },
};

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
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

const computer = (args: object) =>
  runTool(
    "computer",
    { tabId: TAB, ...args },
    Date.now() + 60_000,
  ) as Promise<Params>;

beforeEach(() => {
  captures = [];
  mouse = [];
  browserZoom = undefined;
});

test("zoom captures only the region, where the page is scrolled to, 4 times the frame's size", async () => {
  const { note, ...result } = await computer({
    action: "zoom",
    region: [400, 300, 700, 500],
  });
  assert.equal(captures.length, 1);
  assert.deepEqual(captures[0].clip, {
    x: 810,
    y: 5600,
    width: 600,
    height: 400,
    // 1200 px wide / 600 CSS px / a device pixel ratio of 2
    scale: 1,
  });
  assert.deepEqual(result, {
    tabId: TAB,
    image: { data: "AAAA", mimeType: "image/jpeg" },
    width: 1200,
    height: 800,
    enlarged: 4,
    frameWidth: 1568,
    frameHeight: 882,
  });
  assert.match(note, /1568x882/);
});

test("zoom's scale shrinks the image, not the region", async () => {
  const region = [400, 300, 700, 500];
  const result = await computer({ action: "zoom", region, scale: 0.5 });
  assert.equal(captures[0].clip.width, 600);
  assert.equal(captures[0].clip.scale, 0.5);
  assert.equal(result.width, 600);
  assert.equal(result.height, 400);
  assert.equal(result.enlarged, 2);
});

test("zoom without a region, or with one outside the frame, captures nothing", async () => {
  await assert.rejects(computer({ action: "zoom" }), {
    code: "BAD_ARGS",
    message: /region/,
  });
  await assert.rejects(
    computer({ action: "zoom", region: [1500, 0, 1600, 100] }),
    { code: "BAD_ARGS" },
  );
  assert.equal(captures.length, 0);
});

test("a screenshot still captures the whole viewport at the frame's size", async () => {
  const result = await computer({ action: "screenshot" });
  assert.deepEqual(captures[0].clip, {
    x: 10,
    y: 5000,
    width: 3136,
    height: 1764,
    scale: 0.25,
  });
  assert.deepEqual(result, {
    tabId: TAB,
    image: { data: "AAAA", mimeType: "image/jpeg" },
    width: 1568,
    height: 882,
    frameWidth: 1568,
    frameHeight: 882,
  });
});

// Chrome reads the clip in window px (CSS px x browser zoom), but a click in CSS px.
for (const zoom of [0.8, 1.5]) {
  const close = (actual: Params, expected: Params) => {
    for (const [key, value] of Object.entries(expected)) {
      assert.ok(
        Math.abs(actual[key] - value) < 1e-6,
        `${key}: ${actual[key]}, expected ${value}`,
      );
    }
  };

  test(`at a browser zoom of ${zoom * 100}%, a scrolled page is captured where it is, at the reported size`, async () => {
    browserZoom = zoom;
    const shot = await computer({ action: "screenshot" });
    const region = [400, 300, 700, 500];
    const zoomed = await computer({ action: "zoom", region });
    close(captures[0].clip, {
      x: 10 * zoom,
      y: 5000 * zoom,
      width: 3136 * zoom,
      height: 1764 * zoom,
    });
    close(captures[1].clip, {
      x: 810 * zoom,
      y: 5600 * zoom,
      width: 600 * zoom,
      height: 400 * zoom,
    });
    // Chrome makes the image clip px x clip scale x the screen's scale, here 2.
    [shot, zoomed].forEach(({ width, height }, i) => {
      const { clip } = captures[i];
      close(
        { width, height },
        {
          width: clip.width * clip.scale * 2,
          height: clip.height * clip.scale * 2,
        },
      );
    });
  });

  test(`at a browser zoom of ${zoom * 100}%, a click stays in CSS px`, async () => {
    browserZoom = zoom;
    await computer({ action: "left_click", coordinate: [400, 300] });
    assert.ok(mouse.some(({ type }) => type === "mousePressed"));
    for (const { x, y } of mouse) {
      assert.deepEqual([x, y], [800, 600]);
    }
  });
}
