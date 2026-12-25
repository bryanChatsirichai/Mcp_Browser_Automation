// The extension's isolated world in a tab's page: a JavaScript space of its own that shares the
// page's DOM but not its globals, so the page's scripts can neither see nor change what runs
// there. Puppeteer and Playwright run their internal scripts the same way.
//
// Used by wait-for.ts for wait_for's probe (design: docs/Status/How-it-works/auto-wait.md) and by
// input/file-upload.ts for its file window.
//
// Chrome keeps one world per name (Blink's EnsureInspectorIsolatedWorldWithName), so
// Page.createIsolatedWorld returns the same world on every call, in the document the tab shows
// now: state a script leaves on globalThis lasts until the page navigates, and no context id
// needs caching. Runtime.enable is not used here: anti-bot services detect it, and the context id
// comes from Page.createIsolatedWorld instead. Only read_console_messages turns it on, for the
// moment of a read (inspect/inspect.ts).

import { sendCdpCommand } from "../../cdp/cdp.js";
import { checkUrl } from "../../policy/policy.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { currentUrl } from "../tabs/tabs.js";

const WORLD_NAME = "MCP Browser";

/**
 * Calls `fn`, the source of a function that uses nothing outside itself, with `args` in the
 * extension's world on the tab's page, and returns its JSON value.
 * The tab's URL is checked against the site policy before and after the call, because a page
 * can move to a blocked site while a tool waits on it: BLOCKED is thrown, and nothing runs on
 * or is returned from a blocked page. Also throws SCRIPT_ERROR when `fn` throws, and CDP_ERROR
 * when the page goes away during the call.
 */
export async function callInWorld(
  tabId: number,
  policy: SitePolicy,
  fn: string,
  ...args: unknown[]
): Promise<unknown> {
  await checkTabUrl(tabId, policy);
  const executionContextId = await isolatedWorld(tabId);
  const { result, exceptionDetails } = await sendCdpCommand(
    tabId,
    "Runtime.callFunctionOn",
    {
      functionDeclaration: fn,
      executionContextId,
      // Passed as values, never pasted into the source, so text from the model cannot become code.
      // Never pass null: chrome.debugger strips null from command params (its schema does not
      // set preserveNull), so { value: null } reaches the page as undefined.
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    },
  );
  if (exceptionDetails) {
    throw new ToolError(
      "SCRIPT_ERROR",
      `The extension's page script failed: ${exceptionDetails.text}`,
    );
  }
  await checkTabUrl(tabId, policy);
  return result.value;
}

/** The execution context id of the extension's world in the document the tab shows now. */
export async function isolatedWorld(tabId: number): Promise<number> {
  const { frameTree } = await sendCdpCommand(tabId, "Page.getFrameTree");
  const { executionContextId } = await sendCdpCommand(
    tabId,
    "Page.createIsolatedWorld",
    { frameId: frameTree.frame.id, worldName: WORLD_NAME },
  );
  return executionContextId;
}

/** Checks the tab's URL against the policy, as checkToolCall does. */
async function checkTabUrl(tabId: number, policy: SitePolicy): Promise<void> {
  checkUrl(currentUrl(await chrome.tabs.get(tabId)), policy);
}
