# Step 2: The extension connects and stays connected

**Goal.** Pressing Connect in the popup opens a WebSocket from the extension to the relay. It survives relay restarts, service worker restarts and browser restarts, and the popup always shows the true state.

**Builds on.** Step 1.

## Files

```text
extension/src/shared/protocol.ts         wire messages, close codes                    (new)
extension/src/shared/settings.ts         settings and status storage                   (new)
extension/src/shared/log.ts              log lines for the service worker              (new)
extension/src/connection/connection.ts   connect, hello, ping, backoff                 (new)
extension/src/background.ts              wires Chrome events to connection.ts
extension/src/popup/popup.ts, view.ts    popup logic and its text                      (new)
extension/pages/popup.html               popup markup and CSS                          (new)
extension/manifest.json                  + "action" with pages/popup.html as its popup
stamp.ts                                 records relay.ts's path for the popup         (new)
relay/relay.ts                           + WebSocket upgrade on /ext
relay/ext/socket.ts                      accept the extension                          (new)
relay/relay-lib.ts                       + parseToRelay
test/settings.test.ts, popup-view.test.ts                                              (new)
```

## Sub-tasks

**2.1 `shared/protocol.ts`: the wire format.** The single definition of every message on the WebSocket. Both halves import it; the relay imports it straight from `extension/src/shared/protocol.ts`, which works because it holds only erasable syntax (no enums). Every message is a JSON object with a `type`.

| Message | Direction         | Fields                                                                   |
| ------- | ----------------- | ------------------------------------------------------------------------ |
| `hello` | extension → relay | `token` (empty until step 12), `browser` ("Chrome" or "Edge"), `version` |
| `ready` | relay → extension | none                                                                     |
| `ping`  | extension → relay | none; only the extension pings                                           |
| `pong`  | relay → extension | none                                                                     |

Step 3 adds `call` and `result`. Ping and pong are JSON messages, not WebSocket control frames, because the browser's WebSocket API cannot send control frames.

Close codes, defined once here because both sides branch on them:

| Code   | Name                 | Meaning                                                                                  |
| ------ | -------------------- | ---------------------------------------------------------------------------------------- |
| `1000` | `CLOSE_BY_USER`      | The user pressed Disconnect. The relay stops auto-starting the browser until a new hello |
| `4401` | `CLOSE_UNAUTHORIZED` | No `hello` in time (and, from step 12, a bad token). The extension must not retry        |
| `4409` | `CLOSE_REPLACED`     | Another browser connected and took over. The extension must not retry                    |

**2.2 Relay: accept the socket.** Create a `ws` `WebSocketServer` with `noServer: true` and handle the HTTP server's `upgrade` event, so HTTP and WebSocket share one port. In `handleUpgrade`, destroy the socket unless the path is `/ext` and the request passes `isLocal`. Upgrades never reach `route`, so this check must be made here too.

For each socket, `acceptExtension` (`relay/ext/socket.ts`):

1. Starts a 5 s timer; with no `hello` in time, close with 4401.
2. Ignores binary frames, and parses every text frame with `parseToRelay` (`relay-lib.ts`): JSON, then a Zod union on `type`. Anything that does not parse is dropped. Limit the hello's string lengths (`token` 512, `browser` 64, `version` 32), because they are logged.
3. Drops every frame before `hello`.
4. On `hello` (`onHello`): close any other connected socket with 4409 (the newest wins), store this one as `connectedExtension`, send `ready`, and log the browser and version.
5. After that, restarts a 60 s silence timer on every valid frame; when it fires, terminate the socket. Answers `ping` with `pong`.
6. On close: if this was the connected socket, clear it, and remember whether the code was 1000 (step 12 uses this).

**2.3 `shared/settings.ts`: two stores**, with different lifetimes on purpose.

| Key        | Store                    | Survives                 | Fields                                                                                                      |
| ---------- | ------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `settings` | `chrome.storage.local`   | Browser restarts         | `url` (the relay's HTTP URL), `token`, `enabled` (the user wants to be connected), `connectNonce` (see 2.7) |
| `status`   | `chrome.storage.session` | Until the browser closes | `state`, optional `detail`                                                                                  |

`state` is one of `disconnected`, `connecting`, `connected`, `unreachable`, `unauthorized`, `replaced`. `loadSettings` merges the stored values over `DEFAULT_SETTINGS`, so a setting added in a later step has a value for users who saved before it existed.

Also export the pure function `connectionChanged(before, after)`: true when `url`, `token`, `enabled` or `connectNonce` differ, or when there is no `before`. Only those settings need a reconnect; settings added later (where tabs open, the site policy) must not drop the connection.

**2.4 `connection/connection.ts`: connect.**

1. Return at once if `enabled` is false or a socket already exists. Check this **after** the last `await` and store the new socket with no `await` in between, so two callers (the alarm and a startup) cannot open two sockets.
2. Derive the WebSocket URL: `http` becomes `ws`, `https` becomes `wss`, the path is `/ext`. An invalid URL sets the status to `unreachable` with a message.
3. Open the socket. Set the status to `connecting`, unless it is already `unreachable` (see Pitfalls). Start an 8 s timer that drops the socket if `ready` has not arrived.
4. **On open:** send `hello`, and start a 20 s interval: if nothing has been heard from the relay for 30 s, drop the socket; otherwise send `ping`.
5. **On message:** record the time. On `ready`: status `connected`, retry delay back to 1 s.
6. **On close**, by code: 4401 → `unauthorized`, no retry; 4409 → `replaced`, no retry; otherwise `unreachable` (or `disconnected` if the user turned it off), then retry after the current delay, doubling it up to 30 s.

"Drop" means: close the socket **and run the close handling yourself** with code 1006. A relay that died never completes the closing handshake, so the socket's own close event may come much later.

`disconnect` (used when settings change) clears the timers and closes with `CLOSE_BY_USER`, without retrying.

**2.5 `background.ts`: survive restarts.** Chrome stops an idle service worker after about 30 seconds, and every variable is lost. Register every listener during the worker's first run, before any `await`:

- an alarm `reconnect` every 30 s, created only if `chrome.alarms.get` finds none, because creating it again restarts its countdown;
- on the alarm and on `chrome.runtime.onStartup`, call `reconnectIfAllowed`; also call it once directly.

`reconnectIfAllowed` does nothing when the stored status is `unauthorized` or `replaced` (the user must act), and otherwise connects.

**2.6 Storage is the control channel.** The popup never messages the worker; it only writes `settings`. `background.ts` listens to `chrome.storage.onChanged` and, when `connectionChanged` says so, calls `restartWithNewSettings`: disconnect, reset the retry delay, and connect again if `enabled`. The change event also wakes a sleeping worker.

**2.7 Popup.** `pages/popup.html` holds the markup and CSS; `popup/popup.ts` the logic; `popup/view.ts` the text, kept free of DOM and `chrome` so it can be tested. The popup shows the relay URL, the main button and a status line. One `render` recomputes everything from the saved settings, the stored status and the URL field, and runs on every input and storage change.

| Main button | When                                                                | Saves                                        |
| ----------- | ------------------------------------------------------------------- | -------------------------------------------- |
| Connect     | Not enabled                                                         | `enabled: true`, the URL, `connectNonce + 1` |
| Reconnect   | The URL field changed, or the state is `unauthorized` or `replaced` | the same                                     |
| Cancel      | Enabled but not connected yet                                       | `enabled: false`, `connectNonce + 1`         |
| Disconnect  | Connected                                                           | the same                                     |

Save through one helper that also updates the popup's copy of the settings at once, so a second change made before storage reports the first does not undo it.

**2.8 Start-up commands.** A "Start-up" section shows two commands with Copy buttons: how to start the relay, and the `claude mcp add` line for the saved URL (`claudeCodeCommand` in `view.ts`). An extension cannot learn its own folder, so `stamp.ts` writes the absolute path of `relay/relay.ts` to `extension/dist/install.json` at build time (`build` becomes `tsc -p extension && node stamp.ts`), and the popup reads it. Without the file, it shows `npm run relay`.

**2.9 Tests.** `connectionChanged` (`settings.test.ts`): only connection fields reconnect; a first save reconnects; settings saved before a field existed compare equal. `view.ts` (`popup-view.test.ts`): the status text covers all six states; the client command appends `/mcp` without a double slash. `parseToRelay` (`relay-lib.test.ts`): accepts hello and ping, drops `pong`, invalid JSON, unknown types and oversized hellos.

## Interfaces

| Name                                                       | Where                      | Shape                                                   |
| ---------------------------------------------------------- | -------------------------- | ------------------------------------------------------- |
| `Settings`                                                 | `shared/settings.ts`       | `{ url, token, enabled, connectNonce, … }`              |
| `Status`                                                   | `shared/settings.ts`       | `{ state, detail? }`                                    |
| `loadSettings`, `saveSettings`, `loadStatus`, `saveStatus` | `shared/settings.ts`       | Async functions over the two stores                     |
| `connectionChanged`                                        | `shared/settings.ts`       | before, after → boolean (pure)                          |
| Close codes                                                | `shared/protocol.ts`       | `CLOSE_BY_USER`, `CLOSE_UNAUTHORIZED`, `CLOSE_REPLACED` |
| `reconnectIfAllowed`, `restartWithNewSettings`             | `connection/connection.ts` | Called by `background.ts`                               |

## Done when

- `[auto]` `npm run check`, `npm run build` and `npm test` pass; `extension/dist/install.json` exists.
- `[browser]` With the relay running, press Connect: the relay logs "extension connected: Chrome v0.1.0" (your version) and the popup shows Connected.
- `[browser]` Stop the relay: within about 30 s the popup shows "Relay not responding". Start it again: the extension reconnects with no click.
- `[browser]` On `chrome://extensions`, stop the service worker: within 30 s the alarm restarts it and the relay logs a new connection.
- `[browser]` Connect a second browser profile to the same relay: the first shows "Taken over". Press Reconnect in the first: it takes the relay back.
- `[browser]` Restart the browser with the extension left connected: it reconnects by itself.

## Pitfalls

- **Reconnect must change the stored value.** Storage fires a change event only when a value differs, so saving identical settings does nothing. Incrementing `connectNonce` guarantees a change.
- **Module-level variables die with the service worker.** Anything that must survive goes in storage. Design every handler so that a cold start does the right thing.
- **Do not show `connecting` on every retry.** Keep showing `unreachable` during retries, or the popup flickers.
- **The browser's WebSocket API cannot set headers**, which is why the token travels inside `hello` rather than an `Authorization` header.

## Carry forward

- Exactly one extension socket per relay; the newest wins.
- The worker reacts to settings only through storage change events, and reconnects only for connection fields.
- `status` in session storage is the single source of truth for the popup.
