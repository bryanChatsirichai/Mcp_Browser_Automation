# javascript_tool approval: how it works

[`javascript_tool`](javascript-tool.md) runs code the agent writes inside a page, as the user, with the user's logins. A setting in the extension popup decides whether that code runs. In its default mode the user approves each run in a window that shows the site and the exact code.

Code: the setting (`javascriptMode`) in [settings.ts](../../../extension/src/shared/settings.ts) and the popup ([popup.ts](../../../extension/src/popup/popup.ts), [popup.html](../../../extension/pages/popup.html)); `checkToolCall` and `askBeforeRunning` in [tools.ts](../../../extension/src/tools/tools.ts); the window in [approval/](../../../extension/src/approval/): [window.ts](../../../extension/src/approval/window.ts) opens it, [approval.ts](../../../extension/src/approval/approval.ts) keeps the waiting requests and the refusal messages (pure), and [page.ts](../../../extension/src/approval/page.ts) with [approve.html](../../../extension/pages/approve.html) is its page. Tests: [test/approval.test.ts](../../../test/approval.test.ts), [settings.test.ts](../../../test/settings.test.ts), [popup-view.test.ts](../../../test/popup-view.test.ts). Test page: section 7 of [test_dynamic.html](../../../test/pages/test_dynamic.html).

**Status:** built, checked in Chrome on 2026-12-07 ([results](#9-checks)).

## The idea in four lines

1. **Choose:** the popup's "Run code on websites" setting is Never, Ask me first (the default) or Always allow.
2. **Ask:** with Ask me first, a window shows the site and the exact code, and nothing runs until the user presses **Allow once**.
3. **Check again:** the wait can last a minute, so after Allow the call is checked again before the code runs.
4. **Refuse clearly:** a refusal returns `JS_OFF` or `JS_DENIED` to the agent, and the code never reaches the page.

Contents:

1. [Why](#1-why)
2. [The setting](#2-the-setting)
3. [Flow of one call](#3-flow-of-one-call)
4. [The approval window](#4-the-approval-window)
5. [Checked again after Allow](#5-checked-again-after-allow)
6. [What the agent sees](#6-what-the-agent-sees)
7. [Limits](#7-limits)
8. [Design choices](#8-design-choices)
9. [Checks](#9-checks)

## 1. Why

Every other tool does what a user could do by hand. `javascript_tool` runs any code the model writes, as the user: it can read anything the user is signed in to on that site and send requests as them. Whether Claude Code asks first depends on its own permission mode; in `auto` mode a second model decides, not the user. A page that tricks the model, for example with hidden instructions in its text, could turn that into real actions or data leaving the site.

So the extension asks, and the user decides. Asking there:

- holds for every client that reaches the relay, not only Claude Code;
- follows the popup setting from the next call, without reconnecting;
- happens in a window only the user can reach.

## 2. The setting

In the popup it is the **Run code on websites** row, worded for users who may not know what JavaScript is. Its collapsed row shows the choice as "never", "asks first" or "always allowed".

| Popup choice           | Stored as | What happens                                                                                        |
| ---------------------- | --------- | --------------------------------------------------------------------------------------------------- |
| Never                  | `off`     | Refused with `JS_OFF`. No window opens.                                                             |
| Ask me first (default) | `ask`     | An approval window shows the site and the code. Nothing runs until the user presses **Allow once**. |
| Always allow           | `allow`   | Runs at once. The popup shows a warning while this is selected.                                     |

The choice names also appear in the `JS_OFF` message and the tool description, so the agent can point the user to the right option; change them together.

- **Stored** as `javascriptMode: "off" | "ask" | "allow"` in `Settings`, default `"ask"`. `loadSettings` merges the defaults, so saved settings without it get "Ask me first".
- **Read on every call** by `checkToolCall`, like the site lists. Changing it never reconnects.
- **One copy per profile.** The setting belongs to the copy of the extension that runs the agent's tabs. With Browser Bridge in two Chrome profiles, change it in the popup of the profile that holds the "MCP Browser" group.

## 3. Flow of one call

```text
relay ─► calls.ts ─► runTool
                       checkToolCall            Off → JS_OFF; also tab group, open dialog, site policy
                       "ask"? ─► askBeforeRunning
                                   approval window, wait up to 60 s
                                   Allow ─► checkToolCall again ─► same site as shown?
                                   Deny, closed, no answer ─► JS_DENIED
                       raceDialog(handler) ─► runJavaScript ─► Runtime.evaluate
```

The approval sits between `checkToolCall` and the handler. Without an Allow the handler never starts, so the code never reaches CDP; the refusal goes back to the relay as an ordinary error result. The approval also sits outside `raceDialog`, so a dialog that opens during the wait does not leave the window behind: the check after Allow reports it.

## 4. The approval window

- **Only the user can answer.** It is an extension window of its own (`chrome.windows.create` with `type: "popup"`), never a tab in the "MCP Browser" group, so the agent's tools cannot reach it.
- **It shows what will run:** a title naming the site ("Let the agent run code on example.com?"), the site, the full URL, and the code, set as text, never as HTML. A short line says the code runs as the user and to choose Deny when unsure why the agent needs it.
- **It takes focus**, unlike the agent's own windows, because the user has to see it to answer.
- **No accidental Allow.** **Deny** has focus and **Allow once** stays disabled for the first second, so a key the user was already pressing cannot approve. Enter presses Deny; Escape denies too.
- **One run per Allow.** The next run asks again.
- **Each run has its own request id**, random, given only to the window opened for it. The page fetches its request from the worker and sends the answer back (`chrome.runtime` messages); the worker hears only the approval page. Closing the window counts as an answer. After any answer the worker closes the window.

| The user                      | The agent gets                                     |
| ----------------------------- | -------------------------------------------------- |
| Presses Allow once            | The result                                         |
| Presses Deny, Enter or Escape | `JS_DENIED`: "The user pressed Deny"               |
| Closes the window             | `JS_DENIED`: "The user closed the approval window" |
| Does not answer in time       | `JS_DENIED`: "The user did not answer in time"     |

## 5. Checked again after Allow

The wait can last a minute, so after Allow `askBeforeRunning` runs `checkToolCall` again and compares the tab's site with the one the user was shown:

| Changed during the wait                                              | Result                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------- |
| The setting is now Off                                               | `JS_OFF`                                                |
| The tab was closed or left the group                                 | `NOT_IN_GROUP`                                          |
| A dialog opened on the page                                          | `DIALOG_OPEN`                                           |
| The page is now on a blocked site                                    | `BLOCKED`                                               |
| The page is on another site than the one shown: scheme, host or port | `JS_DENIED`: "The tab left the site the user was shown" |

The site is the URL's origin, which decides whose cookies and login the code runs with. Pages without one, such as `about:blank` and `file://` pages, count as the same site only at the same URL.

## 6. What the agent sees

- **`JS_OFF`:** the user set the setting to Never in the popup; to use it, they choose Ask me first or Always allow.
- **`JS_DENIED`:** says which of the refusals above happened.
- Every refusal tells the model to tell the user, not to run the same code again unless the user asks, and not to work around it with other tools.
- The tool description says the call may wait up to 60 s for the user's answer, so the model should send short, readable code that does one thing.

## 7. Limits

| Limit                  | Value                                      | Why                                                                                                                                      |
| ---------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Approval wait          | 60 s (`APPROVAL_TIME_LIMIT_MS`, window.ts) | With the 45 s JavaScript limit, one run fits in the 120 s call budget (`CALL_BUDGET_MS`, calls.ts)                                       |
| End of the call budget | The wait ends there if it comes first      | The budget counts from arrival, queue time included. Without this, an Allow after the call was abandoned would run code nobody waits for |
| Allow disabled         | 1 s (`ALLOW_DELAY_MS`, page.ts)            | A key the user was already pressing cannot approve                                                                                       |

`calls.ts` passes the budget's end to `runTool` as `deadline`. Calls run one at a time, so at most one approval window is open, and the agent's other calls queue behind it. Logs record each answer (`allow`, `deny`, `closed`, `timeout`), never the code.

## 8. Design choices

### Rules it keeps

- Nothing but the user can press Allow: not the page, not the agent's tools, not a key the user was already pressing.
- Code approved for one site never runs on another.
- The window shows exactly the code that runs, as text.

### Approaches considered

| Approach                                                    | Trade-off                                                                                                                                            | Used |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Approval window in Chrome                                   | Follows the setting on every call and stops every client; all inside this project. The user has to look at Chrome to answer.                         | Yes  |
| Question box in Claude Code (MCP elicitation)               | A prompt where the user already is, but only in clients that support it; not checked with the stateless relay; a local program can answer it itself. | No   |
| Claude Code's `anthropic/requiresUserInteraction` tool flag | One line in the relay, but Claude Code reads it once, when it connects, so it cannot follow the popup, and it would still ask under "Always allow".  | No   |

### Claude Code's own prompt

Claude Code asks, or not, according to its own permission mode, before the call reaches the relay; the extension's window asks again when the setting is "Ask me first". To be asked in Claude Code too, add `"ask": ["mcp__<server name>__javascript_tool"]` to `permissions` in the Claude Code settings, where the server name is the one given to `claude mcp add`: `mcp__browser__javascript_tool` for the command in the [README](../../../README.md). An ask rule prompts even in auto mode. `javascript_tool` is refused inside `browser_batch`, so a batched call cannot skip that rule.

### Not covered

- **Remembering an approval**, such as "allow on this site for 10 minutes", and per-site JavaScript rules.
- **Other programs on the computer, under "Always allow".** The relay does not check who calls it yet (step 12), so any local program that reaches it can run code. Under "Ask me first" the window still asks.
- **What allowed code does.** After an Allow the code can do anything the page can on that site, including requests the site policy does not check.

## 9. Checks

Unit tests in [test/approval.test.ts](../../../test/approval.test.ts): the first answer wins and a later one is ignored, a timeout answers `timeout`, each refusal's message, and the same-site check. [settings.test.ts](../../../test/settings.test.ts): the default is "ask" and changing it does not reconnect. [popup-view.test.ts](../../../test/popup-view.test.ts): the popup's summary text.

Run in Chrome on 2026-12-07 on section 7 of [test/pages/test_dynamic.html](../../../test/pages/test_dynamic.html), served from `http://localhost:8000`, through Claude Code:

| Check                                                                     | Result                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Ask me first, Allow once                                                  | ✅ The code ran and returned the title                                   |
| Ask me first, Deny                                                        | ✅ `JS_DENIED` "pressed Deny"; the page's marker text unchanged          |
| Close the window                                                          | ✅ `JS_DENIED` "closed the approval window"                              |
| Press Enter when the window opens                                         | ✅ `JS_DENIED` "pressed Deny": Enter hits Deny, which has focus          |
| No answer                                                                 | ✅ `JS_DENIED` "did not answer in time" after 60 s; the worker stayed up |
| "Leave this site in 10 s", then Allow after the page moved to `127.0.0.1` | ✅ `JS_DENIED` "The tab left the site the user was shown"                |
| "alert in 10 s", then Allow after the alert opened                        | ✅ `DIALOG_OPEN`; `handle_dialog` closed the alert                       |
| Popup set to Never while the window waited, then Allow                    | ✅ `JS_OFF`                                                              |
| Never                                                                     | ✅ `JS_OFF` at once, no window                                           |
| Always allow                                                              | ✅ The code ran at once, no window                                       |
| `javascript_tool` inside `browser_batch`                                  | ✅ Refused, nothing run                                                  |
| The marker text after the two `JS_OFF` refusals                           | ✅ Still "not changed by JavaScript"                                     |

Not checked in Chrome: Escape, and a wait cut short by the call budget after queueing.
