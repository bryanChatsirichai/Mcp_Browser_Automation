# Where I left off

**2027-01-01.** On `fix/refs-batch-fence-and-docs`, in a pull request to `main`; every other branch is merged. 17 tools are built, extension version 0.1.8. Last merged: #19 (`left_click_drag`, `scroll_to`) and #20 (`tab_close` no longer leaves a button on the bookmarks bar).

**In this pull request:**

- **Three fixes, with tests:**
  - An old ref can no longer name another element after the extension's worker restarts (`refs.ts`).
  - A `navigate` that is still loading after 30 s now stops a batch, if it was given a `tabId` (`autowait.ts`).
  - A page can no longer copy the "untrusted" tag by writing it in capitals (`relay-lib.ts`).
- **Docs:** Architecture shortened, Build-guide replaced by [Planned](../Planned/README.md) and three new pages in `How-it-works`.

All 316 tests pass.

## Do next

1. [ ] **Merge the pull request,** best after bug 12 is fixed (step 4), then switch to `main` and pull.
2. [ ] **Try the three fixes in Chrome,** after the steps in [How to run](#how-to-run).
3. [ ] **Fix the unreliable relay test,** "a web page cannot connect as the extension" in `test/relay.test.ts`. It failed 5 of 48 times, so GitHub's checks can fail by chance. Then remove its note from [Status](../Status/README.md#automated).
4. [ ] **Fix bug 12** below, then **bug 1**. The `navigate` fix above is what makes bug 12 stop a batch.
5. [ ] **Test in a new chat** that the agent picks these tools by itself, with the test pages running:

   | Tool              | Say                                                                                               |
   | ----------------- | ------------------------------------------------------------------------------------------------- |
   | `left_click_drag` | "On http://127.0.0.1:8123/test_drag.html move Order 102 to Done"                                  |
   | `scroll_to`       | "Show me the Far button on http://127.0.0.1:8123/test_ref.html"                                   |
   | `check_downloads` | "Download the report from http://127.0.0.1:8123/test_downloads.html and tell me the total" (1200) |
   | `find`            | "Find the register link on http://127.0.0.1:8123/test_find.html" (it says "Create account")       |

6. [ ] **Set "Run code on websites" back to "Ask me first"** in the popup, unless "Always allow" is meant.

## Decide

- **Who may use the relay?** Any program on this computer, and any browser extension, can connect now. Worth closing before building anything new: [hardening.md](../Planned/hardening.md#still-to-do).
- **Must GitHub's checks pass before a merge?** The `main-protection` rule does not ask for it.
- **What to build next?**
  - A marker on the page that shows where the agent clicks: [overlay.md](../Planned/overlay.md)
  - "Ask me first" for clicks and typing, or a read-only mode: [hardening.md](../Planned/hardening.md#still-to-do)
  - Network and console tools in iframes of other sites, and small additions: [tool roadmap](../Status/tool-roadmap.md#planned)

## Open bugs

Fix only if I agree.

| #   | Bug                                                                                                                                          | Way round it, or what is known                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A click by ref presses a fixed header that covers the element, with no error.                                                                | `scroll_to` first                                                                                                                |
| 2   | Right after the browser starts, the first page can miss a click                                                                              | 4 of 8 in a test; cause not known                                                                                                |
| 3   | `type_text` says it worked when the page takes the focus away halfway                                                                        | Seen on W3Schools                                                                                                                |
| 4   | A dialog opened on mouse-down: the release still goes through after it is answered                                                           |                                                                                                                                  |
| 5   | Older Claude models may shrink a screenshot, so clicks by position could be about 7% off                                                     | From the docs, not tried                                                                                                         |
| 6   | `navigate` says "loaded" while a "Just a moment" check shows                                                                                 | `wait_for` a word from the page                                                                                                  |
| 7   | `wait_for` does not see the grey hint text in an empty field                                                                                 | `find` does                                                                                                                      |
| 8   | `find` does not see a field that has no name                                                                                                 | `read_page` does                                                                                                                 |
| 9   | `find` does not know "slider" as a kind of element                                                                                           | Use the slider's name                                                                                                            |
| 10  | A screenshot taken while fonts load can have no text                                                                                         | Seen once, on npm                                                                                                                |
| 11  | `save_page_as_pdf` told the agent to stop after one 45 s wait instead of two                                                                 | Seen once, not reproduced                                                                                                        |
| 12  | **Fix this one first.** Going back or forward to a page that redirects by script takes 30 s, then stops a batch although the page has loaded | `goThroughHistory` in `tabs.ts` waits for the old entry id. Fix: done once the tab has left the starting entry and is `complete` |
| 13  | A `navigate` without `tabId` that is still loading after 30 s does not stop a batch                                                          | Give `tabId`. Cause: `withAutoWait` returns early                                                                                |
| 14  | A page can still imitate the "untrusted" tag with a zero-width character inside its name                                                     | The random id still protects the real tag. Fix in `fence`, `relay-lib.ts`, whose comment says "cannot copy the tag"              |
| 15  | A `navigate` that is still loading after 30 s has no note for the model                                                                      | Comments in `batch.ts` and `server.ts` say there is one                                                                          |

## Small changes to decide

None done.

- **B1** Request lists of closed tabs are not freed after a Disconnect, up to 500 entries each.
- **B2** JSON replies come back compacted even when nothing was hidden.
- **B3** A request body that Chrome dropped shows as text in the body; replies use a separate note.
- **B4** Long tool descriptions: `computer` 4,800 characters, `javascript_tool` 1,700.
- **B5** A call that timed out can still finish while the next one runs. Typing and keys do stop.
- **B6** Refs are not freed when a tab closes.
- **B7** Two errors in `tabs.ts` reach the model as plain `ERROR`.
- **B8** `read_page`'s `maxChars` has no upper limit, so one call can return a whole huge page.

## Not checked yet

The main list is ["Not run" in Status](../Status/README.md#not-run); for uploads, [file-upload.md](../Status/How-it-works/file-upload.md#7-checks). Also:

- **In my own Chrome:** browser zoom above 100%; a file from my own tab stays hidden; "Save without asking"; the approval window and the popup since the code cleanup.
- **Anywhere:**
  - Pinch zoom on a touchpad
  - Drags on sites that need a login, such as Trello
  - A dialog that was open before the extension attached, or when its worker restarts
  - `Runtime` is off after each console read
  - A request answered from the memory cache
  - A call longer than 120 s in Claude Code; some other clients stop at 60 s
  - Memory use over a long session

## How to run

1. `npm run build`, then reload Browser Bridge in `chrome://extensions`. For incognito tabs, also turn on "Allow in Incognito" there.
2. `npm run relay`
3. `/mcp` in Claude Code and reconnect, or it keeps the old tool list. A new chat can need it too.
4. For the test pages: `node test/server.ts`, then `http://127.0.0.1:8123/test_find.html` or another file in `test/pages`. Use `127.0.0.1`, not `localhost`. Restart the server after pulling.
