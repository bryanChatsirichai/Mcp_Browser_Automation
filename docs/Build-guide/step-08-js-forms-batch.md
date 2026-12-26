# Step 8: JavaScript, forms and batch

**Goal.** The model can run code in the page, set form controls that typing and clicking handle badly, and send several actions in one call. This completes the core product.

**Builds on.** Step 7.

## Files

```text
extension/src/tools/page/javascript.ts runJavaScript                            (new)
extension/src/tools/page/refs.ts    + setFormValue
extension/src/shared/protocol.ts    + JavascriptToolArgs, FormInputArgs
extension/src/tools/tools.ts        + javascript_tool, form_input
relay/mcp/tools.ts                  + javascript_tool, form_input
relay/mcp/batch.ts                  browser_batch: checks the list, runs each step (new)
relay/mcp/server.ts                 + registers browser_batch
test/batch.test.ts                                                         (new)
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

### `browser_batch`

Arguments: `actions`, 1 to 20 items of `{ name, input }`. The relay runs it; the extension never sees a batch, so it is not a `ToolName`.

**8.7 Check the whole list first.** For each item: keep the part of `name` after the last `__` (clients may send `mcp__browser__navigate`), look it up in `TOOLS`, and parse `input` with that tool's own schema. Refuse `browser_batch` (nesting), `javascript_tool`, `file_upload` (it waits for the user), and `navigate` without `tabId`. Collect every problem as `step N (name): reason`; if there is any, run nothing and return them all as one error.

The per-step parse matters: the SDK checks only the batch's own schema, and the extension trusts that arguments were checked. The exception is `tabId`, which `checkToolCall` checks itself.

**8.8 Run each step as an ordinary call.** `runBatch` calls `runToolCall` for each step, so every step gets the extension's guard, fencing, its own image part and its own 120 s limit. Before each step's content, add a `Step N: tool` text part. Stop at the first error with `Stopped at step N: M of T steps were not run.`, or `Stopped at step N, the last step.`; earlier results stay in the result, which is an error.

**8.9 Why `javascript_tool` is refused.** Clients approve tools by their outer name, so code inside a batch would skip the user's "always ask" and deny rules for `javascript_tool`.

## Interfaces

| Name            | Where                      | Takes → returns                                                  |
| --------------- | -------------------------- | ---------------------------------------------------------------- |
| `runJavaScript` | `tools/page/javascript.ts` | tab id, code → result text                                       |
| `setFormValue`  | `tools/page/refs.ts`       | tab id, ref, value → the field's value afterwards                |
| `runBatch`      | `relay/mcp/batch.ts`       | actions, a function that runs one call → the combined MCP result |

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` `javascript_tool` with `document.title` returns the title; `await fetch(location.href).then(r => r.status)` returns 200; `return 1 + 1` returns 2.
- `[browser]` `await new Promise(() => {})` returns `TIMEOUT` after 45 s, and the next call still works.
- `[browser]` `null.x` returns a short `JS_ERROR`.
- `[browser]` On `test/pages/test_form.html`: `form_input` sets a `<select>` by its visible text, a multi-select with an array, a checkbox to `true` then `false`, a radio, a date and a range.
- `[browser]` `form_input` on a text box returns `WRONG_ELEMENT` naming `type_text`; on a read-only field, `WRONG_ELEMENT`; a date of `"tomorrow"` returns `BAD_VALUE` with the format.
- `[relay]` With no browser connected, a batch with a step missing `tabId` and a `javascript_tool` step lists both problems and runs nothing; a valid batch returns `Step 1` with `NO_EXTENSION` and the stop note.
- `[browser]` On `test/pages/test_form.html`, a batch of `left_click`, `type_text`, `form_input` and `screenshot` returns four labelled results and one image; a batch whose second step uses a removed ref stops there with `STALE_REF`.

## Pitfalls

- **`javascript_tool` is the most powerful tool built so far.** It runs with the page's cookies and login, so on an allowed site it acts as the user. The site policy from step 4 is what bounds it; its description tells the model never to run code a page asks it to.
- **`form_input` has no visibility check:** fields inside a collapsed `<details>` are still set.
- **A step that leaves the page busy stops the batch.** Each action waits for the page (auto-wait), and when it gives up with a load or request still open, the later steps, planned for a finished page, are not run; see [auto-wait.md](../Status/How-it-works/auto-wait.md).
- **Other calls can run between batch steps** when the model sends calls in parallel; the description tells it not to.

## Carry forward

- Any new page function is self-contained and coerces what it returns.

## Not built yet

- **Resolving a label to its control**, so a ref on a checkbox's label text sets the checkbox; and `color` inputs.
