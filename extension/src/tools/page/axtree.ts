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

/** An iframe shows at most this much of itself, so that a long one leaves room for the page. */
const MAX_IFRAME_CHARS = 10_000;

/** What iframes.ts knows of an Iframe node: the root of its document, or why it was not read. */
export interface IframeInfo {
  /** The host its content comes from; "" when unknown. */
  site: string;
  content?: AXNode;
  unread?: string;
}

/** Gives an element its ref. The node tells which document the id belongs to. */
export type RefFor = (backendNodeId: number, node: AXNode) => string;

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
  /** The nearest iframe it is in, when that is below the root of the list. */
  iframe?: TreeEntry;
  /** For an iframe's own entry. */
  info?: IframeInfo;
}

/** Whether the node is an iframe. With role=presentation Chrome names it differently. */
export function isIframe(node: AXNode): boolean {
  const role = node.role?.value;
  return role === "Iframe" || role === "IframePresentational";
}

/** The nodes worth showing from `root` down, in page order. */
export function listEntries(
  nodes: AXNode[],
  root: AXNode,
  iframes: ReadonlyMap<AXNode, IframeInfo> = new Map(),
): TreeEntry[] {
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
    iframe?: TreeEntry,
  ): void => {
    const role = isIframe(node) ? "Iframe" : String(node.role?.value ?? "");
    const name = clean(node.name?.value);
    const info = iframes.get(node);
    const entry = { node, role, name, level, parent, paragraph, iframe, info };
    if (role === "StaticText") {
      // Text that only repeats the element it is in is left out. An iframe's name is its title,
      // written by the page around it, so text inside that is the same still says something.
      const repeats = parent?.role !== "Iframe" && parent?.name.includes(name);
      if (!node.ignored && name && !repeats) {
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
    const children = info?.content
      ? [info.content]
      : (node.childIds ?? []).map((id) => byId[id]);
    for (const child of children) {
      if (child) {
        visit(
          child,
          shown ? level + 1 : level,
          shown ? entry : parent,
          role === "paragraph" ? node : paragraph,
          shown && role === "Iframe" && node !== root ? entry : iframe,
        );
      }
    }
  };
  visit(root, 0);
  return entries;
}

/**
 * The tree from `root` down, one line per node: `role "name" [ref_N] state`, or `text "..."`.
 * What is in an iframe is printed as a tree of its own under its line, with its own `depth` and at
 * most MAX_IFRAME_CHARS.
 */
export function printTree(
  nodes: AXNode[],
  root: AXNode,
  refFor: RefFor,
  options: TreeOptions,
  iframes?: ReadonlyMap<AXNode, IframeInfo>,
): string {
  const { filter, depth, maxChars } = options;
  const lines: string[] = [];
  for (const entry of listEntries(nodes, root, iframes)) {
    const { node, role, name, level, iframe, info } = entry;
    const wanted =
      filter === "all" || INTERACTIVE.has(role) || role === "Iframe";
    if (iframe || level > depth || !wanted) {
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
      `${indent}${role}${label}${refOf(node, refFor)}${stateOf(node)}${siteLabel(entry)}`,
    );
    if (info?.content && node !== root) {
      const own = { ...options, maxChars: MAX_IFRAME_CHARS };
      const inside = printTree(nodes, info.content, refFor, own, iframes);
      if (inside) {
        lines.push(inside.replace(/^/gm, `${indent} `));
      }
    }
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

/** For an iframe, its site and why it was not read; "" for anything else. */
export function siteLabel({ info }: TreeEntry): string {
  const site = info?.site ? ` site=${info.site}` : "";
  return info?.unread ? `${site} (not read: ${info.unread})` : site;
}

/** The node's ref, such as ` [ref_4]`; "" for a node that is no DOM element. */
export function refOf(node: AXNode, refFor: RefFor): string {
  const id = node.backendDOMNodeId;
  return id === undefined ? "" : ` [${refFor(id, node)}]`;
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
