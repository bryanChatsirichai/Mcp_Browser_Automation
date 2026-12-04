# javascript_tool: how it works

`javascript_tool` runs JavaScript in one of the agent's tabs and returns the result, like typing into the DevTools console. It follows [step 8 of the build guide](../Build-guide/step-08-js-forms-batch.md).

Code: `runJavaScript` in [page.ts](../../extension/src/tools/page/page.ts), the `javascript_tool` handler in [tools.ts](../../extension/src/tools/tools.ts), and the definition the model sees in [relay/mcp/tools.ts](../../relay/mcp/tools.ts).

**Status:** done, checked in Chrome on 2026-12-01 ([results](#7-browser-checks)). The safety switches in [Security](#6-security) are not built yet.

## The idea in four lines

1. **Send code:** the model sends JavaScript as text, with a `tabId`.
2. **Run it:** the extension runs the code in the page through CDP `Runtime.evaluate`.
3. **Return the result:** the value of the last expression comes back as text.
4. **Stay safe:** it is the most powerful tool here, so it needs a time limit and a way to turn it off.

Contents:

1. [Example](#1-example)
2. [What it is for](#2-what-it-is-for)
3. [How it runs](#3-how-it-runs)
4. [Time limits](#4-time-limits)
5. [Results and errors](#5-results-and-errors)
6. [Security](#6-security)
7. [Browser checks](#7-browser-checks)
8. [Background: evaluate vs callFunctionOn](#8-background-evaluate-vs-callfunctionon)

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

### How the agent picks it and writes the code

Nothing in this project writes the code or chooses the tool. Three things guide the model:

| What                                                                   | Tells the model                                                                                                                                                  |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The tool description in [relay/mcp/tools.ts](../../relay/mcp/tools.ts) | **When** to use `javascript_tool`: to pull out data or check page state, not to click or type.                                                                   |
| The model's own knowledge                                              | **How** to write the JavaScript.                                                                                                                                 |
| What it has already seen of the page                                   | **What** to target: `read_page`, `get_page_text` and screenshots show it the page's buttons, class names and text, so it can aim code at them, such as `.price`. |

If the code fails or returns the wrong thing, the error or result tells the model what went wrong, and it fixes the code and runs it again. Code written without reading the page first often guesses a selector that does not exist.

To change when or how the model uses the tool, change the tool description.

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

`returnByValue` and the `exceptionDetails` check work as in `setFormValue` in [page.ts](../../extension/src/tools/page/page.ts).

### REPL mode

REPL means Read–Eval–Print Loop: type a line, it runs, the result is printed. The DevTools console is one. `replMode: true` makes `Runtime.evaluate` act like it.

```js
let x = 1;
await fetch("/api/me");
x + 1;
```

|                              | Normal (`replMode: false`) | Console-style (`replMode: true`) |
| ---------------------------- | -------------------------- | -------------------------------- |
| `await` on the top line      | ❌ syntax error            | ✅ works                         |
| Run it again (`let x` twice) | ❌ "x already declared"    | ✅ works                         |
| Result                       | —                          | `2`                              |

The second row matters because the model often sends similar code more than once in the same tab.

### return

Models often write `return x`, which is a syntax error at the top level. When the error says "Illegal return", the code is run again inside `(async () => { ... })()` with `replMode` off.

## 4. Time limits

CDP sets no time limit by default. The limit is this project's choice.

| Limit                     | Where                                                                              | Value |
| ------------------------- | ---------------------------------------------------------------------------------- | ----- |
| `javascript_tool`         | `JS_TIME_LIMIT_MS` in [page.ts](../../extension/src/tools/page/page.ts)            | 45 s  |
| One call in the extension | `CALL_BUDGET_MS` in [connection/calls.ts](../../extension/src/connection/calls.ts) | 120 s |
| One call in the relay     | `CALL_TIMEOUT_MS` in [relay/ext/calls.ts](../../relay/ext/calls.ts)                | 180 s |

45 s stays well under the call limits, so the model gets a clear timeout message, not a general `TIMEOUT`.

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

What already limits it:

- `checkToolCall` refuses tabs outside the "MCP Browser" group.
- The tab's current URL is checked against the site policy before every call.

What does **not** limit it:

- **Where the code sends the tab.** The URL check runs before each call, so code can navigate to a blocked site (`location.href = ...`); only the _next_ call is refused. A link click with `computer` has the same gap.
- **Anything the code does on an allowed site.**

More on the second point: If a page tricks the model, for example with hidden instructions in its text, this tool turns that into real actions. [05-security.md](../Architecture/05-security.md) says the same.

Two safety switches are planned, **not built**:

| Switch         | What it does                                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Always ask     | The relay marks the tool with `_meta: { "anthropic/requiresUserInteraction": true }`, so Claude Code shows the code and asks before every run, even in auto mode. Which Claude Code versions honour this is not checked. |
| Off by default | A popup checkbox, "Allow the agent to run JavaScript". While it is off, the tool refuses with a message asking the user to turn it on.                                                                                   |

Until they exist, users can add `"ask": ["mcp__<server name>__javascript_tool"]` to `permissions` in their Claude Code settings, where the server name is the one given to `claude mcp add`: `mcp__browser__javascript_tool` for the command in the [README](../../README.md).

## 7. Browser checks

Run in Chrome on 2026-12-01 on [test/pages/test_ref.html](../../test/pages/test_ref.html), through the relay.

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

## 8. Background: evaluate vs callFunctionOn

The extension already runs JavaScript in pages, for `form_input` and clicks by ref, but with a different CDP command:

- **`Runtime.evaluate`** runs code on the whole page, as if typed into the console.
- **`Runtime.callFunctionOn`** runs a function on one specific element.

|                     | `evaluate`                     | `callFunctionOn`                                                |
| ------------------- | ------------------------------ | --------------------------------------------------------------- |
| You give            | Code as text                   | A function, an element (`objectId`) and the input (`arguments`) |
| `this`              | Nothing useful                 | The element                                                     |
| Who writes the code | The model (`javascript_tool`)  | Us (`form_input`, clicks by ref)                                |
| Risk                | High: anything the page can do | Low: only what our function does                                |

```ts
// evaluate: run this code
Runtime.evaluate({ expression: "document.title" }); // → "My page"

// callFunctionOn: run this function on this element
Runtime.callFunctionOn({
  objectId, // which element
  functionDeclaration: "function (v) { this.checked = v; }", // what to do
  arguments: [{ value: true }], // the input
}); // → that checkbox is ticked
```

**`this` comes from `objectId`.** Our code never sets `this`. Chrome runs the function with `this` set to the element `objectId` names, like JavaScript's `check.call(box)`. Same element, two names: `objectId` outside the page, `this` inside the function. In this project, `withRef` in [page.ts](../../extension/src/tools/page/page.ts) turns a ref from `read_page` into an `objectId`, checks the element is still on the page, and releases the handle afterwards.

**Input goes in `arguments`, not the code.** With `evaluate`, a value has to be pasted into the code text, and a value such as `'); doSomethingBad(); ('` can break out and run as code. `callFunctionOn` keeps the two apart, so our own functions always take values through `arguments`.
