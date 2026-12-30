// computer screenshot and zoom: a JPEG of the visible part of the page, or of one region of it, in
// the frame that the model's coordinates use (../input/frame.ts). checkToolCall has already checked
// the tab and its URL.

import { limited, sendCdpCommand } from "../../cdp/cdp.js";
import { ToolError } from "../../shared/errors.js";
import type { Region, ToolImage } from "../../shared/protocol.js";
import { frameOf, zoomOf } from "../input/frame.js";

/** devicePixelRatio is the screen's scale times the zoom level (25% to 500% in Chrome). */
const MIN_DEVICE_PIXEL_RATIO = 0.25;
const MAX_DEVICE_PIXEL_RATIO = 10;
/** Chrome can wait for ever to draw a tab that nobody can see, and the calls behind it would too. */
const CAPTURE_LIMIT_MS = 10_000;

export interface Screenshot {
  /** Sent to the model as an image part, not as JSON text. */
  image: ToolImage;
  /** The image's size: the frame, or the enlarged region, times `scale`. */
  width: number;
  height: number;
  /** The full frame, which coordinates are always given in, whatever the scale. */
  frameWidth: number;
  frameHeight: number;
  /** With a region: image px per frame px, and a reminder of what coordinates are given in. */
  enlarged?: number;
  note?: string;
}

/**
 * A JPEG of the visible part of the page (not the browser window or the screen), at the frame's
 * size times `scale`. Measured fresh each call: scrolling and resizing change it.
 * With `region`, only that part, enlarged as zoomOf says. Chrome draws it again at that size, so
 * text is sharp; a canvas and iframes from other sites are only stretched.
 * To capture an area, or at another size, Chrome shows it that way in the tab for a moment: a person
 * watching sees a flash. Cropping a plain capture avoids it, but leaves small text unreadable.
 */
export async function captureViewport(
  tabId: number,
  scale = 1,
  region?: Region,
): Promise<Screenshot> {
  // The visible area in CSS px, and where the page is scrolled to.
  const { cssVisualViewport: view } = await sendCdpCommand(
    tabId,
    "Page.getLayoutMetrics",
  );
  const { result } = await sendCdpCommand(tabId, "Runtime.evaluate", {
    expression: "devicePixelRatio",
    returnByValue: true,
  });
  // The page can overwrite window.devicePixelRatio, and a tiny value would make Chrome render a
  // huge image (the clip scale divides by it). Clamped to what real screens and zoom levels give.
  const devicePixelRatio = Math.min(
    Math.max(Number(result.value) || 1, MIN_DEVICE_PIXEL_RATIO),
    MAX_DEVICE_PIXEL_RATIO,
  );
  // The size the model sees and clicks in: the visible area shrunk to fit MAX_FRAME_EDGE.
  const frame = frameOf(view.clientWidth, view.clientHeight);
  const { area, enlarged } = region
    ? zoomOf(frame, region)
    : {
        area: {
          x: 0,
          y: 0,
          width: view.clientWidth,
          height: view.clientHeight,
        },
        enlarged: 1,
      };
  // Image px per CSS px.
  const imageScale = frame.ratio * enlarged * scale;
  // Window px per CSS px: what the user set with Ctrl and + or -. Chrome reads the clip in window
  // px, but mouse events in CSS px, so a click must not be multiplied by it.
  const browserZoom = view.zoom ?? 1;
  const capture = sendCdpCommand(tabId, "Page.captureScreenshot", {
    format: "jpeg",
    quality: 80,
    // Chrome makes the image clip px x clip scale x the screen's scale. devicePixelRatio is the
    // screen's scale x browserZoom, so dividing by it gives CSS px x imageScale.
    clip: {
      x: (view.pageX + area.x) * browserZoom,
      y: (view.pageY + area.y) * browserZoom,
      width: area.width * browserZoom,
      height: area.height * browserZoom,
      scale: imageScale / devicePixelRatio,
    },
  });
  const { data } = await limited(capture, CAPTURE_LIMIT_MS).catch((error) => {
    if (error instanceof ToolError) {
      throw error;
    }
    throw new ToolError(
      "TIMEOUT",
      "The browser did not deliver the screenshot within 10 s. Try once more, or use read_page or get_page_text.",
    );
  });
  return {
    image: { data, mimeType: "image/jpeg" },
    width: Math.round(area.width * imageScale),
    height: Math.round(area.height * imageScale),
    frameWidth: frame.width,
    frameHeight: frame.height,
    ...(region && {
      enlarged: Math.round(enlarged * scale * 100) / 100,
      note: `Clicks and regions still use positions in the full ${frame.width}x${frame.height} frame, not in this image.`,
    }),
  };
}
