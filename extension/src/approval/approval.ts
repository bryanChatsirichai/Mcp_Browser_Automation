// Approval of javascript_tool runs in "ask" mode (JavaScriptMode in settings.ts): the requests
// waiting on the user, and the errors the model gets when a run is refused.
// Pure: window.ts opens the approval window and feeds the user's answers in, so the tests can
// load this file.
//
// One request: waitForAnswer registers it → the approval page (page.ts) fetches it with
// requestFor and shows it → a click, the window closing or the time limit settles it.
// The first answer wins; the request is then forgotten, so a late Allow runs nothing.

import { ToolError } from "../shared/errors.js";

/** What ended the wait. Only "allow" runs the code. */
export type Answer = "allow" | "deny" | "closed" | "timeout";

/** Why a run was refused: the user's answer, or the tab leaving the site the user was shown. */
export type Refusal = Exclude<Answer, "allow"> | "site-changed";

/** What the approval page shows. */
export interface ApprovalRequest {
  /** The tab's URL when the window opened. The page sets it, so it is shown as text only. */
  url: string;
  /** The model's code, exactly as it will run. */
  code: string;
  /** When the wait ends with "timeout", in ms since the epoch, for the page's countdown. */
  deadline: number;
}

/** From the approval page to the worker, with chrome.runtime.sendMessage. */
export type ApprovalMessage =
  | { type: "approval-request"; id: string }
  | { type: "approval-answer"; id: string; allow: boolean };

interface Pending {
  request: ApprovalRequest;
  settle: (answer: Answer) => void;
}

/** Requests waiting for an answer, by request id. */
const pending = new Map<string, Pending>();

/** Resolves with the first answer settle() gives for `id`, or "timeout" after `ms`. */
export function waitForAnswer(
  id: string,
  url: string,
  code: string,
  ms: number,
): Promise<Answer> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish("timeout"), ms);
    function finish(answer: Answer): void {
      clearTimeout(timer);
      pending.delete(id);
      resolve(answer);
    }
    pending.set(id, {
      request: { url, code, deadline: Date.now() + ms },
      settle: finish,
    });
  });
}

/** The request waiting under `id`; undefined once answered, and for an id never asked. */
export function requestFor(id: string): ApprovalRequest | undefined {
  return pending.get(id)?.request;
}

/** Answers the request waiting under `id`. Ignored when there is none. */
export function settle(id: string, answer: Answer): void {
  pending.get(id)?.settle(answer);
}

const DO_NOT_RETRY =
  "Tell the user. Do not run the same code again unless the user asks, and do not work around it with other tools.";

const REFUSAL_TEXT: Record<Refusal, string> = {
  deny: "The user pressed Deny",
  closed: "The user closed the approval window",
  timeout: "The user did not answer in time",
  "site-changed":
    "The tab left the site the user was shown while waiting for the answer",
};

/** JS_DENIED: the user did not approve this run, or the approval no longer fits the tab. */
export function deniedError(reason: Refusal): ToolError {
  return new ToolError(
    "JS_DENIED",
    `${REFUSAL_TEXT[reason]}, so the code was not run. ${DO_NOT_RETRY}`,
  );
}

/**
 * JS_OFF: the user set javascript_tool to Never in the popup. The model passes the option names
 * on to the user, so they must match popup.html.
 */
export function javascriptOffError(): ToolError {
  return new ToolError(
    "JS_OFF",
    'The user set "Run code on websites" in the Browser Bridge popup to "Never", so javascript_tool cannot run. ' +
      'Tell the user: to use it, they choose "Ask me first" or "Always allow" under "Run code on websites" in the popup. ' +
      "Until then, do not work around it with other tools.",
  );
}

/**
 * True when both URLs are on the same site: the same scheme, host and port (their origin), which
 * decides whose cookies and login the code runs with. URLs without an origin, such as
 * about:blank, match only when equal. A value that is not a URL matches nothing.
 */
export function sameOrigin(a: string, b: string): boolean {
  try {
    const [first, second] = [new URL(a), new URL(b)];
    return first.origin === "null" || second.origin === "null"
      ? a === b
      : first.origin === second.origin;
  } catch {
    return false;
  }
}
