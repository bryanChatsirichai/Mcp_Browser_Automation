# MCP Browser Automation

Let an AI agent, such as Claude Code, use **the Chrome or Edge you already have open**: read pages, click, type, fill in forms, take screenshots and download files.

Most automation tools start a separate, empty browser, so everything behind your logins is out of reach. This one works in your own browser, in a tab group of its own beside your normal tabs. It contains no AI model and needs no API key: it only connects your agent to your browser.

- **Good for:** research behind a login, repetitive forms, testing your own web app, getting data out of pages you can see.
- **Not for:** banking, admin consoles or anything where a mistake is costly. The agent acts with your logins, and a web page can try to trick it. Read [Safety](#safety) before you start.

## How it works

```text
  Claude Code              Relay                    Extension                 Your browser
 +------------+  HTTP  +------------+  WebSocket  +----------------+  CDP  +---------------+
 | decides    | -----> | passes the | ----------> | checks it, and | ----> | "MCP Browser" |
 | what to do | <----- | call on    | <---------- | carries it out | <---- | tab group     |
 +------------+        +------------+             +----------------+       +---------------+
```

| Part          | What it is                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| **Relay**     | A small Node server on your computer. It speaks MCP, the protocol that agents use for tools                     |
| **Extension** | Runs in your browser. It checks each call against your settings, then acts on the page                          |
| **CDP**       | The Chrome DevTools Protocol, which Chrome's own developer tools use. The extension clicks and reads through it |

For example, when the agent calls `navigate { url: "example.com" }`:

1. The relay checks the arguments and passes the call to the extension.
2. The extension checks that the tab is the agent's and that you allow the site.
3. It loads the page and waits until it is ready.
4. The relay returns the result, marked as untrusted page content.

The relay is needed because an extension cannot accept connections itself. It can only open one, so it connects to the relay.

## Setup

You need [Node.js](https://nodejs.org) 22.18 or newer, Chrome or Edge 125 or newer, and an MCP client. These steps use Claude Code.

**1. Download and build**

```sh
git clone https://github.com/bryanChatsirichai/Mcp_Browser_Automation.git
cd Mcp_Browser_Automation
npm install
npm run build
```

**2. Add the extension to your browser**

1. Open `chrome://extensions`, or `edge://extensions` in Edge.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder of this project.

It appears as **Browser Bridge**.

**3. Start the relay,** and leave this terminal open

```sh
npm run relay
```

It is ready when it prints `listening on http://127.0.0.1:8787/mcp`.

**4. Connect the browser**

Click the Browser Bridge icon and press **Connect**. The popup changes to **Connected**.

**5. Add it to Claude Code,** in another terminal

```sh
claude mcp add --scope user --transport http browser http://127.0.0.1:8787/mcp
```

For another MCP client, give it the address `http://127.0.0.1:8787/mcp` (Streamable HTTP).

**6. Try it**

Start a new Claude Code session and ask:

> Open example.com in my browser and tell me what the page says.

A new window opens with an orange **MCP Browser** tab group, and the agent answers from the page. Chrome shows a "started debugging this browser" bar while the agent works. That is normal.

### Next time

Steps 1, 2 and 5 are done once. After that, only start the relay with `npm run relay`. The extension reconnects by itself, and if your browser is closed, the relay starts Chrome when the agent needs it.

### If something does not work

| What you see                                | What to do                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The extension does not load                 | Run `npm run build` first, and choose the `extension` folder, not the whole project               |
| The popup says "Relay not responding"       | Start the relay. The popup reconnects by itself                                                   |
| The popup says "Taken over"                 | Another browser or profile is using the relay. Press **Reconnect** to take it back                |
| The agent says that no browser is connected | Open the popup and press **Connect**                                                              |
| The agent does not see the tools            | Check that the relay is running, then type `/mcp` in Claude Code and reconnect                    |
| The relay says that the port is in use      | It may already be running in another terminal. Otherwise set another port ([Settings](#settings)) |

## Tools

Your agent picks these by itself. You only say what you want done.

| For            | Tool                                             | What it does                                                                    |
| -------------- | ------------------------------------------------ | ------------------------------------------------------------------------------- |
| Tabs           | `tabs_list`, `tab_open`, `tab_close`             | Lists, opens and closes tabs in the agent's group                               |
|                | `navigate`                                       | Opens a URL, or goes back or forward                                            |
| Reading        | `get_page_text`                                  | Reads the page's text                                                           |
|                | `read_page`                                      | Lists the page's buttons, links and fields, each with a `ref` to act on         |
|                | `find`                                           | Searches the page for a few words                                               |
| Acting         | `computer`                                       | Takes screenshots, zooms, clicks, drags, types, presses keys, scrolls and waits |
|                | `form_input`                                     | Sets dropdowns, checkboxes, radio buttons, dates, times and sliders             |
|                | `handle_dialog`                                  | Answers the page's pop-up messages, such as "Are you sure?"                     |
|                | `browser_batch`                                  | Runs up to 20 steps in one call                                                 |
| Files          | `file_upload`                                    | Opens the file window; **you** pick the file                                    |
|                | `check_downloads`, `save_page_as_pdf`            | Follows downloads and saves a page as PDF; **you** choose where                 |
| For developers | `javascript_tool`                                | Runs JavaScript in the page, after you allow it                                 |
|                | `read_console_messages`, `read_network_requests` | Reads the page's console and network requests, with secrets hidden              |

**What it cannot do:** use a separate pop-up window such as "Sign in with Google" (it asks you to complete it), or show the console and network requests of embedded pages (iframes) from other sites. More in the [tool roadmap](docs/Status/tool-roadmap.md).

## Settings

In the popup:

| Section              | Setting                                                                                      | Default                 |
| -------------------- | -------------------------------------------------------------------------------------------- | ----------------------- |
| Site access          | Sites the agent may not use, or the only ones it may use. Allow `file://` URLs               | Every site; no files    |
| Run code on websites | Whether the agent may run JavaScript: Never, Ask me first, Always allow                      | Ask me first            |
| Downloads            | Ask me where to save, or Save without asking                                                 | Ask me where to save    |
| Advanced             | Where agent tabs open: my main window, a separate window, or incognito (without your logins) | Separate window         |
| Advanced             | The relay's URL                                                                              | `http://127.0.0.1:8787` |

As environment variables, when you start the relay:

| Variable         | What it does                                                                                                  | Default                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `PORT`           | The relay's port. If you change it, also change the relay URL in the popup and the address in your MCP client | `8787`                   |
| `BROWSER_LAUNCH` | The command that starts the browser when none is connected, for example for Edge. `off` turns this off        | Chrome for your platform |

## Safety

**What protects you**

- **Only its own tabs.** The agent cannot touch tabs outside its "MCP Browser" group.
- **Your site lists.** They are checked before every call. Addresses that hand out cloud credentials are always blocked.
- **Only this computer.** The relay refuses other machines and web pages.
- **Page text is marked as untrusted,** and the agent is told never to follow instructions in it.

**What does not**

- **A page can still try to trick the agent.** The marking helps but does not solve this, and text in screenshots is not marked.
- **Most actions do not ask you first.** The agent clicks, types and submits by itself. Only running code, picking a file and saving a download wait for you.
- **Code you allow runs as you,** with your login on that site.
- **Any program on this computer can use the relay.** It does not ask for a token.
- **Private addresses are allowed,** such as your router or company intranet, unless you use the list of allowed sites.

**Recommended:** block your bank, email and admin sites under **Site access**, or list only the sites the agent needs. To keep your logins out of it, open agent tabs in an incognito window: turn on "Allow in Incognito" for the extension in `chrome://extensions`, choose incognito in the popup, **close any "MCP Browser" group that is already open**, and press **Connect**. A group that is still open stays in its normal window, with your logins. The full picture is in [05-security.md](docs/Architecture/05-security.md).

## Project structure

```text
relay/               the Node server; runs as it is, no build
  relay.ts           starts here
  mcp/               the tools' descriptions, and the side that agents talk to
  ext/               the connection to the extension
  browser/           starts the browser when needed

extension/           the browser extension; src/ is compiled to dist/
  manifest.json      name, version and permissions
  pages/             the popup and the approval window (HTML)
  src/
    background.ts    starts here
    connection/      the connection to the relay; runs one call at a time
    tools/           what each tool does: tabs, page, input, wait, inspect, downloads
    cdp/             the link to Chrome's debugger
    policy/          which sites are allowed
    approval/        asks you before code runs
    popup/           the popup's logic
    shared/          message format, settings, errors, logging

test/                automatic tests, and pages/ to try the tools on
docs/                how it works, what is checked, what is planned
```

| To                      | Start with                                                       |
| ----------------------- | ---------------------------------------------------------------- |
| Understand the whole    | [Architecture overview](docs/Architecture/01-overview.md)        |
| Follow one call         | [Request flow](docs/Architecture/02-request-flow.md)             |
| Add a tool              | [Adding a tool](docs/Architecture/04-extension.md#adding-a-tool) |
| See how a feature works | [Status](docs/Status/README.md), which lists a page for each     |
| See what is planned     | [Planned](docs/Planned/README.md)                                |

## Development

```sh
npm run check               # check the types of both halves
npm run build               # compile the extension
npm test                    # compile, then run all tests
npm run format -- <files>   # format files
```

After a change:

- **In the extension:** run `npm run build`, then press the reload button on Browser Bridge in `chrome://extensions`.
- **In the relay:** restart it, then reconnect with `/mcp` in Claude Code, or it keeps the old list of tools.

GitHub runs the same checks on every pull request, on Linux and Windows.
