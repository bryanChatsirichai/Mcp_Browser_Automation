// navigate "back" and "forward", with a stand-in for `chrome` whose tab moves one step at each look.
// The entry ids are as Chrome gives them: a page that redirects by script gets an entry of its own.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const START = { id: 2, url: "https://a.example/now" };
const OLD = { id: 1, url: "https://a.example/old" };
const LANDING = { id: 3, url: "https://a.example/landing" };

interface Step {
  entry: { id: number; url: string };
  status: "loading" | "complete";
  /** Chrome does not answer while it swaps one page for the other. */
  swapping?: boolean;
}

/** What the tab shows at each look after it was told to move; the last one stays. */
let steps: Step[] = [];
let now: Step;
let moving = false;

const noEvents = { addListener() {}, removeListener() {} };

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
      attach: async () => {},
      sendCommand: async (_target: object, method: string) => {
        if (method === "Page.navigateToHistoryEntry") {
          moving = true;
        }
        if (method !== "Page.getNavigationHistory") {
          return {};
        }
        if (!moving) {
          return { currentIndex: 1, entries: [OLD, START] };
        }
        now = steps.shift() ?? now;
        if (now.swapping) {
          throw new Error("Not attached to an active page");
        }
        return { currentIndex: 0, entries: [now.entry] };
      },
    },
    tabs: {
      get: async () => ({ id: TAB, url: now.entry.url, status: now.status }),
    },
    storage: { local: { get: async () => ({}) } },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { goThroughHistory } =
  await import("../extension/dist/tools/tabs/tabs.js");

/** Goes back with a clock that runs by itself, so that a wait of 30 s takes no time. */
async function goBack() {
  const started = Date.now();
  let done = false;
  const result = goThroughHistory(TAB, "back").finally(() => (done = true));
  while (!done) {
    await new Promise(setImmediate);
    mock.timers.tick(50);
  }
  const { tab, stillLoading } = await result;
  return { url: tab.url, stillLoading, took: Date.now() - started };
}

beforeEach(() => {
  moving = false;
  now = { entry: START, status: "complete" };
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
});
afterEach(() => mock.timers.reset());

test("back to a page that redirects by script ends when the page it leads to has loaded", async () => {
  steps = [
    { entry: START, status: "complete" },
    { entry: OLD, status: "loading" },
    { entry: LANDING, status: "loading" },
    { entry: LANDING, status: "complete" },
  ];
  const { url, stillLoading, took } = await goBack();
  assert.deepEqual(
    { url, stillLoading },
    { url: LANDING.url, stillLoading: false },
  );
  assert.ok(took < 5_000, `took ${took} ms`);
});

test("back waits until the tab has left its page, and the next one has loaded", async () => {
  steps = [
    { entry: START, status: "complete" },
    { entry: START, status: "loading" },
    { entry: OLD, status: "loading" },
    { entry: OLD, status: "complete" },
  ];
  const { url, stillLoading } = await goBack();
  assert.deepEqual(
    { url, stillLoading },
    { url: OLD.url, stillLoading: false },
  );
});

test("back goes on waiting when Chrome does not answer while it swaps the pages", async () => {
  steps = [
    { entry: START, status: "complete", swapping: true },
    { entry: OLD, status: "complete" },
  ];
  const { url, stillLoading } = await goBack();
  assert.deepEqual(
    { url, stillLoading },
    { url: OLD.url, stillLoading: false },
  );
});

test("back to a page that never finishes loading says so after 30 s", async () => {
  steps = [{ entry: OLD, status: "loading" }];
  const { stillLoading, took } = await goBack();
  assert.equal(stillLoading, true);
  assert.ok(took >= 30_000, `took ${took} ms`);
});
