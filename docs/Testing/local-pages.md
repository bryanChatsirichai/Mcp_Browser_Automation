# Test run: local test pages

Instructions for an agent. Run the cases below through the `mcp_browser_automation` tools, on the pages in [test/pages/](../../test/pages/), and write a report. The pages never change by themselves, so **every difference from "Expect" is a finding**.

For public websites, use [public-sites.md](public-sites.md).

## 1. Rules

They keep two runs comparable. Follow them even where another way would also work.

1. **Run L01 to L14 in order,** in one tab, called T below. Start each case with its `navigate`, which also resets the page.
2. **Use only the `mcp_browser_automation` tools** for the browser. No other browser tool, no script, no `javascript_tool`.
3. **Send one call at a time.** Use `browser_batch` where a case says "batch", and not elsewhere. A batch holds at most 20 steps and stops at the first error.
4. **Never reuse a ref or a position from this file, a report or an earlier page.** Ref numbers keep counting up, and the window size differs between runs. Get refs by name from `read_page`, and positions from a screenshot taken just before.
5. **Do the steps as written.** If one fails, do not try another way to make it pass.
6. **When a case fails, run the whole case once more** from its `navigate`. Report both results. Passing the second time is `FLAKY`, never `PASS`.
7. **Do not fix code during a run,** and do not change "Expect" to match what you saw. Report it.
8. **Check the open bugs** in [Status](../Status/README.md#known-bugs) before calling something new.

| Result  | Meaning                                                  |
| ------- | -------------------------------------------------------- |
| `PASS`  | Everything under "Expect" was seen                       |
| `FAIL`  | Something differed, both times                           |
| `FLAKY` | Differed once, and not the other time                    |
| `KNOWN` | Differed exactly as an open bug describes; give its name |
| `SKIP`  | Not run; say why                                         |

**Short forms used below**

| Written                | Call                                                                            |
| ---------------------- | ------------------------------------------------------------------------------- |
| open `x.html`          | `navigate` T to `http://127.0.0.1:8123/x.html`. Never `localhost`: another site |
| click "X"              | `computer` `left_click` with the `ref` of the element named X                   |
| type "x"               | `computer` `type_text`                                                          |
| set "X" to v           | `form_input` with the ref of X and `value` v                                    |
| wait for "x"           | `computer` `wait_for` with `text`, default timeout                              |
| text, tree, screenshot | `get_page_text`, `read_page`, `computer` `screenshot`                           |
| → `CODE`               | The call fails with that error code                                             |

## 2. Before the run

1. Write down the commit (`git rev-parse --short HEAD`), the branch and whether there are uncommitted changes.
2. Run `npm run check` and `npm test`. Write down the numbers. Go on if a test fails, and report it.
3. Start the relay in the background: `npm run relay`. If port 8787 is in use, the relay already runs: use that one, and do not stop it later.
4. Start the page server in the background: `node test/server.ts`. The same goes for port 8123.
5. Load the `mcp_browser_automation` tools. If they are missing, ask the user to run `/mcp` and reconnect.
6. Call `tabs_list`. It starts Chrome if needed, which can take 20 s. If no browser connects, ask the user to press **Connect** in the Browser Bridge popup, and stop here.
7. Compare the relay's log line `extension connected: Chrome v…` with `version` in [manifest.json](../../extension/manifest.json). If they differ, ask the user to run `npm run build` and reload the extension. If you cannot see the log, report the version as unknown. The same version number does not prove that the build is fresh: ask the user if the code changed since the last reload.
8. Call `tab_open`. Its `tabId` is T. Leave other tabs in the group alone.

## 3. Cases

### L01 Tabs, addresses and errors

1. `tabs_list`.
2. `tab_close` with `tabId` 999999999.
3. `navigate` T to `http://169.254.169.254/latest/`.
4. `navigate` T to `chrome://version`.
5. `navigate` T to `http://127.0.0.1:8199/`, where nothing listens.
6. Open `test_ref.html`.

Expect:

- 1: T is listed.
- 2 → `NOT_IN_GROUP`
- 3 → `BLOCKED`, "an always-blocked address"
- 4 → `BLOCKED`, "chrome: URLs are not allowed"
- 5 → `NAVIGATE_FAILED`, `net::ERR_CONNECTION_REFUSED`
- 6: title "ref test page", `stillLoading: false`.

### L02 Clicks, hover and scroll by ref

1. Open `test_ref.html`, then tree.
2. Batch: click "Far button"; `double_click` it; `right_click` it; `hover` "Hover me"; wait for "Tooltip shown"; `scroll` down 2 at "Scrollable panel"; `wait` 1; text.
3. Batch: `scroll_to` "Far button"; `wait` 1; text; screenshot at scale 0.5.

Expect:

- 1: the tree has "Hover me", "Remove me", "Hide target", "Target" and "Far button", and **not** "Hidden button".
- 2: the event log is exactly these six lines, with N above 0:

  ```text
  far click (scrollY N)
  far click (scrollY N)
  far click (scrollY N)
  far dblclick
  far contextmenu
  hover enter
  ```

- 2: `panel scrollTop` is above 0, and `page scrollY` is 0.
- 3: the log did not grow, `page scrollY` is above 0, and the screenshot shows "Far button".

### L03 Stale refs, hidden elements and batch rules

1. Open `test_ref.html`, then tree.
2. Batch: click "Remove me"; click "Remove me"; screenshot.
3. Batch: click "Hide target"; click "Target".
4. Batch: click "Hover me"; `navigate` to `http://127.0.0.1:8123/test_form.html` **without** `tabId`; `javascript_tool` with text `1`; a tool named `no_such_tool`; `computer` `screenshot` **without** `tabId`.
5. `press_key` `ctrl+=`.

Expect:

- 2: step 1 works, step 2 → `STALE_REF`, "Stopped at step 2: 1 of 3 steps were not run."
- 3: step 2 → `NOT_VISIBLE`
- 4: "Batch refused; no step was run", with one line each for steps 2, 3, 4 and 5.
- 5 → `BAD_ARGS`, "would zoom the page"

### L04 Filling in a form

1. Open `test_form.html`, then tree with `filter: "all"`.
2. Batch of 20:
   1. click "Full name"; type `José Test 🙂`
   2. click "Email"; type `wrong@example.com`; `press_key` `ctrl+a Backspace`; type `a@example.com`
   3. click "Controlled username"; type `ctrl-user`
   4. click "Rich text"; type `rich words`
   5. set "Birthday" (the `Date` line, not its day part) to `"2026-11-30"`
   6. set "Country" to `"Japan"`
   7. set "Size" to `"Large"`
   8. set "Toppings" to `["cheese", "Olive"]`
   9. set "Subscribe to newsletter" to `true`
   10. set "Accept terms" to `true`; it is already checked
   11. set "Pro" to `true`
   12. set "Volume" to `"7"`
   13. set "Far-away checkbox" to `true`
   14. text
3. Batch: click "Submit"; wait for "submit form".

Expect:

- 2, under "Current state": `fullName` "José Test 🙂", `email` "a@example.com", `birthday` "2026-11-30", `country` "jp", `size` "Large", `toppings` cheese and olive, `newsletter` true, `terms` true, `locked` false, `plan` "pro", `volume` "7", `controlled` "ctrl-user", `farAwayCheck` true, `richText` "rich words".
- 2: "Framework state" is `"ctrl-user"`.
- 2: the event log has no line for `terms`, because nothing changed.
- 3: both steps work.

### L05 What `form_input` refuses

Go on from L04, with its refs and no `navigate`. To repeat this case, open `test_form.html` and call `read_page` first.

1. Set "Country" to `"France"`.
2. Set "Volume" to `"99"`.
3. Set "Full name" to `"x"`.
4. Set "Locked option (disabled)" to `true`.

Expect:

- 1 → `NO_OPTION`, listing "", th, jp and us, and not the disabled gb
- 2 → `BAD_VALUE`, "from 0 to 10 in steps of 1"
- 3 → `WRONG_ELEMENT`, pointing to `type_text`
- 4 → `WRONG_ELEMENT`, "disabled or read-only"

### L06 `find`

1. Batch: open `test_find.html`, then one `find` for each row of the table, in order.
2. `find` "cancel" with `refId` set to the ref of the row "Order 102".
3. Batch: click the button from step 2; wait for "Clicked Cancel order 102."; click the "Add to cart" listed after "Product 7"; wait for "Clicked Add to cart product 7."
4. `find` "cancel" with `refId` `ref_99999`.

Expect, for step 1:

| Query            | Result                                                                      |
| ---------------- | --------------------------------------------------------------------------- |
| `sign in button` | No matches, and a note to try other words                                   |
| `login button`   | 1: link "Log in", marked `(not a button)`                                   |
| `search field`   | 1 field: "Search products"; and the heading "Search"                        |
| `cancel`         | 3 buttons, each with its row: Order 101, 102, 103                           |
| `102`            | 1 cell, in the row "Order 102 Green plate Cancel"                           |
| `add to cart`    | "30, the first 20 shown", each after its product                            |
| `return an item` | A link, a button and the whole sentence                                     |
| `iniciar sesion` | 1 button: "Iniciar sesión"                                                  |
| `购物车`         | 1 button: "添加到购物车"                                                    |
| `card number`    | 1 textbox, after `Iframe "Payment"` and its site; and the label as its text |

- 2: one button.
- 3: all four steps work.
- 4 → `STALE_REF`

### L07 Iframes

1. Batch: open `test_iframe.html`; tree; text.
2. Batch: click "same button", "outer button", "outer-nested button", "scaled button", "presentation button", "sandboxed button", "other button" and "other-nested button"; then text.
3. Batch: click "other field"; type `hello`; wait for "other: typed hello."; set "other-nested box" to `true`; wait for "other-nested: ticked."; click "other later"; wait for "other: finished."

Expect:

- 1: the tree lists the iframes "Same site", "Nested same site" with "Inside outer", "Scaled", "Presentation", "Written here", "Sandboxed", and "Other site" with "Inside other". "Other site" has `site=localhost:8123`; all the others have `site=127.0.0.1:8123`. "Hidden" is not listed. The tree ends with "1 too small to see".
- 2: the eight iframes say "same: clicked.", "outer: clicked." and so on, each with its own name. One that still says "Nothing done yet." is the open bug of a lost click in an iframe: report it, with the button and the order of clicks.
- 3: all steps work, and the three waits have `foundIn` `localhost:8123`, `127.0.0.1:8123` and `localhost:8123`.

### L08 Waiting for the page

1. Open `test_dynamic.html`, then tree with `filter: "interactive"`.
2. Batch: click "Load results"; wait for "Results: 3 items found"; click "Show extra button"; wait for "Appeared button"; click "Delete item"; `find` "yes, delete"; `press_key` `Escape`; click "Show a message in a web component in 1 s"; wait for "Shadow message shown".
3. Batch: click "Count to 20, a step every 50 ms"; `find` "Count:"; click "Filter …"; type `tea`; `find` "Filtered: tea"; click "Keep changing for 5 s".
4. `wait_for` with `textGone` "no such text here".
5. `wait_for` "never appears", `timeout` 2.
6. Batch: open `test_network.html`; `find` "Data loaded".
7. Tree with `filter: "interactive"`. Then batch: click "Search"; `find` "3 found"; click "Search as you type"; type `tea`; `find` "suggestions for".
8. Batch: click "Start the job"; click "Do nothing".
9. Wait for "Job done", `timeout` 20.

Expect:

- 2: all steps work; `find` shows the button "Yes, delete" in a dialog.
- 3: the first `find` already shows "Count: 20", the second "Filtered: tea". The last click has the note "still changing after 3 s".
- 4: returns at once, with a note that the text was not on the page.
- 5 → `WAIT_TIMEOUT`, after about 2 s
- 6: "Data loaded" is found as a line of its own, not only as part of the heading.
- 7: "Search results: 3 found" and `Suggestions for "tea"` are found at once.
- 8: step 1 has the note "still busy after 5 s (1 request still open)", and the batch stops there.
- 9: works.

### L09 Dialogs

1. Open `test_dynamic.html`, then tree with `filter: "interactive"`.
2. Click "alert now".
3. Screenshot.
4. Batch, where OK is `handle_dialog` with `accept: true` and Cancel with `accept: false`:
   1. OK
   2. click "confirm now"; Cancel
   3. click "confirm now"; OK
   4. click "prompt now"; OK with `promptText` `Batch user`
   5. click "prompt now"; Cancel
   6. click "confirm, then alert"; OK; OK
   7. text
5. Batch: click "Alerts when "!" is typed"; type `ab!cd`; OK; tree with `filter: "interactive"`.
6. Batch: click "alert in 1 s"; `wait` 2; OK.
7. `handle_dialog` with `accept: true`.

Expect:

- 2: `dialog` is an alert, "Saved!".
- 3 → `DIALOG_OPEN`, naming "Saved!"
- 4: both prompts have `defaultPrompt: "default"`. The first OK on "confirm, then alert" returns a second dialog, the alert "Deleted".
- 4: the event log is exactly: `alert closed`, `confirm: false`, `confirm: true`, `prompt: Batch user`, `prompt: null`.
- 5: typing returns the alert "Key alert"; afterwards the field's value is `ab!`.
- 6: the `wait` returns the alert "Later!".
- 7 → `CDP_ERROR`, "No dialog is showing"

### L10 New tabs, a blocked site, back and forward

1. Open `test_dynamic.html`, then tree with `filter: "interactive"`.
2. Click "Open the form in a new tab". Close the new tab with `tab_close`.
3. Click "window.open the form". **Keep** this new tab: it is T2, for L11.
4. Click "Go to a blocked site", then text.
5. `navigate` T: `back`; then open `test_ref.html`; `back`; `forward`; `forward`.

Expect:

- 2 and 3: `newTabs` has one tab, "Test form".
- 4: the click works; text → `BLOCKED`, `http://metadata/`
- 5: the URLs are `test_dynamic.html`, `test_ref.html`, `test_dynamic.html`, `test_ref.html`; the last → `NAVIGATE_FAILED`, "no page to go forward to"

### L11 Dragging, in a tab behind another

T2 opened in front, so T is now behind it, which is part of this test. Do not ask for T to be brought forward. If T2 is gone, call `tab_open` first and use that tab as T2.

1. Open `test_drag.html`, then a full-size screenshot.
2. Batch of `left_click_drag` and `wait_for`, `timeout` 3:
   1. the slider's blue thumb, from its centre to 150 px further right, same height; wait for "Slider at"
   2. "Order 102" into the middle of the "Done" column; wait for "Order 102 is now in Done."
3. If the whole list is on the screenshot, go on. Otherwise `find` "List that needs a press", `scroll_to` it, and take a new screenshot. Drag "Apples" to just below the middle of "Cheese"; then text.
4. `find` "Iframe from another site", `scroll_to` it, full-size screenshot.
5. Batch: drag "Order 102" **in the iframe** to its "Done" column; wait for "Order 102 is now in Done."; drag "Old file" into "Bin"; `handle_dialog` OK; wait for "Old file deleted."
6. Close T2.

Expect:

- 1: the screenshot is not blank.
- 2: both waits work. In a screenshot afterwards the thumb is at the middle of the track: 150 px in the frame is 50 on the slider when the frame is not scaled, so write down the number shown.
- 3: "List: Bread, Cheese, Apples."
- 5: the first wait has `foundIn: "localhost:8123"`; the second drag returns the confirm "Delete Old file?".

### L12 Screenshots and `zoom`

1. Open `test_zoom.html`, then a full-size screenshot and one at scale 0.5.
2. `zoom` on the grey picture under "Text in a picture".
3. `find` "Serial no", then text.
4. `find` "confirm button", `scroll_to` it, full-size screenshot, then `left_click` at the button's **coordinate**.
5. Wait for "Confirm clicked."

Expect:

- 1: `width` is at most 1568. The second has half the `width` and the same `frameWidth`.
- 2: `enlarged` is above 1, and the picture reads **Serial no. 8B6S5-0147-Q**.
- 3: no matches, since the number is only in the picture. The text still says "0 resizes, 0 scrolls": zooming did not disturb the page. The iframe's text is "Card fee 2.40, ref 8B6S5".
- 5: works.

### L13 Console and network

1. Open `test_network.html`, then tree with `filter: "interactive"`.
2. Batch: click "console.log", "console.error", "Throw an uncaught error", "Load a missing image (404)" and "Log a login token and a card number"; `wait` 1; `read_console_messages`; the same with `onlyErrors: true`.
3. Batch: click "Save (fails with 500)", "Log in", "Log in with an odd field name", "Load a long reply (25,000 characters)", "Load authors (not a login)" and "Load two images"; `read_network_requests` with `urlPattern` `/api/`; the same with `onlyFailed: true`; `read_network_requests` with `urlPattern` `images/`.
4. `read_network_requests` with the `requestId` of, one call each: the save, the **second** login, the authors, and the long reply, the last also with `offset` 20000.
5. `read_network_requests` with `requestId` 99999.

Read the bodies in step 4 before any other `navigate`: Chrome drops them when the page changes.

Expect:

- 2: five messages, in this order: a log "Hello from the test page Object"; an error "Save failed: the server said 500"; an error "TypeError: Cannot read properties of undefined (reading 'id')"; an error marked `(Chrome)` with 404; a log "token [hidden] card [hidden]". `onlyErrors` shows the three errors.
- 3: the list ends with the save with 500, two logins, `long` and `authors`, after `slow` requests from loading the page. With `onlyFailed` there is only the save. If the case is run again the older ones are listed too: use the newest. The two images are not listed, and a note counts them.
- 4, save: the `authorization` header is `[hidden]`; the sent body shows `a@b.c` and `hello`; the reply is "email already registered".
- 4, login: the whole sent body is `[hidden]`; the reply shows `"ok":true` and a hidden `access_token`.
- 4, authors: the reply shows `"shipping":"fast"`.
- 4, long: the first call has `nextOffset` 10000; the one from 20000 has none.
- 5 → `BAD_ARGS`

**`hunter2`, `abcdefgh12345678` or `eyJ…` anywhere in a result is a critical finding.**

### L14 Known bugs, to see whether they are still there

Result `KNOWN` if the bug is still there. If it is not, write "no longer seen", so that the list of bugs can be updated.

1. Open `test_form.html`.
2. `find` "volume slider", then `find` "volume".
3. `wait_for` "Jane Doe", `timeout` 2. It is the hint text of the empty "Full name" field.
4. `find` "jane doe".

Known today:

- 2: nothing for "volume slider", because `find` does not know "slider" as a kind of element; "volume" finds it.
- 3 → `WAIT_TIMEOUT`
- 4: nothing, because the field has a label of its own.

## 4. Cases that need a person

Run these only if the user says that they are at the browser and want them. Otherwise write `SKIP: nobody at the browser`. Tell the user before each one what will open and what to press. The expected results are in the linked files.

| Case | What                                                       | On                    | Expected                                                                  |
| ---- | ---------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------- |
| P1   | `javascript_tool` `document.title`: Allow, then Deny       | `test_dynamic.html`   | [Approval checks](../Status/How-it-works/javascript-approval.md#9-checks) |
| P2   | `file_upload` on "Upload CV": pick a file, then Cancel     | `test_form.html`      | [Upload checks](../Status/How-it-works/file-upload.md#7-checks)           |
| P3   | "Normal link": save, then again with Cancel; "Broken file" | `test_downloads.html` | [Download checks](../Status/How-it-works/downloads.md#7-checks)           |
| P4   | `save_page_as_pdf`                                         | `test_form.html`      | The same                                                                  |
| P5   | "Sign in with a pop-up"; the user signs in there           | `test_dynamic.html`   | A note naming the pop-up's site; then "Welcome, Test User."               |
| P6   | Reload Browser Bridge, then click with a ref from before   | `test_ref.html`       | `STALE_REF`; works after a new `read_page`                                |

## 5. After the run

1. Close every tab you opened with `tab_close`.
2. Stop the relay and the page server **only if you started them**, by their own task or process id.
3. Write the report to `docs/tmp/test-report-local-YYYY-MM-DD.md`. If that file exists, add `-2`.
4. Compare with the newest earlier `test-report-local-*.md`, if there is one.
5. Do not change [Status](../Status/README.md) or the list of bugs, and do not commit, unless the user asks.

```markdown
# Local test pages, YYYY-MM-DD

**Result: N PASS, N FAIL, N FLAKY, N KNOWN, N SKIP.** One sentence on what matters most.

- **Version:** commit, branch, extension version from the relay's log
- **Setup:** Chrome version, OS, `frameWidth` x `frameHeight` of the first screenshot in L12
- **Automated tests:** N of N

| Case | Result | What differed |
| ---- | ------ | ------------- |

## Problems found

Most severe first: Critical, Major, Minor, Nitpick. For each: the case and step, the exact call,
what was expected, what came back (the text of the error or note), how many times out of how many.

## Changed since the last report

## Not run
```

## 6. Status of this file

Written on 2027-01-01 with extension 0.1.8 in Chrome 159 on Windows. The steps of L01 to L14 were tried while writing it and gave the results above, but not yet as one run from top to bottom. P1 to P6 were not tried then; their results come from the linked files.

When a page in `test/pages` changes on purpose, update its case here in the same commit.

**Not covered,** as no test page has one: a fixed header that covers what is clicked, and a closed menu outside the screen ([W04](public-sites.md#w04-python-docs-links-inside-one-page-and-a-closed-menu) has one). Also windows at other browser zoom levels; a download that takes minutes.
