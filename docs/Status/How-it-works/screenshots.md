# Screenshots and `zoom`: how they work

`computer` `screenshot` returns a JPEG of the visible part of the page. `zoom` returns one region of it, drawn again larger, for text that is too small to read in the screenshot.

Code: `captureViewport` in [screenshot.ts](../../../extension/src/tools/page/screenshot.ts), and the arithmetic in [frame.ts](../../../extension/src/tools/input/frame.ts). Tests: `frame`, `zoom`.

## 1. The frame

Everything the model sees and sends uses one pixel space, the **frame**: the visible page, shrunk so that its longer edge is at most 1,568 px (from Anthropic's vision documentation). A small window is never enlarged.

```text
 device px = CSS px × devicePixelRatio     what the screen has
 CSS px                                    what mouse events use
 frame px  = CSS px × ratio                what the model sees and sends
             ratio = 1568 / longer edge, at most 1
```

Example: a window of 1920 × 1080 CSS px has ratio 0.8167, so its frame is 1568 × 882. A click at (784, 441) in the frame lands at (960, 540) on the page.

`scale` makes the image smaller, but coordinates stay in the full frame. A point outside the frame is refused with `BAD_ARGS`.

## 2. Taking the picture

The page is measured again on every call, because scrolling and resizing change it.

1. `Page.getLayoutMetrics` gives the visible size, the scroll position and the browser zoom.
2. `devicePixelRatio` is read from the page. A page can overwrite it, and a tiny value would make Chrome draw a huge image, so it is held between 0.25 and 10.
3. `Page.captureScreenshot` takes the area. Chrome reads that area in window px, so it is multiplied by the browser zoom. Mouse events take CSS px and are not.

## 3. `zoom`

`region` is `[x0, y0, x1, y1]` in the full frame. Chrome draws the region again at the larger size, so text is sharp.

- **Size:** 4 times the frame, or less to stay within 1,568 px and 1.15 megapixels, above which older models shrink the image.
- **A region that is empty or not inside the frame is refused,** not trimmed. After a resize the model's numbers are out of date, and a picture of the wrong place would look like a success.

## 4. Limits

- **A canvas and iframes from other sites** get larger but stay soft, because Chrome draws them elsewhere.
- **The tab flashes** for about 33 ms (at most 88 ms measured) when someone is looking at it: Chrome shows the area that way in the tab for a moment. A screenshot with `scale` below 1, or on a high-resolution screen, does the same. Cropping a plain picture would not flash, but then `8B6S5` in 6 px text reads as `8B8S5`.
- **Text in a picture is not fenced,** so the model gets it without the "untrusted" label.

## 5. Checks

With `node test/server.ts` running, on [test_zoom.html](../../../test/pages/test_zoom.html) at `http://127.0.0.1:8123`:

| Check                                                          | Expected                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `screenshot`                                                   | Longer edge at most 1,568 px; the result reports the same size                    |
| `screenshot` with `scale: 0.5`                                 | Half the width; still reports the full frame                                      |
| `screenshot` of a tab behind another                           | Not blank                                                                         |
| `zoom` on the picture, also in a tab behind another            | The serial number is sharp; the page's count of resizes and scrolls does not rise |
| A click on "Confirm" after the zoom, at its place in the frame | Works                                                                             |
| Browser zoom at 80% and 150%, on a scrolled page               | A click hits what the screenshot shows there; `zoom` shows the region asked for   |
| In a new chat: "what is the serial number in the picture?"     | The agent zooms by itself: 8B6S5-0147-Q                                           |
| A high-resolution screen                                       | The image is not twice the frame size                                             |

What was run is in [Status](../README.md#in-chrome).
