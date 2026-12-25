// The requests each tab made, for read_network_requests (tools/inspect/inspect.ts). cdp.ts feeds in
// Chrome's Network events, the same ones auto-wait counts. Pure, so the tests can load this file.
// Design: docs/Status/How-it-works/inspect.md.
//
// Only each request's summary is kept here (RequestEntry). Reply contents stay in Chrome's own
// buffer, and inspect.ts asks for one only when the agent asks for that request's details.
// Secrets are hidden by the caller, which passes `hide` in.

import type { Protocol } from "devtools-protocol/types/protocol.js";

/** Several pages' worth of requests per tab; the oldest go first. */
const MAX_REQUESTS = 500;
const DEFAULT_LIMIT = 50;
/** Enough to recognise a request; an inline data: image can be megabytes long. */
const LIST_URL_CHARS = 300;
/** Chrome keeps no reply over this size (maxResourceBufferSize in cdp.ts). */
const MAX_KEPT_REPLY_BYTES = 5_000_000;

/** Shown only with `all`, unless they failed: on most pages they are most of the list. */
const STATIC_TYPES = new Set([
  "Image",
  "Font",
  "Stylesheet",
  "Script",
  "Media",
]);

export interface RequestEntry {
  /** The tool's own number, counted per tab, so the agent never handles Chrome's ids. */
  id: number;
  chromeId: string;
  method: string;
  url: string;
  /** Chrome's resource type, such as Fetch, XHR, Document or Image. */
  type: string;
  status?: number;
  statusText?: string;
  /** Why it failed: Chrome's error text, plus a block or CORS reason when there is one. */
  failure?: string;
  /** Bytes received over the network. */
  size?: number;
  /** CDP timestamps, in seconds. */
  start: number;
  end?: number;
  requestHeaders: Record<string, string>;
  responseHeaders?: Record<string, string>;
  hasPostData: boolean;
  /** Finished, failed or served from the cache. */
  done: boolean;
}

interface TabLog {
  entries: RequestEntry[];
  /** The last number given; never reused, so a number names one request for the tab's life. */
  lastId: number;
}

const logs = new Map<number, TabLog>();

/** Network.requestWillBeSent. A redirect sends it again with the same Chrome id. */
export function recordStart(
  tabId: number,
  event: Protocol.Network.RequestWillBeSentEvent,
): void {
  const { requestId, request, type, timestamp } = event;
  const fields = {
    method: request.method,
    url: request.url,
    requestHeaders: request.headers,
    hasPostData: request.hasPostData ?? request.postData !== undefined,
  };
  const existing = event.redirectResponse ? find(tabId, requestId) : undefined;
  if (existing) {
    // The next hop of a redirect: one entry, showing where the request ended up.
    Object.assign(existing, fields, {
      status: undefined,
      statusText: undefined,
      responseHeaders: undefined,
    });
    return;
  }
  let log = logs.get(tabId);
  if (!log) {
    log = { entries: [], lastId: 0 };
    logs.set(tabId, log);
  }
  log.entries.push({
    id: ++log.lastId,
    chromeId: requestId,
    type: type ?? "Other",
    start: timestamp,
    done: false,
    ...fields,
  });
  if (log.entries.length > MAX_REQUESTS) {
    log.entries.shift();
  }
}

/** Network.responseReceived. */
export function recordResponse(
  tabId: number,
  event: Protocol.Network.ResponseReceivedEvent,
): void {
  const entry = find(tabId, event.requestId);
  if (entry) {
    entry.status = event.response.status;
    entry.statusText = event.response.statusText;
    entry.responseHeaders = event.response.headers;
  }
}

/** Network.loadingFinished. */
export function recordFinished(
  tabId: number,
  event: Protocol.Network.LoadingFinishedEvent,
): void {
  const entry = find(tabId, event.requestId);
  if (entry) {
    entry.end = event.timestamp;
    entry.size = event.encodedDataLength;
    entry.done = true;
  }
}

/** Network.loadingFailed. */
export function recordFailed(
  tabId: number,
  event: Protocol.Network.LoadingFailedEvent,
): void {
  const entry = find(tabId, event.requestId);
  if (entry) {
    entry.end = event.timestamp;
    entry.failure = [
      event.canceled ? "canceled" : event.errorText,
      event.blockedReason && `blocked: ${event.blockedReason}`,
      event.corsErrorStatus && `CORS: ${event.corsErrorStatus.corsError}`,
    ]
      .filter(Boolean)
      .join(", ");
    entry.done = true;
  }
}

/** Network.requestServedFromCache: answered at once, with no loadingFinished of its own. */
export function recordFromCache(tabId: number, chromeId: string): void {
  const entry = find(tabId, chromeId);
  if (entry) {
    entry.done = true;
  }
}

/** The tab closed or the debugger detached: its requests cannot be asked about any more. */
export function forgetTab(tabId: number): void {
  logs.delete(tabId);
}

/**
 * One line per request, oldest first: filtered, then the newest `limit`. `total` counts every
 * request kept; `hiddenStatic` counts the successful static ones left out because `all` is off.
 */
export function listRequests(
  tabId: number,
  filter: {
    urlPattern?: string;
    onlyFailed?: boolean;
    all?: boolean;
    limit?: number;
  },
  hide: (url: string) => string = (url) => url,
): { total: number; requests: string[]; hiddenStatic: number } {
  const entries = logs.get(tabId)?.entries ?? [];
  // Plain text, not a regular expression: a pattern from the agent can never throw or hang.
  const pattern = filter.urlPattern?.toLowerCase();
  let hiddenStatic = 0;
  const shown = entries.filter((entry) => {
    if (pattern && !entry.url.toLowerCase().includes(pattern)) {
      return false;
    }
    if (filter.onlyFailed && !failed(entry)) {
      return false;
    }
    if (!filter.all && isSuccessfulStatic(entry)) {
      hiddenStatic++;
      return false;
    }
    return true;
  });
  return {
    total: entries.length,
    requests: shown
      .slice(-(filter.limit ?? DEFAULT_LIMIT))
      .map((entry) => requestLine(entry, hide)),
    hiddenStatic,
  };
}

/** "#33 POST https://shop.com/api/save → 500 (fetch, 0.4 s, 0.2 KB)", a long URL cut to `maxUrl`. */
export function requestLine(
  entry: RequestEntry,
  hide: (url: string) => string = (url) => url,
  maxUrl = LIST_URL_CHARS,
): string {
  // Hidden before it is cut: half a secret might not be recognised as one.
  let url = hide(entry.url);
  if (url.length > maxUrl) {
    url = `${url.slice(0, maxUrl)}… (${url.length} characters)`;
  }
  const outcome = entry.failure
    ? `failed: ${entry.failure}`
    : entry.status !== undefined
      ? String(entry.status)
      : entry.done
        ? "done"
        : "pending";
  const details = [entry.type.toLowerCase()];
  if (entry.end !== undefined) {
    details.push(`${(entry.end - entry.start).toFixed(1)} s`);
  }
  if (entry.size !== undefined) {
    details.push(`${(entry.size / 1000).toFixed(1)} KB`);
  }
  return `#${entry.id} ${entry.method} ${url} → ${outcome} (${details.join(", ")})`;
}

/**
 * Why a request's reply cannot be shown, for when Chrome has none: from the entry when it tells
 * (still loading, failed, too large, no content), else because Chrome's 10 MB buffer has moved
 * on or the page has changed.
 */
export function missingReplyReason(entry: RequestEntry): string {
  if (!entry.done) {
    return "still loading; ask again shortly";
  }
  if (entry.failure) {
    return `no reply: ${entry.failure}`;
  }
  if ((entry.size ?? 0) > MAX_KEPT_REPLY_BYTES) {
    return "too large to keep (over 5 MB)";
  }
  const status = entry.status ?? 0;
  if (status === 204 || (status >= 300 && status < 400)) {
    return "this reply has no content";
  }
  return "no longer kept by Chrome; repeating the action brings a new copy, when that is safe";
}

export function findRequest(
  tabId: number,
  id: number,
): RequestEntry | undefined {
  return logs.get(tabId)?.entries.find((entry) => entry.id === id);
}

/** Searches from the end: the newest entry with that Chrome id is the one being updated. */
function find(tabId: number, chromeId: string): RequestEntry | undefined {
  const entries = logs.get(tabId)?.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].chromeId === chromeId) {
      return entries[i];
    }
  }
  return undefined;
}

function failed(entry: RequestEntry): boolean {
  return entry.failure !== undefined || (entry.status ?? 0) >= 400;
}

function isSuccessfulStatic(entry: RequestEntry): boolean {
  return (
    STATIC_TYPES.has(entry.type) && entry.status !== undefined && !failed(entry)
  );
}
