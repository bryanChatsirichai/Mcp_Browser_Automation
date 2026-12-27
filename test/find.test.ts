// find: the search over the accessibility tree, on small hand-made trees, then the whole tool
// through runTool with a stand-in for `chrome`.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Protocol } from "devtools-protocol/types/protocol.js";
import { searchTree } from "../extension/dist/tools/page/find.js";

type AXNode = Protocol.Accessibility.AXNode;

/** An element of a test page: its role, name and children, and its value or link address. */
interface El {
  role: string;
  name: string;
  children: El[];
  value?: string;
  url?: string;
}

const el = (
  role: string,
  name = "",
  children: El[] = [],
  extra: Partial<El> = {},
): El => ({ role, name, children, ...extra });
const text = (words: string) => el("StaticText", words);
const button = (name: string) => el("button", name);
const link = (name: string, extra: Partial<El> = {}) =>
  el("link", name, [], extra);
const page = (...children: El[]) => el("RootWebArea", "Page", children);

/** The page as Accessibility.getFullAXTree returns it: one flat list, numbered in page order. */
function treeOf(root: El): AXNode[] {
  const nodes: AXNode[] = [];
  const add = (element: El, parentId?: string): string => {
    const nodeId = String(nodes.length + 1);
    const node: AXNode = {
      nodeId,
      parentId,
      ignored: false,
      role: { type: "role", value: element.role },
      name: { type: "computedString", value: element.name },
      backendDOMNodeId: nodes.length + 1,
      childIds: [],
    };
    if (element.value) node.value = { type: "string", value: element.value };
    if (element.url)
      node.properties = [
        { name: "url", value: { type: "string", value: element.url } },
      ];
    nodes.push(node);
    node.childIds = element.children.map((child) => add(child, nodeId));
    return nodeId;
  };
  add(root);
  return nodes;
}

const refFor = (id: number) => `ref_${id}`;

function search(root: El, query: string, loading = false) {
  const nodes = treeOf(root);
  return searchTree(nodes, nodes[0], query, refFor, loading);
}

/** The matching lines, without headings, refs and blank lines. */
const found = (root: El, query: string): string[] =>
  search(root, query)
    .matches.split("\n")
    .filter((line) => line && !line.endsWith("):"))
    .map((line) => line.replace(/ \[ref_\d+\]/g, ""));

// Matching

test("a match shows its ref and what it sits in", () => {
  const { matches, note } = search(
    page(el("navigation", "Site", [link("Home"), link("Sign in")])),
    "sign in",
  );
  assert.equal(
    matches,
    'Buttons, links and fields (1):\nnavigation "Site" [ref_2] > link "Sign in" [ref_4]',
  );
  assert.equal(note, undefined);
});

test("a type word is met by the kind of element", () => {
  const signIn = page(link("Help"), button("Sign in"));
  assert.deepEqual(found(signIn, "sign in button"), ['button "Sign in"']);
  const box = page(el("searchbox", "Search Wikipedia"), button("Donate"));
  for (const query of ["search box", "search field", "search bar"]) {
    assert.deepEqual(found(box, query), ['searchbox "Search Wikipedia"']);
  }
});

test("the named kind comes first, and another kind is marked", () => {
  assert.deepEqual(
    found(page(link("Sign in"), button("Sign in")), "sign in button"),
    ['button "Sign in"', 'link "Sign in" (not a button)'],
  );
  assert.deepEqual(found(page(button("Email")), "email input"), [
    'button "Email" (not an input)',
  ]);
});

test("a type word that is part of the name is an ordinary word", () => {
  assert.deepEqual(
    found(page(link("Field notes"), link("Notes")), "field notes"),
    ['link "Field notes"'],
  );
});

test("a query of only a type word lists that kind", () => {
  assert.deepEqual(found(page(link("A"), button("B")), "button"), [
    'button "B"',
  ]);
});

test("a query such as menu or icon does not list every button", () => {
  const plain = page(button("Save"), link("Help"), el("menuitem", "Print"));
  assert.deepEqual(found(plain, "menu"), ['menuitem "Print"']);
  assert.deepEqual(found(plain, "icon"), []);
  assert.deepEqual(found(page(button("Save")), "dropdown menu"), []);
});

test("only whole words match", () => {
  const words = page(link("significantly increased"), link("Mediterranean"));
  assert.deepEqual(found(words, "sign in"), []);
  assert.deepEqual(found(words, "edit"), []);
});

test("a dot, underscore or colon ends a word, as in code and file names", () => {
  for (const [name, query] of [
    ["Element.scrollIntoView()", "scrollIntoView"],
    ["Element.scrollIntoView()", "scroll into view"],
    ["main_menu.css", "menu"],
    ["Version 3.5", "3.5"],
  ]) {
    assert.equal(found(page(link(name)), query).length, 1, `${query}, ${name}`);
  }
});

test("login, log in and log-in are the same", () => {
  for (const name of ["Login", "Log in", "Log-in"]) {
    for (const query of ["login", "log in", "log-in", "login button"]) {
      assert.deepEqual(
        found(page(button(name)), query),
        [`button "${name}"`],
        `${query} on ${name}`,
      );
    }
  }
});

test("capitals, accents and a plural s do not matter", () => {
  assert.equal(found(page(link("Iniciar sesión")), "iniciar SESION").length, 1);
  assert.equal(found(page(link("Refund policy")), "refunds").length, 1);
  assert.equal(found(page(link("All settings")), "setting").length, 1);
  assert.equal(found(page(link("Address")), "addres").length, 0);
});

test("common languages work, also without spaces between words", () => {
  for (const [name, query] of [
    ["Créer un compte", "creer un compte"],
    ["Jetzt anmelden", "anmelden button"],
    ["Finalizar compra", "compra"],
    ["Войти в аккаунт", "войти"],
    ["登录您的账户", "登录"],
    ["添加到购物车", "购物车"],
    ["ログインする", "ログイン"],
    ["เข้าสู่ระบบบัญชีของคุณ", "เข้าสู่ระบบ"],
    ["تسجيل الدخول", "الدخول"],
    ["साइन इन करें", "साइन इन"],
  ]) {
    assert.equal(found(page(button(name)), query).length, 1, name);
  }
});

test("words apart from each other match only when nothing better does", () => {
  const apart = link("Sign up in seconds");
  assert.deepEqual(found(page(apart), "sign in"), [
    'link "Sign up in seconds" (loose match)',
  ]);
  assert.deepEqual(found(page(apart, link("Sign in")), "sign in"), [
    'link "Sign in"',
  ]);
  const otherKind = page(button("Sign up in seconds"), link("Sign in"));
  assert.deepEqual(found(otherKind, "sign in button"), [
    'link "Sign in" (not a button)',
  ]);
});

test("a name made of symbols can be found", () => {
  assert.deepEqual(found(page(button("×"), button("+")), "×"), ['button "×"']);
});

test("a field is found by what is typed in it", () => {
  const email = el("textbox", "Email", [], { value: "me@example.com" });
  assert.deepEqual(found(page(email), "me@example.com"), [
    'textbox "Email" value="me@example.com"',
  ]);
});

test("a link's address is shown but not searched", () => {
  const careers = link("Jobs", { url: "https://example.com/careers" });
  assert.deepEqual(found(page(careers), "careers"), []);
  assert.deepEqual(found(page(careers), "jobs"), [
    'link "Jobs" href="https://example.com/careers"',
  ]);
});

// Headings and text

const RETURNS = page(
  el("main", "", [
    el("heading", "Returns"),
    el("paragraph", "", [
      text("You can "),
      el("link", "return an item", [text("return an item")]),
      text(" within 30 days."),
    ]),
    button("Return an item"),
  ]),
);

test("things to use come before text, and a sentence is read across its links", () => {
  const { matches } = search(RETURNS, "return an item");
  assert.equal(
    matches,
    [
      "Buttons, links and fields (2):",
      'main [ref_2] > link "return an item" [ref_6]',
      'main [ref_2] > button "Return an item" [ref_9]',
      "",
      "Headings and text (1):",
      'main [ref_2] > paragraph [ref_4] "You can return an item within 30 days."',
    ].join("\n"),
  );
  assert.deepEqual(found(RETURNS, "within 30 days"), [
    'main > paragraph "You can return an item within 30 days."',
  ]);
});

test("the words around a field or button in a sentence stay apart", () => {
  const filter = page(
    el("paragraph", "", [
      text("Filter "),
      el("textbox", "Filter", [text("abc")]),
      text("Filtered: abc"),
    ]),
  );
  assert.deepEqual(found(filter, "filtered"), [
    'paragraph "Filter abc Filtered: abc"',
  ]);
  const save = page(
    el("paragraph", "", [el("button", "Save", [text("Save")]), text("Saved")]),
  );
  assert.deepEqual(found(save, "saved"), ['paragraph "Save Saved"']);
});

test("a long sentence is cut to the part around the match", () => {
  const long = `${"before ".repeat(60)}the refund takes a week ${"after ".repeat(60)}`;
  const [line] = found(page(el("paragraph", "", [text(long)])), "refund");
  assert.match(line, /^paragraph "….*the refund takes a week.*…"$/);
  assert.ok(line.length < 240, String(line.length));
});

test("the note says so when only text matched", () => {
  const { note } = search(page(text("Save state after login")), "login button");
  assert.match(note!, /No button, link or field matched/);
});

// Many matches

test("at most 20 matches are shown, with the total", () => {
  const many = page(
    ...Array.from({ length: 57 }, (_, i) => link(`Edit ${i}`)),
    text("Edit this page"),
  );
  const { matches, note } = search(many, "edit");
  assert.equal(matches.match(/ > link|^link/gm)?.length, 20);
  assert.match(
    matches,
    /^Buttons, links and fields \(57, the first 20 shown\):/,
  );
  assert.match(matches, /Headings and text \(1, none shown\)/);
  assert.match(note!, /more specific/);
});

test("a cell or heading that only holds a match is not listed too", () => {
  const rows = page(
    el("table", "", [el("row", "", [el("cell", "More", [link("More")])])]),
    el("heading", "Releases", [link("Releases")]),
  );
  assert.deepEqual(found(rows, "more"), [
    'table > row "More" > cell "More" > link "More"',
  ]);
  assert.equal(found(rows, "releases").length, 1);
});

test("a menu item that only holds a link of the same name is not listed too", () => {
  const menu = page(
    el("menuitem", "Print", [link("Print")]),
    el("menuitem", "Print settings", [link("Print")]),
  );
  assert.deepEqual(found(menu, "print"), [
    'menuitem "Print" > link "Print"',
    'menuitem "Print settings"',
    'menuitem "Print settings" > link "Print"',
  ]);
});

test("refs are made only for elements that are shown", () => {
  const nodes = treeOf(page(link("Home"), text("Order 102")));
  const made: number[] = [];
  const ref = (id: number) => `ref_${made.push(id)}`;
  searchTree(nodes, nodes[0], "102", ref, false);
  assert.deepEqual(made, []);
});

// Chrome gives a row a ref but no name.
const ORDERS = page(
  el("table", "Orders", [
    el("row", "", [
      el("cell", "Order 101"),
      el("cell", "Blue mug"),
      el("cell", "Cancel", [button("Cancel")]),
    ]),
    el("row", "", [
      el("cell", "Order 102"),
      el("cell", "Green plate"),
      el("cell", "Cancel", [button("Cancel")]),
    ]),
  ]),
);

test("a row shows its cells and its ref, and can be searched on its own", () => {
  assert.match(
    found(ORDERS, "cancel")[1],
    /row "Order 102 Green plate Cancel" > cell "Cancel" > button "Cancel"$/,
  );
  const [, line] = search(ORDERS, "102").matches.split("\n");
  const row = /row "[^"]*" \[ref_(\d+)\]/.exec(line)![1];
  const nodes = treeOf(ORDERS);
  const inside = searchTree(
    nodes,
    nodes.find((node) => node.backendDOMNodeId === Number(row))!,
    "cancel",
    refFor,
    false,
  );
  assert.match(inside.matches, /^Buttons, links and fields \(1\):/);
});

test("matches that look the same show what comes before them", () => {
  const cards = page(
    link("Blue mug"),
    text("$12"),
    button("Add to cart"),
    link("Red bowl"),
    text("$9"),
    button("Add to cart"),
  );
  assert.deepEqual(found(cards, "add to cart"), [
    'button "Add to cart" after "Blue mug", "$12"',
    'button "Add to cart" after "Red bowl", "$9"',
  ]);
});

// Nothing found

test("no match is an answer that says what to try next", () => {
  const { matches, note } = search(page(link("Log in")), "sign in");
  assert.equal(matches, "");
  assert.match(note!, /^No matches\. .*other words/);
  assert.doesNotMatch(note!, /loading|iframe/);
});

test("the note tells of a page still loading and of frames not searched", () => {
  const framed = page(el("Iframe", "Payment"), el("Iframe", "Ad"));
  const { note } = search(framed, "card number", true);
  assert.match(note!, /still loading.*wait_for/);
  assert.match(note!, /2 embedded frames \(iframes\) on this page were not/);
  const one = search(page(el("Iframe", "Ad"), button("Pay")), "pay");
  assert.match(one.note!, /^1 embedded frame \(iframe\) on this page was not/);
});

// The whole tool

const noEvents = { addListener() {}, removeListener() {} };
const tab = { id: 1, url: "https://example.com/", status: "complete" };
let nodes = treeOf(RETURNS);

Object.assign(globalThis, {
  chrome: {
    debugger: {
      onDetach: noEvents,
      onEvent: noEvents,
      attach: async () => {},
      sendCommand: async (_target: object, method: string) => {
        switch (method) {
          case "Page.getFrameTree":
            return { frameTree: { frame: { id: "main", loaderId: "A" } } };
          case "Accessibility.getFullAXTree":
            return { nodes };
          case "Page.getLayoutMetrics":
            return {
              cssVisualViewport: { clientWidth: 800, clientHeight: 600 },
            };
          default:
            return {};
        }
      },
    },
    tabs: {
      onUpdated: noEvents,
      onCreated: noEvents,
      get: async () => tab,
      query: async () => [tab],
    },
    tabGroups: { query: async () => [{ id: 7 }], get: async () => ({ id: 7 }) },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({}), set: async () => {} },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");
const run = (tool: string, args: object) =>
  runTool(tool, { tabId: 1, ...args }, Date.now() + 30_000) as Promise<
    Record<string, string>
  >;

test("find gives an element the same ref as read_page", async () => {
  const { matches } = await run("find", { query: "return an item button" });
  const ref = /button "Return an item" (\[ref_\d+\])/.exec(matches)![1];
  const { tree } = await run("read_page", {});
  assert.ok(tree.includes(`button "Return an item" ${ref}`), tree);
});

test("find takes a ref to search inside, and refuses one that is gone", async () => {
  nodes = treeOf(ORDERS);
  const { matches } = await run("find", { query: "102" });
  const refId = /row "[^"]*" \[(ref_\d+)\]/.exec(matches)![1];
  const inside = await run("find", { query: "cancel", refId });
  assert.match(inside.matches, /^Buttons, links and fields \(1\):/);
  await assert.rejects(run("find", { query: "cancel", refId: "ref_999" }), {
    code: "STALE_REF",
  });
});

test("a blank query is refused", async () => {
  await assert.rejects(run("find", { query: "  " }), { code: "BAD_ARGS" });
});
