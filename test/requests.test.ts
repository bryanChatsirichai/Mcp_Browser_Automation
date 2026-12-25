import { test } from "node:test";
import assert from "node:assert/strict";
import {
  requestFinished,
  requestStarted,
  watchRequests,
} from "../extension/dist/cdp/requests.js";

// The module keeps its watches per tab, so each test uses its own tab ids.

test("requests: counts the main frame's page loads and data requests until they finish", () => {
  const watch = watchRequests(201);
  requestStarted(201, "r1", "main", "Fetch");
  requestStarted(201, "r2", "main", "XHR");
  requestStarted(201, "r3", "main", "Document");
  assert.equal(watch.openCount("main"), 3);
  requestFinished(201, "r1");
  requestFinished(201, "r2");
  requestFinished(201, "r3");
  assert.equal(watch.openCount("main"), 0);
  watch.stop();
});

test("requests: images, scripts, pings and open connections are not waited for", () => {
  const watch = watchRequests(202);
  for (const type of [
    "Image",
    "Script",
    "Font",
    "Ping",
    "WebSocket",
    "EventSource",
    undefined,
  ]) {
    requestStarted(202, `r-${type}`, "main", type);
  }
  assert.equal(watch.openCount("main"), 0);
  watch.stop();
});

test("requests: requests from embedded frames, such as ads, are not waited for", () => {
  const watch = watchRequests(203);
  requestStarted(203, "ad", "frame-2", "Fetch");
  assert.equal(watch.openCount("main"), 0);
  assert.equal(watch.openCount(undefined), 0); // the main frame could not be read
  watch.stop();
});

test("requests: after countUntil new requests are left out, earlier ones still count", () => {
  const watch = watchRequests(204);
  requestStarted(204, "early", "main", "Fetch", 1_000);
  watch.countUntil(1_500);
  requestStarted(204, "in-window", "main", "Fetch", 1_400);
  requestStarted(204, "late", "main", "Fetch", 1_600);
  assert.equal(watch.openCount("main"), 2);
  watch.stop();
});

test("requests: a redirect keeps its id, so it counts once and finishes once", () => {
  const watch = watchRequests(205);
  requestStarted(205, "r1", "main", "Document");
  requestStarted(205, "r1", "main", "Document");
  assert.equal(watch.openCount("main"), 1);
  requestFinished(205, "r1");
  assert.equal(watch.openCount("main"), 0);
  watch.stop();
});

test("requests: a stopped watch counts nothing more", () => {
  const watch = watchRequests(206);
  watch.stop();
  requestStarted(206, "r1", "main", "Fetch");
  assert.equal(watch.openCount("main"), 0);
  requestFinished(206, "r1");
});
