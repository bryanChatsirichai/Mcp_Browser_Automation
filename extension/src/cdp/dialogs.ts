// Native page dialogs: alert, confirm, prompt and the leave-page (beforeunload) dialog.
// An open dialog pauses the page's JavaScript, and every CDP call that needs the page (input,
// evaluate, screenshots) waits until it is answered, so the action that opened one never returns.
// As in Playwright MCP, the model decides: a tool is raced against a dialog opening and returns
// the dialog instead, other tools on that tab are refused, and handle_dialog answers it.
// Pure: cdp.ts feeds in Chrome's dialog events, so the tests can load this file.

import { ToolError } from "../shared/errors.js";

export interface OpenDialog {
  /** "alert", "confirm", "prompt" or "beforeunload". */
  type: string;
  /** Set by the page, so it is untrusted text; the relay fences it like any browser output. */
  message: string;
  /** prompt only: the text the page pre-fills. */
  defaultPrompt?: string;
}

const NOTE =
  "The page is paused on this dialog. Answer it with handle_dialog; until then, other tools on this tab fail with DIALOG_OPEN.";

/** Dialogs open now, by tab id. */
const openDialogs = new Map<number, OpenDialog>();
/** The tool racing a dialog on each tab; tools run one at a time, so there is at most one. */
const waiters = new Map<number, (dialog: OpenDialog) => void>();
/** How many dialogs each tab has opened, for dialogSince. */
const openedCounts = new Map<number, number>();

/** Page.javascriptDialogOpening: records the dialog and wakes the tool racing it, if any. */
export function dialogOpened(tabId: number, dialog: OpenDialog): void {
  openDialogs.set(tabId, dialog);
  openedCounts.set(tabId, (openedCounts.get(tabId) ?? 0) + 1);
  waiters.get(tabId)?.(dialog);
}

/**
 * A check that turns true once a dialog has opened on the tab after this call, even if it has
 * since been answered. Multi-key input uses it to stop: the action that opened the dialog is
 * abandoned, and its leftover keys must not land after the model has moved on.
 */
export function dialogSince(tabId: number): () => boolean {
  const before = openedCounts.get(tabId) ?? 0;
  return () => (openedCounts.get(tabId) ?? 0) !== before;
}

/** Answered by handle_dialog or the user, or no longer visible because the debugger detached. */
export function dialogClosed(tabId: number): void {
  openDialogs.delete(tabId);
}

export function openDialog(tabId: number): OpenDialog | undefined {
  return openDialogs.get(tabId);
}

/** Throws DIALOG_OPEN for a tab paused on a dialog: any tool needing the page would hang there. */
export function checkNoDialog(tabId: number): void {
  const dialog = openDialogs.get(tabId);
  if (dialog) {
    const article = dialog.type === "alert" ? "An" : "A";
    throw new ToolError(
      "DIALOG_OPEN",
      `${article} ${dialog.type} dialog ("${dialog.message}") is open on tab ${tabId}, and the page is paused until it is answered. ` +
        "Answer it with handle_dialog, or close the tab.",
    );
  }
}

/**
 * Runs the tool and returns its result, or { tabId, dialog, note } if a dialog opens on the tab
 * first. The tool is then abandoned, not stopped: once the dialog is answered it may finish, and
 * its result is dropped. The waiter is set before the tool starts, so no dialog is missed.
 */
export async function raceDialog(
  tabId: number,
  run: () => Promise<object>,
): Promise<object> {
  let onDialog!: (dialog: OpenDialog) => void;
  const opened = new Promise<OpenDialog>((resolve) => (onDialog = resolve));
  waiters.set(tabId, onDialog);
  try {
    const first = await Promise.race([
      run().then((data) => ({ data })),
      opened.then((dialog) => ({ dialog })),
    ]);
    return "dialog" in first
      ? { tabId, dialog: first.dialog, note: NOTE }
      : first.data;
  } finally {
    if (waiters.get(tabId) === onDialog) {
      waiters.delete(tabId);
    }
  }
}
