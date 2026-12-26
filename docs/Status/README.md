# Build status

Where this project stands against the [Build guide](../Build-guide/README.md), and how each part was checked. Updated 2026-12-26.

[tool-roadmap.md](tool-roadmap.md) lists every tool, built or planned. [How-it-works/](How-it-works/) explains each built feature, why it works that way, and its checks:

| Document                                                      | What it covers                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [read-page-refs.md](How-it-works/read-page-refs.md)           | How `read_page` makes refs and how other tools use them                                 |
| [auto-wait.md](How-it-works/auto-wait.md)                     | How actions wait for the page, and how `wait_for` waits for text                        |
| [file-upload.md](How-it-works/file-upload.md)                 | How `file_upload` lets the user pick a file for an upload button                        |
| [dialogs.md](How-it-works/dialogs.md)                         | How native dialogs are caught and answered with `handle_dialog`                         |
| [browser-batch.md](How-it-works/browser-batch.md)             | How `browser_batch` checks and runs a list of calls                                     |
| [javascript-tool.md](How-it-works/javascript-tool.md)         | How `javascript_tool` runs code, and its limits                                         |
| [javascript-approval.md](How-it-works/javascript-approval.md) | The JavaScript setting, and the window where the user allows each run                   |
| [inspect.md](How-it-works/inspect.md)                         | How `read_network_requests` and `read_console_messages` work, and how they hide secrets |

## Steps

```text
 FOUNDATION        0  Project skeleton                  BUILT
                   1  Relay speaks MCP                  BUILT
                   2  Extension connects                BUILT
                   3  Round trip, first tools           BUILT
 DRIVING A PAGE    4  Debugger, navigate, checks        PARTLY   (no "other tabs", no hooks for iframes)
                   5  Screenshots                       PARTLY   (no zoom)
                   6  Mouse and keyboard                PARTLY   (no drag)
                   7  Reading the page                  PARTLY   (no find)
                   8  JavaScript, forms, batch          PARTLY   (no label-to-control refs)
 AROUND THE PAGE   9  Files                             PARTLY   (uploads the user picks; no storage, PDF or downloads)
                  10  Inspect                           BUILT
                  11  Iframes                           planned
                  12  Remote access                     PARTLY   (auto-start only; no token)
                  13  Recording, overlay                planned
 FINISH           14  Hardening                         PARTLY   (argument validation, unit tests)
```

Auto-wait and `wait_for` are built too, outside the numbered steps. The file of each partly built step says what is missing.

## Verification

### Automated

Last run 2026-12-26, except the `browser_batch` row (2026-12-05), the unknown-tool row and the 406 (2026-12-04). The relay rows ran against a separate relay with `BROWSER_LAUNCH=off`.

| Check                                          | Result                                                                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check`, `npm run build`               | Pass                                                                                                                                 |
| `npm test`                                     | 160 pass, 0 fail                                                                                                                     |
| `npm run format:check` on the code and tests   | Pass                                                                                                                                 |
| `tools/list` without `initialize`              | Lists all 14 tools                                                                                                                   |
| **Relay:** `tools/call` with no extension      | `isError`, "No browser connected", at once                                                                                           |
| `browser_batch` with no extension              | Lists every wrong step and runs nothing; a valid batch stops at step 1 with `NO_EXTENSION`; empty `actions` is refused by the schema |
| Unknown tool; argument of the wrong type       | JSON-RPC error `-32602`; `isError` naming the field                                                                                  |
| Forged `Host`, web `Origin`, `X-Forwarded-For` | 403 each                                                                                                                             |
| `GET /mcp`, `GET /nope`, one `Accept` type     | 405, 404, 406                                                                                                                        |

### In Chrome

All passed. The pages are in [test/pages/](../../test/pages/); each linked file lists its cases.

| Date       | What                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-18 | `tab_open`, also after the group was closed                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-11-22 | `get_page_text` on a 130,835-character Wikipedia article: 3 calls, nothing lost or repeated                                                                                                                                                                                                                                                                                                                          |
| 2026-11-30 | `read_page` and `form_input`                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-01 | `computer` by `ref`: the four clicks, `hover`, `scroll`, and their errors. `javascript_tool` ([cases](How-it-works/javascript-tool.md#7-browser-checks))                                                                                                                                                                                                                                                             |
| 2026-12-05 | `browser_batch` ([cases](How-it-works/browser-batch.md#7-checks)) and native dialogs                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-07 | `javascript_tool`'s setting and approval window ([cases](How-it-works/javascript-approval.md#9-checks))                                                                                                                                                                                                                                                                                                              |
| 2026-12-09 | Auto-wait and `wait_for`; the blocked-site, failed-action and absent-text cases on 2026-12-12 ([cases](How-it-works/auto-wait.md#8-checks))                                                                                                                                                                                                                                                                          |
| 2026-12-12 | `read_console_messages` and `read_network_requests` ([cases](How-it-works/inspect.md))                                                                                                                                                                                                                                                                                                                               |
| 2026-12-18 | `handle_dialog` after its fix, also by script in headless Chrome 159 ([cases](How-it-works/dialogs.md#5-checks))                                                                                                                                                                                                                                                                                                     |
| 2026-12-25 | In an incognito window: `navigate` without `tabId`, back, forward and its errors; `BLOCKED` for a metadata address and a `chrome:` URL; `tab_close`; `INCOGNITO_NOT_ALLOWED`; screenshots, clicks and keys on a tab behind others; most earlier checks again                                                                                                                                                         |
| 2026-12-25 | `newTabs` with the agent's tab in front and behind; long URLs cut; a call without `tabId` refused                                                                                                                                                                                                                                                                                                                    |
| 2026-12-25 | Pop-up windows: named in the note, by site only; a pretend sign-in completed by a person ([test_signin.html](../../test/pages/test_signin.html))                                                                                                                                                                                                                                                                     |
| 2026-12-25 | `file_upload`, by script in a throwaway Chrome 159 and by a person in their own Chrome ([cases](How-it-works/file-upload.md#7-checks)). A stopped service worker reconnected within 30 s, three times out of three; one earlier run had not after about 45 s, which did not happen again                                                                                                                             |
| 2026-12-26 | `type_text` and `press_key` running out of time, by script in a throwaway Chrome 159 with the 120 s limit cut to 5 s: the typing stops, the next call's field stays empty, and 14,189 characters typed over 4 calls arrive complete. In the user's own Chrome with the real limit, on a slow page: an agent went on from the message and completed the text; a batch stopped at the `press_key` that ran out of time |

### Not run

Each is a "Done when" item from the step named. Most need a person at the browser.

- **Step 2:** a relay restart reconnects with no click; a second profile shows "Taken over" and Reconnect takes the relay back; a browser restart reconnects.
- **Step 3:** `tab_close` with the id of one of your own open tabs returns `NOT_IN_GROUP` (checked only with ids of no open tab); Disconnect during a slow call returns "Browser disconnected mid-call"; two calls at once run in order.
- **Step 4:** the debugging bar appears on first use, and Disconnect removes it.
- **Step 5:** screenshot size on a HiDPI display.
- **Popup:** changing "Open agent tabs in" disconnects; editing a site list and then clicking "Allow file://" straight away keeps both changes.
