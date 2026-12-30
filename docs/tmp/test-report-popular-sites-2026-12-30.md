# Test on popular sites, 2026-12-30

**Result: 14 of the 15 sites could be opened, read and used; Amazon asked for a robot check. The first run found one critical problem: when a page's browser zoom was not 100%, screenshots were wrong and `zoom` showed the wrong area. It is fixed, and a second run on all the sites confirmed it.**

- **Where:** the user's own Chrome 159, through the relay, in tabs opened in the background, with no human input during the runs; branch `feature/zoom` (not committed), version 0.1.8. The cause was checked in separate Chrome windows.
- **Two runs:** before the fix, and after it with the extension reloaded and the relay restarted.
- **What was done:** opening, searching, clicking, typing, scrolling, reading, screenshots, and the new `zoom`. No login, post or purchase.
- **Automated:** 297 of 297 tests, 4 of them new, for browser zoom. The 293 before the fix also passed, because none covered it.

"Browser zoom" here is the user's own setting (Ctrl and + or -), which Chrome remembers for each site. `zoom` is the new tool action.

## Problems found

| #   | Severity     | Problem                                                                                                                                         | Now   |
| --- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1   | **Critical** | With a browser zoom other than 100%, a screenshot had the wrong size and, on a scrolled page, showed the wrong part of it                       | Fixed |
| 2   | **Critical** | The same cause: `zoom` captured the wrong area                                                                                                  | Fixed |
| 3   | Minor        | `navigate` says a page has loaded while it shows a "Just a moment" check (Stack Overflow, npm, in both runs); known since 2026-12-27            | Open  |
| 4   | Minor        | `wait_for` did not find the grey hint text inside an empty field ("Choose starting point" in Google Maps), which is visible. `find` does        | Open  |
| 5   | Minor        | A screenshot of npm straight after `wait_for` had no text in it, because the page's fonts were still loading. The next one was right. Seen once | Open  |

### Problems 1 and 2: browser zoom

This Chrome shows GitHub at 80% and YouTube at 67%. The other sites were at 100% and were not affected.

**The two runs in the user's own Chrome:**

| Check                                                                    | Before the fix                                 | After the fix                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------- |
| GitHub, 80%: size of a screenshot                                        | Reported 1256×1043, in fact 1570×1303          | 1256×1043, as reported                         |
| GitHub, scrolled: click on "Documentation" where the screenshot shows it | Opened the file `tsconfig.json`, with no error | Opened playwright.dev, the right page          |
| GitHub: `zoom` on the open Code menu                                     | Wrong area, too far right and down             | The whole menu, sharp                          |
| YouTube, 67%: size of a screenshot                                       | Reported 1508×1251, in fact 2261×1876          | 1508×1335, as reported (the window was taller) |
| YouTube, scrolled: click on the arrow that opens a video's chapters      | Not tried                                      | Opened the chapters                            |
| YouTube, scrolled: `zoom` on a video's picture                           | Not tried                                      | The right picture                              |

**Cause.** The area to capture was given to Chrome in the page's own pixels (CSS px), but Chrome reads it in window pixels. The two are the same only at 100%. Problem 1 is older than `zoom`: `main` has it too.

**The fix,** in `extension/src/tools/page/screenshot.ts`: multiply the area's position and size by the browser zoom, which Chrome already reports (`cssVisualViewport.zoom`). Clicks are not multiplied: Chrome takes those in CSS px. `chrome-devtools-cli` [does the same](https://docs.rs/chrome-devtools-cli/latest/src/chrome_devtools_cli/commands/screenshot.rs.html).

**More zoom levels, in a separate Chrome,** with a box at a known place: the size of a screenshot, at full and half scale, what `zoom` shows, and a click at the place the screenshot shows.

| Browser zoom                    | Before        | After          |
| ------------------------------- | ------------- | -------------- |
| 100%                            | 2 of 2 right  | 4 of 4 right   |
| 50%, 67%, 80%, 125%, 150%, 200% | 0 of 12 right | 24 of 24 right |

Each was checked at the top of the page and scrolled down; "After" also on a screen with double pixel density.

## Sites, in the second run

| Site                                  | What was done                                                                          | Result                                |
| ------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------- |
| Wikipedia (English, Japanese, Arabic) | Search, open an article, `find` in each script, `zoom`                                 | Pass                                  |
| GitHub                                | Repository, Code menu, README link, Issues tab, `zoom`                                 | Pass                                  |
| Google Search, DuckDuckGo             | Type a search and read the results                                                     | Pass                                  |
| Google Maps                           | Open a place by address, Directions, zoom the map with the wheel, `zoom`               | Pass, with problem 4 in the first run |
| YouTube                               | Search, scroll, open a video's chapters, `zoom`; no video was opened                   | Pass                                  |
| Reddit                                | Read a community, scroll, open a post                                                  | Pass                                  |
| Stack Overflow, npm                   | Read a question; package page, its Versions tab, `zoom`                                | Pass, with problems 3 and 5           |
| BBC News                              | Open the menu; open a section                                                          | Pass                                  |
| MDN, Python docs                      | Follow a link; search and open a result                                                | Pass                                  |
| Hacker News                           | Scroll, next page, back                                                                | Pass                                  |
| W3Schools                             | Type in the editor and run it; all the text arrived                                    | Pass                                  |
| Amazon                                | Showed "Click the button below to continue shopping" instead of the shop, in both runs | Not tested, stopped there             |

The `type_text` problem seen on W3Schools on 2026-12-27 did not appear in either run. That does not show that it is gone.

## The new `zoom` action, after the fix

| Site          | Area                                                                       | Result                                                                |
| ------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Wikipedia     | Small periodic table beside the article                                    | Right area, sharp, 4 times larger                                     |
| npm           | The three badges (pictures)                                                | Right area, sharp, 4 times larger                                     |
| GitHub (80%)  | The open Code menu; on a scrolled page, the badges and links of the README | Right area, sharp                                                     |
| YouTube (67%) | A video's picture, on a scrolled page                                      | Right area; as sharp as the picture itself                            |
| Google Maps   | Names on the map                                                           | Right area and readable, but soft: the map is a canvas, a known limit |

## Not tested

- In the user's own Chrome: a browser zoom above 100%, and a high-resolution screen. Both were checked in a separate Chrome.
- Pinch zoom on a touchpad.
- Anything behind a login, playing video, payment pages, downloads, `file_upload`, `save_page_as_pdf`, the JavaScript approval window, macOS and Linux.
