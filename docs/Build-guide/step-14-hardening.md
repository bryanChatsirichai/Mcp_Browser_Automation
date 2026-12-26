# Step 14: Hardening and release checklist

**Goal.** Close the gaps the earlier steps leave open, prove the rules from every earlier step still hold, and document what the product does not protect against.

**Builds on.** Everything. The sub-tasks are independent; do them in the order given, which is by value.

## Sub-tasks

**14.1 Validate tool arguments at the relay.** Each tool's Zod schema in `relay/mcp/tools.ts` is both the JSON Schema served by `tools/list` and the validator the SDK runs on every call, so a malformed call is rejected with an `isError` result naming the field before it reaches the browser, and the two cannot drift apart. `browser_batch` validates each item's input against its own tool's schema.

**14.2 Complete the unit tests.** `test/` should cover every pure function, with cases on both the accept and the refuse side:

| Module                 | Functions                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `relay/relay-lib.ts`   | `isLocal`, `parseToRelay`, `fence`, `browserLaunchCommand`; from steps 9 and 12: `safeName`, `isUploadable`, `absolutize`, `tokenMatches` |
| `policy/policy.ts`     | `checkUrl`, `addScheme`, `parseSites`                                                                                                     |
| `tools/input/frame.ts` | `frameOf`, `toCss`                                                                                                                        |
| `tools/page/axtree.ts` | `printTree`                                                                                                                               |
| `shared/settings.ts`   | `connectionChanged`                                                                                                                       |
| `shared/errors.ts`     | `toErrorBody`                                                                                                                             |
| `popup/view.ts`        | `siteAccessSummary`, `claudeCodeCommand`, the status text                                                                                 |
| From later steps       | key handling (once moved out of `input.ts`), `find`'s parsing and scoring                                                                 |

**14.3 An end-to-end smoke test for the relay.** Start the relay as a child process on a free port, connect a **fake extension** with the `ws` client (it sends `hello` and answers every `call` with a canned `result`), and check over HTTP that:

- `tools/list` returns every tool;
- a call's result is fenced, with the same nonce in both tags;
- a hostile canned result containing the fence tag comes back defanged;
- closing the fake extension mid-call returns the disconnect error at once;
- a second fake extension makes the first close with 4409;
- a result sent on the replaced socket is ignored;
- (from step 9) a `file_upload` call with a path outside the roots never reaches the fake extension.

This covers the whole relay without a browser, and an agent can run it. Built as `test/relay.test.ts`, so `npm test` runs it, and `.github/workflows/checks.yml` runs every automated check on each pull request.

Two traps: wait for the relay to log a disconnect before starting the next case, because it notices a closed socket later than the client does; and pause the first socket to keep it able to send after it was replaced.

**14.4 Clean up stored files** (from step 9). At startup and then hourly, delete directories under `./files` older than a configurable age (for example `FILES_MAX_AGE_HOURS`, default 24). Only ever delete directories whose name is exactly 16 lower-case hex characters.

**14.5 One source for the version.** The relay reads its version from `package.json`. Have the build copy it into `manifest.json` too, so the two cannot differ.

**14.6 Decide the open policy questions.** Each is a product decision; record the choice in the README.

| Question                       | Behaviour now                                                          | Stricter option                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Private and intranet addresses | Allowed                                                                | Refuse RFC 1918 ranges and `localhost` unless on the allowed list                                                          |
| Link-local addresses           | Only listed metadata hosts blocked                                     | Block `169.254.0.0/16` and `fe80::/10`                                                                                     |
| Iframes                        | Not policy-checked (step 11)                                           | Skip frames whose URL fails `checkUrl` while reading                                                                       |
| JavaScript dialogs             | The agent answers each one (step 10)                                   | A setting to dismiss, or to accept only `alert`                                                                            |
| Confirmation                   | Only `javascript_tool` asks; the user picks the file for `file_upload` | A per-site "ask first" mode, or a read-only mode without clicks, typing, `form_input`, `javascript_tool` and `file_upload` |
| Parallelism                    | One global queue                                                       | A queue per tab                                                                                                            |

**14.7 Keep the README honest.** At minimum: the diagram, a quick start, the tool table, the environment variables, the guardrails, and a "Not covered" list: prompt injection is reduced, not solved; screenshots are not fenced; only `javascript_tool` and `file_upload` wait for the user; a redirect to a blocked site loads before the next call is stopped; requests a page makes itself are not checked. [docs/Architecture/05-security.md](../Architecture/05-security.md) keeps the full list.

## Release checklist

Run the whole list on a clean checkout. Every line maps to a rule from an earlier step; lines for steps not built yet apply once they are.

**Automated**

- [ ] `npm run check`, `npm run build`, `npm test` and `npm run format:check` pass on the minimum supported Node version.
- [ ] The relay smoke test (14.3) passes; it is part of `npm test`.
- [ ] Searching `extension/src` for `chrome.debugger` finds it only in `cdp/cdp.ts`.
- [ ] Searching `relay/` for `0.0.0.0` finds nothing.
- [ ] Every tool name has a handler, a definition and a schema (the type check enforces the handler).

**Access (steps 1, 12)**

- [ ] No token: a forged `Host`, `X-Forwarded-For` and a web `Origin` are each refused with 403.
- [ ] Token: a missing or wrong token gets 401 on `/mcp`, `/upload` and `/files`; `?token=` works only on `/files`.
- [ ] The extension with a wrong token is closed with 4401 and does not retry.

**Connection (steps 2, 3)**

- [ ] A relay restart, a service worker termination and a browser restart each recover without a click.
- [ ] A call in flight when the socket drops fails at once.
- [ ] A call that waits behind slow calls fails with `BUSY` before the relay's own timeout.
- [ ] Reconnect after "Taken over" actually reconnects.

**Guardrails (steps 3, 4, 8, 9)**

- [ ] Every text result is fenced; a result containing the fence tag and invisible characters comes back defanged and stripped.
- [ ] A tab outside the group is refused for every page tool, alone and inside a batch.
- [ ] A tab that redirected to a blocked site is refused on the next call.
- [ ] Metadata addresses are refused in decimal, hex and IPv4-mapped forms.
- [ ] Uploads: paths outside the roots, dot-files, dot-folders and symlinks to any of them are refused, alone and inside a batch.
- [ ] Downloads from before the connection are neither listed nor served.
- [ ] A bad entry in the allowed or blocked list is named and nothing is saved.

**Behaviour (steps 5 to 13)**

- [ ] A click at screenshot coordinates lands on the right element on a normal and a HiDPI display, and in a viewport wider than 1,568 px.
- [ ] Everything works on a background tab, without the browser taking focus.
- [ ] `STALE_REF` after navigation, with the recovery hint.
- [ ] Refs, clicks and `form_input` work in same-site, cross-site and nested iframes.
- [ ] `alert()` does not hang a call.
- [ ] The overlay never appears in a screenshot and never makes a tool call fail.
- [ ] Disconnect removes the debugging bar and the overlay from every tab.

**Output bounds**

- [ ] `read_page`, `get_page_text`, `javascript_tool`, `read_network_requests`, `read_console_messages` and `find` on a very large page each return a bounded result with a note.

## Done when

- `[auto]` Every item under "Automated" passes.
- `[browser]` Every other item was checked by hand or by a browser-capable agent, with the result written down. An unchecked item is listed as such, not assumed.
- The README states the decisions from 14.6 and the limits that remain.

## Pitfalls

- **Treating the checklist as paperwork.** Each line is a real failure mode from an earlier step; run them.
- **Fixing a failing check by loosening the check.** Fix the code, or record the limit.
- **Shipping without the "Not covered" list.** For a tool that drives a logged-in browser, the limits are part of the interface.

## Not built yet

- **14.5**, one version source: `manifest.json` still has its own copy.
- **14.4** waits for step 9; **14.6** decisions are open.

14.1 is built, 14.2 covers every pure module that exists today, and 14.3 is built except its `file_upload` case, which waits for uploads by path (step 9).
