# javascript_tool: how it works

`javascript_tool` runs JavaScript in one of the agent's tabs and returns the result, like typing into the DevTools console. It follows [step 8 of the build guide](../../Build-guide/step-08-js-forms-batch.md).

Code: `runJavaScript` in [javascript.ts](../../../extension/src/tools/page/javascript.ts), the `javascript_tool` handler in [tools.ts](../../../extension/src/tools/tools.ts), and the definition the model sees in [relay/mcp/tools.ts](../../../relay/mcp/tools.ts). Whether the code may run at all, and the window where the user allows it: [javascript-approval.md](javascript-approval.md).

**Status:** built, checked in Chrome on 2026-12-01 ([results](#7-browser-checks)).

## The idea in four lines

1. **Send code:** the model sends JavaScript as text, with a `tabId`.
2. **Run it:** the extension runs the code in the page through CDP `Runtime.evaluate`.
3. **Return the result:** the value of the last expression comes back as text.
4. **Stay safe:** it is the most powerful tool here, so it has a time limit, and a setting that turns it off or asks the user before each run.

## 1. Example

The model sends:

```json
{
  "action": "javascript_exec",
  "text": "document.querySelectorAll('a').length",
  "tabId": 123
}
```

and gets back `{ "tabId": 123, "result": "42" }`. `result` is always text.

| Input    | Meaning                                                                                     |
| -------- | ------------------------------------------------------------------------------------------- |
| `action` | Always `"javascript_exec"`; there is only one action.                                       |
| `text`   | The JavaScript code to run. The input names follow Claude in Chrome's schema for this tool. |
| `tabId`  | The tab to run it in, from `tabs_list`.                                                     |

| Code in `text`                                               | Returns                         |
| ------------------------------------------------------------ | ------------------------------- |
| `document.title`                                             | The page title                  |
| `[...document.querySelectorAll('tr')].map(r => r.innerText)` | Every table row as an array     |
| `await fetch(location.href).then(r => r.status)`             | `200`                           |
| `return 1 + 1`                                               | `2`                             |
| `null.x`                                                     | `JS_ERROR` with a short message |

## 2. What it is for

The fallback when the other tools are not enough:

- **Pulling out data:** a whole table as JSON in one call, instead of parsing `read_page`.
- **Checking state:** `localStorage`, a framework's store, whether something finished loading.
- **Odd widgets:** controls that clicks, keys and `form_input` cannot drive.
- **Calling the site's API:** `fetch()` runs with the page's own cookies and login.

Prefer the other tools when they work: they act like a real user, so the page sees the events a user would send.

The tool description in [relay/mcp/tools.ts](../../../relay/mcp/tools.ts) is what tells the model when to use it; change that to change how it is used.

## 3. How it runs

```text
model text ──► relay ──► extension ──► CDP Runtime.evaluate ──► page
                                            │
model ◄── relay ◄── extension ◄── result ───┘
```

`Runtime.evaluate` is sent with:

| Option                | Why                                                                   |
| --------------------- | --------------------------------------------------------------------- |
| `expression`          | The model's code.                                                     |
| `replMode: true`      | Acts like the console (below).                                        |
| `awaitPromise: true`  | Waits for a promise and returns its value, not the promise.           |
| `returnByValue: true` | Returns the value as JSON, not a handle to an object in the page.     |
| `userGesture: true`   | Lets code do things that need a user action, such as opening a popup. |

**REPL mode** is how the DevTools console runs code: `await` works on the top line, the value of the last expression is returned, and `let x` can be declared again, which matters because the model often sends similar code twice in one tab.

**`return`.** Models often write `return x`, which is a syntax error at the top level. When the error says "Illegal return", the code is run again inside `(async () => { ... })()` with `replMode` off.

## 4. Time limits

A run ends after 45 s (`JS_TIME_LIMIT_MS`), well under the 120 s of one call, so the model gets a clear message.

A script can get stuck in two ways, and each needs a different fix, so both are used:

| Stuck script    | Example                       | What stops it                                                                                                 | In Chrome                                                                  |
| --------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Busy loop       | `while (true) {}`             | CDP's `timeout` option on `Runtime.evaluate`. A timer alone would only stop waiting and leave the tab frozen. | `TIMEOUT` at 45 s; the next call answered at once, so the loop was stopped |
| Waiting forever | `await new Promise(() => {})` | A timer in the extension (`Promise.race`)                                                                     | `TIMEOUT` at 45 s                                                          |

CDP marks `timeout` as experimental. It worked in the Chrome used for the checks; Chrome 125, the oldest supported version, is not checked.

The timeout message says the script may still be running, and that long jobs should start without `await` and report progress in a `window` variable for later calls to read.

## 5. Results and errors

| Result                                     | Shown as                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| A string                                   | The string itself                                                                                                         |
| `undefined`, `NaN`, `Infinity`             | `undefined`, `NaN`, `Infinity`                                                                                            |
| Anything else that JSON can hold           | JSON, such as `["Hover me","Far button"]`                                                                                 |
| Over 25,000 characters                     | The first 25,000, then `[TRUNCATED: N more characters. To read on, run the code again with .slice(25000) on the result.]` |
| An exception                               | `JS_ERROR`: the message and at most two stack frames                                                                      |
| A thrown non-Error, such as `throw "oops"` | `JS_ERROR: oops`                                                                                                          |
| A DOM element, `Map`, `Set`                | `{}`. The tool description tells the model to return plain data instead, such as `el.innerText` or `[...map]`.            |
| An object that refers to itself            | `CDP_ERROR`: "Object reference chain is too long"                                                                         |

There is no `offset` input, unlike `get_page_text`: the model writes the code, so it reads the rest with `.slice()`.

**Why a DOM element is `{}`, not an error:** with `returnByValue`, Chrome sends an element as `{ type: "object", value: {} }` with no `subtype`, so it cannot be told apart from an empty object. Telling them apart would need a second CDP call on every run, so the tool description explains `{}` instead.

## 6. Security

Every other tool does what a user could do by hand. This one runs any code the model writes, **as the user**, on any site the policy allows. It can read anything the user is signed in to and send requests as them.

**The main control is the popup setting "Run code on websites":** Never, Ask me first (the default) or Always allow; see [javascript-approval.md](javascript-approval.md).

### What else limits it

- `checkToolCall` refuses tabs outside the "MCP Browser" group.
- The tab's current URL is checked against the site policy before every call, and again after an Allow.
- It is refused inside `browser_batch`: Claude Code approves tools by their outer name, so a batched call would skip a Claude Code ask rule for this tool ([javascript-approval.md](javascript-approval.md#claude-codes-own-prompt)).

### What does not limit it

- **Where the code sends the tab.** The URL check runs before each call, so code can navigate to a blocked site (`location.href = ...`); only the _next_ call is refused. A link click with `computer` has the same gap.
- **What allowed code does.** After an Allow, or under "Always allow", the code can do anything the page can on that site. If a page tricks the model, for example with hidden instructions in its text, this tool turns that into real actions.
- **Other programs on the computer, under "Always allow".** The relay does not check who calls it yet (step 12), so any local program that reaches it can run code. Under "Ask me first" the window still asks.

## 7. Browser checks

Run in Chrome on 2026-12-01 on [test/pages/test_ref.html](../../../test/pages/test_ref.html), through the relay.

| Check                                                | Result                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `document.title`                                     | ✅ `ref test page`                                                                           |
| `await fetch(location.href).then(r => r.status)`     | ✅ `200`                                                                                     |
| `return 1 + 1`                                       | ✅ `2`                                                                                       |
| `let x = 1; x + 1`, then `let x = 5; x * 2`          | ✅ `2`, then `10`                                                                            |
| `null.x`                                             | ✅ `JS_ERROR`: "TypeError: Cannot read properties of null (reading 'x')" and one stack frame |
| `"a".repeat(30000)`                                  | ✅ 25,000 characters plus the cut note                                                       |
| `await new Promise(() => {})`                        | ✅ `TIMEOUT` after 45 s                                                                      |
| `while (true) {}`                                    | ✅ `TIMEOUT` after 45 s; the next call answered at once                                      |
| An object that refers to itself                      | ✅ `CDP_ERROR`                                                                               |
| A tab outside the group                              | ✅ `NOT_IN_GROUP`                                                                            |
| `throw "plain string"`                               | ✅ `JS_ERROR: plain string`                                                                  |
| A DOM element, `new Map(...)`                        | ✅ `{}`, as the description says; `[...map]` returns `[["a",1]]`                             |
| A tab sent to `metadata.google.internal` by the code | ✅ The next call returns `BLOCKED`                                                           |

The JavaScript setting and the approval window have their own checks: [javascript-approval.md](javascript-approval.md#9-checks).

## 8. Why the other tools use `callFunctionOn`

The extension's own page code, such as `form_input`'s, runs through `Runtime.callFunctionOn` instead. It calls a fixed function on one element and takes its input as separate `arguments`. With `evaluate`, a value would have to be pasted into the code, where a value such as `'); doSomethingBad(); ('` could break out and run.
