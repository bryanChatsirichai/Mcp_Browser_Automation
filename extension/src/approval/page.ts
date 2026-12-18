// The approval window's page (pages/approve.html), opened by window.ts for one javascript_tool run
// in "ask" mode. It shows the site and the exact code, and sends the user's answer to the worker.
// Allow starts disabled (also in the HTML, in case this script fails) and Deny has focus: the
// window takes focus when it opens, so a key the user was pressing elsewhere must not approve.

import type { ApprovalMessage, ApprovalRequest } from "./approval.js";

/** How long Allow stays disabled after the window opens. */
const ALLOW_DELAY_MS = 1_000;

const id = new URLSearchParams(location.search).get("id") ?? "";
const titleText = document.querySelector<HTMLElement>("#title")!;
const siteText = document.querySelector<HTMLElement>("#site")!;
const urlText = document.querySelector<HTMLElement>("#url")!;
const codeText = document.querySelector<HTMLElement>("#code")!;
const countdown = document.querySelector<HTMLElement>("#countdown")!;
const allowButton = document.querySelector<HTMLButtonElement>("#allow")!;
const denyButton = document.querySelector<HTMLButtonElement>("#deny")!;

const request = await chrome.runtime.sendMessage<
  ApprovalMessage,
  ApprovalRequest | null
>({ type: "approval-request", id });
if (request) {
  show(request);
} else {
  end("This request is no longer waiting. Close this window.");
}

function show(request: ApprovalRequest): void {
  // textContent, never HTML: the URL comes from the page and the code from the model.
  titleText.textContent = `Let the agent run code on ${hostOf(request.url)}?`;
  siteText.textContent = originOf(request.url);
  urlText.textContent = request.url || "(blank page)";
  codeText.textContent = request.code;
  allowButton.addEventListener("click", () => void answer(true));
  denyButton.addEventListener("click", () => void answer(false));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      void answer(false);
    }
  });
  denyButton.focus();
  setTimeout(() => (allowButton.disabled = false), ALLOW_DELAY_MS);
  tick(request.deadline);
}

/** Updates the countdown every quarter second until the deadline. */
function tick(deadline: number): void {
  const seconds = Math.ceil((deadline - Date.now()) / 1000);
  if (seconds <= 0) {
    // The worker refuses the run and closes the window; this covers a worker that is gone.
    end("No answer in time: the code was not run.");
    return;
  }
  countdown.textContent = `Denied automatically in ${seconds} s`;
  setTimeout(() => tick(deadline), 250);
}

async function answer(allow: boolean): Promise<void> {
  // end() disables both buttons, so only the first answer is sent (a double click, or Escape
  // after a click, does nothing).
  if (denyButton.disabled) {
    return;
  }
  end(allow ? "Allowed." : "Denied.");
  await chrome.runtime.sendMessage<ApprovalMessage>({
    type: "approval-answer",
    id,
    allow,
  });
  window.close();
}

/** Shows `message` and disables both buttons for good. */
function end(message: string): void {
  countdown.textContent = message;
  allowButton.disabled = true;
  denyButton.disabled = true;
}

/** "example.com" for a page on it, for the title; "this site" when the URL has no host. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || "this site";
  } catch {
    return "this site";
  }
}

/** "https://example.com" for a page on it; the URL itself when it has no origin. */
function originOf(url: string): string {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? url : origin;
  } catch {
    return url || "(blank page)";
  }
}
