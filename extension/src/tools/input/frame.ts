// The frame: the pixel space of screenshots, and of every coordinate the model sends.
// Pure arithmetic with no `chrome`, so tests can load it.
//
//   device px = CSS px x devicePixelRatio   what the screen has
//   CSS px                                  what CDP clips and input events use
//   frame px  = CSS px x ratio              what the model sees and sends

import { ToolError } from "../../shared/errors.js";
import type { Region } from "../../shared/protocol.js";

/**
 * Longest frame edge in px, taken from Anthropic's vision docs (resolution and token cost):
 * https://platform.claude.com/docs/en/build-with-claude/vision#resolution-and-token-cost
 */
export const MAX_FRAME_EDGE = 1568;

/** Above 4x, text that was too small to read gains little, and the image costs more tokens. */
const MAX_ENLARGE = 4;
/** Keeps a zoom image within the 1,568 image tokens (same docs) above which older models shrink it. */
const MAX_ZOOM_PIXELS = 1_150_000;

export interface Frame {
  /** Frame px per CSS px; at most 1, so a small viewport is never enlarged. */
  ratio: number;
  width: number;
  height: number;
}

/** The frame for a CSS viewport: scaled so its longer edge is at most MAX_FRAME_EDGE. */
export function frameOf(cssWidth: number, cssHeight: number): Frame {
  const ratio = Math.min(1, MAX_FRAME_EDGE / Math.max(cssWidth, cssHeight));
  return {
    ratio,
    width: Math.round(cssWidth * ratio),
    height: Math.round(cssHeight * ratio),
  };
}

/**
 * A frame point (from the model) as a CSS point (for input events).
 * Throws BAD_ARGS for a point outside the frame, naming the frame's size.
 */
export function toCss(
  frame: Frame,
  x: number,
  y: number,
): { x: number; y: number } {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
    throw new ToolError(
      "BAD_ARGS",
      `(${x}, ${y}) is outside the ${frame.width}x${frame.height} frame. ` +
        "Give coordinates in the full frame, even for a screenshot taken with scale below 1.",
    );
  }
  return { x: x / frame.ratio, y: y / frame.ratio };
}

/**
 * What a zoom on `region` captures: the region in CSS px from the viewport's corner, and the image
 * px per frame px, 4 or less. Unlike a point for toCss, a region may end on the frame's edge.
 * Throws BAD_ARGS for an empty region or one that is not inside the frame.
 */
export function zoomOf(
  frame: Frame,
  [x0, y0, x1, y1]: Region,
): {
  area: { x: number; y: number; width: number; height: number };
  enlarged: number;
} {
  const inFrame = x0 >= 0 && y0 >= 0 && x1 <= frame.width && y1 <= frame.height;
  if (!inFrame || x0 >= x1 || y0 >= y1) {
    throw new ToolError(
      "BAD_ARGS",
      `The region [${x0}, ${y0}, ${x1}, ${y1}] is empty or not inside the ${frame.width}x${frame.height} frame. ` +
        "Give its top-left corner, then its bottom-right one. If your last screenshot had another frame size, take a new one.",
    );
  }
  const width = x1 - x0;
  const height = y1 - y0;
  return {
    area: {
      x: x0 / frame.ratio,
      y: y0 / frame.ratio,
      width: width / frame.ratio,
      height: height / frame.ratio,
    },
    enlarged: Math.min(
      MAX_ENLARGE,
      MAX_FRAME_EDGE / Math.max(width, height),
      Math.sqrt(MAX_ZOOM_PIXELS / (width * height)),
    ),
  };
}
