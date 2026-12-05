import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkNoDialog,
  dialogClosed,
  dialogOpened,
  dialogSince,
  openDialog,
  raceDialog,
} from "../extension/dist/cdp/dialogs.js";

// The module keeps one record per tab, so each test uses its own tab ids.
const confirmDialog = { type: "confirm", message: "Delete this?" };
const never = () => new Promise<object>(() => {});

test("raceDialog returns the tool's own result when no dialog opens", async () => {
  assert.deepEqual(await raceDialog(1, async () => ({ tabId: 1 })), {
    tabId: 1,
  });
});

test("raceDialog returns the dialog when one opens on the tab first, and records it", async () => {
  const result = raceDialog(2, never);
  dialogOpened(2, confirmDialog);
  const data = (await result) as { tabId: number; dialog: object };
  assert.equal(data.tabId, 2);
  assert.deepEqual(data.dialog, confirmDialog);
  assert.deepEqual(openDialog(2), confirmDialog);
});

test("raceDialog ignores a dialog on another tab", async () => {
  const result = raceDialog(3, async () => {
    dialogOpened(4, confirmDialog);
    return { tabId: 3 };
  });
  assert.deepEqual(await result, { tabId: 3 });
});

test("raceDialog passes on the tool's error", async () => {
  await assert.rejects(
    raceDialog(5, async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
});

test("dialogSince turns true once a dialog opens on that tab, and stays true after it closes", () => {
  dialogOpened(7, confirmDialog); // an older dialog does not count
  dialogClosed(7);
  const interrupted = dialogSince(7);
  assert.equal(interrupted(), false);
  dialogOpened(8, confirmDialog);
  assert.equal(interrupted(), false);
  dialogOpened(7, confirmDialog);
  dialogClosed(7);
  assert.equal(interrupted(), true);
});

test("checkNoDialog refuses a tab with an open dialog until it closes", () => {
  dialogOpened(6, confirmDialog);
  assert.throws(
    () => checkNoDialog(6),
    (error: { code: string; message: string }) =>
      error.code === "DIALOG_OPEN" &&
      error.message.includes("Delete this?") &&
      error.message.includes("handle_dialog"),
  );
  dialogClosed(6);
  assert.equal(openDialog(6), undefined);
  checkNoDialog(6);
});

test('checkNoDialog says "An alert"', () => {
  dialogOpened(9, { type: "alert", message: "Saved!" });
  assert.throws(() => checkNoDialog(9), /^ToolError: An alert dialog/);
});
