import { test } from "node:test";
import assert from "node:assert/strict";
import type { Protocol } from "devtools-protocol/types/protocol.js";
import { printTree } from "../extension/dist/tools/page/axtree.js";

// The login page from docs/Status/How-it-works/read-page-refs.md, as getFullAXTree returns it.
const node = (nodeId: string, role: string, extra: object = {}) => ({
  nodeId,
  ignored: false,
  role: { type: "role", value: role },
  ...extra,
});
const named = (name: string) => ({
  name: { type: "computedString", value: name },
});

const NODES = [
  node("1", "RootWebArea", {
    ...named("Login"),
    childIds: ["2"],
    backendDOMNodeId: 1,
  }),
  node("2", "generic", {
    ignored: true,
    parentId: "1",
    childIds: ["3", "6"],
    backendDOMNodeId: 2,
  }),
  node("3", "navigation", {
    parentId: "2",
    childIds: ["4"],
    backendDOMNodeId: 3,
  }),
  node("4", "link", {
    ...named("Home"),
    parentId: "3",
    childIds: ["5"],
    backendDOMNodeId: 4,
    properties: [
      { name: "url", value: { type: "string", value: "https://example.com/" } },
    ],
  }),
  node("5", "StaticText", { ...named("Home"), parentId: "4" }),
  node("6", "form", {
    parentId: "2",
    childIds: ["7", "9", "10"],
    backendDOMNodeId: 6,
  }),
  node("7", "textbox", {
    ...named("Email"),
    parentId: "6",
    childIds: ["8"],
    backendDOMNodeId: 8,
    properties: [{ name: "required", value: { type: "boolean", value: true } }],
  }),
  node("8", "StaticText", { ...named("Email"), parentId: "7" }),
  node("9", "checkbox", {
    ...named("Remember me"),
    parentId: "6",
    backendDOMNodeId: 10,
    properties: [
      { name: "checked", value: { type: "tristate", value: "true" } },
    ],
  }),
  node("10", "button", {
    ...named("Sign in"),
    parentId: "6",
    childIds: ["11"],
    backendDOMNodeId: 11,
  }),
  node("11", "StaticText", {
    ...named("Forgot your password?"),
    parentId: "10",
  }),
] as Protocol.Accessibility.AXNode[];

const ALL = { filter: "all", depth: 15, maxChars: 50_000 } as const;
const refFor = (backendNodeId: number) => `ref_${backendNodeId}`;

test("printTree: skips wrappers and repeated text, indents by printed depth", () => {
  assert.equal(
    printTree(NODES, NODES[0], refFor, ALL),
    [
      "navigation [ref_3]",
      ' link "Home" [ref_4] href="https://example.com/"',
      "form [ref_6]",
      ' textbox "Email" [ref_8] required',
      ' checkbox "Remember me" [ref_10] checked',
      ' button "Sign in" [ref_11]',
      '  text "Forgot your password?"',
    ].join("\n"),
  );
});

test("printTree: interactive lists only controls, without indentation", () => {
  assert.equal(
    printTree(NODES, NODES[0], refFor, { ...ALL, filter: "interactive" }),
    [
      'link "Home" [ref_4] href="https://example.com/"',
      'textbox "Email" [ref_8] required',
      'checkbox "Remember me" [ref_10] checked',
      'button "Sign in" [ref_11]',
    ].join("\n"),
  );
});

test("printTree: starts at the given root", () => {
  assert.equal(
    printTree(NODES, NODES[9], refFor, ALL),
    'button "Sign in" [ref_11]\n text "Forgot your password?"',
  );
});

test("printTree: depth drops deeper levels", () => {
  assert.equal(
    printTree(NODES, NODES[0], refFor, { ...ALL, depth: 0 }),
    "navigation [ref_3]\nform [ref_6]",
  );
});

test("printTree: long output is cut at a line boundary with a note", () => {
  const text = printTree(NODES, NODES[0], refFor, { ...ALL, maxChars: 40 });
  assert.equal(text.split("\n")[0], "navigation [ref_3]");
  assert.match(
    text,
    /\n\[Cut at 40 of \d+ characters\. Use find to get to one thing, or refId or a smaller depth to see the rest\.\]$/,
  );
});

test("printTree: the same element gets the ref refFor gives it, on every call", () => {
  const refs: Record<number, string> = {};
  let next = 1;
  const minting = (id: number) => (refs[id] ??= `ref_${next++}`);
  assert.equal(
    printTree(NODES, NODES[0], minting, ALL),
    printTree(NODES, NODES[0], minting, ALL),
  );
  assert.equal(next, 7);
});
