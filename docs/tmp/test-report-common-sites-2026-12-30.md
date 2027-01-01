# Test on common websites, with drag and scroll_to, 2026-12-30

**Result: 14 of the 15 sites could be opened, read and used; Amazon asked for a robot check. All 6 drags worked, and 11 of 12 `scroll_to` calls showed the whole target. No serious problem was found, and an old known bug (CSS hover styles) no longer happens.**

- **Where:** the user's own Chrome, through the relay, with no human input; branch `feature/drag-and-scroll-to` (pull request 19), version 0.1.8. Four tabs at once, one in front and three behind it. GitHub was at 80% browser zoom and YouTube at 67%, as set by the user.
- **What was not done:** no login, post, purchase, upload or download, and nothing that opens a window for the user to answer.
- **Automated tests:** 309 of 309, run on the same commit before this test.

## Problems found

| #   | Severity | Problem                                                                                                                                                                                                                                               | Now                                                 |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1   | Minor    | `scroll_to` on something almost as tall as the window hides its heading under a fixed top bar (MDN, "Browser compatibility"). Only what is taller than the window is shown from its beginning; this was slightly shorter, so it was put in the middle | Fixed after this test, checked in a separate Chrome |
| 2   | Minor    | `find` does not know the word "slider" as a kind of element: "slider volume" found nothing, "volume" found the slider. The list of such words is in `find.ts`                                                                                         | Open                                                |
| 3   | Minor    | `read_page` gives a ref to every element, also those it cuts off: with `maxChars` 2,500, a long Wikipedia page used up over 3,700 refs. Step 7 of the build guide says only printed elements get one. No wrong result, only memory                    | Open                                                |
| 4   | Minor    | `navigate` says a page has loaded while it shows a "Just a moment" check (Stack Overflow); known. On npm it did say that the page was still busy                                                                                                      | Open                                                |

## Better than the notes say

- **CSS `:hover` styles now show** after `hover`, in a tab in front and in one behind: the tooltip on `test_ref.html`, and the underline and preview card on Wikipedia. The docs and notes listed this as a bug; corrected. The likely reason is the change that keeps tabs drawing (pull request 17); that was not checked.
- **A click by `ref` under a fixed bar** opened the right page on the Python docs. The known bug, pressing the bar instead, did not happen there. It is not gone: it was seen by script on a test page the same day.

## Sites

| Site               | What was done                                                                            | Result                      |
| ------------------ | ---------------------------------------------------------------------------------------- | --------------------------- |
| Wikipedia          | Search, read, scroll to a section, follow a link, back, select text, hover for a preview | Pass                        |
| GitHub, at 80%     | Scroll to a README heading, select text, open a link, End key                            | Pass                        |
| YouTube, at 67%    | Open results by address, open the filters, choose one; no video was opened               | Pass                        |
| MDN                | Scroll to a slider in another site's iframe, drag two sliders, set one with `form_input` | Pass, with problems 1 and 2 |
| Google Maps        | Find a place, drag the map, scroll to "Sort" inside the side panel                       | Pass                        |
| Reddit             | Scroll to a post's comments, open them, back; network and console lists                  | Pass                        |
| W3Schools          | Its own drag and drop example; answer a confirm dialog, in an iframe                     | Pass                        |
| Stack Overflow     | Read a question, scroll to a heading in the side bar                                     | Pass, with problem 4        |
| BBC News           | Scroll to "Most read" and to the footer                                                  | Pass                        |
| npm                | Scroll to a heading, open the Versions tab                                               | Pass                        |
| DuckDuckGo, Google | Type a search, read the results, open one (DuckDuckGo)                                   | Pass                        |
| Python docs        | Scroll to a heading below the fixed bar, wheel, click                                    | Pass                        |
| Hacker News        | Scroll to "More", next page, back                                                        | Pass                        |
| Amazon             | "Click the button below to continue shopping" instead of the shop                        | Not tested, stopped there   |

## The two new actions

**`left_click_drag`: 6 of 6**

| Site              | Drag                                                                   | Result                  |
| ----------------- | ---------------------------------------------------------------------- | ----------------------- |
| MDN               | Volume to the far right, Cowbell to the left, in another site's iframe | Both moved              |
| W3Schools         | The logo into the rectangle                                            | Dropped inside          |
| Google Maps       | The map to the right and down                                          | Moved                   |
| GitHub, Wikipedia | Over a line, and over three lines                                      | The right text selected |

**`scroll_to`: 11 of 12 fully in view.** The twelfth is problem 1. The others include headings below fixed bars (GitHub, MDN, Python docs, BBC, Reddit), an element inside a scrolling panel (Google Maps), one in another site's iframe (MDN) and one in a side bar (Stack Overflow).

`zoom`, `find`, `wait_for`, `handle_dialog`, batches and working in several tabs at once all did what they should.

## Not tested

Anything behind a login (such as Trello), playing video, payment pages, `file_upload`, downloads, `save_page_as_pdf`, `javascript_tool` (it asks the user first), right click, macOS and Linux, and an agent choosing drag or `scroll_to` by itself in a new chat.
