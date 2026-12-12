# Inspect Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `read_console_messages` and `read_network_requests`, so the agent can see a page's console, JavaScript errors, Chrome's warnings and network requests, with secrets hidden.

**Architecture:** Network notes already flow from Chrome for auto-wait; `cdp.ts`'s listener also feeds them to a pure per-tab request list. The console is read on request: `Runtime` and `Log` turned on and straight off, with a temporary event tap collecting what Chrome replays. Pure files (`messages.ts`, `redact.ts`, `network-log.ts`) hold all shaping and hiding, and are unit-tested; `inspect.ts` holds the `chrome`-dependent glue.

**Tech Stack:** TypeScript (ES2022), Chrome MV3 `chrome.debugger` (CDP 1.3), `devtools-protocol` types, Zod (relay), `node:test`.

**Spec:** [docs/Status/How-it-works/inspect.md](../../Status/How-it-works/inspect.md), build steps in [docs/Build-guide/step-10-inspect.md](../../Build-guide/step-10-inspect.md).

## Global Constraints

- Never leave `Runtime` on: only `read_console_messages` sends `Runtime.enable`, and `Runtime.disable` runs in a `finally`.
- Nothing new is enabled at attach; `Network.enable` and its 10 MB / 5 MB caps in `cdp.ts` stay as they are.
- Filters match plain text, case ignored; never build a `RegExp` from agent input.
- Sizes: 500 requests kept per tab; list default 50, max 500; console default 100; reply text 10,000 characters per call with `offset`/`nextOffset`; sent body 2,000 characters; one console message 1,000 characters.
- Secrets are hidden before cutting to size; hidden values read exactly `[hidden]`.
- Pure files make no `chrome` calls (tests load them from `extension/dist/`).
- Logs: timing only, never page content.
- Comments follow the repo's rules: why, not what; no history notes.
- Run Prettier on every changed file; `npm run check` and `npm test` pass after each task.
- Commit per task as `feature: Step-N-<what was done>`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Stage files by name.

## Review Focus

- A pattern with regex characters, such as `(` or `.*`: matched as plain text, no throw (tests in Tasks 1 and 3).
- A 2 MB JSON reply: hiding runs on the whole body and stays fast enough, under 300 ms (test in Task 2).
- A body labelled JSON that is not valid JSON: falls back to value hiding, no throw (test in Task 2).
- A redirect chain: one entry per Chrome request id, showing the final URL and status (test in Task 3).
- `Runtime.enable` failing, or the tab closing mid-read: `Runtime.disable` still attempted, the tap removed, `CDP_ERROR` returned (Chrome check in Task 1).

---

### Task 1: `read_console_messages` end to end

Built first: it is the one idea not yet proven inside the extension.

**Files:**

- Create: `extension/src/tools/inspect/messages.ts` (pure)
- Create: `extension/src/tools/inspect/inspect.ts`
- Modify: `extension/src/cdp/cdp.ts` (event tap)
- Modify: `extension/src/shared/protocol.ts`, `extension/src/tools/tools.ts`, `relay/mcp/tools.ts`
- Modify: `extension/src/tools/page/world.ts` (the "never sent" comment)
- Modify: `test/pages/test_network.html` (console section)
- Test: `test/messages.test.ts`

**Interfaces:**

- Produces, `messages.ts`:
  - `interface ConsoleMessage { level: "error" | "warning" | "info" | "log" | "debug"; text: string; time: number }`
  - `fromConsoleCall(e: Protocol.Runtime.ConsoleAPICalledEvent): ConsoleMessage`
  - `fromException(e: Protocol.Runtime.ExceptionThrownEvent): ConsoleMessage`
  - `fromLogEntry(e: Protocol.Log.EntryAddedEvent): ConsoleMessage`
  - `selectMessages(all: ConsoleMessage[], filter: { onlyErrors?: boolean; pattern?: string; limit?: number }, hide?: (text: string) => string): { total: number; messages: string[] }`
- Produces, `cdp.ts`: `tapEvents(tabId: number, listener: (method: string, params: object) => void): () => void`
- Produces, `protocol.ts`: `ReadConsoleMessagesArgs { tabId: number; onlyErrors?: boolean; pattern?: string; limit?: number }`; `"read_console_messages"` in `ToolName`
- Produces, `inspect.ts`: `readConsoleMessages(tabId: number, args: ReadConsoleMessagesArgs): Promise<object>`

- [ ] **Step 1: Write `test/messages.test.ts`**

```ts
test("messages: a console call becomes one line with its level", ...)
  // fromConsoleCall({ type: "log", args: [{type:"string",value:"hello"}, {type:"object",description:"Object"}, {type:"number",value:42}], timestamp: 1, ... })
  // selectMessages([...]).messages → ["[log] hello Object 42"]
test("messages: console.error and console.assert are errors; warning is warning", ...)
test("messages: an uncaught error shows its first line and where it was thrown", ...)
  // exception description "TypeError: x is undefined\n    at save (https://shop.com/js/app.js:42:13)",
  // stackTrace.callFrames[0] = { functionName: "save", url: "https://shop.com/js/app.js", lineNumber: 41 }
  // → "[error] TypeError: x is undefined at save (app.js:42)"
test("messages: Chrome's own warnings are marked (Chrome)", ...)
  // fromLogEntry({ entry: { source: "network", level: "error", text: "Failed to load resource: ...", timestamp: 3 } })
  // → "[error] (Chrome) Failed to load resource: ..."
test("messages: onlyErrors, pattern (plain text, case ignored) and limit keep the newest", ...)
  // pattern "(" matches "call (1)" and does not throw; limit 2 of 5 → the last two, oldest first; total stays 5
test("messages: each message is cut to 1,000 characters after hiding", ...)
  // hide = t => t.replace("secret-value", "[hidden]"); 1,500-char text → 1,000 chars, hidden first
test("messages: messages come out in time order", ...)
```

- [ ] **Step 2: Run `npm test`; expect FAIL** (module missing).

- [ ] **Step 3: Implement `messages.ts`.** Levels: console `error`/`assert` → error, `warning` → warning, `info` → info, `debug` → debug, others → log; Log `verbose` → debug, `info`, `warning`, `error` as they are; exceptions → error. Argument text: primitives by `value` (`String(value)`, `undefined` for type undefined), objects by the first line of `description`, else their `type`. Exceptions: first line of `exception.description`, else `exceptionDetails.text`. A location ` at <function or (anonymous)> (<last URL path part>:<line + 1>)` is added for exceptions, and for console errors and warnings when `stackTrace.callFrames[0]` exists. `total` counts every message before filtering; the line is hidden with `hide`, then cut to 1,000 characters.

- [ ] **Step 4: Run `npm test`; expect PASS.**

- [ ] **Step 5: Add `tapEvents` to `cdp.ts`.** A `Map<number, Set<listener>>`; the existing `onEvent` listener calls each tap for the event's tab after its current branches; the returned function removes the tap. Add `tapEvents` to the file's header comment.

- [ ] **Step 6: Implement `readConsoleMessages` in `inspect.ts`.** Collect with `tapEvents` (`Runtime.consoleAPICalled` → `fromConsoleCall`, `Runtime.exceptionThrown` → `fromException`, `Log.entryAdded` → `fromLogEntry`); send `Runtime.enable` then `Log.enable`; in `finally`, send `Runtime.disable` and `Log.disable` (each `.catch(() => undefined)`), then remove the tap. Collect until `Runtime.disable` has returned. Return `{ tabId, ...selectMessages(collected, args) }` (Task 2 adds `hide`).

- [ ] **Step 7: Wire the tool.** `ToolName` and `ReadConsoleMessagesArgs` in `protocol.ts`; a `read_console_messages` handler in `tools.ts`, like `get_page_text`'s; a definition in `relay/mcp/tools.ts`: `tabId` int, `onlyErrors` boolean optional, `pattern` string min 1 optional, `limit` int 1 to 1,000 optional. Description: what it returns, current page only, `limit` default 100, text match, untrusted output, `BLOCKED`. Not added to `WAITS_AFTER`. Update the `tools.ts` header file list and `world.ts`'s comment ("never sent" → only `read_console_messages` sends it, for the moment of a read).

- [ ] **Step 8: Add a console section to `test_network.html`:** buttons for `console.log`, `console.error`, a thrown error (`setTimeout(() => { throw … })`), a missing image (404), and a line logging a JWT and a card number (`4111 1111 1111 1111`).

- [ ] **Step 9: `npm run check`, `npm test`, Prettier; `npm run build`.** Ask the user to reload the extension and restart the relay.

- [ ] **Step 10: Chrome check.** With `node test/server.ts` running, on `http://127.0.0.1:8123/test_network.html`: click the four console buttons, then `read_console_messages`: all lines present, the 404 marked `(Chrome)`; `onlyErrors` → errors only; `navigate` to the page again → only the new page's messages. A second call returns the same messages (Chrome replays). The extension's background log shows no error from `Runtime.disable`. If the stored messages arrive after `Runtime.disable` returns, add a 50 ms wait before removing the tap and note it in a comment.

- [ ] **Step 11: Commit** `messages.ts`, `inspect.ts`, `cdp.ts`, `protocol.ts`, `tools.ts`, `world.ts`, `relay/mcp/tools.ts`, `test/messages.test.ts`, `test/pages/test_network.html`: `feature: Step-1-read_console_messages, console read on request`.

### Task 2: Hiding secrets (`redact.ts`)

**Files:**

- Create: `extension/src/tools/inspect/redact.ts` (pure)
- Modify: `extension/src/tools/inspect/inspect.ts` (pass `hideSecretValues` to `selectMessages`)
- Test: `test/redact.test.ts`

**Interfaces:**

- Produces: `HIDDEN = "[hidden]"`, `isSecretName(name: string): boolean`, `hideSecretValues(text: string): string`, `hideHeaders(headers: Record<string, string>): Record<string, string>`, `hideUrl(url: string): string`, `isLoginUrl(url: string): boolean`, `hideBody(body: string, contentType: string | undefined): string`

- [ ] **Step 1: Write `test/redact.test.ts`**

```ts
test("redact: names containing a listed word are secret, capitals ignored", ...)
  // isSecretName: "Authorization", "X-Api-Key", "access_token", "userPassword", "PHPSESSID" (sid) → true
test("redact: short words match only the whole name", ...)
  // "pin", "OTP", "cvv" → true; "shipping", "footprint", "passenger" → false
test("redact: secret-looking values are hidden wherever they are", ...)
  // JWT "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456", "Bearer abcdefgh12345678",
  // "ghp_" + 36 chars, "AKIA" + 16 [A-Z2-7], "AIza" + 35 chars, "sk_live_abc123def456",
  // a "-----BEGIN PRIVATE KEY-----…-----END PRIVATE KEY-----" block, card "4111 1111 1111 1111" → each becomes "[hidden]"
test("redact: ids, hashes and numbers that fail the card checksum stay", ...)
  // a UUID, a 40-char hex hash, "1234567890123456" (fails Luhn) unchanged
test("redact: headers by name and by value", ...)
  // { authorization: "x", "content-type": "application/json", "x-trace": "Bearer abcdefgh12345678" }
  // → authorization and x-trace "[hidden]", content-type kept
test("redact: URL parameters by name and value", ...)
  // "https://a.com/data?access_token=abc&page=2" → "https://a.com/data?access_token=[hidden]&page=2"
test("redact: login addresses match whole path parts", ...)
  // isLoginUrl: "/api/auth/login", "/users/sign_in", "/oauth/token", "/login.php" → true; "/api/authors", "/blog/login-tips" → false
test("redact: JSON bodies hide secret fields at any depth and secret values", ...)
  // '{"user":{"email":"a@b.c","password":"hunter2"},"items":[{"token":"t"}],"note":"eyJ…JWT"}'
  // → password, token and the JWT "[hidden]"; email and structure kept
test("redact: form bodies, URL-encoded and multipart", ...)
  // "email=a%40b.c&pwd=hunter2" → "email=a%40b.c&pwd=[hidden]"
  // multipart part name="password" → its content "[hidden]"
test("redact: a body that is not valid JSON falls back to value hiding", ...)
test("redact: a 2 MB JSON body is hidden in under 300 ms", ...)
```

- [ ] **Step 2: Run `npm test`; expect FAIL.**

- [ ] **Step 3: Implement `redact.ts`** with the lists exactly as in inspect.md's "Hiding secrets": the partial-match words, the whole-name words (`otp`, `pin`, `pass`, `cvv`, `cvc`, `ssn`), the value patterns (gitleaks shapes; card numbers: 13 to 19 digits, spaces or dashes allowed, passing the Luhn check), and the login words. `isLoginUrl` compares each path part, lowercased and without a file extension, to the login words. `inspect.ts` finds the content type in the headers whatever its capitals. `hideBody` picks JSON for `application/json` or `+json`, URL-encoded for `application/x-www-form-urlencoded`, multipart by its `boundary`, else `hideSecretValues`. JSON is re-serialised compactly. Regexes are fixed, written in the file, and never nest an unbounded quantifier inside another (a bounded repeat such as `(?:\d[ -]?){12,18}` is fine).

- [ ] **Step 4: Run `npm test`; expect PASS.**

- [ ] **Step 5: In `inspect.ts`, pass `hideSecretValues` as `selectMessages`' `hide`.** Run `npm test`, Prettier.

- [ ] **Step 6: Commit** `redact.ts`, `inspect.ts`, `test/redact.test.ts`: `feature: Step-2-hiding secrets, three layers`.

### Task 3: Request list (`network-log.ts`)

**Files:**

- Create: `extension/src/cdp/network-log.ts` (pure)
- Modify: `extension/src/cdp/cdp.ts` (feed it; forget on detach)
- Test: `test/network-log.test.ts`

**Interfaces:**

- Consumes: nothing; the caller passes `hideUrl` in, so `cdp/` does not import `tools/`.
- Produces:
  - `MAX_REQUESTS = 500`
  - `interface RequestEntry { id: number; chromeId: string; method: string; url: string; type: string; status?: number; statusText?: string; mimeType?: string; failure?: string; size?: number; start: number; end?: number; requestHeaders: Record<string, string>; responseHeaders?: Record<string, string>; hasPostData: boolean; done: boolean }` (times in CDP seconds)
  - `recordStart(tabId: number, e: Protocol.Network.RequestWillBeSentEvent): void`
  - `recordResponse(tabId: number, e: Protocol.Network.ResponseReceivedEvent): void`
  - `recordFinished(tabId: number, e: Protocol.Network.LoadingFinishedEvent): void`
  - `recordFailed(tabId: number, e: Protocol.Network.LoadingFailedEvent): void`
  - `recordFromCache(tabId: number, chromeId: string): void`
  - `forgetTab(tabId: number): void`
  - `listRequests(tabId: number, filter: { urlPattern?: string; onlyFailed?: boolean; all?: boolean; limit?: number }, hide?: (url: string) => string): { total: number; requests: string[]; hiddenStatic: number }`
  - `requestLine(entry: RequestEntry, hide?: (url: string) => string): string`
  - `findRequest(tabId: number, id: number): RequestEntry | undefined`

- [ ] **Step 1: Write `test/network-log.test.ts`**

```ts
test("network-log: a request becomes one line with status, type, time and size", ...)
  // start (POST https://shop.com/api/save, Fetch, t=1.0), response 500, finished t=1.4 size 200
  // → "#1 POST https://shop.com/api/save → 500 (fetch, 0.4 s, 0.2 KB)"
test("network-log: pending and failed requests say so", ...)
  // "→ pending (fetch)"; failed "net::ERR_FAILED" → "→ failed: net::ERR_FAILED (fetch, …)"; a blockedReason or CORS error is shown too
test("network-log: a redirect updates the same entry", ...)
  // two recordStart with the same requestId (second with redirectResponse) → one entry, the final URL
test("network-log: successful static requests are hidden and counted unless all", ...)
  // Image 200, Script 200, Image 404, Fetch 200 → shown: Image 404 and Fetch; hiddenStatic 2; all → 4
test("network-log: urlPattern (plain text), onlyFailed and limit", ...)
  // pattern ".*" matches nothing literal and does not throw; onlyFailed keeps 4xx/5xx and failures; limit keeps the newest
test("network-log: keeps the newest 500 per tab; numbers keep counting", ...)
  // 505 starts → total 500, first remaining is #6
test("network-log: tabs are separate and forgetTab empties one", ...)
test("network-log: list lines pass each URL through hide", ...)
```

- [ ] **Step 2: Run `npm test`; expect FAIL.**

- [ ] **Step 3: Implement `network-log.ts`.** One `Map<tabId, entries[]>` plus a per-tab counter; find an entry by Chrome id searching from the end. Line (`requestLine`): `#<id> <METHOD> <hide(url)> → <status | pending | failed: reason> (<type lowercased>, <seconds to 1 decimal> s, <KB to 1 decimal> KB)`, leaving out the time and size it does not know. Static types: `Image`, `Font`, `Stylesheet`, `Script`, `Media`. `total` counts entries before filters; lines oldest first.

- [ ] **Step 4: Run `npm test`; expect PASS.**

- [ ] **Step 5: Feed it from `cdp.ts`.** In the existing branches, beside the `requests.ts` calls: `recordStart`, `recordResponse` (for every response, not only `data:`), `recordFinished`, `recordFailed`, `recordFromCache`; `forgetTab` in `onDetach`. Update the file's header comment.

- [ ] **Step 6: `npm run check`, `npm test`, Prettier. Commit** `network-log.ts`, `cdp.ts`, `test/network-log.test.ts`: `feature: Step-3-request list per tab`.

### Task 4: `read_network_requests`

**Files:**

- Modify: `extension/src/tools/inspect/inspect.ts`, `protocol.ts`, `tools.ts`, `relay/mcp/tools.ts`
- Modify: `test/server.ts`, `test/pages/test_network.html` (network cases)

**Interfaces:**

- Consumes: `listRequests`, `findRequest`, `requestLine` (Task 3, with `hideUrl` passed as `hide`); `hideHeaders`, `hideUrl`, `hideBody`, `isLoginUrl`, `HIDDEN` (Task 2); `sendCdpCommand`.
- Produces: `ReadNetworkRequestsArgs { tabId: number; urlPattern?: string; onlyFailed?: boolean; all?: boolean; limit?: number; requestId?: number; offset?: number }`; `readNetworkRequests(tabId: number, args: ReadNetworkRequestsArgs): Promise<object>`

- [ ] **Step 1: Implement `readNetworkRequests`.** Without `requestId`: `{ tabId, total, requests }`, plus `note` "N successful images, fonts, style sheets and scripts are not shown; set all to see them." when `hiddenStatic > 0`. With it: unknown → `ToolError("BAD_ARGS", "#<id> is not in the list for tab <tabId>. Call read_network_requests without requestId for the list.")`. Else `{ tabId, request: requestLine(entry, hideUrl) plus its statusText, requestHeaders, requestBody?, responseHeaders?, responseBody?, nextOffset?, note? }`:
  - `requestBody`: when `hasPostData`; `HIDDEN` when `isLoginUrl`; else `Network.getRequestPostData`, `hideBody`, cut to 2,000.
  - `responseBody`: `Network.getResponseBody`; base64 → note "binary reply, N bytes, not shown"; else `hideBody` on the whole text, then `slice(offset, offset + 10,000)`, `nextOffset` when more remains.
  - No reply: a `note` with the reason, from the entry when known (pending: "still loading, ask again shortly"; failed: "no reply: <failure>"; `size` over 5,000,000: "too large to keep (over 5 MB)"), else "no longer kept by Chrome".

- [ ] **Step 2: Wire the tool** as in Task 1 Step 7: `tabId` int, `urlPattern` string min 1, `onlyFailed` boolean, `all` boolean, `limit` int 1 to 500, `requestId` int min 1, `offset` int min 0, all optional but `tabId`. Description: list then details, static hidden by default, secrets hidden, `nextOffset`, untrusted output, `BLOCKED`.

- [ ] **Step 3: Test server endpoints** in `test/server.ts`: `/api/status?code=<n>` (JSON `{"error":"email already registered"}` with that status), `POST /api/login` (JSON `{"ok":true,"access_token":"<a JWT>"}`), `/api/long?chars=<n>` (JSON text of that length, at most 100,000), `/api/authors?shipping=<x>` (JSON echo).

- [ ] **Step 4: Network section in `test_network.html`:** buttons for a save to `/api/status?code=500` with an `Authorization: Bearer …` header and a JSON body; a login to `/api/login` with `{"usr":"me","pwd":"hunter2"}`; a POST of `{"field_7":"hunter2"}` to `/api/login`; a long reply (25,000 characters); a request to `/api/authors?shipping=fast`; and two images.

- [ ] **Step 5: `npm run check`, `npm test`, Prettier, `npm run build`.** Ask the user to reload the extension and restart the relay.

- [ ] **Step 6: Commit** `inspect.ts`, `protocol.ts`, `tools.ts`, `relay/mcp/tools.ts`, `test/server.ts`, `test/pages/test_network.html`: `feature: Step-4-read_network_requests, list and details`.

### Task 5: Chrome checks, docs, release

**Files:**

- Modify: `docs/Status/How-it-works/inspect.md`, `docs/Status/tool-roadmap.md`, `docs/Status/README.md`, `docs/Build-guide/step-10-inspect.md`, `docs/Architecture/04-extension.md`, `docs/tmp/tmp.txt`, `extension/manifest.json`

- [ ] **Step 1: Run every check in inspect.md** sections 1 to 3 on `test_network.html` (server: `node test/server.ts`), plus: an image's `requestId` (binary note), both tools in `browser_batch`, and the `newTabs` checks still open from auto-wait (`test_dynamic.html` section 5). Record each result.

- [ ] **Step 2: Fix any failure** with a regression test in the owning file's test, then re-run that check.

- [ ] **Step 3: Docs to "built"** (current state only): inspect.md status and the facts learned (event order, buffer behaviour); roadmap rows ✅ with the check date; README status line for step 10, the tool count (13) and a checks row; step 10's "Built so far"; an "Inspect" part in `04-extension.md` (files and flow); `tmp.txt`. Bump `manifest.json` version to `0.1.3`. Prettier.

- [ ] **Step 4: `npm run check`, `npm test`. Commit** the docs and manifest: `feature: Step-5-inspect tools checked in Chrome, docs updated`. Push only when the user asks.
