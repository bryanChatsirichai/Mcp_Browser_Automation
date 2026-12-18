# Build status

Where this project stands against the [Build guide](../Build-guide/README.md), and how each part was checked. Updated 2026-12-05. Checks marked **not run** still need a person (or a browser-capable agent) in Chrome.

| Document                           | What it covers                                          |
| ---------------------------------- | ------------------------------------------------------- |
| This file                          | Which steps are built, and what was checked             |
| [tool-roadmap.md](tool-roadmap.md) | Every tool, built or planned, with difficulty and notes |

[How-it-works/](How-it-works/) explains how each built feature works, why it works that way, and how it was checked:

| Document                                                      | What it covers                                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [read-page-refs.md](How-it-works/read-page-refs.md)           | How `read_page` makes refs and how other tools use them                                                     |
| [javascript-tool.md](How-it-works/javascript-tool.md)         | How `javascript_tool` runs code, its limits and its browser checks                                          |
| [javascript-approval.md](How-it-works/javascript-approval.md) | The JavaScript setting and the window where the user allows each run, why it works that way, and its checks |
| [browser-batch.md](How-it-works/browser-batch.md)             | How `browser_batch` checks and runs a list of calls, and why the relay runs it                              |
| [dialogs.md](How-it-works/dialogs.md)                         | How native dialogs are caught and answered with `handle_dialog`                                             |
| [auto-wait.md](How-it-works/auto-wait.md)                     | How actions wait for the page (page loads, data requests, changes) and how `wait_for` waits for text        |
| [inspect.md](How-it-works/inspect.md)                         | How `read_network_requests` and `read_console_messages` work, how they hide secrets, and their checks       |

## Summary

Steps 0 to 3 are built. Steps 4 to 8 have their core built: an agent can open tabs, load pages, read their text and accessibility tree, take screenshots, click, type, scroll, fill in forms, run JavaScript and send several actions in one call. Of the later steps, step 10 (the request list, the console read and dialog handling), browser auto-start (step 12) and argument validation (step 14) exist, and so do auto-wait and `wait_for`, built outside the numbered steps.

```text
 FOUNDATION        0  Project skeleton                  BUILT
                   1  Relay speaks MCP                  BUILT
                   2  Extension connects                BUILT
                   3  Round trip, first tools           BUILT
 DRIVING A PAGE    4  Debugger, navigate, checks        PARTLY   (no "other tabs", no CDP hooks)
                   5  Screenshots                       PARTLY   (no zoom)
                   6  Mouse and keyboard                PARTLY   (no drag)
                   7  Reading the page                  PARTLY   (no find)
                   8  JavaScript, forms, batch          PARTLY   (no label-to-control refs)
 AROUND THE PAGE   9  Files                             planned
                  10  Inspect                           BUILT
                  11  Iframes                           planned
                  12  Remote access                     PARTLY   (auto-start only; no token)
                  13  Recording, overlay                planned
 FINISH           14  Hardening                         PARTLY   (argument validation, unit tests)
```

Each step file ends with a **Not built yet** list giving the details.

## Tools

Thirteen tools are built: `tabs_list`, `tab_open`, `tab_close`, `navigate`, `get_page_text`, `read_page`, `computer` (screenshot, wait, wait_for, four clicks, hover, type_text, press_key, scroll), `form_input`, `javascript_tool`, `browser_batch` (several of the others in one call) `handle_dialog` (answers an alert, confirm, prompt or leave-page dialog), and `read_network_requests` and `read_console_messages` (what DevTools' Network and Console tabs show, with secrets hidden). Actions that can change the page wait for it to finish reacting ([auto-wait](How-it-works/auto-wait.md)) and list any tab they opened as `newTabs`. [tool-roadmap.md](tool-roadmap.md) has each one's notes and the planned tools.

Known issue: a tab opened with `window.open` is not listed in `newTabs` ([auto-wait.md](How-it-works/auto-wait.md#8-limits)).

## Verification

### Automated

Run 2026-12-04. The `npm run check`, `npm run build` and `npm test` rows were run again 2026-12-18, the `npm run format:check`, `tools/list` and `browser_batch` rows 2026-12-05.

| Check                                                         | Result                                                                                                                                                                                                                                              |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                               | Pass                                                                                                                                                                                                                                                |
| `npm run build`                                               | Pass; writes `extension/dist/` and `install.json`                                                                                                                                                                                                   |
| `npm test`                                                    | 128 pass, 0 fail (`approval` 11, `autowait` 3, `axtree` 6, `batch` 6, `dialogs` 7, `errors` 2, `form` 8, `frame` 5, `messages` 11, `network-log` 9, `policy` 9, `popup-view` 5, `probe` 5, `redact` 11, `relay-lib` 17, `requests` 6, `settings` 7) |
| `npm run format:check` on `relay/`, `extension/src/`, `test/` | Pass                                                                                                                                                                                                                                                |
| `initialize`                                                  | Returns `browser-bridge` 0.1.0                                                                                                                                                                                                                      |
| `tools/list` without `initialize`                             | Lists all 11 tools                                                                                                                                                                                                                                  |
| `tools/call` with no extension                                | `isError`, "No browser connected", at once                                                                                                                                                                                                          |
| `browser_batch` with no extension                             | A step missing `tabId` and a `javascript_tool` step are both listed and nothing runs; a valid batch returns `Step 1` with `NO_EXTENSION` and "1 of 2 steps were not run"; empty `actions` is refused by the schema                                  |
| Unknown tool                                                  | JSON-RPC error `-32602` ("Tool … not found")                                                                                                                                                                                                        |
| Argument of the wrong type                                    | `isError`, "Input validation error" naming the field                                                                                                                                                                                                |
| Forged `Host`, web `Origin`, `X-Forwarded-For`                | 403, 403, 403                                                                                                                                                                                                                                       |
| `GET /mcp`, `GET /nope`, one `Accept` type                    | 405, 404, 406                                                                                                                                                                                                                                       |

The relay checks ran against a separate relay with `BROWSER_LAUNCH=off`.

### In Chrome

| Date       | What                                                                                                                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-18 | `tab_open` through Claude Code                                                                                                                                       | Opens a tab in the group; after the group was closed, a new group with a new id                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-11-22 | `navigate` to Wikipedia's "Nvidia" article, then `get_page_text`                                                                                                     | All 130,835 characters in 3 calls (offset 0, 50,000, 100,000), nothing lost or repeated                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-11-30 | `read_page`, `form_input` on [test_form.html](../../test/pages/test_form.html)                                                                                       | Pass; see [tool-roadmap.md](tool-roadmap.md) for the known gaps                                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-12-01 | `computer` by `ref` on [test_ref.html](../../test/pages/test_ref.html)                                                                                               | All four clicks, `hover` and `scroll`, `STALE_REF`, `NOT_VISIBLE`, `BAD_ARGS` as expected                                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-01 | `javascript_tool`, 13 cases                                                                                                                                          | All pass; see [javascript-tool.md](How-it-works/javascript-tool.md#7-browser-checks)                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-05 | `browser_batch` on [test_form.html](../../test/pages/test_form.html) and [test_ref.html](../../test/pages/test_ref.html)                                             | Labelled results and image, stop at `STALE_REF`, refusals with nothing run; see [browser-batch.md](How-it-works/browser-batch.md#7-checks)                                                                                                                                                                                                                                                                                                               |
| 2026-12-05 | Pages that change after an action, on [test_dynamic.html](../../test/pages/test_dynamic.html)                                                                        | Spinner, late button and delayed navigation need a `computer` `wait` (no settle yet); an in-page modal and new tabs work as they are                                                                                                                                                                                                                                                                                                                     |
| 2026-12-05 | Native dialogs on [test_dynamic.html](../../test/pages/test_dynamic.html)                                                                                            | Alert, confirm, prompt and a late alert are returned at once and answered with `handle_dialog`; see [dialogs.md](How-it-works/dialogs.md#5-checks)                                                                                                                                                                                                                                                                                                       |
| 2026-12-07 | `javascript_tool`'s setting and approval window on [test_dynamic.html](../../test/pages/test_dynamic.html), 12 cases                                                 | All pass; see [javascript-approval.md](How-it-works/javascript-approval.md#9-checks)                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-09 | Auto-wait network watching on [test_network.html](../../test/pages/test_network.html), 6 cases, through the local test server                                        | All pass: `navigate` waits for data fetched at start; a click waits for its search; typing waits for a debounced request; a page that checks its server every second and a busy embedded frame do not hold a click; a 15 s job returns busy at 5 s and stops the batch, then `wait_for` sees it finish                                                                                                                                                   |
| 2026-12-09 | Auto-wait page watching on [test_dynamic.html](../../test/pages/test_dynamic.html), 6 cases, and `form_input` after its move to `injected/form.ts`, 7 cases          | All pass: a click that changes nothing returns in about 0.3 s; text edited in place for 1 s is waited for; a page that never goes quiet returns at 3 s with a note; typing waits for a debounced filter; a link's page load is waited for; `handle_dialog` returns the next dialog at once; `form_input` sets and refuses as before                                                                                                                      |
| 2026-12-09 | `computer` `wait_for` on [test_dynamic.html](../../test/pages/test_dynamic.html), 8 cases                                                                            | All pass: spinner gone, results found, text in a web component, a page that breaks `MutationObserver`, a navigation, a dialog during the wait, `WAIT_TIMEOUT`, `BAD_ARGS`; see [auto-wait.md](How-it-works/auto-wait.md#9-checks-to-run-once-built)                                                                                                                                                                                                      |
| 2026-12-12 | Auto-wait when a click moves the tab to a blocked site, a failing action, and `textGone` for absent text, on [test_dynamic.html](../../test/pages/test_dynamic.html) | All pass: the click returns with no wait note, and the next call on the tab (`get_page_text`, `screenshot`) returns `BLOCKED`; a stale ref fails at once with `STALE_REF`; `textGone` returns the "was not on the page" note                                                                                                                                                                                                                             |
| 2026-12-12 | `read_console_messages` and `read_network_requests` on [test_network.html](../../test/pages/test_network.html), through the local test server                        | All pass: earlier console lines, an uncaught error with its location and Chrome's 404 warnings; filters; only the new page's messages after navigating; the request list with successful images hidden; one request in full; the `Authorization` header, login bodies and a returned token `[hidden]`, `/api/authors` not; a long reply read in parts; a binary reply noted; `BAD_ARGS` for an unknown number; see [inspect.md](How-it-works/inspect.md) |
| 2026-12-18 | `handle_dialog` on [test_dynamic.html](../../test/pages/test_dynamic.html), through Claude Code and by a script in headless Chrome 159                               | All pass: alert, confirm, prompt, a late alert, a second dialog, a leave-page dialog, no dialog open, and a request the page sends on OK is waited for; see [dialogs.md](How-it-works/dialogs.md#5-checks)                                                                                                                                                                                                                                               |

### Not run

No recorded run for these. Each is a "Done when" item from the step named.

- **Step 2:** relay stop and restart reconnects with no click; a terminated worker restarts within 30 s; a second profile shows "Taken over" and Reconnect takes the relay back; a browser restart reconnects.
- **Step 3:** `tab_close` with a group tab removes it, and with one of your own tabs returns `NOT_IN_GROUP`; `tabs_list {"createIfEmpty": true}` opens a new window; Disconnect during a slow call returns "Browser disconnected mid-call"; two calls at once run in order.
- **Step 4:** `navigate` shows the debugging bar; a blocked site returns `BLOCKED`; an unknown domain returns `NAVIGATE_FAILED`; back and forward; Disconnect removes the bar. `navigate` without `tabId` when no group exists returns the site's URL (the fix described in [tool-roadmap.md](tool-roadmap.md)).
- **Step 5:** screenshot size on a HiDPI display, and of a background tab.
- **Step 6:** clicks at screenshot coordinates, typing with `submitKey`, `ctrl+a`, the zoom refusal, all on a background tab.
- **Popup:** changing "Open agent tabs in" disconnects; editing a site list and then clicking "Allow file://" straight away keeps both changes.

## Next

1. Run the **Not run** checks, starting with the `navigate` fix.
2. Decide the open question of tool names ([tool-roadmap.md](tool-roadmap.md)).
3. Continue with the planned tools in [tool-roadmap.md](tool-roadmap.md), or step 12's token if remote access is needed.
