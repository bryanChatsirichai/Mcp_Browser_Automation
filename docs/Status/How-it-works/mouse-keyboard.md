# Mouse, keyboard and `scroll_to`: how they work

`computer` clicks, drags, hovers, scrolls, types and presses keys through CDP `Input` events, which pages treat as trusted. `scroll_to` brings an element into view without the mouse.

Code: [input.ts](../../../extension/src/tools/input/input.ts), `refPoint` and `scrollToRef` in [refs.ts](../../../extension/src/tools/page/refs.ts), [scroll.ts](../../../extension/src/tools/page/injected/scroll.ts). Tests: `drag`, `typing`, `scroll-to`.

## 1. Clicks, hover and scroll

Each takes a `coordinate` in the [frame](screenshots.md#1-the-frame) or a `ref`, exactly one.

- **A double click is two presses,** counted 1 then 2, as a real mouse reports it. Pages fire `dblclick` on the second.
- **Hover stays** until the next mouse event, so an open menu is still there for a screenshot.
- **Scroll goes to the element under the point,** so a scrolling panel moves instead of the page.

## 2. `left_click_drag`

Mouse events are enough: with the button held during the moves, Chrome runs the browser's own drag and drop from them. The timing comes from trying 23 kinds of drag, on our own page and with 8 common libraries:

| Rule                             | Without it                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| Hold 0.3 s before the first move | Some lists never start the drag                                                    |
| 10 moves, not one                | Many pages use the first move only to start the drag: one jump worked for 18 of 23 |
| 16 ms between the moves          | SortableJS drops the item one place short                                          |
| Always release the button        | Every later move would be a drag, for example after a dialog opened halfway        |

It takes two points and not a `ref`, because scrolling to the second element could move the first.

## 3. `scroll_to`

It takes a `ref` and runs the element's own `scrollIntoView`, in the extension's world, where the page cannot replace it. Every scrolling box and iframe around the element scrolls too.

- **To the middle of the window,** away from fixed headers and footers. CDP's `DOM.scrollIntoViewIfNeeded` leaves an element where it is when a header covers it.
- **An element taller than 60% of the window shows its beginning,** a fifth of the window down, or its heading could be under a fixed header.
- **At once, never smoothly,** or the page would still be moving at the next screenshot.
- **An element that is not shown** is refused with `NOT_VISIBLE`.

## 4. Typing and keys

- **`type_text` presses a key for each character a US keyboard has.** Autocomplete and one-time-code boxes often react only to key presses. Other characters, such as emoji and accents, are inserted as text.
- **With Ctrl, Alt or Cmd held, no text is sent,** so `ctrl+a` selects everything instead of typing "a".
- **Browser zoom keys are refused,** because zooming would move every coordinate on the last screenshot.
- **Running out of time:** typing stops 1 s before the call ends and says how far it got. Otherwise the rest would go into the field the next call focuses.
- **A dialog** stops the typing, and the rest is dropped.

## 5. Limits

- **A click by `ref` can press a fixed header that covers the element,** when the element is already on screen under it. Known bug; `scroll_to` first avoids it.
- **A list that needs a press longer than 0.3 s** does not start dragging.
- **`scroll_to` on something taller than a small scrolling box** shows its middle, not its beginning.
- **Clicks on moving elements** in a tab nobody can see: [background-tabs.md](background-tabs.md).

## 6. Checks

With `node test/server.ts` running, at `http://127.0.0.1:8123`. Everything should also work in a tab behind another one.

| Check                                                                                                                        | Expected                                       |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| A click at a link's place in a screenshot                                                                                    | The link opens                                 |
| `type_text` in a search box with `submitKey: "Enter"`                                                                        | The results load                               |
| `ctrl+a`, then `Backspace`, in a text field                                                                                  | The field is empty                             |
| `double_click` on a word                                                                                                     | The word is selected                           |
| `type_text` with an emoji                                                                                                    | It is in the field                             |
| `press_key "ctrl+="`                                                                                                         | Refused                                        |
| [test_drag.html](../../../test/pages/test_drag.html): the slider, a card to "Done" (also in the iframe), an item of the list | Each changes the line at the top               |
| The same page: "Old file" onto the bin                                                                                       | Returns the dialog                             |
| [test_ref.html](../../../test/pages/test_ref.html): `left_click` by `ref` on a button below the fold                         | Scrolls to it and clicks it                    |
| The same page: `scroll_to` with the ref of "Far button"                                                                      | In the next screenshot, and nothing is clicked |

What was run is in [Status](../README.md#in-chrome).
