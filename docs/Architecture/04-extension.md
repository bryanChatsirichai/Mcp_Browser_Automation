# 4. The extension

A Manifest V3 extension. Its service worker holds the connection to the relay and runs each tool on a tab through the Chrome DevTools Protocol (CDP). Its only UI is the popup and `javascript_tool`'s approval window.

## Layers

```text
 Chrome events (startup, alarm, storage, downloads)
        |
  background.ts               wires events to the connection; no logic of its own
        |
  connection/connection.ts    WebSocket to the relay: connect, hello/ready, ping, backoff
  connection/calls.ts         one call at a time, within a 120 s budget
        |
  tools/tools.ts              one handler per tool; checkToolCall runs before every handler
        |                     approval/window.ts: javascript_tool's approval window
        |                     (approval.ts: waiting requests, pure; page.ts: the window's page)
        +---------------------+----------------------+----------------------+
        |                     |                      |                      |
  tools/tabs/tabs.ts    tools/page/            tools/input/input.ts   policy/policy.ts
  tab group, navigate   text.ts, refs.ts,      mouse, keyboard        which URLs are allowed
  history               screenshot.ts,         (frame.ts: pixels)
                        javascript.ts          file-upload.ts
                        (axtree.ts, find.ts:
                        print and search
                        the tree)
                        tools/wait/: auto-wait
                        and wait_for
                        tools/inspect/: the
                        console and network
                        tools
        |                     |                      |
        +----------+----------+----------------------+
                   |
             cdp/cdp.ts                the only caller of chrome.debugger
             cdp/dialogs.ts            open dialogs per tab (pure), fed by cdp.ts
             cdp/requests.ts           open requests during an action, for auto-wait (pure)
             cdp/network-log.ts        each tab's requests, for read_network_requests (pure)
```

`shared/` sits beside all of these: `protocol.ts` (wire format and argument types), `settings.ts` (storage), `errors.ts` (`ToolError`), `log.ts`.

## The service worker

**`background.ts`** registers every listener during the worker's first run, as Chrome requires, then calls `reconnectIfAllowed`. It reacts to:

| Event                               | Action                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| Browser start (`runtime.onStartup`) | Connect, unless the last close needs the user (refused or replaced)                           |
| Alarm `reconnect`, every 30 s       | The same; it also restarts a worker Chrome had stopped                                        |
| `storage.local` settings change     | Reconnect if a connection field changed; on Disconnect, detach all tabs, forget the downloads |
| `runtime.onMessage`                 | The approval window's page fetches its request and sends the user's answer                    |
| `windows.onRemoved`                 | An approval window closed by the user refuses its run                                         |

The alarm is created only when missing, because `alarms.create` with an existing name restarts its countdown.

**`connection/connection.ts`** owns the socket. Only one exists at a time: `connect` checks after its only `await` and stores the new socket with no `await` in between, so the alarm and a start-up resume cannot open two. It drops a silent relay itself after 30 s rather than waiting for a close handshake a dead relay never completes. During automatic retries the status stays `unreachable`, so the popup does not flicker.

**`connection/calls.ts`** runs calls one at a time through a promise chain, `callQueue = callQueue.then(…)`. The budget counts from arrival; a call still queued when it runs out is answered `BUSY` without running. Each result goes back on the socket the call came from, and is dropped if that socket has closed.

## Tool dispatch (`tools/tools.ts`)

`handlers` is a `Record<ToolName, Handler>`, so a tool without a handler is a compile error. `runTool` looks the name up with `Object.hasOwn` (so names such as `constructor` cannot reach built-in methods), runs `checkToolCall`, then the handler. Handlers return plain data; the relay turns it into text.

**`checkToolCall`, before every handler:**

```text
 javascript_tool, set to Never?  -- yes --> JS_OFF
        |
        v
 navigate with a URL?  -------- yes -->  checkUrl(target)          (back/forward: checked later,
        |                                                            once the history entry is known)
        v
 tabId a number?  ------------- no --->  done for tabs_list, tab_open, check_downloads, and navigate
        |                                BAD_ARGS for anything else
        |
        v
 checkInGroup(tabId)  --------- not in group --> NOT_IN_GROUP
        |
        v
 dialog open on the tab?  ----- yes, and the tool is not handle_dialog or tab_close --> DIALOG_OPEN
        |
        v
 tool is navigate or tab_close?  -- yes --> done   (tab_close is always allowed, to escape a blocked page)
        |
        v
 checkUrl(the tab's current URL)  -- refused --> BLOCKED
```

The current URL is checked on every call because pages redirect and links get clicked between calls.

**JavaScript approval.** With the JavaScript setting on "Ask me first", `runTool` calls `askBeforeRunning` between `checkToolCall` and the handler. It opens the approval window (`approval/window.ts`), waits for the user's Allow, then runs `checkToolCall` again and checks the tab is still on the site the user was shown, because the wait can last a minute. The wait ends after 60 s, or earlier when the call's budget would run out; `calls.ts` passes that deadline to `runTool`. Details: [javascript-approval.md](../Status/How-it-works/javascript-approval.md).

**Dialogs.** An `alert`, `confirm`, `prompt` or leave-page dialog pauses the page, and the action that opened it never returns. So `runTool` runs every tool with a `tabId` through `raceDialog`, which returns `{ tabId, dialog, note }` if a dialog opens first; that includes `handle_dialog`, so a dialog that opens right after it answers one is returned at once. The model answers with `handle_dialog`. Details: [dialogs.md](../Status/How-it-works/dialogs.md).

**`computer`** is a `switch` on the action. Each case checks the arguments only that action needs (`wait` needs `duration`, `type_text` needs `text`, …), which the relay's schema cannot express. Clicks, hover and scroll take exactly one of `coordinate` or `ref`; `left_click_drag` takes `startCoordinate` and `coordinate`; `scroll_to` takes a `ref`; `wait_for` takes exactly one of `text` or `textGone`. The `default` case is typed `never`, so an action added to `ComputerArgs` without a case fails to compile.

## The debugger layer (`cdp/cdp.ts`)

Every other file reaches Chrome's debugger through these functions:

| Function                                 | Does                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `sendCdpCommand(target, method, params)` | Attaches if needed, runs one typed CDP command on a tab, or on an iframe with its own session, turns a failure into `CDP_ERROR` |
| `detachCdpFromAllTabs()`                 | Waits for attaches in progress, then detaches from every tab (on Disconnect)                                                    |
| `tapEvents(target, listener)`            | Passes the events of a tab or an iframe session to a listener until removed (the console read, auto-wait, `file_upload`)        |
| `whileDrawing(tabId, run)`               | Keeps the tab drawing while a tool works in it, and for 10 s after                                                              |
| `isAttached(tabId)`                      | Lets a wait stop once the tab closed or the user cancelled the debugging bar                                                    |
| `listIframeSessions(tabId)`              | The sessions of the iframes that Chrome runs in a process of their own                                                          |

**Attaching** is lazy and shared: two calls on one tab wait on the same attach. If Chrome says the tab is "already attached" (an attachment left over from before a worker restart), it detaches and attaches again. Every attach turns on focus emulation, because Chrome does not paint a background tab and drops clicks on a page it has not painted; with emulation a background tab takes input without stealing the user's focus. `onDetach` (tab closed, or the user cancelled the debugging bar) forgets the tab, so the next call attaches again.

**Drawing.** Even so, Chrome hardly draws a tab that nobody can see, so a menu may not be in its place yet and a screenshot can wait for ever. `runTool` therefore runs each tool inside `whileDrawing`, which has Chrome record the tab as tiny pictures and throws them away, and a click by ref measures again after the mouse has moved. Why, and what else was tried: [background-tabs.md](../Status/How-it-works/background-tabs.md).

**Iframe sessions.** Every attach also sends `Target.setAutoAttach`, so Chrome opens a session for each iframe in a process of its own, now and later; the same is sent to each of those, for the iframes inside it. A command to such a session fails after 3 s without a reply, because an iframe that is moving to another page may never answer. Its events reach only a listener that asked for that session, not the records below.

**Dialog and request events.** Every attach also sends `Page.enable`, so Chrome reports `Page.javascriptDialogOpening` and `Page.javascriptDialogClosed`, and `Network.enable` with response buffers capped at 10 MB, so it reports requests. One `chrome.debugger.onEvent` listener, registered at the top level, passes each event through `routeEvent`: dialog events to `dialogs.ts`, and request events to `requests.ts` (auto-wait) and `network-log.ts` (the request list); `onDetach` clears the tab's dialog record and its request list.

## The tab group (`tools/tabs/tabs.ts`)

The agent works only in an orange "MCP Browser" tab group, kept visibly apart from the user's tabs.

| Function                 | Does                                                            |
| ------------------------ | --------------------------------------------------------------- |
| `groupTabs`              | The group's tabs; never creates the group                       |
| `ensureGroup`, `openTab` | Create the group with a blank tab when there is none            |
| `checkInGroup`           | Refuses any other tab with `NOT_IN_GROUP`                       |
| `currentUrl`             | The URL a tab shows, or is loading; every policy check reads it |
| `navigateTab`            | Loads a URL through CDP `Page.navigate` and waits for the load  |
| `goThroughHistory`       | Back or forward one entry, policy-checking the target first     |
| `tabContext`             | The tab list returned to the model; titles and URLs cut short   |

**Finding the group.** Its id is cached in `storage.session`, but ids change when the browser restarts while the group can survive, so it falls back to finding the group by title.

**Where a new group opens** follows the popup setting: a new unfocused window (default), the user's main window as an inactive tab, or an incognito window (refused with `INCOGNITO_NOT_ALLOWED` if the extension is not allowed there). An existing group stays where it is.

**Navigation.** The listener is added before navigating, so a fast load is not missed. A load that never reports `loading` within 1.5 s counts as a same-document navigation and is done. After 30 s the tool returns `stillLoading: true`. CDP reports load errors such as an unknown domain (`NAVIGATE_FAILED`); `net::ERR_ABORTED` is ignored, since downloads and in-page jumps cause it. If CDP cannot attach (for example on `chrome://` pages), it falls back to `chrome.tabs.update`. History moves use CDP's navigation history instead of `chrome.tabs.goBack`, which would skip the policy check.

## Reading the page (`tools/page/`)

### Text (`text.ts`: `get_page_text`)

A script in the page returns the `innerText` of `<main>`, `<article>` or `[role=main]`, else of `<body>`. Runs of blank lines are collapsed and the text is returned 50,000 characters at a time, with `nextOffset` while more remains. The text of the iframes in that content comes in a separate `iframes` list, where a page cannot fake another site's text.

### Iframes (`iframes.ts`)

Chrome runs most iframes from other sites, and sandboxed ones, in a process of their own. `cdp.ts` attaches to each with a CDP session of its own (`Target.setAutoAttach`), and commands about such an iframe go to that session. `iframes.ts` lists every document of the tab and decides which may be read:

- the site policy applies to each iframe, and to all that is inside a refused one;
- iframes under 10 px wide or high, hidden ones, and those more than 5 levels deep are left out;
- one that does not answer within 0.25 s is reported as still loading, so it cannot hold up a call.

A point inside an iframe is turned into a point on the page through every iframe around it. Before a click in an iframe with its own session, the mouse is moved until the iframe has seen it, because right after a scroll Chrome still sends it to the old place. Every click, and a drag at either end, is refused when a blocked site's iframe is under the point. How it was measured: [step 11](../Build-guide/step-11-iframes.md#measured).

### Accessibility tree and refs (`refs.ts`, `axtree.ts`: `read_page`)

The accessibility tree (CDP `Accessibility.getFullAXTree`) is used rather than the DOM because it already names elements the way a user perceives them (role, accessible name, state) and leaves out layout wrappers.

`axtree.ts` `printTree` turns it into one line per node worth showing:

```text
navigation [ref_3]
 link "Home" [ref_4] href="https://example.com/"
form [ref_6]
 textbox "Email" [ref_8] required
 checkbox "Remember me" [ref_10] checked
 button "Sign in" [ref_11]
  text "Forgot your password?"
```

- Wrappers that add no meaning (`generic`, `none`, layout nodes) are not printed, and their children keep the same depth.
- Text that repeats its parent's name is left out.
- `filter: "interactive"` prints only controls and the lines of iframes.
- What is in an iframe is printed under its line, as a tree of its own.
- Output past `maxChars` is cut at a line, with a note. The tree ends with the viewport size.

**Search** (`find.ts`: `find`). `searchTree` compares whole words on the same nodes and returns at most 20 matches, with their refs and what they are in. Details: [find.md](../Status/How-it-works/find.md).

**Refs** are handles the model passes back to `computer`, `form_input` and `file_upload`.

```text
 read_page, find
    |  each element's backendNodeId -> ref_N   (numbers are never reused, across all tabs)
    v
 refsByTab[tabId] = { loaderId, ref <-> document + backendNodeId }
    |
 computer {ref} / form_input {ref} / file_upload {ref}
    v
 withRef
    |-- unknown ref, or its document changed (new loaderId) -> STALE_REF
    |-- in an iframe whose site is now blocked --------------> BLOCKED
    |-- DOM.resolveNode fails (element collected) -----------> STALE_REF
    |-- element no longer connected to the page -------------> STALE_REF
    v
 use the element, then release the handle
```

A ref stays valid across reads of the same document, because it is keyed by `backendNodeId`, which lasts for the element's life. Refs are lost when the worker restarts; the error then tells the model to call `read_page` again.

### Forms (`refs.ts`, `injected/form.ts`: `form_input`)

`SET_FORM_VALUE` runs inside the page with the element as `this`. It handles `<select>` (by option value or visible text, arrays for multi-select), checkboxes, radios, and date, time, month, week and range inputs. It refuses anything else, and disabled or read-only fields, with `WRONG_ELEMENT`, naming the right tool. Values are set through the prototype's `value` setter, because frameworks such as React wrap the element's own setter and would ignore the change; then `input` and `change` events are fired. A value the browser silently rejects is rolled back and reported as `BAD_VALUE`, with the expected format.

### Screenshots and the coordinate frame (`screenshot.ts`)

Screens differ in pixel density, and large viewports would make images too big for the model. So everything the model sees and sends uses one **frame**:

```text
 device px = CSS px × devicePixelRatio      what the screen has
 CSS px                                      what CDP clips and input events use
 frame px  = CSS px × ratio                  what the model sees and sends
             ratio = min(1, 1568 / longer CSS edge)
```

`captureViewport` measures the viewport fresh on every call (scrolling and resizing change it) and captures a JPEG of the visible area at the frame size times `scale`. Chrome takes the area to capture in window px, which is CSS px times the user's browser zoom, so the area is multiplied by it; clicks stay in CSS px. `devicePixelRatio` is read from the page, which can overwrite it, so it is clamped to what real screens and zoom levels give. Coordinates from the model are always in the full frame, even for a screenshot taken with `scale` below 1; `toCss` converts them and refuses points outside the frame with `BAD_ARGS`.

`zoom` is the same capture of one region, drawn again up to 4 times larger (`zoomOf` in `frame.ts`), so small text is sharp. Sizes, refusals and limits: [step 5](../Build-guide/step-05-screenshots.md).

### JavaScript (`javascript.ts`: `javascript_tool`)

Code runs through `Runtime.evaluate` in REPL mode, like the DevTools console: top-level `await` works and the last expression's value is returned. Code with a top-level `return` is retried inside an async function. Results are text (strings as they are, other values as JSON), cut at 25,000 characters with a note on reading the rest. After 45 s the call returns `TIMEOUT`; CDP's own timeout stops a busy loop, and the race covers a promise that never settles.

## Waiting for the page (`tools/wait/`)

### Waiting for text (`wait-for.ts`: `wait_for`)

`wait-for.ts` checks the page every 100 ms until the text appears, or with `textGone` disappears, for up to `timeout` seconds (default 10, at most 30), then fails with `WAIT_TIMEOUT`. Its probe counts the page's changes with `MutationObserver`s and reads the text only after a change, or once a second, because reading the text makes the browser lay the page out. It runs in the extension's isolated world (`world.ts`), out of the page's reach, and the site policy is checked before and after each probe.

### Auto-wait (`autowait.ts`)

`runTool` runs every tool through `withAutoWait`, inside `raceDialog`. An action that can change the page (clicks, drags, hover, scroll, `scroll_to`, typing, keys, `form_input`, `file_upload`, `handle_dialog`, `javascript_tool`, `navigate`) starts listening before it acts, then waits for a page load, for the data requests it started, and until the page has gone 0.1 s without a change, 10 s in all. When it stops with a load or a request still open, the result carries a note and `pageBusy`; the relay moves `pageBusy` to the result's `_meta`, where `runBatch` reads it and stops the batch. Tabs that opened meanwhile are listed as `newTabs`; a pop-up window outside the group is only named in the note, for the user to complete. Timings, reasons and limits: [auto-wait.md](../Status/How-it-works/auto-wait.md).

## Code that runs inside the page (`injected/` folders)

Code the page itself must run is written as normal TypeScript functions in an `injected/` folder beside the code that sends it, one file per job: `tools/wait/injected/probe.ts` (counts changes and finds text, for `wait_for` and auto-wait), `tools/page/injected/form.ts` (sets a field, for `form_input`), `tools/page/injected/mouse.ts` (tells when the mouse has reached an element in an iframe), `tools/page/injected/scroll.ts` (brings an element into view, for `scroll_to`) and `tools/input/injected/file-pick.ts` (opens the file window and records the answer, for `file_upload`). Each file exports the function and its source; the extension sends the source with `Runtime.callFunctionOn`. So each function must use nothing from outside itself, and the files make no `chrome` calls, so the tests run their compiled source in a bare Node VM. Arguments go in as values, never pasted into the source, and never as `null`: `chrome.debugger` strips `null` from command parameters.

## Inspect (`tools/inspect/`)

`read_network_requests` lists the requests `network-log.ts` recorded from the network events above (the newest 500 per tab), and for one request asks Chrome for what the page sent (`Network.getRequestPostData`) and the reply (`Network.getResponseBody`). `read_console_messages` turns `Runtime` and `Log` on, collects the stored messages Chrome sends at once through `tapEvents`, and turns both off again in a `finally`: `Runtime` is never left on, because sites can detect it. `messages.ts` turns the console events into lines; `redact.ts` hides secrets by name, by shape and on login addresses before anything is returned. Both are pure and unit-tested. Details: [inspect.md](../Status/How-it-works/inspect.md).

## Input (`tools/input/input.ts`)

All input goes through CDP `Input.*` events, which pages treat as trusted, unlike events a script dispatches.

| Action     | Events                                                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Click      | `mouseMoved`, then a press and release per click. A double click is two pairs with `clickCount` 1 then 2, as a real mouse reports it; pages fire `dblclick` on the second.                                                 |
| Drag       | A press, 0.3 s held, 10 moves with the button held, a release, which happens whatever goes wrong. Chrome makes the browser's own drag and drop out of these ([why this timing](../Build-guide/step-06-mouse-keyboard.md))  |
| Hover      | `mouseMoved` only; the pointer stays until the next mouse event                                                                                                                                                            |
| Scroll     | One `mouseWheel` of 100 px per tick at the point, so the element under it scrolls, not always the page                                                                                                                     |
| Scroll to  | No input event: the element's own `scrollIntoView`, run in the extension's world, puts it in the middle of the window ([why](../Build-guide/step-07-read-page.md))                                                         |
| Type text  | One key press per printable ASCII character, so pages listening for keydown see it; other characters (emoji, accents) are inserted as text. Stops when the call runs out of time ([timeouts](02-request-flow.md#timeouts)) |
| Press keys | Chords such as `ctrl+a`. With ctrl, alt or cmd held, no text is sent, so `ctrl+a` selects instead of typing "a". Zoom chords are refused, since zooming would move every coordinate.                                       |

### File uploads (`file-upload.ts`: `file_upload`)

The user picks the file in Chrome's own file window. The tool clicks the upload button with the file window held back (`Page.setInterceptFileChooserDialog`), which names the real upload box; brings the tab to the front, minimising and restoring the window when Windows would not let it come forward; opens the file window for that box; and waits up to 45 s. The record of the open window is kept on the page, so a later call returns a late pick even after the worker restarted. Details: [file-upload.md](../Status/How-it-works/file-upload.md).

### Downloads (`tools/downloads/`: `check_downloads`, `save_page_as_pdf`)

Chrome's downloads API does not name the tab, so `cdp/download-starts.ts` remembers the downloads that the attached tabs and their iframes report, and `chrome.downloads.onDeterminingFilename` is matched against it by URL. Any other download is the user's, and is neither touched nor recorded. For the agent's, the handler cancels a file from a blocked site, and otherwise opens "Save as", unless `askWhereToSave` is off. `runTool` adds a download to the next result as `newDownloads`. Details: [downloads.md](../Status/How-it-works/downloads.md).

## Settings and popup

**`shared/settings.ts`** keeps two stores with different lifetimes: settings in `storage.local` survive a browser restart; the connection status in `storage.session` does not, since the worker writes a fresh one after reconnecting. Stored settings are merged over the defaults, so a setting added later has a value for existing users.

**The popup** (`pages/popup.html`, `src/popup/popup.ts`) runs fresh on every open and never messages the worker. It shows the connection as a small diagram and a status line, the two start-up commands with Copy buttons, the site lists, the JavaScript setting ("Run code on websites"), the downloads setting and the window choice. It writes settings, and re-renders when either store changes.

| Popup action                          | Saved                                           | Effect                                        |
| ------------------------------------- | ----------------------------------------------- | --------------------------------------------- |
| Connect, Reconnect, Disconnect        | `enabled`, `url`, `connectNonce + 1`            | The worker reconnects or disconnects          |
| Change the tab window                 | `tabWindow`, `enabled: false`                   | Disconnects; press Connect to resume with it  |
| Edit the site lists, toggle `file://` | `blockedSites`, `allowedSites`, `allowFileUrls` | Applies from the next tool call; no reconnect |
| Choose "Run code on websites"         | `javascriptMode`                                | Applies from the next tool call; no reconnect |
| Choose under "Downloads"              | `askWhereToSave`                                | Applies from the next download; no reconnect  |

Each save updates the popup's copy of the settings at once (`saveChange`), so a second change made immediately after builds on the first instead of undoing it. A site list containing an entry that is not a site is not saved at all, because dropping the bad entry could empty the allowed list, and an empty allowed list allows every site.
