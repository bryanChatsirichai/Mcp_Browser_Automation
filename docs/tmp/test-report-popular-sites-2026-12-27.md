# Test on popular sites, 2026-12-27

**Result: all 15 sites could be opened, read and used. Two serious problems turned up in tabs that are not in front; both are fixed on branch `feature/background-tabs`.**

- **Where:** the user's own Chrome 159, through the relay, with no human input; branch `feature/downloads`, version 0.1.7. Downloads and the causes below were checked in separate Chrome windows, set to "Save without asking".
- **What was done:** opening, searching, clicking, typing, scrolling, reading and screenshots. No login, post or purchase.

## Problems found

None came from the downloads work.

| #   | Severity     | Problem                                                                                                                                                  | Now   |
| --- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1   | **Critical** | A click by ref could press the wrong thing in a menu that had just opened: GitHub's "Download ZIP" opened "Security policy"                              | Fixed |
| 2   | Major        | A screenshot could hang, and hold up every later call for up to 2 minutes                                                                                | Fixed |
| 3   | Minor        | `type_text` reports success when the page takes the focus away halfway (W3Schools, while its adverts were loading)                                       | Open  |
| 4   | Minor        | `navigate` says a page has loaded while it shows a "Just a moment" check (Stack Overflow, npm). `wait_for` with a word from the page is the way round it | Open  |

**One cause for 1 and 2.** Chrome draws a tab that nobody can see about once a second, or not at all. GitHub's menu gets its final place only when it is drawn, so the click went where the menu had been; a screenshot waits for a drawing that may never come. In a tab in front, neither happened.

**The fix,** measured in a separate Chrome 159 on Windows:

|                                                 | Before               | After                  |
| ----------------------------------------------- | -------------------- | ---------------------- |
| "Download ZIP" in a background tab              | 0 of 6               | 6 of 6                 |
| Screenshots of a background tab, window visible | 7 of 10, about 0.9 s | 24 of 24, about 0.04 s |
| The same, window minimised                      | Up to 7 s            | 24 of 24, about 0.04 s |
| A click on a plain button                       | Up to 1.2 s          | 0.25 s                 |

1. While a tool works in a tab, and for 10 s after, Chrome is asked to record it as a 32×32 picture. That makes it draw the tab as if it were in front. The pictures are thrown away. An animated page costs about 20% of one CPU core during that time, and nothing afterwards.
2. A click measures again after the mouse has moved, and follows an element that moved.
3. A screenshot fails after 10 s instead of blocking the calls behind it.

**Checked again in the user's own Chrome, in a tab that was not in front, with no human input:**

| What                                                                          | Result                                                                                                     |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| An item in GitHub's moving "Code" menu                                        | 6 of 6                                                                                                     |
| Screenshots, also after a pause                                               | 14 of 14, about 0.04 s                                                                                     |
| Clicks in 5 kinds of iframe, typing in one, a form, hover, a dialog           | Pass                                                                                                       |
| A search on DuckDuckGo, Python docs, Wikipedia and YouTube, 3 or 4 times each | 15 of 15                                                                                                   |
| A search on Amazon                                                            | The words are typed and sent, then Amazon asks "I am human" after so many visits. Not a fault of the tools |

**The whole test once more, in a tab that was not in front:** 14 of the 15 sites pass, all but Amazon, for the reason above. Problem 3 showed again on W3Schools. The Japanese and Arabic pages were not repeated. "Download ZIP" was saved by the same script that had failed before the fix, and 30 of 30 further screenshots took under 0.1 s. New, and minor: `find` does not find a field that has no name, such as the one on Wikipedia's search page; `read_page` lists it.

## Sites

| Site                                  | What was done                                                 | Result               |
| ------------------------------------- | ------------------------------------------------------------- | -------------------- |
| Wikipedia (English, Japanese, Arabic) | Search, open an article, follow a link, `find` in each script | Pass                 |
| GitHub                                | Repository, Issues tab, Code menu                             | Pass, after the fix  |
| Google Search, DuckDuckGo             | Type a search and read the results                            | Pass                 |
| Google Maps                           | Open a place, Directions, zoom with the wheel                 | Pass                 |
| YouTube                               | Search, read the results, scroll; nothing was played          | Pass                 |
| Amazon                                | Search, filter by 4 stars and up                              | Pass                 |
| Reddit                                | Read a community, scroll, open a post                         | Pass                 |
| Stack Overflow, npm                   | Read a question; package page and its Versions tab            | Pass, with problem 4 |
| BBC News                              | Open a section, open the menu                                 | Pass                 |
| MDN, Python docs                      | Follow a link; search                                         | Pass                 |
| Hacker News                           | Next page, back                                               | Pass                 |
| W3Schools                             | Read a page; type in the editor's iframe                      | Pass, with problem 3 |

`find` took under 0.9 s and reading a page under 0.8 s on every site. Eight sites were still loading data after 5 s, and the result said so.

## Real downloads

| Source                             | Result                                       |
| ---------------------------------- | -------------------------------------------- |
| python.org, 12 MB zip              | Saved and found                              |
| nodejs.org, 110 MB                 | Saved and found, in about 5 s                |
| Project Gutenberg, an e-book       | Saved and found                              |
| GitHub, repository zip             | Saved and found, after the fix for problem 1 |
| Wikipedia article as a PDF, 1.2 MB | Saved                                        |

## Not tested

Anything behind a login, video, payment pages, `file_upload`, the JavaScript approval window, "Save as" (it needs a person), and sites that ask for a CAPTCHA.
