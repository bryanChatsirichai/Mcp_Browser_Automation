// The extension half of each tool: runTool, which runs checkToolCall and then the tool's
// handler. relay/mcp/tools.ts holds each tool's description and argument schema, and checks the
// arguments before they reach these handlers.
//
// The handlers call into:
//   tabs/     the "MCP Browser" tab group: open, close and navigate its tabs
//   page/     reading, searching and acting on the page: text, refs, screenshots, JavaScript
//   input/    mouse and keyboard, and the file window for uploads
//   inspect/  the page's console messages and network requests
//   downloads/  the files the agent's tabs download, and save_page_as_pdf
//   wait/     auto-wait after an action (runTool), and wait_for
// The files that make no `chrome` calls (axtree, find, frame, messages, redact, the injected/ folders)
// are loaded by the tests; keep it that way.
//
// Native dialogs (../cdp/dialogs.ts): checkToolCall refuses a tab paused on one, runTool races
// each tool against one opening, and handle_dialog answers it.
// javascript_tool follows the user's JavaScript setting: checkToolCall refuses it when off, and in
// "ask" mode runTool waits for the user's Allow in the approval window (../approval/).

import {
  deniedError,
  javascriptOffError,
  sameOrigin,
} from "../approval/approval.js";
import { askToRunJavaScript } from "../approval/window.js";
import { sendCdpCommand, whileDrawing } from "../cdp/cdp.js";
import {
  checkNoDialog,
  dialogClosed,
  openDialog,
  raceDialog,
} from "../cdp/dialogs.js";
import { addScheme, checkUrl } from "../policy/policy.js";
import { ToolError } from "../shared/errors.js";
import { log } from "../shared/log.js";
import type {
  ComputerArgs,
  CheckDownloadsArgs,
  FileUploadArgs,
  FindArgs,
  FormInputArgs,
  GetPageTextArgs,
  HandleDialogArgs,
  JavascriptToolArgs,
  NavigateArgs,
  ReadConsoleMessagesArgs,
  ReadNetworkRequestsArgs,
  ReadPageArgs,
  SavePageAsPdfArgs,
  TabCloseArgs,
  TabsListArgs,
  ToolName,
} from "../shared/protocol.js";
import { loadSettings } from "../shared/settings.js";
import type { Settings } from "../shared/settings.js";
import { sleep } from "../shared/sleep.js";
import { listDownloads, newDownloads } from "./downloads/downloads.js";
import { savePdf } from "./downloads/pdf.js";
import { uploadFile } from "./input/file-upload.js";
import {
  click,
  cssPointOf,
  drag,
  hover,
  pressKeys,
  scroll,
  typeText,
} from "./input/input.js";
import type { CssPoint } from "./input/input.js";
import { readConsoleMessages, readNetworkRequests } from "./inspect/inspect.js";
import { runJavaScript } from "./page/javascript.js";
import {
  findInPage,
  readPage,
  refPoint,
  scrollToRef,
  setFormValue,
} from "./page/refs.js";
import { captureViewport } from "./page/screenshot.js";
import { getPageText } from "./page/text.js";
import { withAutoWait } from "./wait/autowait.js";
import { waitForText } from "./wait/wait-for.js";
import {
  checkInGroup,
  closeTab,
  currentUrl,
  ensureGroup,
  goThroughHistory,
  groupTabs,
  navigateTab,
  openTab,
  tabContext,
} from "./tabs/tabs.js";

/**
 * Runs the handler whose name matches `tool`, after checkToolCall, and returns its data.
 * `deadline` is when the caller stops waiting for this call (ms since the epoch).
 */
export async function runTool(
  tool: string,
  args: Record<string, unknown>,
  deadline: number,
): Promise<object> {
  const handler = Object.hasOwn(handlers, tool)
    ? handlers[tool as ToolName]
    : undefined;
  if (!handler) {
    throw new ToolError(
      "UNKNOWN_TOOL",
      `This browser does not support the tool "${tool}". Update the extension.`,
    );
  }
  const settings = await checkToolCall(tool as ToolName, args);
  if (tool === "javascript_tool" && settings.javascriptMode === "ask") {
    await askBeforeRunning(args as unknown as JavascriptToolArgs, deadline);
  }
  log(`[flow] extension -> browser: ${tool}`);
  // An action that can change the page waits for it after acting (wait/autowait.ts).
  // The action that opens a dialog waits for the paused page, so return the dialog instead. That
  // includes handle_dialog: a dialog that opens after it answers one is returned at once.
  const { tabId } = args;
  const run = () =>
    withAutoWait(tool, args, deadline, () => handler(args, deadline));
  // tab_close needs no drawing, and must not attach to a tab only to close it.
  const data =
    typeof tabId !== "number"
      ? await run()
      : await raceDialog(tabId, () =>
          tool === "tab_close" ? run() : whileDrawing(tabId, run),
        );
  log(`[flow] browser -> extension: ${tool} done`);
  // Not only after a click: a site can take seconds to prepare a file, so a download is mentioned
  // in the first result after it starts, whichever tool that is.
  const downloads = await newDownloads();
  return downloads.length > 0 ? { ...data, newDownloads: downloads } : data;
}

/** The tools that work without a tabId. Any other must name its tab, or it is refused. */
const TAB_OPTIONAL: ReadonlySet<ToolName> = new Set<ToolName>([
  "tabs_list",
  "tab_open",
  "navigate",
  "check_downloads",
]);

/**
 * The per-call guard run before every handler: refuses javascript_tool while the user has it
 * off (JS_OFF), a missing or malformed tabId (BAD_ARGS), a tab outside the group (NOT_IN_GROUP),
 * and a URL the site policy blocks (BLOCKED), either the URL navigate loads or the page the tab
 * is on now. Returns the settings it checked against.
 */
async function checkToolCall(
  tool: ToolName,
  args: Record<string, unknown>,
): Promise<Settings> {
  const settings = await loadSettings();

  if (tool === "javascript_tool" && settings.javascriptMode === "off") {
    throw javascriptOffError();
  }

  // navigate: check where the tab is going. It names the URL, so it can be checked before loading.
  // Back and forward are checked in goThroughHistory, once the history entry's URL is known.
  if (tool === "navigate" && !isHistoryStep(args.url)) {
    checkUrl(addScheme(String(args.url)), settings);
  }

  if (args.tabId === undefined && TAB_OPTIONAL.has(tool)) {
    return settings;
  }
  // The relay's schemas refuse this first. Checked here too, because the checks below need a tab.
  if (typeof args.tabId !== "number") {
    throw new ToolError(
      "BAD_ARGS",
      `${tool} needs tabId to be a tab's number, from tabs_list.`,
    );
  }
  const tab = await checkInGroup(args.tabId);

  // A paused page would make the tool hang. handle_dialog answers the dialog, and tab_close
  // stays available as a way out.
  if (tool !== "handle_dialog" && tool !== "tab_close") {
    checkNoDialog(args.tabId);
  }

  // Every other tool: check where the tab is now. Pages redirect and links get clicked, so the
  // live URL is re-checked on every call. tab_close skips it, so the agent can always close its tab.
  if (tool !== "navigate" && tool !== "tab_close") {
    checkUrl(currentUrl(tab), settings);
  }
  return settings;
}

/**
 * "ask" mode: returns once the user presses Allow in the approval window, else throws JS_DENIED.
 * The wait can last a minute, so the call is checked again afterwards: the setting, the tab, an
 * open dialog or the site may have changed meanwhile, and the user approved the code for the
 * site they were shown.
 */
async function askBeforeRunning(
  { tabId, text }: JavascriptToolArgs,
  deadline: number,
): Promise<void> {
  const shownUrl = currentUrl(await checkInGroup(tabId));
  await askToRunJavaScript(shownUrl, text, deadline);
  await checkToolCall("javascript_tool", { tabId });
  if (!sameOrigin(shownUrl, currentUrl(await checkInGroup(tabId)))) {
    throw deniedError("site-changed");
  }
}

/** Returns plain data; the relay turns it into JSON text for the model. `deadline` is runTool's. */
type Handler = (
  args: Record<string, unknown>,
  deadline: number,
) => Promise<object>;

const handlers: Record<ToolName, Handler> = {
  async tabs_list(args) {
    const { createIfEmpty } = args as TabsListArgs;
    return tabContext(createIfEmpty ? await ensureGroup() : await groupTabs());
  },

  async tab_open() {
    const tab = await openTab();
    return { tabId: tab.id, ...(await tabContext(await groupTabs())) };
  },

  async tab_close(args) {
    const { tabId } = args as unknown as TabCloseArgs;
    await closeTab(tabId);
    return { closedTabId: tabId, ...(await tabContext(await groupTabs())) };
  },

  async navigate(args) {
    const { url, tabId } = args as unknown as NavigateArgs;
    const historyStep = isHistoryStep(url);
    if (historyStep && tabId === undefined) {
      throw new ToolError(
        "BAD_ARGS",
        `navigate "${url}" needs tabId: the tab whose history to use.`,
      );
    }
    // Defaults to the group's first tab; the returned tabId tells the model which one.
    const id = tabId ?? (await ensureGroup())[0].id!;
    const { tab, stillLoading } = historyStep
      ? await goThroughHistory(id, url)
      : await navigateTab(id, addScheme(url));
    return {
      tabId: id,
      url: currentUrl(tab),
      stillLoading,
      ...(await tabContext(await groupTabs())),
    };
  },

  async get_page_text(args) {
    const { tabId, offset } = args as unknown as GetPageTextArgs;
    return { tabId, ...(await getPageText(tabId, offset)) };
  },

  async read_console_messages(args) {
    const consoleArgs = args as unknown as ReadConsoleMessagesArgs;
    return readConsoleMessages(consoleArgs.tabId, consoleArgs);
  },

  async read_network_requests(args) {
    const networkArgs = args as unknown as ReadNetworkRequestsArgs;
    return readNetworkRequests(networkArgs.tabId, networkArgs);
  },

  async read_page(args) {
    const { tabId, ...options } = args as unknown as ReadPageArgs;
    return { tabId, tree: await readPage(tabId, options) };
  },

  async find(args) {
    const { tabId, query, refId } = args as unknown as FindArgs;
    if (!query.trim()) {
      throw new ToolError(
        "BAD_ARGS",
        'find needs query: the words to look for, such as "add to cart".',
      );
    }
    return { tabId, ...(await findInPage(tabId, query, refId)) };
  },

  async computer(args, deadline) {
    const {
      action,
      tabId,
      scale,
      region,
      duration,
      coordinate,
      startCoordinate,
      text,
      textGone,
      timeout,
      submitKey,
      keys,
      scrollDirection,
      scrollAmount,
      ref,
    } = args as unknown as ComputerArgs;
    // The relay's schema cannot make an argument required for one action alone, so the
    // per-action arguments are checked here.
    switch (action) {
      case "left_click":
      case "right_click":
      case "double_click":
      case "triple_click":
        await click(
          tabId,
          await targetOf(tabId, action, coordinate, ref),
          action,
        );
        return { tabId };
      case "left_click_drag":
        if (startCoordinate === undefined || coordinate === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            "left_click_drag needs startCoordinate, where to press, and coordinate, where to let go: both [x, y] in the full frame.",
          );
        }
        await drag(
          tabId,
          await cssPointOf(tabId, startCoordinate),
          await cssPointOf(tabId, coordinate),
        );
        return { tabId };
      case "hover":
        await hover(tabId, await targetOf(tabId, action, coordinate, ref));
        return { tabId };
      case "wait":
        if (duration === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            "wait needs duration: the seconds to pause, up to 10.",
          );
        }
        await sleep(duration * 1000);
        return { tabId };
      case "wait_for": {
        // Refused when both or neither are given, or when blank: blank text would match every
        // page at once.
        const awaited = text ?? textGone;
        if (
          (text === undefined) === (textGone === undefined) ||
          !awaited?.trim()
        ) {
          throw new ToolError(
            "BAD_ARGS",
            "wait_for needs exactly one of text (wait until it appears) or textGone (wait until it disappears), not blank.",
          );
        }
        const gone = textGone !== undefined;
        return { tabId, ...(await waitForText(tabId, awaited, gone, timeout)) };
      }
      case "type_text":
        if (text === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            "type_text needs text: the text to type where the cursor is.",
          );
        }
        await typeText(tabId, text, deadline, submitKey);
        return { tabId };
      case "press_key":
        if (keys === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            'press_key needs keys, such as "Enter" or "ctrl+a".',
          );
        }
        await pressKeys(tabId, keys, deadline);
        return { tabId };
      case "scroll": {
        if (scrollDirection === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            'scroll needs scrollDirection: "up", "down", "left" or "right".',
          );
        }
        const point = await targetOf(tabId, action, coordinate, ref);
        await scroll(tabId, point, scrollDirection, scrollAmount ?? 3);
        return { tabId };
      }
      case "scroll_to":
        if (ref === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            "scroll_to needs ref, an element's ref from find or read_page. To scroll by an amount use scroll.",
          );
        }
        await scrollToRef(tabId, ref);
        return { tabId };
      case "screenshot":
        return { tabId, ...(await captureViewport(tabId, scale)) };
      case "zoom":
        if (region === undefined) {
          throw new ToolError(
            "BAD_ARGS",
            "zoom needs region: [x0, y0, x1, y1], the area to enlarge, in the full frame.",
          );
        }
        return { tabId, ...(await captureViewport(tabId, scale, region)) };
      default: {
        // Every action has a case above. One added to ComputerArgs without a case makes this a
        // compile error, and a call the relay let through anyway is refused instead of guessed at.
        const unhandled: never = action;
        throw new ToolError(
          "BAD_ARGS",
          `Unknown computer action "${String(unhandled)}".`,
        );
      }
    }
  },

  async form_input(args) {
    const { tabId, ref, value } = args as unknown as FormInputArgs;
    return { tabId, ref, value: await setFormValue(tabId, ref, value) };
  },

  async file_upload(args, deadline) {
    const { tabId, ref } = args as unknown as FileUploadArgs;
    return { tabId, ...(await uploadFile(tabId, ref, deadline)) };
  },

  async check_downloads(args, deadline) {
    const { wait } = args as CheckDownloadsArgs;
    return listDownloads(wait ?? false, deadline);
  },

  async save_page_as_pdf(args, deadline) {
    const { tabId } = args as unknown as SavePageAsPdfArgs;
    const { title } = await chrome.tabs.get(tabId);
    return { tabId, ...(await savePdf(tabId, title ?? "", deadline)) };
  },

  async javascript_tool(args) {
    const { tabId, text } = args as unknown as JavascriptToolArgs;
    return { tabId, result: await runJavaScript(tabId, text) };
  },

  async handle_dialog(args) {
    const { tabId, accept, promptText } = args as unknown as HandleDialogArgs;
    const dialog = openDialog(tabId);
    // Sent even with no record: after a service worker restart the record is lost while the
    // dialog stays open. With no dialog, Chrome refuses the command and it fails as CDP_ERROR.
    await sendCdpCommand(tabId, "Page.handleJavaScriptDialog", {
      accept,
      // As when a person presses OK: without new text, the page gets what it had filled in.
      promptText: promptText ?? dialog?.defaultPrompt,
    });
    dialogClosed(tabId);
    return { tabId, accepted: accept, dialog };
  },
};

/** The point a click, hover or scroll acts on: from coordinate or from ref, exactly one. */
async function targetOf(
  tabId: number,
  action: string,
  coordinate: [number, number] | undefined,
  ref: string | undefined,
): Promise<CssPoint> {
  if (coordinate !== undefined && ref === undefined) {
    return cssPointOf(tabId, coordinate);
  }
  if (ref !== undefined && coordinate === undefined) {
    return refPoint(tabId, ref);
  }
  const problem = coordinate === undefined ? "got neither" : "got both";
  throw new ToolError(
    "BAD_ARGS",
    `${action} needs exactly one of coordinate: [x, y] in the full frame, or ref from read_page; ${problem}.`,
  );
}

function isHistoryStep(url: unknown): url is "back" | "forward" {
  return url === "back" || url === "forward";
}
