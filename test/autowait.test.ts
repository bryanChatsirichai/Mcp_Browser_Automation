// withAutoWait and handle_dialog with a stand-in for `chrome`. It copies the behaviour they depend
// on here: a page that is paused by a dialog, or loading, does not reply, and a new tab's opener is
// the tab in front, not the one that opened it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const TAB = 1;
/** The commands that need a reply from the page. */
const PAGE_REPLIES: Record<string, object> = {
  "Page.getFrameTree": { frameTree: { frame: { id: "main" } } },
  "Page.createIsolatedWorld": { executionContextId: 1 },
  "Runtime.callFunctionOn": { result: { value: { count: 0 } } },
};
const noEvents = { addListener() {}, removeListener() {} };
let sendEvent!: (tab: object, method: string, params: object) => void;
let updateTab!: (tabId: number, change: object) => void;
let createTab!: (tab: object) => void;
/** The tabs in the agent's group. */
const group = [{ id: TAB, title: "Shop", url: "https://example.com/" }];
/** Tabs in pop-up windows, outside the group. */
const popups = new Map<number, object>();
const POPUP_WINDOW = 50;
let unpause!: () => void;
const unpaused = new Promise<void>((resolve) => (unpause = resolve));
let requestDone = false;
let lastAnswer: { promptText?: string } | undefined;

/** The page sends a request the moment its dialog is answered, before it replies to anything. */
function answerDialog() {
  sendEvent({ tabId: TAB }, "Network.requestWillBeSent", {
    requestId: "delete",
    frameId: "main",
    type: "Fetch",
    request: { url: "https://example.com/delete", method: "POST" },
  });
  setTimeout(() => {
    requestDone = true;
    sendEvent({ tabId: TAB }, "Network.loadingFinished", {
      requestId: "delete",
    });
  }, 800);
  unpause();
}

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: {
        addListener: (listener: typeof sendEvent) => (sendEvent = listener),
      },
      attach: async () => {},
      sendCommand: async (_tab: object, method: string, params: object) => {
        if (method === "Page.handleJavaScriptDialog") {
          lastAnswer = params;
          answerDialog();
        } else if (method in PAGE_REPLIES) {
          await unpaused;
        }
        return PAGE_REPLIES[method] ?? {};
      },
    },
    tabs: {
      onUpdated: {
        ...noEvents,
        addListener: (listener: typeof updateTab) => (updateTab = listener),
      },
      onCreated: {
        ...noEvents,
        addListener: (listener: typeof createTab) => (createTab = listener),
      },
      get: async (id: number) =>
        popups.get(id) ?? { url: "https://example.com/", windowId: 1 },
      query: async () => group,
    },
    windows: {
      get: async (id: number) => ({
        type: id === POPUP_WINDOW ? "popup" : "normal",
      }),
    },
    tabGroups: { query: async () => [{ id: 1 }] },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({}), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { sendCdpCommand } = await import("../extension/dist/cdp/cdp.js");
const { withAutoWait } =
  await import("../extension/dist/tools/wait/autowait.js");
const { runTool } = await import("../extension/dist/tools/tools.js");

const hung = () => sleep(3_000, "hung", { ref: false });

// Runs first, while the page does not reply yet.
test("a loading page that does not reply cannot hold an action past its time limit", async () => {
  const deadline = Date.now() + 1_500; // auto-wait stops 1 s before it
  const call = withAutoWait(
    "computer",
    { action: "left_click", tabId: TAB },
    deadline,
    async () => {
      await sendCdpCommand(TAB, "Page.enable"); // attaches, as a click does
      updateTab(TAB, { status: "loading" });
      return {};
    },
  );
  const result = await Promise.race([call, hung()]);
  assert.notEqual(result, "hung");
  assert.equal((result as { pageBusy?: boolean }).pageBusy, true);
});

test("handle_dialog answers a paused page, then waits for the request the page sends at once", async () => {
  const call = withAutoWait(
    "handle_dialog",
    { tabId: TAB },
    Date.now() + 30_000,
    async () => {
      await sendCdpCommand(TAB, "Page.handleJavaScriptDialog", {
        accept: true,
      });
      return { accepted: true };
    },
  );
  assert.deepEqual(await Promise.race([call, hung()]), { accepted: true });
  assert.ok(requestDone, "returned before the request was answered");
});

test("a navigate still loading at its own limit is pageBusy, so a batch stops there", async () => {
  const navigate = withAutoWait(
    "navigate",
    { tabId: TAB },
    Date.now() + 30_000,
    async () => ({ stillLoading: true }),
  );
  assert.deepEqual(await navigate, { stillLoading: true, pageBusy: true });
  // file_upload waiting for the user has not changed the page.
  const upload = withAutoWait(
    "file_upload",
    { tabId: TAB },
    Date.now() + 30_000,
    async () => ({ status: "waiting" }),
  );
  assert.deepEqual(await upload, { status: "waiting" });
});

test("handle_dialog sends a prompt's pre-filled text unless the model gives its own, even empty", async () => {
  const answerPrompt = async (args: object) => {
    sendEvent({ tabId: TAB }, "Page.javascriptDialogOpening", {
      type: "prompt",
      message: "Rename file:",
      defaultPrompt: "report.pdf",
    });
    const call = { tabId: TAB, accept: true, ...args };
    await runTool("handle_dialog", call, Date.now() + 30_000);
    return lastAnswer?.promptText;
  };
  assert.equal(await answerPrompt({}), "report.pdf");
  assert.equal(await answerPrompt({ promptText: "" }), "");
});

test("newTabs lists the group's new tabs, even when Chrome names another tab as their opener", async () => {
  const call = withAutoWait(
    "computer",
    { action: "left_click", tabId: TAB },
    Date.now() + 30_000,
    async () => {
      const opened = { id: 2, title: "Help", url: "https://example.com/help" };
      group.push(opened);
      createTab({ ...opened, openerTabId: 99 });
      // One of the user's own, outside the group.
      createTab({ id: 3, openerTabId: TAB });
      return {};
    },
  );
  assert.deepEqual(await call, {
    newTabs: [{ tabId: 2, title: "Help", url: "https://example.com/help" }],
  });
});

/** Chrome's event when the acting tab's page opens a window or a tab. */
const pageOpens = (url: string) =>
  sendEvent({ tabId: TAB }, "Page.windowOpen", { url });
const openPopup = (id: number, url: string) => {
  const tab = { id, url, windowId: POPUP_WINDOW };
  popups.set(id, tab);
  createTab(tab);
};
const LOGIN = "https://accounts.google.com/signin?client_id=abc";
const POPUP_NOTE =
  "A pop-up window opened (accounts.google.com). It is outside the tab group, so you cannot see or " +
  "use it. If the task needs it, such as a login or payment, ask the user to complete it, then look " +
  "at this page again.";

test("a pop-up window the page opens is reported in the note, by site only", async () => {
  const call = withAutoWait(
    "computer",
    { action: "left_click", tabId: TAB },
    Date.now() + 30_000,
    async () => {
      // Opened blank and sent on afterwards, as login buttons often do.
      pageOpens("about:blank");
      openPopup(4, LOGIN);
      return {};
    },
  );
  assert.deepEqual(await call, { note: POPUP_NOTE });
});

test("a pop-up's note is added to the note of a page that is still busy", async () => {
  const call = withAutoWait(
    "computer",
    { action: "left_click", tabId: TAB },
    Date.now() + 1_500, // auto-wait stops 1 s before it
    async () => {
      updateTab(TAB, { status: "loading" });
      pageOpens(LOGIN);
      openPopup(5, LOGIN);
      return {};
    },
  );
  const { note } = (await call) as { note: string };
  assert.match(note, /^The page was still loading/);
  assert.ok(note.endsWith(` ${POPUP_NOTE}`), note);
});

test("a pop-up the user opens while the page opens a tab is not mentioned", async () => {
  const call = withAutoWait(
    "computer",
    { action: "left_click", tabId: TAB },
    Date.now() + 30_000,
    async () => {
      const opened = {
        id: 6,
        title: "Terms",
        url: "https://example.com/terms",
      };
      pageOpens(opened.url);
      group.push(opened);
      createTab(opened);
      openPopup(7, "https://bank.example/login");
      return {};
    },
  );
  assert.deepEqual(await call, {
    newTabs: [{ tabId: 6, title: "Terms", url: "https://example.com/terms" }],
  });
});
