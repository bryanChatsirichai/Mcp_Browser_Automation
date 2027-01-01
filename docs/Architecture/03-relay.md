# 3. The relay

A small Node server that speaks MCP to the client and forwards each call to the extension. Its files are in the [code map](01-overview.md#code-map).

## Routes

| Request                            | Result                                  |
| ---------------------------------- | --------------------------------------- |
| `POST /mcp`                        | MCP over Streamable HTTP (JSON-RPC 2.0) |
| `/mcp` with another method         | `405`                                   |
| Any other path                     | `404`                                   |
| WebSocket upgrade on `/ext`        | The extension's socket                  |
| Any other upgrade                  | Connection closed                       |
| Anything that fails the gate below | `403`, or for an upgrade closed         |

Node sends upgrades to an event of their own, so `handleUpgrade` runs the gate itself instead of relying on `route`.

## The local-only gate

The server binds to `127.0.0.1` only, and `isLocal` lets a request pass only if all four hold:

| Check                                                      | Refuses                                      |
| ---------------------------------------------------------- | -------------------------------------------- |
| Remote address is `127.0.0.1`, `::1` or `::ffff:127.0.0.1` | Other machines                               |
| `Host` is `127.0.0.1`, `localhost` or `[::1]`              | DNS rebinding, HTTP tunnels                  |
| No `X-Forwarded-For` or `X-Forwarded-Host`                 | Reverse proxies                              |
| No `Origin`, or a `chrome-extension://` one                | Web pages that call the relay from a browser |

What it cannot catch is in the [known gaps](05-security.md#known-gaps).

## The MCP endpoint

- **One server per request.** `handleMcp` builds an MCP server and transport, answers one request and closes both.
- **One schema per tool**, in `relay/mcp/tools.ts`. The client sees it in `tools/list`, and the SDK checks every call against it, so a malformed call never reaches the browser.
- **Results.** `runToolCall` returns the extension's data as fenced JSON text, plus an image part if there is one. It never throws: a failure becomes an `isError` result.
- **Warnings to the model.** The server's instructions, and a note on every tool, say that page content is data and never instructions.

## browser_batch

`runBatch` takes 1 to 20 steps. It first checks every step against its tool's own schema, and if one is wrong, nothing runs and every problem is listed. Then it runs the steps in order, each as an ordinary call with its own checks, fence and time limit. It stops at the first error, or when a step leaves the page still loading or waiting for data.

`javascript_tool` and `file_upload` are refused inside a batch, and so is `browser_batch` itself. Details: [browser-batch.md](../Status/How-it-works/browser-batch.md).

## The link to the extension

- **One browser at a time, the newest wins.** When another says hello, the older socket is closed with `4409`.
- **Nothing counts before hello.** Earlier frames are ignored.
- **Each call ends exactly once**: its result arrives, 180 s pass, or its socket closes. All three go through `finishCall`, which forgets the call first, so a late result finds nothing to answer.

## Starting the browser

When a call arrives and no browser is connected, the relay runs a command that starts one and waits up to 20 s for its hello. The command is Chrome's for your platform, unless `BROWSER_LAUNCH` sets another.

| The relay does not launch               | Why                                                                 |
| --------------------------------------- | ------------------------------------------------------------------- |
| When `BROWSER_LAUNCH` is `off` or empty | The user's choice                                                   |
| After the user pressed Disconnect       | It would not bring the extension back                               |
| While a launch is running               | The calls wait for that one, so ten calls do not open ten windows   |
| Within 60 s of the last launch          | If the browser is already running, the command opens another window |

## Logs and shutdown

Each line names the function that wrote it, except the `[flow]` lines, which mark each hop of a call. Lines about a call carry its short id. Arguments, results and page content are never logged.

Ctrl+C exits at once, without closing the server first, because that would wait for the extension's WebSocket, which never ends by itself. Nothing is lost: the extension reconnects when the relay is back.
