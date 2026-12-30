# Step 13: Recording and the on-page overlay

**Goal.** The agent can record a tab as a WebM video, and the user can see at a glance which tab is being driven and where the agent is clicking.

**Builds on.** Step 9 (`PUT /upload`), `onAttach` and `onEvent` hooks (not built yet; see [step 4](step-04-cdp-navigate-guard.md#not-built-yet)), step 6 (mouse events), step 5 (captures). The two parts are independent; do either first.

## Files

```text
extension/src/tools/record/record.ts      start, stop, frames                              (new)
extension/src/tools/record/offscreen.ts   WebM encoder in the offscreen document            (new)
extension/pages/offscreen.html            loads dist/tools/record/offscreen.js             (new)
extension/src/tools/overlay/overlay.ts    glow, cursor, hide during capture                 (new)
extension/src/tools/input/input.ts        + mouse events move the drawn cursor
extension/src/tools/page/screenshot.ts    + captures run with the overlay hidden
extension/src/tools/tools.ts              + activate the overlay in runTool; record handler
extension/src/background.ts               + clear the overlay on Disconnect
extension/manifest.json                   + "offscreen"
relay/mcp/tools.ts                        + record
```

## Part A: recording

A service worker has no DOM, and `MediaRecorder` needs one. An **offscreen document** (a hidden extension page, `chrome.offscreen`) provides it.

```text
 page --Page.screencastFrame--> service worker --runtime message--> offscreen document --PUT /upload--> relay
        (JPEG, base64)          ack, throttle                       decode, draw, encode
```

**13.1 Offscreen document lifecycle.** To open it: reuse one if `chrome.runtime.getContexts` finds it; otherwise create it from `pages/offscreen.html` with reason `BLOBS` and a one-line justification. Close it when a recording ends or fails to start.

**13.2 Messages.** A small set, each tagged `to: "offscreen"`: `start` (the frame rate), `frame` (a base64 JPEG) and `stop` (the relay settings and a file name). The offscreen listener ignores anything not addressed to it, and **returns true** so Chrome keeps the reply channel open while the asynchronous `stop` finishes.

**13.3 Start.**

1. Refuse if a recording exists: `ALREADY_RECORDING`.
2. Clamp the frame rate to 1–30 (default 10) and the maximum length to 1–300 s (default 60).
3. Open the offscreen document and send it `start`.
4. Start `Page.startScreencast` as JPEG at quality 70, with the maximum width and height set to the **CSS** viewport size (`Page.getLayoutMetrics`). Otherwise a HiDPI screen quadruples the pixel count.
5. If the screencast fails to start, undo everything: close the document and clear the recording.

> **Conflict to solve first:** `whileDrawing` in `cdp.ts` already runs a screencast on every tab the agent works in, throws its frames away and stops it 10 s after the last call ([background-tabs.md](../Status/How-it-works/background-tabs.md)). Most likely a tab has only one, so a recording has to take it over, and give it back when it ends.

**13.4 Frames in the worker.** In an `onEvent` listener for `Page.screencastFrame` on the root session:

1. Always acknowledge with `Page.screencastFrameAck`; Chrome stops sending frames until it is acknowledged.
2. Throttle to the frame rate **without losing the newest frame**: work out when the next frame is due (the last forwarded frame plus one interval); cancel any frame held back; if the slot is in the future, hold this frame and forward it then, otherwise forward it now. A burst then ends with its last frame delivered, not dropped.

**13.5 Encoding in the offscreen document.**

- Decode each JPEG into an image bitmap. The first frame fixes the size of an offscreen canvas, rounded down to even numbers (encoders need even dimensions).
- Draw it on the canvas, wrap the canvas in a `VideoFrame` with a real timestamp, and write it to a `MediaStreamTrackGenerator` of kind video. This is a Chrome-only API missing from TypeScript's DOM types; declare its shape yourself.
- After the first frame, create a `MediaRecorder` on the generator's track, as `video/webm;codecs=vp8`, collecting data every second.
- Process frames one after another through a promise chain, so asynchronous decoding cannot reorder them.
- Every second, write the last frame again. The screencast sends nothing while the page is still, and without repeats the video would be shorter than real time.

**13.6 Stop.** Stop the screencast. Tell the offscreen document to stop: it finishes the queued frames, writes one closing frame, waits 200 ms, stops the recorder, then **uploads the video itself** with `uploadFile` (step 9) and replies with the file details. With no frames at all, it replies with an error: "The tab produced no frames".

**13.7 Auto-stop.** A timer at the maximum length finishes the recording and keeps the result. A later `stop` returns that result, marked as auto-stopped, instead of "not recording".

**13.8 Frames.** A simpler action, `record` `frames`: take N screenshots (at most 20) at an interval, uploading each, the total span capped at 60 s. Return their URLs.

## Part B: overlay

**13.9 One self-contained page function** draws everything. Inject it with `Runtime.evaluate` as an immediately called function, with its command passed as a JSON argument. The command sets: glow on or off, muted (hidden for a capture), a cursor position, and a press (a click ripple). The function must:

- do nothing unless it runs in the top window;
- keep its state on `window` under `Symbol.for` with a project-unique name, so repeated injections update one overlay instead of stacking;
- build a host `<div>` with a **closed shadow root**, styled with a constructed stylesheet (`new CSSStyleSheet()` and adopted stylesheets), with nodes made by `createElement`. Never `innerHTML` or an inline `<style>`: a page's Content Security Policy and Trusted Types block them;
- give the host: all inherited styles reset, fixed position over the whole viewport, **no pointer events** (clicks pass through), the highest z-index;
- re-append the host if it left the document (some pages rewrite `<html>`).

**13.10 Lifecycle in the worker.**

| Function  | Called from                                        | Does                                                                                                              |
| --------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| activate  | `runTool`, for every call with a tab               | Shows the glow; restarts a 5 s idle timer that hides it                                                           |
| show      | The first activation on a tab; the `onAttach` hook | Registers the overlay with `Page.addScriptToEvaluateOnNewDocument` so it survives navigation, then applies it now |
| cursor    | `click`, `hover`, `scroll` in `input.ts`           | Moves the drawn cursor; a ripple on press                                                                         |
| hidden    | `captureViewport` (and a region capture, if built) | Mutes the overlay, captures, and unmutes in a `finally`                                                           |
| clear all | Disconnect (`background.ts`)                       | Hides the overlay on every tab                                                                                    |

Every overlay command is fire-and-forget with its error swallowed: the overlay must never fail a tool call.

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[browser]` `record start`, a few clicks and scrolls, `record stop`: the URL plays a WebM whose length matches the reported seconds and whose last frame shows the final page state.
- `[browser]` Recording a page that does not change for 5 s yields a video about 5 s long.
- `[browser]` `record start {maxSeconds: 3}`, wait 5 s, `record stop` returns the file marked as auto-stopped.
- `[browser]` A second `record start` during a recording returns `ALREADY_RECORDING`.
- `[browser]` `record frames {count: 3}` returns three image URLs.
- `[browser]` While tools run on a tab, it shows the glow and a cursor that follows clicks; 5 s after the last call both disappear.
- `[browser]` The glow and cursor **do not appear in screenshots** returned to the model.
- `[browser]` The overlay appears on a site with a strict Content Security Policy, and survives a navigation.
- `[browser]` Clicks still reach elements under the overlay.

## Pitfalls

- **Dropping late frames instead of holding the newest** loses the final state, which is exactly what the viewer wants to see.
- **Sending the video back through runtime messages or the WebSocket** is slow and can exceed message size limits. Upload from the offscreen document.
- **Forgetting to hide the overlay during captures** puts a border and a fake cursor into every image the model reasons about.
- **Only one recording exists**, in a worker variable. A worker restart mid-recording loses it. Accept that, or persist enough to report it.

## Carry forward

- The overlay is activated on every tool call with a tab; step 14's checklist verifies it never makes a call fail.
