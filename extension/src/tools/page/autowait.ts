// Auto-wait: an action that can change the page waits until the page is done reacting, so the
// model's next step sees the result instead of guessing with computer wait.
// Design: docs/Status/How-it-works/auto-wait.md. Built: page watching (stage 2). Not built yet:
// network watching (stage 3), so data still on its way from the server is not waited for.
//
// runTool runs every tool through withAutoWait, inside raceDialog. For an action in WAITS_AFTER:
//   watchTab   starts listening for page loads before the action, so a fast one is not missed
//   the action runs, unchanged
//   autoWait   1. waits while a page load is in progress (one starting at any point counts)
//              2. after LOOK_MS, waits for QUIET_MS with no change on the page, counted by
//                 injected/probe.ts in the extension's isolated world; after typing, for at least
//                 TYPING_MS in all
// It ends at MAX_WAIT_MS or the call's deadline, and early on a dialog, a detached debugger, a
// blocked site or a failed probe: auto-wait is best effort, so the action's result always comes
// back, with a note when the page was still loading or changing.

import { isAttached } from "../../cdp/cdp.js";
import { dialogSince } from "../../cdp/dialogs.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { countChanges } from "./wait.js";

/** How long to give the page to start reacting before checking that it is quiet. */
const LOOK_MS = 100;
/** No change for this long means the page is done (Chrome DevTools MCP uses 100 ms too). */
const QUIET_MS = 100;
/** A page that keeps changing, such as an animation, is left after this long. */
const QUIET_LIMIT_MS = 3_000;
/** A search box often reacts only once typing pauses, so typing waits at least this long. */
const TYPING_MS = 500;
const MAX_WAIT_MS = 10_000;
const POLL_MS = 50;
/** Left for the reply to reach the relay before the call's deadline. */
const REPLY_MARGIN_MS = 1_000;

/**
 * The actions that wait: a tool, or "computer <action>". An action that only looks
 * (screenshot, read_page, get_page_text, wait, wait_for, the tab tools) does not.
 */
const WAITS_AFTER: Record<string, "action" | "typing"> = {
  "computer left_click": "action",
  "computer right_click": "action",
  "computer double_click": "action",
  "computer triple_click": "action",
  "computer hover": "action",
  "computer scroll": "action",
  "computer type_text": "typing",
  "computer press_key": "typing",
  form_input: "action",
  handle_dialog: "action",
  javascript_tool: "action",
  navigate: "action",
};

interface Watch {
  /** Whether the tab is loading a page, as chrome.tabs.onUpdated last said. */
  loading: boolean;
  dialogOpened: () => boolean;
  stop: () => void;
}

/**
 * Runs the action, then, if it is one that can change the page, waits for the page as above.
 * Returns the action's result, with a note added when the page was still busy at a limit.
 * An action that throws throws at once: there is nothing to wait for.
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
    // navigate already waited 30 s for its page; a page that slow is reported as stillLoading.
    if ((data as { stillLoading?: boolean }).stillLoading) {
      return data;
    }
    const policy = await loadSettings();
    const note = await autoWait(tabId, watch, policy, label, kind, deadline);
    return note ? { ...data, note } : data;
  } finally {
    watch.stop();
  }
}

function watchTab(tabId: number): Watch {
  const onUpdated = (id: number, change: { status?: string }) => {
    if (id === tabId && change.status) {
      watch.loading = change.status === "loading";
    }
  };
  const watch: Watch = {
    loading: false,
    // Created before the action, so a dialog the action itself opens counts.
    dialogOpened: dialogSince(tabId),
    stop: () => chrome.tabs.onUpdated.removeListener(onUpdated),
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  return watch;
}

/** Waits as the file header says. Returns a note when a limit was reached, else undefined. */
async function autoWait(
  tabId: number,
  watch: Watch,
  policy: SitePolicy,
  label: string,
  kind: "action" | "typing",
  deadline: number,
): Promise<string | undefined> {
  const started = Date.now();
  const endBy = Math.min(started + MAX_WAIT_MS, deadline - REPLY_MARGIN_MS);
  const seconds = () => (Date.now() - started) / 1000;
  // One log line per action, timing only, never page content.
  const finish = (outcome: string, note?: string) => {
    log(`[auto-wait] ${label}: ${seconds().toFixed(2)} s (${outcome})`);
    return note;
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
    if (Date.now() >= endBy) {
      return watch.loading
        ? finish("load limit reached", loadingNote(seconds()))
        : finish("time limit reached", changingNote(seconds()));
    }

    if (watch.loading) {
      quiet = undefined;
    } else if (Date.now() - started >= LOOK_MS) {
      let count: number;
      try {
        count = await countChanges(tabId, policy);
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadingNote(seconds: number): string {
  return (
    `The page was still loading after ${Math.round(seconds)} s. Look at it with get_page_text, read_page or ` +
    "a screenshot, then use wait_for with what you expect to appear."
  );
}

function changingNote(seconds: number): string {
  return (
    `The page was still changing after ${Math.round(seconds)} s, for example an animation or a progress display. ` +
    "If you expect a result, use wait_for with its text."
  );
}
