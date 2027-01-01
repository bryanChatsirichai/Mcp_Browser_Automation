# Iframes: how they work

`read_page`, `find`, `get_page_text`, `wait_for`, `file_upload` and every action that takes a `ref` work inside iframes, also those of other sites. A blocked site's iframe is not read, and clicks in it are refused.

Code: [iframes.ts](../../../extension/src/tools/page/iframes.ts), the sessions in [cdp.ts](../../../extension/src/cdp/cdp.ts), [world.ts](../../../extension/src/tools/wait/world.ts), [mouse.ts](../../../extension/src/tools/page/injected/mouse.ts). Tests: `iframes`.

## 1. Two kinds of iframe

```text
 tab ........................... the tab's own CDP session
  '-- page
       |-- iframe, same site ... same session
       '-- iframe, other site .. a session of its own
            '-- iframe ......... another session, or the one around it
```

Chrome runs most iframes from other sites, and sandboxed ones of the same site, in a process of their own. Such an iframe has its own CDP session: commands about it must go there, its element ids mean something only there, and its points start at its own corner.

**Which kind an iframe is, is Chrome's choice.** The code asks Chrome and never guesses from the URL.

Chrome reports the sessions after `Target.setAutoAttach`. It attaches one level at a time, so the same command goes to each iframe, for those inside it. It is sent from `cdp.ts` only: a second one would replace the first.

## 2. Which iframes are read

| Iframe                                                     | Result                                                |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| Its URL is refused by the site policy, or one around it is | Not read: blocked                                     |
| `about:srcdoc`, `about:blank`, `data:` or an empty URL     | Judged by the page around it, which wrote its content |
| `blob:`                                                    | Judged by the site in its URL                         |
| Hidden, or under 10 px wide or high                        | Left out, as a user would not see it                  |
| More than 5 levels deep                                    | Not read: nested too deep                             |
| No answer within 0.25 s, or gone while being read          | Not read: still loading                               |
| Its page failed to load                                    | Not read: it did not load                             |

The time limit matters: an iframe that is moving to another page can leave a command without any reply, and would hang the whole call.

## 3. What each tool does

| Tool            | In iframes                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_page`     | Prints the content under the `Iframe` line, which names the site. At most 10,000 characters for each                                          |
| `find`          | The page's own matches first, then those in iframes, with their site                                                                          |
| `get_page_text` | A separate `iframes` list, so a page cannot fake another site's text. Only iframes in the main content, 10,000 characters each, 20,000 in all |
| `wait_for`      | Names the iframe that shows the text. For `textGone`, one that cannot be read counts as "not known yet", never as gone                        |
| Auto-wait       | Also watches the iframe that the action's `ref` is in                                                                                         |
| `file_upload`   | Works in the iframe's own session                                                                                                             |

A ref remembers its iframe and that iframe's document. Both are checked on every use, because an iframe can move to another site between the read and the action.

## 4. Clicks

Mouse and key events always go to the tab's own session, in the page's coordinates.

**Finding the point.** The position inside the iframe is taken as a part of its width and height, and placed in the box of the `<iframe>` element, one level at a time up to the page. Only adding the corner would miss in an iframe that the page scales.

**Checking that the mouse arrived.** Right after a scroll, Chrome can still send the mouse to where an iframe with its own session was. So for a `ref` in such an iframe the mouse is moved first, and the click is sent once the iframe has seen it there, or after 1.5 s. A click by coordinate does not scroll, and is sent at once.

**Blocked iframes.** Every click, and both ends of a drag, is refused when a blocked site's iframe is under the point, but not when a menu of the page covers it. Hover and scroll by coordinate are not refused: neither presses anything, and a wheel over an advert usually scrolls the page.

## 5. Design choices

- **A session per iframe,** as Playwright and Puppeteer do. Content scripts would need access to all sites. Opening the iframe in a tab of its own would lose its state.
- **Other sites' iframes are read by default.** The blocked and allowed lists apply to each one.
- **`javascript_tool` runs in the page only.** Otherwise the approval window could show one site while the code runs on another.
- **The network and console tools leave out iframes of other sites:** adverts and trackers would fill the lists.

## 6. Limits

- **Text can be carried between sites** by an agent that was tricked: see the [known gaps](../../Architecture/05-security.md#known-gaps).
- **Tab and typing can reach a blocked iframe.**
- **After a click by coordinate, or typing, in an iframe,** auto-wait does not know which iframe it was. Use `wait_for`.
- **Pages in `<object>` and `<embed>`** are not read; a note says so.

## 7. Measured

On 2026-12-26 and 2026-12-27 in headless Chrome 159, over CDP. These results are why the code is as it is.

| Question                                          | Result                                                                                                |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Do element ids repeat between sessions?           | Yes: 23 of 64 on the test page                                                                        |
| Clicks in nested iframes, every page scrolled     | Land with `DOM.getBoxModel`'s content box; miss with `getContentQuads` when the iframe has a border   |
| An iframe scaled to half size                     | Adding the corner misses; with scrollbars, `innerWidth` is needed, not `clientWidth`                  |
| Reloading an iframe                               | Same frame id, new `loaderId`; the page's own `loaderId` does not change                              |
| An iframe moving to another site and back         | Keeps its frame id, changes session                                                                   |
| `DOM.getNodeForLocation` on a scrolled page       | Finds nothing unless the scroll position is added                                                     |
| Clicking right after scrolling to a nested iframe | 2 of 8 land in a tab in front, 5 of 8 behind. After checking that the mouse arrived: 12 of 12 in both |
| How long that check takes                         | About 40 ms in front, 0.8 s behind, before tabs behind others [were kept drawing](background-tabs.md) |
| Reading 20 small iframes of other sites           | 26 ms                                                                                                 |
| One `wait_for` look at 20 iframes of 1,500 lines  | About 12 ms                                                                                           |
| `alert` inside an iframe with its own session     | Reported on the tab's session, and answered there                                                     |

In a normal window, 12 of 12 clicks in a nested iframe of another site landed, in front and behind.

## 8. Checks

With `node test/server.ts` running, on [test_iframe.html](../../../test/pages/test_iframe.html) at `http://127.0.0.1:8123`. Use `127.0.0.1`: `localhost` is then another site, while another port would not be.

| Check                                                                       | Expected                                                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `read_page`                                                                 | Every visible iframe under its line with its site; the tiny one in a note                               |
| `left_click` by `ref` in each, page scrolled or not, tab in front or behind | The button in the iframe reacts                                                                         |
| Typing and `form_input` in each                                             | Work                                                                                                    |
| Reload an iframe, then use its old ref                                      | `STALE_REF`, never another element                                                                      |
| `get_page_text`, `wait_for`                                                 | List and name the iframe; `textGone` does not end early while an iframe loads                           |
| `file_upload` in an iframe of the same and of another site                  | Works                                                                                                   |
| Block one iframe's site                                                     | Not read; a click fails with `BLOCKED` by coordinate, by a ref inside it and by the ref of its own line |
| An iframe whose server is slow                                              | Does not hold up the other tools                                                                        |
| A real page with many adverts                                               | `read_page` stays readable; actions are not slower                                                      |

What was run is in [Status](../README.md#in-chrome).
