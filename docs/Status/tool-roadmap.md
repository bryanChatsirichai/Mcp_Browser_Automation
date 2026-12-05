# Tool roadmap

Which tools to build, in what order. Rows in each table are in build order.

- **Done:** ✅ built, 🟨 partly built, ⬜ not started.
- **Difficulty:** ★☆☆☆☆ (an afternoon) to ★★★★★ (the hardest piece in the project).
- Difficulty and usefulness are estimates, not measurements.

Tool definitions are in [relay/mcp/tools.ts](../../relay/mcp/tools.ts) and handlers in [extension/src/tools/tools.ts](../../extension/src/tools/tools.ts). For overall project status, see [README.md](README.md).

## Open question: tool names

This project uses short names (`tabs_list`, `tab_open`, `navigate`, ...). Claude in Chrome uses different names for the tab tools (`tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp`); a model may do better with names it has seen before, though that is unverified.

- **Keep our names:** no work. Every description already refers to `tabs_list`.
- **Switch to Claude in Chrome's names:** rename the three tab tools and every description that mentions them.

`form_input` and `file_upload` already match the reference. `inspect`, `record` and `files` are this project's own.

## How a model works on a page

1. `tab_open` a new tab.
2. `navigate` to the URL.
3. Find the target: a `computer` `screenshot` (read coordinates off the image), or `read_page` / `find` (get a `ref`).
4. Act with `computer`: click, type, press keys, scroll, screenshot to check.
5. Set selects, checkboxes, radios, dates, times and sliders with `form_input`.
6. `tab_close` when done.

Screenshot plus coordinate clicks is enough on its own. Refs make clicks more reliable and are required by `form_input`, `file_upload` and `scroll_to`.

### Which tool for which field

| Field                                    | Tool                      | Why                                                                                            |
| ---------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------- |
| Text box, textarea, rich text            | `computer` → `type_text`  | Real key events, which autocomplete, input masks and live validation need.                     |
| Buttons, links, custom `<div>` dropdowns | `computer` → `left_click` | Custom dropdowns are not `<select>`, so `form_input` can't drive them.                         |
| `<select>` (single or multiple)          | `form_input`              | Chrome draws the open list itself; it probably isn't in screenshots (not yet checked).         |
| Checkbox, radio                          | `form_input`              | A click toggles, so the model would need the current state. `value: true` always ends checked. |
| Date, time, range slider                 | `form_input`              | Typed dates depend on locale; slider dragging isn't built.                                     |

On any other element `form_input` returns an error naming the right tool, e.g. `ref_3 is a text box; use computer type_text instead.` Test page: [test/pages/test_form.html](../../test/pages/test_form.html).

## Tabs

All built. Only the browser checks in [README.md](README.md) remain.

| Done | Tool        | Reference name     | Notes                                                                              |
| ---- | ----------- | ------------------ | ---------------------------------------------------------------------------------- |
| ✅   | `tabs_list` | `tabs_context_mcp` | Optional `createIfEmpty` creates a window, group and empty tab if no group exists. |
| ✅   | `tab_open`  | `tabs_create_mcp`  | No inputs. The model closes tabs it opens unless the user wants them kept.         |
| ✅   | `tab_close` | `tabs_close_mcp`   | `tabId` must be in the group. Closing the last tab removes the group.              |

## Navigation and pages

| Done | Tool              | Difficulty | Usefulness | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---- | ----------------- | ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅   | `navigate`        | ★★☆☆☆      | Essential  | `tabId` is optional: without it, the group's first tab is used (creating the group if needed) and the tab list is returned. Supports `url: "back"` / `"forward"`, which need a `tabId`. **Fix not yet checked in Chrome:** without `tabId`, when the call had to create the group, it returned `url: "about:blank"` (seen twice, 2026-12-01). Likely cause: the new tab's own `about:blank` load satisfied `navigateTab`'s wait. New tabs now finish loading before they are returned (`waitForBlankLoad` in `tabs.ts`). To check: with no "MCP Browser" group open, `navigate` to a site without `tabId`; it should return that site's URL. |
| ✅   | `get_page_text`   | ★★☆☆☆      | High       | 50,000 characters per call; `offset` for the rest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ✅   | `javascript_tool` | ★★★☆☆      | Very high  | Checked in Chrome 2026-12-01. Inputs: `action` (`"javascript_exec"`), `text`, `tabId`. 45 s limit, output cut at 25,000 characters. DOM elements, `Map` and `Set` come back as `{}`. Design and results: [javascript-tool.md](javascript-tool.md). **The most security-sensitive tool here:** its safety switches (always ask, off by default) are not built yet.                                                                                                                                                                                                                                                                            |
| ✅   | `read_page`       | ★★★★☆      | Essential  | Checked in Chrome 2026-11-30. Ref design: [read-page-refs.md](read-page-refs.md). Main frame only. **Known gap:** with `filter: "interactive"`, a date input shows only its Day/Month/Year spinbuttons, so its ref needs `filter: "all"`.                                                                                                                                                                                                                                                                                                                                                                                                    |
| ⬜   | `find`            | ★★★★☆      | Medium     | Inputs: `query`, `tabId`. Up to 20 matches with refs. Hard part: matching natural language. `read_page` with a filter covers most cases.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Interaction

`computer` is split across rows because its actions differ in difficulty. Every action takes `action` and `tabId`.

| Done | Tool                                                               | Difficulty | Usefulness  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------ | ---------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ✅   | `computer`: `screenshot`, `wait`                                   | ★★☆☆☆      | Essential   | `scale` shrinks the image, but coordinates are always in the full-size frame, whose size each result reports. `wait` max 10 s.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ✅   | `computer`: `left_click`, `type_text`, `press_key`, `scroll`       | ★★★☆☆      | Essential   | Page-zoom keys (`ctrl+=`, `ctrl+-`, `ctrl+0`) are refused. **Left out on purpose:** click `modifiers`, key `repeat`, and `action_summary` (add only with a UI that shows it).                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ✅   | `computer`: `right_click`, `double_click`, `triple_click`, `hover` | ★★☆☆☆      | Medium      | After `hover` the mouse stays put, so hover menus stay open for the next screenshot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ✅   | `computer`: `ref` on clicks, `hover`, `scroll`                     | ★★☆☆☆      | High        | Checked in Chrome 2026-12-01 on [test/pages/test_ref.html](../../test/pages/test_ref.html): all four clicks, `hover` and `scroll` by ref, including an element 2,000px below the fold (scrolled into view first) and a scrollable panel (only the panel scrolls). Errors: `STALE_REF` for a removed element and after navigation, `NOT_VISIBLE` for a `display: none` element, `BAD_ARGS` for both or neither of `ref` and `coordinate`. **Known gap, also with `coordinate`:** `hover` fires `mouseenter`, but CSS `:hover` styles do not show in the agent's tab, so CSS-only hover menus stay closed. Not yet investigated. |
| ✅   | `form_input`                                                       | ★★★☆☆      | High        | Checked in Chrome 2026-11-30 on the test page. Inputs: `ref`, `value`, `tabId`. See [Which tool for which field](#which-tool-for-which-field). Errors: `WRONG_ELEMENT`, `NO_OPTION`, `BAD_VALUE`, `STALE_REF`. No visibility check: fields inside a collapsed `<details>` are still set.                                                                                                                                                                                                                                                                                                                                       |
| ⬜   | `file_upload`                                                      | ★★★☆☆      | Medium      | Inputs: `paths`, `ref`, `tabId`. The ref may be the file input or an element containing it. `DOM.setFileInputFiles` is easy; **validating local file paths is the real work.** The description must tell the model never to click the input (it opens a native picker).                                                                                                                                                                                                                                                                                                                                                        |
| ⬜   | `computer`: `left_click_drag`, `zoom`, `scroll_to`, `save_to_disk` | ★★★★☆      | Low–medium  | Drag: `start_coordinate` → `coordinate`; sites handle drag-and-drop differently. `zoom`: capture a `region` at `scale`. `scroll_to`: needs a `ref`. `save_to_disk`: save an image, return its path.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ✅   | `browser_batch`                                                    | ★★☆☆☆      | Medium–high | Runs in the relay ([relay/mcp/batch.ts](../../relay/mcp/batch.ts)). `actions`: 1 to 20 `{name, input}`. The whole list is checked first, each input with its tool's own schema; `javascript_tool`, nesting and `navigate` without `tabId` are refused, and nothing runs if any item is wrong. Then each step runs through the same path as a single call and the batch stops at the first error. How it works: [browser-batch.md](browser-batch.md). Checked in Chrome 2026-12-05.                                                                                                                                             |

## Debug, capture and files

Not in Claude in Chrome; this project's own.

| Done | Tool                             | Difficulty | Usefulness         | Notes                                                                                                                                                                |
| ---- | -------------------------------- | ---------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ⬜   | `files`: `downloads_list`, `pdf` | ★★☆☆☆      | Medium             | `chrome.downloads.search` and `Page.printToPDF`. Returns a URL fetched with the same Bearer token.                                                                   |
| ⬜   | `files`: `download`              | ★★★☆☆      | Medium             | Saves a `url` with the browser's session. Needs size limits and path safety.                                                                                         |
| ⬜   | `inspect`                        | ★★★★☆      | High for debugging | `mode`: `console`, `network`, `errors`, `cookies`, `storage`. Recording starts on first use, so reload to capture page load. Cookies and storage need policy checks. |
| ⬜   | `record`                         | ★★★★★      | Low                | `start` / `stop` (returns WebM URL) / `frames` (a few JPEGs). One recording at a time. Lots of work for a nice-to-have.                                              |
