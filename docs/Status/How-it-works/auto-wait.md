# Auto-wait and `wait_for`

After a click, a page often keeps reacting: a new page loads, results arrive, a menu opens. Auto-wait makes the action wait until the page is done, so the agent's next step sees the result instead of guessing with `computer wait`.

(Playwright's "auto-waiting" is something else: it waits **before** an action, for its element to be ready.)

**Status:** built, and checked in Chrome on 2026-12-09 and 2026-12-12, and inside iframes on 2026-12-27.

## 1. The three checks

| #   | Check                | Runs                                                    | Waits for                                                                           | At most                           |
| --- | -------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------- |
| 1   | **Page watching**    | By itself, after every action that can change the page  | A new page to finish loading, then no change on the page for 0.1 s                  | 10 s for the load, 3 s for quiet  |
| 2   | **Network watching** | By itself, with check 1                                 | Answers to the page's data requests, sent during the action or up to 0.5 s after it | 5 s                               |
| 3   | **`wait_for`**       | When the agent calls it (`computer`, action `wait_for`) | Text the agent names to appear or disappear                                         | 10 s, or the agent's limit (30 s) |

Checks 1 and 2 together are **auto-wait**, which takes at most 10 s in all. Each check misses something another catches:

| After the click…                          | Page watching          | Network watching   | `wait_for` |
| ----------------------------------------- | ---------------------- | ------------------ | ---------- |
| A new page loads                          | ✅                     | ✅                 | not needed |
| A menu opens (no server request)          | ✅                     | ❌ says done early | not needed |
| Search: spinner, then results from server | ❌ quiet while waiting | ✅                 | not needed |
| A timer: results appear after 2 s         | ❌ nothing to see      | ❌ nothing to see  | ✅         |

### Which actions wait

An action that can change the page waits; one that only looks does not.

- **Wait:** the four clicks, `left_click_drag`, `hover`, `scroll`, `scroll_to`, `type_text`, `press_key`, `form_input`, `handle_dialog`, `javascript_tool`, `navigate` (after its own page load), and `file_upload` once the user has answered.
- **Do not wait:** `screenshot`, `zoom`, `wait`, `wait_for`, `read_page`, `find`, `get_page_text`, the console and network tools, and the tab tools.

### What counts

- **A change** is an element added, removed or edited, including text edited in place and changes inside open web components. A CSS animation alone is not a change.
- **A request** is a page load (`Document`) or a data request (`Fetch`, `XHR`) from the main page. Images, fonts, pings, embedded frames and connections that stay open are ignored.
- **After typing**, auto-wait always listens for the full 0.5 s, because a search box often sends its request only once typing pauses. A click that changes nothing ends after about 0.2 s.

### `wait_for`

- `text: "Results"` waits until it appears, `textGone: "Loading…"` until it disappears. It returns as soon as that happens.
- It searches the whole page, web components included, so it also finds a "Saved" message outside the main area that `get_page_text` reads.
- Text is matched as Playwright does: visible text only, part of a longer text counts, and capitals and extra spaces do not matter.
- If the `textGone` text was never there, it returns at once with a note, so the agent does not take a missing busy message for a finished job.
- When the time runs out it fails with `WAIT_TIMEOUT`, which also stops a batch.
- It works best straight after the action, in the same batch: `[left_click "Save", wait_for "Completed"]`. In a separate call, a short message can vanish while the agent thinks.

## 2. Example: a search with a spinner

```text
time    the page                      the extension
──────  ────────────────────────────  ──────────────────────────────────────────
0.00 s  receives the click            starts listening, then sends the click
0.01 s  shows a spinner
0.02 s  sends /api/search             notes the request: within 0.5 s
0.10 s                                no new page; waits for /api/search
0.80 s  gets the response             waits for 0.1 s with no change
0.81 s  draws the results             a change: the 0.1 s starts again
0.91 s                                quiet: sends the click's result to the agent
```

Page watching alone would have ended while the spinner was still showing.

## 3. When the page is still busy

A limit does not stop the page's work. The action returns its normal result with a note, after any note of its own:

> The page was still busy after 5 s (2 requests still open). Look at it with get_page_text, read_page or a screenshot, then use wait_for with what you expect to appear.

The note says "still loading" for a page load, and "still changing" for a page that never goes quiet, such as an animation. The agent then looks, and waits for the sign it saw, as often as the job needs:

```text
click "Start" ─► auto-wait ─► done in time ─► continue               (most clicks)
                     │
                     └─► "still busy" ─► look ─► wait_for the sign ─► seen ─► continue
                                          ▲            │
                                          └─ timed out ┘   an error, or no change
                                                           after a few tries: tell the user
```

| The page shows                             | The agent                                                                  |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| A "done" message is expected               | `wait_for text: "Completed"`                                               |
| A busy message                             | `wait_for textGone: "Processing…"`                                         |
| No text sign: a spinner, a disabled button | Looks again every few seconds, with `read_page` for states or a screenshot |

## 4. How it works

```text
runTool(tool, args, deadline)
  checkToolCall
  raceDialog                        a dialog ends the wait and is returned instead
    withAutoWait
      watchTab                      starts listening before the action
      the action itself
      autoWait                      ends when all three hold at once:
        1. no page load in progress
        2. none of the noted requests is open
        3. no change for 0.1 s
      result + note, newTabs, pageBusy
```

| Part               | What it does                                                                                                                   | File                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| The wait           | Wraps each action in the `WAITS_AFTER` list; the actions' own code does not know about it                                      | `tools/wait/autowait.ts`               |
| Page loads         | `chrome.tabs.onUpdated`, the signal `navigate` also uses                                                                       | `tools/wait/autowait.ts`               |
| Requests           | Which of the main frame's requests are open, from Chrome's `Network` events                                                    | `cdp/requests.ts`, fed by `cdp/cdp.ts` |
| Changes and text   | Counts the page's changes with a `MutationObserver`; reads its text for `wait_for`                                             | `tools/wait/injected/probe.ts`         |
| `wait_for`         | Checks every 0.1 s, on the page and in each iframe a user can see; reads the text only when the page changed, or once a second | `tools/wait/wait-for.ts`               |
| The isolated world | Runs the probe where the page's scripts can neither see nor change it                                                          | `tools/wait/world.ts`                  |

- **Best effort:** if watching fails, the action still returns its normal result.
- **`Runtime.enable` is never sent** for this: anti-bot services detect it ([rebrowser](https://rebrowser.net/blog/how-to-fix-runtime-enable-cdp-detection-of-puppeteer-playwright-and-other-automation-libraries)), and the isolated world does not need it.
- **`Network.enable`** is on for every agent tab. Chrome then keeps response bodies, up to 200 MB a tab, so `cdp.ts` caps them at 10 MB a tab and 5 MB a response.
- **The 0.1 s is timed in the extension**, not on the page, whose own timers Chrome can slow down.
- **The probe stops** 2 s after its last use, so a wait that ended early leaves nothing running.
- **An action that fails** returns its error at once, with no wait.
- **The log** has one line per action, with timing only: `[auto-wait] computer left_click: 0.32 s (quiet)`.

## 5. Timings

A **window** is paid by every action, so it is as short as still works. A **limit** is reached only on a slow or stuck page, so it can be generous.

| Timing                        | Value                      | Taken from                                |
| ----------------------------- | -------------------------- | ----------------------------------------- |
| Look for a page load starting | 0.1 s                      | Chrome DevTools MCP                       |
| Quiet window                  | 0.1 s                      | Chrome DevTools MCP                       |
| Quiet limit                   | 3 s                        | Chrome DevTools MCP                       |
| Request window                | 0.5 s                      | Playwright MCP                            |
| Request limit                 | 5 s                        | Playwright MCP                            |
| Page load limit, and overall  | 10 s, or the call deadline | Playwright MCP (Chrome DevTools MCP: 3 s) |
| `wait_for`                    | 10 s, at most 30 s         | Ours; the maximum is Playwright MCP's     |

- **Only the first 0.5 s of requests count**, because chat apps and dashboards ask their server every second, which would push every action there to its limit.
- **`wait_for` stops at 30 s** so the agent can look in between and catch an error early.

To tune them, read the log: a limit reached often is too short, and slow actions on a page where nothing happens mean a window is too long.

## 6. With the other features

- **Dialogs:** a dialog that opens during a wait is returned at once and the wait stops ([dialogs.md](dialogs.md)).
- **Site policy:** the tab's URL is checked before and after each probe. On a blocked site the wait stops, no script runs there, and the next call returns `BLOCKED`.
- **Batch:** when an action ends with a page load or request still open (`pageBusy`), the batch stops there. So it does when a `navigate` with `tabId` reaches its own 30 s limit. When only the quiet limit was reached it goes on, or an animated page could never use a batch.
- **New tabs:** tabs that opened in the group during the action are listed as `newTabs: [{ tabId, title, url }]`. Chrome's `openerTabId` is not used: it names the tab in front, not the one that opened the new tab.
- **Pop-up windows:** `window.open` with a size, such as "Sign in with Google", opens outside the group. The agent gets no access to it, since such windows often take passwords and payments; the note names its site and tells the agent to ask the user. It is reported only when the page itself opened more tabs or windows than reached the group.

## 7. Limits

- **Timers are not seen**, and neither is a request that starts after auto-wait has ended or more than 0.5 s after the action. The agent uses `wait_for`.
- **Iframes:** `wait_for` looks in every iframe a user can see, and names the one that had the text. Auto-wait watches an iframe only when the action's `ref` is in it, so that adverts do not slow every action; after a click by position in an iframe the agent uses `wait_for`.
- **`textGone` with an iframe that never loads** runs to its time limit: while an iframe cannot be read, the text may still be in it. The error says so.
- **Web components:** one added during the wait is not watched inside, and a closed shadow DOM is never seen. Text placed directly in a shadow root, outside any element, is not read by `wait_for`.
- **Not watched:** a `navigate` without `tabId`, and a page load that began before the action.
- **`newTabs` goes by time, not cause:** a tab the user opens in the group during the action is listed too.
- **Pop-up windows:** one is reported per action, and none that opens after the wait ends.
- **Cost:** about 0.2 s per action, 0.5 s after typing, and up to 3 s on a page that never goes quiet.
- **A very short message can be missed** if it is gone before `wait_for` starts. It then ends with `WAIT_TIMEOUT`, and the agent checks another way.

## 8. Checks

Unit tests: `autowait`, `probe`, `requests`. In Chrome, on [test_dynamic.html](../../../test/pages/test_dynamic.html):

| Case                                                                               | Expected                                                                |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A button that does nothing, also in a background tab                               | Returns in about 0.2 s                                                  |
| An in-page modal                                                                   | `read_page` straight after lists its buttons                            |
| Text edited in place; a change inside a web component                              | Counts as a change; `wait_for` finds the text                           |
| Text that appears, or goes away, in a same-site, an other-site and a nested iframe | `wait_for` returns; for text that appears it names the iframe's site    |
| Page code that replaces `MutationObserver`                                         | Auto-wait still works                                                   |
| A spinner, a late button, a navigation after 1 s (timers)                          | `wait_for` returns once the text appears; a short limit: `WAIT_TIMEOUT` |
| A click that opens an alert; an answer that opens a second one                     | The dialog is returned at once                                          |
| A click that moves the tab to a blocked site                                       | The wait stops; the next call returns `BLOCKED`                         |
| A click on a stale ref                                                             | Its error returns at once                                               |
| `textGone` for text that is not there                                              | Returns at once, with the note                                          |
| A link with `target="_blank"`, and a `window.open` button                          | The result lists the tab in `newTabs`                                   |
| `window.open` with a size                                                          | The note names the pop-up's site                                        |

On [test_network.html](../../../test/pages/test_network.html), served by `node test/server.ts` at `http://127.0.0.1:8123/test_network.html`:

| Case                                                              | Expected                                      |
| ----------------------------------------------------------------- | --------------------------------------------- |
| A search answered after 1 s                                       | The click returns with the results shown      |
| `type_text` in a search box that fetches 0.3 s after typing stops | Returns with the results shown                |
| `navigate` to a page that fetches its data as it starts           | Returns with the data shown                   |
| A page that asks the server every second                          | A click still returns in under 1 s            |
| A frame that keeps loading, like an ad                            | Does not hold a click                         |
| A batch whose first click starts a 15 s request                   | Stops at that step with the "still busy" note |
