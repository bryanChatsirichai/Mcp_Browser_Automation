# file_upload: how it works

`file_upload` puts one of the user's files into an upload button on a page, such as a CV in a job form. **The user picks the file** in Chrome's own file window. The agent opens that window, waits, and is told which file was chosen.

Code: [file-upload.ts](../../../extension/src/tools/input/file-upload.ts) and its page scripts in [injected/file-pick.ts](../../../extension/src/tools/input/injected/file-pick.ts). Tests: [file-upload.test.ts](../../../test/file-upload.test.ts). Test page: "File uploads" on [test_form.html](../../../test/pages/test_form.html).

**Status:** built, checked in Chrome on 2026-12-25, and inside iframes on 2026-12-27 ([results](#7-checks)). Not yet used on a real site.

## The idea in four lines

1. **Look first:** the tool clicks the upload button with the file window held back, to learn whether the click opens one and for which upload box.
2. **Ask the user:** only then does it bring the tab to the front and open Chrome's file window.
3. **Wait, but not forever:** two waits of 45 s. After that the agent tells the user in the chat; the file window stays open.
4. **Report what was picked:** the result comes from the upload box at the moment the user answers, so the agent never says a file was added when it was not.

## 1. What the user sees

| Time                 | What happens                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 0 s                  | Chrome comes to the front and its file window opens. The user picks a file, or presses Cancel.                     |
| Up to about 90 s     | The agent waits, and carries on as soon as the user answers.                                                       |
| About 90 s           | The agent says in the chat that the file window is still open, asks the user to say when they are done, and stops. |
| Any time later       | The user picks the file and the site receives it as usual.                                                         |
| The user says "done" | The agent calls the tool again, which returns the file at once.                                                    |

After the agent has stopped it does not notice the file by itself, so the user has to say "done". A site may log the user out or reset its form during a long wait. Some sites send the file as soon as it is picked, before any Submit button is pressed.

## 2. What the agent sees

**Input:** `tabId` and `ref`, the upload button or box from `read_page` or `find`. There is no path.

| Result                                                 | Meaning                                                                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `{ tabId, status: "chosen", files: [{ name, size }] }` | What the user picked: the first 50 files, with a note when there are more                                       |
| `{ tabId, status: "cancelled", note }`                 | The user cancelled. `files` lists what the box still holds from before, if anything.                            |
| `{ tabId, status: "waiting", note }`                   | The window is still open. After the first wait the note says to call again; after the second, to tell the user. |
| `{ …, ref, note }`                                     | The result is for a window opened earlier, for another ref                                                      |
| Error `NO_FILE_WINDOW`                                 | The click opened no file window the tool can use ([limits](#5-limits)), or the browser would not open one       |
| Error `PAGE_CHANGED`                                   | The page navigated while the window was open, or at once on the pick, so what the user picked is unknown        |

Calling again while the window is open keeps waiting on the same window; it does not click or open a second one. The tool description tells the agent to use this tool rather than a click on an upload button, never to search for a file or guess one, and not to reopen the window after a cancel unless the user asks.

## 3. Flow of one call

```text
runTool ─► checkToolCall          tab group, site policy, open dialog (as for every tool)
  │
  ├─ file window already opened on this page? ─► go on waiting (step 4)
  │
  ├─ 1. look     hold file windows back, click the ref
  │              Chrome says which upload box it was for
  │              nothing within 1 s ─► NO_FILE_WINDOW; the tab was never brought forward
  │
  ├─ 2. front    bring the tab and its window to the front
  │              is the page really visible? no ─► minimise and restore the window
  │              still no ─► NO_FILE_WINDOW: the user must click the browser window
  │
  ├─ 3. open     showPicker() on that same upload box ─► Chrome's file window
  │
  └─ 4. wait     up to 45 s, looking every 0.2 s ─► chosen, cancelled or waiting
```

- **Why look first.** The user is interrupted only when there is a file to pick. It also finds the real upload box behind a styled button, even one the page creates only when clicked.
- **Why "really visible".** For a page the user cannot see, Chrome opens no file window and tells the page that the user cancelled. And while the user works in another app, Windows does not let Chrome come forward when it asks to; restoring a minimised window does work, and the window keeps its size. The extension normally tells every page that it is visible (focus emulation), so that is turned off while it checks.
- **A refusal is not a cancel.** A file window that ends within 0.25 s was refused by the browser, for example by a company policy, so it is reported as `NO_FILE_WINDOW`.
- **Why `showPicker()`.** It opens the window without a second click, which could run the site's own code twice.
- **The record of the open window is on the page,** in the extension's isolated world, where the page cannot see or change it. So it survives when Chrome stops the extension's worker during a long wait. It is written before the page's own handler runs, because many pages empty the box at once.
- **After the pick,** the call goes through [auto-wait](auto-wait.md) like other actions. If the page answers with an alert such as "File too large", the call returns that [dialog](dialogs.md), and the next `file_upload` call returns the pick.
- **An upload button in an iframe** works the same way; the box and the record are then the iframe's.

## 4. Security and privacy

- **Nothing is sent without the user picking it.** The tool takes no path, so an instruction hidden in a page cannot make the agent choose a file. Picking is the approval, so there is no setting.
- **The agent learns only the name and size** of the chosen file. Once the file is on the page, the page may show its contents.
- **The site policy applies** as for every tool.
- **The log** says how many files were chosen, never their names.

## 5. Limits

Not supported:

- areas where a file can only be dragged in;
- the newer file window some web apps use (`showOpenFilePicker`);
- a step in `browser_batch`, which would stand still until the user answers.

Also:

- **The user has to be there,** and other calls wait during each 45 s wait, because the extension runs one call at a time.
- **An orphaned file window.** Chrome leaves the file window open when the page navigates or the tab closes; a file picked there goes nowhere.
- **A page that leaves at once on the pick,** within 0.2 s, gives `PAGE_CHANGED`, although the page may well have the file. The message tells the agent to look.
- **A dialog that opens a moment after the pick,** while the call waits for the page to settle, is returned instead of the pick, which is then lost.
- **A lost first click.** Right after the first page load in a browser that has just started, the page can miss a click, and the tool then reports `NO_FILE_WINDOW`. Plain `computer` clicks are lost there too; the cause is not known.

## 6. Design choices

| Choice                         | Instead of              | Why                                                                                                                                                                                                             |
| ------------------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The user picks the file        | The agent passes a path | No paths to check: nearly all the risk is there. Playwright MCP and Chrome DevTools MCP have the agent pass paths.                                                                                              |
| Two waits of 45 s              | One wait of 90 s        | Some clients end any call after 60 s; [Cursor's CLI does](https://forum.cursor.com/t/acp-mcp-client-should-reset-json-rpc-tool-call-timeout-on-notifications-progress-or-honour-resettimeoutonprogress/160548). |
| Stop after 90 s, tell the user | Wait longer, or give up | A longer wait blocks the browser. Giving up could leave a form without its file.                                                                                                                                |
| Bring the tab forward at once  | Ask in the chat first   | The user asked for the upload, so they expect it. Nothing is sent until they pick.                                                                                                                              |

## 7. Checks

On [test_form.html](../../../test/pages/test_form.html), 2026-12-25, Chrome 159 on Windows. All as expected.

**By script, in a throwaway Chrome:**

| Case                                                                           | Result                                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Styled button, from a tab behind another, with the window covered or minimised | The window comes forward at its old size; the file is returned       |
| Plain upload box; two files; a 3 GB file; a page that empties the box at once  | Names and sizes returned                                             |
| Cancel, with a file already in the box                                         | `cancelled`, listing the file still there                            |
| No answer, twice                                                               | `waiting` after 45 s each, the second with the note to tell the user |
| File picked later, after Chrome had stopped the extension's worker             | Returned at once by the next call; no second file window             |
| The page shows an alert on the pick                                            | The dialog is returned; the next call returns the file               |
| "Drop files here only"; `showOpenFilePicker`                                   | `NO_FILE_WINDOW`; the tab stays behind                               |
| The page leaves in its own handler for the pick, or while the window is open   | `PAGE_CHANGED`                                                       |
| The page keeps no reference to the box, and memory is cleaned up               | The file is still returned                                           |

**By a person, in their own Chrome, with the calls sent to the relay by script:** one file and four files, picked in seconds; a pick after 45 s, during the second wait; three files picked after 90 s, returned at once by the next call; Cancel; and the refusals. The page listed the same names and sizes.

**In iframes,** on [test_iframe.html](../../../test/pages/test_iframe.html), 2026-12-27: by script in a same-site, an other-site and a nested iframe, and by a person in an other-site one. The file reached the iframe each time.

**Still to check:** the agent choosing `file_upload` by itself, a real site, an incognito window, "Allow access to file URLs" turned off, macOS and Linux, and a box that takes a whole folder.

## 8. Not built: the user names the file

The user would give the exact location in the chat ("Upload `C:\Users\me\Docs\cv.pdf`") and the agent would pass it to the tool. Left out for now, because picking covers the need. Agreed if it is built:

- An **Allow window** shows the file and the site for every upload, like the one for [JavaScript](javascript-approval.md). It is what protects the user, since the tool cannot see the chat and so cannot check that the user really named the file.
- A popup setting with two choices, **Never** and **Ask me first**. There is no "Always allow".
- The relay checks every path first. Chrome does not: it accepts a missing file, or a folder, as an empty file without an error.

Still to decide: which folders are allowed and where that list is set, how files such as `.env` are refused (a proposal is in steps 9.11 and 9.12 of the [build guide](../../Build-guide/step-09-files.md)), and what the Allow window shows.
