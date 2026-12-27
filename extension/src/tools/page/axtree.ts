// The accessibility tree as text for the model: one line per node worth showing, with a ref on
// each element. listEntries picks those nodes, for printTree and for find (find.ts). Pure, with no
// `chrome`, so tests can load it.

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
export const INTERACTIVE = new Set([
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

/** A node worth showing: an element, or a piece of text (role StaticText). */
export interface TreeEntry {
  node: AXNode;
  role: string;
  /** The accessible name, or the text itself, on one line. */
  name: string;
  /** How deep it is; skipped wrappers do not count. */
  level: number;
  /** The nearest shown element it is in. */
  parent?: TreeEntry;
  /** The paragraph it is in, which is itself never shown. */
  paragraph?: AXNode;
}

/** The nodes worth showing from `root` down, in page order. */
export function listEntries(nodes: AXNode[], root: AXNode): TreeEntry[] {
  const byId: Record<string, AXNode> = {};
  for (const node of nodes) {
    byId[node.nodeId] = node;
  }
  const entries: TreeEntry[] = [];

  const visit = (
    node: AXNode,
    level: number,
    parent?: TreeEntry,
    paragraph?: AXNode,
  ): void => {
    const role = String(node.role?.value ?? "");
    const name = clean(node.name?.value);
    const entry = { node, role, name, level, parent, paragraph };
    if (role === "StaticText") {
      // Text that only repeats the element it is in is left out.
      if (!node.ignored && name && !parent?.name.includes(name)) {
        entries.push(entry);
      }
      return;
    }
    const shown =
      !node.ignored &&
      !SKIPPED.has(role) &&
      (name !== "" || INTERACTIVE.has(role) || STRUCTURAL.has(role));
    if (shown) {
      entries.push(entry);
    }
    for (const id of node.childIds ?? []) {
      const child = byId[id];
      if (child) {
        visit(
          child,
          shown ? level + 1 : level,
          shown ? entry : parent,
          role === "paragraph" ? node : paragraph,
        );
      }
    }
  };
  visit(root, 0);
  return entries;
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
  const lines: string[] = [];
  for (const { node, role, name, level } of listEntries(nodes, root)) {
    if (level > depth || (filter !== "all" && !INTERACTIVE.has(role))) {
      continue;
    }
    const indent = filter === "all" ? " ".repeat(level) : "";
    if (role === "StaticText") {
      lines.push(`${indent}text ${quote(name, 300)}`);
      continue;
    }
    // A row's name only repeats its cells.
    const label = name && role !== "row" ? ` ${quote(name, 120)}` : "";
    lines.push(
      `${indent}${role}${label}${refOf(node, refFor)}${stateOf(node)}`,
    );
  }

  const text = lines.join("\n");
  if (text.length <= maxChars) {
    return text;
  }
  const end = text.lastIndexOf("\n", maxChars);
  return (
    `${text.slice(0, end > 0 ? end : maxChars)}\n` +
    `[Cut at ${maxChars} of ${text.length} characters. Use find to get to one thing, or refId or a smaller depth to see the rest.]`
  );
}

/** The node's ref, such as ` [ref_4]`; "" for a node that is no DOM element. */
export function refOf(
  { backendDOMNodeId }: AXNode,
  refFor: (backendNodeId: number) => string,
): string {
  return backendDOMNodeId === undefined ? "" : ` [${refFor(backendDOMNodeId)}]`;
}

/** The node's value and states, such as ` value="hi" required checked`. */
export function stateOf(node: AXNode): string {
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
export function clean(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Quoted and escaped, cut to `max` characters. */
export function quote(text: string, max: number): string {
  return JSON.stringify(text.length > max ? `${text.slice(0, max)}…` : text);
}
