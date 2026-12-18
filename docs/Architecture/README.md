# Architecture

How Browser Bridge is put together and why. These notes describe the code in this repository as it is now; the [root README](../../README.md) covers setup and the [Build guide](../Build-guide/README.md) covers what is still to be built.

```text
+-------------+  HTTP POST /mcp  +---------+  WebSocket /ext  +-----------+  chrome.debugger (CDP)  +------+
| MCP client  | ---------------> |  Relay  | <--------------- | Extension | ---------------------> | Tabs |
| (AI agent)  | <--------------- | (Node)  | ---------------> | (browser) | <--------------------- |      |
+-------------+   tool result    +---------+  call / result   +-----------+     results, events     +------+
```

## Reading order

| #   | File                                     | Read it to learn                                                                                                  |
| --- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | [01-overview.md](01-overview.md)         | The three parts, why the system has this shape, the code map, the toolchain and configuration                     |
| 2   | [02-request-flow.md](02-request-flow.md) | One tool call traced through the code, the wire protocol, timeouts, reconnects and errors                         |
| 3   | [03-relay.md](03-relay.md)               | The Node server: the local-only gate, the MCP endpoint, the link to the extension, browser auto-start             |
| 4   | [04-extension.md](04-extension.md)       | The extension: service worker, call queue, tool handlers, CDP, tabs, page reading, waiting, inspect, input, popup |
| 5   | [05-security.md](05-security.md)         | The threat model, every control and where it lives, and the known gaps                                            |

Start with 1 and 2; read 3 to 5 when you work on that part.

## Conventions

- **Paths** are relative to the repository root, such as `relay/mcp/server.ts`. Function names are given instead of line numbers, because line numbers go stale.
- **Diagrams** are plain text, so they read the same in an editor, a terminal and on GitHub.
- **Constants** are quoted with their value at the time of writing, such as `CALL_TIMEOUT_MS` (180 s). The code is the source of truth.

## Related documents

| Document                                                 | Purpose                                                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [docs/Status/README.md](../Status/README.md)             | What is built and how it was checked                                                                                    |
| [docs/Status/tool-roadmap.md](../Status/tool-roadmap.md) | Which tools exist and which are planned                                                                                 |
| [docs/Build-guide/README.md](../Build-guide/README.md)   | The step-by-step plan this project follows, including features not built yet (files, iframes, recording, remote access) |
