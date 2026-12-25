import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findRequest,
  forgetTab,
  listRequests,
  missingReplyReason,
  recordFailed,
  recordFinished,
  recordFromCache,
  recordResponse,
  recordStart,
  requestLine,
} from "../extension/dist/cdp/network-log.js";

// The list is kept per tab, so each test uses its own tab id. Events carry only the fields
// network-log.ts reads; the casts keep the tests short.

function start(
  tabId: number,
  requestId: string,
  method: string,
  url: string,
  type: string,
  timestamp: number,
  extra: object = {},
) {
  recordStart(tabId, {
    requestId,
    type,
    timestamp,
    request: { method, url, headers: { accept: "*/*" } },
    ...extra,
  } as never);
}

function respond(tabId: number, requestId: string, status: number) {
  recordResponse(tabId, {
    requestId,
    response: {
      status,
      statusText: status === 200 ? "OK" : "Internal Server Error",
      mimeType: "application/json",
      headers: { "content-type": "application/json" },
    },
  } as never);
}

function finish(
  tabId: number,
  requestId: string,
  timestamp: number,
  size: number,
) {
  recordFinished(tabId, {
    requestId,
    timestamp,
    encodedDataLength: size,
  } as never);
}

test("network-log: a request becomes one line with status, type, time and size", () => {
  start(301, "r1", "POST", "https://shop.com/api/save", "Fetch", 1.0);
  respond(301, "r1", 500);
  finish(301, "r1", 1.4, 200);
  assert.deepEqual(listRequests(301, {}), {
    total: 1,
    requests: [
      "#1 POST https://shop.com/api/save → 500 (fetch, 0.4 s, 0.2 KB)",
    ],
    hiddenStatic: 0,
  });
  const entry = findRequest(301, 1);
  assert.equal(entry?.chromeId, "r1");
  assert.equal(entry?.statusText, "Internal Server Error");
  assert.deepEqual(entry?.responseHeaders, {
    "content-type": "application/json",
  });
  assert.equal(entry?.done, true);
});

test("network-log: pending and failed requests say so", () => {
  start(302, "p1", "GET", "https://a.com/slow", "Fetch", 1);
  start(302, "f1", "GET", "https://b.com/x", "XHR", 2);
  recordFailed(302, {
    requestId: "f1",
    timestamp: 2.1,
    type: "XHR",
    errorText: "net::ERR_FAILED",
    corsErrorStatus: {
      corsError: "MissingAllowOriginHeader",
      failedParameter: "",
    },
  } as never);
  assert.deepEqual(listRequests(302, {}).requests, [
    "#1 GET https://a.com/slow → pending (fetch)",
    "#2 GET https://b.com/x → failed: net::ERR_FAILED, CORS: MissingAllowOriginHeader (xhr, 0.1 s)",
  ]);
});

test("network-log: a redirect updates the same entry", () => {
  start(303, "d1", "GET", "https://a.com/old", "Document", 1);
  start(303, "d1", "GET", "https://a.com/new", "Document", 1.1, {
    redirectResponse: { status: 301 },
  });
  respond(303, "d1", 200);
  finish(303, "d1", 1.3, 1_000);
  assert.deepEqual(listRequests(303, {}).requests, [
    "#1 GET https://a.com/new → 200 (document, 0.3 s, 1.0 KB)",
  ]);
});

test("network-log: successful static requests are hidden and counted unless all", () => {
  start(304, "i1", "GET", "https://a.com/a.png", "Image", 1);
  respond(304, "i1", 200);
  start(304, "s1", "GET", "https://a.com/app.js", "Script", 2);
  respond(304, "s1", 200);
  start(304, "i2", "GET", "https://a.com/missing.png", "Image", 3);
  respond(304, "i2", 404);
  start(304, "x1", "GET", "https://a.com/api", "Fetch", 4);
  respond(304, "x1", 200);
  const shown = listRequests(304, {});
  assert.equal(shown.total, 4);
  assert.equal(shown.hiddenStatic, 2);
  assert.deepEqual(
    shown.requests.map((line) => line.split(" ")[0]),
    ["#3", "#4"],
  );
  assert.equal(listRequests(304, { all: true }).requests.length, 4);
});

test("network-log: urlPattern (plain text), onlyFailed and limit", () => {
  start(305, "a", "GET", "https://a.com/api/users", "Fetch", 1);
  respond(305, "a", 200);
  start(305, "b", "GET", "https://a.com/api/orders", "Fetch", 2);
  respond(305, "b", 500);
  start(305, "c", "GET", "https://a.com/API/cart", "Fetch", 3);
  recordFromCache(305, "c");
  const lines = (filter: object) =>
    listRequests(305, filter).requests.map((line) => line.split(" ")[0]);
  assert.deepEqual(lines({ urlPattern: "/api/" }), ["#1", "#2", "#3"]);
  // ".*" would match everything as a regular expression; as plain text it matches nothing.
  assert.deepEqual(lines({ urlPattern: ".*" }), []);
  assert.deepEqual(lines({ onlyFailed: true }), ["#2"]);
  assert.deepEqual(lines({ limit: 2 }), ["#2", "#3"]);
  assert.equal(findRequest(305, 3)?.done, true);
});

test("network-log: keeps the newest 500 per tab; numbers keep counting", () => {
  for (let i = 0; i < 505; i++) {
    start(306, `n${i}`, "GET", `https://a.com/${i}`, "Fetch", i);
  }
  const list = listRequests(306, { limit: 500 });
  assert.equal(list.total, 500);
  assert.ok(list.requests[0].startsWith("#6 "));
  assert.equal(findRequest(306, 5), undefined);
  assert.equal(findRequest(306, 505)?.url, "https://a.com/504");
});

test("network-log: tabs are separate and forgetTab empties one", () => {
  start(307, "t", "GET", "https://a.com/x", "Fetch", 1);
  start(308, "t", "GET", "https://b.com/y", "Fetch", 1);
  forgetTab(307);
  assert.equal(listRequests(307, {}).total, 0);
  assert.equal(listRequests(308, {}).total, 1);
});

test("network-log: list lines pass each URL through hide", () => {
  start(309, "h", "GET", "https://a.com/x?token=abc", "Fetch", 1);
  assert.deepEqual(
    listRequests(309, {}, (url) => url.replace("abc", "[hidden]")).requests,
    ["#1 GET https://a.com/x?token=[hidden] → pending (fetch)"],
  );
});

test("network-log: says why a reply is missing", () => {
  start(310, "pending", "GET", "https://a.com/slow", "Fetch", 1);
  start(310, "failed", "GET", "https://a.com/x", "Fetch", 2);
  recordFailed(310, {
    requestId: "failed",
    timestamp: 2.1,
    errorText: "net::ERR_CONNECTION_REFUSED",
  } as never);
  start(310, "big", "GET", "https://a.com/video", "Media", 3);
  respond(310, "big", 200);
  finish(310, "big", 4, 6_000_000);
  start(310, "empty", "POST", "https://a.com/ok", "Fetch", 5);
  respond(310, "empty", 204);
  finish(310, "empty", 5.1, 0);
  start(310, "old", "GET", "https://a.com/old", "Fetch", 6);
  respond(310, "old", 200);
  finish(310, "old", 6.1, 500);
  const reason = (id: number) => missingReplyReason(findRequest(310, id)!);
  assert.equal(reason(1), "still loading; ask again shortly");
  assert.equal(reason(2), "no reply: net::ERR_CONNECTION_REFUSED");
  assert.equal(reason(3), "too large to keep (over 5 MB)");
  assert.equal(reason(4), "this reply has no content");
  assert.equal(
    reason(5),
    "no longer kept by Chrome; repeating the action brings a new copy, when that is safe",
  );
});

test("network-log: a long URL is cut after hiding, and longer for one request in full", () => {
  const url = `https://a.com/x?token=abc&q=${"y".repeat(5_000)}`;
  start(311, "long", "GET", url, "Fetch", 1);
  const hide = (text: string) => text.replace("abc", "[hidden]");
  const hidden = hide(url);
  const [line] = listRequests(311, {}, hide).requests;
  assert.equal(
    line,
    `#1 GET ${hidden.slice(0, 300)}… (${hidden.length} characters) → pending (fetch)`,
  );
  assert.equal(
    requestLine(findRequest(311, 1)!, hide, 2_000),
    `#1 GET ${hidden.slice(0, 2_000)}… (${hidden.length} characters) → pending (fetch)`,
  );
});

test("network-log: a URL at the limit is shown whole", () => {
  const url = "https://a.com/".padEnd(300, "x");
  start(312, "fits", "GET", url, "Fetch", 1);
  assert.deepEqual(listRequests(312, {}).requests, [
    `#1 GET ${url} → pending (fetch)`,
  ]);
});
