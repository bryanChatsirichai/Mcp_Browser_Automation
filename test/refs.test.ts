// Refs across a restart of the service worker, with a stand-in for `chrome`: the worker's memory is
// lost, while chrome.storage.session stays.

import { test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const noEvents = { addListener() {}, removeListener() {} };
const session: Record<string, unknown> = {};
/** The name and Chrome's id of the page's only button. */
let button = { name: "Save", id: 7 };

const REPLIES: Record<string, () => object> = {
  "Page.getFrameTree": () => ({
    frameTree: {
      frame: { id: "main", loaderId: "L", url: "https://a.example/" },
    },
  }),
  "Page.getLayoutMetrics": () => ({
    cssVisualViewport: { clientWidth: 800, clientHeight: 600 },
  }),
  "Accessibility.getFullAXTree": () => ({
    nodes: [
      { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] },
      {
        nodeId: "2",
        parentId: "1",
        role: { value: "button" },
        name: { value: button.name },
        backendDOMNodeId: button.id,
        childIds: [],
      },
    ],
  }),
};

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
      attach: async () => {},
      sendCommand: async (_target: object, method: string) =>
        REPLIES[method]?.() ?? {},
    },
    tabs: { get: async () => ({ id: TAB, status: "complete" }) },
    storage: {
      local: { get: async () => ({}) },
      session: {
        get: async (key: string) => ({ [key]: session[key] }),
        set: async (items: object) => void Object.assign(session, items),
      },
    },
  },
});

/** A query makes Node load the file again, with its variables as at the start. */
const startWorker = (
  run: number,
): Promise<typeof import("../extension/dist/tools/page/refs.js")> =>
  import(`../extension/dist/tools/page/refs.js?run=${run}`);
const refIn = (text: string) => /ref_\d+/.exec(text)![0];

test("a ref from before a worker restart never names another element", async () => {
  const before = await startWorker(1);
  const save = refIn(await before.readPage(TAB, {}));

  button = { name: "Delete account", id: 8 };
  const after = await startWorker(2);
  const remove = refIn((await after.findInPage(TAB, "delete")).matches);
  assert.notEqual(remove, save);
  await assert.rejects(after.refPoint(TAB, save), { code: "STALE_REF" });

  // find saves the count too, not only read_page.
  button = { name: "Cancel", id: 9 };
  const later = await startWorker(3);
  const cancel = refIn(await later.readPage(TAB, {}));
  assert.ok(![save, remove].includes(cancel), cancel);
});
