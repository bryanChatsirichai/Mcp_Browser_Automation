# read_page: how refs work

`read_page` lists the elements of a page, each with a ref such as `ref_4`. Other tools take that ref to act on the element: `computer` (clicks, hover, scroll) and `form_input`; `file_upload` will later.

## The idea in four lines

1. **Make refs:** `read_page` asks Chrome for the accessibility tree, prints it as lines, and gives each printed element a ref.
2. **Remember them:** each tab has a notebook mapping `ref_N` ↔ Chrome's element id, tagged with the page it belongs to.
3. **Use them:** a tool given a ref looks up the element, checks it is still on the same page, then acts on it.
4. **When it fails:** a ref that no longer works returns `STALE_REF`, and the fix is always the same: call `read_page` again.

Code: `extension/src/tools/page/page.ts` (`readPage`, `withRef`, `refPoint`, `setFormValue`) and `extension/src/tools/page/axtree.ts` (`printTree`).

Contents:

1. [Example](#1-example)
2. [The ids and the notebook](#2-the-ids-and-the-notebook)
3. [The whole flow](#3-the-whole-flow)
4. [Making refs: inside read_page](#4-making-refs-inside-read_page)
5. [Using a ref: the checks](#5-using-a-ref-the-checks)
6. [form_input](#6-form_input)
7. [When the page changes](#7-when-the-page-changes)
8. [Still to check in the browser](#8-still-to-check-in-the-browser)

## 1. Example

The page:

```html
<nav><a href="/">Home</a></nav>
<form>
  <label>Email <input type="email" required /></label>
  <button>Sign in</button>
</form>
```

What `read_page` returns:

```text
navigation [ref_1]
 link "Home" [ref_2] href="https://example.com/"
form [ref_3]
 textbox "Email" [ref_4] required
 button "Sign in" [ref_5]
Viewport: 1280x720
```

(Illustrative: the label may also get a line of its own, which shifts the numbers.)

To click "Sign in", the model calls `computer` with `action: "left_click", ref: "ref_5"`.

## 2. The ids and the notebook

### The ids

| Id                 | Names                       | Given by | Changes when                                                            |
| ------------------ | --------------------------- | -------- | ----------------------------------------------------------------------- |
| `tabId`            | A browser tab               | Chrome   | Never, while the tab is open                                            |
| `loaderId`         | The page loaded in the tab  | Chrome   | The tab loads a new page (navigation or reload)                         |
| `backendDOMNodeId` | One element on the page     | Chrome   | Never; the element is removed or the page changes, and it stops working |
| `ref_N`            | Same element, for the model | Our code | Never: a ref always means the same element                              |

### The notebook

Each tab has one notebook (`TabRefs`), kept in `refsByTab[tabId]`, for the page the tab shows now:

```js
refsByTab[12] = {
  loaderId: "A", // which page this notebook belongs to
  backendNodeIdByRef: { ref_5: 42 }, // ref -> element   (used by tools that take a ref)
  refByBackendNodeId: { 42: "ref_5" }, // element -> ref   (used by read_page to reuse refs)
};
```

Rules:

- **One notebook per tab, for the current page only.** When the tab loads a new page, the next `read_page` replaces the notebook. Old pages' refs can never work again, so they are not kept.
- **Memory only.** It lives in the extension's service worker. If Chrome stops the worker, the notebooks are lost and every ref returns `STALE_REF`.
- **The ref counter (`nextRefNumber`) is shared by all tabs and never restarts.** So an old ref can never match an element on another page.

## 3. The whole flow

Tab 12 shows page A (button "Sign in" is element 42), then goes to page B (button "Logout" is element 77). Time runs down.

```text
 Model              Extension                 Notebook (tab 12)         Chrome
   │                    │                            │                     │
   │ ════ 1. read_page(tab 12) ════                  │                     │
   │ read_page(12)      │                            │                     │
   │───────────────────▶│ which page?                │                     │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀──────────────────────────────────────── page A  │
   │                    │ saved page?                │                     │
   │                    │───────────────────────────▶│                     │
   │                    │◀────────────────── (none)  │                     │
   │                    │ new notebook for page A    │                     │
   │                    │───────────────────────────▶│                     │
   │                    │ get elements (AX tree)     │                     │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀────────────────────────────── ..., element 42   │
   │                    │ save ref_5 ↔ 42            │                     │
   │                    │───────────────────────────▶│                     │
   │◀───────────────────│                            │                     │
   │ button "Sign in" [ref_5]                        │                     │
   │                    │                            │                     │
   │ ════ 2. click ref_5 ════                        │                     │
   │ left_click(ref_5)  │                            │                     │
   │───────────────────▶│ ref_5 = ?                  │                     │
   │                    │───────────────────────────▶│                     │
   │                    │◀───────── 42, page A       │                     │
   │                    │ which page now?            │                     │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀──────────────────────────────────────── page A  │
   │                    │ A = A ✔  element 42 still exists and on page?    │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀──────────────────────────────────────── yes ✔   │
   │                    │ scroll into view, click its centre               │
   │                    │─────────────────────────────────────────────────▶│
   │◀────── done ───────│                            │                     │
   │                    │                            │                     │
   │ ════ the tab goes to page B ════                │                     │
   │                    │                            │                     │
   │ ════ 3. click old ref_5 ════                    │                     │
   │ left_click(ref_5)  │                            │                     │
   │───────────────────▶│ ref_5 = ?                  │                     │
   │                    │───────────────────────────▶│                     │
   │                    │◀───────── 42, page A       │                     │
   │                    │ which page now?            │                     │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀──────────────────────────────────────── page B  │
   │                    │ A ≠ B ✖                    │                     │
   │◀──── STALE_REF ────│                            │                     │
   │                    │                            │                     │
   │ ════ 4. read_page(tab 12) again ════            │                     │
   │ read_page(12)      │                            │                     │
   │───────────────────▶│ which page?                │                     │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀──────────────────────────────────────── page B  │
   │                    │ saved page?                │                     │
   │                    │───────────────────────────▶│                     │
   │                    │◀────────────────── page A  │                     │
   │                    │ A ≠ B → replace with a new notebook for page B   │
   │                    │───────────────────────────▶│                     │
   │                    │ get elements (AX tree)     │                     │
   │                    │─────────────────────────────────────────────────▶│
   │                    │◀────────────────────────────────── element 77    │
   │                    │ save ref_6 ↔ 77            │                     │
   │                    │───────────────────────────▶│                     │
   │◀───────────────────│                            │                     │
   │ button "Logout" [ref_6]                         │                     │
```

What to notice:

- **Call 1** makes refs ([section 4](#4-making-refs-inside-read_page)).
- **Calls 2 and 3** use a ref ([section 5](#5-using-a-ref-the-checks)). Call 3 fails because the page changed.
- **Call 4** gives `ref_6`, not `ref_1`: the counter never restarts.
- The "which page?" check compares `loaderId`s. It catches a new page, but not an element removed by a single-page app; the "still exists and on page?" check catches that.

## 4. Making refs: inside read_page

Three steps: get the tree from Chrome, print it, give refs to what was printed.

### Step 1: Chrome sends the accessibility tree

`readPage` calls the CDP method `Accessibility.getFullAXTree`.

The **accessibility (AX) tree** is the page described by meaning, the way a screen reader sees it. Chrome has already worked out each element's role and name (from labels, `aria-label`, `<title>`), so it is shorter and more useful than the DOM:

|                              | DOM tree           | AX tree                                                                        |
| ---------------------------- | ------------------ | ------------------------------------------------------------------------------ |
| Describes an element by      | Tag and attributes | **Role** (what it is) and **name** (what it is called)                         |
| Wrapper `<div>`s, `<script>` | Included           | Wrappers become `generic` nodes, which `printTree` skips; scripts are left out |
| Used by                      | JavaScript, CSS    | Screen readers, automation                                                     |

CDP returns `{ nodes: AXNode[] }`: one **flat list**, linked into a tree by `parentId` and `childIds`. One node:

```js
{
  nodeId: "7",                                       // id in the AX tree
  ignored: false,
  role: { type: "role", value: "button" },
  name: { type: "computedString", value: "Sign in" },
  parentId: "5",                                     // node above
  childIds: ["8"],                                   // nodes directly inside
  backendDOMNodeId: 42                               // the real element in the page
}
```

| Field                   | Meaning                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `nodeId`                | Id in the AX tree. Used only to walk the tree; can change between calls.                          |
| `ignored`               | `true` for nodes that add no meaning, like `<html>`. Their children still count.                  |
| `role`, `name`, `value` | What it is, what it is called, its current value (inputs). Objects; the code reads only `.value`. |
| `properties`            | States: `checked`, `required`, `disabled`, `expanded`, `url`...                                   |
| `backendDOMNodeId`      | Id of the real element. Fixed for the element's whole life. Used to act on it.                    |

Rule of thumb: **walk the tree with `nodeId`, act on the element with `backendDOMNodeId`.**

### Step 2: printTree turns it into lines

`printTree` starts at the root (the node with no `parentId`) and follows `childIds` down. For each node:

1. **Skip wrappers:** `generic`, `none`, `presentation`, `paragraph`, `RootWebArea`, `InlineTextBox`, `LineBreak`, layout-table nodes and any `ignored` node. Not printed, and their children are not indented further.
2. **Print text** as `text "..."`, unless it only repeats the name of the element above it (such as a button's label).
3. **Print an element** if it has a name, is interactive (button, link, textbox, checkbox...) or groups others (form, list, table, dialog, navigation...). Format: `role "name" [ref] states`.
4. **Stop** below `depth` levels (default 15). Skipped wrappers don't count as a level.

Options:

- `filter: "interactive"`: only interactive elements, no indentation.
- `refId`: start from that element instead of the root.
- `maxChars` (default 50,000): longer output is cut at a line boundary, with a note.

### Step 3: each printed element gets a ref

For a printed element with `backendDOMNodeId` 42:

- 42 already has a ref in `refByBackendNodeId` → **reuse it**, so the same element keeps the same ref across calls.
- Otherwise → **give it the next number** and record it in both lookups.
- No `backendDOMNodeId` → printed without a ref.

Refs are keyed by `backendDOMNodeId`, not `nodeId`, because only the backend id stays fixed and the `DOM.*` CDP methods accept it.

## 5. Using a ref: the checks

Every tool that takes a ref runs checks in order. The first failure stops the call.

| #   | Check                                                         | Fails when                                     | Error         | Run by     |
| --- | ------------------------------------------------------------- | ---------------------------------------------- | ------------- | ---------- |
| 1   | Ref is in `backendNodeIdByRef`                                | Never given, or notebook lost (worker restart) | `STALE_REF`   | `withRef`  |
| 2   | `Page.getFrameTree`: same `loaderId` as when the ref was made | The page navigated or reloaded                 | `STALE_REF`   | `withRef`  |
| 3   | `DOM.resolveNode(backendNodeId)`                              | Element removed and freed from memory          | `STALE_REF`   | `withRef`  |
| 4   | `this.isConnected` on the element                             | Element removed but still in memory            | `STALE_REF`   | `withRef`  |
| 5   | `DOM.scrollIntoViewIfNeeded`, then `DOM.getContentQuads`      | No box on screen (hidden, closed menu)         | `NOT_VISIBLE` | `refPoint` |
| 6   | Click, hover or scroll at the centre of the box               |                                                |               | `computer` |

- **Who runs what:** `computer` actions use `refPoint` (checks 1 to 6). `form_input` uses `withRef` (checks 1 to 4) and then sets the value, so its field does not need to be visible.
- **Why this order:** cheapest first, and each needs the one before: check 4 runs on the handle check 3 returns, and there is no point measuring a stale element.
- **Why both 3 and 4:** a removed element can stay in memory while the site's JavaScript still holds it. `resolveNode` answers "does it still exist?", `isConnected` answers "is it still on the page?".

## 6. form_input

Example: the page has `combobox "Country" [ref_3]`, a `<select>` whose `<option value="jp">` reads "Japan". The model sends `form_input { tabId: 12, ref: "ref_3", value: "Japan" }`.

```text
Model
  │  form_input { tabId: 12, ref: "ref_3", value: "Japan" }
  ▼
Relay                relay/mcp/tools.ts       zod checks the types of tabId, ref and value
  │  over the WebSocket to the extension
  ▼
runTool              tools/tools.ts           finds handlers.form_input
checkToolCall        tools/tools.ts           tab in the group? URL not blocked?
handlers.form_input  tools/tools.ts           unpacks { tabId, ref, value }
  ▼
setFormValue         tools/page/page.ts
  ▼
withRef              tools/page/page.ts       checks 1 to 4 (section 5)
  ├─ refsByTab[12].backendNodeIdByRef["ref_3"]   → 42
  ├─ Page.getFrameTree                           same loaderId?
  ├─ DOM.resolveNode(42)                         → objectId, a handle on the live <select>
  └─ this.isConnected                            still on the page?
  ▼
Runtime.callFunctionOn(objectId, SET_FORM_VALUE, ["Japan"])
  │  runs inside the page with `this` = the <select>:
  │   - a select, checkbox, radio, date, time or range input?   else WRONG_ELEMENT
  │   - disabled or read-only?                                  then WRONG_ELEMENT
  │   - an enabled option whose value, then text, is "Japan"?   else NO_OPTION, listing the options
  │   - select it, fire input and change
  │   - return { value: "jp" }
  ▼
Runtime.releaseObject(objectId)               always, in withRef's finally (even if the fill fails)
  ▼
Model gets { tabId: 12, ref: "ref_3", value: "jp" }
```

Errors: `STALE_REF` from `withRef` (call `read_page` again); `WRONG_ELEMENT`, `NO_OPTION` or `BAD_VALUE` from `SET_FORM_VALUE`.

How each field type is set:

| Field                                          | `value`                                                   | How it is set                                                                                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<select>`                                     | Option value or visible text; an array for a multi-select | `option.selected`, then `input` and `change`                                                                                                                   |
| Checkbox                                       | `true` or `false`                                         | `el.click()` if it differs, which fires click, input and change                                                                                                |
| Radio                                          | `true` only                                               | `el.click()`; `false` is refused with `BAD_VALUE`                                                                                                              |
| Date, time, datetime-local, month, week, range | The value as text, such as `"2026-11-30"`                 | The native `HTMLInputElement.prototype` value setter, then `input` and `change`. A value the browser empties or rounds is undone and refused with `BAD_VALUE`. |
| Anything else (text box, button)               |                                                           | `WRONG_ELEMENT`: use `computer` `left_click` with the ref, then `type_text`                                                                                    |

## 7. When the page changes

| Change                                                   | `loaderId` | Effect on refs                                                                                                                                 |
| -------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation or reload                                     | Changes    | All old refs fail at check 2. The next `read_page` starts a new notebook.                                                                      |
| Single-page app update                                   | Same       | Notebook kept. Elements still on the page keep their refs; removed ones fail at check 3 or 4; new ones get the next numbers after `read_page`. |
| Scroll, element below the fold                           | Same       | Already listed (`getFullAXTree` returns the whole page). Acting on its ref scrolls to it first.                                                |
| Infinite scroll adds elements                            | Same       | They appear after `read_page`, with the next numbers wherever they sit. Old elements keep their refs.                                          |
| Virtual list removes elements (feeds, chats, big tables) | Same       | Their refs fail with `STALE_REF`.                                                                                                              |

Example, infinite scroll:

```text
1st read_page                  2nd read_page (after scroll)
post "A" [ref_1]               post "A" [ref_1]     <- same
post "B" [ref_2]               post "B" [ref_2]     <- same
button "Load more" [ref_3]     post "C" [ref_4]     <- new
                               post "D" [ref_5]     <- new
                               button "Load more" [ref_3]
```

## 8. Still to check in the browser

- **Password fields:** what value the AX tree gives them. `printTree` prints `value=` for every node, so check this, or skip password values, before real use.
- That `DOM.resolveNode` succeeds on a removed element still in memory. If it fails instead, check 4 is redundant but harmless.
- That `getFullAXTree` works without calling `Accessibility.enable` first.
- That off-screen elements are in the tree and not `ignored`, including under `content-visibility: auto`.
- The real roles Chrome gives `<html>`, `<body>` and `<label>` (a label may show as `LabelText`).
- Not covered: elements inside iframes.
