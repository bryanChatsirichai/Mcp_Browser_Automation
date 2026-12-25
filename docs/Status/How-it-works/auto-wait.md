# Auto-wait: waiting for the page after actions

After a click, a page often keeps reacting: a new page loads, results arrive, a menu opens. Auto-wait makes the action wait until the page is done, so the agent's next step sees the result instead of guessing with `computer wait`.

Not to be confused with Playwright's "auto-waiting", which waits **before** an action for its element to be ready. Auto-wait here waits **after** the action, for the page to finish reacting.

**Status:** built and checked in Chrome on 2026-12-09: stage 1 (`wait_for`), stage 2 (page watching) and stage 3 (network watching, with a batch stopping on "still busy"), on test_dynamic.html and test_network.html. A click that moves the tab to a blocked site was checked on 2026-12-12. Reporting new tabs (`newTabs`, section 7) is built and was checked in Chrome on 2026-12-12; tabs opened from behind another tab, missed until then, were fixed on 2026-12-25. The design was checked on 2026-12-09 against the current code, the installed `devtools-protocol` types, the current source of Chrome DevTools MCP, Playwright MCP, Puppeteer and Stagehand, Playwright's documentation, and checks run in a Chromium browser.

## The idea: three checks

| #   | Check                                           | Runs                                                       | Waits for                                                                            | At most           |
| --- | ----------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------- |
| 1   | **Page watching** (as Chrome DevTools MCP does) | Automatically, after every action that can change the page | A new page to finish loading, then the screen to stay still for 0.1 s                | 10 s, then 3 s    |
| 2   | **Network watching** (as Playwright MCP does)   | Automatically, with check 1                                | The page's data requests, sent during the action or just after, to get their answers | 5 s               |
| 3   | **`wait_for`** (both have it)                   | Only when the agent calls it                               | Text the agent names to appear or disappear, anywhere on the page                    | The agent's limit |

Checks 1 and 2 together are **auto-wait**. Any wait ends at once if a dialog opens, and none runs past the call's time limit.

```text
left_click "Search"          ← checks 1 and 2 run on their own
wait_for "Report ready"      ← check 3, only when the agent needs it
```

## 1. What each check waits for

**Page watching**

- Did the action start loading a new page? It looks for 0.1 s; if so, it waits for that page to load.
- Then it waits until nothing on the page has changed for 0.1 s. A change is an element added, removed or edited: text (including text edited in place, as React does), a button, a class, a style. A CSS animation alone is not a change.
- Changes inside web components (shadow DOM) count too, for components on the page when the wait starts.

**Network watching**

- It waits for page loads (`Document`) and data requests (`Fetch`, `XHR`), such as search results or a form save, that start during the action or soon after: before auto-wait ends, and at most 0.5 s after the action.
- **After typing** (`type_text`, `press_key`), auto-wait always listens for the full 0.5 s, because a search box often sends its request only once typing pauses. A click that changes nothing still ends after about 0.2 s.
- **After `navigate`**, the action ends when its page has loaded, so the data a page fetches as it starts up is waited for too.
- Requests that start later are not waited for, so a page that checks the server every second cannot hold every action.
- It ignores images, fonts, analytics pings, requests from embedded frames such as ads, and connections that stay open, such as chat and notifications.

**`wait_for`**

- `text: "Results"` waits until "Results" appears; `textGone: "Loading…"` waits until it disappears.
- It returns as soon as that happens. If the text is already there, it returns at once.
- **It searches the whole page**, web components included, so it also finds a "Saved" message in a corner, outside the main area that `get_page_text` reads.
- **Text is matched as Playwright does:** only visible text counts, part of a longer text counts ("Completed" matches "Upload completed!"), capital letters do not matter, and extra spaces and line breaks are ignored.
- **`textGone` says when the text was never there.** If "Loading…" is not on the page when `wait_for` starts, it returns at once with `note: "Loading… was not on the page"`, so the agent does not take a missing busy message for a finished job.
- **Time limit:** 10 s unless the agent sets one, at most 30 s. When it runs out: `WAIT_TIMEOUT`, for example `"Completed" did not appear within 10 s`. In a batch, that stops the batch, so later steps that assume success do not run; the agent then looks with a screenshot or `read_page`.
- **Put it straight after the action**, best in the same batch: `[left_click "Save", wait_for "Completed"]`. Auto-wait ends 0.1 s after the last change, usually just after the message appears, so `wait_for` finds it at once. As a separate call, the agent's thinking time can let a short message vanish first.

## 2. Why all three

Each check misses something another catches:

| After the click…                          | Page watching          | Network watching   | `wait_for` |
| ----------------------------------------- | ---------------------- | ------------------ | ---------- |
| A new page loads                          | ✅                     | ✅                 | —          |
| A menu slides open (no server request)    | ✅                     | ❌ says done early | —          |
| Search: spinner, then results from server | ❌ quiet while waiting | ✅                 | —          |
| A timer: results appear after 2 s         | ❌ nothing to see      | ❌ nothing to see  | ✅         |

**Why `wait_for` and not `computer wait`:** `wait 5` is a guess, too short to see the results or too long and wasted. `wait_for` returns the moment the text is there, and says so when it never comes.

## 3. Example: a search with a spinner

The agent calls `computer left_click` on "Search". **The click itself triggers auto-wait:** it starts as soon as the extension has sent the click, whatever the page then does.

```text
time    the page                      the extension
──────  ────────────────────────────  ──────────────────────────────────────────
0.00 s                                start listening
0.00 s  receives the click            send the click
                                      ▶ AUTO-WAIT STARTS
0.01 s  shows a spinner               step 1: is a new page loading?
0.02 s  sends /api/search             (request noted: within 0.5 s)
0.10 s                                step 1 done: no new page
                                      step 2: wait for /api/search
0.80 s  gets the response             step 2 done
                                      step 3: wait for 0.1 s with no change
0.81 s  draws the results             (a change: the 0.1 s starts again)
0.91 s                                step 3 done
                                      ■ AUTO-WAIT ENDS, stop listening
0.91 s                                send the click's result to the agent
```

The agent waits through all of it in one call, and its next step sees the results. Page watching alone would end at 0.11 s with the spinner still showing. A click that changes nothing ends after about 0.2 s.

## 4. Long jobs: when auto-wait runs out but the page is still working

A limit does not stop the job: the page keeps working, and control goes back to the agent. The action returns its result with this note:

> The page was still busy after 10 s (2 requests still open). Look at the page with `get_page_text`, `read_page` or a screenshot, then use `wait_for` with what you expect to appear or disappear.

### The flow

```text
   click "Start"
        │
        ▼
   auto-wait: automatic, up to 10 s
        │
   finished in time? ───── yes ───► ✅ continue                 (most clicks end here)
        │ no: "page still busy"
        ▼
   look at the page: what should I wait for?
        │
        ▼
 ┌─► wait_for that sign, up to 30 s
 │      │
 │   sign seen? ────────── yes ───► ✅ continue
 │      │ no: WAIT_TIMEOUT
 │      ▼
 │   look again: still working?
 │      │                 no: an error, or no change after a few tries
 │      │ yes ──────────────────────► ✋ stop, tell the user
 │      │
 └──────┘  wait again: this loop can run as many times as the job needs
```

- **Auto-wait is complete** when the page finishes within its limit. Most clicks end there, in under a second.
- **When auto-wait runs out** while the page is still working, `wait_for` takes over. It can **loop** as many times as needed, until the sign appears, an error shows, or nothing changes for a few tries.

### How many turns

A turn is one call to the browser, plus the agent's thinking before it.

| The job                              | Turns                             | Example                                       |
| ------------------------------------ | --------------------------------- | --------------------------------------------- |
| Finishes within auto-wait            | 1                                 | Saving a form                                 |
| Finishes during the first `wait_for` | 3: click, look, `wait_for`        | A report that takes 25 s                      |
| Needs more waiting                   | 2 more per loop: look, `wait_for` | An export that takes 2 minutes: about 4 loops |

Each turn costs a few seconds of thinking and some tokens, and one call cannot pass 120 s, so a long job always takes a few turns.

**Saving a turn:** the agent can check the result in the same batch as the wait, `[wait_for "Report ready", get_page_text]`. If the wait times out, the batch stops there and the agent looks in its next turn.

### Look: find what to wait for

The agent does not guess: it reads what the page shows now, and that tells it what to wait for.

| Look with                        | It shows                                                                                     | So the agent can                                                               |
| -------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `get_page_text`                  | The page's text: "Processing…", "Uploading 40%", "Completed"                                 | Wait for the busy text to go, or for the done text to appear                   |
| `read_page` (accessibility tree) | Buttons and their state (such as `disabled`), progress bars and their value, status messages | Note the sign, then look again until the button is enabled or progress is 100% |
| Screenshot                       | Anything visual: spinners, pictures, charts                                                  | Look again every few seconds and judge by eye                                  |

Start with `get_page_text` or `read_page`: they cost far fewer tokens than a screenshot, which is for signs that are not text.

### Wait: for that sign

| The page shows                                      | The agent                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A "done" message is expected ("Completed")          | `wait_for text: "Completed"`                                                                                 |
| A busy message ("Processing…")                      | `wait_for textGone: "Processing…"`, after seeing that it is there                                            |
| No text sign (a spinner, a button state, a picture) | Looks again every few seconds: `read_page` for a button state or a progress value, a screenshot for pictures |
| An error, or no change after several tries          | Stops and tells the user                                                                                     |

## 5. Architecture

```text
runTool(tool, args, deadline)
  checkToolCall
  raceDialog                                    a dialog stops the wait and is returned instead
    ┌ watch(tabId)                              starts before the action, if it waits
    │ handler(args)                             the action itself, unchanged
    │ autoWait(watch, deadline)
    │   1. page load started within 0.1 s?    → wait for it to finish        (max 10 s)
    │      a blocked site ends the wait here
    │   2. main-page requests sent during     → wait until they all finish   (max 5 s)
    │      the action or up to 0.5 s after
    │   3. no change for 0.1 s                → watched in an isolated world (max 3 s)
    └ stop watching                             when auto-wait ends or a dialog opens
    return the action's result, plus a note if a limit was reached,
    and newTabs for tabs the action opened
```

Auto-wait as a whole also stops at 10 s or the call deadline, whichever comes first.

### The parts

| Part            | What it does                                                                                                                  | Where                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Wrapper**     | Runs auto-wait around each action that waits, from one list of those actions, so the actions' own code stays as it is         | `runTool`, inside `raceDialog`                                                                                      |
| **Listener**    | Hears that a page started or finished loading, and that a request was sent or finished                                        | `chrome.tabs.onUpdated`, as `navigate` already uses it; the request events in `cdp.ts`'s listener                   |
| **Tracker**     | Remembers what the listener heard during this action: did a new page start? Which of the main page's requests are still open? | A small new file next to `dialogs.ts`, with no Chrome calls, so it can be unit-tested                               |
| **Quiet check** | A small script counts the page's changes; the extension waits until 0.1 s pass with none                                      | The script runs in an isolated world, out of the page's reach; the timer runs in the extension                      |
| **`wait_for`**  | Lets the agent say: "wait until 'Results' appears" (or disappears), with a time limit                                         | A new `computer` action that reads the whole page from the same isolated world; `WAIT_TIMEOUT` if the time runs out |

For the builder:

- **Page loads:** `chrome.tabs.onUpdated` status `loading`, then `complete`, the pattern `navigateTab` already uses in Chrome. `Page.loadEventFired` is a stable alternative. Don't rely on `Page.frameStartedNavigating` or `Page.frameRequestedNavigation`: they are experimental in the protocol, and whether they reach an extension is not checked.
- **Requests:** `Network.requestWillBeSent`, `Network.loadingFinished`, `Network.loadingFailed`. Count only the main frame's requests: those whose `frameId` is the top frame in `Page.getFrameTree`. Also treat a request as finished on `Network.requestServedFromCache`, or on `Network.responseReceived` for a `data:` URL, as Stagehand does.
- **Quiet check:** a `MutationObserver` on the whole document and on each open shadow root, with `childList`, `subtree`, `attributes` and `characterData`. `characterData` goes beyond Chrome DevTools MCP, which does not watch text edited in place. One set of observers per page, kept on the isolated world's `globalThis`, serves every wait on it (calls run one at a time, in `calls.ts`, so waits never overlap). It stops 2 s after the last read, so a wait that ended early leaves nothing running. The extension reads the change count every 50 ms.
- **Isolated world:** `Page.createIsolatedWorld` before every call, then `Runtime.callFunctionOn` with the context id it returns; Puppeteer and Playwright run their own scripts in such a world too. Chrome keeps one world per name, so each call gets the same world in the page the tab shows now, and no id needs caching. If the page unloads during a call, the next call runs in the new page.
- **Never send `Runtime.enable`:** anti-bot services such as Cloudflare and DataDome detect it ([rebrowser](https://rebrowser.net/blog/how-to-fix-runtime-enable-cdp-detection-of-puppeteer-playwright-and-other-automation-libraries)), and the isolated world does not need it. Only `read_console_messages` turns it on, for the moment of a read ([inspect.md](inspect.md)).
- **`wait_for`:** check every 100 ms; read the page's text once at the start, then again only when the change count moves, plus once a second for a change the observer cannot see, such as a style sheet hiding text. Reading the text makes the browser lay out the page, so reading it constantly would slow big pages.
- **When it ends:** only when all three steps hold at once, so a request that starts during step 3, within the 0.5 s, sends it back to step 2. After typing, it keeps listening until 0.5 s have passed, even if the page is quiet sooner.
- **Ending early:** stop at once when a dialog opens (`dialogSince(tabId)`, as typing does), the tab closes, the debugger detaches, or a page load lands on a blocked site. Skip the wait when the action fails, so its error returns at once, and when `navigate`'s own load timed out (`stillLoading`). Remove every listener in `finally`.

### Which actions wait

**Rule:** an action that can change the page waits; an action that only looks does not.

| Waits after                                                                                                                                                                       | Does not wait after                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The four clicks, `hover`, `scroll`, `press_key`, `type_text` (once, after the last key), `form_input`, `handle_dialog`, `javascript_tool`, and `navigate` after its own page load | `screenshot`, `wait`, `wait_for`, `read_page`, `get_page_text`, and the tab tools |

## 6. Setup

### What is turned on

| Setting                    | Value                                                                                         | Why                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `chrome.tabs.onUpdated`    | Already used by `navigate`                                                                    | Page loads, through a signal already shown to work in Chrome                                                                          |
| `Page.enable`              | On every attach (already done for dialogs)                                                    | Dialog events, and `Page.loadEventFired` if needed                                                                                    |
| `Network.enable`           | On every attach, with response buffers capped at 10 MB a tab                                  | Request events; `read_network_requests` (step 10) will use the same events. Puppeteer and Playwright turn these on for every page too |
| `Page.createIsolatedWorld` | Once per page, when auto-wait or `wait_for` first runs on it                                  | A space for their scripts that the page cannot see or change; Puppeteer and Playwright do the same                                    |
| Requests counted           | `Document`, `XHR`, `Fetch` from the main page, started during the action or up to 0.5 s after | The ones that change what the page shows; open connections never finish, and frames often hold ads                                    |

**Cost of `Network.enable`:** for every agent tab, Chrome keeps response bodies for DevTools, up to 200 MB a tab on desktop by default, and sends each request's events to the extension. Auto-wait needs no bodies, so `cdp.ts` caps the buffers at Chrome's own Android defaults (10 MB in all, 5 MB a response; experimental parameters, dropped if Chrome refuses them).

Auto-wait is best effort: if watching fails, for example on a page the browser does not let extensions script, the action still returns its normal result.

### Timings, and why

There are two kinds of timing:

- **Windows** ("look for 0.1 s") are paid by **every** action, so they are as small as still works.
- **Limits** ("at most 5 s") are only reached when a page is slow or stuck, so they can be generous. When one is reached, the agent gets control back (section 4).

| Check            | Timing                        | Value                                                             | Taken from                                          | Too short →                                                                     | Too long →                                                                  |
| ---------------- | ----------------------------- | ----------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Page watching    | Look for a page load starting | 0.1 s                                                             | Chrome DevTools MCP (100 ms)                        | Misses a click that starts loading a page                                       | Every action pays it                                                        |
| Page watching    | Page load limit               | 10 s                                                              | Playwright MCP (10 s); Chrome DevTools MCP uses 3 s | Slow pages are cut off                                                          | A broken page holds the agent                                               |
| Page watching    | Quiet window                  | 0.1 s                                                             | Chrome DevTools MCP (100 ms)                        | Stops between two quick updates of one click                                    | Every action pays it                                                        |
| Page watching    | Quiet limit                   | 3 s                                                               | Chrome DevTools MCP (3 s)                           | Busy pages are cut off early                                                    | A page that never goes quiet costs this per action                          |
| Network watching | Request start window          | Until auto-wait ends, at most 0.5 s; after typing, the full 0.5 s | Playwright MCP (500 ms, after every action)         | Misses a request sent a little later, such as a search box's once typing pauses | Every typing action pays it; a server check in the window delays the action |
| Network watching | Request limit                 | 5 s                                                               | Playwright MCP (5 s)                                | A slow search is cut off                                                        | A stuck request holds the agent                                             |
| Auto-wait        | Overall                       | 10 s, or the call deadline                                        | Ours: the longest single limit above                | —                                                                               | —                                                                           |
| `wait_for`       | Default / maximum             | 10 s / 30 s                                                       | Ours (10 s); Playwright MCP (30 s maximum)          | `WAIT_TIMEOUT` on slow jobs; the agent repeats                                  | Waiting blind when the text never comes                                     |

The numbers from Chrome DevTools MCP and Playwright MCP are in their current source code: `WaitForHelper.ts`, and `waitForCompletion` and `wait.ts`.

- **Why the page load limit is 10 s, not Chrome DevTools MCP's 3 s:** many real pages take longer than 3 s to load. 10 s matches Playwright MCP, and the `navigate` tool already allows 30 s for loads it starts itself.
- **Why only requests from the first 0.5 s count:** chat apps and dashboards check the server every second or keep a request open. Counting every request would push every action on those pages to its limit.
- **Why typing listens the full 0.5 s and a click does not:** a click's code usually sends its request at once, but a search box often waits for a pause in typing, such as 0.3 s, before it sends one. Playwright MCP listens 0.5 s after every action; listening that long only after typing keeps a click that changes nothing at about 0.2 s.
- **Why the extension times the 0.1 s, not the page:** so the timing never depends on the page's own timers, which Chrome runs at most once a second in hidden tabs. Agent tabs count as visible anyway: the focus emulation the extension turns on at every attach (`Emulation.setFocusEmulationEnabled`) registers the tab as being captured, and Chrome treats a captured tab as visible, so its timers and animation frames run as in a front tab (Chromium source; to confirm in Chrome).
- **Why `wait_for` stops at 30 s:** one call cannot pass 120 s, and shorter waits let the agent look in between and catch an error early. A longer job repeats `wait_for` (section 4). Playwright MCP uses the same maximum.
- **Everything fits one call:** auto-wait at most 10 s and `wait_for` at most 30 s, inside the 120 s each call is allowed.

### Tuning, once built

Log one line per action, timing only, never page content:

```text
[auto-wait] left_click: 0.32 s (quiet)
[auto-wait] left_click: 3.00 s (quiet limit reached)
[auto-wait] left_click: 0.05 s (stopped: dialog)
```

Start with the values above, run the test page and a few real sites, and change only what the logs show:

| The logs show                              | Change                                              |
| ------------------------------------------ | --------------------------------------------------- |
| A limit reached often                      | Raise it, or have the agent `wait_for` on that site |
| Actions slow even when nothing happens     | A window is too long                                |
| The agent sees pages before they are ready | The quiet window is too short                       |

## 7. Safe with the other features

- **Dialogs:** auto-wait runs inside `raceDialog`, so a dialog opening during a wait returns at once, as `{ tabId, dialog, note }`, and the wait stops instead of running on in the background. `handle_dialog` is raced too, so a dialog that opens after it answers one is returned at once. The main frame's id is asked for before the action but not waited for, because a page paused by a dialog does not reply until `handle_dialog` has answered it.
- **Site policy:** a page load during a wait checks the new URL against the site policy, as every call checks the tab's URL. On a blocked site the wait stops and runs no script there; the next call returns `BLOCKED`. `wait_for` checks the same way.
- **JavaScript setting:** auto-wait's and `wait_for`'s scripts are the extension's own fixed code, like `get_page_text`'s. "Run code on websites" covers only code the agent writes (`javascript_tool`), which auto-waits only after its code has run, so after any approval.
- **Batch:** each batched action auto-waits, so batches need far fewer `computer wait` steps. When an action returns "still busy" with a page load or a request still open, the batch stops there, as after an error, so later steps do not act on a page that is still loading. When only the quiet limit was reached (the page keeps changing, such as an animation), the batch goes on: otherwise such a page could never use a batch. The result says which case it was, so the relay does not have to read the note's text.
- **New tabs:** the watcher also hears every tab opened during the action (`chrome.tabs.onCreated`), such as by a `target="_blank"` link or `window.open`. After the wait, the result lists those in the group as `newTabs: [{ tabId, title, url }]`, since the acting tab itself may show no change. `openerTabId` is not used: Chrome sets it to the tab in front of the window, not the one that opened the new tab, so it names the wrong tab whenever the agent's tab is behind another (found 2026-12-25, Chrome 159). Chrome does add the new tab to the group either way. A tab opened after the wait ends is found with `tabs_list`.
- **Pop-up windows:** `window.open` with a size, such as "Sign in with Google", opens a window of its own, outside the group. The agent gets no access to it, since such windows often take passwords and payments; the result's `note` names its site and tells the agent to ask the user. It is reported only when the page opened more (`Page.windowOpen` events) than reached the group, so a pop-up the user opens meanwhile is normally not mentioned.

## 8. Limits

- **Timers are not seen:** a page that waits on a `setTimeout` makes no request and no change. The agent uses `wait_for`.
- **A late request is not waited for:** one that starts after auto-wait has ended (about 0.2 s after a click that changes nothing) or more than 0.5 s after the action, such as a second request sent only when the first returns. The quiet check often still catches its result; otherwise the agent uses `wait_for`.
- **Embedded frames (iframes) are not watched**, neither their changes nor their requests: the same limit as `read_page` and `get_page_text`.
- **Web components added during the wait are not watched inside:** changes in a shadow DOM count only if its component was on the page when the wait started. A closed shadow DOM, which a page keeps private, is never seen, by `wait_for` either. `wait_for` reads each shadow root's visible elements, so text placed directly in the root, or in a `display: contents` element there, is not read.
- **Not watched:** a `navigate` without `tabId`, which picks its tab itself, and a page load that began before the action.
- **A pop-up window cannot be used, only reported** (section 7), and only one per action. One that opens after the wait ends is not reported.
- **`newTabs` goes by time, not by cause:** a tab that something else opens in the group during the action, such as the user, is listed too.
- **Cost when nothing happens:** about 0.2 s per action, 0.5 s after typing.
- **A page that never goes quiet** costs up to 3 s per action.
- **A very short message can be missed** if it appears and disappears before `wait_for` starts. `wait_for` then ends with `WAIT_TIMEOUT`, and the agent checks the result another way, such as the saved item now showing in a list. A later option: let `wait_for` also accept text that appeared during the action's auto-wait.

## 9. Checks to run once built

On [test_dynamic.html](../../../test/pages/test_dynamic.html); cases the page does not have yet are added with the feature:

| Case                                                               | Expected                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| A button that does nothing                                         | Returns in about 0.2 s                                                                             |
| A background agent tab                                             | `document.visibilityState` is `"visible"`; a button that does nothing still returns in about 0.2 s |
| In-page modal opens                                                | `read_page` straight after lists the modal's buttons                                               |
| Text edited in place (a text node's value changed)                 | Counts as a change                                                                                 |
| A change inside a web component (shadow DOM)                       | Counts as a change; `wait_for` finds its text                                                      |
| A "Saved" message outside `<main>`                                 | `wait_for` finds it                                                                                |
| Page code that replaces `MutationObserver`                         | Auto-wait still works: its script runs in the isolated world                                       |
| Spinner, late button, navigation after 1 s (timers)                | `wait_for` the text returns once it appears; a too-short limit returns `WAIT_TIMEOUT`              |
| A click that opens an alert                                        | Returns the dialog at once; the log shows the wait stopped                                         |
| `handle_dialog` answers a dialog that opens a second one           | Returns the second dialog at once                                                                  |
| A click that moves the tab to a blocked site                       | The wait stops without running a script there; the next call returns `BLOCKED`                     |
| An action that fails, such as a click on a stale ref               | Its error returns at once, with no wait                                                            |
| `textGone` for text that is not on the page                        | Returns at once, with the "was not on the page" note                                               |
| `wait_for "results"` while the page shows "Results: 3 items found" | Found: part of the text, capitals ignored                                                          |
| A job longer than 10 s                                             | The click returns with the "still busy" note; a later `wait_for` sees the end                      |
| A link with `target="_blank"`, and a `window.open` button          | The result lists the new tab in `newTabs`; a click that opens none has no `newTabs`                |

On [test_network.html](../../../test/pages/test_network.html), served by the local test server (`node test/server.ts`, then `http://127.0.0.1:8123/test_network.html`), for pages that fetch:

| Case                                                              | Expected                                      |
| ----------------------------------------------------------------- | --------------------------------------------- |
| A search answered after 1 s                                       | The click returns with the results shown      |
| `type_text` in a search box that fetches 0.3 s after typing stops | Returns with the results shown                |
| `navigate` to a page that fetches its data as it starts           | Returns with the data shown                   |
| A page that checks the server every second                        | A click still returns in under 1 s            |
| A page with a frame that keeps loading, like an ad                | The frame's requests do not hold a click      |
| A batch whose first click starts a 15 s request                   | Stops at that step with the "still busy" note |

## 10. Build order

Each stage works on its own:

| Stage | Builds                                                           | Notes                                                                                                                                                           |
| ----- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `wait_for`, with the isolated world and the text reader it needs | **Built:** `tools/wait/wait-for.ts`, `world.ts` and `injected/probe.ts`. Changes no existing action                                                             |
| 2     | Page watching: the wrapper and the quiet check                   | **Built:** `tools/wait/autowait.ts`. Every page-changing action gains about 0.2 s, 0.5 s after typing                                                           |
| 3     | Network watching, and a batch stopping on "still busy"           | **Built:** `cdp/requests.ts`, with `Network.enable` in `cdp.ts`; the batch stop in `relay/mcp/batch.ts`. `read_network_requests` (step 10) can reuse its events |
