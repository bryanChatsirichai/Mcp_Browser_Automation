// wait_for: waits until text the model names appears on the page, or disappears. It is for what
// the page shows when it is done, such as "Saved" or a report that takes a minute, in place of a
// guessed computer wait. Design: docs/Status/How-it-works/auto-wait.md.
//
// Every PROBE_EVERY_MS the extension runs PROBE in its isolated world (world.ts). Reading the
// page's text makes the browser lay the page out, which is slow on a big page, so PROBE reads it
// only when the page has changed since the last probe, and at least every READ_AT_LEAST_EVERY_MS
// for a change its observers cannot see (a shadow root added later, a style sheet hiding text).

import { dialogSince } from "../../cdp/dialogs.js";
import { ToolError } from "../../shared/errors.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { callInWorld } from "./world.js";

const DEFAULT_TIMEOUT_S = 10;
const PROBE_EVERY_MS = 100;
const READ_AT_LEAST_EVERY_MS = 1_000;

// Runs in the extension's isolated world. Counts the page's changes, and reads the page's text
// when the count differs from lastCount, forceRead is true, or the watch is new. Returns
// { count } plus, when it read, found: whether the text contains needle, ignoring case and runs
// of spaces, as Playwright's getByText does.
// The observers live on this world's globalThis, so one set serves every wait on the document
// and a navigation discards them. They stop 2 s after the last probe, so a wait that ended
// early (a dialog, a closed tab) leaves nothing running on the page.
const PROBE = `function (needle, lastCount, forceRead) {
  let watch = globalThis.mcpWatch;
  // A new watch means a new document (or an idle one), whose count restarts at 0 and can equal
  // lastCount by chance, so it is always read.
  const fresh = !watch;
  if (fresh) {
    watch = globalThis.mcpWatch = { count: 0, observers: [] };
    const options = { childList: true, subtree: true, attributes: true, characterData: true };
    for (const root of [document, ...shadowRoots()]) {
      const observer = new MutationObserver(() => { watch.count++; });
      observer.observe(root, options);
      watch.observers.push(observer);
    }
  }
  clearTimeout(watch.idle);
  watch.idle = setTimeout(() => {
    for (const observer of watch.observers) observer.disconnect();
    delete globalThis.mcpWatch;
  }, 2000);
  if (!fresh && watch.count === lastCount && !forceRead) {
    return { count: watch.count };
  }
  // innerText is rendered text only: it leaves out display:none and visibility:hidden. It does
  // not enter shadow roots, so each open one is read as well, child by child. A child without a
  // box (a <style>, a hidden element, a <slot>) is skipped: on such an element innerText returns
  // all its text, CSS included. Slotted content is already in body's text.
  const parts = [document.body ? document.body.innerText : ""];
  for (const root of shadowRoots()) {
    for (const child of root.children) {
      if (child.checkVisibility()) parts.push(child.innerText || "");
    }
  }
  const flat = (text) => text.replace(/\\s+/g, " ").trim().toLowerCase();
  return { count: watch.count, found: flat(parts.join(" ")).includes(flat(needle)) };

  // Every open shadow root, nested ones included. A closed one cannot be reached from a script.
  function shadowRoots() {
    const roots = [];
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) {
          roots.push(element.shadowRoot);
          visit(element.shadowRoot);
        }
      }
    };
    visit(document);
    return roots;
  }
}`;

interface Probe {
  count: number;
  /** Absent when the page had not changed, so the text was not read. */
  found?: boolean;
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
    let probe: Probe | undefined;
    try {
      probe = (await callInWorld(
        tabId,
        policy,
        PROBE,
        text,
        lastCount,
        now - lastRead >= READ_AT_LEAST_EVERY_MS,
      )) as Probe;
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
    await new Promise((resolve) => setTimeout(resolve, PROBE_EVERY_MS));
  }
  log(`[wait_for] tab ${tabId}: stopped by a dialog after ${seconds()} s`);
  return {};
}
