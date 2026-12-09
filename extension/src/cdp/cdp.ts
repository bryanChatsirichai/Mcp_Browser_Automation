// The Chrome DevTools Protocol (CDP) link to each tab, through chrome.debugger.
// It is how the extension acts inside a page.
// While attached, Chrome shows a "started debugging this browser" bar.
//
// Only this file calls chrome.debugger:
//   sendCdpCommand        runs one CDP command on a tab, attaching first
//   detachCdpFromAllTabs  detaches from every tab, so the debugging bar goes away
//   isAttached            whether this worker is attached to a tab now
// It also passes each tab's dialog events to dialogs.ts and its request events to requests.ts.

import type { Protocol } from "devtools-protocol/types/protocol.js";
import type { ProtocolMapping } from "devtools-protocol/types/protocol-mapping.js";
import { ToolError } from "../shared/errors.js";
import { dialogClosed, dialogOpened } from "./dialogs.js";
import { requestFinished, requestStarted } from "./requests.js";

type Commands = ProtocolMapping.Commands;

const PROTOCOL_VERSION = "1.3";
/** Response bodies Chrome may keep per tab while Network is on: its Android defaults. */
const NETWORK_BUFFER_BYTES = 10_000_000;
const NETWORK_RESOURCE_BUFFER_BYTES = 5_000_000;

/** Tabs this worker is attached to. */
const attached = new Set<number>();
/** Attaches in progress, so two calls on one tab share a single attach. */
const attaching = new Map<number, Promise<void>>();

// Chrome detaches by itself when the tab closes or the user cancels the debugging bar.
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) {
    attached.delete(source.tabId);
    // No more dialog events arrive for this tab, so a record kept now could only go stale.
    dialogClosed(source.tabId);
  }
});

// Dialog and request events, sent because attachCdpNow enables the Page and Network domains.
// Registered at the top level so Chrome delivers them to a service worker that it restarted.
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined) {
    return;
  }
  if (method === "Network.requestWillBeSent") {
    const { requestId, frameId, type } =
      params as unknown as Protocol.Network.RequestWillBeSentEvent;
    requestStarted(source.tabId, requestId, frameId, type);
  } else if (
    method === "Network.loadingFinished" ||
    method === "Network.loadingFailed" ||
    // Served from the memory cache: done at once. Stagehand counts it as finished too.
    method === "Network.requestServedFromCache"
  ) {
    requestFinished(source.tabId, (params as { requestId: string }).requestId);
  } else if (method === "Network.responseReceived") {
    // Stagehand finishes a data: URL at its response, in case Chrome sends no loadingFinished
    // for it; finishing twice costs nothing.
    const { requestId, response } =
      params as unknown as Protocol.Network.ResponseReceivedEvent;
    if (response.url.startsWith("data:")) {
      requestFinished(source.tabId, requestId);
    }
  } else if (method === "Page.javascriptDialogOpening") {
    const { type, message, defaultPrompt } =
      params as unknown as Protocol.Page.JavascriptDialogOpeningEvent;
    // Chrome sends defaultPrompt, often "", for every type; it means something only for a prompt.
    dialogOpened(
      source.tabId,
      type === "prompt" ? { type, message, defaultPrompt } : { type, message },
    );
  } else if (method === "Page.javascriptDialogClosed") {
    dialogClosed(source.tabId);
  }
});

/** Runs a CDP command on a tab and returns its typed result. Throws CDP_ERROR on failure. */
export async function sendCdpCommand<M extends keyof Commands>(
  tabId: number,
  method: M,
  ...params: Commands[M]["paramsType"]
): Promise<Commands[M]["returnType"]> {
  await attachCdp(tabId);
  try {
    const result = await chrome.debugger.sendCommand(
      { tabId },
      method,
      params[0],
    );
    return result as Commands[M]["returnType"];
  } catch (error) {
    throw new ToolError(
      "CDP_ERROR",
      `${method} failed on tab ${tabId}: ${errorMessage(error)}`,
    );
  }
}

/**
 * Detaches from every tab Chrome lists as attached. `attached` is true for any debugger, so tabs
 * another debugger holds are included too; detaching those fails, and the failure is ignored.
 */
export async function detachCdpFromAllTabs(): Promise<void> {
  // Let attaches in progress finish first, or one could complete after the detach and leave its
  // tab attached, with the debugging bar still showing.
  await Promise.allSettled(attaching.values());
  const targets = await chrome.debugger.getTargets();
  await Promise.all(
    targets
      .filter((target) => target.attached && target.tabId !== undefined)
      .map((target) =>
        chrome.debugger.detach({ tabId: target.tabId }).catch(() => undefined),
      ),
  );
  attached.clear();
}

/**
 * False once the tab closed or the user cancelled the debugging bar. Lets a wait stop instead of
 * sending another command, which would attach again and bring the bar back.
 */
export function isAttached(tabId: number): boolean {
  return attached.has(tabId);
}

/** Attaches once per tab; concurrent callers wait on the same attach. */
async function attachCdp(tabId: number): Promise<void> {
  if (attached.has(tabId)) {
    return;
  }
  let pending = attaching.get(tabId);
  if (!pending) {
    pending = attachCdpNow(tabId).finally(() => attaching.delete(tabId));
    attaching.set(tabId, pending);
  }
  return pending;
}

async function attachCdpNow(tabId: number): Promise<void> {
  try {
    await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
  } catch (error) {
    // Chrome keeps an attachment when it stops the worker, but `attached` is lost with it.
    // Detach that leftover and attach again; any other failure is reported.
    if (!errorMessage(error).includes("already attached")) {
      throw new ToolError(
        "CDP_ERROR",
        `Cannot attach to tab ${tabId}: ${errorMessage(error)}`,
      );
    }
    try {
      await chrome.debugger.detach({ tabId });
      await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
    } catch (retryError) {
      throw new ToolError(
        "CDP_ERROR",
        `Cannot attach to tab ${tabId}: ${errorMessage(retryError)}`,
      );
    }
  }
  // Chrome does not draw a background tab, and drops clicks and stalls wheel events on a page
  // it has not drawn. Focus emulation makes the tab paint and take input as if it were in front,
  // without stealing the user's focus. It ends with the attachment, so it is set on every attach.
  // A failure is ignored: the tab then works only while it is in front.
  await chrome.debugger
    .sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", {
      enabled: true,
    })
    .catch(() => undefined);
  // Page events include the dialog events dialogs.ts needs. Without them an alert() still opens,
  // but the tool that triggered it waits for the page until its time limit.
  await chrome.debugger
    .sendCommand({ tabId }, "Page.enable")
    .catch(() => undefined);
  // Request events, so auto-wait can wait for the data requests an action starts. While Network
  // is on, Chrome keeps response bodies for DevTools, up to 200 MB a tab on desktop; auto-wait
  // needs none, so the buffers are capped at Chrome's own Android defaults (experimental
  // parameters). Without the cap if Chrome refuses it; without Network, actions still wait for
  // page loads and changes.
  await chrome.debugger
    .sendCommand({ tabId }, "Network.enable", {
      maxTotalBufferSize: NETWORK_BUFFER_BYTES,
      maxResourceBufferSize: NETWORK_RESOURCE_BUFFER_BYTES,
    })
    .catch(() => chrome.debugger.sendCommand({ tabId }, "Network.enable"))
    .catch(() => undefined);
  attached.add(tabId);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
