// file_upload: the user picks a file for an upload button, in Chrome's own file window.
// checkToolCall has already checked the tab and its URL.
// Design: docs/Status/How-it-works/file-upload.md.

import type { Protocol } from "devtools-protocol/types/protocol.js";
import { sendCdpCommand, tapEvents } from "../../cdp/cdp.js";
import { dialogSince } from "../../cdp/dialogs.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import { checkFrame, listFrames } from "../page/iframes.js";
import type { PageFrame } from "../page/iframes.js";
import { iframeOf, refPoint } from "../page/refs.js";
import { callIn, callInWorld, isolatedWorld } from "../wait/world.js";
import { OPEN_PICKER, READ_PICK, VISIBILITY } from "./injected/file-pick.js";
import type { PickedFile, PickState } from "./injected/file-pick.js";
import { click } from "./input.js";

/** One call's wait. Some MCP clients end a call after 60 s, and auto-wait can follow this. */
const WAIT_MS = 45_000;
/** Past this, so on the second wait, the note says to stop and tell the user. */
const TELL_USER_AFTER_MS = 60_000;
/** How long a click has to open a file window. */
const LOOK_MS = 1_000;
const POLL_MS = 200;
/** How long the window has to come to the front when focused, then when restored. */
const FOCUS_MS = 500;
const RESTORE_MS = 2_000;
const VISIBLE_POLL_MS = 50;
/** A cancel sooner than this is the browser refusing the file window: no user is that fast. */
const REFUSED_MS = 250;
/** Left for the reply to reach the relay before the call's deadline. */
const REPLY_MARGIN_MS = 1_000;

const NO_PICK: PickState = {
  state: "none",
  ref: "",
  ms: 0,
  files: [],
  fileCount: 0,
};

interface UploadResult {
  status: "chosen" | "cancelled" | "waiting";
  /** The files the user picked, or after a cancel the ones the box still holds. */
  files?: PickedFile[];
  /** The ref the window was opened for, when it is not this call's. */
  ref?: string;
  note?: string;
}

/**
 * Opens the file window for the upload button `ref` names, unless one is still open on the page,
 * and waits for the user to pick or cancel. Returns "waiting" when they need longer: the window
 * stays open, and the next call returns the outcome. Throws NO_FILE_WINDOW when no usable file
 * window opens, PAGE_CHANGED when the page navigates meanwhile, and refPoint's errors.
 */
export async function uploadFile(
  tabId: number,
  ref: string,
  deadline: number,
): Promise<UploadResult> {
  const endBy = Math.min(Date.now() + WAIT_MS, deadline - REPLY_MARGIN_MS);
  const dialogOpened = dialogSince(tabId);
  const policy = await loadSettings();

  // The iframe that has the record; undefined for the page itself.
  let frameId = await findRecord(tabId, policy);
  let pick = await readRecord(tabId, policy, frameId);
  if (pick.state === "none") {
    const { frame, backendNodeId } = await findUploadBox(tabId, ref);
    if (!(await bringToFront(tabId, policy))) {
      throw new ToolError(
        "NO_FILE_WINDOW",
        "The browser window could not be brought in front of the user's other windows, and the browser opens no " +
          "file window behind them. Ask the user to click the browser window, then call file_upload again.",
      );
    }
    await openFileWindow(frame, ref, backendNodeId);
    frameId = frame.parent && frame.id;
    pick = await readRecord(tabId, policy, frameId);
  }
  while (pick.state === "open" && Date.now() < endBy && !dialogOpened()) {
    await sleep(POLL_MS);
    pick = await readRecord(tabId, policy, frameId);
  }
  log(
    `[file_upload] tab ${tabId}: ${pick.state}, ${pick.fileCount} files, ${Math.round(pick.ms / 1000)} s`,
  );
  // raceDialog gave the model the dialog instead of this result, so the next call reports the pick.
  if (dialogOpened()) {
    return { status: "waiting" };
  }
  if (pick.state === "chosen" || pick.state === "cancelled") {
    await readRecord(tabId, policy, frameId, true);
  }
  if (pick.state === "cancelled" && pick.ms < REFUSED_MS) {
    throw new ToolError(
      "NO_FILE_WINDOW",
      "The browser refused to open the file window; the user did not cancel it. Ask the user to add the file themselves.",
    );
  }
  if (pick.state === "none") {
    throw new ToolError(
      "PAGE_CHANGED",
      "The page navigated while the file window was open or as soon as the user picked, so what they picked is " +
        "unknown. Look at the page before trying again. If the file window is still open, it no longer leads " +
        "anywhere: the user can close it.",
    );
  }
  return report(pick, ref);
}

/** The iframe with a file window opened by an earlier call; undefined when there is none. */
async function findRecord(
  tabId: number,
  policy: SitePolicy,
): Promise<string | undefined> {
  const { frames } = await listFrames(tabId);
  const ids = await Promise.all(
    frames.slice(1).map(async (frame) => {
      const pick = await readIn(frame, policy, false).catch(() => NO_PICK);
      return pick.state === "none" ? undefined : frame.id;
    }),
  );
  return ids.find((id) => id !== undefined);
}

async function readIn(
  frame: PageFrame,
  policy: SitePolicy,
  forget: boolean,
): Promise<PickState> {
  checkFrame(frame, policy);
  return callIn(
    frame.target,
    frame.id,
    READ_PICK,
    forget,
  ) as Promise<PickState>;
}

/**
 * What the page, or the iframe `frameId`, recorded about its file window. With `forget`, an outcome
 * is then forgotten.
 */
async function readRecord(
  tabId: number,
  policy: SitePolicy,
  frameId: string | undefined,
  forget = false,
): Promise<PickState> {
  const read = async () => {
    if (frameId === undefined) {
      return callInWorld(
        tabId,
        policy,
        READ_PICK,
        forget,
      ) as Promise<PickState>;
    }
    const { frames } = await listFrames(tabId);
    const frame = frames.find(({ id }) => id === frameId);
    return frame ? readIn(frame, policy, forget) : NO_PICK;
  };
  try {
    return await read();
  } catch (error) {
    // A navigation can end the page's world during the call; the second one runs in the new page.
    if (!(error instanceof ToolError && error.code === "CDP_ERROR")) {
      throw error;
    }
    await sleep(POLL_MS);
    return read();
  }
}

/** The result for the model; `ref` is this call's. */
function report(pick: PickState, ref: string): UploadResult {
  if (pick.state === "open") {
    return {
      status: "waiting",
      note:
        pick.ms < TELL_USER_AFTER_MS
          ? "The file window is still open and the user has not picked a file yet. Call file_upload again now, " +
            "with the same ref, to keep waiting."
          : "The file window is still open. Tell the user that it is, and ask them to pick the file and say when " +
            "they are done. Then stop, and leave this tab alone. Once they answer, call file_upload again with the " +
            "same ref to get the result.",
    };
  }
  const notes: string[] = [];
  if (pick.state === "cancelled") {
    notes.push(
      pick.files.length > 0
        ? "The user cancelled; the files listed were in the upload box before."
        : "The user cancelled.",
      "Do not open the file window again unless the user asks.",
    );
  }
  if (pick.fileCount > pick.files.length) {
    notes.push(
      `Only the first ${pick.files.length} of ${pick.fileCount} files are listed.`,
    );
  }
  if (pick.ref !== ref) {
    notes.push(
      `This is the result of the file window opened earlier, for ${pick.ref}. If ${ref} is another upload ` +
        "button, call file_upload again for it.",
    );
  }
  return {
    status: pick.state === "chosen" ? "chosen" : "cancelled",
    ...(pick.files.length > 0 ? { files: pick.files } : {}),
    ...(pick.ref !== ref ? { ref: pick.ref } : {}),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}

/**
 * Clicks the button with Chrome told to report a file window instead of opening it, and returns
 * the document and backendNodeId of the upload box the window is for, often a hidden one behind the
 * button. The tab is not brought forward yet, so a wrong button does not disturb the user.
 */
async function findUploadBox(
  tabId: number,
  ref: string,
): Promise<{ frame: PageFrame; backendNodeId: number }> {
  const point = await refPoint(tabId, ref);
  const { frames } = await listFrames(tabId);
  const frameId = iframeOf(tabId, ref);
  const frame = frames.find(({ id }) => id === frameId) ?? frames[0];
  // Chrome reports the file window in the session of the document that opens it.
  const { target } = frame;
  let opened: Protocol.Page.FileChooserOpenedEvent | undefined;
  const untap = tapEvents(target, (method, params) => {
    if (method === "Page.fileChooserOpened") {
      opened ??= params as Protocol.Page.FileChooserOpenedEvent;
    }
  });
  try {
    if (target !== tabId) {
      await sendCdpCommand(target, "Page.enable"); // cdp.ts sends it too, but does not wait for the reply
    }
    await sendCdpCommand(target, "Page.setInterceptFileChooserDialog", {
      enabled: true,
    });
    await click(tabId, point, "left_click");
    const endBy = Date.now() + LOOK_MS;
    while (!opened && Date.now() < endBy) {
      await sleep(POLL_MS);
    }
  } finally {
    untap();
    // Left on, the user's own clicks on upload buttons would do nothing.
    await sendCdpCommand(target, "Page.setInterceptFileChooserDialog", {
      enabled: false,
    }).catch(() => undefined);
  }
  if (!opened) {
    throw new ToolError(
      "NO_FILE_WINDOW",
      `${ref} was clicked, but the click opened no file window. It may have opened a menu or a form with the real ` +
        "upload button: look at the page. If there is none, for example when files can only be dragged in, ask " +
        "the user to add the file themselves.",
    );
  }
  if (opened.backendNodeId === undefined || opened.frameId !== frame.id) {
    throw new ToolError(
      "NO_FILE_WINDOW",
      `${ref} opens a kind of file window this tool cannot use. Ask the user to add the file themselves.`,
    );
  }
  return { frame, backendNodeId: opened.backendNodeId };
}

/**
 * Brings the tab and its window in front of the user; returns whether the page is now visible.
 * For a hidden page Chrome opens no file window and tells the page that the user cancelled.
 */
export async function bringToFront(
  tabId: number,
  policy: SitePolicy,
): Promise<boolean> {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (!tab) {
    return false;
  }
  // Focus emulation (cdp.ts) makes the page say that it is visible even when it is not.
  await sendCdpCommand(tabId, "Emulation.setFocusEmulationEnabled", {
    enabled: false,
  });
  const visibleWithin = async (ms: number) => {
    const endBy = Date.now() + ms;
    for (;;) {
      if ((await callInWorld(tabId, policy, VISIBILITY)) === "visible") {
        return true;
      }
      if (Date.now() >= endBy) {
        return false;
      }
      await sleep(VISIBLE_POLL_MS);
    }
  };
  try {
    const { state } = await chrome.windows.get(tab.windowId);
    await chrome.windows.update(tab.windowId, { focused: true });
    if (await visibleWithin(FOCUS_MS)) {
      return true;
    }
    // Windows keeps the app the user is in at the front, but does show a window being restored.
    await chrome.windows.update(tab.windowId, { state: "minimized" });
    await chrome.windows.update(tab.windowId, {
      state: state === "minimized" ? "normal" : state,
      focused: true,
    });
    return await visibleWithin(RESTORE_MS);
  } finally {
    await sendCdpCommand(tabId, "Emulation.setFocusEmulationEnabled", {
      enabled: true,
    }).catch(() => undefined);
  }
}

/** Opens the file window for the upload box. The tab must be in front. */
async function openFileWindow(
  { target, id }: PageFrame,
  ref: string,
  backendNodeId: number,
): Promise<void> {
  const { object } = await sendCdpCommand(target, "DOM.resolveNode", {
    backendNodeId,
    executionContextId: await isolatedWorld(target, id),
  });
  const objectId = object.objectId!;
  // showPicker rather than a second click, which would run the page's own code twice.
  const { result, exceptionDetails } = await sendCdpCommand(
    target,
    "Runtime.callFunctionOn",
    {
      objectId,
      functionDeclaration: OPEN_PICKER,
      arguments: [{ value: ref }],
      userGesture: true,
      returnByValue: true,
    },
  ).finally(() =>
    sendCdpCommand(target, "Runtime.releaseObject", { objectId }).catch(
      () => undefined,
    ),
  );
  const failure = exceptionDetails?.text ?? result.value;
  if (failure !== undefined) {
    throw new ToolError(
      "NO_FILE_WINDOW",
      `The browser did not open the file window (${String(failure)}). Ask the user to add the file themselves.`,
    );
  }
}
