// withAutoWait and handle_dialog with a stand-in for `chrome`. It copies the one behaviour they
// depend on here: a page that is paused by a dialog, or loading, does not reply.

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
      onCreated: noEvents,
      get: async () => ({ url: "https://example.com/" }),
      query: async () => [{ id: TAB, url: "https://example.com/" }],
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
