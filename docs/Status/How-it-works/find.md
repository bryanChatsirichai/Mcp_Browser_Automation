# `find`: search a page for a few words

The agent gives a few words and gets back the matching elements, each with a `ref` to act on, and the matching sentences. It is for big pages: `read_page` stops at 50,000 characters by default, and a long Wikipedia article is about 670,000.

The search is in [find.ts](../../../extension/src/tools/page/find.ts), on the same nodes that `read_page` prints; `findInPage` in `refs.ts` gives the refs.

## 1. What the agent sends and gets

| Argument | Meaning                                                                     |
| -------- | --------------------------------------------------------------------------- |
| `tabId`  | The tab                                                                     |
| `query`  | The words to look for, such as `add to cart` or `sign in button`            |
| `refId`  | Optional: search only inside this element. A ref from `find` or `read_page` |

```text
find { tabId: 12, query: "return an item" }

{
  "tabId": 12,
  "matches":
    Buttons, links and fields (1):
    main [ref_4] > button "Return an item" [ref_12]

    Headings and text (1):
    main [ref_4] > paragraph [ref_15] "You can return an item within 30 days."
}
```

- **Buttons, links and fields come first**, so the agent does not take a sentence for something to click.
- **At most 20 matches in all.** Each heading gives its total, such as `(57, the first 20 shown)`.
- **Each match shows what it is in**, up to three levels, with refs. To act on one row of a table: find `102`, then find `cancel` with that row's ref as `refId`.
- **Matches that look the same** also show what comes just before them, such as `after "Blue mug", "$12"`.
- **Refs are the same as `read_page`'s** ([read-page-refs.md](read-page-refs.md)).

## 2. How it matches

It compares whole words, in this order:

| Order | Matches                                                   | `sign in button` finds                                    |
| ----- | --------------------------------------------------------- | --------------------------------------------------------- |
| 1     | The words together                                        | A button named "Sign in button"                           |
| 2     | The same, with a type word met by the kind                | A button named "Sign in"                                  |
| 3     | Only if 1 found nothing: the same, ignoring the type word | A link named "Sign in", marked `(not a button)`           |
| 4     | Only if 1 to 3 found nothing: the words in any order      | A link named "Sign up in seconds", marked `(loose match)` |

- **Type words** are English words for a kind of element: button, link, field, box, menu, tab and a few more. On their own, such as `button`, they list every element of that kind.
- **The same:** "login", "log in" and "log-in"; capitals and small letters; letters with and without accents; a word and its plural "s".
- **A dot, underscore or colon ends a word**, so `scrollIntoView` finds `Element.scrollIntoView()`.
- **Languages without spaces between words**, such as Chinese, Japanese and Thai, work too: Chrome's own `Intl.Segmenter` splits the words.
- **Link addresses are not searched**, because a person does not see them.

A sentence that a link or a bold word splits is read as one. A field or a button in it counts as a word of its own, so what is typed in a field does not join the next word.

## 3. When it finds nothing

That is a normal answer, not an error, so a batch goes on. The note tells the agent to try other words, or fewer. It also says when only text matched, when the page is still loading, and which iframes were not searched; `read_page` says why.

**Iframes** are searched too. The page's own matches come first, and the two are matched apart, so an exact match in an advert cannot hide a weaker one on the page. Each match in an iframe shows the iframe's site.

## 4. Design choices

| Choice                       | Instead of                                           | Why                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Words, plus type words       | Exact text only, as Playwright MCP                   | Claude's own browser tool takes descriptions such as "search field"; exact text found none of the 15 phrases in [Checks](#5-checks) |
| Whole words                  | The start of a word                                  | "sign in" found "**sign**ificantly **in**creased" on Wikipedia                                                                      |
| No AI model                  | A second model, as Stagehand                         | Needs an API key and costs money on every search                                                                                    |
| No synonym list              | sign in = log in, cart = basket                      | Never complete, English only, and a source of wrong matches; the agent knows synonyms                                               |
| No regular expressions       | `browser_find`'s `regex` in Playwright MCP           | A bad pattern can hang the worker                                                                                                   |
| Our own search over the tree | CDP `DOM.performSearch`, `Accessibility.queryAXTree` | The first also matches invisible code and gives no names or roles; the second needs the exact name, capitals included               |
| Looks once                   | Waiting for the element                              | Every search for something absent would be slow; `wait_for` waits                                                                   |

## 5. Checks

[find.test.ts](../../../test/find.test.ts) covers the matching and the whole tool. In Chrome, on 2026-12-26, on [test_find.html](../../../test/pages/test_find.html) (`node test/server.ts`, then `http://127.0.0.1:8123/test_find.html`):

| Search                                                    | Result                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `sign in button`; the link says "Log in"                  | Nothing; the note says to try other words                                                 |
| `login button`                                            | The "Log in" link, marked `(not a button)`; clicking its ref works                        |
| `search field`                                            | The search box                                                                            |
| `cancel`                                                  | Three buttons, each with its row                                                          |
| `102`, then `cancel` with that row's `refId`              | One button; clicking it cancels order 102                                                 |
| `add to cart`                                             | 20 of 30 shown, each with the product before it; the one after "Product 7" is product 7's |
| `return an item`                                          | The link, the button and the whole sentence                                               |
| `anmelden button`, `iniciar sesion`, `购物车`, `ログイン` | One button each                                                                           |
| `card number`, which is in an iframe                      | The field, after the iframe and its site                                                  |
| Three searches in a batch, the first in vain              | All three run                                                                             |
| An unknown `refId`                                        | `STALE_REF`                                                                               |
| `?slow`, while the page is loading                        | The matches so far, and a note that the page is still loading                             |

On Wikipedia, MDN, GitHub and Hacker News, the right element came first for 12 of 15 phrases such as "search field" and "issues tab". They were our own phrases, so real use may do worse. The other three need meaning, such as "next page" for a link named "More". The slowest search took 84 ms, besides about 0.5 s for Chrome to build the tree.

**Not checked:** that an agent, in a new chat, tries other words by itself after finding nothing.

## 6. Limits

- **Only what has a ref can be searched inside.** A table without a header row, which Chrome takes for page layout, and a card made of plain boxes have none. What comes before each match tells them apart instead.
- **An element without a name is not found by name,** such as an icon button with no label.
- **Korean** joins endings to words, so the query needs the word as the page writes it.
- **What the accessibility tree leaves out** is missing here too ([read-page-refs.md](read-page-refs.md#7-limits)).
