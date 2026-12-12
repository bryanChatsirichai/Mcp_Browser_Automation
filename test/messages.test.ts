import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fromConsoleCall,
  fromException,
  fromLogEntry,
  selectMessages,
} from "../extension/dist/tools/inspect/messages.js";

// Minimal CDP events: only the fields messages.ts reads. The casts keep the tests short.
function consoleCall(
  type: string,
  args: object[],
  timestamp: number,
  stackTrace?: object,
) {
  return fromConsoleCall({
    type,
    args,
    timestamp,
    executionContextId: 1,
    stackTrace,
  } as never);
}

function logEntry(level: string, text: string, timestamp: number) {
  return fromLogEntry({
    entry: { source: "network", level, text, timestamp },
  } as never);
}

const str = (value: string) => ({ type: "string", value });

test("messages: a console call becomes one line with its level", () => {
  const message = consoleCall(
    "log",
    [
      str("hello"),
      { type: "object", description: "Object" },
      { type: "number", value: 42 },
      { type: "undefined" },
    ],
    1,
  );
  assert.deepEqual(selectMessages([message], {}).messages, [
    "[log] hello Object 42 undefined",
  ]);
});

test("messages: console.error and console.assert are errors; warning is warning", () => {
  const lines = selectMessages(
    [
      consoleCall("error", [str("a")], 1),
      consoleCall("assert", [str("b")], 2),
      consoleCall("warning", [str("c")], 3),
      consoleCall("info", [str("d")], 4),
      consoleCall("debug", [str("e")], 5),
      consoleCall("table", [str("f")], 6),
    ],
    {},
  ).messages;
  assert.deepEqual(lines, [
    "[error] a",
    "[error] b",
    "[warning] c",
    "[info] d",
    "[debug] e",
    "[log] f",
  ]);
});

test("messages: an object argument shows only the first line of its description", () => {
  const message = consoleCall(
    "error",
    [
      str("Failed:"),
      {
        type: "object",
        subtype: "error",
        description: "TypeError: boom\n    at f (app.js:1:1)",
      },
    ],
    1,
  );
  assert.deepEqual(selectMessages([message], {}).messages, [
    "[error] Failed: TypeError: boom",
  ]);
});

test("messages: an uncaught error shows its first line and where it was thrown", () => {
  const message = fromException({
    timestamp: 1,
    exceptionDetails: {
      exceptionId: 1,
      text: "Uncaught",
      lineNumber: 41,
      columnNumber: 12,
      exception: {
        type: "object",
        subtype: "error",
        description:
          "TypeError: x is undefined\n    at save (https://shop.com/js/app.js:42:13)",
      },
      stackTrace: {
        callFrames: [
          {
            functionName: "save",
            url: "https://shop.com/js/app.js",
            lineNumber: 41,
            columnNumber: 12,
            scriptId: "1",
          },
        ],
      },
    },
  } as never);
  assert.deepEqual(selectMessages([message], {}).messages, [
    "[error] TypeError: x is undefined at save (app.js:42)",
  ]);
});

test("messages: an uncaught error without a stack uses the error's own address and line", () => {
  // Chrome sends no stackTrace for an error thrown from a timer, only url and lineNumber.
  const message = fromException({
    timestamp: 1,
    exceptionDetails: {
      exceptionId: 1,
      text: "Uncaught",
      url: "http://127.0.0.1:8123/test_network.html",
      lineNumber: 136,
      columnNumber: 16,
      exception: {
        type: "object",
        subtype: "error",
        description:
          "TypeError: boom\n    at http://127.0.0.1:8123/test_network.html:137:17",
      },
    },
  } as never);
  assert.deepEqual(selectMessages([message], {}).messages, [
    "[error] TypeError: boom at (anonymous) (test_network.html:137)",
  ]);
});

test("messages: an uncaught value without a description uses the exception text", () => {
  const message = fromException({
    timestamp: 1,
    exceptionDetails: {
      exceptionId: 1,
      text: "Uncaught 42",
      lineNumber: 0,
      columnNumber: 0,
    },
  } as never);
  assert.deepEqual(selectMessages([message], {}).messages, [
    "[error] Uncaught 42",
  ]);
});

test("messages: a console error gets where it was called; a log does not", () => {
  const stack = {
    callFrames: [
      {
        functionName: "",
        url: "https://shop.com/main.js?v=2",
        lineNumber: 9,
        columnNumber: 0,
        scriptId: "1",
      },
    ],
  };
  const lines = selectMessages(
    [
      consoleCall("error", [str("bad")], 1, stack),
      consoleCall("log", [str("fine")], 2, stack),
    ],
    {},
  ).messages;
  assert.deepEqual(lines, [
    "[error] bad at (anonymous) (main.js:10)",
    "[log] fine",
  ]);
});

test("messages: Chrome's own warnings are marked (Chrome)", () => {
  const lines = selectMessages(
    [
      logEntry("error", "Failed to load resource: 404", 1),
      logEntry("verbose", "Forced reflow", 2),
    ],
    {},
  ).messages;
  assert.deepEqual(lines, [
    "[error] (Chrome) Failed to load resource: 404",
    "[debug] (Chrome) Forced reflow",
  ]);
});

test("messages: onlyErrors, pattern (plain text, case ignored) and limit keep the newest", () => {
  const all = [
    consoleCall("log", [str("call (1)")], 1),
    consoleCall("error", [str("Error One")], 2),
    consoleCall("log", [str("call (2)")], 3),
    consoleCall("error", [str("error two")], 4),
    consoleCall("log", [str("other")], 5),
  ];
  assert.deepEqual(selectMessages(all, { onlyErrors: true }), {
    total: 5,
    messages: ["[error] Error One", "[error] error two"],
  });
  // "(" would throw as a regular expression; as plain text it matches.
  assert.deepEqual(selectMessages(all, { pattern: "(" }).messages, [
    "[log] call (1)",
    "[log] call (2)",
  ]);
  assert.deepEqual(selectMessages(all, { pattern: "ERROR" }).messages, [
    "[error] Error One",
    "[error] error two",
  ]);
  assert.deepEqual(selectMessages(all, { limit: 2 }), {
    total: 5,
    messages: ["[error] error two", "[log] other"],
  });
});

test("messages: each message is cut to 1,000 characters after hiding", () => {
  const text = "secret-value " + "x".repeat(1_500);
  const [line] = selectMessages([consoleCall("log", [str(text)], 1)], {}, (t) =>
    t.replace("secret-value", "[hidden]"),
  ).messages;
  assert.equal(line.length, 1_000);
  assert.ok(line.startsWith("[log] [hidden] xxx"));
});

test("messages: messages come out in time order", () => {
  const lines = selectMessages(
    [
      consoleCall("log", [str("third")], 30),
      logEntry("error", "first", 10),
      consoleCall("log", [str("second")], 20),
    ],
    {},
  ).messages;
  assert.deepEqual(lines, [
    "[error] (Chrome) first",
    "[log] second",
    "[log] third",
  ]);
});
