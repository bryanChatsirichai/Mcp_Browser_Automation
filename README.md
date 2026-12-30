# MCP Browser Automation

Let an AI agent (Claude Code or any other MCP client) use **your own browser**: open tabs, read pages, take screenshots, click, type, fill in forms and upload files you pick.

Most browser-automation tools start a separate, empty browser, so anything behind your logins is out of reach. This project connects the agent to the **Chrome or Edge you already use**, through the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). The agent works in its own tab group, alongside your normal browsing. It is only a bridge: there is no AI model and no API key inside.

**Good for:** research behind a login, repetitive web forms, testing your own web app, and pulling data out of pages you can see.

**Not for:** unattended scraping at scale, or sites where a mistake is costly (banking, admin consoles). The agent acts with your session, and a web page can try to trick it; see [Safety and limits](#safety-and-limits).

## How it works

```text
+-------------+  HTTP /mcp   +---------+  WebSocket /ext  +-----------+  CDP (chrome.debugger)  +------+
| MCP client  | -----------> |  Relay  | <--------------- | Extension | ----------------------> | Tabs |
| (AI agent)  | <----------- | (Node)  | ---------------> | (browser) | <---------------------- |      |
+-------------+  tool result +---------+  call / result   +-----------+       page results      +------+
```

| Part           | Where                                    | Job                                                                                                                                           |
| -------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **MCP client** | Claude Code, etc.                        | The AI agent. Decides which tool to call.                                                                                                     |
| **Relay**      | [relay/](relay/)                         | A small Node server on `127.0.0.1:8787`. Speaks MCP to the client and forwards each call to the extension.                                    |
| **Extension**  | [extension/](extension/)                 | Runs inside your browser. Checks each call against the safety rules, then carries it out.                                                     |
| **CDP**        | [extension/src/cdp/](extension/src/cdp/) | The Chrome DevTools Protocol: how the extension acts _inside_ a page. Chrome shows a "started debugging this browser" bar while it is in use. |

The WebSocket arrow points from the extension to the relay on purpose: a browser extension cannot listen on a port, so the extension **dials out** to the relay.

### One tool call

```text
1. Agent calls  navigate { url: "example.com" }
2. Relay        validates the arguments, sends the call to the extension
3. Extension    checkToolCall: is it the agent's tab? is the URL allowed?
4. Extension    loads the page through CDP and waits for it
5. Relay        returns the result to the agent, marked as untrusted page content
```

## Tools

| Tool                    | What it does                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `tabs_list`             | Lists the tabs in the agent's tab group                                                           |
| `tab_open`              | Opens a new blank tab in the group                                                                |
| `tab_close`             | Closes a tab in the group                                                                         |
| `navigate`              | Loads a URL in a group tab, or goes back or forward, and waits for it to finish                   |
| `get_page_text`         | Reads a page's text, preferring the main content                                                  |
| `read_page`             | Lists the page's elements as an accessibility tree, each with a `ref` to act on                   |
| `find`                  | Searches the page for a few words: matching buttons, links, fields and sentences                  |
| `computer`              | Screenshot, zoom, wait, click, drag, hover, type, press keys and scroll, at a point or on a `ref` |
| `form_input`            | Sets a select, checkbox, radio, date, time or range field                                         |
| `file_upload`           | Opens Chrome's file window on an upload button and waits while you pick the file                  |
| `check_downloads`       | Lists the files the agent's tabs downloaded; you choose where each one is saved                   |
| `save_page_as_pdf`      | Saves a page as a PDF, also where you choose                                                      |
| `javascript_tool`       | Runs JavaScript in the page, like the DevTools console                                            |
| `handle_dialog`         | Answers an alert, confirm, prompt or leave-page dialog                                            |
| `read_network_requests` | Lists the page's requests, or shows one in full with its reply; secrets hidden                    |
| `read_console_messages` | Reads the page's console lines, JavaScript errors and the browser's warnings                      |
| `browser_batch`         | Runs up to 20 of the tools above in one call, in order                                            |

An action that can change the page also waits until the page has finished reacting. Planned tools are in the [tool roadmap](docs/Status/tool-roadmap.md).

**Limits:** the agent cannot use a pop-up window, such as "Sign in with Google"; it is told that one opened, and asks you to complete it. It cannot see the network requests and console messages of embedded frames (iframes) from other sites.

## Setup

**You need:** Node.js 22.18 or newer, and Chrome or Edge 125 or newer.

1. **Install and build**

   ```sh
   npm install
   npm run build
   ```

2. **Load the extension**
   Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and pick the [extension/](extension/) folder. It appears as **Browser Bridge**.

3. **Start the relay**

   ```sh
   npm run relay
   ```

4. **Connect the browser**
   Click the Browser Bridge icon and press **Connect**. The popup shows **Connected**.

5. **Add it to Claude Code**

   ```sh
   claude mcp add --scope user --transport http browser http://127.0.0.1:8787/mcp
   ```

   The popup's **Start-up** section shows both commands with Copy buttons.

If a call arrives while the browser is closed, the relay starts Chrome and waits up to 20 seconds for the extension to connect.

### Settings

| Where                        | Setting                                                                                                                                                       | Default                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Environment                  | `PORT`: relay port                                                                                                                                            | `8787`                   |
| Environment                  | `BROWSER_LAUNCH`: command that starts the browser when a call arrives and none is connected; `off` or empty disables it                                       | Chrome for your platform |
| Popup › Advanced             | Relay URL                                                                                                                                                     | `http://127.0.0.1:8787`  |
| Popup › Advanced             | Open agent tabs in: your main window, a separate window, or incognito                                                                                         | Separate window          |
| Popup › Site access          | Blocked sites, allowed sites (one per line; an empty allowed list allows every site), allow `file://` URLs                                                    | None, none, off          |
| Popup › Run code on websites | Whether `javascript_tool` runs: Never, Ask me first (a window shows the site and the code, and nothing runs until you press Allow) or Always allow            | Ask me first             |
| Popup › Downloads            | Whether "Save as" opens for each file the agent downloads or saves as a PDF: Ask me where to save, or Save without asking (straight to your Downloads folder) | Ask me where to save     |

Changes to Site access, "Run code on websites" and Downloads apply at once, without reconnecting.

## Safety and limits

What protects you:

- **Its own tabs only.** The agent works in an orange **"MCP Browser" tab group** and cannot touch your other tabs.
- **Site policy.** Only `http` and `https` pages load (plus `file://` if you allow it). Cloud metadata addresses are always blocked, and so is any site on your blocked list. A non-empty allowed list limits the agent to those sites. The tab's current URL is re-checked before every call.
- **Local only.** The relay listens on `127.0.0.1` and refuses other machines, web pages, proxies and forged `Host` headers.
- **Page content is labelled as untrusted.** Text from pages reaches the agent wrapped in a tag it is told to treat as data, never as instructions.

What it does **not** protect against:

- **Prompt injection is reduced, not solved.** A page can still contain text written to steer the agent; text inside screenshots is not labelled at all.
- **Little asks before acting.** The agent clicks, types and submits without confirmation. It waits for you only to allow `javascript_tool`, to pick a file to upload, and to choose where a download is saved; the first and the last can be turned off in the popup.
- **Allowed JavaScript runs as you**, with your cookies, on that site.
- **Any program on this computer can use the relay.** Token authentication is not built yet.
- **Private and intranet addresses are allowed** unless you use the allowed list, and a redirect to a blocked site loads before the next call is refused.

Recommended: block sensitive sites (banking, email, admin consoles) in the popup, or use an allowed list; and keep agent tabs in a separate window. The full model is in [docs/Architecture/05-security.md](docs/Architecture/05-security.md).

## Development

```sh
npm run check               # type-check the extension and the relay
npm run build               # compile the extension to extension/dist/
npm test                    # build, then run the tests in test/
npm run format -- <files>   # format files with Prettier
```

GitHub runs the same checks on every pull request ([checks.yml](.github/workflows/checks.yml)), on Linux and Windows.

After changing extension code, run `npm run build` and press the reload button on the extension's card in `chrome://extensions`. After changing the relay or a tool's description, restart the relay and reconnect your MCP client (`/mcp` in Claude Code), or it keeps the old tool list.

## Project layout

```text
relay/                 the MCP server (Node, no build step)
  mcp/                 tool definitions and the MCP endpoint
  ext/                 the WebSocket to the extension
  browser/             starts the browser when needed
extension/             the browser extension (TypeScript, compiled to dist/)
  src/connection/      the WebSocket to the relay, one call at a time
  src/tools/           tool handlers; tabs/ (the tab group), page/ (reading,
                       searching, screenshots, forms, JavaScript), input/ (mouse,
                       keyboard and the file window), wait/ (waiting for the page
                       after actions), inspect/ (console and network),
                       downloads/ (downloads and PDF)
  src/policy/          the site policy: which URLs are allowed
  src/approval/        the window where you allow or deny a javascript_tool run
  src/cdp/             the Chrome DevTools Protocol link to each tab
  src/popup/           the popup window
  src/shared/          wire format, settings, errors, logging
test/                  tests (node --test): units, and the whole relay with a
                       stand-in extension
docs/                  architecture notes, build guide, status
```

## Further reading

- [docs/Architecture/README.md](docs/Architecture/README.md): how each part works and why, including the security model
- [docs/Status/README.md](docs/Status/README.md): what is built and what is checked
- [docs/Build-guide/README.md](docs/Build-guide/README.md): the step-by-step build plan this project follows
