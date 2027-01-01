# Test in the user's own Chrome, 2027-01-01

**Result: the fixes of pull request 21 work in the user's own Chrome, except that the restart of the extension's worker was not tried there. 14 of 15 popular websites could be used; npm asked for a human check. No serious problem was found. One click was lost, once, and could not be repeated.**

- **Where:** the user's own Chrome, through the relay, on branch `fix/refs-batch-fence-and-docs`, version 0.1.8. Four tabs at once. GitHub was at 80% browser zoom and YouTube at 67%, as set by the user.
- **What was not done:** no login, post, purchase, cart, upload or download, and no human check was answered.
- **Automated tests:** 320 of 320, run just before.

## The fixes

| Fix                                                     | Result                                                                                                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Back and forward, also to pages that redirect by script | Pass: 4 of 4 on test pages and 20 of 20 on 11 websites, none of them slow or stopped. Reddit and eBay redirect through a check page of their own |
| A slow `navigate` stops a batch                         | Pass: stopped after 30 s, the next step was not run                                                                                              |
| The "untrusted" tag in capitals                         | Pass: changed to `untrusted_browser_content`. A copy with a zero-width character still gets through: open bug 13                                 |
| An old ref after the worker restarts                    | Not tried here. Checked by an automated test, and before in a separate Chrome                                                                    |

Also checked on the test pages: 5 of 5 drags (one in another site's iframe, one that opens a dialog), a dropdown, a slider and a radio button, typing with an accent and an emoji, and clicks in nested, scaled and sandboxed iframes.

## Problems found

| #   | Severity | Problem                                                                                                                                                                                                                                                                                          | Now                            |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| 1   | Minor    | **A click by `ref` was lost, with no error.** On `test_iframe.html`, "scaled button", right after the page scrolled up to it. The same sequence worked 2 of 2 times in this Chrome and 52 of 52 by script in a separate Chrome, half of them with the build from before the back and forward fix | Open, seen once, cause unknown |
| 2   | Minor    | **`navigate` returns before the page is ready.** Google Maps was still blank. Stack Overflow, eBay and npm showed a check page; the first two went on by themselves. Known as bug 6, now on more sites                                                                                           | Open                           |
| 3   | Minor    | **A batch stops on pages that can already be used**, when a request stays open for 5 s: YouTube (1 request) and DuckDuckGo (23). It works as designed and says why, but costs the agent another call                                                                                             | To decide                      |
| 4   | Minor    | **A position can be out of date.** On W3Schools an advert appeared over the page after the screenshot, so a drag pressed the advert and opened an airline's page. The result did name the new tab. A new screenshot just before the drag avoids it; `ref` does too, for clicks                   | Limit of positions             |
| 5   | Minor    | **`find` can return a lot of text on shops.** On eBay, "wireless checkbox" gave 20 matches, most of them product links with very long addresses                                                                                                                                                  | To decide                      |
| 6   | Nitpick  | On BBC News `navigate` said that the page had loaded, and `find` right after it that the page was still loading                                                                                                                                                                                  | Open                           |

**Not a bug:** on Google Maps, "back" from a place first showed the same place again. Maps adds a history entry when the map moves, so one step back undoes that; the second "back" showed the results.

## Websites

| Site           | What was done                                                                                                   | Result                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Wikipedia      | Search, hover for a preview, scroll to a section, open a link, back, open it again                              | Pass                                   |
| GitHub, 80%    | Open Issues by position, back, forward, back                                                                    | Pass                                   |
| YouTube, 67%   | Search by address, open the filters                                                                             | Pass, problem 3                        |
| Google Maps    | Search, drag the map, open a place, back twice                                                                  | Pass, problem 2                        |
| MDN            | Scroll to a slider in another site's iframe and set it                                                          | Pass                                   |
| Reddit         | Open a post, back, forward, back                                                                                | Pass                                   |
| W3Schools      | Its drag and drop example; cancel a confirm dialog in an iframe; back                                           | Pass at the second try, problem 4      |
| Stack Overflow | Open a question                                                                                                 | Pass after its check, problem 2        |
| BBC News       | Scroll to "Most read"                                                                                           | Pass, problem 6                        |
| DuckDuckGo     | Type a search, back, forward                                                                                    | Pass, problem 3                        |
| Python docs    | Follow links inside the page, back, forward, scroll to a link below the fixed bar and click it                  | Pass                                   |
| Hacker News    | Next page by address, back                                                                                      | Pass                                   |
| Amazon         | Search by address, sort by review with the dropdown, back, forward. On 30 December it only showed a robot check | Pass                                   |
| eBay           | Search by address, back, forward                                                                                | Pass after its check, problems 2 and 5 |
| npm            | "Verify you are human"                                                                                          | Not tested, stopped there              |

IMDb (open a film, back) and a Google search were also tried, and passed.

## Recommended next

1. **Bug 1 in [tmp.md](tmp.md#open-bugs),** the fixed header. It was not seen on these sites, but it presses the wrong thing without an error.
2. **Problem 2.** It touched 4 sites. `wait_for` a word of the real page avoids it, so first see whether an agent in a new chat does that by itself.
3. **Problem 1** only if it is seen again.

## Not tested

Anything behind a login, playing video, payment pages, `file_upload`, downloads, `save_page_as_pdf`, `javascript_tool`, the network and console tools, browser zoom above 100%, macOS and Linux.
