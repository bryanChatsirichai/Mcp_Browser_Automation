// Auto-wait: an action that can change the page waits until the page is done reacting, so the
// model's next step sees the result instead of guessing with computer wait.
// Design: docs/Status/How-it-works/auto-wait.md.
//
// runTool runs every tool through withAutoWait, inside raceDialog. For an action in WAITS_AFTER:
//   watchTab   starts listening before the action, so a fast page load or request is not missed
//   the action runs, unchanged
//   autoWait   1. waits while a page load is in progress (one starting at any point counts)
//              2. waits for the main frame's data requests the action started, or that start
//                 within REQUEST_WINDOW_MS after it, to get their answers (cdp/requests.ts)
//              3. after LOOK_MS, waits for QUIET_MS with no change on the page, counted by
//                 injected/probe.ts in the extension's isolated world, and in the iframe the
//                 action's ref is in; after typing, for at least TYPING_MS in all
//              A load or request that starts during step 3 sends it back to waiting.
// It ends at MAX_WAIT_MS or the call's deadline, and early on a dialog, a detached debugger, a
// blocked site or a failed probe: auto-wait is best effort, so the action's result always comes
// back, with a note when the page was still busy, and pageBusy when a load or a request was
// still open, which makes a batch stop there (relay/mcp/batch.ts). A navigate that reached its own
// limit is not waited for again, and is pageBusy too.
// The result also lists, as newTabs, the tabs that opened in the group meanwhile (a target="_blank"
// link, window.open), since the action's own tab may show no change. A pop-up window, such as a
// login, opens outside the group, so the result only says that it is there, for the user.

import {
  attachCdp,
  isAttached,
  sendCdpCommand,
  tapEvents,
} from "../../cdp/cdp.js";
import { dialogSince } from "../../cdp/dialogs.js";
import { watchRequests } from "../../cdp/requests.js";
import type { RequestWatch } from "../../cdp/requests.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import { iframeOf } from "../page/refs.js";
import { currentUrl, groupTabs, tabContext } from "../tabs/tabs.js";
import { countChanges } from "./wait-for.js";

/** How long to give the page to start reacting before checking that it is quiet. */
const LOOK_MS = 100;
/** No change for this long means the page is done (Chrome DevTools MCP uses 100 ms too). */
const QUIET_MS = 100;
/** A page that keeps changing, such as an animation, is left after this long. */
const QUIET_LIMIT_MS = 3_000;
/** A search box often reacts only once typing pauses, so typing waits at least this long. */
const TYPING_MS = 500;
/**
 * Requests that start this long after the action still count (Playwright MCP: 500 ms). Later
 * ones are not waited for, so a page that checks its server every second cannot hold every action.
 */
const REQUEST_WINDOW_MS = 500;
/** A request still open after this long is left to wait_for (Playwright MCP: 5 s). */
const REQUEST_LIMIT_MS = 5_000;
const MAX_WAIT_MS = 10_000;
const POLL_MS = 50;
/** Left for the reply to reach the relay before the call's deadline. */
const REPLY_MARGIN_MS = 1_000;

/**
 * The actions that wait: a tool, or "computer <action>". An action that only looks
 * (screenshot, zoom, read_page, get_page_text, wait, wait_for, the tab tools) does not.
 */
const WAITS_AFTER: Record<string, "action" | "typing"> = {
  "computer left_click": "action",
  "computer right_click": "action",
  "computer double_click": "action",
  "computer triple_click": "action",
  "computer left_click_drag": "action",
  "computer hover": "action",
  "computer scroll": "action",
  "computer scroll_to": "action",
  "computer type_text": "typing",
  "computer press_key": "typing",
  form_input: "action",
  file_upload: "action",
  handle_dialog: "action",
  javascript_tool: "action",
  navigate: "action",
};

interface Watch {
  /** Whether the tab is loading a page, as chrome.tabs.onUpdated last said. */
  loading: boolean;
  dialogOpened: () => boolean;
  requests: RequestWatch;
  /** Undefined until the page replies; its requests are not waited for until then. */
  mainFrameId?: string;
  /** Tabs opened since the watch began, in any group, in the order they opened. */
  newTabIds: number[];
  /** How many tabs and windows the watched tab's page has opened, as Chrome reports them. */
  pageOpened: number;
  stop: () => void;
}

/** How auto-wait ended: a note for the model when a limit was reached. */
interface Outcome {
  note?: string;
  /** A page load or data request was still open: a batch stops after this step. */
  busy?: boolean;
}

/**
 * Runs the action, then, if it is one that can change the page, waits for the page as above.
 * Returns the action's result, with a note, and pageBusy, when the page was still busy at a
 * limit. An action that throws throws at once: there is nothing to wait for.
 */
export async function withAutoWait(
  tool: string,
  args: Record<string, unknown>,
  deadline: number,
  run: () => Promise<object>,
): Promise<object> {
  const label = tool === "computer" ? `computer ${String(args.action)}` : tool;
  const kind = WAITS_AFTER[label];
  const { tabId } = args;
  // navigate without tabId picks its tab itself, too late to watch it.
  if (!kind || typeof tabId !== "number") {
    return run();
  }
  const watch = watchTab(tabId);
  try {
    const data = await run();
    watch.requests.countUntil(Date.now() + REQUEST_WINDOW_MS);
    // navigate already waited 30 s for its page; a page that slow is reported as stillLoading.
    const { stillLoading, status } = data as {
      stillLoading?: boolean;
      status?: string;
    };
    if (stillLoading) {
      return { ...data, pageBusy: true };
    }
    // file_upload still waiting for the user has changed nothing on the page yet.
    if (status === "waiting") {
      return data;
    }
    const policy = await loadSettings();
    const { note, busy } = await autoWait(
      tabId,
      watch,
      policy,
      label,
      kind,
      deadline,
      typeof args.ref === "string" ? iframeOf(tabId, args.ref) : undefined,
    );
    const result: Record<string, unknown> = { ...data };
    // Added to a note of the action's own, such as file_upload's.
    const addNote = (text: string) => {
      result.note = result.note ? `${String(result.note)} ${text}` : text;
    };
    if (note) {
      addNote(note);
    }
    if (busy) {
      result.pageBusy = true;
    }
    // Listed after the wait, so their URLs have had time to arrive. Chrome adds a tab opened
    // from a group tab to the group. One outside it is left out: it is the user's, or a pop-up
    // window, and could not be used.
    if (watch.newTabIds.length > 0) {
      const opened = (await groupTabs()).filter(
        (tab) => tab.id !== undefined && watch.newTabIds.includes(tab.id),
      );
      if (opened.length > 0) {
        result.newTabs = (await tabContext(opened)).availableTabs;
        // Attached now, so a download the new page starts by itself is seen as the agent's.
        for (const tab of opened) {
          attachCdp(tab.id!).catch(() => undefined);
        }
      }
      // Only when the page opened more than reached the group: otherwise a pop-up outside it is
      // one the user opened meanwhile, which is not the agent's business.
      if (watch.pageOpened > opened.length) {
        const popup = await popupNote(watch.newTabIds);
        if (popup) {
          addNote(popup);
        }
      }
    }
    return result;
  } finally {
    watch.stop();
  }
}

/** The note for the first of these tabs that is in a pop-up window; undefined when none is. */
async function popupNote(tabIds: number[]): Promise<string | undefined> {
  for (const id of tabIds) {
    try {
      const tab = await chrome.tabs.get(id);
      if ((await chrome.windows.get(tab.windowId)).type === "popup") {
        // The site only: a login's full address can carry tokens.
        const url = currentUrl(tab);
        const host = url && new URL(url).host;
        return (
          `A pop-up window opened${host ? ` (${host})` : ""}. It is outside the tab group, so you cannot see or ` +
          "use it. If the task needs it, such as a login or payment, ask the user to complete it, then look " +
          "at this page again."
        );
      }
    } catch {
      // Closed again already, so there is nothing left for the user to do in it.
    }
  }
  return undefined;
}

function watchTab(tabId: number): Watch {
  const onUpdated = (id: number, change: { status?: string }) => {
    if (id === tabId && change.status) {
      watch.loading = change.status === "loading";
    }
  };
  const onCreated = (tab: chrome.tabs.Tab) => {
    // Not checked against openerTabId: Chrome sets it to the tab in front, which is another one
    // whenever the agent's tab is behind it. The group is checked once the wait ends.
    if (tab.id !== undefined) {
      watch.newTabIds.push(tab.id);
    }
  };
  const untap = tapEvents(tabId, (method) => {
    if (method === "Page.windowOpen") {
      watch.pageOpened++;
    }
  });
  const watch: Watch = {
    loading: false,
    // Created before the action, so a dialog the action itself opens counts.
    dialogOpened: dialogSince(tabId),
    requests: watchRequests(tabId),
    newTabIds: [],
    pageOpened: 0,
    stop: () => {
      untap();
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onCreated.removeListener(onCreated);
      watch.requests.stop();
    },
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onCreated.addListener(onCreated);
  // Not awaited: a page paused by a dialog replies only once handle_dialog has answered it. Sent
  // before the action, because a tab that is loading a new page does not reply either. The id
  // stays the same when the tab navigates.
  sendCdpCommand(tabId, "Page.getFrameTree")
    .then(({ frameTree }) => (watch.mainFrameId = frameTree.frame.id))
    .catch(() => undefined);
  return watch;
}

/** Waits as the file header says. */
async function autoWait(
  tabId: number,
  watch: Watch,
  policy: SitePolicy,
  label: string,
  kind: "action" | "typing",
  deadline: number,
  frameId: string | undefined,
): Promise<Outcome> {
  const started = Date.now();
  const endBy = Math.min(started + MAX_WAIT_MS, deadline - REPLY_MARGIN_MS);
  const seconds = () => (Date.now() - started) / 1000;
  // One log line per action, timing only, never page content.
  const finish = (outcome: string, note?: string, busy?: boolean): Outcome => {
    log(`[auto-wait] ${label}: ${seconds().toFixed(2)} s (${outcome})`);
    return { note, busy };
  };
  // The quiet check since the page last finished loading: when it began, the last count seen,
  // and when that count last changed.
  let quiet: { since: number; count: number; changedAt: number } | undefined;
  let failures = 0;

  for (;;) {
    // raceDialog has already returned the dialog to the model.
    if (watch.dialogOpened()) {
      return finish("stopped: dialog");
    }
    if (!isAttached(tabId)) {
      return finish("stopped: tab closed or debugger detached");
    }
    const open = watch.requests.openCount(watch.mainFrameId);
    if (Date.now() >= endBy) {
      if (watch.loading) {
        return finish("load limit reached", loadingNote(seconds()), true);
      }
      return open > 0
        ? finish(
            `time limit reached, ${open} open`,
            requestsNote(seconds(), open),
            true,
          )
        : finish("time limit reached", changingNote(seconds()));
    }
    if (open > 0 && Date.now() - started >= REQUEST_LIMIT_MS) {
      return finish(
        `request limit reached, ${open} open`,
        requestsNote(seconds(), open),
        true,
      );
    }

    if (watch.loading || open > 0) {
      quiet = undefined;
    } else if (Date.now() - started >= LOOK_MS) {
      let count: number;
      try {
        count = await countChanges(tabId, policy, frameId);
        failures = 0;
      } catch (error) {
        // A page load can destroy the probe's world during the call, and Chrome may report the
        // load just after the failure: wait for the new page, or retry once.
        if (watch.loading || ++failures === 1) {
          await sleep(POLL_MS);
          continue;
        }
        // BLOCKED included: the next call on the tab reports the blocked site.
        const code = error instanceof ToolError ? error.code : "ERROR";
        return finish(`stopped: ${code}`);
      }
      const now = Date.now();
      if (!quiet || count !== quiet.count) {
        quiet = { since: quiet?.since ?? now, count, changedAt: now };
      } else if (
        now - quiet.changedAt >= QUIET_MS &&
        (kind !== "typing" || now - started >= TYPING_MS)
      ) {
        return finish("quiet");
      }
      if (now - quiet.since >= QUIET_LIMIT_MS) {
        return finish("quiet limit reached", changingNote(seconds()));
      }
    }
    await sleep(POLL_MS);
  }
}

function loadingNote(seconds: number): string {
  return (
    `The page was still loading after ${Math.round(seconds)} s. Look at it with get_page_text, read_page or ` +
    "a screenshot, then use wait_for with what you expect to appear."
  );
}

function requestsNote(seconds: number, open: number): string {
  return (
    `The page was still busy after ${Math.round(seconds)} s (${open} ${open === 1 ? "request" : "requests"} ` +
    "still open). Look at it with get_page_text, read_page or a screenshot, then use wait_for with " +
    "what you expect to appear."
  );
}

function changingNote(seconds: number): string {
  return (
    `The page was still changing after ${Math.round(seconds)} s, for example an animation or a progress display. ` +
    "If you expect a result, use wait_for with its text."
  );
}
