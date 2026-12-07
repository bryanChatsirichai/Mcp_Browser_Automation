import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deniedError,
  javascriptOffError,
  requestFor,
  sameOrigin,
  settle,
  waitForAnswer,
} from "../extension/dist/approval/approval.js";

// The module keeps one record per request id, so each test uses its own ids.
const URL_A = "https://example.com/orders";
const CODE = "document.title";

test("waitForAnswer resolves with the user's answer, and the request is gone afterwards", async () => {
  const answer = waitForAnswer("a1", URL_A, CODE, 60_000);
  const request = requestFor("a1");
  assert.equal(request?.url, URL_A);
  assert.equal(request?.code, CODE);
  settle("a1", "allow");
  assert.equal(await answer, "allow");
  assert.equal(requestFor("a1"), undefined);
});

test("waitForAnswer gives the page its deadline, so it can count down", () => {
  const before = Date.now();
  void waitForAnswer("a2", URL_A, CODE, 60_000);
  const deadline = requestFor("a2")!.deadline;
  assert.ok(deadline >= before + 60_000 && deadline <= Date.now() + 60_000);
  settle("a2", "deny");
});

test("waitForAnswer keeps the first answer: the window closing after Deny changes nothing", async () => {
  const answer = waitForAnswer("a3", URL_A, CODE, 60_000);
  settle("a3", "deny");
  settle("a3", "closed");
  settle("a3", "allow");
  assert.equal(await answer, "deny");
});

test("waitForAnswer answers timeout when no answer comes in time, and a late Allow is ignored", async () => {
  assert.equal(await waitForAnswer("a4", URL_A, CODE, 10), "timeout");
  assert.equal(requestFor("a4"), undefined);
  settle("a4", "allow"); // must not throw
});

test("settle ignores an id that was never asked", () => {
  settle("never-asked", "allow");
  assert.equal(requestFor("never-asked"), undefined);
});

test("deniedError says why the code did not run, and not to retry or work around it", () => {
  const cases = [
    ["deny", /pressed Deny/],
    ["closed", /closed the approval window/],
    ["timeout", /did not answer in time/],
    ["site-changed", /left the site/],
  ] as const;
  for (const [reason, expected] of cases) {
    const error = deniedError(reason);
    assert.equal(error.code, "JS_DENIED");
    assert.match(error.message, expected);
    assert.match(error.message, /the code was not run/i);
    assert.match(
      error.message,
      /Do not run the same code again unless the user asks/,
    );
    assert.match(error.message, /do not work around it with other tools/);
  }
});

test("javascriptOffError points the user to the popup setting by its visible names", () => {
  const error = javascriptOffError();
  assert.equal(error.code, "JS_OFF");
  assert.match(
    error.message,
    /"Run code on websites" in the Browser Bridge popup/,
  );
  assert.match(error.message, /"Ask me first" or "Always allow"/);
  assert.match(error.message, /do not work around it with other tools/);
});

test("sameOrigin: the same site on another path is the same", () => {
  assert.equal(sameOrigin(URL_A, "https://example.com/cart?x=1#top"), true);
});

test("sameOrigin: another host, subdomain, scheme or port is not the same", () => {
  assert.equal(sameOrigin(URL_A, "https://example.org/orders"), false);
  assert.equal(sameOrigin(URL_A, "https://shop.example.com/orders"), false);
  assert.equal(sameOrigin(URL_A, "http://example.com/orders"), false);
  assert.equal(sameOrigin(URL_A, "https://example.com:8443/orders"), false);
});

test("sameOrigin: pages without an origin match only the exact same URL", () => {
  assert.equal(sameOrigin("about:blank", "about:blank"), true);
  assert.equal(sameOrigin("about:blank", URL_A), false);
  assert.equal(sameOrigin("data:text/html,a", "data:text/html,b"), false);
});

test("sameOrigin: a value that is not a URL never matches", () => {
  assert.equal(sameOrigin("", ""), false);
  assert.equal(sameOrigin("not a url", URL_A), false);
});
