import { test } from "node:test";
import assert from "node:assert/strict";
import {
  claudeCodeCommand,
  downloadsSummary,
  JAVASCRIPT_SUMMARY,
  siteAccessSummary,
  STATUS_COPY,
} from "../extension/dist/popup/view.js";

test('JAVASCRIPT_SUMMARY: names each choice on the collapsed "Run code on websites" row', () => {
  assert.deepEqual(JAVASCRIPT_SUMMARY, {
    off: "never",
    ask: "asks first",
    allow: "always allowed",
  });
});

test("downloadsSummary: says on the collapsed row whether the user is asked", () => {
  assert.equal(downloadsSummary(true), "asks where to save");
  assert.equal(downloadsSummary(false), "saved without asking");
});

test("siteAccessSummary: describes the defaults and an active policy", () => {
  assert.equal(
    siteAccessSummary({
      blockedSites: [],
      allowedSites: [],
      allowFileUrls: false,
    }),
    "none blocked · all sites",
  );
  assert.equal(
    siteAccessSummary({
      blockedSites: ["a.com", "b.com"],
      allowedSites: ["c.com"],
      allowFileUrls: true,
    }),
    "2 blocked · only 1 allowed · file:// on",
  );
});

const EXPECTED =
  "claude mcp add --scope user --transport http browser http://127.0.0.1:8787/mcp";

test("claudeCodeCommand: appends /mcp to the relay URL", () => {
  assert.equal(claudeCodeCommand("http://127.0.0.1:8787"), EXPECTED);
});

test("claudeCodeCommand: a trailing slash does not double up", () => {
  assert.equal(claudeCodeCommand("http://127.0.0.1:8787/"), EXPECTED);
});

test("STATUS_COPY: covers exactly the six worker states with text", () => {
  assert.deepEqual(Object.keys(STATUS_COPY).sort(), [
    "connected",
    "connecting",
    "disconnected",
    "replaced",
    "unauthorized",
    "unreachable",
  ]);
  for (const { title, detail } of Object.values(STATUS_COPY)) {
    assert.ok(title.length > 0 && detail.length > 0);
  }
});
