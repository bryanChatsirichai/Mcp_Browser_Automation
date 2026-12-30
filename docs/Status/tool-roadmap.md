# Tool roadmap

Every tool, built (✅) or planned (⬜). Difficulty (★ an afternoon, ★★★★★ the hardest) and usefulness are estimates. Definitions are in [relay/mcp/tools.ts](../../relay/mcp/tools.ts), handlers in [extension/src/tools/tools.ts](../../extension/src/tools/tools.ts); how each was checked is in [README.md](README.md#verification).

## How a model works on a page

1. `tab_open` a new tab, and `navigate` to the URL.
2. Find the target: a `computer` `screenshot` (read coordinates off the image), `read_page`, or on a big page `find` (get a `ref`).
3. Act with `computer`: click, type, press keys, scroll, then look again.
4. `tab_close` when done, unless the user wants the tab kept.

Screenshots and coordinate clicks are enough on their own. Refs make clicks more reliable, and `form_input` and `file_upload` need them.

### Which tool for which field

| Field                                    | Tool                      | Why                                                                                    |
| ---------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------- |
| Text box, textarea, rich text            | `computer` → `type_text`  | Real key events, which autocomplete, input masks and live validation need              |
| Buttons, links, custom `<div>` dropdowns | `computer` → `left_click` | Custom dropdowns are not `<select>`, so `form_input` can't drive them                  |
| `<select>` (single or multiple)          | `form_input`              | Chrome draws the open list itself; it probably isn't in screenshots (not checked)      |
| Checkbox, radio                          | `form_input`              | A click toggles, so the model would need the current state. `true` always ends checked |
| Date, time, range slider                 | `form_input`              | Typed dates depend on locale; slider dragging isn't built                              |
| Upload button                            | `file_upload`             | A plain click opens a file window the agent cannot use                                 |

On any other element `form_input` returns an error naming the right tool.

## Built

| Tool                                                | Notes                                                                                                                                                                                    |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ `tabs_list`, `tab_open`, `tab_close`             | Only the agent's tab group. `createIfEmpty` creates the group; closing its last tab removes it.                                                                                          |
| ✅ `navigate`                                       | Without `tabId`, uses the group's first tab. `"back"` and `"forward"` need a `tabId`.                                                                                                    |
| ✅ `get_page_text`                                  | 50,000 characters per call; `offset` for the rest.                                                                                                                                       |
| ✅ `read_page`                                      | The accessibility tree, with refs. [How refs work](How-it-works/read-page-refs.md)                                                                                                       |
| ✅ `find`                                           | Up to 20 matches for a few words, with refs; also inside one element. No AI model, so words, not meaning. [How it works](How-it-works/find.md)                                           |
| ✅ `computer`: `screenshot`, `wait`                 | `scale` shrinks the image, but coordinates are always in the full-size frame. `wait` is at most 10 s.                                                                                    |
| ✅ `computer`: `zoom`                               | One area, drawn again up to 4 times larger. A canvas and iframes from other sites stay soft. [Step 5](../Build-guide/step-05-screenshots.md)                                             |
| ✅ `computer`: clicks, `hover`, `scroll`            | By `coordinate` or `ref`. **Known gap:** `hover` fires `mouseenter`, but CSS `:hover` styles do not show, so CSS-only hover menus stay closed. Not investigated.                         |
| ✅ `computer`: `type_text`, `press_key`             | Page-zoom keys are refused. Left out on purpose: click modifiers and key repeat.                                                                                                         |
| ✅ `computer`: `wait_for`, and auto-wait            | `wait_for` waits for text; every action that changes the page waits by itself and lists the tabs it opened as `newTabs`. [Auto-wait](How-it-works/auto-wait.md)                          |
| ✅ `form_input`                                     | See the table above. No visibility check: fields inside a collapsed `<details>` are still set.                                                                                           |
| ✅ `file_upload`                                    | The user picks the file in Chrome's own window. [How it works](How-it-works/file-upload.md)                                                                                              |
| ✅ `check_downloads`, `save_page_as_pdf`            | The files the agent's tabs download, and a page as PDF; the user chooses where each goes. [How it works](How-it-works/downloads.md)                                                      |
| ✅ `javascript_tool`                                | The most security-sensitive tool: the user allows each run by default. [How it runs](How-it-works/javascript-tool.md), [approval](How-it-works/javascript-approval.md)                   |
| ✅ `handle_dialog`                                  | Answers an alert, confirm, prompt or leave-page dialog. [Dialogs](How-it-works/dialogs.md)                                                                                               |
| ✅ `read_network_requests`, `read_console_messages` | What DevTools' Network and Console tabs show, with secrets hidden. [Inspect](How-it-works/inspect.md)                                                                                    |
| ✅ `browser_batch`                                  | 1 to 20 calls in one; refuses `javascript_tool` and `file_upload`. [Batches](How-it-works/browser-batch.md)                                                                              |
| ✅ Iframes                                          | The reading tools, refs, `wait_for` and `file_upload` work inside iframes, also those of other sites; blocked ones are not read or clicked. [Step 11](../Build-guide/step-11-iframes.md) |

## Planned

In the suggested order, which is not agreed yet.

| Tool                                                        | Difficulty | Usefulness | Notes                                                                                                                   |
| ----------------------------------------------------------- | ---------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| ⬜ `computer`: `left_click_drag`, `scroll_to`               | ★★★★☆      | Low–medium | Sites handle drag-and-drop differently ([step 6](../Build-guide/step-06-mouse-keyboard.md#not-built-yet)).              |
| ⬜ Network and console tools in cross-site iframes          | ★★★☆☆      | Low–medium | Left out of [step 11](../Build-guide/step-11-iframes.md): adverts and trackers would fill the lists.                    |
| ⬜ `record`                                                 | ★★★★★      | Low        | A tab as a WebM video ([step 13](../Build-guide/step-13-record-overlay.md)). Lots of work for a nice-to-have.           |
| ⬜ Download a file that Chrome would show, such as an image | ★★☆☆☆      | Low        | `navigate` already downloads the others.                                                                                |
| ⬜ `file_upload` from a path the user gives                 | ★★★☆☆      | Low        | Left out for now: picking the file covers it ([plan](How-it-works/file-upload.md#8-not-built-the-user-names-the-file)). |

## Open question: tool names

The tab tools have this project's own short names; Claude in Chrome calls them `tabs_context_mcp`, `tabs_create_mcp` and `tabs_close_mcp`. A model may do better with names it has seen before, though that is unverified. Switching means renaming the three tools and every description that mentions them. `find`, `form_input`, `file_upload`, `read_network_requests` and `read_console_messages` already use its names.
