# Documentation

Browser Bridge lets an AI agent use your own logged-in Chrome or Edge through MCP. A small Node **relay** speaks MCP to the agent and forwards each tool call over a WebSocket to a browser **extension**, which carries it out on a real tab through the Chrome DevTools Protocol. For setup, see the [root README](../README.md).

| Folder                                  | What it holds                                                                                | Start with                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------- |
| [Architecture/](Architecture/README.md) | How the system is put together and why: components, request flow, relay, extension, security | [01-overview.md](Architecture/01-overview.md) |
| [Build-guide/](Build-guide/README.md)   | The step-by-step plan this project follows, including steps not built yet                    | [README.md](Build-guide/README.md)            |
| [Status/](Status/README.md)             | What is built, how it was checked, and the tool roadmap                                      | [README.md](Status/README.md)                 |
