# read_page: how refs work

`read_page` lists the elements of a page, each with a ref such as `ref_4`; [`find`](find.md) gives the same refs, for only what matches a few words. Other tools take that ref to act on the element: `computer` (clicks, hover, scroll, `scroll_to`), `form_input` and `file_upload`.

Code: [refs.ts](../../../extension/src/tools/page/refs.ts) (`openTree`, `readPage`, `withRef`, `refPoint`, `scrollToRef`, `setFormValue`) and [axtree.ts](../../../extension/src/tools/page/axtree.ts) (`listEntries`, `printTree`), with [iframes.ts](../../../extension/src/tools/page/iframes.ts) for what is in iframes. Tests: `axtree`, `form`, `iframes`, `refs`, `scroll-to`.

**Status:** built, checked in Chrome on 2026-11-30 and 2026-12-01, and inside iframes on 2026-12-27.

## The idea in four lines

1. **Make refs:** `read_page` asks Chrome for the accessibility tree, prints it as lines, and gives each printed element a ref.
2. **Remember them:** each tab has a notebook mapping `ref_N` ↔ Chrome's element id, tagged with the page it belongs to.
3. **Use them:** a tool given a ref looks up the element, checks it is still on the same page, then acts on it.
4. **When it fails:** a ref that no longer works returns `STALE_REF`, and the fix is always the same: call `read_page` or `find` again.

## 1. Example

```html
<nav><a href="/">Home</a></nav>
<form>
  <label>Email <input type="email" required /></label>
  <button>Sign in</button>
</form>
```

```text
navigation [ref_1]
 link "Home" [ref_2] href="https://example.com/"
form [ref_3]
 textbox "Email" [ref_4] required
 button "Sign in" [ref_5]
Viewport: 1280x720
```

(Illustrative: the label may get a line of its own.) To click "Sign in", the model calls `computer` with `action: "left_click", ref: "ref_5"`.

## 2. The ids and the notebook

| Id                 | Names                           | Given by | Lasts                                                 |
| ------------------ | ------------------------------- | -------- | ----------------------------------------------------- |
| `tabId`            | A browser tab                   | Chrome   | While the tab is open                                 |
| `loaderId`         | The page loaded in the tab      | Chrome   | Until the tab loads a new page (navigation or reload) |
| `backendDOMNodeId` | One element on the page         | Chrome   | The element's whole life                              |
| `ref_N`            | The same element, for the model | Our code | As long as the element, or until the worker restarts  |

```js
refsByTab[12] = {
  loaderId: "A", // which page this notebook belongs to
  // ref -> element, and the document it is in: the page or an iframe
  targetByRef: { ref_5: { backendNodeId: 42, frameId: "F1", loaderId: "A" } },
  // element -> ref, to give an element its old ref again
  refByElement: { "F1:42": "ref_5" },
};
```

- **One notebook per tab, for the current page only.** After the tab loads a new page, the next `read_page` or `find` replaces it.
- **The iframe is part of the key,** because an iframe from another site has element ids of its own, which can be the same numbers as the page's.
- **Memory only.** If Chrome stops the extension's worker, the notebooks are lost and every ref given before returns `STALE_REF`.
- **The counter is shared by all tabs,** so an old ref cannot match an element on another page. It is kept in `chrome.storage.session`, so it goes on when the worker restarts. Only a reload of the extension or a restart of the browser starts it again at 1.

## 3. Making refs

**Get the tree.** `Accessibility.getFullAXTree` returns the page described by meaning, as a screen reader sees it: each element's role and name are already worked out, and scripts and most wrappers are left out. It covers the whole page, not only the visible part. The nodes come as one flat list, linked by `parentId` and `childIds`; each also has the `backendDOMNodeId` of the real element. **Walk the tree with `nodeId`, act on the element with `backendDOMNodeId`.**

**Print it.** `listEntries` walks down from the root and picks the nodes worth showing; `printTree` prints them:

1. **Skip wrappers** (`generic`, `none`, `presentation`, `paragraph`, `RootWebArea`, layout nodes, ignored nodes). Their children are not indented further.
2. **Print text** as `text "..."`, unless it only repeats the name of the element above it.
3. **Print an element** if it has a name, is interactive, or groups others (form, list, table, dialog, …): `role "name" [ref] states`.
4. **Stop** below `depth` levels (default 15).

`filter: "interactive"` prints only controls and the lines of iframes, without indentation except inside an iframe. `refId` starts from that element. Output over `maxChars` (default 50,000) is cut at a line, with a note.

**Give refs.** An element that already has a ref keeps it, so the same element has the same ref across calls. Otherwise it gets the next number.

**Iframes.** What is in an iframe is printed under its line, which names its site, as a tree of its own: with its own `depth`, and at most 10,000 characters unless `refId` is in it. One that was not read says why. A ref also remembers the iframe it is in.

```text
Iframe "Payment" [ref_8] site=pay.com
 textbox "Card number" [ref_9]
Iframe "Advert" [ref_10] site=ads.com (not read: blocked by the site policy, do not use)
```

## 4. Using a ref: the checks

They run in order, and the first failure stops the call.

| #   | Check                                                    | Fails when                                           | Error         |
| --- | -------------------------------------------------------- | ---------------------------------------------------- | ------------- |
| 1   | The ref is in the notebook                               | Never given, or notebook lost (worker restart)       | `STALE_REF`   |
| 2   | `Page.getFrameTree`: the same `loaderId`                 | The page, or the ref's iframe, navigated or reloaded | `STALE_REF`   |
| 3   | `DOM.resolveNode`                                        | Element removed and freed from memory                | `STALE_REF`   |
| 4   | `this.isConnected`                                       | Element removed but still in memory                  | `STALE_REF`   |
| 5   | `DOM.scrollIntoViewIfNeeded`, then `DOM.getContentQuads` | No box on screen (hidden, closed menu)               | `NOT_VISIBLE` |

For an element in an iframe, check 2 also refuses one whose site the policy now blocks, with `BLOCKED`, and check 5 fails when the iframe itself is hidden.

`withRef` runs checks 1 to 4, for every tool that takes a ref. `refPoint` adds check 5 and returns the centre of the box, for `computer`. `scrollToRef` makes its own check 5, and brings the element into view for `scroll_to`. `form_input` skips check 5, so its field does not need to be visible.

Both 3 and 4 are needed: a removed element stays in memory while the site's JavaScript still holds it.

## 5. `form_input`

`setFormValue` gets the element through `withRef`, then runs one function on it inside the page ([injected/form.ts](../../../extension/src/tools/page/injected/form.ts)) and returns the field's value afterwards.

| Field                                          | `value`                                                   | How it is set                                                                                                           |
| ---------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `<select>`                                     | Option value or visible text; an array for a multi-select | `option.selected`, then `input` and `change`                                                                            |
| Checkbox                                       | `true` or `false`                                         | `el.click()` if it differs                                                                                              |
| Radio                                          | `true` only                                               | `el.click()`                                                                                                            |
| Date, time, datetime-local, month, week, range | The value as text, such as `"2026-11-30"`                 | The prototype's `value` setter, then `input` and `change`. A value the browser empties or rounds is undone and refused. |
| Anything else (text box, button)               |                                                           | `WRONG_ELEMENT`: use `computer` instead                                                                                 |

Errors: `WRONG_ELEMENT` (also for a disabled or read-only field), `NO_OPTION` (lists the options), `BAD_VALUE`.

## 6. When the page changes

| Change                                                   | Effect on refs                                                                                             |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Navigation or reload                                     | All old refs fail at check 2. The next `read_page` starts a new notebook.                                  |
| An iframe navigates or reloads                           | Its refs fail at check 2; those of the page and of other iframes still work.                               |
| Single-page app update                                   | Elements still on the page keep their refs; removed ones fail at check 3 or 4.                             |
| Scrolling                                                | None. Acting on a ref scrolls to it first.                                                                 |
| Infinite scroll adds elements                            | They appear after the next `read_page`, with the next numbers wherever they sit. Old elements keep theirs. |
| Virtual list removes elements (feeds, chats, big tables) | Their refs fail.                                                                                           |

## 7. Limits

- **Off-screen `content-visibility: auto` content is missing** until it is scrolled near the screen: Chrome leaves it out of the tree.
- **With `filter: "interactive"`, a date input shows only its day, month and year parts.** Its own ref needs `filter: "all"`.
- **Password fields show dots, one per character.** Chrome masks the value itself, so the password never reaches the agent, but its length does.

All three were seen in Chrome; the masking and the missing content in headless Chrome 159 on 2026-12-25.
