// The downloads that the agent's tabs started. Chrome's downloads API does not say which tab a
// download came from, so tools/downloads/ asks here before it treats one as the agent's; any other
// is the user's own. cdp.ts feeds in the page events. Pure, so the tests can load this file.

import type { Protocol } from "devtools-protocol/types/protocol.js";

/** Chrome reports a download's own event and its item within milliseconds of each other. */
const DOWNLOAD_MS = 10_000;
/** A new tab becomes a download only once the server has answered, which can take long. */
const NEW_TAB_MS = 120_000;

interface Start {
  tabId: number;
  url: string;
  /** From a link that opens a new tab: that tab is not attached yet, so only its URL is known. */
  newTab: boolean;
  at: number;
}

let starts: Start[] = [];

/** Takes the page events that can start a download, from a tab or an iframe session; ignores others. */
export function trackDownloadStart(
  tabId: number,
  method: string,
  params: object | undefined,
): void {
  if (method === "Page.downloadWillBegin" || method === "Page.windowOpen") {
    const { url } = params as Protocol.Page.DownloadWillBeginEvent;
    starts = starts.filter(isRecent);
    starts.push({
      tabId,
      url,
      newTab: method === "Page.windowOpen",
      at: Date.now(),
    });
  }
}

/**
 * The agent's tab that started this download, or undefined when none did. Each start counts once,
 * so a later download of the same URL by the user is not taken for the agent's.
 * `url` is where the download was asked for, `finalUrl` where redirects led.
 */
export function takeDownloadStart(item: {
  url: string;
  finalUrl: string;
}): number | undefined {
  const matches = (newTab: boolean, url: string) =>
    starts.findIndex(
      (start) =>
        start.newTab === newTab && start.url === url && isRecent(start),
    );
  let index = matches(false, item.finalUrl);
  if (index < 0) {
    index = matches(true, item.url);
  }
  return index < 0 ? undefined : starts.splice(index, 1)[0].tabId;
}

function isRecent({ newTab, at }: Start): boolean {
  return Date.now() - at < (newTab ? NEW_TAB_MS : DOWNLOAD_MS);
}
