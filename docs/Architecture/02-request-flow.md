# 2. Request flow

One tool call from the model to the page and back, then the wire protocol, timeouts, the connection and errors.

## One call, end to end

The call: `computer { action: "left_click", ref: "ref_6", tabId: 12 }`.

```text
 CLIENT          RELAY                                EXTENSION                              PAGE
   |               |                                     |                                     |
   |-- POST /mcp ->| route: local caller?                |                                     |
   |               | handleMcp: check the arguments      |                                     |
   |               | requireExtension: connected?        |                                     |
   |               |-- call {id, tool, args} ----------->|                                     |
   |               |                                     | enqueueCall: wait for its turn      |
   |               |                                     | checkToolCall: tab and site allowed?|
   |               |                                     | refPoint: find it, scroll to it --->|
   |               |                                     | click: move, press, release ------->|
   |               |                                     | auto-wait: page done reacting? <--->|
   |               |<-- result {id, ok, data} -----------|                                     |
   |               | fence: label the text as untrusted  |                                     |
   |<-- response --|                                     |                                     |
```

- **Ids.** Each call gets a UUID. Both logs show its first 8 characters, so the two can be matched.
- **No browser connected?** The relay may start it and wait up to 20 s ([03-relay.md](03-relay.md#starting-the-browser)).
- **A dialog opens?** The call returns the dialog at once, and the model answers it with `handle_dialog`.
- **Who may answer.** The extension replies on the socket the call came from, and the relay accepts a result only from the socket it sent the call to.

## Wire protocol

JSON text frames on one WebSocket, `/ext`. The types are in `extension/src/shared/protocol.ts`, which both halves import.

| From      | Message                                                                        | Meaning                       |
| --------- | ------------------------------------------------------------------------------ | ----------------------------- |
| Extension | `{type:"hello", token, browser, version}`                                      | First message, due within 5 s |
| Relay     | `{type:"ready"}`                                                               | Hello accepted                |
| Extension | `{type:"ping"}`                                                                | Keep-alive, every 20 s        |
| Relay     | `{type:"pong"}`                                                                | Answer to a ping              |
| Relay     | `{type:"call", id, tool, args}`                                                | Run a tool                    |
| Extension | `{type:"result", id, ok:true, data}` or `{…, ok:false, error:{code, message}}` | One per call                  |

Ping and pong are ordinary messages because a browser cannot send WebSocket control frames.

| Close code | Meaning                     | What follows                                                    |
| ---------- | --------------------------- | --------------------------------------------------------------- |
| `1000`     | The user pressed Disconnect | The relay does not start the browser again until the next hello |
| `4401`     | No hello in time            | The extension does not retry                                    |
| `4409`     | Another browser connected   | The extension does not retry                                    |

**Checking.** The relay checks every frame against a Zod schema, the extension by hand, and both ignore what does not match. Tool arguments are checked by the relay. The extension checks again only `tabId` and what the schema cannot express, such as `wait` needing `duration`.

**Two special fields in `data`.** The relay sends `image` as an MCP image part, so base64 never reaches the text or the log. It moves `pageBusy` (a page load or data request was still open when the wait ended) to the result's `_meta`, where `browser_batch` reads it.

## Timeouts

The inner limits are shorter, so the one with the most specific message fires first.

| Limit                                     | Value              | When it runs out                                                                  |
| ----------------------------------------- | ------------------ | --------------------------------------------------------------------------------- |
| Relay, one call                           | 180 s              | `TIMEOUT`                                                                         |
| Extension, one call, counted from arrival | 120 s              | `TIMEOUT`, or `BUSY` if it was still queued and never ran                         |
| `type_text`, `press_key`                  | 1 s before that    | `TIMEOUT`, saying how far it got                                                  |
| `javascript_tool`, the user's approval    | 60 s               | `JS_DENIED`                                                                       |
| `javascript_tool`, the code               | 45 s               | `TIMEOUT`; the code may still be running                                          |
| `file_upload`, one wait for the user      | 45 s               | `status: "waiting"`; the file window stays open                                   |
| `check_downloads`, `save_page_as_pdf`     | 45 s               | The state so far; the download goes on                                            |
| `navigate`, the page load                 | 30 s               | `stillLoading: true`, not an error; a batch stops there if the call had a `tabId` |
| `wait_for`                                | 10 s, at most 30 s | `WAIT_TIMEOUT`                                                                    |
| `screenshot`, `zoom`                      | 10 s               | `TIMEOUT`                                                                         |
| Auto-wait after an action                 | 10 s               | The result with a note                                                            |

A timeout does not cancel the work, because CDP commands cannot be cancelled. The effects may still land while the next call runs, and the message says so. Typing and key presses are the exception: they stop themselves, or the keys left over would go into the field the next call focuses.

## The connection

The extension keeps its state in `chrome.storage.session`, and the popup shows it.

```text
                Connect                ready
 disconnected ----------> connecting ----------> connected
                              |                   |     ^
                              | no ready in 8 s,  |     |
                              | or socket fails   |     | ready, on a retry
                              |                   |     |
                              |      socket lost, |     |
                              |   or relay silent v     |
                              +----------------> unreachable
                                                 retries after 1 s, 2 s, 4 s ... 30 s

 From any state:   Disconnect  -> disconnected
                   close 4401  -> unauthorized  \  stays so until the user
                   close 4409  -> replaced      /  presses Reconnect
```

```text
 EXTENSION                                       RELAY
     |-- WebSocket upgrade, GET /ext ------------->| local caller? else refused
     |-- hello ----------------------------------->| an older socket is closed with 4409
     |<- ready ------------------------------------|
     |                                             |
     |-- ping, every 20 s ------------------------>|
     |<- pong -------------------------------------|
     |                                             |
     | at a ping, nothing heard for over 30 s:     | nothing heard for 60 s:
     | drop the socket and retry                   | drop the socket
```

**The service worker sleeps.** Chrome stops an idle worker after about 30 s and its variables are lost. An alarm every 30 s, the browser's start and a change of the settings each wake it, and it reconnects. What must survive is in `chrome.storage`.

**The popup talks through storage.** It writes the settings, and the worker reacts when a connection setting changed (`url`, `token`, `enabled` or `connectNonce`). `connectNonce` goes up on every button press, so Reconnect works even when nothing else changed.

**When a socket closes**, every call waiting on it fails at once with `NO_EXTENSION`. On Disconnect the extension also detaches from every tab, so the debugging bar goes away, and forgets its list of downloads.

## Errors

The extension throws `ToolError(code, message)`, and the model receives `Error CODE: message`. A message from the browser is fenced, because it can quote page content; the relay's own are not.

| Code                                      | Meaning                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| `NO_EXTENSION`                            | Relay: no browser connected, or it left during the call                   |
| `TIMEOUT`                                 | Either half: the call, a script, typing or a screenshot took too long     |
| `BUSY`                                    | Still queued when its time ran out; not run                               |
| `BLOCKED`                                 | The site policy refused a URL                                             |
| `NOT_IN_GROUP`                            | The tab is not in the agent's group                                       |
| `BAD_ARGS`                                | An argument the relay's schema could not check                            |
| `UNKNOWN_TOOL`                            | The relay is newer than the extension                                     |
| `NAVIGATE_FAILED`                         | The page did not load, or there is no page to go back or forward to       |
| `STALE_REF`, `NOT_VISIBLE`                | The ref's element is gone, or not shown                                   |
| `DIALOG_OPEN`                             | A dialog has paused the tab; answer it with `handle_dialog`               |
| `WAIT_TIMEOUT`                            | The `wait_for` text did not appear, or disappear, in time                 |
| `WRONG_ELEMENT`, `NO_OPTION`, `BAD_VALUE` | `form_input`: the wrong kind of field, or a value it does not take        |
| `NO_FILE_WINDOW`, `PAGE_CHANGED`          | `file_upload`: no usable file window, or the page moved on meanwhile      |
| `JS_OFF`, `JS_DENIED`                     | `javascript_tool` is set to Never, or the user did not allow this run     |
| `JS_ERROR`, `SCRIPT_ERROR`                | The model's code threw, or one of the extension's own page scripts failed |
| `CDP_ERROR`                               | Chrome refused a debugger command, for example on the extension store     |
| `INCOGNITO_NOT_ALLOWED`                   | Tabs are set to open in incognito, but the extension is not allowed there |
| `ERROR`                                   | Anything unexpected                                                       |
