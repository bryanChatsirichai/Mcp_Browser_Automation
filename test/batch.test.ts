import { test } from "node:test";
import assert from "node:assert/strict";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { runBatch } from "../relay/mcp/batch.ts";
import type { BatchAction } from "../relay/mcp/batch.ts";

/** A stand-in for runToolCall: records each call; a screenshot also returns an image part. */
function fakeRunStep(failAt?: number) {
  const calls: [string, Record<string, unknown>][] = [];
  const runStep = async (
    tool: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> => {
    calls.push([tool, args]);
    if (calls.length === failAt) {
      return { isError: true, content: [{ type: "text", text: "Error X" }] };
    }
    const image =
      args.action === "screenshot"
        ? [{ type: "image" as const, data: "AAAA", mimeType: "image/jpeg" }]
        : [];
    return { content: [{ type: "text", text: tool }, ...image] };
  };
  return { calls, runStep };
}

function texts(result: CallToolResult): string[] {
  return result.content.map((part) =>
    part.type === "text" ? part.text : part.type,
  );
}

test("runBatch runs steps in order, labels each and keeps images", async () => {
  const { calls, runStep } = fakeRunStep();
  const actions: BatchAction[] = [
    {
      name: "mcp__browser__computer",
      input: { action: "screenshot", tabId: 1 },
    },
    { name: "tabs_list" },
  ];
  const result = await runBatch(actions, runStep);
  assert.deepEqual(calls, [
    ["computer", { action: "screenshot", tabId: 1 }],
    ["tabs_list", {}],
  ]);
  assert.deepEqual(texts(result), [
    "Step 1: computer",
    "computer",
    "image",
    "Step 2: tabs_list",
    "tabs_list",
  ]);
  assert.equal(result.isError, undefined);
});

test("runBatch refuses the whole list, naming every problem, and runs nothing", async () => {
  const { calls, runStep } = fakeRunStep();
  const result = await runBatch(
    [
      { name: "foo", input: {} },
      { name: "browser_batch", input: { actions: [] } },
      {
        name: "javascript_tool",
        input: { action: "javascript_exec", tabId: 1, text: "1" },
      },
      { name: "computer", input: { action: "left_click" } },
      { name: "navigate", input: { url: "example.com" } },
    ],
    runStep,
  );
  assert.equal(result.isError, true);
  assert.equal(calls.length, 0);
  const [text] = texts(result);
  for (const step of [1, 2, 3, 4, 5]) {
    assert.match(text, new RegExp(`step ${step} \\(`));
  }
  assert.match(text, /step 4 \(computer\): tabId/);
});

test("runBatch stops at the first failing step", async () => {
  const { calls, runStep } = fakeRunStep(2);
  const step: BatchAction = { name: "tabs_list", input: {} };
  const result = await runBatch([step, step, step], runStep);
  assert.equal(calls.length, 2);
  assert.equal(result.isError, true);
  assert.equal(
    texts(result).at(-1),
    "Stopped at step 2: 1 of 3 steps were not run.",
  );
});

test("runBatch notes when the failing step was the last one", async () => {
  const { runStep } = fakeRunStep(2);
  const step: BatchAction = { name: "tabs_list", input: {} };
  const result = await runBatch([step, step], runStep);
  assert.equal(result.isError, true);
  assert.equal(texts(result).at(-1), "Stopped at step 2, the last step.");
});
