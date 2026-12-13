// The approval window for javascript_tool in "ask" mode: opens it for one run, ties the user's
// answer to that run, and closes it. approval.ts keeps the waiting requests; page.ts is the page.
// The window is an extension window of its own, never a tab in the "MCP Browser" group, so no
// tool can reach it (checkInGroup): only the user can press Allow.

import { log, shortId } from "../shared/log.js";
import { deniedError, requestFor, settle, waitForAnswer } from "./approval.js";
import type { ApprovalMessage } from "./approval.js";

/**
 * Longest the user has to answer. With the 45 s JavaScript limit (tools/page/javascript.ts) one run fits in the
 * 120 s call budget (calls.ts) when the call did not wait in the queue first.
 */
const APPROVAL_TIME_LIMIT_MS = 60_000;
const PAGE = "pages/approve.html";

/** Request id by approval window id, so closing the window counts as an answer. */
const requestsByWindow = new Map<number, string>();

/**
 * Shows `code` and the tab's `url` to the user and returns once they press Allow. Throws
 * JS_DENIED when they press Deny, close the window, or do not answer in time.
 * The wait ends by `deadline`, the end of the call's budget: an Allow after the call was
 * abandoned would run code that nobody is waiting for.
 */
export async function askToRunJavaScript(
  url: string,
  code: string,
  deadline: number,
): Promise<void> {
  const id = crypto.randomUUID();
  const answer = waitForAnswer(
    id,
    url,
    code,
    Math.min(APPROVAL_TIME_LIMIT_MS, deadline - Date.now()),
  );
  let windowId: number | undefined;
  try {
    const window = await chrome.windows.create({
      type: "popup",
      url: chrome.runtime.getURL(`${PAGE}?id=${id}`),
      // Focused, unlike the agent's windows (tabs.ts): the user has to see it to answer.
      focused: true,
      width: 560,
      height: 560,
    });
    windowId = window?.id;
  } catch (error) {
    settle(id, "closed");
    throw error;
  }
  if (windowId !== undefined) {
    requestsByWindow.set(windowId, id);
  }

  const result = await answer;
  log(`[askToRunJavaScript:] approval ${shortId(id)}: ${result}`);
  if (windowId !== undefined) {
    requestsByWindow.delete(windowId);
    // Already gone when the user closed it, or when the page closed itself after a click.
    chrome.windows.remove(windowId).catch(() => undefined);
  }
  if (result !== "allow") {
    throw deniedError(result);
  }
}

/** chrome.windows.onRemoved: closing the approval window refuses the run. */
export function onApprovalWindowRemoved(windowId: number): void {
  const id = requestsByWindow.get(windowId);
  if (id !== undefined) {
    settle(id, "closed");
  }
}

/**
 * chrome.runtime.onMessage: the approval page fetches its request, then sends the user's answer.
 * Only the approval page is heard. Each request id is random and given only to the window opened
 * for it, so an answer cannot reach another run. Always responds, so the page's sendMessage
 * resolves instead of failing for lack of a reply.
 */
export function onApprovalMessage(
  message: ApprovalMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
): void {
  if (!sender.url?.startsWith(chrome.runtime.getURL(PAGE))) {
    return;
  }
  if (message.type === "approval-request") {
    sendResponse(requestFor(message.id) ?? null);
    return;
  }
  if (message.type === "approval-answer") {
    settle(message.id, message.allow ? "allow" : "deny");
  }
  sendResponse(null);
}
