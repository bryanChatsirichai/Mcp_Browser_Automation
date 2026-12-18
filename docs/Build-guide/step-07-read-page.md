# Step 7: Reading the page: text, tree and refs

**Goal.** The model can read a page's text, read the page as a compact tree of roles and names, and point at any element with a short stable id (`ref_N`). Clicks can target a ref instead of a pixel.

**Builds on.** Step 6. Main frame only; iframes come in step 11.

## Background

Chrome builds an **accessibility tree** for every page, the tree a screen reader uses. Each node has a role (`button`, `link`, `textbox`…), a name (its label) and properties (checked, expanded…). It is far shorter than the DOM and describes what a user can see and do. CDP returns it with `Accessibility.getFullAXTree`. Each node also carries a `backendDOMNodeId`, which identifies the DOM element behind it for the element's whole life.

## Files

```text
extension/src/tools/page/axtree.ts   printTree (pure)                              (new)
extension/src/tools/page/text.ts     getPageText                                   (new)
extension/src/tools/page/refs.ts     readPage, refPoint, withRef                   (new)
extension/src/shared/protocol.ts     + GetPageTextArgs, ReadPageArgs; ref on computer
extension/src/tools/tools.ts         + get_page_text, read_page; clicks, hover and scroll accept ref
relay/mcp/tools.ts                   + get_page_text, read_page; ref on computer
test/axtree.test.ts                                                                (new)
```

## Sub-tasks

**7.1 `get_page_text`.** A script run in the page (`Runtime.evaluate`) returns the URL, the title, and the `innerText` of the first of `main`, `article` or `[role=main]`, else of `body`. Coerce every field to a string, since the page can tamper with what the script returns. Collapse runs of blank lines, then return 50,000 characters starting at `offset`, with `nextOffset` while more remains. A script failure is `SCRIPT_ERROR`. Text inside iframes is not included.

**7.2 Refs.** Keep, per tab, `{ loaderId, ref → backendNodeId, backendNodeId → ref }`, and one counter shared by all tabs and never reset, so an old ref can never name an element of another page.

- At the start of every `read_page`, read `Page.getFrameTree`. If the main frame's `loaderId` differs from the stored one, the document changed: start a fresh map.
- The ref for a node: return its existing ref, or mint `ref_` plus the counter and store both directions. The same element keeps the same ref across reads of one document.

Refs live in worker memory and are lost when the worker restarts; the `STALE_REF` message tells the model to read the page again.

**7.3 `printTree`** (`axtree.ts`, pure). Walk the nodes depth-first from a root and print one line per node worth showing:

| Node                                                                                                                                         | Printed                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Ignored, or a wrapper (`RootWebArea`, `generic`, `none`, `presentation`, `paragraph`, `InlineTextBox`, `LineBreak`, layout-table roles)      | Nothing; its children keep the same depth                                  |
| `StaticText`                                                                                                                                 | `text "…"`, unless the nearest printed ancestor's name already contains it |
| A name, an interactive role, or a structural role (`form`, `dialog`, `list`, `table`, `row`, `menu`, `tree`, `navigation`, `main`, `Iframe`) | `role "name" [ref_N] state`; its children get depth + 1                    |

- A `row`'s name is not printed: it only repeats its cells.
- **State**: ` value="…"`, ` href="…"`, ` level=2`, ` expanded` or ` collapsed`, ` checked=mixed`, and ` checked`, ` pressed`, ` selected`, ` disabled`, ` required`, ` focused` when true.
- Names and values are cut to 120 characters, text and URLs to 300, and quoted with `JSON.stringify`.
- `filter: "interactive"` prints only controls, without indentation.
- Output past `maxChars` is cut at a line boundary, with a note suggesting `refId` or a smaller `depth`.

**7.4 `read_page`.** Arguments: `tabId`; optional `filter` (`all` or `interactive`), `depth` (1–50, default 15), `refId` (print only that element's subtree; unknown or stale → `STALE_REF`), `maxChars` (at least 1,000, default 50,000). Mint refs only for printed nodes. End the output with `Viewport: <width>x<height>`.

**7.5 From a ref to an action.** `withRef(tabId, ref, use)` runs `use` with a handle on the live element:

1. The ref is unknown, or the document changed since it was minted (new `loaderId`) → `STALE_REF`.
2. `DOM.resolveNode` fails (the element was collected) → `STALE_REF`.
3. The element is no longer connected to the page (`isConnected`) → `STALE_REF`: a removed element can stay in memory while the page holds it.
4. Run `use`, then always release the handle (`Runtime.releaseObject`).

`refPoint` scrolls the element into view (`DOM.scrollIntoViewIfNeeded`), takes its first content quad (`DOM.getContentQuads`) and averages the four corners. No quad means no box on screen: `NOT_VISIBLE`.

The four clicks, `hover` and `scroll` now take **exactly one** of `coordinate` or `ref` (`BAD_ARGS` otherwise, saying which was wrong), then act exactly as in step 6.

**7.6 Tests** (`axtree.test.ts`, on a hand-made login page tree): wrappers and repeated text are skipped and indentation follows printed depth; `interactive` lists only controls; printing starts at a given root; `depth` drops deeper levels; long output is cut at a line with a note; the same element gets the same ref on every call.

## Interfaces

| Name          | Where                  | Takes → returns                                      |
| ------------- | ---------------------- | ---------------------------------------------------- |
| `getPageText` | `tools/page/text.ts`   | tab id, offset → `{ url, title, text, nextOffset? }` |
| `readPage`    | `tools/page/refs.ts`   | tab id, options → text                               |
| `printTree`   | `tools/page/axtree.ts` | nodes, root, ref function, options → text            |
| `withRef`     | `tools/page/refs.ts`   | tab id, ref, function of an object id → its result   |
| `refPoint`    | `tools/page/refs.ts`   | tab id, ref → CSS point                              |

## Done when

- `[auto]` `npm run check` and `npm test` pass (tree tests included).
- `[browser]` `read_page` on a login page prints each control on one line with a ref, and no `generic` lines.
- `[browser]` `read_page` twice gives the same refs for the same elements.
- `[browser]` `filter: "interactive"` lists only controls; `refId` returns one subtree.
- `[browser]` `left_click` with a `ref` on a button below the fold scrolls to it and clicks it.
- `[browser]` After navigating to another page, an old ref returns `STALE_REF`.
- `[browser]` `get_page_text` on an article returns the article body, not the navigation.

## Pitfalls

- **Printing every accessibility node** makes the output several times larger and mostly noise. The skip rules are the feature.
- **Do not mint refs for nodes you do not print**, or the counter grows without bound on large pages.
- **With `filter: "interactive"`, a date input shows only its day, month and year spin buttons**, so its own ref needs `filter: "all"`.

## Carry forward

- Any tool that targets an element takes a `ref` and goes through `withRef`.
- Step 11 adds frames: write the walk so it can run again for another frame.

## Not built yet

- **`find(tabId, query)`: keyword search, no model.** Parse the query into subject words, container words (after "in", "inside", "within", "under") and quoted phrases, dropping stopwords and folding plurals. Score each printed entry against its role, name, state and a context string (its ancestors' roles and names): a word naming the entry's kind, a whole-word or substring match, a container match in the context, a quoted phrase, a bonus for interactive roles. Keep entries within 70 % of the best score, at most 20, as `- ref_N: role "name"`. Put parsing and scoring in a pure module with tests.
- **A `scroll_to` action** that scrolls a ref into view without clicking.
