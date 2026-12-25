# Dialogs: how handle_dialog works

A page can open a native dialog: `alert`, `confirm`, `prompt`, or the leave-page (`beforeunload`) dialog. It pauses the page's JavaScript until someone answers, and every CDP call that needs the page waits with it. Without handling, the tool that opened the dialog hung until its 120 s limit and every later tool on that tab hung too.

Code: [extension/src/cdp/dialogs.ts](../../../extension/src/cdp/dialogs.ts) (pure, tested in [test/dialogs.test.ts](../../../test/dialogs.test.ts)), the event listener and `Page.enable` in [cdp.ts](../../../extension/src/cdp/cdp.ts), the race, the refusal and the `handle_dialog` handler in [tools.ts](../../../extension/src/tools/tools.ts), and the definition in [relay/mcp/tools.ts](../../../relay/mcp/tools.ts). Test page: [test_dynamic.html](../../../test/pages/test_dynamic.html).

**Status:** built, checked in Chrome on 2026-12-05 ([results](#5-checks)). This covers step 10.5 of the build guide; the rest of step 10, the inspect tools, is in [inspect.md](inspect.md).

## The idea in four lines

1. **Notice:** the extension enables page events when it attaches, so Chrome reports `Page.javascriptDialogOpening` with the type and message.
2. **Don't wait:** every tool with a `tabId` is raced against a dialog opening; if one opens first, the tool returns the dialog instead of hanging.
3. **Guard:** while a dialog is open, other tools on that tab fail at once with `DIALOG_OPEN`; `handle_dialog` and `tab_close` still work.
4. **The model decides:** `handle_dialog { tabId, accept, promptText? }` presses OK or Cancel through `Page.handleJavaScriptDialog`.

The model decides every dialog, as in Playwright MCP and, by default, Chrome DevTools MCP. Answering automatically would press OK on a confirm such as "Delete this?" that nobody chose.

## 1. Example

```text
computer left_click "confirm now"
  → { tabId: 12, dialog: { type: "confirm", message: "Delete this?" },
      note: "The page is paused on this dialog. Answer it with handle_dialog; …" }

computer screenshot
  → Error DIALOG_OPEN: A confirm dialog ("Delete this?") is open on tab 12, …

handle_dialog { tabId: 12, accept: false }
  → { tabId: 12, accepted: false, dialog: { type: "confirm", message: "Delete this?" } }
```

The two can share one batch when the model knows a dialog will open: `[left_click, handle_dialog]`.

| `type`         | `accept: true` | `accept: false`               | `promptText`                                            |
| -------------- | -------------- | ----------------------------- | ------------------------------------------------------- |
| `alert`        | OK             | closes it too                 | —                                                       |
| `confirm`      | OK             | Cancel                        | —                                                       |
| `prompt`       | OK             | Cancel (the page gets `null`) | the text the page receives; without it, `defaultPrompt` |
| `beforeunload` | Leave          | Stay                          | —                                                       |

## 2. How it runs

- **Events.** `attachCdpNow` sends `Page.enable`; one `chrome.debugger.onEvent` listener passes `Page.javascriptDialogOpening` and `Page.javascriptDialogClosed` to `dialogs.ts`. A detach clears the tab's record, since its events stop.
- **The race.** `runTool` calls `raceDialog(tabId, run)`, which sets its waiter before the tool starts, so no dialog is missed. The click that opened the dialog is abandoned, not stopped: once the dialog is answered it finishes in the background, and its result is dropped.
- **Leftover keys.** `type_text` and `press_key` check `dialogSince` before each key. Typing "ab!cd" where "!" opens an alert leaves "ab!": the rest is dropped instead of landing after the model has moved on.
- **The guard.** `checkToolCall` runs `checkNoDialog` for every tool except `handle_dialog` and `tab_close`.
- **Answering.** `handle_dialog` sends `Page.handleJavaScriptDialog` even with no record, so a dialog is still answerable after the service worker restarts; with no dialog, Chrome refuses and it fails as `CDP_ERROR`. It is raced too, so a dialog that opens straight after is returned at once. Auto-wait does not wait for the page before the answer, because a paused page does not reply.

## 3. Security

The message is set by the page, so it is untrusted text. It travels inside the normal result or `DIALOG_OPEN` error, which the relay fences like any browser output. The tool description tells the model to read the message and accept only what the user's task calls for.

## 4. Other things that look like pop-ups

| Kind                                                                     | Handled by                                                                                                                   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| In-page modal (an HTML `<dialog>` or overlay)                            | `read_page` and clicks; while a modal `<dialog>` is open, `read_page` lists only its controls                                |
| New tab from `target="_blank"` or `window.open`                          | Chrome adds it to the "MCP Browser" group; the click result lists it in `newTabs` (auto-wait)                                |
| Pop-up window (`window.open` with a size), such as "Sign in with Google" | Outside the group, so the agent cannot use it; the click result's `note` names its site and says to ask the user (auto-wait) |
| File picker                                                              | Not handled; `file_upload` (step 9)                                                                                          |
| HTTP login box, browser permission prompts                               | Not handled                                                                                                                  |

## 5. Checks

All on [test_dynamic.html](../../../test/pages/test_dynamic.html), in Chrome through Claude Code, 2026-12-05.

| Check                                                            | Result                                                                                                                        |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Click "alert now"                                                | Returned at once with `dialog: { type: "alert", message: "Saved!" }`; before this change it hung 120 s and returned `TIMEOUT` |
| `screenshot` with the alert open                                 | `DIALOG_OPEN` at once, with the message                                                                                       |
| `handle_dialog` accept, then `get_page_text`                     | The page logged "alert closed": the abandoned click finished and the page answers again                                       |
| One batch: confirm → Cancel, confirm → OK, prompt → "Batch user" | Log: `confirm: false`, `confirm: true`, `prompt: Batch user`                                                                  |
| Prompt → Cancel                                                  | `defaultPrompt: "default"` in the result; log `prompt: null`                                                                  |
| "alert in 1 s", then `wait 2`, then `get_page_text`              | The `wait` returned early with the dialog; `get_page_text` failed with `DIALOG_OPEN`                                          |
| Type "ab!cd" where "!" opens an alert, answer it, read the box   | Value "ab!"                                                                                                                   |
| `handle_dialog` with no dialog open                              | `CDP_ERROR`: "No dialog is showing"                                                                                           |

The dialog types, the late alert and the no-dialog check were run again on 2026-12-18 in headless Chrome 159, with four more: OK on a prompt with no `promptText` sends the text the page had filled in, a second dialog that opens on the answer is returned at once, a request the page sends on OK is waited for, and Leave on a `beforeunload` dialog moves the tab on. All pass.

Not run: a dialog open before the extension attached to its tab (whether `Page.enable` reports it is not checked).

## 6. Limits

- **A click is not stopped mid-way.** A dialog opened by `mousedown` leaves the release to be sent once the dialog is answered, which can still fire the page's `click`. Only multi-key input drops what is left.
- **A record is lost if the service worker restarts** while a dialog is open. Unless Chrome reports the dialog again when the tab is re-attached (not checked), tools on that tab hang until their limit. `handle_dialog` sends its answer even with no record.
