# Step 4: Debugger layer, navigation and per-call checks

**Goal.** The agent can open URLs in its own tabs, in the background, and cannot touch your other tabs or forbidden sites.

**Builds on.** Step 3. The checks arrive in the same step as the first tool that can reach a web page; do not postpone them.

## Background

`chrome.debugger` lets an extension attach to a tab, send it Chrome DevTools Protocol (CDP) commands such as `Page.navigate` or `Input.dispatchMouseEvent`, and receive CDP events. It needs the `debugger` permission, and while attached Chrome shows a "started debugging this browser" bar. Unlike content scripts, CDP input events are trusted by the page, and CDP works on background tabs.

## Files

```text
extension/src/cdp/cdp.ts            attach, send, detach                          (new)
extension/src/policy/policy.ts      checkUrl, addScheme, parseSites (pure)        (new)
extension/src/tools/tabs/tabs.ts    + navigateTab, goThroughHistory
extension/src/tools/tools.ts        + checkToolCall, navigate handler
extension/src/shared/settings.ts    + blockedSites, allowedSites, allowFileUrls
extension/src/popup/popup.ts        + Site access section
extension/src/popup/view.ts         + siteAccessSummary
extension/src/background.ts         + detach from every tab on Disconnect
extension/manifest.json             + "debugger" permission
relay/mcp/tools.ts                  + navigate
test/policy.test.ts                                                               (new)
```

## Sub-tasks

**4.1 `cdp/cdp.ts`: one way to send a command.** `sendCdpCommand(tabId, method, params)` attaches first (4.2), then calls `chrome.debugger.sendCommand`; a failure becomes `ToolError` `CDP_ERROR` with the method, the tab and the message. Type it with `devtools-protocol`'s `ProtocolMapping.Commands`, so a misspelt method or a wrong parameter fails the type check. Import it as a type only, so nothing lands in the built extension. **Only this file calls `chrome.debugger`.**

**4.2 Lazy, shared attach.** Keep a set of attached tab ids and a map of attaches in progress. `attachCdp` returns at once if the tab is attached, returns the in-flight promise if there is one (two calls never attach twice), and otherwise starts one and removes it from the map when it settles. An attach:

1. Attaches with protocol version `1.3`. If the error says the tab is already attached (an attachment left over from before a worker restart), detach and attach again. Any other failure, including a failed retry, is `CDP_ERROR` "Cannot attach to tab …".
2. Turns on focus emulation (`Emulation.setFocusEmulationEnabled`), ignoring a failure. Chrome does not paint a background tab and drops clicks on a page it has not painted; emulation makes the tab take input as if it were in front, without stealing focus. It ends with the attachment, so set it on every attach.
3. Adds the tab to the attached set.

A `chrome.debugger.onDetach` listener (tab closed, or the user cancelled the debugging bar) removes the tab, so the next call attaches again. `detachCdpFromAllTabs` waits for attaches in progress, then detaches from every tab Chrome lists as attached, ignoring failures (tabs another debugger holds are listed too).

**4.3 `policy/policy.ts`: `checkUrl(url, policy)`.** Throws `ToolError` `BLOCKED` for the first rule that applies:

```text
 empty, or about:blank                                allowed
 not parseable by the URL parser                      BLOCKED
 file:                                                BLOCKED unless "allow file:// URLs" is on
 any scheme other than http or https                  BLOCKED   (javascript:, data:, chrome:, …)
 an always-blocked cloud metadata host                BLOCKED   169.254.169.254 and its IPv6 forms,
                                                                169.254.170.2, 100.100.100.200,
                                                                metadata.google.internal, metadata,
                                                                fd00:ec2::254
 host equals, or is a subdomain of, a blocked entry   BLOCKED   (blocked wins over allowed)
 allowed list non-empty and host not covered by it    BLOCKED
 otherwise                                            allowed
```

Compare host names **as produced by the URL parser**, lower-cased, without a trailing dot. The parser turns `2852039166` and `0xa9fea9fe` into `169.254.169.254`, so parsing first catches those disguises. Metadata hosts match exactly, not as suffixes. The message ends with advice for the model: "Report it to the user; do not work around it."

Also export:

- `addScheme(url)`: adds `https://` to a URL without one, or `http://` for `localhost`, `127.x.x.x` and `[::1]`.
- `parseSites(text)`: turns the popup's lists (one entry per line, possibly with a scheme, path or `*.` prefix) into `{ sites, bad }`, where `bad` lists entries that name no host.

Tests (they import the compiled `extension/dist/policy/policy.js`): web pages, localhost and `about:blank` allowed; non-web schemes blocked; every metadata form blocked, including `2852039166` and the IPv4-mapped IPv6 form; metadata hosts match exactly; `file:` follows the setting; subdomains match but `notexample.com` does not; a non-empty allowed list; `addScheme`; `parseSites`.

**4.4 `checkToolCall`, in `runTool`, before every handler.** In this order:

```text
 navigate to a URL (not back or forward) ...... checkUrl(addScheme(url))
 no tabId, and the tool works without one ..... done           (tabs_list, tab_open, navigate)
 no numeric tabId ............................. BAD_ARGS
 tab not in the group ......................... NOT_IN_GROUP   (checkInGroup)
 tool is navigate or tab_close ................ done
 otherwise .................................... checkUrl on the tab's CURRENT URL
```

The last line matters most: the live URL is re-checked on every call, because pages redirect and links get clicked. `tab_close` is exempt so the agent can always close a tab that landed on a blocked page.

**4.5 Navigation** (`navigateTab`):

1. Add a `chrome.tabs.onUpdated` listener **before** navigating, or a fast load can finish unseen.
2. Send `Page.navigate`. If CDP throws (it cannot attach, for example on `chrome://` pages), fall back to `chrome.tabs.update`. If it returns an `errorText` other than `net::ERR_ABORTED` (downloads and in-page jumps cause that one), fail with `NAVIGATE_FAILED`.
3. Wait for `complete` after `loading`, for at most 30 s. A same-document navigation never reports `loading`; with none after 1.5 s, count it as done.
4. Return the tab and whether it is still loading.

**Back and forward** (`goThroughHistory`): read `Page.getNavigationHistory`, take the previous or next entry (none: `NAVIGATE_FAILED`), `checkUrl` it, go there with `Page.navigateToHistoryEntry`, then poll every 100 ms until that entry is current and the tab is `complete`, for at most 30 s. Not `chrome.tabs.goBack`: it skips the policy check, and skips pages the user never interacted with, which is every page the agent visits.

**The `navigate` tool:** arguments `url` (or `"back"` / `"forward"`) and optional `tabId`. Without a `tabId`, use the group's first tab, creating the group if needed; back and forward require a `tabId` (`BAD_ARGS`). Returns `{ tabId, url, stillLoading, ...tabContext }`, where `url` is the URL after any redirects.

**4.6 Popup: Site access.** A collapsible section with two text areas (blocked sites, allowed sites, one per line) and an "Allow file:// URLs" checkbox. Lists are saved when the user leaves a field, after `parseSites`; if any entry is bad, save **neither** list and name the bad entries. Dropping a bad entry from the allowed list could leave it empty, and an empty allowed list allows every site. Policy changes do not reconnect (`connectionChanged` ignores them): `checkToolCall` reads the settings on every call. The collapsed row shows a summary such as "2 blocked · all sites" (`siteAccessSummary`).

**4.7 Release.** When the user turns the connection off, `background.ts` calls `detachCdpFromAllTabs`, so the debugging bar disappears.

## Interfaces

| Name                              | Where                | Takes → returns                                    |
| --------------------------------- | -------------------- | -------------------------------------------------- |
| `sendCdpCommand`                  | `cdp/cdp.ts`         | tab id, method, params → the method's typed result |
| `detachCdpFromAllTabs`            | `cdp/cdp.ts`         | → nothing                                          |
| `checkUrl`                        | `policy/policy.ts`   | URL, policy → nothing, or throws `BLOCKED`         |
| `addScheme`, `parseSites`         | `policy/policy.ts`   | text → URL / `{ sites, bad }`                      |
| `checkToolCall`                   | `tools/tools.ts`     | tool, args → nothing, or throws                    |
| `navigateTab`, `goThroughHistory` | `tools/tabs/tabs.ts` | tab id, URL or direction → `{ tab, stillLoading }` |

## Done when

- `[auto]` `npm run check`, `npm run build` and `npm test` pass (policy tests included).
- `[browser]` `navigate {url: "example.com"}` with no tab id opens it in the group and returns the final URL; your current window keeps focus.
- `[browser]` The "started debugging this browser" bar appears on first use.
- `[browser]` `navigate {url: "http://169.254.169.254/"}` returns `BLOCKED` and does not load.
- `[browser]` With allowed = `example.com`: `wikipedia.org` is blocked; `example.com` works.
- `[browser]` `navigate` with the id of one of your own tabs returns `NOT_IN_GROUP`.
- `[browser]` `navigate {url: "back"}`, then `"forward"`, return to the same pages.
- `[browser]` Press Disconnect: the debugging bar disappears.

## Pitfalls

- **Do not string-match URLs.** `http://2852039166/` is `169.254.169.254`. Parse first.
- **Private addresses (`192.168.x.x`, `10.x.x.x`, `localhost`) are allowed** by these rules. Use the allowed list to restrict them (step 14 returns to this).
- **A redirect to a blocked site still loads.** The check stops the agent on its next call; it does not stop the request.
- **The policy sees host names, not IPs.** A DNS name that resolves to a metadata address is not caught.

## Carry forward

- `sendCdpCommand` is the only way to issue a CDP command, and it always attaches first.
- `checkToolCall` runs before every handler.
- New tools that take a URL (step 9's download) must call `checkUrl` in `checkToolCall`.

## Not built yet

- **A "let the agent use my other tabs" setting.** Every tool is limited to the group.
- **An early `RESTRICTED_PAGE` refusal** for `chrome:`, `edge:`, `devtools:` and extension-store pages. Chrome refuses to attach there, which surfaces as `CDP_ERROR`.
- **Blocking the whole link-local range** (`169.254.0.0/16`, `fe80::/10`) rather than the listed metadata hosts.
- **Hooks for later steps:** an "on attach" listener list, and CDP session ids for iframes. Steps 11 and 13 need them. Events already reach other files through `routeEvent` in `cdp.ts`, and `tapEvents` lets a read listen to one tab's events.
- **A short settle after attaching**, so the debugging bar's viewport change finishes before the first screenshot.
