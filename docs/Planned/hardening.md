# Hardening and release

What to settle before a release, and the checklist to run.

## Still to do

**One version number.** The relay reads its version from `package.json`, and `manifest.json` has its own. Have the build copy one into the other, so they cannot differ.

**Open policy decisions.** Each is a product decision. Record the choice in the README.

| Question                        | Now                                                                                              | Stricter option                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Other programs on this computer | Any of them, and any browser extension, can use the relay                                        | Accept only this extension's id, and ask MCP clients for a token                               |
| Private and intranet addresses  | Allowed                                                                                          | Refuse them and `localhost`, unless on the allowed list                                        |
| Link-local addresses            | Only the listed metadata hosts are blocked                                                       | Block all of `169.254.0.0/16` and `fe80::/10`                                                  |
| Iframes of other sites          | Read, unless the policy blocks them                                                              | Read only those on the allowed list                                                            |
| Dialogs                         | The agent answers each one                                                                       | A setting to dismiss them, or to accept only `alert`                                           |
| Asking the user                 | `javascript_tool` asks; the user picks files to upload and where downloads go; nothing else asks | "Ask first" for each site, or a read-only mode without clicks, typing, forms, code and uploads |
| Calls at the same time          | One queue for all tabs                                                                           | A queue for each tab                                                                           |

## Release checklist

Run it on a clean checkout. Write down what was not checked; do not assume it.

**Automated**

- [ ] `npm run check`, `npm run build`, `npm test` and `npm run format:check -- .` pass on the oldest supported Node.
- [ ] `chrome.debugger` is called only in `cdp/cdp.ts`, and nothing in `relay/` listens on `0.0.0.0`.

**Access**

- [ ] A forged `Host`, an `X-Forwarded-For` and a web `Origin` are each refused with 403.

**Connection**

- [ ] A restart of the relay, the service worker and the browser each recover without a click.
- [ ] A call fails at once when the socket drops, and with `BUSY` when it waited too long behind others.
- [ ] Reconnect works after "Taken over".

**Guardrails**

- [ ] Every text result is fenced; a page's copy of the tag and invisible characters are removed.
- [ ] A tab outside the group is refused, alone and in a batch.
- [ ] A tab that was redirected to a blocked site is refused on the next call.
- [ ] Metadata addresses are refused in decimal, hex and IPv6 form.
- [ ] `file_upload` attaches only what the user picked, and is refused in a batch.
- [ ] The user's own downloads are never listed, and the agent's are not saved before the user chooses.
- [ ] A bad entry in a site list is named, and nothing is saved.

**Behaviour**

- [ ] A click at a screenshot's coordinates lands, on a normal and a high-resolution screen and in a window wider than 1,568 px.
- [ ] Everything works in a tab behind another one, without the browser taking the focus.
- [ ] An old ref returns `STALE_REF` after a navigation.
- [ ] Refs, clicks and `form_input` work in iframes of the same site, of another site, and nested.
- [ ] `alert()` does not hang a call.
- [ ] Disconnect removes the debugging bar from every tab.
- [ ] Reading tools on a very large page return a limited result with a note.

**Documents**

- [ ] The README states the limits that remain, and [05-security.md](../Architecture/05-security.md#known-gaps) has the full list.
