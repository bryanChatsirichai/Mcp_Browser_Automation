# Browser test report, 2026-12-27

**Result: nothing is broken by the iframe work.** All three parts are built and every area passed. One older bug in `find` turned up, also in the version on `main`; it is fixed.

- **Tested first:** part 1 of [iframe support](../Build-guide/step-11-iframes.md), after the code cleanup. Branch `feature/iframes`, not committed.
- **How:** through the browser MCP in the user's own Chrome 159, on the pages in `test/pages` and on W3Schools.
- **Automated checks:** 233 of 233 tests passed then, 257 of 257 at the end; type check and formatting are clean.

## Results

| Area                  | What was checked                                                                                                                   | Result             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Reading iframes       | Same site, nested, shrunken, `role=presentation`, written in the page; each with its site                                          | Pass               |
| Acting in iframes     | Clicks in 5 iframes, typing in 3, ticking 3 boxes, each time after scrolling                                                       | Pass               |
| Iframes in a back tab | Clicks in 5 iframes, typing, ticking                                                                                               | Pass               |
| Iframes not read      | A tiny one skipped with a note; sandboxed and other-site ones marked "not read"                                                    | Pass               |
| Reloading an iframe   | Its old refs are refused; refs in the other iframes still work                                                                     | Pass               |
| Clicks by position    | In a sandboxed and an other-site iframe, and typing in the latter                                                                  | Pass               |
| Forms                 | Text with accents, Thai and emoji, replacing text, dropdown, multi-select, tick box, radio, slider, submit; 2 wrong values refused | Pass               |
| Mouse and refs        | Hover, right, double and triple click, scroll; removed, hidden and out-of-range targets refused                                    | Pass               |
| Pages and tabs        | Load, back, forward, a link that opens a new tab, closing tabs                                                                     | Pass               |
| Waiting               | Text that appears late, text in a web component, a time-out                                                                        | Pass               |
| Dialogs               | Prompt with an answer, confirm followed by alert; other tools refused meanwhile                                                    | Pass               |
| Site policy           | `chrome://settings` and an always-blocked address refused                                                                          | Pass               |
| `javascript_tool`     | Reads the page title; reloads an iframe                                                                                            | Pass               |
| Network and console   | Lists, errors only, failed only, one request in full; passwords and tokens hidden                                                  | Pass               |
| `find`                | Links, repeated buttons, Spanish and Chinese, no match, inside iframes                                                             | 1 bug, since fixed |
| W3Schools             | Reads and clicks inside its own iframe; a long iframe is cut and the rest of the page still listed                                 | Pass               |

## Bug found: `find` can miss a word next to a text box

- **What happens:** when a paragraph holds a text box, `find` joins the typed text to the words after it.
- **Example:** on `test_dynamic.html`, type `abc` in the Filter box. The page shows "Filtered: abc", but `find` sees `abcFiltered: abc`, so a search for "filtered" finds nothing.
- **Cause:** `joinParagraphs` in `extension/src/tools/page/find.ts` joins the pieces without a space around a field.
- **Not from this work:** the version on `main` gives the same result on the same content.
- **Effect:** small. `read_page`, `get_page_text` and `wait_for` are not affected.
- **Fixed afterwards, on the same day:** a field or button in a paragraph now has a space on each side. Buttons had the same problem (`SaveSaved`). Covered by a test in `test/find.test.ts`.

## Later the same day: parts 2 and 3

Checked in the user's Chrome after the parts above, and again, apart from `file_upload` and Wikipedia, after a last review and cleanup of the code.

| Area               | What was checked                                                                         | Result |
| ------------------ | ---------------------------------------------------------------------------------------- | ------ |
| Other-site iframes | Reading, clicks, typing and ticking in a sandboxed, an other-site and a nested iframe    | Pass   |
| `get_page_text`    | Iframe text in its own list, each with its site; adverts on W3Schools short and labelled | Pass   |
| `wait_for`         | Text appearing and disappearing in iframes, the iframe named, a time-out that names it   | Pass   |
| `file_upload`      | The user picked a file in an other-site iframe; the agent got only its name and size     | Pass   |
| Wikipedia          | `find` and `wait_for` on a long page without iframes                                     | Pass   |

## Not tested in the browser

- An iframe from a site on the blocked list: it needs a change to the user's settings. It was checked in a separate headless Chrome with the real extension: not read, and clicks refused by ref and by position.

## Known limits

- Tab can move the cursor into a blocked site's iframe, and typing then goes there.
- `read_network_requests` and `read_console_messages` do not cover iframes from other sites.
