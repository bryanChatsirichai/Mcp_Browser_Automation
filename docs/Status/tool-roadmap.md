# Tool roadmap

Every tool, built (✅) or planned (⬜). Difficulty (★ an afternoon, ★★★★★ the hardest) and usefulness are estimates. Definitions are in [relay/mcp/tools.ts](../../relay/mcp/tools.ts), handlers in [extension/src/tools/tools.ts](../../extension/src/tools/tools.ts); how each was checked is in [README.md](README.md#verification).

## How a model works on a page

1. `tab_open` a new tab, and `navigate` to the URL.
2. Find the target: a `computer` `screenshot` (read coordinates off the image), `read_page`, or on a big page `find` (get a `ref`).
3. Act with `computer`: click, drag, type, press keys, scroll, then look again.
4. `tab_close` when done, unless the user wants the tab kept.

Screenshots and coordinate clicks are enough on their own. Refs make clicks more reliable, and `form_input` and `file_upload` need them.

### Which tool for which field

| Field                                    | Tool                      | Why                                                                                                 |
| ---------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- |
| Text box, textarea, rich text            | `computer` → `type_text`  | Real key events, which autocomplete, input masks and live validation need                           |
| Buttons, links, custom `<div>` dropdowns | `computer` → `left_click` | Custom dropdowns are not `<select>`, so `form_input` can't drive them                               |
| `<select>` (single or multiple)          | `form_input`              | Chrome draws the open list itself; it probably isn't in screenshots (not checked)                   |
| Checkbox, radio                          | `form_input`              | A click toggles, so the model would need the current state. `true` always ends checked              |
| Date, time, range slider                 | `form_input`              | Typed dates depend on locale. For a slider that is not an `<input>`, `computer` → `left_click_drag` |
| Upload button                            | `file_upload`             | A plain click opens a file window the agent cannot use                                              |

On any other element `form_input` returns an error naming the right tool.

## Built

| Tool                                                | Notes                                                                                                                                                                                                      |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ `tabs_list`, `tab_open`, `tab_close`             | Only the agent's tab group. `createIfEmpty` creates the group; closing its last tab removes it.                                                                                                            |
| ✅ `navigate`                                       | Without `tabId`, uses the group's first tab. `"back"` and `"forward"` need a `tabId`.                                                                                                                      |
| ✅ `get_page_text`                                  | 50,000 characters per call; `offset` for the rest.                                                                                                                                                         |
| ✅ `read_page`                                      | The accessibility tree, with refs. [How refs work](How-it-works/read-page-refs.md)                                                                                                                         |
| ✅ `find`                                           | Up to 20 matches for a few words, with refs; also inside one element. No AI model, so words, not meaning. [How it works](How-it-works/find.md)                                                             |
| ✅ `computer`: `screenshot`, `wait`                 | `scale` shrinks the image, but coordinates are always in the full-size frame. `wait` is at most 10 s.                                                                                                      |
| ✅ `computer`: `zoom`                               | One area, drawn again up to 4 times larger. A canvas and iframes from other sites stay soft. [How it works](How-it-works/screenshots.md)                                                                   |
| ✅ `computer`: clicks, `hover`, `scroll`            | By `coordinate` or `ref`.                                                                                                                                                                                  |
| ✅ `computer`: `left_click_drag`                    | From one point to another: sliders, cards, lists, maps, text. Points only, no `ref`; a list that needs a press over 0.3 s does not start. [How it works](How-it-works/mouse-keyboard.md#2-left_click_drag) |
| ✅ `computer`: `scroll_to`                          | Brings a `ref` into view without a click. [How it works](How-it-works/mouse-keyboard.md#3-scroll_to)                                                                                                       |
| ✅ `computer`: `type_text`, `press_key`             | Page-zoom keys are refused. Left out on purpose: click modifiers and key repeat.                                                                                                                           |
| ✅ `computer`: `wait_for`, and auto-wait            | `wait_for` waits for text; every action that changes the page waits by itself and lists the tabs it opened as `newTabs`. [Auto-wait](How-it-works/auto-wait.md)                                            |
| ✅ `form_input`                                     | See the table above. No visibility check: fields inside a collapsed `<details>` are still set.                                                                                                             |
| ✅ `file_upload`                                    | The user picks the file in Chrome's own window. [How it works](How-it-works/file-upload.md)                                                                                                                |
| ✅ `check_downloads`, `save_page_as_pdf`            | The files the agent's tabs download, and a page as PDF; the user chooses where each goes. [How it works](How-it-works/downloads.md)                                                                        |
| ✅ `javascript_tool`                                | The most security-sensitive tool: the user allows each run by default. [How it runs](How-it-works/javascript-tool.md), [approval](How-it-works/javascript-approval.md)                                     |
| ✅ `handle_dialog`                                  | Answers an alert, confirm, prompt or leave-page dialog. [Dialogs](How-it-works/dialogs.md)                                                                                                                 |
| ✅ `read_network_requests`, `read_console_messages` | What DevTools' Network and Console tabs show, with secrets hidden. [Inspect](How-it-works/inspect.md)                                                                                                      |
| ✅ `browser_batch`                                  | 1 to 20 calls in one; refuses `javascript_tool` and `file_upload`. [Batches](How-it-works/browser-batch.md)                                                                                                |
| ✅ Iframes                                          | The reading tools, refs, `wait_for` and `file_upload` work inside iframes, also those of other sites; blocked ones are not read or clicked. [How it works](How-it-works/iframes.md)                        |

## Planned

| Tool                                               | Difficulty | Usefulness | Notes                                                                                                                                                                                                      |
| -------------------------------------------------- | ---------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ⬜ Network and console tools in cross-site iframes | ★★★☆☆      | Low–medium | [Left out](How-it-works/iframes.md#5-design-choices): adverts and trackers would fill the lists. Each request would need its session id, as Chrome gives a reply only to the session that saw the request. |

Larger work that is not a tool, such as the on-page overlay, is in [Planned](../Planned/README.md).

Small additions, to build if they turn out to be needed:

- **`navigate` and tabs:** a setting that lets the agent use the user's other tabs; a clear error for pages no extension may touch, such as the extension store (now `CDP_ERROR`).
- **`zoom`:** a `ref` in place of a region.
- **`left_click_drag`:** a `ref` in place of a point, Shift or Ctrl held, and dropping a file from the computer.
- **`press_key`:** `F1` to `F12`, other names for keys (`esc`, `return`), editing commands such as copy and paste, and reload keys through `chrome.tabs.reload`, since key events do not reach the browser's own shortcuts.
- **`scroll`:** a default point, the middle of the window.
- **`form_input`:** a `ref` on a checkbox's label, and `color` fields.

## Decided not to build

- **Remote access, and a file store on the relay for it:** the relay controls a logged-in browser, so it answers only its own computer. A token or a tunnel would put those logins one leaked secret away from anyone.
- **`record`, a tab as a video:** the hardest of all, and an agent cannot watch a video. Screenshots show what happened.
- **Downloading a file that Chrome would show, such as an image:** rarely needed. `screenshot` and `zoom` show it.
- **`file_upload` from a path the user gives:** picking the file in Chrome's window covers it, and a path would let the agent name any file on the computer ([more](How-it-works/file-upload.md#8-not-built-the-user-names-the-file)).
- **The tab tools' names from Claude in Chrome,** such as `tabs_context_mcp`: agents use the short names without trouble.
