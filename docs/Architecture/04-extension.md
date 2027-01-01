# 4. The extension

A Manifest V3 extension. Its service worker holds the connection to the relay and runs each tool on a tab through the Chrome DevTools Protocol (CDP). Paths here are relative to `extension/src/`.

## Layers

```text
 background.ts                  Chrome's events
      |
 connection/connection.ts       the WebSocket to the relay
      |
 connection/calls.ts            one call at a time, within 120 s
      |
 tools/tools.ts                 checks the call, then runs the tool's handler
      |
      |---- policy/             may this URL be used?
      |---- approval/           does the user allow this code?
      |
 tools/  tabs/  page/  input/  wait/  inspect/  downloads/
      |
 cdp/cdp.ts                     the only caller of chrome.debugger
      |
 the tab
```

CDP events come back up through `cdp.ts`, which records them by kind: `dialogs.ts`, `requests.ts`, `network-log.ts` and `download-starts.ts`.

`background.ts` only wires events to the code that handles them:

| Chrome event                        | What happens                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| Browser start, or the 30 s alarm    | Connects, unless the user disconnected or the relay refused or replaced this browser    |
| The settings changed                | Reconnects if a connection setting changed                                              |
| A download is about to get its name | If the agent's tabs started it, opens "Save as" or cancels it ([downloads](#downloads)) |
| A message, or a closed window       | The user's answer from the approval window                                              |

## Running a tool

`runTool` wraps every handler in the same steps:

```text
 runTool
   checkToolCall              the checks below
   askBeforeRunning           javascript_tool on "Ask me first": waits for Allow, then checks again
   raceDialog                 if a dialog opens, returns it instead of hanging
     whileDrawing             keeps a tab nobody can see drawing (not for tab_close)
       withAutoWait           after an action, waits for the page to react
         the handler
   newDownloads               adds downloads that no result has mentioned yet
```

`raceDialog` and `whileDrawing` apply only to calls with a `tabId`.

`checkToolCall` checks in this order, on every call, because pages redirect and links get clicked in between:

| #   | Refused when                          | Error          | Does not apply to                                                 |
| --- | ------------------------------------- | -------------- | ----------------------------------------------------------------- |
| 1   | JavaScript is set to Never            | `JS_OFF`       | Any tool but `javascript_tool`                                    |
| 2   | The URL to load is not allowed        | `BLOCKED`      | Any tool but `navigate`; back and forward are checked later       |
| 3   | There is no `tabId`                   | `BAD_ARGS`     | `tabs_list`, `tab_open`, `navigate`, `check_downloads`: done here |
| 4   | The tab is not in the group           | `NOT_IN_GROUP` |                                                                   |
| 5   | A dialog is open on the tab           | `DIALOG_OPEN`  | `handle_dialog`, `tab_close`                                      |
| 6   | The page the tab is on is not allowed | `BLOCKED`      | `navigate`, `tab_close`: the ways off a blocked page              |

A tool without a handler, or a `computer` action without a case, is a compile error.

### Adding a tool

1. Its name in `ToolName`, and its argument type, in `shared/protocol.ts`.
2. Its handler in `tools/tools.ts`. If it takes a URL, check that in `checkToolCall`.
3. Its description and schema in `relay/mcp/tools.ts`: what it does, each argument with its unit, what it returns, and the errors to expect.
4. If it can change the page, its name in `WAITS_AFTER` in `tools/wait/autowait.ts`.

Page actions are one tool, `computer`, with an `action` argument, which keeps the model's tool list short. The cost is that the schema cannot require an argument for one action only, so the handler checks those.

Details: [dialogs](../Status/How-it-works/dialogs.md), [JavaScript approval](../Status/How-it-works/javascript-approval.md).

## The debugger link (`cdp/cdp.ts`)

- **Attaching** happens at the first command to a tab, once even when two ask. An attachment left over from a stopped worker is replaced.
- **Background tabs.** Chrome does not draw a tab nobody can see, and drops clicks on it. Focus emulation, set on every attach, makes the tab take input without stealing the user's focus. `whileDrawing` also records the tab as tiny pictures and throws them away, which makes Chrome keep drawing it. Why: [background-tabs.md](../Status/How-it-works/background-tabs.md).
- **Events.** Every attach turns on `Page` (dialogs, downloads) and `Network` (requests). `Runtime` stays off, because sites can detect it; only a console read turns it on, for a moment.
- **Iframes.** Chrome runs most iframes from other sites in a process of their own. Each gets its own CDP session, and a command to one fails after 3 s without a reply.

## Tabs (`tools/tabs/tabs.ts`)

The agent works only in an orange "MCP Browser" tab group.

- **Finding the group.** Its id is stored, but ids change when the browser restarts, so it is also looked up by title.
- **Creating it.** By default it opens in a new window without focus. The popup can choose the user's main window or incognito instead. An existing group stays where it is.
- **Loading a page.** `navigateTab` uses CDP, which reports errors such as an unknown domain, and falls back to `chrome.tabs.update` where CDP cannot attach.
- **Back and forward** read the tab's history through CDP, so the target is checked against the site policy before the tab moves.
- **Closing the last tab.** If the group's last tab closes together with its window, Chrome leaves a saved group button on the bookmarks bar. So `closeTab` holds the window open with a blank tab until the agent's tab is gone.

## The page (`tools/page/`)

**Text.** `get_page_text` returns the text of `<main>`, `<article>` or `[role=main]`, else of the whole page, 50,000 characters at a time. Text from iframes comes in a separate list, so a page cannot fake another site's text.

**The tree.** `read_page` prints Chrome's accessibility tree, which names elements as a user perceives them:

```text
navigation [ref_3]
 link "Home" [ref_4] href="https://example.com/"
form [ref_6]
 textbox "Email" [ref_8] required
 button "Sign in" [ref_11]
  text "Forgot your password?"
```

Wrappers without meaning are left out. `find` searches the same tree for a few words ([find.md](../Status/How-it-works/find.md)).

**Refs** let the model act on an element it has read. A ref stands for one element in one document, keeps its number across reads, and its number is not given to another element. Before each use the element is looked up again, and the call fails with `STALE_REF` if the document changed or the element is gone. Refs are lost when the worker restarts, but the count goes on, so an old ref fails instead of naming another element. Details: [read-page-refs.md](../Status/How-it-works/read-page-refs.md).

**Iframes.** `iframes.ts` lists the tab's documents and decides which may be read. The site policy applies to each iframe and to all that is inside it. Iframes that are hidden, under 10 px, or more than 5 levels deep are not read. Details: [iframes.md](../Status/How-it-works/iframes.md).

**Forms.** `form_input` sets selects, checkboxes, radios, and date, time and range fields, then fires the events a user's change would. It sets values through the prototype's setter, because frameworks such as React ignore a change made through the element's own.

**Screenshots and coordinates.** Everything the model sees and sends uses one space, the **frame**:

```text
 device px = CSS px × devicePixelRatio             what the screen has
 CSS px                                            what mouse events use
 frame px  = CSS px × min(1, 1568 / longer edge)   what the model sees and sends
```

Coordinates are always in the full frame, even when the picture was shrunk with `scale` or enlarged with `zoom`. The page is measured again on every call. Details: [screenshots.md](../Status/How-it-works/screenshots.md).

**JavaScript.** `javascript_tool` runs code as the DevTools console does: top-level `await` works and the last value is returned, cut at 25,000 characters. Details: [javascript-tool.md](../Status/How-it-works/javascript-tool.md).

## Waiting (`tools/wait/`)

- **Auto-wait** runs after every action that can change the page: clicks, drags, hover, scrolling, typing, keys, `form_input`, `file_upload`, `handle_dialog`, `javascript_tool`, and `navigate` with a `tabId`. It waits for a page load, for the data requests the action started, and until the page stops changing, 10 s at most. If a load or request is still open, the result says so and a batch stops there. Tabs that opened meanwhile are listed as `newTabs`.
- **`wait_for`** looks every 0.1 s for a text to appear or disappear, on the page and in its iframes.

Details: [auto-wait.md](../Status/How-it-works/auto-wait.md).

## Code inside the page (`injected/`)

Code that must run in the page is written as a normal function, and its source is sent over CDP. Three rules:

- It may use nothing from outside itself, because only its source reaches the page.
- Arguments go in as values, never pasted into the source, and never as `null`, which `chrome.debugger` strips.
- It runs in an isolated world that the page cannot see or change. `form.ts` is the exception: it runs in the page's own world.

## Input (`tools/input/`)

Mouse and keyboard go through CDP `Input` events, which pages treat as trusted, unlike events that a script sends.

| Action     | What is sent                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| Click      | A move, then a press and a release, two or three times for a double or triple click                          |
| Drag       | A press, a short hold, 10 moves, a release. The release is sent whatever goes wrong                          |
| Scroll     | One wheel event, 100 px per tick, to whatever is under the point                                             |
| Scroll to  | No input: the element's own `scrollIntoView` puts it in the middle, or a tall one's top below a fixed header |
| Type text  | A key press per character a US keyboard has; others, such as emoji, are inserted as text                     |
| Press keys | Keys and chords such as `ctrl+a`. Browser zoom chords are refused, as they would move every coordinate       |

A click by ref scrolls to the element and moves the mouse there first, then measures again, because a menu may move to its place only when the mouse does. A click or drag on a blocked site's iframe is refused. Details: [mouse-keyboard.md](../Status/How-it-works/mouse-keyboard.md).

**`file_upload`** clicks the button with Chrome told to report the file window instead of opening it, which names the real upload box. It then brings the tab to the front and opens the window for the user to pick. Details: [file-upload.md](../Status/How-it-works/file-upload.md).

## Inspect (`tools/inspect/`)

`read_network_requests` lists what `network-log.ts` recorded, the newest 500 requests per tab, and asks Chrome for a body only when one request is opened. `read_console_messages` turns `Runtime` and `Log` on, collects the messages Chrome has stored, and turns both off. `redact.ts` hides secrets in both. Details: [inspect.md](../Status/How-it-works/inspect.md).

## Downloads

Chrome does not say which tab a download came from, so `download-starts.ts` notes the ones the agent's tabs report and matches them by URL. Any other download is the user's and is left alone. The agent's own open "Save as", unless the user turned that off in the popup, and are cancelled when they come from a blocked site. `save_page_as_pdf` saves its file the same way. Details: [downloads.md](../Status/How-it-works/downloads.md).

## Settings and popup

Settings are in `storage.local` and survive a browser restart. The connection status is in `storage.session` and does not. The popup only writes settings; the worker reacts.

| In the popup                                | Takes effect                                                       |
| ------------------------------------------- | ------------------------------------------------------------------ |
| Connect, Reconnect, Cancel, Disconnect      | At once                                                            |
| Where agent tabs open                       | Disconnects; press Connect to go on. Applies to the next new group |
| Site lists, `file://`, Run code on websites | From the next tool call                                            |
| Downloads                                   | From the next download                                             |

A site list with an entry that is not a site is not saved. Dropping the entry instead could empty the allowed list, and an empty one allows every site.
