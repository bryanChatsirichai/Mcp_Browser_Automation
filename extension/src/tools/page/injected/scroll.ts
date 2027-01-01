// scroll_to's code that runs inside the page. refs.ts sends scrollToElement's source
// (SCROLL_TO_ELEMENT) to the page and runs it on the element, in the extension's isolated world.
//
// Like every file in injected/: the function must use nothing from outside itself, as only its
// source reaches the page; types are fine, since the compiler removes them.

/**
 * Scrolls the window, and every scrolling box and iframe around the element, until it is in the
 * middle; one that would then reach under a fixed header shows its beginning instead, below it.
 * False when the element is not shown.
 * DOM.scrollIntoViewIfNeeded would leave an element where it is when a fixed header covers it.
 */
export function scrollToElement(this: Element): boolean {
  if (!this.checkVisibility()) {
    return false;
  }
  const { width, height } = this.getBoundingClientRect();
  // The page's own fixed headers are not known; this is more than they usually take.
  const headerRoom = innerHeight / 5;
  const tall = height > innerHeight - 2 * headerRoom;
  // "instant", or a page that scrolls smoothly would still be moving at the next screenshot.
  this.scrollIntoView({
    block: tall ? "start" : "center",
    inline: width > innerWidth ? "start" : "center",
    behavior: "instant",
  });
  if (tall) {
    // Measured, as the end of the page can stop the scroll before the element is at the top.
    const { top } = this.getBoundingClientRect();
    scrollBy({ top: top - headerRoom, behavior: "instant" });
  }
  return true;
}

/** scrollToElement's source, as sent to the page. */
export const SCROLL_TO_ELEMENT = scrollToElement.toString();
