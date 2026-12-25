// browser_batch: several tool calls in one MCP call, run by the relay.
// The whole list is checked before any step runs. Each step then goes through runStep
// (runToolCall in server.ts) exactly like a single call, so the extension's per-call guard,
// fencing, image parts and the per-call time limit apply to every step.
// The extension never sees a batch, so browser_batch is not a ToolName.

import { randomUUID } from "node:crypto";
import * as z from "zod";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { ToolName } from "../../extension/src/shared/protocol.ts";
import { log, shortId } from "../log.ts";
import { TOOLS } from "./tools.ts";

const MAX_STEPS = 20;

/**
 * Refused inside a batch. Claude Code approves tools by their outer name, so javascript_tool
 * inside a batch would skip the user's "always ask" and deny rules. file_upload waits for the user
 * to pick a file, which would hold up the steps after it. Nesting is refused too.
 */
const REFUSED = new Set(["browser_batch", "javascript_tool", "file_upload"]);

/**
 * One step as the model sends it: a tool name and that tool's usual arguments, not yet checked.
 * Example: { name: "computer", input: { action: "left_click", tabId: 12, ref: "ref_4" } }.
 * The name may carry a client prefix, such as "mcp__browser__computer".
 */
export interface BatchAction {
  name: string;
  input?: Record<string, unknown>;
}

/** Runs one tool call and never throws: runToolCall's contract. */
export type RunStep = (
  tool: ToolName,
  args: Record<string, unknown>,
) => Promise<CallToolResult>;

interface Step {
  name: ToolName;
  args: Record<string, unknown>;
}

export const BATCH_TOOL = {
  name: "browser_batch",
  description:
    "Run several tool calls in one call, in order, when you already know the steps, such as click, type, " +
    "click, screenshot. Do not batch a step that depends on what an earlier step shows. " +
    "Each action is { name, input }: a tool name, such as computer or form_input, and that tool's usual arguments. " +
    "Give tabId in every input that takes one; values from earlier steps cannot be used. " +
    "javascript_tool, file_upload and browser_batch cannot be batched: call them on their own. " +
    "All actions are checked first: if any is malformed, nothing runs and every problem is listed. " +
    "Then they run one at a time and stop at the first error, saying how many steps were not run; " +
    'earlier steps stay done. Returns each step\'s result after a "Step N: tool" line. ' +
    "Each action that changes the page waits until the page has finished reacting: a page load, the " +
    "data requests it starts and changes on the page, for up to 10 s. A step that leaves the page still " +
    "loading or waiting for data stops the batch, as an error does. For a result that takes longer, " +
    "add a computer wait_for with the text you expect. " +
    "Screenshots cost tokens: take one, at the end. " +
    "Do not call other tools while a batch runs, or they may run between its steps.",
  inputSchema: z.object({
    actions: z
      .array(
        z.object({
          name: z
            .string()
            .min(1)
            .describe("The tool to run, such as computer or navigate."),
          input: z
            .looseObject({})
            .optional()
            .describe("The tool's arguments, as for a single call."),
        }),
      )
      .min(1)
      .max(MAX_STEPS)
      .describe(`1 to ${MAX_STEPS} tool calls, run in order.`),
  }),
};

/**
 * Runs the actions in order and returns every step's result, each after a "Step N: tool" text part.
 * Refuses the whole list, running nothing, when any action is malformed; stops at the first step
 * whose result is an error, or that left the page busy (auto-wait's pageBusy, in _meta). Either
 * way the result is isError. Never throws.
 */
export async function runBatch(
  actions: BatchAction[],
  runStep: RunStep,
): Promise<CallToolResult> {
  const id = shortId(randomUUID());
  const { steps, problems } = checkActions(actions);
  if (problems.length > 0) {
    log(`[runBatch:] batch ${id}: refused, ${problems.length} problems`);
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Batch refused; no step was run:\n- ${problems.join("\n- ")}`,
        },
      ],
    };
  }

  log(`[runBatch:] batch ${id}: ${steps.length} steps`);
  // Every step's reply is collected here and returned to the model as one reply:
  // [label 1, reply 1 parts..., label 2, reply 2 parts..., ...].
  const content: CallToolResult["content"] = [];
  for (const [index, { name, args }] of steps.entries()) {
    const n = index + 1;
    // runToolCall logs the step's own call id next, so the two lines tie the call to this batch.
    log(`[runBatch:] batch ${id}: step ${n}/${steps.length} ${name}`);
    // The label tells the model which reply below belongs to which step.
    content.push({ type: "text", text: `Step ${n}: ${name}` });
    const result = await runStep(name, args);
    // Spread, not push(result.content): the parts must stay flat, so a screenshot is still
    // an image part the model can see, not a list nested inside the reply.
    content.push(...result.content);
    const notRun = steps.length - n;
    if (result.isError) {
      log(`[runBatch:] batch ${id}: stopped at step ${n}`);
      return stopped(
        content,
        notRun > 0
          ? `Stopped at step ${n}: ${notRun} of ${steps.length} steps were not run.`
          : `Stopped at step ${n}, the last step.`,
      );
    }
    // Auto-wait stopped with the page still loading or waiting for data. Later steps were planned
    // for a finished page, so stop here too; the step's own note says what to do next.
    if (result._meta?.pageBusy === true && notRun > 0) {
      log(`[runBatch:] batch ${id}: stopped at step ${n}, page busy`);
      return stopped(
        content,
        `Stopped at step ${n}: the page was still busy, so ${notRun} of ${steps.length} steps were not run.`,
      );
    }
  }
  log(`[runBatch:] batch ${id}: done`);
  return { content };
}

/**
 * Ends the batch early as an error result. The replies so far stay in `content`, so the model
 * still sees what already happened; `why` is added after them.
 */
function stopped(
  content: CallToolResult["content"],
  why: string,
): CallToolResult {
  content.push({ type: "text", text: why });
  return { isError: true, content };
}

/**
 * The steps to run, with arguments parsed by each tool's own schema, and one line per problem.
 * Problems are collected rather than stopping at the first, so the model can fix them all at once.
 */
function checkActions(actions: BatchAction[]): {
  steps: Step[];
  problems: string[];
} {
  const steps: Step[] = [];
  const problems: string[] = [];
  for (const [index, { name, input = {} }] of actions.entries()) {
    const label = `step ${index + 1} (${name})`;
    // Clients may prefix names, such as mcp__browser__navigate. No tool name contains "__".
    const shortName = name.split("__").pop()!;
    if (REFUSED.has(shortName)) {
      problems.push(
        `${label}: cannot run inside browser_batch; call it on its own.`,
      );
      continue;
    }
    const tool = TOOLS.find((candidate) => candidate.name === shortName);
    if (!tool) {
      problems.push(`${label}: unknown tool.`);
      continue;
    }
    // The SDK validates only the batch's own schema, and the extension trusts that most arguments were
    // checked, so check each step here.
    const parsed = tool.inputSchema.safeParse(input);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path.map(String).join(".") || "input";
        problems.push(`${label}: ${field}: ${issue.message}`);
      }
      continue;
    }
    // Alone, navigate falls back to the group's first tab; inside a list that may be the wrong tab.
    if (tool.name === "navigate" && parsed.data.tabId === undefined) {
      problems.push(`${label}: tabId is required inside browser_batch.`);
      continue;
    }
    steps.push({ name: tool.name, args: parsed.data });
  }
  return { steps, problems };
}
