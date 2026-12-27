# Step 11: Iframes

**Goal.** `read_page`, `find`, `get_page_text`, `wait_for`, refs (clicks, `hover`, `scroll`, `form_input`) and the inspect tools (`read_network_requests`, `read_console_messages`) work inside iframes, including cross-site ones that run in another process.

**Builds on.** Steps 7 and 10. The most intricate step: change one layer at a time. Same-site iframes first: they need no sessions, so 11.1 to 11.3 and 11.8 can wait.

**Decide first:** whether to skip iframes whose URL fails `checkUrl`. An allowed page can embed any site, and without the check `read_page` would read it.

**Tried** on 2026-12-26 in headless Chrome 159, over CDP without the extension: reading, clicking and the frame offset, for one same-site and one cross-site iframe, with `Runtime` off. Not tried: nested iframes and a scrolled page.

## Background

```text
 tab 12 ............................ root session        target {tabId: 12}
  +-- main frame F1 ................ context 3
  |    +-- iframe, same site, F2 ... context 7           same session, another JS context
  |    '-- iframe, other site, F3 .. session "S-A"       its own session (out-of-process, "OOPIF")
  |         '-- iframe F4 .......... session "S-B"       attached through S-A
```

- A **same-process** iframe shares the tab's CDP session and differs only by its JavaScript **execution context**.
- An **out-of-process** iframe (OOPIF) is a separate CDP target with its own **session id**. Site isolation puts cross-site iframes in their own process. Commands for it must carry that session id, its node ids mean something only in that session, and its coordinates are relative to its own viewport.

## Files

```text
extension/src/cdp/cdp.ts               + targets with a session id, auto-attach, sessions, frames
extension/src/tools/page/refs.ts       readPage walks into iframes; refs carry their session; refPoint adds the frame offset
extension/src/tools/page/axtree.ts     printTree and listEntries can run per frame, nested
extension/src/cdp/network-log.ts        request entries keep their session id
```

## Sub-tasks

**11.1 Targets.** Change `sendCdpCommand` to take a **target**, `{ tabId, sessionId? }`, and address the command to the tab and session when there is a session id. Keep a bare tab id working for the root session, so existing callers do not change.

**11.2 Auto-attach.** In an `onAttach` hook (not built yet; see [step 4](step-04-cdp-navigate-guard.md#not-built-yet)), also send `Target.setAutoAttach` with auto-attach on, `waitForDebuggerOnStart` off, **`flatten` on**, and a filter that includes `iframe` targets. Flattening delivers child sessions through the same `chrome.debugger` connection, addressed by session id.

**11.3 Track sessions.** Per tab, a map from child session id to parent session id.

- On `Target.attachedToTarget`, arriving on session P with child session C: record C's parent as P, then run the `onAttach` listeners for target (tab, C). That enables the domains in the child and makes **it** auto-attach its own iframes. Ignore failures: the frame may already be gone.
- On `Target.detachedFromTarget`: delete the session.

**11.4 Find frames.** No event tracking is needed:

- `Page.getFrameTree` on a session lists that session's frames. A cross-site iframe is missing from its parent's list and is the main frame of its own session.
- `Page.createIsolatedWorld` with a frame id returns a context id for that frame, as `world.ts` already does for the main frame. Do not use the `Runtime.executionContext…` events: they need `Runtime` on, which sites can detect.

**11.5 Resolve a frame** (`resolveFrame(tabId, frameId?)`): attach, then return the root target for the main frame, or the tab, frame id, session id and context id. An unknown frame id: `NO_FRAME`. Scripts that run in a page by themselves (page text, `wait_for`) run in the frame's context; `form_input` needs none, because it runs on an element.

**11.6 Refs carry their session.** Backend node ids are unique only within a session, so:

- key the reverse ref map by session id and backend node id together;
- store the session id with each ref;
- `withRef` sends `DOM.resolveNode` to that session, and every later call on the element goes to the same session;
- each frame's document has its own `loaderId`, so check staleness per frame, not only for the main frame.

**11.7 `readPage` and `find` walk into iframes.** Make the per-frame walk a function of a frame, a base depth and a nesting level:

1. Fetch the tree with `Accessibility.getFullAXTree` on the frame's session, passing the frame id when there is one.
2. Mint refs with that frame's session.
3. When a printed node has role `Iframe` and the nesting level is below 3: `DOM.describeNode` on its backend node id gives the child frame id; resolve that frame and walk it one level deeper. Wrap this in try / catch: a frame that is gone or still loading is shown without content.

`read_page` with a `refId` must match both the backend node id and the session id.

**11.8 Coordinates across processes.** `Input.dispatchMouseEvent` always goes to the **root** session, in top-level viewport coordinates. An element in an OOPIF reports quads relative to its own frame, so add the frame's position on the page. The **frame offset** of a target:

1. No session id (main frame or same-process iframe): (0, 0). Same-process iframes already report top-level coordinates.
2. Otherwise, find the parent session from the sessions map.
3. Get the child's own frame id from `Page.getFrameTree` on the child session.
4. Ask the **parent** session which element owns that frame (`DOM.getFrameOwner`), and get that element's quads (`DOM.getContentQuads`).
5. Add the parent's own frame offset, **recursively**, up to the root.
6. The offset is the first quad's top-left corner plus the parent's offset.

`refPoint` (step 7) adds the frame offset of the element's target to the quad centre.

**11.9 Inspect.** Child sessions' network notes are recorded too, each entry with its session id, and a request's details send `Network.getResponseBody` to that session. `read_console_messages` reads each session in turn.

## Interfaces

| Name           | Where        | Shape                                                   |
| -------------- | ------------ | ------------------------------------------------------- |
| Target         | `cdp/cdp.ts` | `{ tabId, sessionId? }`                                 |
| Frame          | `cdp/cdp.ts` | a target plus optional frame id and context id          |
| `resolveFrame` | `cdp/cdp.ts` | tab id, optional frame id → frame, or throws `NO_FRAME` |
| `parentOf`     | `cdp/cdp.ts` | target → the target of its parent session               |

## Done when

Build a local test page that embeds a same-origin iframe, a cross-origin iframe (serve it from another port or host name, such as `127.0.0.1` against `localhost`), and a cross-origin iframe nested inside that one. Put a button and a text input in each.

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` `read_page` shows the content of all three iframes, indented under their `Iframe` lines.
- `[browser]` `left_click` with a `ref` on the button in each iframe triggers it, including the nested one. Scroll the outer page first and repeat: the click still lands.
- `[browser]` `form_input` works on a select or checkbox in each iframe.
- `[browser]` Reload an iframe: its old refs fail with `STALE_REF` or still resolve correctly, never to a wrong element.
- `[browser]` `read_network_requests` lists requests made by the cross-origin iframe, and `requestId` shows one of their replies.
- `[browser]` Navigating the top page away and back leaves no stale frame entries (no `NO_FRAME` on a fresh `read_page`).

## Pitfalls

- **Sending a child's command to the root session** fails with "node not found" or, worse, hits a different node with the same id. Always carry the session with the node id.
- **Forgetting to recurse the frame offset** makes clicks in nested OOPIFs land off by exactly the outer iframe's offset.
- **Whether an iframe is out-of-process depends on site isolation**, so two iframes that look alike can take different paths. Test both kinds.

## Carry forward

- A target always travels with its session id. Never rebuild one from a bare tab id when you hold an element.
