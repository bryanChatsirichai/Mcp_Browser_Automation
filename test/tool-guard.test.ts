// checkToolCall's tab guard, through runTool: a tool that acts on a tab must name one, even if a call
// gets past the relay's schemas. `chrome` is a stand-in that has no tabs and refuses to act.

import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS } from "../relay/mcp/tools.ts";

const noEvents = { addListener() {}, removeListener() {} };
const refuse = async () => {
  throw new Error("reached the browser");
};

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
      attach: refuse,
      sendCommand: refuse,
    },
    tabs: {
      onUpdated: noEvents,
      onCreated: noEvents,
      get: refuse,
      remove: refuse,
      update: refuse,
    },
    tabGroups: { query: async () => [] },
    storage: {
      local: { get: async () => ({ settings: { javascriptMode: "allow" } }) },
      session: { get: async () => ({}), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");

const WITHOUT_TAB = ["tabs_list", "tab_open", "navigate", "check_downloads"];
const refusal = { code: "BAD_ARGS", message: /needs tabId/ };
const call = (tool: string, args: object) =>
  runTool(tool, { url: "https://example.com/", ...args }, Date.now() + 30_000);

test("a tool that acts on a tab is refused without a tabId", async () => {
  const tools = TOOLS.filter(({ name }) => !WITHOUT_TAB.includes(name));
  assert.ok(tools.length > 0);
  for (const { name } of tools) {
    await assert.rejects(call(name, {}), refusal, name);
  }
});

test("a tabId that is not a number is refused, also where tabId is optional", async () => {
  for (const { name } of TOOLS) {
    await assert.rejects(call(name, { tabId: "12" }), refusal, name);
    await assert.rejects(call(name, { tabId: null }), refusal, name);
  }
});

test("tabs_list works without a tabId", async () => {
  assert.deepEqual(await call("tabs_list", {}), {
    availableTabs: [],
    tabGroupId: null,
  });
});
