// The page side of refPoint for an element inside an iframe with a CDP session of its own.
// refs.ts sends mouseArrived's source (MOUSE_ARRIVED) to the page and runs it on the element, in
// the extension's isolated world.
//
// Like every file in injected/: the function must use nothing from outside itself, as only its
// source reaches the page; types are fine, since the compiler removes them.

/** Whether the mouse has moved over the element since the last call, which starts the watch again. */
export function mouseArrived(this: Element): boolean {
  const world = globalThis as typeof globalThis & { mcpMouse?: boolean };
  const arrived = world.mcpMouse === true;
  world.mcpMouse = false;
  addEventListener(
    "mousemove",
    ({ clientX, clientY }) => {
      // By place, not by event.target: a label or an icon often covers the element.
      const { left, right, top, bottom } = this.getBoundingClientRect();
      world.mcpMouse =
        clientX >= left - 1 &&
        clientX <= right + 1 &&
        clientY >= top - 1 &&
        clientY <= bottom + 1;
    },
    { capture: true, once: true },
  );
  return arrived;
}

/** mouseArrived's source, as sent to the page. */
export const MOUSE_ARRIVED = mouseArrived.toString();
