// The page side of file_upload. file-upload.ts sends these functions' source and runs it in the
// extension's isolated world (wait/world.ts), so the page can neither see nor change it. The record
// of the file window is kept there too: Chrome can stop the extension's worker during a long wait.
// Design: docs/Status/How-it-works/file-upload.md.
//
// Like every file in injected/: each function must use nothing from outside itself, not even a
// constant from this file, as only its source reaches the page; types are fine, since the
// compiler removes them. No chrome calls, so the tests can load this file.

export interface PickedFile {
  name: string;
  size: number;
}

export interface PickState {
  /** "none": no file window was opened on this page, or its outcome was already reported. */
  state: "none" | "open" | "chosen" | "cancelled";
  /** The ref the file window was opened for. */
  ref: string;
  /** How long the file window has been open, or was. */
  ms: number;
  /** The first 50 files the box held when the user answered. */
  files: PickedFile[];
  /** How many files it held in all. */
  fileCount: number;
}

type World = typeof globalThis & { mcpPick?: PickState & { openedAt: number } };

/**
 * Opens Chrome's file window for the upload box `this` and records its outcome for readPick.
 * Returns the error's text when the browser refuses. Must be called with a user gesture.
 */
export function openPicker(
  this: HTMLInputElement,
  ref: string,
): string | undefined {
  const openedAt = performance.now();
  const pick: NonNullable<World["mcpPick"]> = {
    state: "open",
    ref,
    ms: 0,
    files: [],
    fileCount: 0,
    openedAt,
  };
  const settle = (event: Event) => {
    // A page can send its own change event; only the browser's is trusted.
    if (!event.isTrusted || pick.state !== "open") {
      return;
    }
    const files = [...(this.files ?? [])];
    pick.state =
      event.type === "change" && files.length > 0 ? "chosen" : "cancelled";
    pick.ms = performance.now() - openedAt;
    pick.files = files.slice(0, 50).map(({ name, size }) => ({ name, size }));
    pick.fileCount = files.length;
  };
  // Capture, to run before the page's own handler, which often empties the box.
  this.addEventListener("change", settle, { capture: true });
  this.addEventListener("cancel", settle, { capture: true });
  try {
    this.showPicker();
  } catch (error) {
    return String(error);
  }
  (globalThis as World).mcpPick = pick;
  return undefined;
}

/** The page's record of its file window. With `forget`, an outcome is then forgotten. */
export function readPick(forget: boolean): PickState {
  const world = globalThis as World;
  const pick = world.mcpPick;
  if (!pick) {
    return { state: "none", ref: "", ms: 0, files: [], fileCount: 0 };
  }
  if (pick.state === "open") {
    pick.ms = performance.now() - pick.openedAt;
  } else if (forget) {
    delete world.mcpPick;
  }
  const { state, ref, ms, files, fileCount } = pick;
  return { state, ref, ms, files, fileCount };
}

/** Whether the user can see the page: "visible" or "hidden". */
export function visibility(): string {
  return document.visibilityState;
}

/** The functions' source, as sent to the page. */
export const OPEN_PICKER = openPicker.toString();
export const READ_PICK = readPick.toString();
export const VISIBILITY = visibility.toString();
