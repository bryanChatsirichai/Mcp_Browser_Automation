// The page side of wait_for and of auto-wait's quiet check. wait-for.ts sends probe's source (PROBE)
// to the page and runs it in the extension's isolated world (world.ts) for each check.
// Design: docs/Status/How-it-works/auto-wait.md.
//
// Like every file in injected/: the function must use nothing from outside itself, not even a
// constant from this file, as only its source reaches the page; types are fine, since the
// compiler removes them. No chrome calls, so the tests can load this file.

export interface ProbeResult {
  /** Changes the page has made since its watch started; it starts again at 0 on a new page. */
  count: number;
  /** Whether the page shows the text; absent when the text was not read. */
  found?: boolean;
}

interface Watch {
  count: number;
  observers: MutationObserver[];
  idle?: ReturnType<typeof setTimeout>;
}

/**
 * Counts the page's changes, and reads the page's text when the count differs from lastCount,
 * forceRead is true, or the watch is new. found says whether the text contains needle, ignoring
 * case and runs of spaces, as Playwright's getByText does. Without a needle it only counts.
 *
 * The observers live on this world's globalThis, so one set serves every check on the document
 * and a navigation discards them. They stop 2 s after the last call, so a wait that ended early
 * (a dialog, a closed tab) leaves nothing running on the page.
 */
export function probe(
  needle?: string,
  lastCount?: number,
  forceRead?: boolean,
): ProbeResult {
  const world = globalThis as typeof globalThis & { mcpWatch?: Watch };
  let watch = world.mcpWatch;
  // A new watch means a new document (or an idle one), whose count restarts at 0 and can equal
  // lastCount by chance, so it is always read.
  const fresh = !watch;
  if (!watch) {
    const created: Watch = { count: 0, observers: [] };
    const options = {
      childList: true,
      subtree: true,
      attributes: true,
      // Text edited in place, as React does, changes only a text node's value.
      characterData: true,
    };
    for (const root of [document, ...shadowRoots()]) {
      const observer = new MutationObserver(() => {
        created.count++;
      });
      observer.observe(root, options);
      created.observers.push(observer);
    }
    watch = world.mcpWatch = created;
  }
  const current = watch;
  clearTimeout(current.idle);
  current.idle = setTimeout(() => {
    for (const observer of current.observers) observer.disconnect();
    delete world.mcpWatch;
  }, 2000);

  if (
    typeof needle !== "string" ||
    (!fresh && current.count === lastCount && !forceRead)
  ) {
    return { count: current.count };
  }
  // innerText is rendered text only: it leaves out display:none and visibility:hidden. It does
  // not enter shadow roots, so each open one is read as well, child by child. A child without a
  // box (a <style>, a hidden element, a <slot>) is skipped: on such an element innerText returns
  // all its text, CSS included. Slotted content is already in body's text.
  const parts = [document.body?.innerText ?? ""];
  for (const root of shadowRoots()) {
    for (const child of root.children) {
      if (child.checkVisibility()) {
        parts.push((child as HTMLElement).innerText ?? "");
      }
    }
  }
  const flat = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  return {
    count: current.count,
    found: flat(parts.join(" ")).includes(flat(needle)),
  };

  // Every open shadow root, nested ones included. A closed one cannot be reached from a script.
  function shadowRoots(): ShadowRoot[] {
    const roots: ShadowRoot[] = [];
    const visit = (root: Document | ShadowRoot) => {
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
}

/** probe's source, as sent to the page. */
export const PROBE = probe.toString();
