// The accessibility tree as text for the model: one line per node worth showing, with a ref on
// each element. Pure, with no `chrome`, so tests can load it.

import type { Protocol } from "devtools-protocol/types/protocol.js";

type AXNode = Protocol.Accessibility.AXNode;

/** Wrappers that add no meaning: not printed, and their children keep the same depth. */
const SKIPPED = new Set([
  "RootWebArea",
  "generic",
  "none",
  "presentation",
  "paragraph",
  "InlineTextBox",
  "LineBreak",
  "LayoutTable",
  "LayoutTableRow",
  "LayoutTableCell",
]);

/** Elements the model can act on; the only ones printed with filter "interactive". */
const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "slider",
  "spinbutton",
  "treeitem",
]);

/** Printed even without a name, because they group other elements. */
const STRUCTURAL = new Set([
  "form",
  "dialog",
  "list",
  "table",
  "row",
  "menu",
  "tree",
  "navigation",
  "main",
  "Iframe",
]);

export interface TreeOptions {
  filter: "all" | "interactive";
  /** Deepest printed level; skipped wrappers do not count. */
  depth: number;
  /** Longer output is cut at a line boundary, with a note. */
  maxChars: number;
}

/**
 * The tree from `root` down, one line per node: `role "name" [ref_N] state`, or `text "..."`.
 * `refFor` gives the ref of a DOM node.
 */
export function printTree(
  nodes: AXNode[],
  root: AXNode,
  refFor: (backendNodeId: number) => string,
  { filter, depth, maxChars }: TreeOptions,
): string {
  const byId: Record<string, AXNode> = {};
  for (const node of nodes) {
    byId[node.nodeId] = node;
  }
  const lines: string[] = [];

  // parentName is the name of the nearest printed ancestor: text repeating it is left out.
  const visit = (node: AXNode, level: number, parentName: string): void => {
    const role = String(node.role?.value ?? "");
    const name = clean(node.name?.value);
    const indent = filter === "all" ? " ".repeat(level) : "";
    if (role === "StaticText") {
      if (
        !node.ignored &&
        name &&
        !parentName.includes(name) &&
        filter === "all" &&
        level <= depth
      ) {
        lines.push(`${indent}text ${quote(name, 300)}`);
      }
      return;
    }
    const shown =
      !node.ignored &&
      !SKIPPED.has(role) &&
      (name !== "" || INTERACTIVE.has(role) || STRUCTURAL.has(role));
    if (shown) {
      if (level > depth) {
        return;
      }
      if (filter === "all" || INTERACTIVE.has(role)) {
        // A row's name only repeats its cells.
        const label = name && role !== "row" ? ` ${quote(name, 120)}` : "";
        const ref =
          node.backendDOMNodeId === undefined
            ? ""
            : ` [${refFor(node.backendDOMNodeId)}]`;
        lines.push(`${indent}${role}${label}${ref}${stateOf(node)}`);
      }
    }
    for (const id of node.childIds ?? []) {
      const child = byId[id];
      if (child) {
        visit(child, shown ? level + 1 : level, shown ? name : parentName);
      }
    }
  };
  visit(root, 0, "");

  const text = lines.join("\n");
  if (text.length <= maxChars) {
    return text;
  }
  const end = text.lastIndexOf("\n", maxChars);
  return (
    `${text.slice(0, end > 0 ? end : maxChars)}\n` +
    `[Cut at ${maxChars} of ${text.length} characters. Use refId or a smaller depth to see the rest.]`
  );
}

/** The node's value and states, such as ` value="hi" required checked`. */
function stateOf(node: AXNode): string {
  const value = clean(node.value?.value);
  let state = value ? ` value=${quote(value, 120)}` : "";
  for (const { name, value } of node.properties ?? []) {
    const on = value.value === true || value.value === "true";
    if (name === "url" && value.value) {
      state += ` href=${quote(String(value.value), 300)}`;
    } else if (name === "level") {
      state += ` level=${value.value}`;
    } else if (name === "expanded") {
      state += on ? " expanded" : " collapsed";
    } else if (name === "checked" && value.value === "mixed") {
      state += " checked=mixed";
    } else if (
      on &&
      [
        "checked",
        "pressed",
        "selected",
        "disabled",
        "required",
        "focused",
      ].includes(name)
    ) {
      state += ` ${name}`;
    }
  }
  return state;
}

/** Any AX value as one line of text. */
function clean(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Quoted and escaped, cut to `max` characters. */
function quote(text: string, max: number): string {
  return JSON.stringify(text.length > max ? `${text.slice(0, max)}…` : text);
}
