# Step 6: Mouse and keyboard

**Goal.** The model can click, drag, hover, scroll, type and press keys with events the page cannot tell from a real user's. After this step an agent can operate a website by screenshot alone.

**Builds on.** Step 5.

## Files

```text
extension/src/tools/input/input.ts   mouse and keyboard through CDP             (new)
extension/src/shared/protocol.ts     + the new computer actions and arguments
extension/src/tools/tools.ts         + computer: clicks, drag, hover, type_text, press_key, scroll
relay/mcp/tools.ts                   + the new actions in computer's schema and description
test/drag.test.ts                    the events of a drag, with a stand-in for chrome
```

## Sub-tasks

**6.1 Mouse events.** Every mouse action is `Input.dispatchMouseEvent` at a point in **CSS** pixels (convert frame points with `cssPointOf`: fresh `Page.getLayoutMetrics`, then `toCss`).

| Action                                                      | Events                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `left_click`, `right_click`, `double_click`, `triple_click` | One `mouseMoved`, then a `mousePressed` and `mouseReleased` per click, with `clickCount` 1, 2, 3 in turn  |
| `left_click_drag`                                           | A move and a press at the start, 10 moves in a straight line with the button held, a release at the end   |
| `hover`                                                     | One `mouseMoved`; the pointer stays until the next mouse event, so hover menus stay open for a screenshot |
| `scroll`                                                    | One `mouseWheel` at the point, 100 px per tick, `scrollAmount` ticks (1–10, default 3)                    |

Set `buttons` (1 = left, 2 = right) on presses, and 0 on releases: some pages read `buttons`, not `button`. A double click is two press-release pairs with `clickCount` 1 then 2, as a real mouse reports it; pages fire `dblclick` on the second pair. A wheel event goes to the element under the point, so a scrollable panel scrolls instead of the page.

**`left_click_drag`** needs no more than mouse events: with `buttons: 1` on the moves, Chrome runs the browser's own drag and drop from them (since 2023), without touching the real mouse. Its timing comes from trying 23 kinds of drag, on a page of our own and with 8 common libraries:

- **Hold 0.3 s before the first move.** Some lists start a drag only after a press.
- **10 moves, not one.** Many pages use the first move only to start the drag. One jump worked for 18 of 23.
- **16 ms between the moves.** Without it SortableJS drops the item one place short.
- **Always release the button,** also when a move fails or a dialog opens halfway. Left pressed, it would turn every later move into a drag.

It takes both points off one screenshot, not a `ref`: scrolling to the second element could move the first. A point in a blocked site's iframe, at either end, is refused before pressing.

**6.2 Modifiers.** CDP takes a bitmask: Alt = 1, Ctrl = 2, Meta = 4 (accept `cmd` and `meta`), Shift = 8. An unknown modifier is `BAD_ARGS`, listing the accepted ones.

**6.3 Keys.** `keyOf(name)` gives the DOM `key`, the Windows key code and the text it types:

1. A named key, looked up in lower case: Enter, Tab, Escape, Backspace, Delete, Space, the four arrows, Home, End, PageUp, PageDown.
2. A single character: itself, with the upper-case character's code for letters and digits.

Anything else: `BAD_ARGS`, listing the named keys.

**6.4 Pressing one key** (`dispatchKey`): `Input.dispatchKeyEvent` twice, down then up. With Ctrl, Alt or Meta held, send **no text**, so `ctrl+a` selects all instead of typing "a"; the down event is then `rawKeyDown`, otherwise `keyDown`.

**6.5 Chords and typing.**

- **`press_key`** takes space-separated chords (`"Tab Tab Enter"`). A chord splits on `+`: the last part is the key, the rest are modifiers.
- **Refuse page-zoom chords** (Ctrl or Meta with `=`, `+`, `-` or `0`) with `BAD_ARGS`: zooming would move every coordinate read off the last screenshot.
- **`type_text`** presses one key per printable ASCII character (`" "` to `"~"`), so pages listening for keydown see it; autocomplete and one-time-code boxes often react only to key presses. Other characters (emoji, accents, other scripts) are inserted with `Input.insertText`. An optional `submitKey` is pressed afterwards, in `press_key`'s format.

**6.6 The `computer` actions.**

| Action                   | Arguments                                                                         |
| ------------------------ | --------------------------------------------------------------------------------- |
| the four clicks, `hover` | `tabId`, `coordinate` `[x, y]` in the full frame (step 7 adds `ref`)              |
| `left_click_drag`        | `tabId`, `startCoordinate` (press), `coordinate` (let go), both in the full frame |
| `scroll`                 | `tabId`, `coordinate`, `scrollDirection`, optional `scrollAmount`                 |
| `type_text`              | `tabId`, `text`, optional `submitKey`                                             |
| `press_key`              | `tabId`, `keys`                                                                   |

All return `{ tabId }`; the model takes a screenshot to see the result. The handler checks the arguments one action needs (`type_text` needs `text`, `press_key` needs `keys`, `scroll` needs `scrollDirection`) and ends with a `never`-typed branch, so an action added to `ComputerArgs` without a branch fails to compile.

## Interfaces

| Name                       | Where                  | Takes → returns                   |
| -------------------------- | ---------------------- | --------------------------------- |
| `CssPoint`                 | `tools/input/input.ts` | `{ x, y }` in CSS viewport pixels |
| `cssPointOf`               | `tools/input/input.ts` | tab id, frame point → CSS point   |
| `click`, `hover`, `scroll` | `tools/input/input.ts` | tab id, CSS point, … → nothing    |
| `drag`                     | `tools/input/input.ts` | tab id, two CSS points → nothing  |
| `typeText`, `pressKeys`    | `tools/input/input.ts` | tab id, text or chords → nothing  |

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` Take a screenshot of `example.com`, then `left_click` the coordinates of its link: the tab navigates.
- `[browser]` On a search page: click the search box, `type_text "hello"` with `submitKey: "Enter"`: results load.
- `[browser]` `press_key "ctrl+a"` (or `cmd+a`) in a text field selects all; `press_key "Backspace"` clears it.
- `[browser]` `scroll` down by 5 changes what the next screenshot shows.
- `[browser]` `double_click` on a word selects it.
- `[browser]` On [test_drag.html](../../test/pages/test_drag.html), also in a tab behind another one, each drag changes the line at the top: the slider, a card to "Done", also in the iframe, and an item of the list. Dropping "Old file" on the bin returns the dialog.
- `[browser]` Typing an emoji into a textarea inserts it.
- `[browser]` `press_key "ctrl+="` returns the zoom refusal.
- `[browser]` All of the above work while the tab is in the background.

## Pitfalls

- **Coordinates must be CSS pixels by the time they reach CDP.** Passing frame pixels works on small viewports (ratio 1) and misses on large ones.
- **A list that needs a longer press than 0.3 s** does not start dragging.
- **Parallel calls would interleave key and mouse sequences.** This is why step 3's queue is serial.
- **A long text can outlive its call.** `typeText` and `pressKeys` take the call's deadline and stop just before it, saying how far they got; otherwise the rest would go into whatever field the next call focuses.
- **CSS `:hover` styles do not show in the agent's tab** after `hover`, though `mouseenter` fires, so CSS-only hover menus stay closed. Not investigated yet.

## Carry forward

- `click`, `hover` and `scroll` take a CSS point. Step 7 produces such points from element refs and reuses everything here.
- Step 13's overlay hooks into the mouse events to draw a cursor.
- Every action that can change the page then waits until the page is done reacting (auto-wait, `tools/wait/autowait.ts`; see [auto-wait.md](../Status/How-it-works/auto-wait.md)).

## Not built yet

- **More for `left_click_drag`:** a `ref` in place of a point, Shift or Ctrl held, and dropping a file from the computer.
- **More keys:** `F1`–`F12`, aliases (`return`, `esc`, `option`, `win`, `command`), the physical `code` field, upper-casing with Shift, and editing commands (`selectAll`, `copy`, `paste`, `cut`, `undo`) for Ctrl or Meta shortcuts, which a page's editor may need.
- **Reload chords** (`F5`, `ctrl+r`) through `chrome.tabs.reload`, since key events do not trigger browser shortcuts.
- **A pure `keys.ts` module with tests.** Key and modifier logic lives in `input.ts`, which imports `cdp.ts`, so it cannot be loaded by `node --test`.
- **`press_key` repeat, click modifiers, a default scroll point** (the viewport centre), and an `action_summary` argument the relay logs as an audit trail.
