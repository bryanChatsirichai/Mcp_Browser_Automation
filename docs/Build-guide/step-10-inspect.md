# Step 10: Inspect: console, network, dialogs

**Goal.** The model can read a tab's console output, errors, network requests, cookies and storage, and a JavaScript dialog can never freeze the session.

**Builds on.** Step 8. Independent of step 9. Needs the CDP hooks from step 4's "Not built yet" list; add them first (10.1).

## Files

```text
extension/src/cdp/cdp.ts                  + onAttach and onEvent hooks
extension/src/tools/inspect/buffers.ts    ring buffers and their shaping (pure)     (new)
extension/src/tools/inspect/inspect.ts    event recorder, dialogs, the inspect tool (new)
extension/src/shared/protocol.ts          + InspectArgs
extension/src/tools/tools.ts              + inspect
relay/mcp/tools.ts                        + inspect
test/buffers.test.ts                                                                (new)
```

## Sub-tasks

**10.1 Hooks in `cdp.ts`.** Two listener lists, so features plug in without editing the core:

- **`onAttach(listener)`**: called with the tab id after every attach, and awaited before the attach completes.
- **`onEvent(listener)`**: one `chrome.debugger.onEvent` listener forwards every event (tab id, method, params) to each registered listener.

**10.2 Per-tab ring buffers** (`buffers.ts`, pure). Three lists per tab: console, errors, network, each capped at 500 entries (add the new one, drop the oldest when over). Delete a tab's buffers when it closes (`chrome.tabs.onRemoved`).

**10.3 Enable the domains on attach.** Register an `onAttach` listener that enables `Runtime`, `Log`, `Network` and `Page`. The attach in step 4 enables none of them, and their events are not sent until enabled.

**10.4 Record events** with one `onEvent` listener:

| CDP event                   | Goes to                                        | Keep                                                          |
| --------------------------- | ---------------------------------------------- | ------------------------------------------------------------- |
| `Runtime.consoleAPICalled`  | console; also errors when its type is `error`  | level, the arguments as text, up to 1,000 characters          |
| `Log.entryAdded`            | console; also errors when its level is `error` | level, text, URL                                              |
| `Runtime.exceptionThrown`   | errors                                         | description, URL, line                                        |
| `Network.requestWillBeSent` | network (new entry)                            | request id, method, URL (500 characters), resource type       |
| `Network.responseReceived`  | update the entry                               | status, MIME type, declared length                            |
| `Network.loadingFinished`   | update the entry                               | transferred size, else the declared length (cached responses) |
| `Network.loadingFailed`     | update the entry                               | error text                                                    |

To find the entry to update, search from the **end** for the request id: one id repeats across the hops of a redirect, and the newest hop is the one being updated.

**10.5 Dialogs.** On `Page.javascriptDialogOpening`, answer at once with `Page.handleJavaScriptDialog`: accept it, using a prompt's default text. Then add a console entry with level `dialog` and the message, so the model can see what happened. An open `alert`, `confirm` or `prompt` blocks the page and every later CDP call to it, so this cannot wait for the model.

**10.6 The `inspect` tool.** Arguments: `tabId`, `mode`, and optional filters. Returns plain data, which the relay fences as usual.

| `mode`                                 | Returns                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `console`, `errors`                    | The newest `limit` entries (default 50), the `total`, and `truncated: true` when there are more   |
| `network`                              | The same, filtered by a `url` substring, `method` and `status`                                    |
| `network` with `bodyOf` (a request id) | One response body from `Network.getResponseBody`, capped at 25,000 characters, with a base64 flag |
| `cookies`                              | `Network.getCookies` for the tab's URL, each value cut to 200 characters                          |
| `storage`                              | `localStorage` and `sessionStorage`, read by a page function, each value cut to 500 characters    |

If the tab was not attached before this call, recording only starts now; add a note: "Recording started with this call. Reload the tab to capture its page load."

**10.7 Tests** (`buffers.test.ts`): the cap, the order, the "newest N with total and truncated flag" shaping.

## Interfaces

| Name                  | Where                      | Shape                                                                  |
| --------------------- | -------------------------- | ---------------------------------------------------------------------- |
| `onAttach`, `onEvent` | `cdp/cdp.ts`               | register a listener                                                    |
| `inspect`             | `tools/inspect/inspect.ts` | tab id, arguments → plain data                                         |
| `InspectArgs`         | `shared/protocol.ts`       | `mode`, `tabId`; optional `url`, `method`, `status`, `bodyOf`, `limit` |

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` `javascript_tool` with `console.log('hi'); console.error('bad')`, then `inspect console` shows both and `inspect errors` shows the second.
- `[browser]` `javascript_tool` with `setTimeout(() => { throw new Error('boom') })`, then `inspect errors` shows an exception.
- `[browser]` Reload a page, then `inspect network` lists its requests with status and size; `status: 404` narrows it; `bodyOf` returns one body.
- `[browser]` `inspect cookies` and `inspect storage` return data for a site that has some.
- `[browser]` `javascript_tool` with `alert('x'); 'after'` returns `after` instead of hanging, and `inspect console` shows the accepted dialog.
- `[browser]` On a tab never used before, the first `inspect console` includes the "Reload the tab" note.

## Pitfalls

- **Unbounded buffers** grow until the worker is killed. Cap them.
- **Returning bodies in the list** floods the model's context. List metadata; fetch one body by id.
- **Auto-accepting answers every `confirm()` with OK**, including "Delete this?". This is a real trade-off against freezing. State it in the tool description, and consider a setting to dismiss instead.
- **`cookies` includes `httpOnly` cookies.** Together with `javascript_tool`, this gives a fooled model the user's session on any allowed site. The allowed list is the control.

## Carry forward

- Step 11 runs the `onAttach` hook for iframe sessions too. Store the session id on each network entry now (empty until then), because `Network.getResponseBody` must go to the session that saw the request.
