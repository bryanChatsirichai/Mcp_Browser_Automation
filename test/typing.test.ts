// type_text and press_key through runTool, on a call that runs out of time. `chrome` is a stand-in
// that records the keys, and each key moves the clock on by KEY_MS, as a slow page would.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const KEY_MS = 1_000;
const noEvents = { addListener() {}, removeListener() {} };
const tab = { id: TAB, url: "https://example.com/", title: "Form" };

/** The keys the page received, in order. */
let keys: string[];

const realNow = Date.now;
let skippedMs = 0;
Date.now = () => realNow() + skippedMs;

async function sendCommand(
  _target: object,
  method: string,
  params: { type?: string; key?: string; text?: string },
) {
  switch (method) {
    case "Input.dispatchKeyEvent":
      if (params.type !== "keyUp") {
        keys.push(params.key!);
        skippedMs += KEY_MS;
      }
      return {};
    case "Input.insertText":
      keys.push(params.text!);
      skippedMs += KEY_MS;
      return {};
    // Auto-wait, after an action that finished.
    case "Page.getFrameTree":
      return { frameTree: { frame: { id: "main" } } };
    case "Page.createIsolatedWorld":
      return { executionContextId: 1 };
    case "Runtime.callFunctionOn":
      return { result: { value: { count: 0 } } };
    default:
      return {};
  }
}

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
      attach: async () => {},
      sendCommand,
    },
    tabs: {
      onUpdated: noEvents,
      onCreated: noEvents,
      get: async () => tab,
      query: async () => [tab],
    },
    tabGroups: { query: async () => [{ id: 7 }], get: async () => ({ id: 7 }) },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({}), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");

/** A computer action whose call has time for `keyCount` keys and the second kept for the reply. */
const computer = (args: object, keyCount = 1_000): Promise<object> =>
  runTool(
    "computer",
    { tabId: TAB, ...args },
    Date.now() + keyCount * KEY_MS + 1_000,
  );

/** The error a call fails with. */
async function failure(call: Promise<object>) {
  const error = await call.then(
    () => assert.fail("the call should have failed"),
    (thrown: unknown) => thrown,
  );
  return error as { code: string; message: string };
}

const TEXT =
  "The parcel came on Tuesday, but the delivery was late and the box was open.";

beforeEach(() => {
  keys = [];
});

test("type_text stops before its call runs out of time, without pressing submitKey", async () => {
  const { code } = await failure(
    computer({ action: "type_text", text: TEXT, submitKey: "Enter" }, 40),
  );
  assert.equal(code, "TIMEOUT");
  assert.equal(keys.join(""), TEXT.slice(0, 40));
});

test("type_text says how much it typed and the last words, so the agent can go on", async () => {
  const { message } = await failure(
    computer({ action: "type_text", text: TEXT, submitKey: "Enter" }, 40),
  );
  assert.ok(message.startsWith("Typed 40 of 75 characters"), message);
  assert.ok(message.includes(`ending with "${TEXT.slice(10, 40)}"`), message);
  assert.match(message, /submitKey was not pressed/);
});

test("typing the rest in a second call completes the text", async () => {
  await failure(
    computer({ action: "type_text", text: TEXT, submitKey: "Enter" }, 40),
  );
  const rest = TEXT.slice(40);
  await computer({ action: "type_text", text: rest, submitKey: "Enter" });
  assert.equal(keys.join(""), `${TEXT}Enter`);
});

test("text typed in full with no time left for submitKey is reported too", async () => {
  const { message } = await failure(
    computer({ action: "type_text", text: TEXT, submitKey: "Enter" }, 75),
  );
  assert.equal(keys.join(""), TEXT);
  assert.ok(message.startsWith("Typed 75 of 75 characters"), message);
  assert.match(message, /submitKey was not pressed/);
});

test("characters are counted as a person counts them, so an emoji is one", async () => {
  const { message } = await failure(
    computer({ action: "type_text", text: "😀".repeat(80) }, 35),
  );
  assert.ok(message.startsWith("Typed 35 of 80 characters"), message);
  assert.ok(message.includes(`ending with "${"😀".repeat(30)}"`), message);
  assert.doesNotMatch(message, /submitKey/);
});

test("a call with no time left types nothing", async () => {
  const { message } = await failure(
    computer({ action: "type_text", text: TEXT }, 0),
  );
  assert.deepEqual(keys, []);
  assert.ok(message.startsWith("Typed 0 of 75 characters"), message);
  assert.doesNotMatch(message, /ending with/);
});

test("press_key stops before its call runs out of time and says how far it got", async () => {
  const { code, message } = await failure(
    computer({ action: "press_key", keys: "Tab Tab Tab Enter" }, 3),
  );
  assert.equal(code, "TIMEOUT");
  assert.deepEqual(keys, ["Tab", "Tab", "Tab"]);
  assert.ok(message.startsWith("Pressed 3 of 4 keys"), message);
});
