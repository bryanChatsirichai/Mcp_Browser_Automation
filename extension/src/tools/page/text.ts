// get_page_text: the page's readable text, and that of its iframes, read through CDP.
// checkToolCall has already checked the tab and its URL.

import { sendCdpCommand } from "../../cdp/cdp.js";
import { ToolError } from "../../shared/errors.js";
import { loadSettings } from "../../shared/settings.js";
import { callIn, callOn } from "../wait/world.js";
import { listFrames, seenIframes, STILL_LOADING } from "./iframes.js";
import type { PageFrame } from "./iframes.js";

const MAIN_CONTENT = `document.querySelector("main, article, [role=main]")`;
const BODY_TEXT = "function () { return document.body?.innerText; }";
const IN_MAIN_CONTENT = `function () { return ${MAIN_CONTENT}?.contains(this) ?? true; }`;

/** Characters per call. A longer page is read in parts with offset and nextOffset. */
const MAX_TEXT = 50_000;
/** For one iframe, and for all of them, so that they do not bury the page's own text. */
const MAX_IFRAME_TEXT = 10_000;
const MAX_IFRAMES_TEXT = 20_000;

// Runs inside the page. Prefers the main content over menus and footers.
const PAGE_TEXT_SCRIPT = `(() => {
  const root = ${MAIN_CONTENT} || document.body;
  return { url: location.href, title: document.title, text: root ? root.innerText : "" };
})()`;

export interface PageText {
  url: string;
  title: string;
  text: string;
  /** Where the next part starts; absent on the last part. */
  nextOffset?: number;
  /**
   * The text of the iframes in the main content, on the first part only. Apart from `text`, where a
   * page could write a line that looks like the start of another site's iframe.
   */
  iframes?: Array<{ site: string; text: string }>;
  /** Which iframes were left out, and why. */
  note?: string;
}

/**
 * Up to MAX_TEXT characters of the page's readable text, starting at `offset`, with runs of
 * blank lines collapsed. Each call reads the page again. Throws SCRIPT_ERROR if the script fails.
 */
export async function getPageText(
  tabId: number,
  offset = 0,
): Promise<PageText> {
  const { result, exceptionDetails } = await sendCdpCommand(
    tabId,
    "Runtime.evaluate",
    {
      expression: PAGE_TEXT_SCRIPT,
      returnByValue: true,
    },
  );
  if (exceptionDetails) {
    throw new ToolError(
      "SCRIPT_ERROR",
      `Could not read the page text: ${exceptionDetails.text}`,
    );
  }
  // The page can tamper with what the script returns, so coerce every field to a string.
  const page = (result.value ?? {}) as Record<string, unknown>;
  const text = tidy(page.text);
  const end = offset + MAX_TEXT;
  return {
    url: String(page.url ?? ""),
    title: String(page.title ?? ""),
    text: text.slice(offset, end),
    nextOffset: end < text.length ? end : undefined,
    ...(offset === 0 ? await iframeTexts(tabId) : {}),
  };
}

async function iframeTexts(
  tabId: number,
): Promise<Pick<PageText, "iframes" | "note">> {
  const { frames } = await listFrames(tabId);
  const iframes: NonNullable<PageText["iframes"]> = [];
  const leftOut: string[] = [];
  let room = MAX_IFRAMES_TEXT;
  // An iframe outside the main content takes those inside it along.
  const outside = new Set<PageFrame>();
  for (const seen of await seenIframes(frames, await loadSettings())) {
    const { frame, ownerId, site } = seen;
    const parent = frame.parent!;
    if (outside.has(parent)) {
      outside.add(frame);
      continue;
    }
    let { unread } = seen;
    if (!unread && parent === frames[0]) {
      if (!(await callOn(tabId, parent.id, ownerId!, IN_MAIN_CONTENT))) {
        outside.add(frame);
        unread = "outside the main content";
      }
    }
    if (!unread) {
      try {
        const text = tidy(await callIn(frame.target, frame.id, BODY_TEXT));
        const max = Math.min(MAX_IFRAME_TEXT, room);
        room -= Math.min(text.length, max);
        if (text) {
          iframes.push({ site, text: cut(text, max) });
        }
        continue;
      } catch {
        unread = STILL_LOADING;
      }
    }
    leftOut.push(`${site || "unknown site"} (${unread})`);
  }
  return {
    ...(iframes.length > 0 ? { iframes } : {}),
    ...(leftOut.length > 0
      ? {
          note:
            `Iframes not included: ${leftOut.join(", ")}. ` +
            "read_page shows what is in an iframe that is not blocked.",
        }
      : {}),
  };
}

function cut(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}\n[Cut at ${max} of ${text.length} characters. Use find, or read_page with the iframe's refId, for the rest.]`
    : text;
}

function tidy(text: unknown): string {
  return String(text ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
