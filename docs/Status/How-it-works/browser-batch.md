# browser_batch: how it works

`browser_batch` runs several tool calls in one call, in order. It follows [step 8 of the build guide](../../Build-guide/step-08-js-forms-batch.md#browser_batch).

Code: `runBatch` and the tool definition in [relay/mcp/batch.ts](../../../relay/mcp/batch.ts), registered in `buildServer` in [relay/mcp/server.ts](../../../relay/mcp/server.ts). Tests: [test/batch.test.ts](../../../test/batch.test.ts).

**Status:** built, checked on 2026-12-05 against a relay with no browser and in Chrome through Claude Code ([results](#7-checks)).

## The idea in four lines

1. **Send a list:** the model sends `actions`, 1 to 20 items of `{ name, input }`.
2. **Check it all first:** the relay checks every item; if any is wrong, nothing runs and every problem is listed.
3. **Run each step as a normal call:** one at a time, through the same path as a single tool call.
4. **Stop at the first error:** the result says which step failed and how many were not run.

## 1. Example

```json
{
  "actions": [
    {
      "name": "computer",
      "input": { "action": "left_click", "tabId": 12, "ref": "ref_4" }
    },
    {
      "name": "computer",
      "input": { "action": "type_text", "tabId": 12, "text": "me@example.com" }
    },
    {
      "name": "form_input",
      "input": { "tabId": 12, "ref": "ref_7", "value": true }
    },
    {
      "name": "computer",
      "input": { "action": "screenshot", "tabId": 12, "scale": 0.5 }
    }
  ]
}
```

Result, one part per line:

```text
Step 1: computer
<untrusted-browser-content …>{ "tabId": 12 }</…>
Step 2: computer
<untrusted-browser-content …>{ "tabId": 12 }</…>
Step 3: form_input
<untrusted-browser-content …>{ "tabId": 12, "ref": "ref_7", "value": … }</…>
Step 4: computer
<untrusted-browser-content …>{ "tabId": 12, "width": …, "height": … }</…>
[image]
```

## 2. What it is for

Every tool call costs a model turn: seconds and tokens. When the model already knows the next few steps, one batch replaces several turns. The saving is in model turns; the browser actions take as long as they do alone.

Do not batch a step that depends on what an earlier step shows: the list is fixed before it runs, so a later step cannot use a value from an earlier one, such as the `tabId` that `tab_open` returns. Every input that takes a `tabId` gives it explicitly.

## 3. How it runs

### Check the whole list

For each item, in order, the relay:

1. Keeps the part of `name` after the last `__`. Clients may send prefixed names such as `mcp__browser__navigate`; no tool name contains `__`.
2. Refuses `browser_batch` (no nesting), `javascript_tool` (see [Security](#5-security)) and [`file_upload`](file-upload.md), which would hold up the later steps until the user picks a file.
3. Finds the tool in `TOOLS` and parses `input` with that tool's own schema.
4. Refuses `navigate` without `tabId`. On its own, `navigate` falls back to the group's first tab; inside a list that may be the wrong one.

Problems are collected rather than stopping at the first, so the model can fix them all at once:

```text
Batch refused; no step was run:
- step 3 (computer): tabId: Invalid input: expected number, received undefined
- step 4 (javascript_tool): cannot run inside browser_batch; call it on its own.
```

The per-step parse matters. The MCP SDK checks only the batch's own schema (a list of `{ name, input }`), and the extension trusts that arguments were checked. The exception is `tabId`: its tab and site guard, `checkToolCall`, refuses a missing or malformed one itself.

### Run the steps

`runBatch` calls `runToolCall` for each step, exactly as for a single call. So every step gets:

- the extension's guard: the tab must be in the group and the site allowed, checked again before each step, since a click can lead anywhere;
- its own 120 s limit;
- fencing of browser text, and a screenshot as a real image part.

## 4. Results and errors

| Case                                                                                               | Result                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| All steps succeed                                                                                  | `Step N: tool` before each step's own result; not an error                                                                                                   |
| A malformed item                                                                                   | One error listing every problem; nothing runs                                                                                                                |
| A step fails while running (`BLOCKED`, `STALE_REF`, `NOT_VISIBLE`, `TIMEOUT`, disconnect, …)       | Earlier results, then the failure, then `Stopped at step N: M of T steps were not run.` (`Stopped at step N, the last step.` when nothing is left); an error |
| A step leaves the page busy (auto-wait stopped with a page load or request open), and steps remain | Earlier results, that step's result with its note, then `Stopped at step N: the page was still busy, so M of T steps were not run.`; an error                |
| A step opens a dialog                                                                              | That step returns the dialog; the next step fails with `DIALOG_OPEN` unless it is `handle_dialog` ([dialogs.md](dialogs.md))                                 |
| Empty `actions`, or more than 20                                                                   | Refused by the schema before anything runs                                                                                                                   |

Steps that already ran stay done: a click is not undone.

## 5. Security

Clients such as Claude Code approve tools by their outer name. A tool inside a batch is not seen by that check, so `javascript_tool` in a batch would skip the user's "always ask" and deny rules. It is refused inside a batch and must be called on its own.

Any later tool that needs the user's approval needs the same treatment: refused inside a batch, or checked by the extension, where a batch cannot skip it.

## 6. Why the relay runs the loop

|                               | The relay runs it (built)                               | The extension runs it                                                                           |
| ----------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Each step's arguments checked | Yes, with each tool's existing schema                   | Needs new checking code                                                                         |
| Screenshots                   | Existing image path, one per step                       | The relay reads only a top-level `image`, so nested images would reach the model as base64 text |
| Time limit                    | 120 s per step                                          | 120 s for the whole batch                                                                       |
| Code changed                  | Relay only                                              | Relay and extension                                                                             |
| Cost                          | One relay-to-extension hop per step, about 1 ms locally | One hop in total                                                                                |

The extension's only gain would be one hop per step, which is small next to the model turns a batch saves.

## 7. Checks

### Run

| Date       | Check                                                                                                                                                                                           | Result                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 2026-12-05 | `npm test` ([batch.test.ts](../../../test/batch.test.ts)): order and labels, prefixed name, image kept after its step, several problems listed with nothing run, stop at the first failing step | Pass                                                           |
| 2026-12-05 | Relay with no browser: `tools/list`                                                                                                                                                             | Lists `browser_batch`                                          |
| 2026-12-05 | Relay with no browser: a step without `tabId` and a `javascript_tool` step                                                                                                                      | Both listed; nothing run                                       |
| 2026-12-05 | Relay with no browser: a valid two-step batch                                                                                                                                                   | `Step 1` with `NO_EXTENSION`, then "1 of 2 steps were not run" |
| 2026-12-05 | Relay with no browser: empty `actions`                                                                                                                                                          | Refused by the schema                                          |

### In Chrome, through Claude Code

| Date       | Check                                                                                                                                                                                                      | Result                                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 2026-12-05 | On [test_form.html](../../../test/pages/test_form.html): `left_click` the name box, `type_text`, `form_input` on a checkbox (sent as `mcp__mcp_browser_automation__form_input`), `screenshot` at scale 0.5 | Four labelled results in order and one image; the text was typed and `read_page` shows the checkbox checked   |
| 2026-12-05 | On [test_ref.html](../../../test/pages/test_ref.html): click "Remove me", click it again, `screenshot`                                                                                                     | Step 1 ran (log: "removed"); step 2 `STALE_REF`; "Stopped at step 2: 1 of 3 steps were not run."              |
| 2026-12-05 | A batch with a valid click, `javascript_tool`, `screenshot` without `tabId`, `navigate` without `tabId` and an unknown tool                                                                                | Steps 2 to 5 listed; nothing run                                                                              |
| 2026-12-05 | A click on "Far button" plus `javascript_tool`, then the same click plus `get_page_text`                                                                                                                   | The first was refused and the page log stayed empty; the second logged "far click" and returned the page text |

## 8. Limits

- **Steps wait for the page.** Each action that changes the page waits until the page has finished reacting: page loads, data requests and changes ([auto-wait](auto-wait.md)). A step that leaves the page still loading or waiting for data stops the batch, as an error does; for a slower result the description tells the model to add `computer` `wait_for`.
- **Other calls can run between steps** if the model sends calls in parallel; each step is its own call to the extension. The description tells the model not to.
- **The client's own time limit:** a batch is one call to the client. A batch of 120 s came back normally through Claude Code on 2026-12-26; longer is not tried, and some other clients end a call after 60 s. The worst case is 20 slow steps.
