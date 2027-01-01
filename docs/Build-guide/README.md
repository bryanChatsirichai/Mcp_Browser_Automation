# Build guide

The step-by-step plan this project is built from: an empty folder to a browser bridge that lets an AI agent drive your own logged-in Chrome or Edge through the Model Context Protocol (MCP). Each step adds one capability and ends with checks that prove it works.

It is written for two readers: a developer working by hand, and a coding agent doing one step per session. Every step says **what** to build, **why** it is built that way, and **how to check** it. File and function names match this repository, so a step can be read side by side with the code. How the finished parts fit together is in [docs/Architecture](../Architecture/README.md); what is built and checked is in [docs/Status](../Status/README.md).

## What you are building

```text
+------------+   HTTP POST /mcp    +----------+   WebSocket /ext    +-----------+  chrome.debugger  +------+
| MCP client |  ---------------->  |  Relay   |  <----------------  | Extension |  -------------->  | Tabs |
+------------+                     +----------+                     +-----------+                   +------+
```

| Part           | What it is                                                   | What it does                                                                           |
| -------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| **MCP client** | Claude Code, Cursor, or any client that speaks MCP over HTTP | Lists tools and calls them for the model                                               |
| **Relay**      | A small Node.js server, bound to `127.0.0.1`                 | Speaks MCP to the client, forwards each tool call to the extension, returns the answer |
| **Extension**  | A Chrome Manifest V3 extension                               | Connects out to the relay and drives tabs with the Chrome DevTools Protocol (CDP)      |

Two design choices shape everything that follows:

- **The extension dials out to the relay.** An extension cannot run a server, but it can open a WebSocket. So the relay listens and the extension connects.
- **The relay is stateless toward the MCP client.** It keeps no MCP session; the browser holds all the state that matters (tabs, element refs). The relay can restart without breaking the client.

## The steps

What is built, and what is missing, is in [docs/Status](../Status/README.md#steps).

| Step | File                                                           | Adds                                                       | Tools                                                                             |
| ---- | -------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 0    | [step-00-skeleton.md](step-00-skeleton.md)                     | Toolchain, empty relay, empty extension                    |                                                                                   |
| 1    | [step-01-relay-mcp.md](step-01-relay-mcp.md)                   | HTTP server, MCP endpoint, local-only gate                 | `tabs_list` (stub)                                                                |
| 2    | [step-02-extension-connects.md](step-02-extension-connects.md) | WebSocket link, handshake, keep-alive, popup               |                                                                                   |
| 3    | [step-03-round-trip.md](step-03-round-trip.md)                 | Call and result, queue, timeouts, errors, fence, tab group | `tabs_list`, `tab_open`, `tab_close`                                              |
| 4    | [step-04-cdp-navigate-guard.md](step-04-cdp-navigate-guard.md) | CDP wrapper, navigation, tab scope, site policy            | `navigate`                                                                        |
| 5    | [step-05-screenshots.md](step-05-screenshots.md)               | Capture and the coordinate frame                           | `computer` `screenshot`, `zoom`, `wait`                                           |
| 6    | [step-06-mouse-keyboard.md](step-06-mouse-keyboard.md)         | Trusted input events                                       | `computer` clicks, `left_click_drag`, `hover`, `type_text`, `press_key`, `scroll` |
| 7    | [step-07-read-page.md](step-07-read-page.md)                   | Page text, accessibility tree, element refs                | `get_page_text`, `read_page`, `find`, `scroll_to`                                 |
| 8    | [step-08-js-forms-batch.md](step-08-js-forms-batch.md)         | Page JavaScript, form controls, batches                    | `javascript_tool`, `form_input`, `browser_batch`                                  |
| 9    | [step-09-files.md](step-09-files.md)                           | Uploads, downloads, PDF; a file store on the relay         | `file_upload`, `check_downloads`, `save_page_as_pdf`                              |
| 10   | [step-10-inspect.md](step-10-inspect.md)                       | Request list, console read, dialogs                        | `read_network_requests`, `read_console_messages`, `handle_dialog`                 |
| 11   | [step-11-iframes.md](step-11-iframes.md)                       | Sessions and frames                                        |                                                                                   |
| 12   | [step-12-remote-access.md](step-12-remote-access.md)           | Token auth, tunnels, browser auto-start                    |                                                                                   |
| 13   | [step-13-record-overlay.md](step-13-record-overlay.md)         | Visual feedback for the user                               |                                                                                   |
| 14   | [step-14-hardening.md](step-14-hardening.md)                   | Tests, validation, cleanup, release checks                 |                                                                                   |

The first end-to-end result is step 3, an agent can use a site after step 6, and the core product is complete after step 8. Auto-wait and `wait_for`, built after step 8 and outside the numbered steps, are described in [auto-wait.md](../Status/How-it-works/auto-wait.md). Steps 9, 10 and 12 can be done in any order. Step 13 needs the hook listed at the end of [step 4](step-04-cdp-navigate-guard.md#not-built-yet).

## Tool design

This project groups page actions into one **`computer`** tool whose `action` argument selects `screenshot`, `zoom`, `wait`, `wait_for`, a click, `left_click_drag`, `hover`, `type_text`, `press_key`, `scroll` or `scroll_to`. Fewer tools keep the model's tool list short; the cost is that one schema cannot make an argument required for one action only, so the extension checks those itself. The other tools have one job each (`navigate`, `read_page`, `form_input`, …).

A good description says what the tool does, what each argument means and its unit, what it returns, and which errors to expect. Every description in `relay/mcp/tools.ts` follows that pattern.

## Layout

The files and what each does are in the [code map](../Architecture/01-overview.md#code-map). Each step names the files it creates or changes.

Two rules keep this testable:

- **Pure relay functions live in `relay/relay-lib.ts`.** Importing `relay/relay.ts` starts a server, so nothing inside it can be unit-tested.
- **Pure extension logic lives in modules that never touch `chrome`** (marked "pure" in the code map). A module such as `cdp.ts` registers `chrome.*` listeners when it loads, so a test that imports it, directly or not, must first put a stand-in for `chrome` in place.

## How each step file is laid out

| Section           | Content                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| **Goal**          | One sentence                                                                                         |
| **Builds on**     | What must already work                                                                               |
| **Files**         | Created or changed in this step                                                                      |
| **Sub-tasks**     | Numbered `N.1`, `N.2`… in the order to do them: what to build, why, and the detail easy to get wrong |
| **Interfaces**    | The functions and data shapes other steps depend on                                                  |
| **Done when**     | Checks. `[auto]` runs from a shell; `[browser]` needs a person or a browser-capable agent            |
| **Pitfalls**      | Mistakes this step invites                                                                           |
| **Carry forward** | Rules later steps rely on                                                                            |
| **Not built yet** | Parts of the step's design that this repository does not have yet (partly built steps only)          |

The guide contains no implementation code. Where order or arithmetic matters, it gives numbered steps, a decision table or a worked example. Blocks marked `sh` are commands to run.

## Background you will need

| Topic                                                                                                               | Used from | Where to read                                                                                               |
| ------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| MCP: `initialize`, `tools/list`, `tools/call`; the Streamable HTTP transport                                        | Step 1    | The MCP specification and the TypeScript SDK (`@modelcontextprotocol/server`, `@modelcontextprotocol/node`) |
| Chrome extension Manifest V3: service workers, `chrome.storage`, `chrome.alarms`, `chrome.tabs`, `chrome.tabGroups` | Step 0    | Chrome Extensions documentation                                                                             |
| `chrome.debugger` and the CDP domains `Page`, `Runtime`, `Input`, `DOM`, `Accessibility`                            | Step 4    | Chrome DevTools Protocol viewer (chromedevtools.github.io/devtools-protocol)                                |
| Node's test runner (`node --test`) and type stripping (running `.ts` directly)                                      | Step 0    | Node.js documentation                                                                                       |

## Rules for every step

1. **One step per change set.** Finish a step's "Done when" list before starting the next.
2. **`npm run check` and `npm test` pass at the end of every step.** No skipped tests.
3. **Keep the interfaces.** If one must change, change the shared wire types (`shared/protocol.ts`) first, so both halves fail to compile until they agree.
4. **Never weaken a check to make a test pass.** If a check blocks a "Done when" item, either the item is wrong or the check has a bug: find out which.
5. **New pure logic gets a test in the same step**, in a module with no `chrome` access.
6. **Errors are instructions.** Every error message says what happened and what the model should do next.
7. **Bound every output.** No tool returns unlimited text.
8. **Format what you touch** with `npm run format -- <files>`.
9. **Report honestly.** State which checks were run and their output, and which `[browser]` checks were not run.

### For an agent working a step

```text
 1. Read this README and the step file, and the "Carry forward" of every earlier step.
 2. Read the code the step's "Files" list touches.
 3. Do the sub-tasks in order. After each: npm run check.
 4. Run every [auto] check. Paste the real output in your report.
 5. For [browser] checks: run them if you can drive a browser; otherwise list them as
    NOT RUN and give the human the exact clicks to perform.
 6. Stop. Do not continue into the next step unless asked.
```

## Prerequisites

- Node 22.18 or newer (the relay runs `.ts` files directly through type stripping).
- Chrome or Edge 125 or newer.
- An MCP client for end-to-end checks (Claude Code, Cursor). `curl` covers everything up to step 3.
