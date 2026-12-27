// file_upload through runTool, with a stand-in for `chrome`. The scripts the extension sends run for
// real, in a bare VM context that plays the page's isolated world, on a stand-in upload box.
// It copies what Chrome does: with interception on, a click opens no file window but reports the box;
// a page that is not visible gets no file window either, only a cancel event; and on Windows a
// window behind another app comes forward when it is restored, not when it is focused.

import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const TAB = 1;
const WINDOW = 7;
const BUTTON = 5;
const OTHER_BUTTON = 6;
const BOX = 9;
const noEvents = { addListener() {}, removeListener() {} };

interface PickedFile {
  name: string;
  size: number;
}

/** An `<input type=file>`: its own listeners, and the files it holds. */
class UploadBox {
  files: PickedFile[] = [];
  listeners: Array<{ type: string; run: (event: object) => void }> = [];
  addEventListener(type: string, run: (event: object) => void) {
    this.listeners.push({ type, run });
  }
  showPicker() {
    if (screen === "visible" && !refusesFileWindows) {
      steps.push("file window");
    } else {
      setTimeout(() => this.fire("cancel"), 20);
    }
  }
  fire(type: string, isTrusted = true) {
    for (const listener of this.listeners) {
      if (listener.type === type) listener.run({ type, isTrusted });
    }
  }
  /** The user picks files; the page may then empty the box in its own handler. */
  pick(...files: PickedFile[]) {
    this.files = files;
    this.fire("change");
  }
}

/** What happened in the browser, in order. */
let steps: string[];
let box: UploadBox;
/** What Chrome reports when the click opens a file window; undefined when it opens none. */
let chooser: object | undefined;
let world: vm.Context;
/** Where the tab's window really is, whatever focus emulation tells the page. */
let screen: "visible" | "covered" | "stuck behind";
/** A company policy can turn file windows off. */
let refusesFileWindows: boolean;
let focusEmulation: boolean;
/** Resolves once no dialog pauses the page; until then nothing in the page replies. */
let unpaused: Promise<void>;
let answerDialog: () => void;
let windowState: string;
/** The page navigates during the next call into it, which ends that call. */
let navigatesDuringCall: boolean;
/** Handles on page elements not released yet; each keeps its element in memory. */
let handles: Set<string>;
let sendEvent!: (tab: object, method: string, params: object) => void;
let updateTab!: (tabId: number, change: object) => void;

function newPage() {
  world = vm.createContext({
    performance: { now: () => Date.now() },
    document: {
      get visibilityState() {
        return focusEmulation || screen === "visible" ? "visible" : "hidden";
      },
    },
  });
}

function callInPage({
  functionDeclaration: source,
  objectId,
  arguments: args = [],
}: {
  functionDeclaration: string;
  objectId?: string;
  arguments?: Array<{ value: unknown }>;
}) {
  if (/isConnected|mcpMouse/.test(source)) return { result: { value: true } };
  if (source.includes("MutationObserver"))
    return { result: { value: { count: 0 } } }; // auto-wait's probe
  const self = objectId === `node-${BOX}` ? box : undefined;
  const value = vm.runInContext(`(${source})`, world).apply(
    self,
    args.map((arg) => arg.value),
  );
  // By value, as CDP returns it.
  return {
    result: {
      value: value === undefined ? value : JSON.parse(JSON.stringify(value)),
    },
  };
}

const button = (id: number, name: string) => ({
  nodeId: String(id),
  parentId: "root",
  backendDOMNodeId: id,
  ignored: false,
  role: { value: "button" },
  name: { value: name },
  childIds: [],
});

const COMMANDS: Record<string, (params: any) => object> = {
  "Page.getFrameTree": () => ({
    frameTree: { frame: { id: "main", loaderId: "first" } },
  }),
  "Page.createIsolatedWorld": () => ({ executionContextId: 1 }),
  "Page.getLayoutMetrics": () => ({
    cssVisualViewport: { clientWidth: 800, clientHeight: 600 },
  }),
  "Accessibility.getFullAXTree": () => ({
    nodes: [
      {
        nodeId: "root",
        backendDOMNodeId: 1,
        ignored: false,
        role: { value: "RootWebArea" },
        name: { value: "Job form" },
        childIds: [String(BUTTON), String(OTHER_BUTTON)],
      },
      button(BUTTON, "Upload CV"),
      button(OTHER_BUTTON, "Upload photo"),
    ],
  }),
  "DOM.resolveNode": ({ backendNodeId }) => {
    const objectId = `node-${backendNodeId}`;
    handles.add(objectId);
    return { object: { objectId } };
  },
  "Runtime.releaseObject": ({ objectId }) => {
    handles.delete(objectId);
    return {};
  },
  "DOM.getContentQuads": () => ({ quads: [[0, 0, 10, 0, 10, 10, 0, 10]] }),
  "Runtime.callFunctionOn": callInPage,
  "Emulation.setFocusEmulationEnabled": ({ enabled }) => {
    focusEmulation = enabled;
    return {};
  },
  "Page.setInterceptFileChooserDialog": ({ enabled }) => {
    steps.push(enabled ? "hold back" : "let through");
    return {};
  },
  "Input.dispatchMouseEvent": ({ type }) => {
    if (type === "mouseReleased") {
      steps.push("click");
      if (chooser) {
        sendEvent({ tabId: TAB }, "Page.fileChooserOpened", chooser);
      }
    }
    return {};
  },
};

const tab = { id: TAB, windowId: WINDOW, url: "https://jobs.example/apply" };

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
          answerDialog();
        } else if (method.startsWith("Runtime.")) {
          await unpaused;
        }
        if (method === "Runtime.callFunctionOn" && navigatesDuringCall) {
          navigatesDuringCall = false;
          newPage();
          throw new Error("Execution context was destroyed.");
        }
        return COMMANDS[method]?.(params) ?? {};
      },
    },
    tabs: {
      onUpdated: {
        ...noEvents,
        addListener: (listener: typeof updateTab) => (updateTab = listener),
      },
      onCreated: noEvents,
      get: async () => tab,
      query: async () => [tab],
      update: async () => {
        steps.push("tab to front");
        return tab;
      },
    },
    windows: {
      get: async () => ({ id: WINDOW, state: windowState }),
      update: async (_id: number, { state }: { state?: string }) => {
        steps.push(state ? `window ${state}` : "window to front");
        if (state && state !== "minimized" && screen === "covered") {
          screen = "visible";
        }
        windowState = state ?? windowState;
      },
    },
    tabGroups: { query: async () => [{ id: 1 }] },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({}), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

/** Moves the clock until the promise settles, at most `ms`; returns how long that took. */
async function settle<T>(promise: Promise<T>, ms = 60_000) {
  const started = Date.now();
  let done = false;
  const watched = promise.finally(() => (done = true));
  watched.catch(() => undefined);
  await advance(ms, () => done);
  assert.ok(done, `not settled after ${ms} ms`);
  return { value: await watched, took: Date.now() - started };
}

async function advance(ms: number, stop = () => false) {
  for (let passed = 0; passed < ms && !stop(); passed += 50) {
    // Real, so that everything already due runs before the clock moves on.
    await new Promise((resolve) => setImmediate(resolve));
    if (stop()) return;
    mock.timers.tick(50);
  }
  await new Promise((resolve) => setImmediate(resolve));
}

type Upload = {
  status?: string;
  files?: PickedFile[];
  note?: string;
  ref?: string;
};
const upload = (ref: string) =>
  runTool(
    "file_upload",
    { tabId: TAB, ref },
    Date.now() + 120_000,
  ) as Promise<Upload>;

/** The refs of the two buttons, from read_page as the agent gets them. */
async function readRefs() {
  const { value } = await settle(
    runTool("read_page", { tabId: TAB }, Date.now() + 120_000),
  );
  const tree = (value as { tree: string }).tree;
  const refOf = (name: string) =>
    tree
      .split("\n")
      .find((line) => line.includes(name))!
      .match(/ref_\d+/)![0];
  return { cv: refOf("Upload CV"), photo: refOf("Upload photo") };
}

const cvFile = { name: "cv.pdf", size: 1200 };
let refs: Awaited<ReturnType<typeof readRefs>>;

beforeEach(async () => {
  steps = [];
  screen = "visible";
  refusesFileWindows = false;
  unpaused = Promise.resolve();
  windowState = "maximized";
  navigatesDuringCall = false;
  handles = new Set();
  box = new UploadBox();
  chooser = { frameId: "main", mode: "selectSingle", backendNodeId: BOX };
  newPage();
  refs = await readRefs();
});

test("the user picks a file: the tab comes forward only once a file window is certain", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  assert.deepEqual(steps, [
    "hold back",
    "click",
    "let through",
    "tab to front",
    "window to front",
    "file window",
  ]);
  box.pick(cvFile);
  const { value, took } = await settle(call);
  assert.deepEqual(value, { tabId: TAB, status: "chosen", files: [cvFile] });
  assert.ok(took < 1_000, "noticed at once");
  assert.equal(handles.size, 0, "every handle is released");
});

test("a window behind another app is restored to its own size, then the file window opens", async () => {
  screen = "covered";
  const call = upload(refs.cv);
  await advance(5_000);
  assert.deepEqual(steps.slice(3), [
    "tab to front",
    "window to front",
    "window minimized",
    "window maximized",
    "file window",
  ]);
  assert.ok(focusEmulation, "the page is told again that it is in front");
  box.pick(cvFile);
  assert.equal((await settle(call)).value.status, "chosen");
});

test("a window that was minimised comes back as a normal one", async () => {
  screen = "covered";
  windowState = "minimized";
  const call = upload(refs.cv);
  await advance(5_000);
  assert.ok(steps.includes("window normal"), steps.join());
  box.pick(cvFile);
  assert.equal((await settle(call)).value.status, "chosen");
});

test("a file window the browser refuses is not reported as the user's cancel", async () => {
  screen = "stuck behind";
  await assert.rejects(settle(upload(refs.cv)), {
    code: "NO_FILE_WINDOW",
    message: /in front/,
  });
  assert.ok(focusEmulation, "the page is told again that it is in front");

  screen = "visible";
  refusesFileWindows = true;
  await assert.rejects(settle(upload(refs.cv)), { code: "NO_FILE_WINDOW" });
});

test("the user cancels", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  box.fire("cancel");
  const { value } = await settle(call);
  assert.equal(value.status, "cancelled");
  assert.equal(value.files, undefined);
  assert.match(value.note!, /unless the user asks/);
});

test("a cancel says what the box still holds from before", async () => {
  box.files = [cvFile];
  const call = upload(refs.cv);
  await advance(3_000);
  box.fire("cancel");
  const { value } = await settle(call);
  assert.equal(value.status, "cancelled");
  assert.deepEqual(value.files, [cvFile]);
});

test("a click that opens no usable file window is refused, and nothing comes forward", async () => {
  const cases = [
    undefined, // an ordinary button
    { frameId: "main", mode: "selectSingle" }, // showOpenFilePicker: no upload box
    { frameId: "embedded", mode: "selectSingle", backendNodeId: BOX },
  ];
  for (chooser of cases) {
    steps = [];
    await assert.rejects(settle(upload(refs.cv)), { code: "NO_FILE_WINDOW" });
    assert.deepEqual(steps, ["hold back", "click", "let through"]);
  }
});

test("a slow user: two waits on one file window, and a late pick still counts", async () => {
  const first = await settle(upload(refs.cv));
  assert.equal(first.value.status, "waiting");
  assert.match(first.value.note!, /call file_upload again/i);
  assert.ok(
    first.took < 50_000,
    "well under the 60 s some clients allow a call",
  );

  const second = await settle(upload(refs.cv));
  assert.equal(second.value.status, "waiting");
  assert.match(second.value.note!, /tell the user/i);

  await advance(180_000);
  box.pick(cvFile);
  const done = await settle(upload(refs.cv));
  assert.deepEqual(done.value, {
    tabId: TAB,
    status: "chosen",
    files: [cvFile],
  });
  assert.ok(done.took < 1_000, "already picked, so nothing to wait for");
  assert.equal(steps.filter((step) => step === "file window").length, 1);
  assert.equal(steps.filter((step) => step === "click").length, 1);
});

test("a reported pick is over: the next call opens a new file window", async () => {
  for (const file of [cvFile, { name: "new.pdf", size: 5 }]) {
    const call = upload(refs.cv);
    await advance(3_000);
    box.pick(file);
    assert.deepEqual((await settle(call)).value.files, [file]);
  }
  assert.equal(steps.filter((step) => step === "file window").length, 2);
});

test("a call for another button first reports the window that is still open", async () => {
  await settle(upload(refs.cv));
  box.pick(cvFile);
  const { value } = await settle(upload(refs.photo));
  assert.equal(value.status, "chosen");
  assert.equal(value.ref, refs.cv);
  assert.match(value.note!, new RegExp(refs.photo));
});

test("every note of a result is kept, readable, and followed by auto-wait's", async () => {
  await settle(upload(refs.cv));
  box.files = Array.from({ length: 60 }, (_, i) => ({
    name: `${i}.jpg`,
    size: 1,
  }));
  box.fire("cancel");
  const call = upload(refs.photo);
  await advance(100); // the pick is read, and auto-wait has begun
  updateTab(TAB, { status: "loading" });
  const { note } = (await settle(call)).value;
  assert.match(note!, /^The user cancelled/);
  assert.doesNotMatch(note!, /picked 60/);
  assert.match(note!, /unless the user asks\. Only the first 50 of 60 files/);
  assert.match(note!, /listed\. This is the result of/);
  assert.match(note!, /again for it\. The page was still loading/);
});

test("a page that empties the box, or fakes its events, does not change the answer", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  box.fire("cancel", false);
  await advance(3_000);
  box.pick(cvFile);
  box.files = [];
  assert.deepEqual((await settle(call)).value.files, [cvFile]);
});

test("a page that answers the pick with an alert: the pick is still there afterwards", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  unpaused = new Promise((resolve) => (answerDialog = resolve));
  box.pick(cvFile);
  sendEvent({ tabId: TAB }, "Page.javascriptDialogOpening", {
    type: "alert",
    message: "File too large",
  });
  const interrupted = (await settle(call)).value as { dialog?: object };
  assert.deepEqual(interrupted.dialog, {
    type: "alert",
    message: "File too large",
  });

  await settle(
    runTool(
      "handle_dialog",
      { tabId: TAB, accept: true },
      Date.now() + 120_000,
    ),
  );
  assert.deepEqual((await settle(upload(refs.cv))).value.files, [cvFile]);
  assert.equal(steps.filter((step) => step === "file window").length, 1);
});

test("a long list of files is cut, with the full count", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  box.pick(
    ...Array.from({ length: 300 }, (_, i) => ({ name: `${i}.jpg`, size: 1 })),
  );
  const { value } = await settle(call);
  assert.equal(value.files!.length, 50);
  assert.match(value.note!, /300/);
});

test("a page that navigates away while the file window is open is reported", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  newPage();
  await assert.rejects(settle(call), { code: "PAGE_CHANGED" });
});

test("a navigation that ends a look at the file window is reported the same way", async () => {
  const call = upload(refs.cv);
  await advance(3_000);
  navigatesDuringCall = true;
  await assert.rejects(settle(call), { code: "PAGE_CHANGED" });
});

test("an upload button inside an iframe: the box and the record are the iframe's", async () => {
  const { debugger: api } = (globalThis as any).chrome;
  const pageCommand = api.sendCommand;
  const saved = { ...COMMANDS };
  const [frameId, sessionId] = ["embedded", "session-1"];
  const seen: Array<{ method: string; sessionId?: string }> = [];
  const inIframe: typeof COMMANDS = {
    "Page.getFrameTree": () => ({
      frameTree: {
        frame: {
          id: frameId,
          parentId: "main",
          loaderId: "f",
          url: "https://forms.example/",
        },
      },
    }),
    "Runtime.callFunctionOn": (params) =>
      String(params.functionDeclaration).includes("innerWidth")
        ? { result: { value: [100, 100] } }
        : pageCommand({}, "Runtime.callFunctionOn", params),
    // The click reports the file window in the iframe's own session.
    "Page.setInterceptFileChooserDialog": (params) => {
      steps.push(params.enabled ? "hold back" : "let through");
      return {};
    },
  };
  const frameNode = { ...button(3, "Form"), role: { value: "Iframe" } };
  COMMANDS["DOM.getFrameOwner"] = () => ({ backendNodeId: 3 });
  COMMANDS["DOM.getBoxModel"] = () => ({
    model: {
      width: 100,
      height: 100,
      content: [0, 0, 100, 0, 100, 100, 0, 100],
    },
  });
  const pageTree = COMMANDS["Accessibility.getFullAXTree"]({});
  COMMANDS["Accessibility.getFullAXTree"] = () => ({
    nodes: [{ ...(pageTree as any).nodes[0], childIds: ["3"] }, frameNode],
  });
  inIframe["Accessibility.getFullAXTree"] = () => pageTree;
  api.sendCommand = async (
    target: { sessionId?: string },
    method: string,
    params: any = {},
  ) => {
    seen.push({ method, sessionId: target.sessionId });
    if (target.sessionId && inIframe[method]) return inIframe[method](params);
    if (
      method === "Input.dispatchMouseEvent" &&
      params.type === "mouseReleased"
    ) {
      steps.push("click");
      sendEvent({ tabId: TAB, sessionId }, "Page.fileChooserOpened", {
        frameId,
        mode: "selectSingle",
        backendNodeId: BOX,
      });
      return {};
    }
    return pageCommand(target, method, params);
  };
  try {
    sendEvent({ tabId: TAB }, "Target.attachedToTarget", { sessionId });
    const { cv } = await readRefs();
    const call = upload(cv);
    await advance(6_000);
    box.pick(cvFile);
    const { value } = await settle(call);
    assert.equal(value.status, "chosen");
    assert.deepEqual(value.files, [cvFile]);
    const held = seen.filter(({ method }) => method.includes("Intercept"));
    assert.deepEqual(
      held.map((one) => one.sessionId),
      [sessionId, sessionId],
    );

    // The iframe navigates while the window is open: the record goes with its document.
    const next = upload(cv);
    await advance(6_000);
    navigatesDuringCall = true;
    await assert.rejects(settle(next), { code: "PAGE_CHANGED" });
  } finally {
    api.sendCommand = pageCommand;
    for (const name of Object.keys(COMMANDS)) delete COMMANDS[name];
    Object.assign(COMMANDS, saved);
    sendEvent({ tabId: TAB }, "Target.detachedFromTarget", { sessionId });
  }
});
