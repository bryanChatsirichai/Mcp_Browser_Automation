// Chrome's console events as lines for read_console_messages (inspect.ts). Pure, so the tests can
// load this file. Design: docs/Status/How-it-works/inspect.md.
//
// Three events become messages: Runtime.consoleAPICalled (the page's console calls),
// Runtime.exceptionThrown (uncaught errors and unhandled promise rejections) and Log.entryAdded
// (Chrome's own warnings, such as a failed load, marked "(Chrome)").

import type { Protocol } from "devtools-protocol/types/protocol.js";

export interface ConsoleMessage {
  level: "error" | "warning" | "info" | "log" | "debug";
  text: string;
  /** When Chrome recorded it, in ms since the epoch: the order messages are shown in. */
  time: number;
}

/** Longer messages are cut, so one large dump cannot fill the agent's context. */
const MAX_MESSAGE_CHARS = 1_000;
const DEFAULT_LIMIT = 100;

export function fromConsoleCall(
  event: Protocol.Runtime.ConsoleAPICalledEvent,
): ConsoleMessage {
  const level = consoleLevel(event.type);
  const text = event.args.map(argumentText).join(" ");
  // Where the call was made helps with errors and warnings; for plain logs it is noise.
  const where =
    level === "error" || level === "warning"
      ? location(event.stackTrace?.callFrames[0])
      : "";
  return { level, text: text + where, time: event.timestamp };
}

export function fromException(
  event: Protocol.Runtime.ExceptionThrownEvent,
): ConsoleMessage {
  const details = event.exceptionDetails;
  const text =
    firstLine(details.exception?.description) ?? details.text ?? "Uncaught";
  return {
    level: "error",
    text: text + location(thrownAt(details)),
    time: event.timestamp,
  };
}

export function fromLogEntry(
  event: Protocol.Log.EntryAddedEvent,
): ConsoleMessage {
  const { level, text, timestamp } = event.entry;
  return {
    level: level === "verbose" ? "debug" : level,
    text: `(Chrome) ${text}`,
    time: timestamp,
  };
}

/**
 * The messages to return, oldest first: filtered, then the newest `limit`. `total` counts every
 * message read, before filtering. Each line is passed through `hide` before it is cut, so a cut
 * never leaves part of a secret.
 */
export function selectMessages(
  all: ConsoleMessage[],
  filter: { onlyErrors?: boolean; pattern?: string; limit?: number },
  hide: (text: string) => string = (text) => text,
): { total: number; messages: string[] } {
  // Plain text, not a regular expression: a pattern from the agent can never throw or hang.
  const pattern = filter.pattern?.toLowerCase();
  const lines = [...all]
    .sort((a, b) => a.time - b.time)
    .filter((message) => !filter.onlyErrors || message.level === "error")
    .map((message) =>
      hide(`[${message.level}] ${message.text}`).slice(0, MAX_MESSAGE_CHARS),
    )
    .filter((line) => !pattern || line.toLowerCase().includes(pattern));
  return {
    total: all.length,
    messages: lines.slice(-(filter.limit ?? DEFAULT_LIMIT)),
  };
}

function consoleLevel(
  type: Protocol.Runtime.ConsoleAPICalledEvent["type"],
): ConsoleMessage["level"] {
  switch (type) {
    case "error":
    case "assert":
      return "error";
    case "warning":
      return "warning";
    case "info":
      return "info";
    case "debug":
      return "debug";
    default:
      return "log";
  }
}

/**
 * Replayed messages come without previews, so an object shows only its description, such as
 * "Object" or "Array(3)". An error's description carries its stack; the first line is enough.
 */
function argumentText(argument: Protocol.Runtime.RemoteObject): string {
  if (argument.type === "undefined") {
    return "undefined";
  }
  if ("value" in argument) {
    return String(argument.value);
  }
  return (
    firstLine(argument.description) ??
    argument.unserializableValue ??
    argument.type
  );
}

type StackFrame = Pick<
  Protocol.Runtime.CallFrame,
  "functionName" | "url" | "lineNumber"
>;

/** Where an uncaught error was thrown, or undefined when Chrome does not say. */
function thrownAt(
  details: Protocol.Runtime.ExceptionDetails,
): StackFrame | undefined {
  const top = details.stackTrace?.callFrames[0];
  if (top) {
    return top;
  }
  // An error thrown from a timer comes without a stack trace, but with its own address and line.
  return details.url
    ? { functionName: "", url: details.url, lineNumber: details.lineNumber }
    : undefined;
}

/** " at save (app.js:42)": a stack frame, with the file name only and a 1-based line. */
function location(frame: StackFrame | undefined): string {
  if (!frame) {
    return "";
  }
  // String handling, not new URL(): Chrome's script addresses can be anything, and a throw here
  // would happen inside cdp.ts's event listener.
  const file = frame.url.split(/[?#]/)[0].split("/").pop() || frame.url;
  return ` at ${frame.functionName || "(anonymous)"} (${file}:${frame.lineNumber + 1})`;
}

function firstLine(text: string | undefined): string | undefined {
  return text?.split("\n")[0];
}
