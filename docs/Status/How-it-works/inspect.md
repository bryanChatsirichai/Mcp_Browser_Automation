# Inspect: reading the page's network and console

Two tools let the agent see what happens behind a page, as DevTools' Network and Console tabs show it:

- **`read_network_requests`** ([section 1](#1-read_network_requests)): what the page asked servers for, and what came back.
- **`read_console_messages`** ([section 2](#2-read_console_messages)): the page's console lines, its JavaScript errors and Chrome's own warnings.

What both share, safety and hiding secrets, is in [section 3](#3-both-tools).

**Status:** built and checked in Chrome on 2026-12-12, every check in sections 1 to 3 on test_network.html. Build step 10 ([step-10-inspect.md](../../Build-guide/step-10-inspect.md)).

## When the agent uses them

When the screen does not explain what happened, or the user asks it to debug a page:

| Situation                                  | What the tools show                                     |
| ------------------------------------------ | ------------------------------------------------------- |
| A click seems to do nothing                | `POST /api/save → 500`, or `TypeError: x is undefined`  |
| A form is rejected without a clear message | The reply: `{"error": "email already registered"}`      |
| The page is blank or stuck                 | Which request hangs, failed or was blocked (CORS, 404)  |
| The user's own web app has a bug           | Errors and requests, while the agent reproduces the bug |

Not after every step: routine work uses screenshots, `read_page` and `get_page_text`.

## 1. `read_network_requests`

### Arguments

| Argument     | Meaning                                                                               |
| ------------ | ------------------------------------------------------------------------------------- |
| `tabId`      | Required                                                                              |
| `urlPattern` | Only requests whose URL contains this text (case ignored)                             |
| `onlyFailed` | Only requests that failed or got a status of 400 or more                              |
| `all`        | Also successful images, fonts, style sheets, scripts and media, hidden by default     |
| `limit`      | The newest N, default 50, at most 500                                                 |
| `requestId`  | One request in full (headers, what the page sent, the reply) instead of the list      |
| `offset`     | With `requestId`: the reply character to start from, for a reply longer than one call |

### Example: "Why did Save fail?"

```text
read_network_requests { tabId: 5 }
  → { tabId: 5, total: 34, requests: [
        "#1  GET  https://shop.com/ → 200 (document, 0.3 s, 14 KB)",
        …
        "#31 GET  https://shop.com/api/cart → 200 (fetch, 0.1 s, 1.2 KB)",
        "#33 POST https://shop.com/api/save → 500 (fetch, 0.4 s, 0.2 KB)" ],
      note: "28 successful images, fonts, style sheets and scripts are not shown; set all to see them." }

read_network_requests { tabId: 5, requestId: 33 }
  → { tabId: 5, request: "#33 POST https://shop.com/api/save → 500 (fetch, 0.4 s, 0.2 KB)",
      statusText: "Internal Server Error",
      requestHeaders: { "content-type": "application/json", "authorization": "[hidden]" },
      requestBody: "{\"email\":\"a@b.c\"}",
      responseHeaders: { "content-type": "application/json" },
      responseBody: "{\"error\":\"email already registered\"}" }
```

Request numbers (`#33`) are the tool's own, counted per tab, so the agent never handles Chrome's internal ids.

A reply longer than one call comes in parts, as `get_page_text` does: the result gives `nextOffset`, and the agent calls again with `offset` set to it.

### How it works: recorded as it happens

- Network is already on for every tab the extension controls: auto-wait turns it on at attach. Chrome sends a short note at each request's start, reply and end.
- The listener in `cdp.ts` that feeds auto-wait also passes these notes to a request list per tab: method, URL, type, status, failure reason, size, timing and headers.
- Reply contents are not copied. They stay in Chrome's own buffer and are fetched only for one `requestId` (`Network.getResponseBody`); what the page sent comes from `Network.getRequestPostData`.
- History starts when the extension attaches to the tab. `navigate` attaches before the page loads, so a normal page load is recorded.

### Sizes

| What                    | Value                                                                                          | Why                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Requests kept per tab   | The newest 500                                                                                 | Several pages' worth, little memory                     |
| Reply text per call     | 10,000 characters, then `offset` for the rest                                                  | About 2,500 tokens; Chrome DevTools MCP uses 10,000 too |
| What the page sent      | 2,000 characters                                                                               | Usually a small form or JSON                            |
| A URL                   | 300 characters in the list, 2,000 with `requestId`; a longer one ends in `… (5188 characters)` | An inline `data:` image can be megabytes long           |
| Reply buffer (Chrome's) | 10 MB per tab, at most 5 MB per reply                                                          | Set in `cdp.ts` for auto-wait; shared, not changed      |

**When a reply is not available**, the details still show the status and headers, and say why: still loading, no reply (with the failure reason), too large to keep (over 5 MB), no content (a 204 or a redirect), or no longer kept by Chrome. A binary reply, such as an image, is noted with its size instead of shown. Replies do not survive the tab moving to another page, even on the same site: Chrome lets them go with the page (seen in Chrome). Repeating the action brings a new copy, when repeating it is safe.

### What it cannot see

- **Replies of a page the tab has left:** the request stays in the list, with its status and headers; the reply is gone.
- **Requests made before the extension attached:** for example the first load of a tab a click opened, attached at its first tool call.
- **Requests from cross-site iframes and workers:** they need build step 11.

### Checks

On [test_network.html](../../../test/pages/test_network.html) through the local test server; cases the page does not have yet are added with the feature.

| Case                           | Expected                                                   |
| ------------------------------ | ---------------------------------------------------------- |
| A search, then the list        | The search request with status 200                         |
| A save that fails with 500     | `onlyFailed` lists it; its `requestId` shows the reply     |
| A page with images and scripts | Hidden and counted in the note; `all` shows them           |
| A reply over 10,000 characters | The first 10,000 and `nextOffset`; `offset` reads the rest |
| An unknown `requestId`         | `BAD_ARGS`, pointing to the list                           |
| `navigate` to another page     | Both pages' requests are listed                            |

## 2. `read_console_messages`

### Arguments

| Argument     | Meaning                                           |
| ------------ | ------------------------------------------------- |
| `tabId`      | Required                                          |
| `onlyErrors` | Only errors                                       |
| `pattern`    | Only messages containing this text (case ignored) |
| `limit`      | The newest N, default 100                         |

### Example

```text
read_console_messages { tabId: 5, onlyErrors: true }
  → { tabId: 5, total: 7, messages: [
        "[error] TypeError: Cannot read properties of undefined (reading 'id') at save (app.js:42)",
        "[error] (Chrome) Failed to load resource: the server responded with a status of 500 ()" ] }
```

Chrome's own warnings are marked `(Chrome)`.

### How it works: read when asked

- The page's console lines and JavaScript errors come only through Chrome's `Runtime` channel, which the extension keeps off: sites can detect it while it is on.
- Chrome stores the current page's messages anyway, up to 1,000, and sends them all the moment `Runtime` is turned on. The `Log` channel does the same for Chrome's own warnings (404s, CORS and security blocks).
- So the tool turns both on, collects what Chrome sends, and turns both off again, within milliseconds. The extension keeps nothing: each call reads what Chrome holds for the current page.

```text
read_console_messages
  Runtime.enable, Log.enable    → Chrome sends the stored messages
  Runtime.disable, Log.disable  → off again, always, even after an error
  filter, keep the newest       → result
```

Checked in Chromium 158 (2026-12-12): turning `Runtime` on later delivered earlier `console` calls, an uncaught error and an unhandled promise rejection; `Log` delivered an earlier 404, and never carries `console` calls.

**`Runtime` is on only during a read**, for milliseconds, and only when the agent calls this tool; every other tool still never turns it on. To stop its use, deny the tool in Claude Code's permissions. The best-known way for a site to detect it stopped working in Chrome 137/138 ([Castle](https://castle.io/blog/why-a-classic-cdp-bot-detection-signal-suddenly-stopped-working-and-nobody-noticed)); weaker ways are reported to remain, and could notice only that moment.

### Sizes

| What                  | Value                     | Why                                         |
| --------------------- | ------------------------- | ------------------------------------------- |
| Messages Chrome keeps | The newest 1,000 per page | Chrome's own limit                          |
| One message           | 1,000 characters          | A long dump would flood the agent's context |

### What it cannot see

- **Messages of a page the tab has left:** Chrome clears them on navigation. The request list keeps that page's requests.
- **Contents of logged objects:** `console.log({ id: 5 })` shows as `Object`. Text, numbers and errors with their stack come through in full.
- **Messages from cross-site iframes and workers:** they need build step 11.

### Checks

| Case                                              | Expected                                     |
| ------------------------------------------------- | -------------------------------------------- |
| `console.log`, `console.error` and a thrown error | All three; `onlyErrors` shows the two errors |
| A missing image (404)                             | Chrome's warning, marked `(Chrome)`          |
| `navigate` to another page                        | Only the new page's messages                 |

## 3. Both tools

### Safety

- **The usual checks:** a tab in the group, the site policy (`BLOCKED`), and no open dialog (`DIALOG_OPEN`).
- **Secrets are hidden** before anything reaches the agent: see [Hiding secrets](#hiding-secrets).
- **No cookies or site storage:** they hold login sessions. Storage stays readable through `javascript_tool`, which asks the user first.
- **Separate tools, separate permissions:** the user can have Claude Code ask before one of them, for example `"ask": ["mcp__browser__read_network_requests"]` in `permissions` (`browser` is the server name given to `claude mcp add` in the README), since replies can hold personal data.
- **In a batch:** both tools only read, so `browser_batch` runs them like any other step.

### Hiding secrets

Three layers replace secret values with `[hidden]`, in the extension, before a result is returned. Each catches what the others miss. None can be complete: a site can send a password under any name, so the only guarantee is having Claude Code ask before `read_network_requests` runs (above).

**Layer 1: names.** A header, URL parameter or field (in JSON and form data, at any depth) whose name contains one of these words, capitals ignored, has its value hidden. This is the list every Sentry SDK must hide ([Sentry SDK spec](https://develop.sentry.dev/sdk/foundations/client/data-collection/)), plus `cookie`, `signature`, `certificate` and `private` from Rails' and Django's defaults:

```text
auth, token, secret, password, passwd, pwd, key, jwt, bearer, sso, saml, csrf, xsrf,
credentials, session, sid, identity, cookie, signature, certificate, private
```

Short words match only the whole name, because inside longer names they hit ordinary fields (`pin` in "shipping", `otp` in "footprint"): `otp`, `pin`, `pass`, `cvv`, `cvc`, `ssn` ([Rails defaults](https://github.com/rails/rails/blob/main/railties/lib/rails/generators/rails/app/templates/config/initializers/filter_parameter_logging.rb.tt)).

**Layer 2: values.** A value hidden by its shape, whatever its name: only formats that are very unlikely to be anything else, from the gitleaks secret scanner ([rules](https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml)).

| Secret                              | Looks like                                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Login token (JWT)                   | `eyJ…` `.` `eyJ…` `.` `…`                                                                                                                  |
| Authorization value                 | `Bearer …`, `Basic …`                                                                                                                      |
| GitHub, Slack, Stripe, npm          | `ghp_…`, `github_pat_…`, `xoxb-…`, `sk_live_…`, `npm_…`                                                                                    |
| AWS, Google, OpenAI, Anthropic keys | `AKIA…`, `AIza…`, `sk-…T3BlbkFJ…`, `sk-ant-…`                                                                                              |
| Private key                         | `-----BEGIN … PRIVATE KEY-----`                                                                                                            |
| Card number                         | 13 to 19 digits that pass the card checksum (as [Sentry](https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/) does) |

Long random strings in general are not hidden: replies are full of ids and hashes, and hiding them would hide most of what the agent needs.

**Layer 3: login requests.** When a part of the URL's path is one of these words, the whole of what the page sent is hidden, since passwords travel there under any field name. The reply still shows, through layers 1 and 2, so a message like `{"error": "wrong password"}` stays readable.

```text
login, logon, signin, sign-in, sign_in, signup, sign-up, register, auth, oauth,
token, session, password, sso, saml, 2fa, mfa, otp
```

A part of the path must match as a whole: `/api/auth/login` matches, `/api/authors` does not. These are the login routes of common frameworks, such as `/users/sign_in` (Devise) and `/oauth/token` (Auth0); no list covers every site.

**Where each layer applies**

| Where                                        | Names | Values | Login |
| -------------------------------------------- | ----- | ------ | ----- |
| Headers (`read_network_requests`)            | ✅    | ✅     |       |
| URL parameters (`read_network_requests`)     | ✅    | ✅     |       |
| What the page sent (`read_network_requests`) | ✅    | ✅     | ✅    |
| Replies (`read_network_requests`)            | ✅    | ✅     |       |
| Messages (`read_console_messages`)           |       | ✅     |       |

Bodies are hidden first and cut to size after, so half a secret never shows. Bodies that are neither JSON nor form data, such as HTML, get layer 2 only.

### Checks

| Case                                                                | Expected                                        |
| ------------------------------------------------------------------- | ----------------------------------------------- |
| A request with an `Authorization` header                            | `[hidden]`                                      |
| A login that sends a password, and a reply with an `access_token`   | Both values `[hidden]`; the other fields shown  |
| A password under an odd name, sent to `/api/login`                  | The whole sent body `[hidden]`; the reply shown |
| A JWT and a card number under harmless names, and in a console line | Both `[hidden]`                                 |
| `/api/authors` and a field named `shipping`                         | Not hidden                                      |
| Both tools in `browser_batch`                                       | Both run                                        |

## 4. Approaches considered

**Tool shape**

| Approach                                         | For                                                                        | Against                                                   |
| ------------------------------------------------ | -------------------------------------------------------------------------- | --------------------------------------------------------- |
| One `inspect` tool with a `mode`                 | About 30 lines and 100 tokens less                                         | Arguments that fit only one mode; one permission for both |
| **Two tools, Claude in Chrome's names (chosen)** | Each tool has only its own arguments; separate permissions; familiar names | Two definitions                                           |

**Where console messages come from**

| Approach                                                  | For                                              | Against                                              |
| --------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------- |
| `Runtime` always on (Playwright MCP, Chrome DevTools MCP) | Live; keeps earlier pages; shows object contents | Looks like open DevTools to the site, all the time   |
| A script in the page that wraps `console`                 | Live                                             | The page can see it, break it, or behave differently |
| `Log` only                                                | Never touches `Runtime`                          | Misses `console` lines and JavaScript errors         |
| **Read on request (chosen)**                              | Nothing extra runs between calls                 | Loses earlier pages' messages and object contents    |

## 5. Not in this version

- A hint in an action's result when one of its requests failed, such as `1 request failed: POST /api/save → 500`. Auto-wait already watches those requests.
- Issues (DevTools' Issues tab, from the experimental `Audits` channel), WebSocket messages, a notice when the tab crashes.
- Cookie names and settings, without values, if a real need appears.
- "Only what is new since my last look". Request numbers keep counting up, so new requests are easy to spot.

## 6. Code

| File                                            | Does                                                                                                |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `extension/src/tools/inspect/messages.ts` (new) | Turns Chrome's console events into lines, and filters them; no `chrome` calls, so it is unit-tested |
| `extension/src/tools/inspect/redact.ts` (new)   | The three layers that hide secrets; no `chrome` calls, so it is unit-tested                         |
| `extension/src/cdp/network-log.ts` (new)        | The request list per tab; no `chrome` calls, so it is unit-tested                                   |
| `extension/src/tools/inspect/inspect.ts` (new)  | The two tools: the list, one request's details with its reply, and the console read                 |
| `extension/src/cdp/cdp.ts`                      | Its listener passes network notes to the list, and console events to a read in progress             |
| `protocol.ts`, `tools.ts`, `relay/mcp/tools.ts` | The two tool names, their arguments, handlers and descriptions                                      |
