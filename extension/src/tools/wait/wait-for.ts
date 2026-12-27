// wait_for: waits until text the model names appears on the page, or disappears. It is for what
// the page shows when it is done, such as "Saved" or a report that takes a minute, in place of a
// guessed computer wait. Design: docs/Status/How-it-works/auto-wait.md.
//
// Every PROBE_EVERY_MS the extension runs injected/probe.ts in its isolated world (world.ts).
// Reading the page's text makes the browser lay the page out, which is slow on a big page, so the
// probe reads it only when the page has changed since the last probe, and at least every
// READ_AT_LEAST_EVERY_MS for a change its observers cannot see (a shadow root added later, a
// style sheet hiding text).
// The iframes a user can see are looked at in the same way, so the result says when the text was in
// one: an advert can show the same words.
// countChanges reuses the probe's change count, without reading text, for auto-wait (autowait.ts).

import { dialogSince } from "../../cdp/dialogs.js";
import type { SitePolicy } from "../../policy/policy.js";
import { ToolError } from "../../shared/errors.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import { checkFrame, listFrames, seenIframes } from "../page/iframes.js";
import type { PageFrame } from "../page/iframes.js";
import { PROBE } from "./injected/probe.js";
import type { ProbeResult } from "./injected/probe.js";
import { callIn, callInWorld } from "./world.js";

const DEFAULT_TIMEOUT_S = 10;
const PROBE_EVERY_MS = 100;
const READ_AT_LEAST_EVERY_MS = 1_000;

/**
 * How many changes the page, and the iframe `frameId` when given, have made since the watch
 * started; it starts again at 0 on a new page. Same errors as callInWorld, including BLOCKED on a
 * blocked page. An iframe that cannot be read counts as unchanged.
 */
export async function countChanges(
  tabId: number,
  policy: SitePolicy,
  frameId?: string,
): Promise<number> {
  const { count } = (await callInWorld(tabId, policy, PROBE)) as ProbeResult;
  if (frameId === undefined) {
    return count;
  }
  try {
    const { frames } = await listFrames(tabId);
    const frame = frames.find(({ id }) => id === frameId)!;
    checkFrame(frame, policy);
    const inside = await callIn(frame.target, frame.id, PROBE);
    return count + (inside as ProbeResult).count;
  } catch {
    return count;
  }
}

/**
 * Waits until `text` is on the page or in an iframe, or with `gone` until it is in neither, for up
 * to `timeoutS` seconds. Returns {} as soon as that happens, with foundIn, the iframe's site, when
 * the text was in one, or a note when `gone` text was not there to begin with. Throws WAIT_TIMEOUT
 * when the time runs out, BLOCKED when the page moves to a blocked site, and the probe's own error
 * when it fails twice in a row.
 * When a dialog opens, raceDialog has already returned it, so this stops and returns {}.
 */
export async function waitForText(
  tabId: number,
  text: string,
  gone: boolean,
  timeoutS = DEFAULT_TIMEOUT_S,
): Promise<{ note?: string; foundIn?: string }> {
  const policy = await loadSettings();
  const dialogOpened = dialogSince(tabId);
  const started = Date.now();
  const seconds = () => ((Date.now() - started) / 1000).toFixed(2);
  let lastCount = -1;
  let lastRead = 0;
  let failures = 0;
  let onPage = false;
  /** Whether the text was ever there. */
  let seen = false;
  /** Looks in a row that did not find it. */
  let missed = 0;
  const known: KnownIframes = new Map();
  let inIframes: IframeLook = { complete: true };

  while (!dialogOpened()) {
    const now = Date.now();
    const force = now - lastRead >= READ_AT_LEAST_EVERY_MS;
    let probe: ProbeResult | undefined;
    try {
      const onThePage = (await callInWorld(
        tabId,
        policy,
        PROBE,
        text,
        lastCount,
        force,
      )) as ProbeResult;
      inIframes = await lookInIframes(tabId, policy, text, known, force);
      probe = onThePage;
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
        onPage = probe.found;
        lastRead = now;
      }
      const { foundIn, complete } = inIframes;
      const found = onPage || foundIn !== undefined;
      seen ||= found;
      missed = found || !complete ? 0 : missed + 1;
      if (!gone && found) {
        log(`[wait_for] tab ${tabId}: done after ${seconds()} s`);
        return onPage ? {} : { foundIn };
      }
      // An iframe is in no list for a moment while it moves to another process, so with iframes one
      // look is not enough.
      if (gone && missed > (known.size > 0 ? 1 : 0)) {
        if (seen) {
          log(`[wait_for] tab ${tabId}: done after ${seconds()} s`);
          return {};
        }
        // A busy message missing from the start is no sign the job finished: say so.
        log(`[wait_for] tab ${tabId}: text not there at the start`);
        return {
          note: `"${text}" was not on the page when the wait started; check the page before taking the job as done.`,
        };
      }
    }

    if (Date.now() - started >= timeoutS * 1000) {
      log(`[wait_for] tab ${tabId}: timed out after ${seconds()} s`);
      throw new ToolError(
        "WAIT_TIMEOUT",
        (gone
          ? `"${text}" was still ${whereStill(onPage, inIframes)} after ${timeoutS} s.`
          : `"${text}" did not appear within ${timeoutS} s.`) +
          " Look at the page with get_page_text, read_page or a screenshot, then wait_for again or tell the user what it shows.",
      );
    }
    await sleep(PROBE_EVERY_MS);
  }
  log(`[wait_for] tab ${tabId}: stopped by a dialog after ${seconds()} s`);
  return {};
}

/** What the last look at each iframe found, by its document's loaderId. */
type KnownIframes = Map<string, { count: number; found: boolean }>;

interface IframeLook {
  /** The site of an iframe that shows the text. */
  foundIn?: string;
  /** False when an iframe could not be read, so the text may still be there. */
  complete: boolean;
}

async function lookInIframes(
  tabId: number,
  policy: SitePolicy,
  text: string,
  known: KnownIframes,
  force: boolean,
): Promise<IframeLook> {
  const { frames, complete } = await listFrames(tabId);
  const look: IframeLook = { complete };
  const hits: Array<{ frame: PageFrame; site: string }> = [];
  await Promise.all(
    (await seenIframes(frames, policy)).map(async ({ frame, site, unread }) => {
      if (unread) {
        return;
      }
      const last = known.get(frame.loaderId);
      try {
        const { count, found = last?.found ?? false } = (await callIn(
          frame.target,
          frame.id,
          PROBE,
          text,
          last?.count ?? -1,
          force,
        )) as ProbeResult;
        known.set(frame.loaderId, { count, found });
        if (found) {
          hits.push({ frame, site });
        }
      } catch {
        look.complete = false;
      }
    }),
  );
  if (hits.length > 0) {
    // One may have moved on, perhaps to a blocked site, between the list and the look.
    const now = (await listFrames(tabId)).frames.map((one) => one.loaderId);
    const hit = hits.find(({ frame }) => now.includes(frame.loaderId));
    look.foundIn = hit && (hit.site || "unknown site");
    look.complete &&= hit !== undefined;
  }
  return look;
}

function whereStill(onPage: boolean, { foundIn, complete }: IframeLook) {
  if (!onPage && foundIn !== undefined) {
    return `in the iframe from ${foundIn}`;
  }
  return onPage || complete
    ? "on the page"
    : "in an iframe, or it could not be read,";
}
