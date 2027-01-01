# Build status

What is built, what is missing, and how each part was checked. Updated 2027-01-01.

[tool-roadmap.md](tool-roadmap.md) lists every tool, built or planned. [How-it-works/](How-it-works/) explains each built feature, why it works that way, and its checks:

| Document                                                      | What it covers                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [read-page-refs.md](How-it-works/read-page-refs.md)           | How `read_page` makes refs and how other tools use them                                 |
| [screenshots.md](How-it-works/screenshots.md)                 | How `screenshot` and `zoom` work, and the pixels coordinates are given in               |
| [mouse-keyboard.md](How-it-works/mouse-keyboard.md)           | How clicks, drags, `scroll_to`, typing and keys work                                    |
| [iframes.md](How-it-works/iframes.md)                         | How the tools work inside iframes, and which are not read                               |
| [find.md](How-it-works/find.md)                               | How `find` searches a page for a few words                                              |
| [auto-wait.md](How-it-works/auto-wait.md)                     | How actions wait for the page, and how `wait_for` waits for text                        |
| [file-upload.md](How-it-works/file-upload.md)                 | How `file_upload` lets the user pick a file for an upload button                        |
| [downloads.md](How-it-works/downloads.md)                     | How the agent's downloads are told apart and saved where the user says; PDFs            |
| [background-tabs.md](How-it-works/background-tabs.md)         | How clicks and screenshots work in a tab nobody can see                                 |
| [dialogs.md](How-it-works/dialogs.md)                         | How native dialogs are caught and answered with `handle_dialog`                         |
| [browser-batch.md](How-it-works/browser-batch.md)             | How `browser_batch` checks and runs a list of calls                                     |
| [javascript-tool.md](How-it-works/javascript-tool.md)         | How `javascript_tool` runs code, and its limits                                         |
| [javascript-approval.md](How-it-works/javascript-approval.md) | The JavaScript setting, and the window where the user allows each run                   |
| [inspect.md](How-it-works/inspect.md)                         | How `read_network_requests` and `read_console_messages` work, and how they hide secrets |

## What is missing

All 17 tools are built, and so are auto-wait and work inside iframes. Not built, with a design in [Planned](../Planned/README.md):

- **On-page overlay:** a glow and a cursor that show where the agent works.
- **Hardening:** one version number, and open policy decisions such as asking the user before a click.

Smaller additions are in the [tool roadmap](tool-roadmap.md#planned).

### Known bugs

Clicks and typing:

- **A click by `ref` can press a fixed header** that covers the element, when the element is already on screen under it. `scroll_to` first avoids it.
- **The first page after the browser starts can miss a click.** The cause is not known.
- **`type_text` reports success when the page takes the focus away halfway.** Seen on W3Schools.
- **A click by `ref` in an iframe was lost, with no error.** Seen once, on `test_iframe.html`; 54 tries after it worked.
- **A dialog opened by pressing the mouse button:** the release is still sent once the dialog is answered, and can click.
- **Older Claude models may shrink a full-size screenshot,** so clicks by position could be about 7% off. Worked out from the documentation, not tried.

Waiting and finding:

- **`navigate` can report a page as loaded too early:** while a "Just a moment" check shows, or while Google Maps is still blank. `wait_for` a word of the real page avoids it.
- **`wait_for` does not see the hint text in an empty field.** `find` does.
- **`find` does not find a field without a name,** which `read_page` lists, and does not know "slider" as a kind of element.
- **A screenshot taken while fonts load can have no text.** Seen once.

Files:

- **`save_page_as_pdf` told the agent to stop after one wait of 45 s instead of two.** Seen once, not reproduced.

Batches and slow pages:

- **A `navigate` without `tabId` that is still loading after 30 s does not stop a batch.** Auto-wait does not watch that call. Giving `tabId` avoids it.
- **A `navigate` that is still loading after 30 s has no note** saying what to do next, only `stillLoading: true`.

Security:

- **A page can still imitate the "untrusted" tag** by putting a zero-width character, such as U+200B, inside its name. The random id still protects the real closing tag.

## Verification

### Automated

Last run 2027-01-01 on Windows with Node 24. [checks.yml](../../.github/workflows/checks.yml) runs the same on GitHub for every pull request, on Windows and on Linux with Node 22.18, the oldest supported version.

| Check                            | Result           |
| -------------------------------- | ---------------- |
| `npm run check`, `npm run build` | Pass             |
| `npm test`                       | 320 pass, 0 fail |
| `npm run format:check -- .`      | Pass             |

[test/relay.test.ts](../../test/relay.test.ts) runs the whole relay with a stand-in for the extension. Not covered: the 180 s call timeout, the 60 s silence limit, and starting the browser. Its test "a web page cannot connect as the extension" fails now and then (5 of 48 runs): the test misses an error, while the relay does refuse the connection.

### In Chrome

All passed. The pages are in [test/pages/](../../test/pages/); each linked file lists its cases.

| Date       | What                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-18 | `tab_open`, also after the group was closed                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-11-22 | `get_page_text` on a 130,835-character Wikipedia article: 3 calls, nothing lost or repeated                                                                                                                                                                                                                                                                                                                                      |
| 2026-11-30 | `read_page` and `form_input`                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-01 | `computer` by `ref`: the four clicks, `hover`, `scroll`, and their errors. `javascript_tool` ([cases](How-it-works/javascript-tool.md#7-browser-checks))                                                                                                                                                                                                                                                                         |
| 2026-12-05 | `browser_batch` ([cases](How-it-works/browser-batch.md#7-checks)) and native dialogs                                                                                                                                                                                                                                                                                                                                             |
| 2026-12-07 | `javascript_tool`'s setting and approval window ([cases](How-it-works/javascript-approval.md#9-checks))                                                                                                                                                                                                                                                                                                                          |
| 2026-12-09 | Auto-wait and `wait_for`; the blocked-site, failed-action and absent-text cases on 2026-12-12 ([cases](How-it-works/auto-wait.md#8-checks))                                                                                                                                                                                                                                                                                      |
| 2026-12-12 | `read_console_messages` and `read_network_requests` ([cases](How-it-works/inspect.md))                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-18 | `handle_dialog` after its fix, also by script in headless Chrome 159 ([cases](How-it-works/dialogs.md#5-checks))                                                                                                                                                                                                                                                                                                                 |
| 2026-12-25 | In an incognito window: `navigate` without `tabId`, back, forward and its errors; `BLOCKED` for a metadata address and a `chrome:` URL; `tab_close`; `INCOGNITO_NOT_ALLOWED`; screenshots, clicks and keys on a tab behind others; most earlier checks again                                                                                                                                                                     |
| 2026-12-25 | `newTabs` with the agent's tab in front and behind; long URLs cut; a call without `tabId` refused                                                                                                                                                                                                                                                                                                                                |
| 2026-12-25 | Pop-up windows: named in the note, by site only; a pretend sign-in completed by a person ([test_signin.html](../../test/pages/test_signin.html))                                                                                                                                                                                                                                                                                 |
| 2026-12-25 | `file_upload`, by script in a throwaway Chrome 159 and by a person in their own Chrome ([cases](How-it-works/file-upload.md#7-checks)). A stopped service worker reconnected within 30 s, three times out of three; one earlier run had not after about 45 s, which did not happen again                                                                                                                                         |
| 2026-12-26 | `type_text` and `press_key` running out of time: the typing stops, the next call's field stays empty, and an agent went on from the message and completed the text                                                                                                                                                                                                                                                               |
| 2026-12-26 | `find`, also on four public sites ([cases](How-it-works/find.md#5-checks))                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-27 | Iframes, on [test_iframe.html](../../test/pages/test_iframe.html), W3Schools and Wikipedia: reading, clicks, typing, `form_input`, `find`, `get_page_text`, `wait_for`, and `file_upload` with a person picking the file; same-site, other-site, sandboxed and nested ones. In a throwaway headless Chrome 159 with the real extension: the same with the tab in the background, and blocked iframes, not read and not clickable |
| 2026-12-27 | Downloads and `save_page_as_pdf`, by script in a separate Chrome 159, then with a person in their own Chrome ([cases](How-it-works/downloads.md#7-checks))                                                                                                                                                                                                                                                                       |
| 2026-12-30 | `zoom`, in the user's own Chrome, on [test_zoom.html](../../test/pages/test_zoom.html); an agent in a new chat zoomed by itself. The tab flashes: a [known limit](How-it-works/screenshots.md#4-limits)                                                                                                                                                                                                                          |
| 2026-12-30 | 15 popular sites in the user's own Chrome. Screenshots and `zoom` were wrong when a site's browser zoom was not 100%; fixed, and right on the 14 sites that could be used (Amazon asked for a robot check). By script: 50% to 200%                                                                                                                                                                                               |
| 2026-12-30 | `left_click_drag`: [test_drag.html](../../test/pages/test_drag.html) and 8 drag libraries by script, in front, behind another tab and at 80% browser zoom; 14 of 14 drags in the user's own Chrome, on the test page and 6 public sites                                                                                                                                                                                          |
| 2026-12-30 | `scroll_to`: fixed headers, tall elements, scrolling boxes, iframes and a page that loads more, by script; 11 of 11 in the user's own Chrome, on the test pages and 4 public sites                                                                                                                                                                                                                                               |
| 2026-12-30 | 15 common websites in the user's own Chrome, with the two new actions: 14 used, Amazon asked for a robot check; 6 of 6 drags, 11 of 12 `scroll_to`, the twelfth fixed afterwards. CSS `:hover` styles show after `hover`                                                                                                                                                                                                         |
| 2027-01-01 | By script in headless Chrome 159, with the real relay and extension: a batch stops after a `navigate` that is still loading at 30 s; after the worker restarts, an old ref fails with `STALE_REF` and a new one clicks; a page's copy of the "untrusted" tag in capitals is changed; back and forward, 120 moves, also to pages that redirect by script, alone and in a batch                                                    |
| 2027-01-01 | In the user's own Chrome: back and forward, 24 of 24 moves, also to pages that redirect by script; a batch stops after a slow `navigate`; the "untrusted" tag in capitals; drags, forms, a dialog and iframes. 15 common websites: 14 used, npm asked for a human check                                                                                                                                                          |

### Not run

Most need a person at the browser.

- **Connection:** a relay restart reconnects with no click; a second profile shows "Taken over" and Reconnect takes the relay back; a browser restart reconnects.
- **Calls:** `tab_close` with the id of one of your own open tabs returns `NOT_IN_GROUP` (checked only with ids of no open tab); Disconnect during a slow call returns "Browser disconnected mid-call"; two calls at once run in order.
- **Debugging bar:** it appears on first use, and Disconnect removes it.
- **Screenshots:** the size on a HiDPI display.
- **Tool choice:** an agent in a new chat choosing `left_click_drag` or `scroll_to` by itself.
- **Downloads:** a download that takes minutes.
- **Iframes:** a blocked iframe in your own Chrome, and an iframe from a slow server (both checked in other ways: headless Chrome, and unit tests).
- **Popup:** changing "Open agent tabs in" disconnects; editing a site list and then clicking "Allow file://" straight away keeps both changes.
