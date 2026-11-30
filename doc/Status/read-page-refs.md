# read_page: how refs work

`read_page` lists the elements of a page, each with a ref such as `ref_4`. Other tools take that ref to act on the element: `computer` clicks, hover and scroll now, and later `form_input` and `file_upload`.

This page follows one call from start to finish, then explains what happens when the page changes.

Code: `extension/src/tools/page/page.ts` (`readPage`, `refPoint`) and `extension/src/tools/page/axtree.ts` (`printTree`).

Contents:

1. [What the model sees](#1-what-the-model-sees): the three ids, the notebook, the whole flow
2. [Step 1: Chrome sends the accessibility tree](#2-step-1-chrome-sends-the-accessibility-tree)
3. [Step 2: printTree turns it into lines](#3-step-2-printtree-turns-it-into-lines)
4. [Step 3: each printed element gets a ref](#4-step-3-each-printed-element-gets-a-ref)
5. [Step 4: the model uses a ref](#5-step-4-the-model-uses-a-ref)
6. [When the page changes](#6-when-the-page-changes)
7. [Still to check in the browser](#7-still-to-check-in-the-browser)

## 1. What the model sees

The page:

```html
<nav><a href="/">Home</a></nav>
<form>
  <label>Email <input type="email" required></label>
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

The model then calls `computer` with `action: "left_click", ref: "ref_5"` to click "Sign in".

### The three ids

| Id | Names | Given by | Changes when |
|---|---|---|---|
| `tabId` | A browser tab | Chrome | Never, while the tab is open |
| `loaderId` | The page loaded in the tab | Chrome | The tab loads a new page (navigation or reload) |
| `backendDOMNodeId` | One element on the page | Chrome | The element is removed, or the page changes |
| `ref_N` | Same element, for the model | Our code | Never: a ref always means the same element |

### The notebook

Each tab has one notebook (`TabRefs`), kept in `refsByTab[tabId]`. It is for the page the tab shows now:

```js
refsByTab[12] = {
  loaderId: "A",                         // which page this notebook belongs to
  backendNodeIdByRef: { ref_5: 42 },     // ref -> element   (used to click)
  refByBackendNodeId: { 42: "ref_5" },   // element -> ref   (used by read_page to reuse refs)
}
```

It lives only in memory in the extension's service worker. When the tab loads a new page, the next `read_page` replaces it: the old page's elements are gone, so its refs can never work again.

### The whole flow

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

- In call 4 the new ref is `ref_6`, not `ref_1`: the counter never restarts, so an old ref can never match an element on the new page.
- The page check ("which page?") compares `loaderId`s. It catches a new page, but not an element removed by a single-page app; the "still exists and on page?" check in the click catches that (see [Step 4](#5-step-4-the-model-uses-a-ref)).
- Steps 1 to 4 below explain each part of this flow in detail.

## 2. Step 1: Chrome sends the accessibility tree

`readPage` calls the Chrome DevTools Protocol (CDP) method `Accessibility.getFullAXTree`.

The **accessibility (AX) tree** is the page described by meaning, the way a screen reader sees it. It differs from the DOM tree (the page as built):

| | DOM tree | AX tree |
|---|---|---|
| Describes an element by | Tag and attributes | **Role** (what it is) and **name** (what it is called) |
| Wrapper `<div>`s, `<script>` | Included | Marked `ignored` |
| Used by | JavaScript, CSS | Screen readers, automation |

Chrome has already worked out the roles and names (from labels, `aria-label`, `<title>`), so the AX tree is short and meaningful. That is why `read_page` uses it.

CDP returns `{ nodes: AXNode[] }`: one **flat list**, not a nested tree. One node looks like this:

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

The fields that matter:

| Field | Meaning |
|---|---|
| `nodeId` | Id in the AX tree. Used only to walk the tree; can change between calls. |
| `ignored` | `true` for nodes that add no meaning, like `<html>`. Their children still count. |
| `role` | What the node is: `button`, `link`, `textbox`, `generic`... |
| `name` | The label a user would hear: `"Sign in"`. |
| `value` | Current value, for inputs. |
| `properties` | States: `checked`, `required`, `disabled`, `expanded`, `url`... |
| `parentId`, `childIds` | Link the flat list into a tree. |
| `backendDOMNodeId` | Id of the real element. Stays the same for the element's whole life. Used to act on it. |

Rule of thumb: **walk the tree with `nodeId`, act on the element with `backendDOMNodeId`.**

`role`, `name` and `value` are objects; the code reads only their `.value`.

## 3. Step 2: printTree turns it into lines

`printTree` starts at the root (the node with no `parentId`) and follows `childIds` down. For each node:

1. **Skip wrappers.** `generic`, `none`, `presentation`, `paragraph`, `RootWebArea`, layout-table nodes and any `ignored` node are not printed, and their children are not indented further.
2. **Print text** as `text "..."`, unless it only repeats the name of the element above it (a button's label, for example).
3. **Print an element** if it has a name, is interactive (button, link, textbox, checkbox...) or groups others (form, list, table, dialog, navigation...). Format: `role "name" [ref] states`.
4. **Stop** below `depth` levels (default 15). Skipped wrappers don't count as a level.

Options:

- `filter: "interactive"` prints only interactive elements, with no indentation.
- `refId` starts from that element instead of the root.
- Output longer than `maxChars` (default 50,000) is cut at a line, with a note.

## 4. Step 3: each printed element gets a ref

Chrome does not make refs; our code does. It keeps two lookups per tab, one for each direction:

```js
backendNodeIdByRef = { ref_5: 42 }     // model gives a ref   -> which element
refByBackendNodeId = { 42: "ref_5" }   // Chrome gives a node -> its existing ref
```

When printing an element with `backendDOMNodeId` 42:

- 42 already has a ref → reuse it. The same element keeps the same ref across calls.
- Otherwise → give it the next number, `ref_N`.

Elements without a `backendDOMNodeId` are printed without a ref.

The counter (`nextRefNumber`) is shared by all tabs and never restarts, so an old ref can never point at an element on another page.

Refs are keyed by `backendDOMNodeId`, not `nodeId`, because only the backend id stays fixed and is what the `DOM.*` CDP methods accept.

## 5. Step 4: the model uses a ref

`refPoint` runs these checks in order. The first one that fails stops the call:

| # | Check | Fails when | Error |
|---|---|---|---|
| 1 | Find the ref in `backendNodeIdByRef` | Never given, or lost (see below) | `STALE_REF` |
| 2 | `Page.getFrameTree`: same `loaderId` as when the ref was made? | The page navigated or reloaded | `STALE_REF` |
| 3 | `DOM.resolveNode(backendNodeId)` | The element was removed and freed from memory | `STALE_REF` |
| 4 | `this.isConnected` on the element | The element was removed but is still in memory | `STALE_REF` |
| 5 | `DOM.scrollIntoViewIfNeeded`, then `DOM.getContentQuads` | It has no box on screen (hidden, closed menu) | `NOT_VISIBLE` |
| 6 | Click, hover or scroll at the centre of the box | | |

Cheap checks run first, and each one needs the previous one to pass: step 4 runs on the handle step 3 returns, and there is no point measuring an element that is already stale.

Why both 3 and 4: a removed element can stay in the tab's memory while the site's JavaScript still holds it. `resolveNode` answers "does it still exist?", `isConnected` answers "is it still on the page?".

**`STALE_REF` always has the same fix: call `read_page` again.** That also covers a service worker restart: Chrome can stop the extension's worker, which clears the lookups.

## 6. When the page changes

**Navigation or reload.** The `loaderId` changes. The next `read_page` clears both lookups and gives fresh refs; old refs fail at check 2.

**Single-page apps.** The page changes without loading a new document, so the `loaderId` stays the same and the lookups are kept:

| Element | Its ref |
|---|---|
| Still on the page | Same ref |
| Added by the app | Next number, after calling `read_page` again |
| Removed by the app | Fails at check 3 or 4 with `STALE_REF` |

**Scrolling.** `getFullAXTree` returns the whole page, not only the visible part:

| Case | What happens |
|---|---|
| Element below the fold | Already listed. Acting on its ref scrolls to it first. |
| Scrolling adds elements (infinite scroll) | They appear after calling `read_page` again. Old elements keep their refs; new ones get the next numbers, wherever they sit on the page. |
| Scrolling removes elements (virtual lists: feeds, chats, big tables) | Their refs fail with `STALE_REF`. |

Example, infinite scroll:

```text
1st read_page                  2nd read_page (after scroll)
post "A" [ref_1]               post "A" [ref_1]     <- same
post "B" [ref_2]               post "B" [ref_2]     <- same
button "Load more" [ref_3]     post "C" [ref_4]     <- new
                               post "D" [ref_5]     <- new
                               button "Load more" [ref_3]
```

## 7. Still to check in the browser

- What value the AX tree gives for password fields. `printTree` prints `value=` for every node today, so this must be checked, or password values skipped, before real use.
- That `DOM.resolveNode` succeeds on a removed element still in memory. If it fails instead, check 4 is redundant but harmless.
- That `getFullAXTree` works without calling `Accessibility.enable` first.
- That off-screen elements are in the tree and not `ignored`, including under `content-visibility: auto`.
- The real roles Chrome gives `<html>`, `<body>` and `<label>` (a label may show as `LabelText`).
- Not covered: elements inside iframes.
