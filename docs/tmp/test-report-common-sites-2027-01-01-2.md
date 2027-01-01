# Popular websites, 2027-01-01, second run

**Result: 11 PASS, 0 FAIL, 2 FLAKY, 2 KNOWN, 1 SITE, 0 SKIP.** All 15 sites could be used, npm too. What matters most is a known bug that was seen again: a click on a link in a closed menu is lost, and the tool reports no error.

W14 counts as two results, so there are 16.

- **Version:** commit `6514170`, branch `main`, no uncommitted changes at the start. Extension version unknown: the relay was already running, so its log could not be seen. `manifest.json` says 0.1.8
- **Setup:** Chrome 159 on Windows 11. `frameWidth` x `frameHeight` was 1005 x 890 up to the first try of W06, then 1265 x 495 (1280 x 495 on Google Maps): the window changed size during the run, and no tool call did that
- **Local test pages:** 2027-01-01, 13 PASS and 1 KNOWN ([report](test-report-local-2027-01-01.md))

| Case | Site              | Result | What differed                                                                                                                                                |
| ---- | ----------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W01  | Wikipedia         | SITE   | At 1005 px wide there is no field "Search Wikipedia", only a link "Search", 2 of 2. The screenshot shows the same. An extra run at 1265 px passed every step |
| W02  | GitHub            | PASS   | Nothing                                                                                                                                                      |
| W03  | MDN               | PASS   | Nothing. The slider went from 6 to 3                                                                                                                         |
| W04  | Python docs       | KNOWN  | Step 5, menu closed: the click returned normally and the URL stayed the same. Steps 1 to 4 as expected                                                       |
| W05  | Hacker News       | PASS   | Nothing                                                                                                                                                      |
| W06  | W3Schools, drag   | FLAKY  | First try: the picture did not move, as the window changed size after the screenshot. Second try: in the rectangle                                           |
| W07  | W3Schools, dialog | PASS   | Nothing, but step 5 proves little, see the suggestions                                                                                                       |
| W08  | DuckDuckGo        | PASS   | "Still busy", 20 requests                                                                                                                                    |
| W09  | BBC News          | PASS   | Nothing                                                                                                                                                      |
| W10  | Stack Overflow    | PASS   | First title "Just a moment...", went away by itself                                                                                                          |
| W11  | YouTube           | PASS   | "Still busy", 2 requests. YouTube changed the address: `%20` for `+`, and `&themeRefresh=1` added                                                            |
| W12  | Google Maps       | PASS   | Nothing. Both pictures have text. The number after `@` went from 51.537 to 51.610                                                                            |
| W13  | Reddit            | FLAKY  | First try: `back` gave the right page, with the parameters of Reddit's check in its address. Second try: as expected                                         |
| W14a | Amazon            | PASS   | Nothing                                                                                                                                                      |
| W14b | eBay              | KNOWN  | "Pardon Our Interruption..." first, went away by itself. Then the address that was opened                                                                    |
| W15  | npm               | PASS   | First title "Just a moment...", went away by itself. Both pictures have text                                                                                 |

## Problems found

### 1. Major, known: a click by `ref` outside the screen is lost without an error

- **Case:** W04 step 5, 1 of 1.
- **Call:** `computer` `left_click` with the `ref` of the link "Encoders and Decoders" in "main navigation", while that menu was closed.
- **Expected:** `NOT_VISIBLE`, or the URL ending in `#encoders-and-decoders`.
- **Came back:** only `{ "tabId": … }`, as after a click that works. The URL stayed `https://docs.python.org/3/library/json.html`.
- **Why Major:** the agent is told that it worked, and many sites have a closed side menu in a narrow window. The cause was not looked into.
- This bug is in section 4 of [public-sites.md](../Testing/public-sites.md#4-known-behaviour-not-new-findings), but not in the [known bugs](../Status/README.md#known-bugs) or in [tmp.md](tmp.md#open-bugs). It should be added there.

### 2. Minor, known limit: a position is out of date when the window changes size

- **Case:** W06 step 4, 1 of 2.
- **Call:** `left_click_drag` from [683, 399] to [700, 304], read off a 1005 x 890 screenshot.
- **Came back:** `{ "tabId": … }`. The next screenshot was 1265 x 495, with the picture still below the rectangle.
- The change came at some time between the two screenshots, so that it caused the miss is likely, not proven. With a fresh screenshot the same drag worked.
- It is the same limit as an advert that appears late. Here no advert was pressed and no tab opened.

### 3. Nitpick, from the site: Reddit's check stays in the history

- **Case:** W13 step 4, 1 of 2.
- **Call:** `navigate` `back`.
- **Expected:** `/r/programming/top/?t=all`. **Came back:** the same page with `solution`, `js_challenge=1` and `jsc_token` in its address.
- Reddit added these on the first visit. They were gone on the second. `back` itself was right.

## Known behaviour

| What                                                              | This run                                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| "Still busy after 5 s"                                            | 3 times: DuckDuckGo (20 requests), YouTube (2), Reddit (1, second try). No batch was stopped |
| `navigate` says loaded while a check page shows, or Maps is blank | 3 times: Stack Overflow, eBay, npm. Google Maps was not looked at before its list was there  |
| A screenshot without any text while fonts load                    | 0 of 2: Google Maps, npm                                                                     |
| `find` adds "The page is still loading", with the right match     | 2 times: W3Schools (W07), BBC                                                                |
| An advert appears after the screenshot and covers the position    | 0 of 2: W3Schools                                                                            |
| A click by `ref` outside the screen is lost without an error      | 1 of 1: Python docs                                                                          |
| `back` on eBay shows the check page first                         | Not tried, no case does it                                                                   |
| `find` returns very long addresses                                | Google Maps, and the advert on Reddit. Not tried on eBay                                     |

## Changed since the last report

Compared with [the first report of this day](test-report-common-sites-2027-01-01.md), which used other steps:

- **npm could be used.** Its check went away by itself; before, it asked for a person.
- **The lost click on Python docs** is not in that report.
- **No advert was pressed** on W3Schools.
- **The same:** the check pages on Stack Overflow and eBay, and the "still busy" notes on DuckDuckGo and YouTube.

## Suggested changes to public-sites.md

1. **Write down the window size before the run, and ask for a window of at least 1200 px that is left alone.** W01 cannot pass in a narrow one, and W04 then tests something else. 1005 px was too narrow for W01 and 1265 px was enough; the exact limit was not measured.
2. **W07 step 5:** "You pressed Cancel!" is also in the code on the left, so the wait works even if the dialog fails. Use `find` and expect a match inside the iframe. This run did that: it was there.
3. **W06 step 2:** the same. "Drag the W3Schools image" is in the code too, so the wait does not show that the iframe is ready.
4. **W11:** allow the address with `%20` and `&themeRefresh=1`.
5. **W12:** read the tab's URL before the drag in step 4, or there is nothing to compare with in step 5. This run did that.
6. **W13:** allow the parameters of Reddit's check after `back`.
7. **W14b:** say whether a check page that goes away gives `PASS`, as in W10, or `KNOWN`. This run used `KNOWN`.

## Not run

Every case was run. Nothing was clicked on a cookie banner, no human check was answered, and there was no login, post, purchase, upload or download.

Calls that the cases do not name: one `find` in W07, one `tabs_list` in W12, and the extra run of W01 at the end.
