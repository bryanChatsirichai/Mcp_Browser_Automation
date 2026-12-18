# Step 5: Screenshots and the coordinate frame

**Goal.** The model can see a tab, at a size that fits its image budget, in a coordinate system that step 6 can click in.

**Builds on.** Step 4.

## Files

```text
extension/src/tools/input/frame.ts   frameOf, toCss (pure)                     (new)
extension/src/tools/page/screenshot.ts captureViewport                         (new)
extension/src/shared/protocol.ts     + ComputerArgs, ToolImage
extension/src/tools/tools.ts         + computer handler: screenshot, wait
relay/mcp/tools.ts                   + computer
relay/mcp/server.ts                  + an image field becomes an image part
test/frame.test.ts                                                             (new)
```

## Sub-tasks

**5.1 The frame.** Three pixel spaces exist; the model only ever deals with the third.

```text
 device px  = CSS px × devicePixelRatio      what the screen has
 CSS px                                      what CDP clips and input events use
 frame px   = CSS px × ratio                 what the model sees and sends
```

The **frame** is the viewport scaled so its longer edge is at most **1,568 px** (`MAX_FRAME_EDGE`, from Anthropic's vision documentation on image resolution). The ratio is 1,568 divided by the longer CSS edge, capped at 1, so a small viewport is never enlarged.

Worked example: a 1920 × 1080 CSS viewport has ratio 1568 / 1920 = 0.8167, so the frame is 1568 × 882.

Put this in `tools/input/frame.ts`, which imports only `shared/errors.ts`, so tests can load it:

- `frameOf(cssWidth, cssHeight)` → `{ ratio, width, height }`, rounded.
- `toCss(frame, x, y)` → CSS point: divide each coordinate by the ratio. Throw `BAD_ARGS` for a point outside the frame, naming the frame's size and reminding the model to use full-frame coordinates.

**5.2 Capture the viewport** (`captureViewport(tabId, scale = 1)` in `screenshot.ts`). Measure fresh on every call, because scrolling and resizing change the result:

1. `Page.getLayoutMetrics` → `cssVisualViewport`: the visible width and height in CSS px, and the scroll position (`pageX`, `pageY`).
2. `devicePixelRatio`, read with `Runtime.evaluate`. The page can overwrite that value, and a tiny one would make Chrome render an enormous image, so clamp it to 0.25–10 (what real screens and zoom levels give).
3. `Page.captureScreenshot` as JPEG at quality 80, clipped to the visible area at the scroll position. The clip's `scale` multiplies CSS px by the device pixel ratio, so to get frame pixels set it to `ratio × scale ÷ devicePixelRatio`.

Worked example: ratio 0.8167, scale 1, device pixel ratio 2 → clip scale 0.408. The image comes out at 1568 × 882, not 3136 × 1764.

Return `{ image: { data, mimeType }, width, height, frameWidth, frameHeight }`: the image size is the frame times `scale`; the frame size is what coordinates are always given in.

**5.3 The `computer` tool, first actions.** One tool whose `action` selects what to do; steps 6 and 7 add more actions.

| Action       | Arguments                         | Returns                                                           |
| ------------ | --------------------------------- | ----------------------------------------------------------------- |
| `screenshot` | `tabId`, optional `scale` (0.1–1) | `{ tabId, width, height, frameWidth, frameHeight }` and the image |
| `wait`       | `tabId`, `duration` (0–10 s)      | `{ tabId }`                                                       |

The relay's schema bounds the values; the extension checks what the schema cannot (`wait` needs `duration`). `runToolCall` takes the `image` field out of the data and sends it as an MCP image part (step 3).

**5.4 Tests** (`frame.test.ts`): a viewport within the limit has ratio 1; 1920 × 1080 gives 1568 × 882; a tall viewport is limited by its height; frame point (784, 441) on 1920 × 1080 gives CSS (960, 540); a point outside the frame throws `BAD_ARGS`.

## Interfaces

| Name              | Where                      | Takes → returns                                                     |
| ----------------- | -------------------------- | ------------------------------------------------------------------- |
| `Frame`           | `tools/input/frame.ts`     | `{ ratio, width, height }`                                          |
| `frameOf`         | `tools/input/frame.ts`     | CSS width, CSS height → frame                                       |
| `toCss`           | `tools/input/frame.ts`     | frame, x, y → CSS point, or throws `BAD_ARGS`                       |
| `captureViewport` | `tools/page/screenshot.ts` | tab id, scale → `{ image, width, height, frameWidth, frameHeight }` |
| `ToolImage`       | `shared/protocol.ts`       | `{ data, mimeType }`                                                |

## Done when

- `[auto]` `npm run check` and `npm test` pass (frame tests included).
- `[browser]` A screenshot of `example.com` returns an image whose longer edge is at most 1,568 px, and the result reports the same size.
- `[browser]` On a HiDPI display the image is not twice the frame size.
- `[browser]` A screenshot with `scale: 0.5` is half the width, and the result still reports the full frame size.
- `[browser]` A screenshot of a tab that is not the active tab in its window is not blank (focus emulation from step 4).

## Pitfalls

- **A wrong clip scale** gives images that are right on a normal display and double-sized on HiDPI. Test on both if you can.
- **Images are not fenced.** Text inside a screenshot reaches the model unlabelled. Record this as a known limit.

## Carry forward

- The model reads and writes frame pixels only. Every tool that takes a coordinate converts it with `toCss` and never accepts CSS or device pixels.
- Step 13 hides the on-page overlay while a capture runs.

## Not built yet

- **Region capture (`zoom`):** a sharper crop of a frame region (`x0, y0, x1, y1`), captured as PNG at device resolution but with its longer edge kept within 1,568 px. Refuse an empty rectangle with `BAD_ARGS`.
- **A shared `evaluate` helper** that turns `exceptionDetails` into `JS_ERROR`; each caller in `tools/page/` handles them itself.
