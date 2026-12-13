// wait_for: waits until text the model names appears on the page, or disappears. It is for what
// the page shows when it is done, such as "Saved" or a report that takes a minute, in place of a
// guessed computer wait. Design: docs/Status/How-it-works/auto-wait.md.
//
// Every PROBE_EVERY_MS the extension runs injected/probe.ts in its isolated world (world.ts).
// Reading the page's text makes the browser lay the page out, which is slow on a big page, so the
// probe reads it only when the page has changed since the last probe, and at least every
// READ_AT_LEAST_EVERY_MS for a change its observers cannot see (a shadow root added later, a
// style sheet hiding text).
// countChanges reuses the probe's change count, without reading text, for auto-wait (autowait.ts).

import { dialogSince } from "../../cdp/dialogs.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import { PROBE } from "./injected/probe.js";
import type { ProbeResult } from "./injected/probe.js";
import { callInWorld } from "./world.js";

const DEFAULT_TIMEOUT_S = 10;
const PROBE_EVERY_MS = 100;
const READ_AT_LEAST_EVERY_MS = 1_000;

/**
 * How many changes the page has made since its watch started; it starts again at 0 on a new
 * page. Same errors as callInWorld, including BLOCKED on a blocked page.
 */
export async function countChanges(
  tabId: number,
  policy: SitePolicy,
): Promise<number> {
  const probe = (await callInWorld(tabId, policy, PROBE)) as ProbeResult;
  return probe.count;
}

/**
 * Waits until `text` is on the page, or with `gone` until it is not, for up to `timeoutS`
 * seconds. Returns {} as soon as that happens, or a note when `gone` text was not there to begin
 * with. Throws WAIT_TIMEOUT when the time runs out, BLOCKED when the page moves to a blocked
 * site, and the probe's own error when it fails twice in a row.
 * When a dialog opens, raceDialog has already returned it, so this stops and returns {}.
 */
export async function waitForText(
  tabId: number,
  text: string,
  gone: boolean,
  timeoutS = DEFAULT_TIMEOUT_S,
): Promise<{ note?: string }> {
  const policy = await loadSettings();
  const dialogOpened = dialogSince(tabId);
  const started = Date.now();
  const seconds = () => ((Date.now() - started) / 1000).toFixed(2);
  let lastCount = -1;
  let lastRead = 0;
  let failures = 0;

  while (!dialogOpened()) {
    const now = Date.now();
    let probe: ProbeResult | undefined;
    try {
      probe = (await callInWorld(
        tabId,
        policy,
        PROBE,
        text,
        lastCount,
        now - lastRead >= READ_AT_LEAST_EVERY_MS,
      )) as ProbeResult;
      failures = 0;
    } catch (error) {
      // A navigation can destroy the page's world during a call; the next probe runs in the new
      // page. Any other error, or the same one twice, is real.
      const cdpError = error instanceof ToolError && error.code === "CDP_ERROR";
      if (!cdpError || ++failures === 2) {
        throw error;
      }
    }

    if (probe) {
      lastCount = probe.count;
      if (probe.found !== undefined) {
        // A busy message missing from the start is no sign the job finished: say so.
        if (gone && !probe.found && lastRead === 0) {
          log(`[wait_for] tab ${tabId}: text not there at the start`);
          return {
            note: `"${text}" was not on the page when the wait started; check the page before taking the job as done.`,
          };
        }
        if (probe.found !== gone) {
          log(`[wait_for] tab ${tabId}: done after ${seconds()} s`);
          return {};
        }
        lastRead = now;
      }
    }

    if (Date.now() - started >= timeoutS * 1000) {
      log(`[wait_for] tab ${tabId}: timed out after ${seconds()} s`);
      throw new ToolError(
        "WAIT_TIMEOUT",
        (gone
          ? `"${text}" was still on the page after ${timeoutS} s.`
          : `"${text}" did not appear within ${timeoutS} s.`) +
          " Look at the page with get_page_text, read_page or a screenshot, then wait_for again or tell the user what it shows.",
      );
    }
    await sleep(PROBE_EVERY_MS);
  }
  log(`[wait_for] tab ${tabId}: stopped by a dialog after ${seconds()} s`);
  return {};
}
