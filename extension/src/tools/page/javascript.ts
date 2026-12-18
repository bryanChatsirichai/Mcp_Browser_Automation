// javascript_tool: runs the model's code in the page, like the DevTools console. checkToolCall has
// already checked the tab, its URL and the user's JavaScript setting, and in "ask" mode the user
// has allowed this run (../../approval/).

import { sendCdpCommand } from "../../cdp/cdp.js";
import { ToolError } from "../../shared/errors.js";

/**
 * Longest the model's code is allowed to run. Under the 120 s limit on every call (calls.ts),
 * so the model gets this tool's own timeout message.
 */
const JS_TIME_LIMIT_MS = 45_000;
/**
 * Characters of result text; longer results are cut, to keep the model's context small.
 * No offset input, unlike get_page_text: the cut note tells the model to run its code again
 * with .slice(), so it can read the rest.
 */
const MAX_JS_OUTPUT = 25_000;

/**
 * Runs `code` in the page like the DevTools console: top-level await works and the last
 * expression's value is returned, as text. Throws JS_ERROR when the code throws, TIMEOUT after 45 s.
 */
export async function runJavaScript(
  tabId: number,
  code: string,
): Promise<string> {
  let { result, exceptionDetails } = await evaluate(tabId, code, true);
  // Top-level `return` is a syntax error; run it again inside an async function.
  if (
    exceptionDetails &&
    errorText(exceptionDetails).includes("Illegal return")
  ) {
    ({ result, exceptionDetails } = await evaluate(
      tabId,
      `(async () => {\n${code}\n})()`,
      false,
    ));
  }
  if (exceptionDetails) {
    // The message plus two stack frames.
    throw new ToolError(
      "JS_ERROR",
      errorText(exceptionDetails).split("\n").slice(0, 3).join("\n"),
    );
  }
  const text =
    result.type === "string"
      ? String(result.value)
      : result.value !== undefined
        ? JSON.stringify(result.value)
        : (result.unserializableValue ?? result.description ?? result.type);
  // Too long: send the first part, plus a note telling the model how to read the rest.
  return text.length > MAX_JS_OUTPUT
    ? `${text.slice(0, MAX_JS_OUTPUT)}\n[TRUNCATED: ${text.length - MAX_JS_OUTPUT} more characters. ` +
        `To read on, run the code again with .slice(${MAX_JS_OUTPUT}) on the result.]`
    : text;
}

async function evaluate(tabId: number, expression: string, replMode: boolean) {
  const run = sendCdpCommand(tabId, "Runtime.evaluate", {
    expression,
    replMode,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
    // Stops a busy loop such as while (true) {}; the race below covers a promise that never settles.
    timeout: JS_TIME_LIMIT_MS,
  });
  run.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeLimit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ToolError(
            "TIMEOUT",
            `The code ran longer than ${JS_TIME_LIMIT_MS / 1000} s. It may still be running in the page: check its effects before ` +
              "running more. For long jobs, start them without await and poll a window variable.",
          ),
        ),
      JS_TIME_LIMIT_MS,
    );
  });
  try {
    return await Promise.race([run, timeLimit]);
  } finally {
    clearTimeout(timer);
  }
}

function errorText(details: {
  text: string;
  exception?: { description?: string; value?: unknown };
}): string {
  // A thrown non-Error, such as throw "oops", has no description, only a value.
  return (
    details.exception?.description ??
    String(details.exception?.value ?? details.text)
  );
}
