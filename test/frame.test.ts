import { test } from "node:test";
import assert from "node:assert/strict";
import { frameOf, toCss, zoomOf } from "../extension/dist/tools/input/frame.js";
import type { Region } from "../extension/dist/shared/protocol.js";

test("frameOf: a viewport within the limit is not enlarged", () => {
  assert.deepEqual(frameOf(1280, 720), { ratio: 1, width: 1280, height: 720 });
});

test("frameOf: a wide viewport is limited by its width", () => {
  const frame = frameOf(1920, 1080);
  assert.equal(frame.width, 1568);
  assert.equal(frame.height, 882);
});

test("frameOf: a tall viewport is limited by its height", () => {
  const frame = frameOf(800, 3136);
  assert.equal(frame.width, 400);
  assert.equal(frame.height, 1568);
});

test("toCss: the frame's centre maps to the viewport's centre", () => {
  assert.deepEqual(toCss(frameOf(1920, 1080), 784, 441), { x: 960, y: 540 });
});

test("toCss: a point outside the frame throws BAD_ARGS", () => {
  assert.throws(() => toCss(frameOf(1920, 1080), 1568, 10), {
    code: "BAD_ARGS",
  });
});

test("zoomOf: a small region is enlarged 4 times, and its place is given in CSS px", () => {
  const zoom = zoomOf(frameOf(3136, 1764), [400, 300, 700, 500]);
  assert.deepEqual(zoom, {
    area: { x: 800, y: 600, width: 600, height: 400 },
    enlarged: 4,
  });
});

test("zoomOf: a larger region is enlarged less, so the image stays within both limits", () => {
  const frame = frameOf(1568, 1568);
  const regions: Region[] = [
    [0, 0, 784, 458],
    [0, 0, 1568, 100],
    [0, 0, 50, 1568],
    [0, 0, 600, 600],
    [0, 0, 1568, 1568],
  ];
  for (const [x0, y0, x1, y1] of regions) {
    const { enlarged } = zoomOf(frame, [x0, y0, x1, y1]);
    const width = Math.round((x1 - x0) * enlarged);
    const height = Math.round((y1 - y0) * enlarged);
    assert.ok(enlarged < 4);
    assert.ok(Math.max(width, height) <= 1568, `${width}x${height}`);
    // Image tokens as Anthropic counts them; more than 1,568 and an older model shrinks the image.
    const tokens = Math.ceil(width / 28) * Math.ceil(height / 28);
    assert.ok(tokens <= 1568, `${width}x${height}: ${tokens} tokens`);
  }
});

test("zoomOf: a region may end on the frame's edge", () => {
  const { area } = zoomOf(frameOf(1000, 800), [900, 700, 1000, 800]);
  assert.deepEqual(area, { x: 900, y: 700, width: 100, height: 100 });
});

test("zoomOf: a region past the frame, empty, or with its corners swapped throws BAD_ARGS", () => {
  const regions: Region[] = [
    [1500, 800, 1569, 882],
    [1500, 800, 1568, 883],
    [-1, 0, 100, 100],
    [0, -1, 100, 100],
    [100, 100, 100, 200],
    [100, 100, 200, 100],
    [200, 200, 100, 100],
  ];
  for (const region of regions) {
    assert.throws(() => zoomOf(frameOf(1920, 1080), region), {
      code: "BAD_ARGS",
      message: /1568x882/,
    });
  }
});
