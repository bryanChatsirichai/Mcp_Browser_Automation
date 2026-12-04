# Step 1: The relay speaks MCP

**Goal.** An MCP client can connect to `http://127.0.0.1:8787/mcp`, list one tool and call it. Nothing outside this machine can.

**Builds on.** Step 0.

## Background: the MCP shape used here

| Choice       | This project uses                                                                               | Why                                                                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Wire format  | JSON-RPC 2.0                                                                                    | Required by MCP                                                                                                                              |
| Transport    | **Streamable HTTP**: every client message is an HTTP `POST /mcp`, answered on the same response | Works through any HTTP tunnel. stdio would tie the server to one client process; the older SSE transport is deprecated                       |
| Sessions     | **None (stateless).** No `Mcp-Session-Id` is issued                                             | The relay can restart and the client keeps working. The browser holds the state                                                              |
| Server class | The SDK's **`McpServer`**, one `registerTool` per tool with a **Zod** schema                    | The SDK serves each schema as JSON Schema in `tools/list` and validates every call against it, so a malformed call never reaches the browser |
| Capabilities | `tools` only                                                                                    |                                                                                                                                              |

## Files

```text
relay/relay.ts           HTTP server, routing, shutdown
relay/relay-lib.ts       isLocal()                                     (new)
relay/log.ts             log(), with an ISO timestamp                  (new)
relay/mcp/server.ts      handleMcp, buildServer                        (new)
relay/mcp/tools.ts       TOOLS: one for now, tabs_list                 (new)
test/relay-lib.test.ts                                                 (new)
```

## Sub-tasks

**1.1 HTTP server.** Use Node's `http` module. Listen on `127.0.0.1`, never `0.0.0.0`, on the port from `PORT`, defaulting to 8787. Log one line when listening. Handle the server's `error` event: on `EADDRINUSE`, log that the port is taken and how to pick another, then exit 1. On `SIGINT` and `SIGTERM`, exit 0 at once (closing the server would wait for open connections, and from step 2 the extension's socket never ends on its own).

**1.2 Router.** One async `route(req, res)` picks a handler with a plain if / else-if chain. The request callback (`handleRequest`) calls `route` and catches what it throws:

- log the method and the path **without the query string** (from step 12 the query can carry a token);
- if headers were already sent, destroy the response; otherwise answer 500 with a JSON error.

Every route lives inside `route`, so every route passes the same checks.

**1.3 Local-only gate.** `isLocal(req)` in `relay/relay-lib.ts`, called first in `route`. A request is local only if all four hold:

| Condition                                                                | What it stops                                                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| The remote address is `127.0.0.1`, `::1` or `::ffff:127.0.0.1`           | Other machines                                                                                 |
| The hostname of the `Host` header is `127.0.0.1`, `localhost` or `[::1]` | DNS rebinding, HTTP tunnels (they send their own host name)                                    |
| No `X-Forwarded-For` and no `X-Forwarded-Host` header                    | Reverse proxies                                                                                |
| No `Origin` header, or one that starts with `chrome-extension://`        | Web pages. A browser always sends `Origin` on a cross-site request, and a page cannot forge it |

Parse `Host` with the URL parser rather than splitting on `:`, so IPv6 forms work; note that the parser keeps the brackets (`[::1]`). If any condition fails, answer 403 with a message saying the relay only answers local requests.

**1.4 Tool definitions.** `relay/mcp/tools.ts` exports `TOOLS`, a list of `{ name, description, inputSchema }`, where `inputSchema` is a Zod object. Add `tabs_list` with an optional boolean `createIfEmpty`.

**1.5 MCP endpoint.** In `route`: a path other than `/mcp` gets 404; `/mcp` with a method other than POST gets 405 with `Allow: POST`. For each `POST /mcp`, `handleMcp` builds a **new** `McpServer` (`buildServer`) and a **new** `NodeStreamableHTTPServerTransport` with no session id generator (that is what makes it stateless), then:

1. registers a `close` listener on the response that closes both, so nothing leaks per request;
2. connects the server to the transport;
3. hands the request and response to the transport.

`buildServer` creates the server with a name and a version (read from `package.json`) and calls `registerTool` for each entry in `TOOLS`. For now the `tabs_list` handler returns the text "stub: no browser yet".

**1.6 Test `isLocal`.** It reads only the headers and the remote address, so a test can pass a plain object. Cover: a plain local request, including `[::1]` as the Host; a forged `Host`; `X-Forwarded-For`; a web `Origin`; a `chrome-extension://` origin; a non-loopback address.

## Interfaces

| Name            | Where                 | Shape                                                            |
| --------------- | --------------------- | ---------------------------------------------------------------- |
| Tool definition | `relay/mcp/tools.ts`  | `{ name, description, inputSchema }`, `inputSchema` a Zod object |
| `TOOLS`         | `relay/mcp/tools.ts`  | The exported list                                                |
| `isLocal(req)`  | `relay/relay-lib.ts`  | Request (headers and remote address) → boolean                   |
| `handleMcp`     | `relay/mcp/server.ts` | Request, response → handles one MCP request                      |

## Done when

Start the relay with `npm run relay`. Answers arrive as server-sent events: a line `event: message`, then `data: {...}` holding the JSON-RPC response.

- `[auto]` Initialize returns the server name:

  ```sh
  curl -s -X POST http://127.0.0.1:8787/mcp \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
  ```

- `[auto]` Listing works with no initialize first (stateless) and shows `tabs_list`:

  ```sh
  curl -s -X POST http://127.0.0.1:8787/mcp \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
    -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
  ```

- `[auto]` Calling `tabs_list` returns the stub text. An unknown tool name returns JSON-RPC error `-32602` ("Tool … not found"). An argument of the wrong type returns `"isError":true` with "Input validation error" naming the field.
- `[auto]` Adding `-H 'Host: evil.example'`, `-H 'Origin: https://evil.example'` or `-H 'X-Forwarded-For: 1.2.3.4'` returns 403.
- `[auto]` `GET /mcp` returns 405; `POST /nope` returns 404.
- `[auto]` `npm test` passes with the `isLocal` cases.
- `[browser]` Optional: `claude mcp add --transport http browser http://127.0.0.1:8787/mcp`, and the client lists the tool.

## Pitfalls

- **Both `Accept` types are required** by the Streamable HTTP transport: `application/json` and `text/event-stream`. A request with only one gets 406.
- **Do not add sessions.** Stateless mode is what lets the relay restart freely and, later, sit behind a tunnel.
- **Return tool failures as `isError` content, not as protocol errors.** The model can read content and react to it; a protocol error usually reaches it as a generic failure. (Unknown tool names are the SDK's to answer.)

## Carry forward

- Every HTTP route passes `isLocal` at the top of `route` before anything else.
- The MCP server is built per request.
- Arguments are validated once, by the schema in `relay/mcp/tools.ts`.
