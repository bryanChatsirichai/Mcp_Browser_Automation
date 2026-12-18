# 1. Overview

Browser Bridge lets an AI agent use the browser you already have open, with your logins, through the Model Context Protocol (MCP). It contains no AI model and no API key: it only carries tool calls from the agent to the browser and results back.

## The three parts

```text
 This computer
+------------------------------------------------------------------------------------------+
|                                                                                          |
|  MCP client                 Relay (Node)                    Chrome / Edge                |
|  Claude Code, ...           relay/relay.ts                  +--------------------------+ |
| +--------------+   HTTP    +----------------------+   WS   | Extension service worker | |
| | decides what | --------> | POST /mcp  MCP       | <----- |   extension/src/         | |
| | to do        | <-------- | GET  /ext  WebSocket | -----> |        |                 | |
| +--------------+           +----------------------+        |        | chrome.debugger | |
|                             127.0.0.1:8787 only            |        v                 | |
|                                                            |  "MCP Browser" tab group | |
|                                                            +--------------------------+ |
+------------------------------------------------------------------------------------------+
```

| Part       | Code             | Job                                                                                     | State it holds                                              |
| ---------- | ---------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| MCP client | Not in this repo | Decides which tool to call                                                              | The conversation                                            |
| Relay      | `relay/`         | Speaks MCP, checks that callers are local, forwards each call, fences the result        | One extension socket and the calls waiting for it           |
| Extension  | `extension/`     | Checks each call against the tab scope and site policy, then carries it out through CDP | Settings, the tab group, debugger attachments, element refs |

### Who knows what

The split of knowledge explains the code layout. Each check lives on the side that has the facts it needs.

```text
            RELAY knows                              EXTENSION knows
   +---------------------------------+     +----------------------------------+
   | the port, HTTP and MCP          |     | tabs and the tab group           |
   | who is calling (local or not)   |     | each tab's live URL              |
   | the tool schemas                |     | CDP: pages, input, screenshots   |
   | how to label untrusted output   |     | the user's settings and policy   |
   +---------------------------------+     +----------------------------------+
   | does NOT know what a tool does: |     | does NOT know who the client is  |
   | it forwards {tool, args} and    |     | or how it reached the relay      |
   | wraps the answer                |     |                                  |
   +---------------------------------+     +----------------------------------+
```

The one exception is `browser_batch`: the relay checks its list and sends each step to the extension as an ordinary call ([03-relay.md](03-relay.md#browser_batch-mcpbatchts)).

## Why this shape

| Decision                                         | Reason                                                                                                                                                                                                                                         | Cost                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **The extension dials out; the relay listens**   | A Manifest V3 service worker can open a WebSocket but cannot accept connections, so the part that can listen (Node) sits in the middle.                                                                                                        | Two processes to run.                                                  |
| **`chrome.debugger` (CDP), not content scripts** | One mechanism gives trusted input events, screenshots, the accessibility tree and script evaluation, on any site and in background tabs, with no host permissions.                                                                             | Chrome shows a "started debugging this browser" bar while attached.    |
| **The relay is a thin pipe**                     | Tool logic lives in one place, the extension. The relay adds only what a browser cannot do: listen on a port and label output before it reaches the model. `browser_batch` is the one tool the relay runs itself, as a list of ordinary calls. | Every tool needs a schema in the relay and a handler in the extension. |
| **Stateless MCP**                                | Each `POST /mcp` builds a fresh MCP server, answers, and discards it. No sessions to track or expire. This works because the real state lives in the browser, addressed by `tabId`.                                                            | A server object per request (cheap).                                   |
| **One shared wire format**                       | `extension/src/shared/protocol.ts` is imported by both halves, so a change to a message fails the type check on both sides.                                                                                                                    | That file must stay free of non-erasable syntax (see below).           |
| **One tool call at a time**                      | Mouse and key sequences from parallel calls would interleave, and two calls could each create a tab group.                                                                                                                                     | A slow call delays the ones behind it.                                 |
| **Errors written for the model**                 | Every error has a short code and a message that says what to do next ("Get fresh refs with read_page"), because the reader is a model that acts on the text.                                                                                   | Messages must be kept accurate as behaviour changes.                   |

## Code map

```text
relay/                          Node, run directly with no build step
  relay.ts                      entry point: HTTP server, routing, WebSocket upgrade, shutdown
  relay-lib.ts                  pure helpers with tests: isLocal, parseToRelay, fence, browserLaunchCommand
  log.ts                        timestamped log lines, shortId
  mcp/server.ts                 the MCP endpoint: one server per request, runToolCall
  mcp/tools.ts                  tool names, descriptions and Zod argument schemas
  mcp/batch.ts                  browser_batch: checks the list, runs each step through runToolCall
  ext/socket.ts                 the extension's WebSocket: hello, ping, replace, requireExtension
  ext/calls.ts                  calls waiting for a result: sendCall, timeouts, ExtensionError
  browser/launch.ts             starts the browser when a call arrives and none is connected

extension/                      Manifest V3 extension, compiled from src/ to dist/
  manifest.json                 permissions, service worker, popup
  pages/popup.html              popup markup and CSS
  pages/approve.html            javascript_tool's approval window: markup and CSS
  src/background.ts             service worker entry: wires Chrome events to connection.ts
  src/connection/connection.ts  WebSocket to the relay: connect, hello/ready, ping, backoff
  src/connection/calls.ts       runs calls one at a time within a time budget
  src/tools/tools.ts            one handler per tool, and checkToolCall before each
  src/tools/tabs/tabs.ts        the "MCP Browser" tab group, navigation, history
  src/tools/page/text.ts        get_page_text: the page's readable text
  src/tools/page/refs.ts        read_page's refs: the tree, and clicks and form_input by ref
  src/tools/page/axtree.ts      prints the accessibility tree as text (pure)
  src/tools/page/screenshot.ts  screenshots, in the frame the model clicks in
  src/tools/page/javascript.ts  javascript_tool: runs the model's code in the page
  src/tools/page/injected/      form.ts: form_input's code that runs inside the page (pure)
  src/tools/wait/autowait.ts    auto-wait: an action that changes the page waits for it
  src/tools/wait/wait-for.ts    wait_for: waits for text to appear or disappear
  src/tools/wait/world.ts       the extension's isolated world, for its own page scripts
  src/tools/wait/injected/      probe.ts: counts the page's changes and finds text (pure)
  src/tools/inspect/            read_console_messages, read_network_requests; redact.ts hides secrets
  src/tools/input/input.ts      mouse and keyboard through CDP
  src/tools/input/frame.ts      screenshot pixels to CSS pixels (pure)
  src/cdp/cdp.ts                the only caller of chrome.debugger: attach, send, detach, dialog events
  src/cdp/dialogs.ts            open dialogs per tab, raceDialog, checkNoDialog (pure)
  src/cdp/requests.ts           open requests during an action, for auto-wait (pure)
  src/cdp/network-log.ts        each tab's requests, for read_network_requests (pure)
  src/policy/policy.ts          site policy: which URLs may be used (pure)
  src/approval/window.ts        opens javascript_tool's approval window and ties the answer to the run
  src/approval/approval.ts      waiting requests, refusal messages, same-site check (pure)
  src/approval/page.ts          the approval window's page: shows the code, sends Allow or Deny
  src/popup/popup.ts, view.ts   popup logic and its text
  src/shared/                   protocol.ts (wire format), settings.ts, errors.ts, log.ts, sleep.ts

stamp.ts                        build step: records relay.ts's path for the popup
test/                           node --test unit tests for the pure modules
```

"Pure" files make no `chrome` or network calls, which is what lets `npm test` load them in Node.

## Toolchain

| Half      | How it runs                                                          | Why it works                                                                                                                                                                              |
| --------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Relay     | `node relay/relay.ts`                                                | Node 22.18+ runs TypeScript by stripping the types. `erasableSyntaxOnly` in `tsconfig.json` forbids syntax that cannot be stripped (enums, namespaces, constructor parameter properties). |
| Extension | `tsc -p extension` writes one `.js` per `.ts` into `extension/dist/` | Chrome loads the service worker as a native ES module (`"type": "module"` in the manifest). Imports end in `.js`, so the output runs with no bundler.                                     |

```text
 RELAY: no build                               EXTENSION: one compile step

 relay/**/*.ts --------------------+           extension/src/**/*.ts
 extension/src/shared/protocol.ts -+--> node        |  tsc -p extension
                                     (types         v
                                      stripped)  extension/dist/**/*.js  --->  loaded by Chrome
                                                    |  node stamp.ts
                                                    v
                                                 extension/dist/install.json  {"relay": "<abs path>"}
                                                 read by the popup's "Start the relay" box
```

Two `tsconfig.json` files exist because the halves target different worlds: the root one uses `NodeNext`, Node types and `noEmit`; `extension/tsconfig.json` uses `Bundler` resolution, DOM and `chrome` types, and emits. `devtools-protocol` is used only through `import type`, so CDP calls are fully typed while the extension ships no third-party code.

`stamp.ts` exists because an extension cannot learn its own folder on disk. The build records the absolute path of `relay/relay.ts` so the popup can show a command that works from any terminal; without it the popup falls back to `npm run relay`.

### Scripts

| Script                      | Command                                            | Purpose                                              |
| --------------------------- | -------------------------------------------------- | ---------------------------------------------------- |
| `npm run relay`             | `node relay/relay.ts`                              | Start the relay on `127.0.0.1:8787`                  |
| `npm run build`             | `tsc -p extension && node stamp.ts`                | Compile the extension and record the relay path      |
| `npm run check`             | `tsc -p extension && tsc -p .`                     | Type-check both halves                               |
| `npm test`                  | `tsc -p extension && node --test "test/*.test.ts"` | Build, then run the unit tests                       |
| `npm run format -- <files>` | `prettier --write`                                 | Format the given files (`format:check` only reports) |

## Configuration

| Where                        | Setting                                       | Default                 | Effect                                                                                           |
| ---------------------------- | --------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| Environment                  | `PORT`                                        | `8787`                  | Relay port. The host is always `127.0.0.1`.                                                      |
| Environment                  | `BROWSER_LAUNCH`                              | Chrome for the platform | Shell command run when a call arrives and no extension is connected. `off` or empty disables it. |
| Popup › Advanced             | Relay URL                                     | `http://127.0.0.1:8787` | Where the extension connects                                                                     |
| Popup › Advanced             | Open agent tabs in                            | Separate window         | Main window, separate window or incognito, for a new tab group                                   |
| Popup › Site access          | Blocked sites, allowed sites, allow `file://` | None, none, off         | The site policy; applies from the next tool call, without reconnecting                           |
| Popup › Run code on websites | Never, Ask me first, Always allow             | Ask me first            | Whether `javascript_tool` runs, and whether each run waits for the user's Allow                  |

### Extension permissions

| Permission          | Used for                                                             |
| ------------------- | -------------------------------------------------------------------- |
| `debugger`          | All page control (CDP)                                               |
| `tabs`, `tabGroups` | The "MCP Browser" tab group, tab URLs and titles                     |
| `storage`           | Settings (`storage.local`) and connection status (`storage.session`) |
| `alarms`            | Waking the service worker every 30 s to reconnect                    |

## Tools

| Tool                    | Does                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| `tabs_list`             | Lists the tabs in the group, optionally creating the group         |
| `tab_open`              | Opens a blank tab in the group                                     |
| `tab_close`             | Closes a tab in the group                                          |
| `navigate`              | Loads a URL, or goes back or forward, and waits up to 30 s         |
| `get_page_text`         | The page's readable text, 50,000 characters at a time              |
| `read_page`             | The accessibility tree as text, with a `ref_N` on each element     |
| `computer`              | Screenshot, wait, wait_for, clicks, hover, typing, keys, scrolling |
| `form_input`            | Sets a select, checkbox, radio, date, time or range field by ref   |
| `javascript_tool`       | Runs JavaScript in the page, like the DevTools console             |
| `handle_dialog`         | Answers an alert, confirm, prompt or leave-page dialog             |
| `read_network_requests` | The page's requests, or one in full with its reply, secrets hidden |
| `read_console_messages` | The page's console lines, JavaScript errors and Chrome's warnings  |
| `browser_batch`         | Runs up to 20 of the tools above in one call, in order             |

Descriptions and argument schemas: `relay/mcp/tools.ts`. Handlers: `extension/src/tools/tools.ts`. `browser_batch` is defined and run in `relay/mcp/batch.ts`.
