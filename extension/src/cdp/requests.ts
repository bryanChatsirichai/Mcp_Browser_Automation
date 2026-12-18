// The data requests an action started that still wait for their answer, for auto-wait
// (tools/wait/autowait.ts). cdp.ts feeds in Chrome's Network events. Pure, so the tests can load
// this file. Design: docs/Status/How-it-works/auto-wait.md.

/**
 * Request types that change what the page shows: page loads and data requests. Images, fonts,
 * scripts, pings and connections that stay open (WebSocket, EventSource) are not waited for.
 */
const COUNTED_TYPES = new Set(["Document", "XHR", "Fetch"]);

interface Watcher {
  /** Requests that start after this time (ms since the epoch) are not counted. */
  countUntil: number;
  /** Requests still waiting for their answer: the frame each came from, by request id. */
  open: Map<string, string>;
}

export interface RequestWatch {
  /** How many of the frame's requests still wait for their answer; 0 for an unknown frame. */
  openCount(frameId: string | undefined): number;
  /** Stops counting requests that start after `time`; ones already counted still count. */
  countUntil(time: number): void;
  stop(): void;
}

/** Watches per tab; tools run one at a time, but a wait a dialog interrupted may still run. */
const watchers = new Map<number, Set<Watcher>>();

/**
 * Starts recording the tab's page loads and data requests, from every frame. openCount takes the
 * main frame, so that requests from embedded frames, such as ads, are not waited for.
 */
export function watchRequests(tabId: number): RequestWatch {
  const watcher: Watcher = { countUntil: Infinity, open: new Map() };
  let tabWatchers = watchers.get(tabId);
  if (!tabWatchers) {
    tabWatchers = new Set();
    watchers.set(tabId, tabWatchers);
  }
  tabWatchers.add(watcher);
  return {
    openCount: (frameId) =>
      [...watcher.open.values()].filter((id) => id === frameId).length,
    countUntil: (time) => {
      watcher.countUntil = time;
    },
    stop: () => {
      tabWatchers.delete(watcher);
      if (tabWatchers.size === 0) {
        watchers.delete(tabId);
      }
    },
  };
}

/** Network.requestWillBeSent. A redirect sends it again with the same id, which stays counted. */
export function requestStarted(
  tabId: number,
  requestId: string,
  frameId: string | undefined,
  type: string | undefined,
  now = Date.now(),
): void {
  if (!frameId || !type || !COUNTED_TYPES.has(type)) {
    return;
  }
  for (const watcher of watchers.get(tabId) ?? []) {
    if (now <= watcher.countUntil) {
      watcher.open.set(requestId, frameId);
    }
  }
}

/** The request got its answer, failed, or was served from the cache. */
export function requestFinished(tabId: number, requestId: string): void {
  for (const watcher of watchers.get(tabId) ?? []) {
    watcher.open.delete(requestId);
  }
}
