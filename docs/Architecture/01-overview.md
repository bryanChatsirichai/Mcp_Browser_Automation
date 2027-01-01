# 1. Overview

Browser Bridge lets an AI agent use the browser you already have open, with your logins, through the Model Context Protocol (MCP). It has no AI model and no API key: it only carries tool calls to the browser and results back.

## The three parts

```text
 MCP client            Relay (Node)               Extension                Tabs
 (Claude Code, ...)    127.0.0.1:8787             (Chrome or Edge)         ("MCP Browser" group)

 +------------+  HTTP  +------------+  WebSocket  +----------------+  CDP  +------------+
 | picks the  | -----> | POST /mcp  | <---------- | service worker | ----> | web pages  |
 | tool       |        | /ext       |   dials in  |                |       |            |
 +------------+        +------------+             +----------------+       +------------+

 call     ------------------>  ------------------------>  ---------------------->
 result   <------------------  <------------------------  <----------------------
```

| Part       | Its job                                                           | What it knows                                        | What it does not know |
| ---------- | ----------------------------------------------------------------- | ---------------------------------------------------- | --------------------- |
| MCP client | Decides which tool to call. Not in this repository                | The conversation                                     | How a tool works      |
| Relay      | Speaks MCP, checks the caller and arguments, labels the result    | The port, the caller, the tool schemas               | What a tool does      |
| Extension  | Checks each call against the user's settings, then carries it out | Tabs and their live URLs, pages, the user's settings | Who the client is     |

Each check lives on the side that has the facts for it. One tool breaks the pattern: the relay runs `browser_batch` itself, as a list of ordinary calls.

## Why this shape

| Decision                                     | Reason                                                                                           | Cost                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| The extension dials out, the relay listens   | An extension can open a WebSocket but cannot accept connections                                  | Two things to run                                             |
| `chrome.debugger` (CDP), not content scripts | Real input events, screenshots and the accessibility tree, on any site, with no host permissions | Chrome shows a "started debugging this browser" bar           |
| The relay stays thin                         | Tool logic lives in one place, the extension                                                     | A new tool needs a schema in one half, a handler in the other |
| Stateless MCP: a new server per request      | No sessions to track. The state is in the browser, addressed by `tabId`                          | One small object per request                                  |
| One shared wire format, `protocol.ts`        | A changed message fails the type check in both halves                                            | That file may use only syntax Node can strip                  |
| One call at a time                           | Mouse and key events of two calls would mix, and both could create a tab group                   | A slow call delays the next ones                              |
| Errors written for the model                 | Each has a code and says what to do next, because a model acts on the text                       | The messages must be kept true                                |

## Code map

"Pure" files make no `chrome` or network calls, so the tests load them as they are. Tests of other files put a stand-in for `chrome` in place first.

```text
relay/                       Node; runs as it is, with no build step
  relay.ts                   entry point: HTTP server, routes, WebSocket upgrade, shutdown
  relay-lib.ts               isLocal, parseToRelay, fence, browserLaunchCommand (pure)
  log.ts                     log lines and short call ids
  mcp/server.ts              the MCP endpoint, runToolCall
  mcp/tools.ts               each tool's name, description and argument schema
  mcp/batch.ts               browser_batch
  ext/socket.ts              the extension's WebSocket
  ext/calls.ts               calls waiting for a result
  browser/launch.ts          starts the browser when none is connected

extension/                   Manifest V3; compiled from src/ to dist/
  manifest.json, pages/      permissions; the popup and the approval window
  src/background.ts          service worker entry: wires up Chrome's events
  src/connection/
    connection.ts            WebSocket to the relay: handshake, ping, retry
    calls.ts                 runs calls one at a time, within 120 s
  src/tools/tools.ts         checkToolCall, then one handler per tool
  src/tools/tabs/tabs.ts     the "MCP Browser" tab group, navigation, history
  src/tools/page/
    text.ts                  get_page_text
    refs.ts                  read_page, find, form_input, and acting on a ref
    axtree.ts, find.ts       print and search the accessibility tree (pure)
    iframes.ts               the page's iframes: which may be read, where they are
    screenshot.ts            screenshot and zoom
    javascript.ts            javascript_tool
  src/tools/input/
    input.ts                 mouse and keyboard
    frame.ts                 screenshot pixels to page pixels (pure)
    file-upload.ts           file_upload
  src/tools/wait/
    autowait.ts              waits for the page after an action
    wait-for.ts              wait_for
    world.ts                 runs the extension's own scripts out of the page's reach
  src/tools/inspect/
    inspect.ts               read_console_messages, read_network_requests
    messages.ts, redact.ts   shape console lines, hide secrets (pure)
  src/tools/downloads/       check_downloads and "Save as"; pdf.ts: save_page_as_pdf
  src/tools/*/injected/      code that runs inside the page (pure)
  src/cdp/
    cdp.ts                   the only caller of chrome.debugger
    dialogs.ts               open dialogs (pure)
    requests.ts              open requests, for auto-wait (pure)
    network-log.ts           each tab's requests, for read_network_requests (pure)
    download-starts.ts       downloads the agent's tabs started (pure)
  src/policy/policy.ts       which URLs may be used (pure)
  src/approval/              javascript_tool's approval: window.ts, page.ts, approval.ts (pure)
  src/popup/                 popup.ts; view.ts: its text (pure)
  src/shared/                protocol.ts (wire format), settings.ts, errors.ts, log.ts, sleep.ts

stamp.ts                     build step: records where relay.ts is, for the popup
test/                        node --test: units, the whole relay, and test pages with a server
```

The tools are listed in the [root README](../../README.md#tools).

## Toolchain

| Half      | How it runs                          | Notes                                                                                          |
| --------- | ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Relay     | `node relay/relay.ts`                | Node 22.18+ strips the types. `erasableSyntaxOnly` forbids what it cannot strip, such as enums |
| Extension | `tsc -p extension` writes to `dist/` | Chrome loads the output as ES modules, so there is no bundler. It ships no third-party code    |

- Each half has its own `tsconfig.json`, because one targets Node and the other the browser.
- An extension cannot learn its own folder. So `npm run build` also runs `stamp.ts`, which writes the path of `relay.ts` to `dist/install.json`, and the popup can show a start command that works from any folder.
- Imports in `extension/src` end in `.js`, although the files end in `.ts`: the compiler keeps the paths as they are, and Chrome loads the output. For the same reason the tests import the extension's code from `extension/dist/`, so `npm test` compiles it first.

## Extension permissions

| Permission          | Used for                                                                               |
| ------------------- | -------------------------------------------------------------------------------------- |
| `debugger`          | Everything done inside a page (CDP)                                                    |
| `tabs`, `tabGroups` | The tab group, tab URLs and titles                                                     |
| `storage`           | Settings, and what must outlive the worker: status, group id, ref count, download list |
| `alarms`            | Waking the service worker every 30 s to reconnect                                      |
| `downloads`         | The agent's downloads, "Save as" and PDF files                                         |
