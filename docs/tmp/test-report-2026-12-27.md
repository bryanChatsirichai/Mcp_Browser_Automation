# Browser test report, 2026-12-27

**Result: downloads and `save_page_as_pdf` work, and the older tools still do.** One wrong message was seen once and not explained ([below](#one-open-question)).

- **What:** branch `feature/downloads`, version 0.1.7.
- **Where:** the user's own Chrome 159 through the browser MCP, and separate Chrome 159 windows driven by a script, both with the real relay and extension.
- **Automated:** 279 of 279 tests; type check and formatting clean.

## Downloads and PDF

Every case is in [downloads.md](../Status/How-it-works/downloads.md#7-checks). In short:

| Area                                                                       | Own Chrome | Script |
| -------------------------------------------------------------------------- | ---------- | ------ |
| "Save as" for a link, form, new tab, iframe, page that starts it by itself | Pass       | Pass   |
| Cancel; another folder; another name                                       | Pass       | Pass   |
| Slow, late and broken files                                                | Pass       | Pass   |
| A real website: 10 MB from nodejs.org                                      | Pass       |        |
| PDF of the test page, and of a Wikipedia page                              | Pass       | Pass   |
| "Save as" left unanswered for 45 s                                         | Pass       | Pass   |
| A file moved away afterwards is reported as `deleted`                      | Pass       |        |
| "Save without asking", incognito, blocked site, Disconnect                 |            | Pass   |
| A download in the user's own tab stays hidden                              |            | Pass   |

## The other tools, in the user's Chrome

| Area             | What was checked                                                                                                | Result |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | ------ |
| Iframes          | Reading 9; clicks in same-site, nested, shrunken and sandboxed ones; typing and ticking in other-site ones      | Pass   |
| Forms            | Accents, Thai and emoji; dropdown, multi-select, tick box, radio, slider, submit; an option that does not exist | Pass   |
| Waiting, `find`  | Late results, a search box that waits for typing to stop, text next to a field                                  | Pass   |
| Tabs, history    | A link to a new tab, closing it, back, forward                                                                  | Pass   |
| Dialogs          | Prompt with an answer; confirm followed by an alert                                                             | Pass   |
| Refs             | Hover, a button far down the page, a removed element refused                                                    | Pass   |
| Network, console | Lists, failed only, an uncaught error; the token and card number hidden                                         | Pass   |
| Site policy      | `chrome://settings` and a metadata address refused                                                              | Pass   |
| Public sites     | Wikipedia and nodejs.org: loading, `find`, a screenshot                                                         | Pass   |

## One open question

`save_page_as_pdf` waited 45 s for the user while an older "Save as" window was also open. Its note told the agent to stop and tell the user, which should come only after 60 s. The file was saved correctly. A unit test and three replays in a separate Chrome gave the right note, so the cause is not known.

## Not tested

- An agent choosing the new tools by itself in a new chat: this chat had the old tool list, so the two new tools were called directly on the relay.
- A download that takes minutes; macOS and Linux.
- `file_upload` and the `javascript_tool` approval window, which these changes do not touch apart from sharing the code that brings Chrome to the front.
