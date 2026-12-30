# Step 11: Iframes

**Goal.** `read_page`, `find`, `get_page_text`, `wait_for`, `file_upload` and every action that takes a ref (clicks, `hover`, `scroll`, `scroll_to`, `form_input`) work inside iframes, including cross-site ones that run in another process. Clicks inside a blocked site's iframe are refused.

**Status.** Built, and checked on 2026-12-27 in a normal Chrome window, on `test_iframe.html`, W3Schools and Wikipedia, with a person picking the file for `file_upload`. Blocked iframes were checked in headless Chrome with the real extension.

**Builds on.** Steps 7 and 8, `find`, auto-wait and `file_upload`. The most intricate step: change one layer at a time.

**Not in this step.** `javascript_tool` stays in the main page, and `read_network_requests` and `read_console_messages` do not cover cross-site iframes. See [Decisions](#decisions).

## Background

```text
 tab 12 ............................ root session        target {tabId: 12}
  +-- main frame F1 ................ context 3
  |    +-- iframe, same site, F2 ... context 7           same session, another JS context
  |    '-- iframe, other site, F3 .. session "S-A"       its own session (out-of-process, "OOPIF")
  |         '-- iframe F4 .......... session "S-B"       attached through S-A
```

- A **same-process** iframe shares the tab's CDP session. `Page.getFrameTree` lists it, and `Accessibility.getFullAXTree` reads it when given its frame id.
- An **out-of-process** iframe (OOPIF) is a separate CDP target with its own **session id**. Commands for it must carry that session id, its element ids mean something only in that session, and its coordinates start at its own top-left corner.
- **Which kind an iframe is, is Chrome's choice.** A cross-site iframe is out-of-process under site isolation, and so is a **sandboxed iframe of the same site**. Ask Chrome which session a frame is in; never work it out from the URL.
- **Same site is not same origin.** `help.shop.com` in `shop.com` is the same site and usually the same process, but page scripts still cannot reach into it.

## Decisions

Agreed with the user on 2026-12-27.

| Question                             | Decision                                                                                                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read cross-site iframes?             | Yes, by default. The blocked and allowed lists apply to every iframe. The risk goes in the [security document](../Architecture/05-security.md).                                     |
| How is it delivered?                 | One pull request, built in three parts with a commit for each: same-process iframes, cross-site iframes, then the remaining tools.                                                  |
| Network and console tools            | Left out: ads and trackers would fill the lists. A later task.                                                                                                                      |
| `javascript_tool`                    | Unchanged, main page only. Otherwise the approval window could show one site while the code runs on another.                                                                        |
| Blocked iframes                      | The agent is told which they are, and clicks inside them are refused, by ref and by position.                                                                                       |
| An allowed list is filled in         | Iframes from sites not on it count as blocked, so clicks in them **by position, which work today, are refused**. That is what the setting says: the agent may only use these sites. |
| What `read_page` shows               | Content in place under its `Iframe` line, with the site. At most 10,000 characters per iframe; iframes under 10 px wide or high are skipped with a note; 5 levels deep.             |
| Where `get_page_text` puts it        | In a separate `iframes` list, so `text` stays as it is and a page cannot fake a label. Only iframes in the main content; the others are named in a note.                            |
| Does `wait_for` look inside iframes? | Yes, and it says which iframe had the text. An iframe that cannot be read counts as "not known yet", never as "gone".                                                               |

### Approaches considered

- **A CDP session per out-of-process iframe (chosen).** What Playwright, Puppeteer and Stagehand do. Fits the refs as they are and needs no new permission.
- **Content scripts in every frame.** Needs access to all sites and a second kind of ref, and clicks still need each frame's position.
- **Opening the iframe's URL in its own tab.** Almost free, but the page inside loses its embedded state.

## Files

```text
extension/src/cdp/cdp.ts               + targets with a session id, auto-attach, child sessions
extension/src/tools/page/iframes.ts    new: the tab's frames, which may be read, and points between frame and page
extension/src/tools/page/refs.ts       refs carry their frame; readPage and findInPage walk into iframes
extension/src/tools/page/axtree.ts     prints a frame's tree under its Iframe line
extension/src/tools/page/find.ts       main-page matches first; each iframe match names its site
extension/src/tools/page/text.ts       + the iframes list
extension/src/tools/wait/world.ts      runs a script in a given frame
extension/src/tools/wait/wait-for.ts   checks every readable frame
extension/src/tools/input/file-upload.ts   accepts an upload button inside an iframe
extension/src/tools/input/input.ts     refuses a click that lands in a blocked iframe
extension/src/tools/page/injected/mouse.ts  new: tells when the mouse has reached an iframe
relay/mcp/tools.ts                     the descriptions that say iframes are not included
test/pages/test_iframe.html            new: the test page
```

## Part 1: same-process iframes

**11.1 List frames** (`listFrames(tabId)` in `iframes.ts`). Walk `Page.getFrameTree`. Return for each frame its id, URL, `loaderId`, parent and nesting level. No events are needed. Call the type `PageFrame`: `input/frame.ts` already has a `Frame`, the pixel space of screenshots. Do not use the `Runtime.executionContext…` events: they need `Runtime` on, which sites can detect.

**11.2 May this frame be read?** One function gives the answer and the reason, for every tool:

| Frame                                                      | Result                                              |
| ---------------------------------------------------------- | --------------------------------------------------- |
| URL fails `checkUrl`, or it is inside a frame that does    | Not read: blocked by the site policy                |
| `about:srcdoc`, `about:blank` or an empty URL              | Judged by its parent's URL, which wrote its content |
| Under 10 px wide or high, or hidden                        | Skipped and counted in a note                       |
| More than 5 levels deep                                    | Not read: nested too deep                           |
| Its session is not ready, or it goes away while being read | Not read: still loading                             |

`checkUrl` refuses `about:srcdoc` as it stands, so judge such a frame by its parent and leave `checkUrl` alone. A `data:` iframe is judged the same way, and a `blob:` one by the site in its URL.

**Limit how long an iframe with its own session may take** (part 2). One that is moving to another page can leave a command without any reply, not even an error, which would hang the whole call. Ask it something small first, such as `Page.getFrameTree`, with a limit of about 250 ms, and allow the real read longer: a big iframe takes time without being stuck. An iframe in the page's own process needs no limit, as it only hangs when the page does.

**11.3 Refs carry their frame.** Store the frame id and `loaderId` with each ref, and key the reverse map by frame id and `backendNodeId` together: element ids repeat between sessions, frame ids do not. The session is looked up on each use, from the frame.

`withRef` checks the frame **on every use**, not only when the ref was given:

1. The frame is still listed, with the same `loaderId`. Otherwise `STALE_REF`. The main frame's `loaderId` is not enough: it stays the same when only an iframe reloads.
2. The frame may still be used (11.2). Otherwise `BLOCKED`. An iframe can move to another site between the read and the action.

Then every command about the element goes to the frame's session.

**11.4 `read_page` walks into iframes.** For each node with role `Iframe` **or `IframePresentational`** (an iframe with `role=presentation`, such as OpenAI's chat widget), `DOM.describeNode` gives the frame id. Fetch that frame's tree and print it one level deeper:

```text
button "Apply coupon" [ref_7]
Iframe "Payment" [ref_8] site=pay.com
 textbox "Card number" [ref_9]
Iframe "Advert" [ref_10] site=ads.com (not read: blocked by the site policy, do not use)
```

- Names are printed through `quote`, so page text cannot imitate `site=`.
- Old `<frameset>` pages need nothing extra: a `<frame>` has the role `Iframe` too. A page inside `<object>` or `<embed>` (roles `PluginObject`, `EmbeddedObject`) is not read; say so in the note.
- `depth` counts afresh inside each iframe, or deeply nested content would vanish.
- With `filter: "interactive"`, still print the `Iframe` lines; without them nothing says whose button it is.
- Print each iframe as a tree of its own, cut at 10,000 characters. With `refId` on the iframe or inside it, only `maxChars` applies.

**11.5 `find` searches iframes.** Main-page matches come first, then iframe matches, each with its site, within the same limit of 20. The note now names only the iframes that were **not** searched; `read_page` gives the reason.

## Part 2: cross-site iframes

**11.6 Try a normal window first.** Most of what follows was measured in headless Chrome. Before building on it, click in a nested cross-site iframe in a normal window, with the tab in front and in the background.

**11.7 Targets and auto-attach.**

- `sendCdpCommand` accepts a tab id, as now, or `{ tabId, sessionId }`, so existing callers do not change.
- `attachCdpNow` also sends `Target.setAutoAttach`: auto-attach on, `waitForDebuggerOnStart` off, **`flatten` on**, filter `[{ type: "iframe", exclude: false }]`. A failure is ignored: cross-site iframes are then shown as not read.
- On `Target.attachedToTarget`, record the child session and its parent session, then send the same command **to the child**: auto-attach is not recursive.
- On `Target.detachedFromTarget`, forget the session and every session below it. When the tab detaches, forget them all.
- Send `Target.setAutoAttach` from this one place only. A second call replaces the first; that broke cross-site iframes [in Stagehand](https://github.com/browserbase/stagehand/issues/3321).
- `listFrames` also walks each child session's own frame tree. A cross-site iframe is missing from its parent's tree and is the top of its own. Limit how long it waits for a session: a frame paused by a dialog does not reply.

**11.8 Keep child events apart.** `onEvent` sorts by tab only. Events with a `sessionId` must not reach `routeEvent`: they would mix request records and could clear an open dialog. Dialogs need nothing new: one opened inside an iframe is reported on the root session and answered there. `tapEvents` listens to one session, the tab's own for the existing callers.

**11.9 Points.** `Input.dispatchMouseEvent` and key events always go to the **root** session, in the tab's own coordinates. An element in an OOPIF reports a point inside its frame. To turn it into a point on the page:

1. `DOM.scrollIntoViewIfNeeded` in the element's session. This scrolls the pages outside it too.
2. The centre of the element's quad, as now.
3. Divide by the frame's `innerWidth` and `innerHeight`, read in the extension's isolated world, for a position from 0 to 1 across the frame. **Not** `clientWidth`, which leaves out the scrollbar.
4. Find the iframe element from the parent session (`DOM.getFrameOwner`) and take the `content` quad of its **`DOM.getBoxModel`**. **Not** `DOM.getContentQuads`, which includes the border and padding.
5. Place the 0-to-1 position in that quad. Unlike adding the corner, this also works for an iframe scaled with CSS.
6. Repeat with the parent, up to the root session.

**Confirm before pressing.** Right after scrolling, Chrome can still send the mouse to where the iframe was: without a wait, 6 of 8 clicks in a nested iframe missed. So for an element in an OOPIF:

1. In the frame's isolated world, listen once for `mousemove`.
2. Work out the point and send `mouseMoved` there, as every click does already.
3. If the frame saw it at the expected place, press. If not, work out the point again and retry, for at most 1.5 s.
4. Still not seen: click anyway, as on the main page. Something may cover the element.

Do not wait for drawn frames (`requestAnimationFrame`) instead: a background tab may not draw any.

A same-process iframe needs none of this: Chrome already gives points in its session's coordinates.

**11.10 Refuse clicks in blocked iframes.** For **every** click, by `coordinate` or by `ref`, list the frames. A ref needs it too: the ref of a blocked `Iframe` line belongs to the allowed page, but its centre is inside the blocked site. If none is blocked, click as today. Otherwise find what is under the point with `DOM.getNodeForLocation` on the root session, **adding the page's scroll position to the point**, and look at the frame it reports:

- the element is in a blocked frame, or is a blocked frame's `<iframe>`: refuse with `BLOCKED`, naming the site;
- it is the `<iframe>` of an allowed OOPIF that holds a blocked frame: turn the point into that frame's coordinates and look again;
- anything else, such as a menu that covers the iframe: click.

`left_click_drag` is checked in the same way at both ends, before it presses. `hover` and `scroll` by position are not refused: neither presses anything, and a wheel over an advert usually scrolls the page.

## Part 3: the remaining tools

**11.11 `get_page_text`.** `text`, `offset` and `nextOffset` stay exactly as they are. The first call (offset 0) also returns:

- `iframes`: `{ site, text }` for each readable iframe inside the element the text came from (`<main>`, `<article>`, `[role=main]`, else `<body>`). At most 10,000 characters each and 20,000 in all, saying where text was cut;
- `note`: the sites of iframes outside the main content, and of any not read, with the reason.

**11.12 `wait_for`.** Each check lists the frames and runs the probe in the main page and every readable iframe at once.

- `text`: done when any of them shows it. The result has `foundIn` with the iframe's site; it is absent for the main page.
- `textGone`: done when none shows it **and** every iframe could be read. An iframe that is loading its next page counts as "not known yet".
- A timeout on `textGone` names the iframe that still shows the text.
- List the frames again after a match, so text is not reported from a frame that has moved to a blocked site.

**11.13 `file_upload`.** More than the click is tied to the main page today:

- `findUploadBox`: enable `Page` and `Page.setInterceptFileChooserDialog` in the ref's **own session**, where the event arrives, and accept the ref's frame instead of only the main one. Turn the interception off again.
- `openFileWindow`: resolve the upload box in that frame's isolated world. Chrome allows `showPicker` for files in a cross-site iframe.
- `readRecord`: the note of what the user picked lives in the frame that has the box. Look in the ref's frame, and in the other readable frames for a file window that is still open from an earlier call.
- `PAGE_CHANGED` also covers the iframe itself navigating.
- `bringToFront` stays on the main page.

**11.14 Auto-wait after a ref in an iframe.** The quiet check also counts the changes in the iframe the ref is in, so that after "Pay now" the agent does not read the old form. Its requests are not counted, and other iframes are still ignored, so adverts do not slow actions down.

**11.15 Documents and descriptions.** Raise the version in `extension/manifest.json`. Update the tool descriptions that say iframes are not included, `read-page-refs.md`, `find.md`, `auto-wait.md`, `file-upload.md`, `04-extension.md`, the README limits and the roadmap. In the security document, add:

- the agent can be tricked into carrying text between a page and a cross-site iframe, which the browser's same-origin policy would stop. [Shown on real agentic browsers](https://agent-security.cs.washington.edu/agentic_browsers_sop.html) in 2026. Site labels help but do not prevent it; the allowed list and an incognito window reduce what can be reached;
- the known limit: Tab and typing can still reach a blocked iframe.

## Interfaces

| Name               | Where                   | Shape                                                                           |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------- |
| `CdpTarget`        | `cdp/cdp.ts`            | a tab id, or `{ tabId, sessionId }` for an iframe with its own session          |
| `PageFrame`        | `tools/page/iframes.ts` | a target plus frame id, URL, `loaderId`, parent and level                       |
| `listFrames`       | `tools/page/iframes.ts` | tab id → its frames, main frame first, and whether every iframe answered        |
| `seenIframes`      | `tools/page/iframes.ts` | frames, policy → those a user can see, with the reason one may not be read      |
| `toPagePoint`      | `tools/page/iframes.ts` | frame, point in it → point on the page                                          |
| `checkPoint`       | `tools/page/iframes.ts` | tab id, point on the page → throws `BLOCKED` inside a blocked iframe            |
| `callIn`, `callOn` | `tools/wait/world.ts`   | run a script in a document, or on one of its elements, in the extension's world |

## Measured

On 2026-12-26 and 2026-12-27 in headless Chrome 159, over CDP without the extension unless the row says so, with `Runtime` off:

| Question                                            | Result                                                                                                            |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| When are existing iframes reported?                 | Before the reply to `Target.setAutoAttach`, for the page and for a child session                                  |
| Do element ids repeat between sessions?             | Yes: 23 of 64 on the test page                                                                                    |
| Clicks in nested iframes, with every page scrolled  | Land with the `getBoxModel` content box; miss with `getContentQuads` when the iframe has a border                 |
| An iframe scaled to half size                       | Adding the corner misses; placing the point in the quad lands, and with scrollbars needs `innerWidth`             |
| Typing into a field in a nested cross-site iframe   | Works with key events sent to the root session                                                                    |
| Reloading an iframe                                 | Same frame id, new `loaderId`; the main `loaderId` does not change; the old element id fails                      |
| An iframe moving to another site and back           | Keeps its frame id and changes session; the old session id fails                                                  |
| `display: none` and 1 × 1 px iframes                | The hidden one is not in the parent's tree; the tiny one **is**                                                   |
| Reading 20 small cross-site iframes                 | 26 ms, one after another                                                                                          |
| One `wait_for` check over 20 iframes of 1,500 lines | About 12 ms                                                                                                       |
| `DOM.getNodeForLocation` on a scrolled page         | Finds nothing unless the scroll position is added; reports the `<iframe>` for an OOPIF                            |
| The same through an extension's `chrome.debugger`   | Sessions, nested and scaled clicks and typing work, in a front and a background tab                               |
| Clicking right after scrolling to a nested iframe   | 2 of 8 land in a front tab, 5 of 8 in a background one. After confirming with a mouse move: 12 of 12 in both      |
| How long confirming takes                           | Front tab about 40 ms. Background tab about 0.8 s; 1 of 12 reached the 1.5 s limit, was clicked anyway and landed |
| A whole click by `ref` in a background tab          | About 1 s on the page itself, as before this step; about 2 s in a cross-site iframe                               |
| Reading an iframe while it changes site             | A command can get no reply at all, or "No frame for given id found"                                               |
| File windows in cross-site iframes                  | The event arrives in the iframe's own session, with the upload box's id; `showPicker` is allowed                  |
| `alert` inside iframes that have their own session  | Reported on the root session, and answered through it                                                             |
| `<frame>` in a `<frameset>`                         | Role `Iframe`, with a frame id. `<object>` and `<embed>` have other roles                                         |

In a normal window, 12 of 12 clicks in a nested cross-site iframe landed with the tab in front, and 12 of 12 with it in the background.

## Done when

Build `test_iframe.html` with these iframes, each with a button, a text input and a checkbox: same-origin; cross-site; cross-site nested inside that one; sandboxed same-site; `srcdoc`; `role=presentation`; one with a border and padding; one scaled with CSS; one hidden; one 1 × 1 px. Use **different host names** (`127.0.0.1` against `localhost`): another port on the same host is still the same site.

- `[auto]` `npm run check` and `npm test` pass.
- `[auto]` On a page without iframes, `read_page`, `find` and `get_page_text` return exactly what they did before.
- `[auto]` Tests for 11.2 (every row), 11.3 (a reloaded, swapped and newly blocked frame), 11.8 (child events do not reach the request log or dialogs), 11.9 (the point arithmetic) and `textGone` with an unreadable frame. The `find` test for "was not searched" changes on purpose.
- `[browser]` `read_page` shows every visible iframe under its line with its site, and notes the tiny one.
- `[browser]` `left_click` by `ref` triggers the button in each, with the outer page scrolled and not scrolled, and with the tab in the background.
- `[browser]` Typing and `form_input` work in each.
- `[browser]` Reload an iframe: its old refs fail with `STALE_REF`, never act on a wrong element.
- `[browser]` In a nested cross-site iframe, 20 clicks by `ref` that each need scrolling all land, in a front and in a background tab.
- `[browser]` An iframe whose server is slow does not hold up `read_page`, `find` or `wait_for`.
- `[browser]` Block one iframe's site: it is not read, and a click on it fails with `BLOCKED` by position, by a ref inside it and by the ref of its own `Iframe` line. A click on a menu that covers it works.
- `[browser]` `get_page_text` lists an iframe in the main content; `wait_for` finds text that appears in a cross-site iframe and names it; `textGone` does not end early while the iframe navigates.
- `[browser]` `file_upload` works on an upload button in a same-origin and a cross-site iframe, or says why not.
- `[browser]` A real page with many adverts: `read_page` stays readable, and actions are no slower than before.

## Pitfalls

- **Sending a child's command to the root session** fails or, worse, hits a different element with the same id. This happened in the measurements. Always carry the session with the element id.
- **Forgetting to repeat 11.9 for each parent** makes clicks in nested OOPIFs land off by the outer iframe's position.
- **Testing only one kind of iframe.** Two that look alike can take different paths.
- **Auto-wait does not know the iframe of a click by position,** nor of typing. There the agent uses `wait_for`; say so in the `computer` description.

## Carry forward

- A target always travels with its session id. Never rebuild one from a bare tab id when you hold an element.
- For the later inspect task: record each request with its session id, because `Network.getResponseBody` must go to the session that saw the request, and read the console of each session in turn.
