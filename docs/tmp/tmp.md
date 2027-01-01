# Where I left off

**2027-01-01.** All 17 tools are built, extension version 0.1.8. Everything is merged to `main`, last [pull request 21](https://github.com/bryanChatsirichai/Mcp_Browser_Automation/pull/21): four fixes and shorter docs. All 320 tests pass.

**Last test:** both files in [Testing](../Testing/), run from top to bottom. Nothing failed, and no new bug was found in the tools. The worst result is a known bug that was missing from this list: bug 16.

- [Local test pages](test-report-local-2027-01-01.md): 13 pass, 1 known, 6 not run because they need me at the browser
- [Popular websites](test-report-common-sites-2027-01-01-2.md): 11 pass, 2 flaky, 2 known, 1 caused by the site. All 15 sites could be used, npm too

Not certain: whether the newest build was loaded. The relay's log was not visible, and the extension's code last changed on 2027-01-01 at 11:45.

## Do next

1. [ ] **Fix bugs 1 and 16 together:** a click by ref presses something else, or nothing, and reports success. Probably one fix: `refPoint` in `refs.ts` returns the element's centre without checking that it is inside the window, or that the element is what is there. Then run W04 and the click cases again.
2. [ ] **Correct the known bugs in [Status](../Status/README.md#known-bugs):** add bug 16, remove the one about `navigate` without `tabId` in a batch (it cannot happen), and say that `find` sees hint text only when the field has no label.
3. [ ] **Fix the unreliable relay test,** "a web page cannot connect as the extension" in `test/relay.test.ts`. It failed 5 of 48 times, so GitHub's checks can fail by chance. Then remove its note from [Status](../Status/README.md#automated).
4. [ ] **Correct the test instructions.** Most important: in [public-sites.md](../Testing/public-sites.md), ask for a window at least 1200 px wide that is left alone (W01, W06), and make W07 look for its text inside the iframe, as its last wait always succeeds now. In [local-pages.md](../Testing/local-pages.md), read the slider's number in L11 before the next drag. The rest is in [the report](test-report-common-sites-2027-01-01-2.md#suggested-changes-to-public-sitesmd).
5. [ ] **Run P1 to P6** of [local-pages.md](../Testing/local-pages.md#4-cases-that-need-a-person) while I am at the browser: code approval, upload, downloads, PDF, sign-in pop-up, extension reload. Reload the extension first, so that the build is known.
6. [ ] **Try a real task in a new chat, on a site I log in to.** Not tested so far. See also whether the agent waits by itself when a page is not ready (bug 6).
7. [ ] **Test in a new chat** that the agent picks these tools by itself, with the test pages running:

   | Tool              | Say                                                                                               |
   | ----------------- | ------------------------------------------------------------------------------------------------- |
   | `left_click_drag` | "On http://127.0.0.1:8123/test_drag.html move Order 102 to Done"                                  |
   | `scroll_to`       | "Show me the Far button on http://127.0.0.1:8123/test_ref.html"                                   |
   | `check_downloads` | "Download the report from http://127.0.0.1:8123/test_downloads.html and tell me the total" (1200) |
   | `find`            | "Find the register link on http://127.0.0.1:8123/test_find.html" (it says "Create account")       |

8. [ ] **Set "Run code on websites" back to "Ask me first"** in the popup, unless "Always allow" is meant.

## Decide

- **Who may use the relay?** Any program on this computer, and any browser extension, can connect now. Worth closing before building anything new: [hardening.md](../Planned/hardening.md#still-to-do).
- **Must GitHub's checks pass before a merge?** The `main-protection` rule does not ask for it.
- **What to build next?**
  - A marker on the page that shows where the agent clicks: [overlay.md](../Planned/overlay.md)
  - "Ask me first" for clicks and typing, or a read-only mode: [hardening.md](../Planned/hardening.md#still-to-do)
  - Network and console tools in iframes of other sites, and small additions: [tool roadmap](../Status/tool-roadmap.md#planned)

## Open bugs

Fix only if I agree. The numbers stay the same, as reports refer to them. Bug 12 was removed: a batch refuses a `navigate` without `tabId`.

| #   | Bug                                                                                                                                 | Way round it, or what is known                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | A click by ref presses a fixed header that covers the element, with no error. **Fix first, with 16**                                | `scroll_to` first                                                                                                        |
| 2   | Right after the browser starts, the first page can miss a click                                                                     | 4 of 8 in a test; cause not known                                                                                        |
| 3   | `type_text` says it worked when the page takes the focus away halfway                                                               | Seen on W3Schools                                                                                                        |
| 4   | A dialog opened on mouse-down: the release still goes through after it is answered                                                  |                                                                                                                          |
| 5   | Older Claude models may shrink a screenshot, so clicks by position could be about 7% off                                            | From the docs, not tried                                                                                                 |
| 6   | `navigate` says "loaded" too early: Google Maps still blank; a check page on Stack Overflow, eBay and npm                           | `wait_for` a word from the page. The checks went away by themselves in the last test; npm asked for a person once before |
| 7   | `wait_for` does not see the grey hint text in an empty field                                                                        | `find` does, but only when the field has no label                                                                        |
| 8   | `find` does not see a field that has no name                                                                                        | `read_page` does                                                                                                         |
| 9   | `find` does not know "slider" as a kind of element                                                                                  | Use the slider's name                                                                                                    |
| 10  | A screenshot taken while fonts load can have no text                                                                                | Seen once, on npm                                                                                                        |
| 11  | `save_page_as_pdf` told the agent to stop after one 45 s wait instead of two                                                        | Seen once, not reproduced                                                                                                |
| 13  | A page can still imitate the "untrusted" tag with a zero-width character inside its name                                            | The random id still protects the real tag. Fix in `fence`, `relay-lib.ts`, whose comment says "cannot copy the tag"      |
| 14  | A `navigate` that is still loading after 30 s has no note for the model                                                             | Comments in `batch.ts` and `server.ts` say there is one                                                                  |
| 15  | A click by ref in an iframe was lost, with no error                                                                                 | Seen once, on `test_iframe.html`; 62 tries after it worked                                                               |
| 16  | A click by ref on something outside the screen, such as a link in a closed side menu, is lost, with no error. **Fix first, with 1** | Seen on Python docs in a window 1005 px wide. Open the menu first. It should be `NOT_VISIBLE`                            |

## Small changes to decide

None done. R1 to R3 come from the tests on websites.

- **R1** A batch stops when a request stays open for 5 s, although the page can be used: YouTube, DuckDuckGo. By design, but it costs a call.
- **R2** `find` returns very long link addresses on shops: eBay, 20 matches.
- **R3** A position is used even when the window has changed size since the screenshot, so a click or drag can miss, with no error. Seen once, on W3Schools.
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

- **In my own Chrome:** an old ref after the worker restarts; browser zoom above 100%; a file from my own tab stays hidden; "Save without asking"; the approval window and the popup since the code cleanup.
- **Anywhere:**
  - Pinch zoom on a touchpad
  - Sites that need a login, also drags there, such as Trello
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
5. For a full test run, tell the agent to follow [local-pages.md](../Testing/local-pages.md), then [public-sites.md](../Testing/public-sites.md).
