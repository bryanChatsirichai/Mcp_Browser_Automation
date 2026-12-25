// The inspect tools, read_console_messages and read_network_requests. The shaping, the request list
// and the hiding of secrets are in pure files (messages.ts, ../../cdp/network-log.ts, redact.ts),
// so this file only talks to Chrome.
// Design: docs/Status/How-it-works/inspect.md.

import type { Protocol } from "devtools-protocol/types/protocol.js";
import { sendCdpCommand, tapEvents } from "../../cdp/cdp.js";
import {
  findRequest,
  listRequests,
  missingReplyReason,
  requestLine,
} from "../../cdp/network-log.js";
import type { RequestEntry } from "../../cdp/network-log.js";
import { ToolError } from "../../shared/errors.js";
import type {
  ReadConsoleMessagesArgs,
  ReadNetworkRequestsArgs,
} from "../../shared/protocol.js";
import {
  fromConsoleCall,
  fromException,
  fromLogEntry,
  selectMessages,
} from "./messages.js";
import type { ConsoleMessage } from "./messages.js";
import {
  HIDDEN,
  hideBody,
  hideHeaders,
  hideSecretValues,
  hideUrl,
  isLoginUrl,
} from "./redact.js";

/** Reply text per call, about 2,500 tokens; `offset` reads the rest. */
const REPLY_CHARS = 10_000;
/** What the page sent is usually a small form or JSON. */
const SENT_CHARS = 2_000;
/** One request's URL in full view; the list cuts it shorter (network-log.ts). */
const URL_CHARS = 2_000;

/**
 * The current page's console messages, JavaScript errors and Chrome's warnings.
 *
 * Runtime is left off between reads, because sites can detect it. Chrome keeps the page's
 * messages anyway and replays them all when Runtime and Log are turned on, so each read turns
 * both on, collects the replay and turns both off again. Nothing is kept between calls.
 */
export async function readConsoleMessages(
  tabId: number,
  args: ReadConsoleMessagesArgs,
): Promise<object> {
  const collected: ConsoleMessage[] = [];
  const untap = tapEvents(tabId, (method, params) => {
    if (method === "Runtime.consoleAPICalled") {
      collected.push(
        fromConsoleCall(params as Protocol.Runtime.ConsoleAPICalledEvent),
      );
    } else if (method === "Runtime.exceptionThrown") {
      collected.push(
        fromException(params as Protocol.Runtime.ExceptionThrownEvent),
      );
    } else if (method === "Log.entryAdded") {
      collected.push(fromLogEntry(params as Protocol.Log.EntryAddedEvent));
    }
  });
  try {
    await sendCdpCommand(tabId, "Runtime.enable");
    await sendCdpCommand(tabId, "Log.enable");
  } finally {
    // Always turned off, even after a failure: Runtime left on would mark the tab for the rest of
    // the session. The tap is removed only after the replies, so replayed events that Chrome
    // delivers after its reply to enable are still collected.
    await sendCdpCommand(tabId, "Runtime.disable").catch(() => undefined);
    await sendCdpCommand(tabId, "Log.disable").catch(() => undefined);
    untap();
  }
  // Console lines have no field names, so only secret-shaped values can be found in them.
  return { tabId, ...selectMessages(collected, args, hideSecretValues) };
}

/**
 * Without `requestId`: the tab's requests, one line each. With it: that request in full, its
 * headers, what the page sent and the reply, with secrets hidden. The list comes from the notes
 * recorded as requests happen (network-log.ts); the reply is asked of Chrome only here.
 */
export async function readNetworkRequests(
  tabId: number,
  args: ReadNetworkRequestsArgs,
): Promise<object> {
  if (args.requestId === undefined) {
    const { total, requests, hiddenStatic } = listRequests(
      tabId,
      args,
      hideUrl,
    );
    return { tabId, total, requests, ...hiddenStaticNote(hiddenStatic) };
  }
  const entry = findRequest(tabId, args.requestId);
  if (!entry) {
    throw new ToolError(
      "BAD_ARGS",
      `#${args.requestId} is not in the list for tab ${tabId}. Call read_network_requests ` +
        "without requestId for the list.",
    );
  }
  return {
    tabId,
    request: requestLine(entry, hideUrl, URL_CHARS),
    ...(entry.statusText ? { statusText: entry.statusText } : {}),
    requestHeaders: hideHeaders(entry.requestHeaders),
    ...(entry.hasPostData ? { requestBody: await sentBody(tabId, entry) } : {}),
    ...(entry.responseHeaders
      ? { responseHeaders: hideHeaders(entry.responseHeaders) }
      : {}),
    ...(await reply(tabId, entry, args.offset ?? 0)),
  };
}

/** A note on the successful static requests left out of the list, when there are any. */
function hiddenStaticNote(count: number): { note?: string } {
  if (count === 0) {
    return {};
  }
  return {
    note:
      `${count} successful images, fonts, style sheets and scripts are not shown; ` +
      "set all to see them.",
  };
}

/**
 * What the page sent. On a login address all of it is hidden: passwords travel there under any
 * field name. Elsewhere it is hidden by name and value, then cut.
 */
async function sentBody(tabId: number, entry: RequestEntry): Promise<string> {
  if (isLoginUrl(entry.url)) {
    return HIDDEN;
  }
  try {
    const { postData } = await sendCdpCommand(
      tabId,
      "Network.getRequestPostData",
      { requestId: entry.chromeId },
    );
    return hideBody(
      postData,
      header(entry.requestHeaders, "content-type"),
    ).slice(0, SENT_CHARS);
  } catch {
    return "[no longer kept by Chrome]";
  }
}

/** The reply, from Chrome's buffer: hidden whole, then one part of it from `offset`. */
async function reply(
  tabId: number,
  entry: RequestEntry,
  offset: number,
): Promise<Record<string, unknown>> {
  if (!entry.done || entry.failure) {
    return { note: missingReplyReason(entry) };
  }
  let body: string;
  let base64Encoded: boolean;
  try {
    ({ body, base64Encoded } = await sendCdpCommand(
      tabId,
      "Network.getResponseBody",
      { requestId: entry.chromeId },
    ));
  } catch {
    return { note: missingReplyReason(entry) };
  }
  if (base64Encoded) {
    // Base64 spends 4 characters on every 3 bytes.
    const bytes = Math.floor((body.length * 3) / 4);
    return { note: `binary reply, ${bytes} bytes, not shown` };
  }
  const text = hideBody(
    body,
    header(entry.responseHeaders ?? {}, "content-type"),
  );
  const end = offset + REPLY_CHARS;
  return {
    responseBody: text.slice(offset, end),
    ...(end < text.length ? { nextOffset: end } : {}),
  };
}

/** A header's value, whatever capitals the server used for its name. */
function header(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const found = Object.keys(headers).find((key) => key.toLowerCase() === name);
  return found === undefined ? undefined : headers[found];
}
