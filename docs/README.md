# Documentation

Browser Bridge lets an AI agent use your own logged-in Chrome or Edge through MCP. A small Node **relay** speaks MCP to the agent and forwards each tool call over a WebSocket to a browser **extension**, which carries it out on a real tab through the Chrome DevTools Protocol. For setup, see the [root README](../README.md).

| Folder                                  | What it holds                                                                                           | Start with                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| [Architecture/](Architecture/README.md) | How the system is put together and why: components, request flow, relay, extension, security            | [01-overview.md](Architecture/01-overview.md) |
| [Planned/](Planned/README.md)           | Designs for what is not built yet, and the checklist before a release                                   | [README.md](Planned/README.md)                |
| [Status/](Status/README.md)             | What is built, how it was checked, the tool roadmap, and how each built feature works                   | [README.md](Status/README.md)                 |
| [Testing/](Testing/local-pages.md)      | Test runs for an agent to repeat: the local test pages, and [popular websites](Testing/public-sites.md) | [local-pages.md](Testing/local-pages.md)      |
