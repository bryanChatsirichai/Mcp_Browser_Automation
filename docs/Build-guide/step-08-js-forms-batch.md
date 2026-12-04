# Step 8: JavaScript and forms

**Goal.** The model can run code in the page and set form controls that typing and clicking handle badly. This completes the core product.

**Builds on.** Step 7.

## Files

```text
extension/src/tools/page/page.ts    + runJavaScript, setFormValue
extension/src/shared/protocol.ts    + JavascriptToolArgs, FormInputArgs
extension/src/tools/tools.ts        + javascript_tool, form_input
relay/mcp/tools.ts                  + javascript_tool, form_input
```

## Sub-tasks

### `javascript_tool`

Arguments: `action` (always `"javascript_exec"`), `text` (the code) and `tabId`. Returns `{ tabId, result }`.

**8.1 Evaluate like the DevTools console.** `Runtime.evaluate` with `replMode`, `awaitPromise`, `returnByValue` and `userGesture` on. REPL mode makes top-level `await` work and returns the last expression's value.

**8.2 Accept `return` too.** Models often write `return x`, a syntax error at the top level. If the error text contains "Illegal return", run the code again inside an async arrow function called at once, with REPL mode off.

**8.3 Time limit: 45 s.** Pass CDP's own `timeout`, which stops a busy loop such as `while (true) {}`, and race the call against a 45 s timer, which covers a promise that never settles. Clear the timer once the race is decided, and attach an empty `.catch` to the abandoned call. The message says the code "may still be running in the page", and suggests starting long jobs without `await` and polling a window variable.

**8.4 Shape the output.** A string comes back as itself; other values as JSON; `undefined` and unserialisable values as their description. Cut at 25,000 characters with a note telling the model to run the code again with `.slice(25000)` to read on. On an exception, throw `JS_ERROR` with the message and at most two stack lines. Values JSON cannot hold (DOM elements, `Map`, `Set`) come back as `{}`; the tool description tells the model to return plain data instead.

### `form_input`

Arguments: `tabId`, `ref`, and `value` (string, number, boolean, or an array of strings). Returns `{ tabId, ref, value }`, where `value` is the field's value afterwards.

**8.5 One page function, run on the element.** `setFormValue` resolves the ref with `withRef` (step 7) and runs a self-contained function with `Runtime.callFunctionOn`, with `this` bound to the element. Only the function's source text crosses into the page, so it cannot use imports or outer variables. It returns `{ value }` or `{ error, message }`; coerce the returned fields to strings, since the page can tamper with them.

**8.6 Classify, then set.**

```text
 kind                    how it is set                                           refused with
 ----------------------  ------------------------------------------------------  ---------------------------------
 not a select, checkbox, radio, date, time, datetime-local, month, week or range  WRONG_ELEMENT, naming
                                                                                  computer type_text or left_click
 disabled or read-only                                                            WRONG_ELEMENT
 checkbox, radio         value must be a boolean; a radio cannot be set false;   BAD_VALUE
                         if the state differs, el.click(), which fires click,
                         input and change as a user's click does
                         still unchanged after the click (a handler cancelled)   WRONG_ELEMENT
 select                  each wanted value matches an enabled option by value,   NO_OPTION, listing the options
                         else by visible text; arrays only for a multi-select    BAD_VALUE (array on single-choice)
 date, time,             set through the HTMLInputElement prototype's value      BAD_VALUE, naming the format
 datetime-local, month,  setter; if the browser emptied or changed it (compare   (YYYY-MM-DD, HH:MM, …) and
 week, range             ranges as numbers), restore the old value               rolling the value back
```

Then fire bubbling `input` and `change` events, and return the value (the selected values for a multi-select).

The prototype setter matters: frameworks such as React wrap the element's own `value` setter to track changes, so assigning `.value` directly is ignored by the framework.

**Text boxes are not this tool's job.** Typing with `computer` `type_text` sends the key events that autocomplete, input masks and live validation need.

## Interfaces

| Name            | Where                | Takes → returns                                   |
| --------------- | -------------------- | ------------------------------------------------- |
| `runJavaScript` | `tools/page/page.ts` | tab id, code → result text                        |
| `setFormValue`  | `tools/page/page.ts` | tab id, ref, value → the field's value afterwards |

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` `javascript_tool` with `document.title` returns the title; `await fetch(location.href).then(r => r.status)` returns 200; `return 1 + 1` returns 2.
- `[browser]` `await new Promise(() => {})` returns `TIMEOUT` after 45 s, and the next call still works.
- `[browser]` `null.x` returns a short `JS_ERROR`.
- `[browser]` On `test/pages/test_form.html`: `form_input` sets a `<select>` by its visible text, a multi-select with an array, a checkbox to `true` then `false`, a radio, a date and a range.
- `[browser]` `form_input` on a text box returns `WRONG_ELEMENT` naming `type_text`; on a read-only field, `WRONG_ELEMENT`; a date of `"tomorrow"` returns `BAD_VALUE` with the format.

## Pitfalls

- **`javascript_tool` is the most powerful tool built so far.** It runs with the page's cookies and login, so on an allowed site it acts as the user. The site policy from step 4 is what bounds it; its description tells the model never to run code a page asks it to.
- **`form_input` has no visibility check:** fields inside a collapsed `<details>` are still set.

## Carry forward

- Any new page function is self-contained and coerces what it returns.

## Not built yet

- **`browser_batch`:** several actions in one call, `actions: [{ name, input }]`. Run each item through the same `runTool` path as single calls (so `checkToolCall` checks every item), label each output with the tool name, refuse nesting, and stop at the first error saying how many items were not run. Normalise names by keeping the part after the last `__`, since clients may send prefixed names such as `mcp__browser__navigate`. Inside a batch, `navigate` needs an explicit `tabId`.
- **Resolving a label to its control**, so a ref on a checkbox's label text sets the checkbox; and `color` inputs.
- **Settle after setting a field** (see step 6).
- **Safety switches for `javascript_tool`:** off by default, or a confirmation before each run.
