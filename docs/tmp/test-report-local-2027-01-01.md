# Local test pages, 2027-01-01

**Result: 13 PASS, 0 FAIL, 0 FLAKY, 1 KNOWN, 6 SKIP.** No new fault of the tools was found. The one known result, L14, shows that its known bugs are still there.

- **Version:** commit `6514170`, branch `main`, no uncommitted changes. Extension version unknown: the relay was already running, so its log could not be seen. `manifest.json` says 0.1.8
- **Setup:** Chrome 159 on Windows 11, `frameWidth` x `frameHeight` 1005 x 890
- **Automated tests:** 320 of 320; `npm run check` passes

| Case                                            | Result | What differed                                                                                          |
| ----------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| L01 Tabs, addresses and errors                  | PASS   | Nothing. The six calls were sent together, not one at a time as rule 3 asks; they ran in order         |
| L02 Clicks, hover and scroll by ref             | PASS   | Nothing. N was 1692; `panel scrollTop` 200                                                             |
| L03 Stale refs, hidden elements and batch rules | PASS   | Nothing                                                                                                |
| L04 Filling in a form                           | PASS   | Nothing                                                                                                |
| L05 What `form_input` refuses                   | PASS   | Nothing                                                                                                |
| L06 `find`                                      | PASS   | Nothing                                                                                                |
| L07 Iframes                                     | PASS   | Nothing. All eight clicks arrived; the open bug of a lost click was not seen                           |
| L08 Waiting for the page                        | PASS   | Nothing                                                                                                |
| L09 Dialogs                                     | PASS   | Nothing                                                                                                |
| L10 New tabs, a blocked site, back and forward  | PASS   | Nothing                                                                                                |
| L11 Dragging, in a tab behind another           | PASS   | The slider's number could not be read, see problem 2. The thumb was exactly at the middle of the track |
| L12 Screenshots and `zoom`                      | PASS   | Nothing. `enlarged` was 4                                                                              |
| L13 Console and network                         | PASS   | Nothing. No secret was shown in any result                                                             |
| L14 Known bugs                                  | KNOWN  | All three are still there, see below                                                                   |
| P1 to P6                                        | SKIP   | Nobody said that they were at the browser                                                              |

Every case ran once; none needed a second run.

**L14 in detail**

- "`find` does not know 'slider' as a kind of element": "volume slider" gave no matches, "volume" found it.
- "`wait_for` does not see the hint text in an empty field": "Jane Doe" → `WAIT_TIMEOUT` after 2 s.
- `find` "jane doe" gave no matches, as the field has a label of its own.

## Problems found

No problem in the tools. Two in the documents:

1. **Minor: a listed bug cannot happen.** [Status](../Status/README.md#known-bugs) and bug 12 in [tmp.md](tmp.md#open-bugs) say that a `navigate` without `tabId` that is still loading after 30 s does not stop a batch. A batch refuses such a call before anything runs: "step 2 (navigate): tabId is required inside browser_batch." (L03 step 4, 1 of 1). The check is in `relay/mcp/batch.ts`, line 192. Suggestion: remove the bug from both lists.
2. **Nitpick: L11 step 2 asks for a number that is gone.** The slider writes "Slider at N.", but the next drag in the same batch replaces that line with "Order 102 is now in Done.". Suggestion: add a `get_page_text` after the first wait, or wait for "Slider at 50.".

Also, [Status](../Status/README.md#known-bugs) says of hint text that "`find` does" see it. L14 step 4 shows that this is not so when the field has a label. Suggestion: add that exception.

## Changed since the last report

There is no earlier `test-report-local-*.md`.

## Not run

- **P1 to P6:** the approval window, uploads, downloads, PDF, the sign-in pop-up, and a ref from before a reload. They need a person at the browser.
- **Whether the loaded extension is the newest build.** The last change to its code was on 2027-01-01 at 11:45. If Browser Bridge was not reloaded after that, this run tested an older build.
