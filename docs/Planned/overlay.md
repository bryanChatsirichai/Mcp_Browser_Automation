# On-page overlay

**Goal.** The user sees at a glance which tab the agent drives and where it clicks: a glow around the page, and a drawn cursor.

## Design

**One page function draws everything** (`tools/overlay/overlay.ts`), sent with `Runtime.evaluate`, with its command as a JSON argument: glow on or off, hidden for a capture, a cursor position, a click ripple. It must:

- do nothing unless it runs in the top window;
- keep its state on `window` under `Symbol.for` with a name of its own, so that sending it again updates one overlay;
- build a `<div>` with a **closed shadow root**, a constructed stylesheet and `createElement`. Never `innerHTML` or an inline `<style>`, which a page's Content Security Policy and Trusted Types block;
- reset all inherited styles, cover the window, take **no pointer events**, and have the highest z-index;
- put itself back if it left the document, since some pages rewrite `<html>`.

**In the worker**

| When                                               | Do                                                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `runTool`, for every call with a tab               | Show the glow; hide it 5 s after the last call                                                        |
| The first time on a tab, and after every attach    | Register it with `Page.addScriptToEvaluateOnNewDocument`, so it survives navigation, and apply it now |
| `click`, `drag`, `hover`, `scroll` in `input.ts`   | Move the drawn cursor; a ripple on a press                                                            |
| `captureViewport`, for a screenshot and for `zoom` | Hide it, capture, and show it again in a `finally`                                                    |
| Disconnect                                         | Remove it from every tab                                                                              |

"After every attach" needs a small hook in `cdp.ts` that does not exist yet.

The overlay must never make a tool call fail: do not wait for its commands, and ignore their errors.

## Done when

- `[browser]` While tools run, the tab shows the glow and a cursor that follows clicks. Both are gone 5 s after the last call.
- `[browser]` Neither appears in a screenshot or a `zoom`.
- `[browser]` It works on a site with a strict Content Security Policy, and survives a navigation.
- `[browser]` Clicks still reach what is under it.
