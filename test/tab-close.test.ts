// tab_close, through runTool. `chrome` is a small stand-in for the tab strip that copies what Chrome
// 159 does: a group whose last tab closes together with its window stays as a saved group on the
// bookmarks bar, and a tab whose page asks before leaving stays open until that is answered.

import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const GROUP = 7;
const WINDOW = 1;

interface FakeTab {
  id: number;
  windowId: number;
  groupId: number;
}

let tabs: FakeTab[] = [];
let savedGroups = 0;
/** Set for a page that asks before leaving: remove() then waits for it. */
let leavePage: Promise<void> | undefined;

const noEvents = { addListener() {}, removeListener() {} };

Object.assign(globalThis, {
  chrome: {
    debugger: { onDetach: noEvents, onEvent: noEvents },
    tabs: {
      onUpdated: noEvents,
      onCreated: noEvents,
      get: async (id: number) => tabs.find((tab) => tab.id === id),
      query: async (filter: Partial<FakeTab>) =>
        tabs.filter((tab) =>
          Object.entries(filter).every(
            ([key, value]) => tab[key as keyof FakeTab] === value,
          ),
        ),
      create: async ({ windowId }: { windowId: number }) => {
        const tab = { id: 100 + tabs.length, windowId, groupId: -1 };
        tabs.push(tab);
        return tab;
      },
      remove: async (id: number) => {
        const closing = tabs.find((tab) => tab.id === id)!;
        if (closing.groupId === GROUP) {
          await leavePage;
        }
        tabs = tabs.filter((tab) => tab !== closing);
        const windowClosed = !tabs.some(
          (tab) => tab.windowId === closing.windowId,
        );
        if (windowClosed && closing.groupId === GROUP) {
          savedGroups++;
        }
      },
    },
    tabGroups: {
      get: async () => ({ id: GROUP }),
      query: async () => [{ id: GROUP }],
    },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({ groupId: GROUP }), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");

const close = (tabId: number) =>
  runTool("tab_close", { tabId }, Date.now() + 30_000);
const agentTab = (id: number) => ({ id, windowId: WINDOW, groupId: GROUP });

beforeEach(() => {
  tabs = [];
  savedGroups = 0;
  leavePage = undefined;
});

test("closing the agent's last tab leaves no saved group and no other tab", async () => {
  tabs = [agentTab(1)];
  await close(1);
  assert.equal(savedGroups, 0);
  assert.deepEqual(tabs, []);
});

test("closing one of several tabs closes only that one", async () => {
  tabs = [agentTab(1), agentTab(2)];
  await close(1);
  assert.deepEqual(tabs, [agentTab(2)]);
});

test("a tab that stays open, as its page asks before leaving, stays in the group with no extra tab", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  tabs = [agentTab(1)];
  leavePage = new Promise(() => {});
  void close(1);
  for (let i = 0; i < 5; i++) {
    await new Promise(setImmediate);
    mock.timers.tick(1_000);
  }
  await new Promise(setImmediate);
  assert.deepEqual(tabs, [agentTab(1)]);
});
