// The Chrome DevTools Protocol (CDP) link to each tab, through chrome.debugger.
// It is how the extension acts inside a page.
// While attached, Chrome shows a "started debugging this browser" bar.
//
// Only this file calls chrome.debugger:
//   sendCdpCommand        runs one CDP command on a tab, attaching first
//   detachCdpFromAllTabs  detaches from every tab, so the debugging bar goes away
//   attachCdp             attaches to a tab before any command needs it
//   isAttached            whether this worker is attached to a tab now
//   listIframeSessions    the iframes of a tab that Chrome runs in a process of their own; each
//                         has a CDP session of its own, which commands for it must name
//   whileDrawing          keeps a tab drawing while a tool works in it, also when nobody can see it
//   limited               a reply, or an error when it takes too long
//   tapEvents             passes a tab's events to a listener until removed, for a read that
//                         collects what Chrome sends while it runs (read_console_messages)
// It also passes each tab's dialog events to dialogs.ts, and its request events to requests.ts
// (auto-wait) and network-log.ts (read_network_requests), and the start of a download, also in an
// iframe, to download-starts.ts.

import type { Protocol } from "devtools-protocol/types/protocol.js";
import type { ProtocolMapping } from "devtools-protocol/types/protocol-mapping.js";
import { ToolError } from "../shared/errors.js";
import { dialogClosed, dialogOpened } from "./dialogs.js";
import { trackDownloadStart } from "./download-starts.js";
import {
  forgetTab,
  recordFailed,
  recordFinished,
  recordFromCache,
  recordResponse,
  recordStart,
} from "./network-log.js";
import { requestFinished, requestStarted } from "./requests.js";

type Commands = ProtocolMapping.Commands;

const PROTOCOL_VERSION = "1.3";
/** Response bodies Chrome may keep per tab while Network is on: its Android defaults. */
const NETWORK_BUFFER_BYTES = 10_000_000;
const NETWORK_RESOURCE_BUFFER_BYTES = 5_000_000;

/** Makes Chrome attach to the iframes directly below a session, and to later ones as they load. */
const AUTO_ATTACH: Protocol.Target.SetAutoAttachRequest = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: "iframe", exclude: false }],
};
/** An iframe that is moving to another page can leave a command without any reply. */
const IFRAME_LIMIT_MS = 3_000;
const IFRAME_ATTACH_LIMIT_MS = 250;

/** How long a tab goes on drawing after a call, so that one call after another does not restart it. */
const DRAW_AFTER_MS = 10_000;
const DRAW_START_LIMIT_MS = 1_000;

/** The CDP session of a tab, or of an iframe in it that has its own. */
export type CdpTarget = number | { tabId: number; sessionId: string };

interface IframeSession {
  /** The session it was reported on; undefined for the tab's own. */
  parentId: string | undefined;
  /** Settles once Chrome has reported the iframes inside it. */
  ready: Promise<unknown>;
}

/** Per tab, by session id, each after the one it is in. */
const iframeSessions = new Map<number, Map<string, IframeSession>>();
/** Tabs this worker is attached to. */
const attached = new Set<number>();
/** Attaches in progress, so two calls on one tab share a single attach. */
const attaching = new Map<number, Promise<void>>();
/** Tabs that whileDrawing keeps drawing, with the timer that ends it once no call runs. */
const drawing = new Map<number, ReturnType<typeof setTimeout> | undefined>();
/** Listeners added by tapEvents, per tab or iframe session. */
const taps = new Map<number | string, Set<CdpEventListener>>();

type CdpEventListener = (method: string, params: object) => void;

// Chrome detaches by itself when the tab closes or the user cancels the debugging bar.
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) {
    attached.delete(source.tabId);
    iframeSessions.delete(source.tabId);
    clearTimeout(drawing.get(source.tabId));
    drawing.delete(source.tabId);
    // No more events arrive for this tab, so a record kept now could only go stale.
    dialogClosed(source.tabId);
    forgetTab(source.tabId);
  }
});

// Dialog and request events, sent because attachCdpNow enables the Page and Network domains.
// Registered at the top level so Chrome delivers them to a service worker that it restarted.
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined) {
    return;
  }
  if (method === "Page.screencastFrame") {
    const { sessionId } =
      params as unknown as Protocol.Page.ScreencastFrameEvent;
    onPicture(source.tabId, sessionId);
    return;
  }
  if (method.startsWith("Target.")) {
    trackIframe(source.tabId, source.sessionId, method, params);
    return;
  }
  trackDownloadStart(source.tabId, method, params);
  // These records are per tab, for the page itself. A dialog opened inside an iframe is reported on
  // the tab's session anyway.
  if (source.sessionId === undefined) {
    routeEvent(source.tabId, method, params);
  }
  for (const listener of taps.get(source.sessionId ?? source.tabId) ?? []) {
    listener(method, params ?? {});
  }
});

/**
 * Passes one CDP event to the files that track it: request events to requests.ts (auto-wait)
 * and network-log.ts (read_network_requests), dialog events to dialogs.ts.
 */
function routeEvent(
  tabId: number,
  method: string,
  params: object | undefined,
): void {
  switch (method) {
    case "Network.requestWillBeSent": {
      const event =
        params as unknown as Protocol.Network.RequestWillBeSentEvent;
      requestStarted(tabId, event.requestId, event.frameId, event.type);
      recordStart(tabId, event);
      return;
    }
    case "Network.responseReceived": {
      const event = params as unknown as Protocol.Network.ResponseReceivedEvent;
      recordResponse(tabId, event);
      // Stagehand finishes a data: URL at its response, in case Chrome sends no loadingFinished
      // for it; finishing twice costs nothing.
      if (event.response.url.startsWith("data:")) {
        requestFinished(tabId, event.requestId);
      }
      return;
    }
    case "Network.loadingFinished": {
      const event = params as unknown as Protocol.Network.LoadingFinishedEvent;
      requestFinished(tabId, event.requestId);
      recordFinished(tabId, event);
      return;
    }
    case "Network.loadingFailed": {
      const event = params as unknown as Protocol.Network.LoadingFailedEvent;
      requestFinished(tabId, event.requestId);
      recordFailed(tabId, event);
      return;
    }
    // Served from the memory cache: done at once. Stagehand counts it as finished too.
    case "Network.requestServedFromCache": {
      const { requestId } = params as { requestId: string };
      requestFinished(tabId, requestId);
      recordFromCache(tabId, requestId);
      return;
    }
    case "Page.javascriptDialogOpening": {
      const { type, message, defaultPrompt } =
        params as unknown as Protocol.Page.JavascriptDialogOpeningEvent;
      // Chrome sends defaultPrompt, often "", for every type; it means something only for a prompt.
      dialogOpened(
        tabId,
        type === "prompt"
          ? { type, message, defaultPrompt }
          : { type, message },
      );
      return;
    }
    case "Page.javascriptDialogClosed":
      dialogClosed(tabId);
      return;
  }
}

/** Keeps the record of iframe sessions; `parentId` is the session that reports the change. */
function trackIframe(
  tabId: number,
  parentId: string | undefined,
  method: string,
  params: object | undefined,
): void {
  const { sessionId } = params as { sessionId: string };
  const sessions = iframeSessions.get(tabId) ?? new Map();
  iframeSessions.set(tabId, sessions);
  if (method === "Target.attachedToTarget") {
    // Chrome attaches one level at a time, so each iframe is asked for those inside it.
    const reply = chrome.debugger.sendCommand(
      { tabId, sessionId },
      "Target.setAutoAttach",
      AUTO_ATTACH,
    );
    const ready = limited(reply, IFRAME_ATTACH_LIMIT_MS).catch(() => undefined);
    // Without it Chrome does not say that a download started in the iframe.
    chrome.debugger
      .sendCommand({ tabId, sessionId }, "Page.enable")
      .catch(() => undefined);
    sessions.set(sessionId, { parentId, ready });
  } else if (method === "Target.detachedFromTarget") {
    forgetIframe(sessions, sessionId);
  }
}

function forgetIframe(
  sessions: Map<string, IframeSession>,
  sessionId: string,
): void {
  sessions.delete(sessionId);
  for (const [id, { parentId }] of sessions) {
    if (parentId === sessionId) {
      forgetIframe(sessions, id);
    }
  }
}

/** The sessions of the tab's iframes, each after the one it is in. The tab must be attached. */
export async function listIframeSessions(tabId: number): Promise<CdpTarget[]> {
  const sessions = iframeSessions.get(tabId) ?? new Map();
  // This also visits the sessions that are added while it waits.
  for (const { ready } of sessions.values()) {
    await ready;
  }
  return [...sessions.keys()].map((sessionId) => ({ tabId, sessionId }));
}

/**
 * Runs `run` while the tab is kept drawing, and for DRAW_AFTER_MS after it. Chrome draws a tab that
 * nobody can see about once a second or not at all, and much waits for that: a menu moves to its
 * place, a mouse event is answered, a screenshot is taken. Recording the tab makes Chrome draw it
 * as if it were in front. The pictures, as small as they can be, are thrown away.
 * Not switched off after each call: one started right after a stop sometimes has no effect.
 */
export async function whileDrawing<T>(
  tabId: number,
  run: () => Promise<T>,
): Promise<T> {
  const on = drawing.has(tabId);
  clearTimeout(drawing.get(tabId));
  drawing.set(tabId, undefined); // before the start, or onPicture ends it at the first picture
  if (!on) {
    // A failure is ignored: the tools work without it, as they do in a tab in front.
    await limited(
      sendCdpCommand(tabId, "Page.startScreencast", {
        format: "jpeg",
        quality: 1,
        maxWidth: 32,
        maxHeight: 32,
      }),
      DRAW_START_LIMIT_MS,
    ).catch(() => undefined);
  }
  try {
    return await run();
  } finally {
    // Missing when the debugger detached meanwhile.
    if (drawing.has(tabId)) {
      drawing.set(
        tabId,
        setTimeout(() => stopDrawing(tabId), DRAW_AFTER_MS),
      );
    }
  }
}

function stopDrawing(tabId: number): void {
  drawing.delete(tabId);
  chrome.debugger
    .sendCommand({ tabId }, "Page.stopScreencast")
    .catch(() => undefined);
}

/** Chrome stops drawing until a picture is acknowledged. */
function onPicture(tabId: number, sessionId: number): void {
  if (!drawing.has(tabId)) {
    // Left on by a worker that Chrome stopped: its timer went with it.
    stopDrawing(tabId);
    return;
  }
  chrome.debugger
    .sendCommand({ tabId }, "Page.screencastFrameAck", { sessionId })
    .catch(() => undefined);
}

/** `reply`, or an error when it takes longer than `ms`. */
export async function limited<T>(reply: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no reply in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([reply, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs a CDP command on a tab, or on an iframe with its own session, and returns its typed result.
 * Throws CDP_ERROR on failure, and when an iframe does not reply within IFRAME_LIMIT_MS.
 */
export async function sendCdpCommand<M extends keyof Commands>(
  target: CdpTarget,
  method: M,
  ...params: Commands[M]["paramsType"]
): Promise<Commands[M]["returnType"]> {
  const ownSession = typeof target !== "number";
  const session = ownSession ? target : { tabId: target };
  const { tabId } = session;
  await attachCdp(tabId);
  try {
    const reply = chrome.debugger.sendCommand(session, method, params[0]);
    const result = await (ownSession ? limited(reply, IFRAME_LIMIT_MS) : reply);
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
  drawing.forEach((timer) => clearTimeout(timer));
  drawing.clear();
}

/**
 * Passes every CDP event of the session to `listener` until the returned function is called. The
 * caller must call it, in a `finally`, or the listener keeps receiving events.
 */
export function tapEvents(
  target: CdpTarget,
  listener: CdpEventListener,
): () => void {
  const key = typeof target === "number" ? target : target.sessionId;
  const listeners = taps.get(key) ?? new Set();
  taps.set(key, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      taps.delete(key);
    }
  };
}

/**
 * False once the tab closed or the user cancelled the debugging bar. Lets a wait stop instead of
 * sending another command, which would attach again and bring the bar back.
 */
export function isAttached(tabId: number): boolean {
  return attached.has(tabId);
}

/** Attaches once per tab; concurrent callers wait on the same attach. */
export async function attachCdp(tabId: number): Promise<void> {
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
  // Request events, for auto-wait and read_network_requests. While Network is on, Chrome keeps
  // response bodies, up to 200 MB a tab on desktop; read_network_requests needs only recent ones,
  // so the buffers are capped at Chrome's own Android defaults (experimental parameters). If
  // Chrome refuses the cap, Network is turned on without it; without Network, actions still wait
  // for page loads and changes.
  await chrome.debugger
    .sendCommand({ tabId }, "Network.enable", {
      maxTotalBufferSize: NETWORK_BUFFER_BYTES,
      maxResourceBufferSize: NETWORK_RESOURCE_BUFFER_BYTES,
    })
    .catch(() => chrome.debugger.sendCommand({ tabId }, "Network.enable"))
    .catch(() => undefined);
  // Chrome reports the iframes that are there now before it replies. A failure is ignored:
  // iframes from other sites are then reported as not read.
  iframeSessions.delete(tabId);
  await chrome.debugger
    .sendCommand({ tabId }, "Target.setAutoAttach", AUTO_ATTACH)
    .catch(() => undefined);
  attached.add(tabId);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
