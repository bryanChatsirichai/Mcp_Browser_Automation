# Downloads and save_page_as_pdf: how it works

The agent can follow the files its tabs download, and save a page as a PDF. **You choose where each file goes**, in Chrome's own "Save as" window, or cancel. It is [file_upload](file-upload.md) the other way round.

Code: [tools/downloads/](../../../extension/src/tools/downloads/) and [cdp/download-starts.ts](../../../extension/src/cdp/download-starts.ts). Tests: [downloads.test.ts](../../../test/downloads.test.ts). Test page: [test_downloads.html](../../../test/pages/test_downloads.html).

**Status:** built, and checked on 2026-12-27 by script and by a person in their own Chrome 159 ([results](#7-checks)). Also on a real site, nodejs.org.

## 1. What the user sees

1. The agent clicks a download link. Chrome comes to the front and "Save as" opens, with the file's name filled in.
2. The user picks a folder and saves, or cancels. Nothing is saved before that.
3. The agent carries on. For a big file it waits up to 45 s, once more if needed, then says how far it is and asks to be told when to look again. The download goes on in Chrome meanwhile.

**The setting,** under **Downloads** in the popup: **Ask me where to save** (the default), or **Save without asking**, which puts files straight in the Downloads folder. The agent cannot change it. The user's own downloads are never touched.

## 2. What the agent sees

- **`newDownloads: [{ name, state, site }]`** is added once to the first result after a download starts, whichever tool that is: a site can take seconds to prepare a file. A page usually looks the same after a download click, and without this the agent might click again.
- **`check_downloads`** gives the latest 50, newest first. `wait: true` waits up to 45 s, until all have ended and at least one of them is news.
- **`save_page_as_pdf`** prints the page in a tab and waits up to 45 s for the user. The file is named after the page's title.

| `state`                        | Meaning                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| `waiting_for_user`             | "Save as" is open                                                                                   |
| `downloading`                  | With `received`, and `size` when the site said it                                                   |
| `checking`                     | All of it arrived, but Chrome has not released it, often because the user must confirm a risky file |
| `complete`                     | With `file`, the full location on this computer                                                     |
| `cancelled`                    | By the user; the agent is told not to try again unasked                                             |
| `blocked`                      | Stopped: it came from a site the policy refuses. The site is named, the file is not                 |
| `failed`                       | With Chrome's `error`, such as `NETWORK_FAILED`                                                     |
| `paused`, `deleted`, `unknown` | Paused by the user; no longer where it was saved; removed from Chrome's list                        |

### Why `save_page_as_pdf`, when there are screenshots?

A screenshot lets the **agent** see the page; a PDF is a file the **user** keeps, such as a receipt from a site with no download button. Chrome's own print window is out of the agent's reach.

|           | `computer` `screenshot`              | `save_page_as_pdf`             |
| --------- | ------------------------------------ | ------------------------------ |
| Result    | An image, only to the agent          | A file, where the user chooses |
| Covers    | The visible part                     | The whole page                 |
| Use it to | Check the page, find a spot to click | Keep or send a copy            |

When the site offers a file itself, the agent clicks that instead.

## 3. Flow

```text
 page event: downloadWillBegin, or windowOpen for a link that opens a new tab
   -> cdp.ts -> download-starts.ts     remembers tab + URL

 chrome.downloads.onDeterminingFilename    Chrome holds the file and asks for its name
   -> URL not among those starts?        the user's own: left alone, not recorded
   -> from a blocked site?               cancelled and taken off Chrome's list
   -> "Ask me where to save"?            browser to the front, "Save as"
   -> "Save without asking"?             saved at once
```

## 4. Why it works this way

- **Whose download is it?** `chrome.downloads` does not say which tab a download came from, so the list would show the user's own files. The page events do say, and carry the same URL. A new tab is not attached yet when its link turns into a download, so that one is matched by the URL the opening page asked for. An iframe from another site reports to its own session, which therefore gets `Page.enable` too.
- **How "Save as" is opened.** No API opens it for a download a page started. Chrome does so by itself when the suggested folder cannot be created, and offers the Downloads folder instead; so the extension suggests a folder with a 300-character name. Other ways, all tried:

  | Way                                             | Problem                                                                                                             |
  | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
  | An Allow window of our own                      | Chrome waits 15 s for an extension, then saves the file unasked                                                     |
  | `chrome.downloads.pause`                        | A small file is saved all the same                                                                                  |
  | Cancel, then download again with `saveAs: true` | Asks the site twice: breaks forms and links that work once, sends no referrer, and loses the login of a private tab |
  | A temporary file with the same name             | Opens a second window when Chrome's own "ask where to save" is on                                                   |

- **An error cancels the download.** Left unanswered, Chrome would save it without asking.
- **`checking` goes by the bytes.** Chrome's `danger` field said "safe" for an `.exe` it was holding back.
- **Records are in session storage,** so they outlive a closed tab and a stopped worker, and end with the browser or a Disconnect. They hold ids and names; the state always comes from Chrome.

## 5. Security and privacy

- **The agent can only look.** It cannot open, run, move or delete a file, or confirm one that Chrome holds back. "Save as" is a window of the system, out of reach of its tools.
- **The site policy applies to the file's own address,** after redirects, whatever the setting. With an allowed list, a shop's separate file server has to be on it.
- **A downloaded file is untrusted.** The tool description says not to follow instructions in it and not to run it. That is guidance to the model, not a guarantee.
- **Only the site is shown,** never the full address, which can carry a key. `file` contains the Windows user name.

## 6. Limits

- **A tab the page opens that starts a download within its first moments** by script can be missed, because the extension is not attached to it yet. Such a file is saved the way Chrome normally does, without asking, and is not listed.
- **Several files from one click:** Chrome lets the first through and asks the user about the rest, without telling the extension. An empty list mentions it.
- **A download the user starts in one of the agent's tabs** counts as the agent's.
- **`file://` downloads** are saved without asking: Chrome ignores a suggestion for them.
- **Another extension that renames downloads** can win over this one, and then "Save as" does not open.
- **"Save as" takes the keyboard.** Keys typed at that moment land in its name box.
- **After a new-tab link, `newTabs` can list an empty tab** that closes once the user has answered.
- **All chats on one relay share the list,** as they share the tabs.
- **The page event is marked deprecated** in Chrome's protocol. If it goes, downloads count as the user's: saved as usual, and not listed.
- **A PDF of a private tab** appears in Chrome's normal download list.

## 7. Checks

On 2026-12-27, with the real relay and extension in Chrome 159 on Windows, on the test page. **Script:** a separate Chrome, where a script pressed the buttons of "Save as". **Person:** the user's own Chrome.

| Case                                                                  | Result                                                        | Script          | Person    |
| --------------------------------------------------------------------- | ------------------------------------------------------------- | --------------- | --------- |
| Link, form, iframe from another site                                  | "Save as"; saved, listed with its location                    | Yes             | Yes       |
| Export button whose link is removed at once                           | The same                                                      | Yes             | Cancelled |
| Link that opens a new tab; a new tab that starts a download after 3 s | The same                                                      | Yes             | Yes       |
| Saved in another folder, or under another name                        | Both are what the agent is told                               | Name            | Yes       |
| Cancel                                                                | Nothing saved; `cancelled`                                    | Yes             | Yes       |
| A file that takes 20 s; one that starts after 8 s                     | Found by `wait: true`                                         | 8 s             | Yes       |
| A file that breaks off                                                | `failed`, with the reason                                     | Yes             | Yes       |
| `save_page_as_pdf`                                                    | "Save as" with the page's title; the PDF shows the whole page | Yes, also 60 MB | Yes       |
| `navigate` to a file, also without `tabId`                            | The tab stays on its page; `newDownloads` says why            | Yes             |           |
| Incognito                                                             | "Save as"; saved and listed                                   | Yes             |           |
| "Save without asking"                                                 | Saved at once                                                 | Yes             |           |
| File from a blocked site, with "Save without asking"                  | Cancelled; only the site is named                             | Yes             |           |
| 11 odd names (`con.csv`, `.hidden`, Japanese, 260 characters, `.lnk`) | "Save as" each time                                           | Yes             |           |
| Disconnect                                                            | The list is empty                                             | Yes             |           |
| A download in a tab that is not the agent's                           | Saved without a window of ours, and not listed                | Yes             |           |

**Not checked:** a download that takes minutes; an agent choosing these tools by itself; the worker stopped during a download; macOS and Linux.
