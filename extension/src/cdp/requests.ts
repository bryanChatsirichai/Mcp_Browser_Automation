// The data requests an action started that still wait for their answer, for auto-wait
// (tools/page/autowait.ts). cdp.ts feeds in Chrome's Network events. Pure, so the tests can load
// this file. Design: docs/Status/How-it-works/auto-wait.md.

/**
 * Request types that change what the page shows: page loads and data requests. Images, fonts,
 * scripts, pings and connections that stay open (WebSocket, EventSource) are not waited for.
 */
const COUNTED_TYPES = new Set(["Document", "XHR", "Fetch"]);

interface Watcher {
  mainFrameId: string;
  /** Requests that start after this time (ms since the epoch) are not counted. */
  countUntil: number;
  /** Counted requests still waiting for their answer, by request id. */
  open: Set<string>;
}

export interface RequestWatch {
  /** How many counted requests still wait for their answer. */
  openCount(): number;
  /** Stops counting requests that start after `time`; ones already counted still count. */
  countUntil(time: number): void;
  stop(): void;
}

/** Watches per tab; tools run one at a time, but a wait a dialog interrupted may still run. */
const watchers = new Map<number, Set<Watcher>>();

/**
 * Starts counting the main frame's page loads and data requests on the tab. Requests from
 * embedded frames, such as ads, are left out.
 */
export function watchRequests(
  tabId: number,
  mainFrameId: string,
): RequestWatch {
  const watcher: Watcher = {
    mainFrameId,
    countUntil: Infinity,
    open: new Set(),
  };
  let tabWatchers = watchers.get(tabId);
  if (!tabWatchers) {
    tabWatchers = new Set();
    watchers.set(tabId, tabWatchers);
  }
  tabWatchers.add(watcher);
  return {
    openCount: () => watcher.open.size,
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
  if (type === undefined || !COUNTED_TYPES.has(type)) {
    return;
  }
  for (const watcher of watchers.get(tabId) ?? []) {
    if (frameId === watcher.mainFrameId && now <= watcher.countUntil) {
      watcher.open.add(requestId);
    }
  }
}

/** The request got its answer, failed, or was served from the cache. */
export function requestFinished(tabId: number, requestId: string): void {
  for (const watcher of watchers.get(tabId) ?? []) {
    watcher.open.delete(requestId);
  }
}
