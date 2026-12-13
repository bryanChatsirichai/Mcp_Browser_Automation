// computer screenshot: a JPEG of the visible part of the page, in the frame that the model's
// coordinates use (../input/frame.ts). checkToolCall has already checked the tab and its URL.

import { sendCdpCommand } from "../../cdp/cdp.js";
import type { ToolImage } from "../../shared/protocol.js";
import { frameOf } from "../input/frame.js";

/** devicePixelRatio is the screen's scale times the zoom level (25% to 500% in Chrome). */
const MIN_DEVICE_PIXEL_RATIO = 0.25;
const MAX_DEVICE_PIXEL_RATIO = 10;

export interface Screenshot {
  /** Sent to the model as an image part, not as JSON text. */
  image: ToolImage;
  /** The image's size: the frame times `scale`. */
  width: number;
  height: number;
  /** The full frame, which coordinates are always given in, whatever the scale. */
  frameWidth: number;
  frameHeight: number;
}

/**
 * A JPEG of the visible part of the page (not the browser window or the screen), at the frame's
 * size times `scale`. Measured fresh each call: scrolling and resizing change it.
 */
export async function captureViewport(
  tabId: number,
  scale = 1,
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
  const { data } = await sendCdpCommand(tabId, "Page.captureScreenshot", {
    format: "jpeg",
    quality: 80,
    // Chrome makes the image CSS px x clip scale x devicePixelRatio (measured at a scale
    // factor of 2), so divide by devicePixelRatio or HiDPI screens get double-size images.
    clip: {
      x: view.pageX,
      y: view.pageY,
      width: view.clientWidth,
      height: view.clientHeight,
      scale: (frame.ratio * scale) / devicePixelRatio,
    },
  });
  return {
    image: { data, mimeType: "image/jpeg" },
    width: Math.round(frame.width * scale),
    height: Math.round(frame.height * scale),
    frameWidth: frame.width,
    frameHeight: frame.height,
  };
}
