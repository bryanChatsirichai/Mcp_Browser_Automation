# 2. Request flow

This file follows one tool call from the model to the page and back, then covers the wire protocol, timeouts, the connection lifecycle and errors.

## One call, end to end

The call: `computer { action: "left_click", ref: "ref_6", tabId: 12 }`.

```text
 MCP client          RELAY                                 EXTENSION                                page
     |                 |                                        |                                     |
  1  |-- POST /mcp --->| route: isLocal, POST /mcp only         |                                     |
  2  |                 | handleMcp: new McpServer + transport   |                                     |
  3  |                 | SDK validates args (Zod, mcp/tools.ts) |                                     |
  4  |                 | runToolCall: id = randomUUID()         |                                     |
  5  |                 | requireExtension (may start browser)   |                                     |
  6  |                 | sendCall: pending + 180 s timer        |                                     |
  7  |                 |--- {type:"call", id, tool, args} ----->|                                     |
  8  |                 |                                        | enqueueCall: wait for earlier calls |
  9  |                 |                                        | resultOf: 120 s budget from arrival |
 10  |                 |                                        | checkToolCall: in group? URL ok?    |
 11  |                 |                                        | refPoint: ref -> element centre     |
 12  |                 |                                        | click: moved, pressed, released --->|
 13  |                 |<-- {type:"result", id, ok, data} ------|                                     |
 14  |                 | finishCallWithResult -> finishCall      |                                     |
 15  |                 | fence(JSON text), image as its own part |                                     |
 16  |<-- JSON-RPC ----| server and transport closed            |                                     |
```

| Step | What happens                                                                                                | Code                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1    | Every HTTP request passes the local-only gate; only `POST /mcp` is routed further.                          | `relay/relay.ts` `route`, `relay/relay-lib.ts` `isLocal`                 |
| 2    | A fresh MCP server and transport are built for this one request.                                            | `relay/mcp/server.ts` `handleMcp`, `buildServer`                         |
| 3    | The MCP SDK checks the arguments against the tool's Zod schema; a malformed call never reaches the browser. | `relay/mcp/tools.ts`                                                     |
| 4    | The call gets a UUID; logs show its first 8 characters, on both sides.                                      | `runToolCall`, `log.ts` `shortId`                                        |
| 5    | If no extension is connected, the relay may start the browser and wait up to 20 s for it.                   | `relay/ext/socket.ts` `requireExtension`, `relay/browser/launch.ts`      |
| 6–7  | The call is stored with its socket and a 180 s timer, then sent as JSON.                                    | `relay/ext/calls.ts` `sendCall`                                          |
| 8    | Calls run one at a time, in arrival order.                                                                  | `extension/src/connection/calls.ts` `enqueueCall`                        |
| 9    | The 120 s budget counts from arrival, so time spent queued is included.                                     | `resultOf`                                                               |
| 10   | The tab must be in the "MCP Browser" group and its current URL must pass the site policy.                   | `extension/src/tools/tools.ts` `checkToolCall`                           |
| 11   | The ref is resolved to a live element, scrolled into view and measured.                                     | `extension/src/tools/page/page.ts` `refPoint`, `withRef`                 |
| 12   | Real mouse events go through CDP; the debugger attaches on first use.                                       | `extension/src/tools/input/input.ts` `click`, `extension/src/cdp/cdp.ts` |
| 13   | The result is sent back on the socket the call came from, if it is still open.                              | `runCall`                                                                |
| 14   | The relay accepts the result only from the socket it sent the call on.                                      | `relay/ext/calls.ts` `finishCallWithResult`                              |
| 15   | Page-derived text is wrapped in an `<untrusted-browser-content>` fence; screenshots become image parts.     | `runToolCall`, `relay-lib.ts` `fence`                                    |
| 16   | The response is written; closing it closes the per-request server.                                          | `handleMcp`                                                              |

## Wire protocol

JSON text frames over one WebSocket on `/ext`. The types are in `extension/src/shared/protocol.ts`, which both halves import.

| Direction         | Message                                                                        | Meaning                                         |
| ----------------- | ------------------------------------------------------------------------------ | ----------------------------------------------- |
| extension → relay | `{type:"hello", token, browser, version}`                                      | First message; must arrive within 5 s           |
| relay → extension | `{type:"ready"}`                                                               | Hello accepted                                  |
| extension → relay | `{type:"ping"}`                                                                | Keep-alive every 20 s; only the extension pings |
| relay → extension | `{type:"pong"}`                                                                | Answer to a ping                                |
| relay → extension | `{type:"call", id, tool, args}`                                                | Run a tool                                      |
| extension → relay | `{type:"result", id, ok:true, data}` or `{…, ok:false, error:{code, message}}` | Exactly one per call id                         |

Ping and pong are JSON messages, not WebSocket control frames, because the browser's WebSocket API cannot send control frames.

**Close codes.** `1000` (`CLOSE_BY_USER`): the user pressed Disconnect, so the relay stops auto-starting the browser until the next hello. `4401` (`CLOSE_UNAUTHORIZED`): no hello in time. `4409` (`CLOSE_REPLACED`): another browser connected. The extension does not retry after 4401 or 4409.

**Validation at each end.** The relay parses every frame with a Zod schema (`parseToRelay`) and drops anything that does not match, including oversized hello fields. The extension checks frames by hand (`parseToExtension`), to stay free of runtime dependencies. Tool arguments are validated once, by the relay; the extension re-checks only what the schema cannot express, such as `duration` being required for `wait`.

**Results.** `data` is plain JSON. An `image` field (`{data, mimeType}`) is taken out by the relay and sent as an MCP image part, so base64 never reaches the text or the log.

## Timeouts

The limits are nested so the innermost one fires first and gives the most specific message.

| Limit                               | Value  | Where                                                | On expiry                                            |
| ----------------------------------- | ------ | ---------------------------------------------------- | ---------------------------------------------------- |
| Relay call timeout                  | 180 s  | `relay/ext/calls.ts` `CALL_TIMEOUT_MS`               | `TIMEOUT`: the browser did not answer                |
| Extension call budget, from arrival | 120 s  | `extension/src/connection/calls.ts` `CALL_BUDGET_MS` | `TIMEOUT` (abandoned), or `BUSY` if it never started |
| `javascript_tool`                   | 45 s   | `page.ts` `JS_TIME_LIMIT_MS`                         | `TIMEOUT`: code may still be running                 |
| Navigation load                     | 30 s   | `tabs.ts` `LOAD_TIMEOUT_MS`                          | Returns `stillLoading: true`, not an error           |
| `computer` `wait`                   | ≤ 10 s | Relay schema                                         | Rejected by the schema                               |
| Browser auto-start wait             | 20 s   | `launch.ts` `LAUNCH_WAIT_MS`                         | `NO_EXTENSION` with a hint to check the extension    |

```text
 call arrives at the extension (receivedAt)
 |
 |-------- waiting in the queue --------|--------- running ---------|
 0 s                                   60 s                        120 s        180 s
                                                                     |            |
                     extension answers TIMEOUT ("abandoned") --------+            |
                     relay would answer TIMEOUT ----------------------------------+

 Still queued at 120 s?  Answered BUSY ("not run; retry it") without starting.
```

A timeout is a `Promise.race`, not a cancellation: CDP work cannot be cancelled, so the message says the effects "may still land", and the next call can start while an abandoned one is still finishing.

## Connection lifecycle

The extension's state is stored in `chrome.storage.session` under `status`, and the popup shows it.

```text
                  Connect pressed
 disconnected  ------------------->  connecting  ---- ready ---->  connected
      ^                                  |                             |
      | Disconnect                       | no ready within 8 s,        | closed with another code,
      | (close 1000)                     | or the socket fails         | or 30 s with nothing heard
      |                                  v                             v
      +----------------------------  unreachable  <--------------------+
                                       |     ^
                                       +-----+   retry after 1 s, 2 s, 4 s … up to 30 s

 close 4401 -> unauthorized    stays down until the user presses Reconnect
 close 4409 -> replaced        stays down until the user presses Reconnect
```

### Handshake and keep-alive

```text
 extension (connection.ts)                                  relay (ext/socket.ts)
        |                                                         |
        | connect(): 8 s ready timer                              |
        |---- WebSocket upgrade, GET /ext ----------------------->| isLocal() must pass
        |                                                         | 5 s hello timer
        |---- {hello, token, browser, version} ------------------>| an older socket is closed with 4409
        |<--- {ready} --------------------------------------------| 60 s silence timer starts
        | status = connected, backoff reset                       |
        |                                                         |
        |---- {ping}  every 20 s -------------------------------->| any frame resets the silence timer
        |<--- {pong} ---------------------------------------------|
        |                                                         |
        | nothing heard for 30 s -> drop and retry                | nothing heard for 60 s -> terminate
```

### Keeping the service worker alive

Chrome stops an idle service worker after about 30 seconds and every variable is lost. Three things bring it back:

- A `chrome.alarms` alarm every 30 s calls `reconnectIfAllowed` (`background.ts`).
- A `chrome.runtime.onStartup` listener makes Chrome start the worker with the browser.
- A change to the settings in `chrome.storage.local` wakes it.

Anything that must survive a restart (settings, status, the tab group id) lives in `chrome.storage`.

### Storage is the control channel

The popup never messages the service worker. It writes `settings` to `storage.local`; `background.ts` listens to `onChanged` and reconnects only when a connection field changed (`url`, `token`, `enabled`, `connectNonce`, see `settings.ts` `connectionChanged`). `connectNonce` goes up on every button press, so Reconnect wakes the worker even when nothing else changed. Status flows the other way through `storage.session`, which the popup listens to.

### When the connection ends

- **Disconnect** closes the socket with `1000` and detaches the debugger from every tab, so the debugging bar goes away (`detachCdpFromAllTabs`).
- **A dropped socket** fails every call waiting on it at once with `NO_EXTENSION` (`failCallsOnSocket`), rather than after the 180 s timeout.
- **A replaced socket** (another browser said hello) is closed with `4409`; calls sent on it fail the same way.

## Errors

```text
 extension: throw new ToolError("STALE_REF", "ref_7 is not on the page; …")
      -> toErrorBody()            {code, message}                     shared/errors.ts
      -> {type:"result", ok:false, error}
 relay:  finishCallWithResult -> ExtensionError(code, message, fromBrowser = true)
      -> runToolCall -> {isError: true, text: "Error STALE_REF: <fenced message>"}
```

Errors from the browser are fenced, because they can quote page content. Errors the relay writes itself (`NO_EXTENSION`, `TIMEOUT`) are not. Anything thrown that is not a `ToolError` becomes code `ERROR` with its message.

| Code                                      | Raised by        | Meaning                                                                                        |
| ----------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| `NO_EXTENSION`                            | Relay            | No browser connected, or it disconnected mid-call                                              |
| `TIMEOUT`                                 | Relay, extension | The call, or `javascript_tool`'s code, ran too long                                            |
| `BUSY`                                    | Extension        | Queued past the budget; not run                                                                |
| `BLOCKED`                                 | Extension        | The site policy refused a URL                                                                  |
| `NOT_IN_GROUP`                            | Extension        | The tab is not in the agent's group                                                            |
| `BAD_ARGS`                                | Extension        | An argument the schema could not check (missing for an action, outside the frame, unknown key) |
| `UNKNOWN_TOOL`                            | Extension        | The relay knows a tool the extension does not (version mismatch)                               |
| `NAVIGATE_FAILED`                         | Extension        | The page failed to load, or there is no history entry                                          |
| `STALE_REF`, `NOT_VISIBLE`                | Extension        | The ref's element is gone, or has no box on screen                                             |
| `WRONG_ELEMENT`, `NO_OPTION`, `BAD_VALUE` | Extension        | `form_input` on the wrong field, or with a value the field refuses                             |
| `JS_ERROR`, `SCRIPT_ERROR`                | Extension        | The model's code threw, or an internal page script failed                                      |
| `CDP_ERROR`                               | Extension        | Chrome refused a debugger command, for example on the extension store                          |
| `INCOGNITO_NOT_ALLOWED`                   | Extension        | Tabs set to open in incognito, but the extension is not allowed there                          |
| `ERROR`                                   | Either           | Anything unexpected                                                                            |
