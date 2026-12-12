import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HIDDEN,
  hideBody,
  hideHeaders,
  hideSecretValues,
  hideUrl,
  isLoginUrl,
  isSecretName,
} from "../extension/dist/tools/inspect/redact.js";

// Fake secrets in the real formats, so the value patterns have something to find.
const JWT =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const GITHUB = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const AWS = "AKIA" + "ABCDEFGHIJ234567";
const GOOGLE = "AIza" + "SyA1234567890abcdefghijklmnopqrstuv";
const CARD = "4111 1111 1111 1111";
const PRIVATE_KEY =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----";

test("redact: names containing a listed word are secret, capitals ignored", () => {
  for (const name of [
    "Authorization",
    "X-Api-Key",
    "access_token",
    "userPassword",
    "PHPSESSID",
    "x-csrf-token",
    "Set-Cookie",
  ]) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of ["content-type", "email", "page", "accept"]) {
    assert.equal(isSecretName(name), false, name);
  }
});

test("redact: short words match only the whole name", () => {
  for (const name of ["pin", "OTP", "cvv", "pass", "ssn"]) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of ["shipping", "footprint", "passenger", "compass"]) {
    assert.equal(isSecretName(name), false, name);
  }
});

test("redact: secret-looking values are hidden wherever they are", () => {
  for (const secret of [
    JWT,
    "Bearer abcdefgh12345678",
    GITHUB,
    AWS,
    GOOGLE,
    "sk_live_abc123def456",
    PRIVATE_KEY,
    CARD,
    "4111-1111-1111-1111",
  ]) {
    assert.equal(
      hideSecretValues(`before ${secret} after`),
      `before ${HIDDEN} after`,
      secret,
    );
  }
});

test("redact: ids, hashes and numbers that fail the card checksum stay", () => {
  for (const text of [
    "id 123e4567-e89b-12d3-a456-426614174000",
    "hash 2fd4e1c67a2d28fced849ee1bb76e7391b93eb12",
    "order 1234567890123456",
    "plain text with no secrets",
  ]) {
    assert.equal(hideSecretValues(text), text, text);
  }
});

test("redact: headers by name and by value", () => {
  assert.deepEqual(
    hideHeaders({
      authorization: "x",
      "content-type": "application/json",
      "x-trace": "Bearer abcdefgh12345678",
    }),
    {
      authorization: HIDDEN,
      "content-type": "application/json",
      "x-trace": HIDDEN,
    },
  );
});

test("redact: URL parameters by name and value", () => {
  assert.equal(
    hideUrl("https://a.com/data?access_token=abc&page=2"),
    "https://a.com/data?access_token=[hidden]&page=2",
  );
  assert.equal(
    hideUrl(`https://a.com/x?q=${JWT}#top`),
    "https://a.com/x?q=[hidden]#top",
  );
  assert.equal(hideUrl("https://a.com/plain"), "https://a.com/plain");
});

test("redact: login addresses match whole path parts", () => {
  for (const url of [
    "/api/auth/login",
    "https://shop.com/users/sign_in",
    "https://id.example.com/oauth/token?x=1",
    "/login.php",
    "/Account/SignUp",
  ]) {
    assert.equal(isLoginUrl(url), true, url);
  }
  for (const url of [
    "/api/authors",
    "/blog/login-tips",
    "https://login.example.com/home",
  ]) {
    assert.equal(isLoginUrl(url), false, url);
  }
});

test("redact: JSON bodies hide secret fields at any depth and secret values", () => {
  const body = JSON.stringify({
    user: { email: "a@b.c", password: "hunter2" },
    items: [{ token: "t" }, { name: "ok" }],
    note: JWT,
  });
  assert.equal(
    hideBody(body, "application/json; charset=utf-8"),
    JSON.stringify({
      user: { email: "a@b.c", password: HIDDEN },
      items: [{ token: HIDDEN }, { name: "ok" }],
      note: HIDDEN,
    }),
  );
  assert.equal(
    hideBody('{"apiKey":"k"}', "application/vnd.api+json"),
    '{"apiKey":"[hidden]"}',
  );
});

test("redact: form bodies, URL-encoded and multipart", () => {
  assert.equal(
    hideBody("email=a%40b.c&pwd=hunter2", "application/x-www-form-urlencoded"),
    "email=a%40b.c&pwd=[hidden]",
  );
  const multipart = [
    "--XyZ",
    'Content-Disposition: form-data; name="email"',
    "",
    "a@b.c",
    "--XyZ",
    'Content-Disposition: form-data; name="password"',
    "",
    "hunter2",
    "--XyZ--",
    "",
  ].join("\r\n");
  const hidden = hideBody(multipart, "multipart/form-data; boundary=XyZ");
  assert.ok(hidden.includes("a@b.c"));
  assert.ok(!hidden.includes("hunter2"));
  assert.ok(hidden.includes(HIDDEN));
});

test("redact: a body that is not valid JSON falls back to value hiding", () => {
  assert.equal(
    hideBody(`{"password": "x", broken ${JWT}`, "application/json"),
    `{"password": "x", broken ${HIDDEN}`,
  );
  assert.equal(hideBody(`<p>${CARD}</p>`, "text/html"), `<p>${HIDDEN}</p>`);
  assert.equal(hideBody(`${JWT}`, undefined), HIDDEN);
});

test("redact: a 2 MB JSON body is hidden in under 300 ms", () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => ({
    id: `row-${i}`,
    name: "x".repeat(60),
    token: "t",
  }));
  const body = JSON.stringify({ rows });
  assert.ok(body.length > 2_000_000);
  const started = performance.now();
  const hidden = hideBody(body, "application/json");
  const took = performance.now() - started;
  assert.ok(took < 300, `took ${took.toFixed(0)} ms`);
  assert.ok(!hidden.includes('"token":"t"'));
});
