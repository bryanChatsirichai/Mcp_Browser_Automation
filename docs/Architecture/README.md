# Architecture

How Browser Bridge is put together and why, as the code is now. Setup is in the [root README](../../README.md), how each feature works in [Status](../Status/README.md), and what is still to be built in [Planned](../Planned/README.md).

| File                                     | Read it to learn                                                      |
| ---------------------------------------- | --------------------------------------------------------------------- |
| [01-overview.md](01-overview.md)         | The three parts, why the system has this shape, the code map          |
| [02-request-flow.md](02-request-flow.md) | One call from start to end, the wire protocol, timeouts, errors       |
| [03-relay.md](03-relay.md)               | The Node server: who may call, the MCP endpoint, starting the browser |
| [04-extension.md](04-extension.md)       | The extension: how a tool runs, CDP, tabs, page, input, popup         |
| [05-security.md](05-security.md)         | The threats, every control and where it lives, the known gaps         |

Start with 1 and 2. Read 3 to 5 when you work on that part.

Paths are relative to the repository root. In 4, they are relative to `extension/src/`. Limits are quoted with their value at the time of writing; the code is the source of truth.
