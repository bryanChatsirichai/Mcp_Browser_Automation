// Runs the calls the relay sends, one at a time, and sends back exactly one result for each.
//
// Flow: connection.ts onRelayMessage → enqueueCall → waits its turn → runCall
//         → resultOf → runTool (tools.ts) → result sent on the socket the call came from

import { ToolError, toErrorBody } from "../shared/errors.js";
import type { Call, Result, ToRelay } from "../shared/protocol.js";
import { log, shortId } from "../shared/log.js";
import { runTool } from "../tools/tools.js";

// Nested inside the relay's 180 s call timeout, so the innermost limit fires first and the model
// gets the most specific message. Longer than the ~100 s idle limit of common tunnels, so behind
// one a call past 100 s is cut by the tunnel with a generic error instead.
const CALL_BUDGET_MS = 120_000;

// Calls run one at a time, in arrival order: two concurrent calls could otherwise each find no
// tab group and each create one.
let callQueue: Promise<void> = Promise.resolve();

/** Queues a call from the relay; it runs after every call that arrived before it. */
export function enqueueCall(webSocket: WebSocket, call: Call): void {
  const receivedAt = Date.now();
  callQueue = callQueue.then(() => runCall(webSocket, call, receivedAt));
}

/** Runs one call and sends its result on the socket the call came from, if that is still open. */
async function runCall(
  webSocket: WebSocket,
  call: Call,
  receivedAt: number,
): Promise<void> {
  const tag = `call ${shortId(call.id)} ${call.tool}`;
  log(`[runCall:] ${tag}: start (queued ${Date.now() - receivedAt}ms)`);

  const result = await resultOf(call, receivedAt);

  const elapsed = Date.now() - receivedAt;
  if (webSocket.readyState !== WebSocket.OPEN) {
    log(`[runCall:] ${tag}: result dropped, socket closed after ${elapsed}ms`);
    return;
  }
  log(
    `[runCall:] ${tag}: ${result.ok ? "ok" : result.error.code} in ${elapsed}ms`,
  );
  const message: ToRelay = result;
  log(
    `[flow] extension -> relay: call ${shortId(call.id)} ${result.ok ? "ok" : result.error.code}`,
  );
  webSocket.send(JSON.stringify(message));
}

/**
 * Runs the tool within what is left of the call's budget.
 * Never throws: any failure, including running out of time, becomes an error result.
 */
async function resultOf(call: Call, receivedAt: number): Promise<Result> {
  try {
    // The budget counts from arrival, so time spent waiting in the queue is included.
    const timeLeft = receivedAt + CALL_BUDGET_MS - Date.now();
    if (timeLeft <= 0) {
      throw new ToolError(
        "BUSY",
        "The browser was busy with earlier calls. This call was not run; retry it.",
      );
    }
    const work = runTool(call.tool, call.args, receivedAt + CALL_BUDGET_MS);
    // A call that loses the race may still fail later; that failure must not go unhandled.
    work.catch(() => undefined);
    const timeout = timeoutAfter(timeLeft);
    try {
      const data = await Promise.race([work, timeout.promise]);
      return { type: "result", id: call.id, ok: true, data };
    } finally {
      timeout.cancel();
    }
  } catch (error) {
    return {
      type: "result",
      id: call.id,
      ok: false,
      error: toErrorBody(error),
    };
  }
}

/**
 * A promise that rejects with a TIMEOUT ToolError after `ms`. Call cancel() once the race is
 * decided, so a call that finished in time leaves no timer behind.
 */
function timeoutAfter(ms: number): {
  promise: Promise<never>;
  cancel: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ToolError(
            "TIMEOUT",
            `The call took longer than ${Math.round(CALL_BUDGET_MS / 1000)}s and was abandoned. Its effects may still land in the page; check before retrying.`,
          ),
        ),
      ms,
    );
  });
  return { promise, cancel: () => clearTimeout(timer) };
}
