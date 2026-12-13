# Step 10: Inspect: console, network, dialogs

**Goal.** The model can read a tab's network requests and console (messages, JavaScript errors and Chrome's warnings) with `read_network_requests` and `read_console_messages`, and a JavaScript dialog can never freeze the session.

**Builds on.** Step 8, and auto-wait's network events: `Network.enable` at attach and the `chrome.debugger.onEvent` listener in `cdp.ts`. Independent of step 9.

**Built:** all of it, checked in Chrome on 2026-12-12. Dialogs (10.5) are described in [dialogs.md](../Status/How-it-works/dialogs.md), the two tools in [inspect.md](../Status/How-it-works/inspect.md).

**Known issue:** `handle_dialog` times out after 120 s without answering the dialog. The cause is not confirmed; the lead is that auto-wait sends `Page.getFrameTree` before the handler answers, while the page is paused. Until it is fixed, close the tab with `tab_close`, which works while a dialog is open.

**Design:** [inspect.md](../Status/How-it-works/inspect.md): the tools' arguments, sizes, limits and safety.

## Files

```text
extension/src/cdp/network-log.ts          request list per tab (pure)                       (new)
extension/src/cdp/cdp.ts                  + pass network notes and console events on
extension/src/cdp/dialogs.ts              open dialogs, raceDialog, checkNoDialog (pure)    (built)
extension/src/tools/inspect/inspect.ts    the two tools                                     (new)
extension/src/tools/inspect/messages.ts   console events to lines, filters (pure)           (new)
extension/src/tools/inspect/redact.ts     hides secrets (pure)                              (new)
extension/src/shared/protocol.ts          + two tool names and their argument types
extension/src/tools/tools.ts              + two handlers
relay/mcp/tools.ts                        + two definitions
test/network-log.test.ts, test/redact.test.ts                                               (new)
test/server.ts, test/pages/test_network.html   + a failing request and console cases
```

## Sub-tasks

**10.1 Request list and secret hiding** (pure files). `network-log.ts`: one list per tab, the newest 500 requests. Each entry has the tool's own number (`#1`, `#2`, …, per tab) and Chrome's request id, which only the extension uses. Keep method, URL, type, status, failure reason, size, start and end time, and headers. A redirect sends its start again with the same Chrome id: update that entry. List shaping: the filters, successful images, fonts, style sheets, scripts and media hidden unless `all`, the newest `limit`, one line per request.

`redact.ts`: the three layers in [inspect.md](../Status/How-it-works/inspect.md#hiding-secrets): names, values and login requests, applied to headers, URL parameters, what the page sent, replies and console messages. Hide in the whole body first, then cut it to size.

**10.2 Feed the list** (`cdp.ts`). In the existing listener, pass `Network.requestWillBeSent`, `responseReceived`, `loadingFinished`, `loadingFailed` and `requestServedFromCache` to `network-log.ts`, next to the calls to `requests.ts`. Drop a tab's list on detach. Nothing new is turned on at attach.

**10.3 `read_network_requests`** (`inspect.ts`). Without `requestId`: the list. With it: the entry's details, the reply from `Network.getResponseBody` (base64 replies show their size only) and what the page sent from `Network.getRequestPostData`, cut to the sizes in the design. A reply over 10,000 characters returns `nextOffset`. When there is no reply, say why, from the entry when it can (still loading, failed, over 5 MB), else "no longer kept by Chrome".

**10.4 `read_console_messages`** (`inspect.ts`). Start collecting for the tab, send `Runtime.enable` and `Log.enable`, then `Runtime.disable` and `Log.disable` in a `finally`, and stop collecting. The listener in `cdp.ts` passes `Runtime.consoleAPICalled`, `Runtime.exceptionThrown` and `Log.entryAdded` to the collection in progress. Each message: its level, its text (strings as they are, objects by their description), the first stack frame, and `(Chrome)` before `Log` entries. Then the filters, the newest `limit`, 1,000 characters each.

**10.5 Dialogs (built).** An open `alert`, `confirm`, `prompt` or leave-page dialog pauses the page, and the action that opened it never returns. The model decides each one, as in Playwright MCP: `runTool` races every tool with a `tabId` against `Page.javascriptDialogOpening` and returns `{ tabId, dialog, note }` if a dialog opens first; `checkToolCall` refuses other tools on that tab with `DIALOG_OPEN`; and the `handle_dialog` tool answers through `Page.handleJavaScriptDialog`. `type_text` and `press_key` drop their remaining keys once a dialog has opened. Details and browser checks: [dialogs.md](../Status/How-it-works/dialogs.md).

**10.6 Wire up.** Add both names to `ToolName`, their argument types to `protocol.ts`, a handler each to `tools.ts` and a definition each to `relay/mcp/tools.ts`. They only read, so they stay off auto-wait's `WAITS_AFTER` list, and `browser_batch` runs them like any step.

**10.7 Tests.** `network-log.test.ts`: the cap, a redirect, each filter, hidden static requests and their count, the newest-`limit` shaping. `redact.test.ts`: each layer, the whole-word short names, a path part matched as a whole, hiding before cutting.

## Interfaces

| Name                      | Where                      | Shape                                                                               |
| ------------------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| `read_network_requests`   | `tools/inspect/inspect.ts` | `tabId`; optional `urlPattern`, `onlyFailed`, `all`, `limit`, `requestId`, `offset` |
| `read_console_messages`   | `tools/inspect/inspect.ts` | `tabId`; optional `onlyErrors`, `pattern`, `limit`                                  |
| record and list functions | `cdp/network-log.ts`       | Chrome's network notes in; list lines and one entry's details out                   |

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` The checks in each section of [inspect.md](../Status/How-it-works/inspect.md) pass.
- `[browser]` Dialogs: on `test_dynamic.html`, an alert, a confirm and a prompt each return the dialog at once, other tools return `DIALOG_OPEN`, and `handle_dialog` answers them ([dialogs.md](../Status/How-it-works/dialogs.md#5-checks)). The last part fails at present: see Known issue.

## Pitfalls

- **`Runtime` left on** makes the tab detectable for the rest of the session. Turn it off in a `finally`.
- **Events after the command reply:** Chrome may deliver the stored messages after `Runtime.enable` returns. Collect until `Runtime.disable` has returned (in Chrome, every stored message arrived).
- **Unbounded lists** grow until the worker is killed. Cap them.
- **Replies in the list** flood the model's context. List one line per request; fetch one reply by number.
- **Patterns as regular expressions** can hang the worker on a bad pattern. Match plain text.
- **Hiding secrets after cutting** can leave half a password in view. Hide fields in the whole body first, then cut it to size.

## Carry forward

- Step 11 adds iframe sessions: store the session id on each request entry, because `Network.getResponseBody` must go to the session that saw the request, and read the console of each session.
