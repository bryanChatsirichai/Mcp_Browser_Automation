# Step 12: Remote access: token, tunnels, browser auto-start

**Goal.** A client on another machine can use the relay through a tunnel, authenticated by a token, and the popup hands the user ready-to-paste commands for it. When a call arrives and no browser is connected, the relay starts the browser.

**Builds on.** Step 3 (the gate, the handshake). Uses step 9's file routes if present.

## Files

```text
relay/browser/launch.ts          launchBrowserAndWait, BROWSER_LAUNCH                    (built)
relay/relay-lib.ts               browserLaunchCommand (built); + tokenMatches
relay/ext/socket.ts              requireExtension starts the browser (built); + hello token check
relay/relay.ts                   + the token, Bearer parsing, two-mode gate
extension/src/popup/popup.ts     + token field
extension/src/popup/view.ts      + start command with variables, client command with the header, shell quoting
extension/src/tools/files/upload.ts + the Bearer header when a token is set
test/relay-lib.test.ts, popup-view.test.ts   + token and quoting cases
```

## Sub-tasks

### A. Browser auto-start

**12.1 The command** (`browserLaunchCommand(configured, platform)`, pure). `BROWSER_LAUNCH` overrides the default; `off` or an empty value disables launching. The default starts Chrome: `start "" chrome` on Windows (found through its App Paths entry), `open -g -a "Google Chrome"` on macOS, `google-chrome` elsewhere.

**12.2 Launch and wait** (`launchBrowserAndWait`). When a call arrives and no extension is connected:

1. If a launch is already running, wait on that one: calls arriving during the wait share one attempt, so the browser is not started twice.
2. Do nothing if launching is off, or the last launch was under 60 s ago: with the browser already running, the command opens another window instead.
3. Run the command through the shell, detached, with no output, and never wait for it. Log a start failure (`error`) and a non-zero exit code: with a shell, a mistyped command shows up only as its exit code.
4. Wait up to 20 s for a hello. `onHello` calls `onExtensionConnected`, which ends the wait.
5. Clear the running attempt when it ends, either way. It never rejects; the caller checks for itself whether an extension connected.

**12.3 `requireExtension`** (`socket.ts`) starts the browser first, **unless the last extension closed with `CLOSE_BY_USER`**: the user pressed Disconnect, so starting the browser would not bring it back. If still nothing is connected, it throws `NO_EXTENSION` with the message that fits, phrased as the model's next step: the user disconnected (ask them to press Connect); the browser was started but its extension did not connect within 20 s (check that it is installed in that profile and set to Connect); or no browser is connected (ask the user to open the popup and press Connect).

### B. Token access

**12.4 Two modes.** Read the token from `RELAY_TOKEN`; empty means none. Log the active mode at startup.

```text
 no token  -> local-only: every request and the /ext upgrade must pass isLocal   (as since step 1)
 token set -> token mode: isLocal is not required; the token is required instead
```

**12.5 Comparing tokens** (`tokenMatches`). Hash both the candidate and the real token with SHA-256 and compare the digests with `crypto.timingSafeEqual`. Hashing gives two buffers of equal length, which the comparison requires, and hides the token's length. Anything that is not a string does not match.

**12.6 The order of checks in `route`.**

```text
 1. no token configured and the request is not local ...... 403
 2. OPTIONS /upload ....................................... 204 + CORS   (a preflight cannot carry credentials)
 3. candidate = the Authorization: Bearer <...> header,
                or ?token=<...> ONLY when the path starts with /files
 4. token configured and the candidate does not match ..... 401 with "WWW-Authenticate: Bearer"
 5. dispatch to the route
```

The query form exists so a file link can be opened directly in a browser. Keep it off every other route.

**12.7 The extension authenticates in `hello`.** When a token is configured, close with 4401 unless the hello carries a matching token. In token mode the `/ext` upgrade is accepted from anywhere, so this is the only gate on the WebSocket; the 5 s hello timeout (step 2) matters here. The hello's `token` field already exists and is size-limited.

**12.8 Extension uploads.** `uploadFile` (step 9) adds `authorization: Bearer <token>` when the saved token is not empty.

**12.9 Popup.** Add a token field under Advanced (a connection setting, so `connectionChanged` already reconnects on a change). Extend the two start-up commands from step 2:

- **Start the relay:** prefix `RELAY_TOKEN` and `PORT` when they differ from the defaults, then `node` and the path from `install.json`.
- **Add to Claude Code:** add the `Authorization: Bearer` header when a token is set.
- **Shell quoting:** leave a value alone if it contains only letters, digits and `@%+=:,./-_`; otherwise wrap it in single quotes, writing each single quote inside as `'\''`. Today the relay URL is inserted unquoted, and no single quoting works in every shell (`cmd.exe` keeps single quotes), so document which shells the commands target.

**12.10 Tunnels.** Step 9's public base reads `X-Forwarded-Proto` and `X-Forwarded-Host`, so file URLs use the tunnel's host. In token mode those headers no longer cause a 403.

**12.11 Tests.** `tokenMatches`: equal; different with the same length; different length; not a string. Quoting (pure, in `view.ts`): a safe string; spaces; a single quote. `browserLaunchCommand`: the platform defaults; an override is trimmed; `off` and empty disable (built).

## Done when

- `[auto]` `npm run check` and `npm test` pass.
- `[auto]` With `RELAY_TOKEN=secret`: a request with no header returns 401; `Authorization: Bearer secret` works; `Bearer wrong` returns 401.
- `[auto]` `GET /files/<id>/<name>?token=secret` works; `POST /mcp?token=secret` with no header returns 401.
- `[auto]` With no token, the forged-`Host` request from step 1 still returns 403.
- `[browser]` With the token in the popup, the extension connects. With a wrong token, the popup shows "Refused" and does not retry until the settings change.
- `[browser]` Through a tunnel (for example `cloudflared tunnel --url http://127.0.0.1:8787`), an MCP client configured with the tunnel URL and the Bearer header can call tools, and file URLs use the tunnel's host.
- `[browser]` With the browser closed and auto-start on, a call starts the browser and succeeds; a second call during the wait does not start a second browser.
- `[browser]` After pressing Disconnect, a call does not start the browser and says the user disconnected.

## Pitfalls

- **Never forward the port without a token.** A raw TCP forward (`ssh -R`, a TCP tunnel) can forge `Host` and omit `Origin`, so local-only mode cannot detect it.
- **Comparing tokens with plain string equality** leaks timing. Use the constant-time comparison.
- **A token in a URL lands in browser history and proxy logs.** Limit it to `/files`, keep it out of your logs (the relay already logs paths without the query string), and send `referrer-policy: no-referrer` on file responses.
- **Common tunnels cut a request idle for about 100 s.** A call longer than that fails with a generic error before the extension's 120 s budget fires.
- **Whoever holds the token controls the user's browser sessions.** Say so plainly in the README.

## Carry forward

- There are exactly two ways into the relay: local-only, or the token. New routes inherit the gate by living inside `route`.

## Not built yet

Part B: the token, `tokenMatches`, the two-mode gate, the hello token check, the Bearer header on uploads, the popup's token field and quoted commands, and tunnel support. Part A (auto-start) is built.
