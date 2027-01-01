# Step 13: The on-page overlay

**Goal.** The user can see at a glance which tab is being driven and where the agent is clicking.

**Builds on.** An `onAttach` hook (not built yet; see [step 4](step-04-cdp-navigate-guard.md#not-built-yet)), step 6 (mouse events), step 5 (captures).

Recording a tab as a video was planned here too; [decided against](../Status/tool-roadmap.md#decided-not-to-build).

## Files

```text
extension/src/tools/overlay/overlay.ts    glow, cursor, hide during capture                 (new)
extension/src/tools/input/input.ts        + mouse events move the drawn cursor
extension/src/tools/page/screenshot.ts    + captures run with the overlay hidden
extension/src/tools/tools.ts              + activate the overlay in runTool
extension/src/background.ts               + clear the overlay on Disconnect
```

## Sub-tasks

**13.1 One self-contained page function** draws everything. Inject it with `Runtime.evaluate` as an immediately called function, with its command passed as a JSON argument. The command sets: glow on or off, muted (hidden for a capture), a cursor position, and a press (a click ripple). The function must:

- do nothing unless it runs in the top window;
- keep its state on `window` under `Symbol.for` with a project-unique name, so repeated injections update one overlay instead of stacking;
- build a host `<div>` with a **closed shadow root**, styled with a constructed stylesheet (`new CSSStyleSheet()` and adopted stylesheets), with nodes made by `createElement`. Never `innerHTML` or an inline `<style>`: a page's Content Security Policy and Trusted Types block them;
- give the host: all inherited styles reset, fixed position over the whole viewport, **no pointer events** (clicks pass through), the highest z-index;
- re-append the host if it left the document (some pages rewrite `<html>`).

**13.2 Lifecycle in the worker.**

| Function  | Called from                                        | Does                                                                                                              |
| --------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| activate  | `runTool`, for every call with a tab               | Shows the glow; restarts a 5 s idle timer that hides it                                                           |
| show      | The first activation on a tab; the `onAttach` hook | Registers the overlay with `Page.addScriptToEvaluateOnNewDocument` so it survives navigation, then applies it now |
| cursor    | `click`, `drag`, `hover`, `scroll` in `input.ts`   | Moves the drawn cursor; a ripple on press                                                                         |
| hidden    | `captureViewport` (and a region capture, if built) | Mutes the overlay, captures, and unmutes in a `finally`                                                           |
| clear all | Disconnect (`background.ts`)                       | Hides the overlay on every tab                                                                                    |

Every overlay command is fire-and-forget with its error swallowed: the overlay must never fail a tool call.

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` While tools run on a tab, it shows the glow and a cursor that follows clicks; 5 s after the last call both disappear.
- `[browser]` The glow and cursor **do not appear in screenshots** returned to the model.
- `[browser]` The overlay appears on a site with a strict Content Security Policy, and survives a navigation.
- `[browser]` Clicks still reach elements under the overlay.

## Pitfalls

- **Forgetting to hide the overlay during captures** puts a border and a fake cursor into every image the model reasons about.

## Carry forward

- The overlay is activated on every tool call with a tab; step 14's checklist verifies it never makes a call fail.
