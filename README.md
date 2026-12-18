# MCP Browser Automation

Let an AI agent (Claude Code or any other MCP client) use **your own browser**: open tabs, load pages, read them, take screenshots, click, type and fill in forms.

## What it is

An AI agent can write code and run commands, but on its own it cannot use a website: it cannot sign in, click through a web app, or read a page that needs your account. This project gives it that ability through the [Model Context Protocol](https://modelcontextprotocol.io) (MCP), the standard way to give an agent new tools.

It connects the agent to the **Chrome or Edge you already use**, with your logins and cookies. The agent gets thirteen tools (open a tab, load a page, read it, click, type, read the console and network, …) and works in its own tab group, alongside your normal browsing.

It is only a bridge: there is no AI model and no API key inside. The agent runs in your MCP client; this project carries its tool calls to the browser and the results back.

## Why use it

Most browser-automation tools start a separate, empty browser. That works for public pages, but the agent then has none of your logins, so anything behind sign-in, single sign-on or two-factor authentication is out of reach, and many sites treat a fresh automated browser as a bot.

Using your own browser means the agent can work where you already work:

- **Research behind a login:** read your company wiki, a paid journal, an internal dashboard.
- **Repetitive web tasks:** fill in the same form in an internal tool, copy data between two web apps, check a status page.
- **Testing your own web app:** click through it in a real browser, signed in as you, and read the page or the console results.
- **Pulling data out of pages you can see:** a table, a list of orders, search results, as JSON.

**When not to use it:** for unattended scraping at scale, or on sites where a mistake would be costly (banking, admin consoles). The agent acts with your session, and a web page can try to trick it (see [Safety and limits](#safety-and-limits)). For those, use a separate automation browser, or block those sites in the popup.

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

| Tool                    | What it does                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `tabs_list`             | Lists the tabs in the agent's tab group                                               |
| `tab_open`              | Opens a new blank tab in the group                                                    |
| `tab_close`             | Closes a tab in the group                                                             |
| `navigate`              | Loads a URL in a group tab, or goes back or forward, and waits for it to finish       |
| `get_page_text`         | Reads a page's text, preferring the main content                                      |
| `read_page`             | Lists the page's elements as an accessibility tree, each with a `ref` to act on       |
| `computer`              | Screenshot, wait, click, hover, type, press keys and scroll, at a point or on a `ref` |
| `form_input`            | Sets a select, checkbox, radio, date, time or range field                             |
| `javascript_tool`       | Runs JavaScript in the page, like the DevTools console                                |
| `handle_dialog`         | Answers an alert, confirm, prompt or leave-page dialog                                |
| `read_network_requests` | Lists the page's requests, or shows one in full with its reply; secrets hidden        |
| `read_console_messages` | Reads the page's console lines, JavaScript errors and the browser's warnings          |
| `browser_batch`         | Runs up to 20 of the tools above in one call, in order                                |

More are planned (find, file uploads and downloads). See [docs/Status/tool-roadmap.md](docs/Status/tool-roadmap.md).

**Known issues:** `handle_dialog` times out without answering the dialog; until it is fixed, close the tab with `tab_close`, which works while a dialog is open. A tab opened by a page's `window.open` is not listed in the action's `newTabs`; `tabs_list` finds it. Details: [docs/Status/README.md](docs/Status/README.md).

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

| Where                        | Setting                                                                                                                                             | Default                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Environment                  | `PORT`: relay port                                                                                                                                  | `8787`                   |
| Environment                  | `BROWSER_LAUNCH`: command that starts the browser when a call arrives and none is connected; `off` or empty disables it                             | Chrome for your platform |
| Popup › Advanced             | Relay URL                                                                                                                                           | `http://127.0.0.1:8787`  |
| Popup › Advanced             | Open agent tabs in: your main window, a separate window, or incognito                                                                               | Separate window          |
| Popup › Site access          | Blocked sites, allowed sites (one per line; an empty allowed list allows every site), allow `file://` URLs                                          | None, none, off          |
| Popup › Run code on websites | Whether `javascript_tool` runs: Never, Ask me first (a window shows the site and the code, and nothing runs until you press Allow), or Always allow | Ask me first             |

Site access and "Run code on websites" changes apply from the next tool call, without reconnecting.

## Safety and limits

What protects you:

- **Its own tabs only.** The agent works in an orange **"MCP Browser" tab group** and cannot touch your other tabs.
- **Site policy.** Only `http` and `https` pages load (plus `file://` if you allow it). Cloud metadata addresses are always blocked, and so is any site on your blocked list. A non-empty allowed list limits the agent to those sites. The tab's current URL is re-checked before every call.
- **Local only.** The relay listens on `127.0.0.1` and refuses other machines, web pages, proxies and forged `Host` headers.
- **Page content is labelled as untrusted.** Text from pages reaches the agent wrapped in a tag it is told to treat as data, never as instructions.

What it does **not** protect against:

- **Prompt injection is reduced, not solved.** A page can still contain text written to steer the agent; text inside screenshots is not labelled at all.
- **Little asks before acting.** The agent clicks, types and submits without confirmation. Only `javascript_tool` asks: by default a window shows the code, and nothing runs until you press Allow (popup › Run code on websites: Never, Ask me first, Always allow).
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

After changing extension code, run `npm run build` and press the reload button on the extension's card in `chrome://extensions`.

## Project layout

```text
relay/                 the MCP server (Node, no build step)
  mcp/                 tool definitions and the MCP endpoint
  ext/                 the WebSocket to the extension
  browser/             starts the browser when needed
extension/             the browser extension (TypeScript, compiled to dist/)
  src/connection/      the WebSocket to the relay, one call at a time
  src/tools/           tool handlers; tabs/ (the tab group), page/ (reading,
                       screenshots, forms, JavaScript), input/ (mouse and keyboard),
                       wait/ (waiting for the page after actions, and wait_for),
                       inspect/ (the console and network tools)
  src/policy/          the site policy: which URLs are allowed
  src/approval/        the window where you allow or deny a javascript_tool run
  src/cdp/             the Chrome DevTools Protocol link to each tab
  src/popup/           the popup window
  src/shared/          wire format, settings, errors, logging
test/                  unit tests (node --test)
docs/                  architecture notes, build guide, status
```

## Further reading

- [docs/Architecture/README.md](docs/Architecture/README.md): how each part works and why, including the security model
- [docs/Status/README.md](docs/Status/README.md): what is built and what is checked
- [docs/Build-guide/README.md](docs/Build-guide/README.md): the step-by-step build plan this project follows
