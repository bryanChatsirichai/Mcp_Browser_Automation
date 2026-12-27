// find: the elements and sentences of a page that match a few words, from its accessibility tree.
// Pure, with no `chrome`, so tests can load it. Design: docs/Status/How-it-works/find.md.
//
//   searchTree    the matches as text, best first, each with its ref and what it is in
//   bestMatches   which entries match, leaving out the weaker matches when there are better ones
//   matchOf       whether one label matches, and how well
//   wordsOf       a label's words, folded so that capitals, accents and plurals do not matter

import type { Protocol } from "devtools-protocol/types/protocol.js";
import {
  INTERACTIVE,
  clean,
  listEntries,
  quote,
  refOf,
  siteLabel,
  stateOf,
} from "./axtree.js";
import type { IframeInfo, RefFor, TreeEntry } from "./axtree.js";

type AXNode = Protocol.Accessibility.AXNode;

const MAX_SHOWN = 20;
/** A longer name or sentence is cut to the part around the match. */
const MAX_LABEL = 200;
/** How much of a cut label is kept before the match. */
const BEFORE_MATCH = 80;
/** How many levels of what a match is in are shown, and how many names before a look-alike. */
const MAX_AROUND = 3;

const FIELDS = ["textbox", "searchbox", "combobox", "spinbutton"];
const CHOICES = ["combobox", "listbox", "button"];
const SWITCHES = ["switch", "checkbox", "button"];
/** Words for a kind of element rather than its name, and the roles each can mean. */
const TYPE_WORDS = new Map([
  ["button", ["button"]],
  ["link", ["link"]],
  ["field", FIELDS],
  ["box", FIELDS],
  ["input", FIELDS],
  ["bar", FIELDS],
  ["textbox", FIELDS],
  ["checkbox", ["checkbox", "switch"]],
  ["toggle", SWITCHES],
  ["switch", SWITCHES],
  ["dropdown", CHOICES],
  ["selector", CHOICES],
  ["menu", ["menuitem", "button", "combobox"]],
  ["tab", ["tab"]],
  ["icon", ["button", "link", "image"]],
  ["heading", ["heading"]],
  ["section", ["heading", "region"]],
]);

// How well a label matches, best first.
/** All the words, together. */
const EXACT = 0;
/** The words together, and every type word describes the element. */
const RIGHT_KIND = 1;
/** The words together, but a type word names another kind of element. */
const OTHER_KIND = 2;
/** The words are all there, but apart. */
const LOOSE = 3;

interface Query {
  words: string[];
  /** The query as it is, for one without any word, such as "×". */
  raw: string;
}

interface Word {
  text: string;
  /** Where it starts in the label. */
  at: number;
}

interface Match {
  rank: number;
  /** Where the match starts in the label. */
  at: number;
  /** The type words that name another kind of element. */
  wrongKinds: string[];
}

type Found = Match & { entry: TreeEntry };

export interface FindResult {
  /** One line per match under a heading per group; "" when nothing matched. */
  matches: string;
  /** What the model should know or do next. */
  note?: string;
}

/**
 * Searches from `root` down for `query`: things to use first, then headings and text, at most
 * MAX_SHOWN in all. `refFor` gives the ref of a DOM node, and is called only for what is shown.
 * `loading` says that the page is still loading, for the note. In each group the page's own matches
 * come before those in `iframes`. The two are matched apart: a better match in an advert must not
 * hide a weaker one on the page.
 */
export function searchTree(
  nodes: AXNode[],
  root: AXNode,
  query: string,
  refFor: RefFor,
  loading: boolean,
  iframes?: ReadonlyMap<AXNode, IframeInfo>,
): FindResult {
  const wanted: Query = {
    words: wordsOf(query).map((word) => word.text),
    raw: query.trim().toLowerCase(),
  };
  const entries = joinParagraphs(nodes, listEntries(nodes, root, iframes));
  const found = [
    entries.filter(({ iframe }) => !iframe),
    entries.filter(({ iframe }) => iframe),
  ].map((part) => {
    const usable = innermost(
      bestMatches(
        part.filter(({ role }) => INTERACTIVE.has(role)),
        wanted,
      ),
    );
    const other = withoutRepeats(
      usable,
      bestMatches(
        part.filter(({ role }) => !INTERACTIVE.has(role)),
        wanted,
      ),
    );
    return { usable, other };
  });
  const usable = found.flatMap((part) => part.usable);
  const other = found.flatMap((part) => part.other);

  const shown = [...usable, ...other].slice(0, MAX_SHOWN);
  const lines = linesOf(shown, entries, refFor);
  const total = usable.length + other.length;
  const unread = entries.filter(
    ({ role, info }) => role === "Iframe" && !info?.content,
  );
  const names = unread.map(
    ({ name, info }) =>
      info?.site || (name ? quote(name, 60) : "one without a name"),
  );
  const notes = [
    total === 0 &&
      'No matches. find looks for words, not meaning: try other words for the same thing, such as "log in" for "sign in", or fewer words. If that fails, use read_page or a screenshot.',
    total > 0 &&
      usable.length === 0 &&
      "No button, link or field matched; if you need one, try other words for it.",
    total > shown.length &&
      "To see the others, use more specific words, or refId to search inside one element.",
    loading &&
      "The page is still loading: use computer wait_for, then search again.",
    unread.length > 0 &&
      (unread.length === 1
        ? "1 embedded frame (iframe) on this page was not searched"
        : `${unread.length} embedded frames (iframes) on this page were not searched`) +
        `: ${names.join(", ")}. read_page says why.`,
  ].filter((note) => note !== false);
  return {
    matches: [
      section("Buttons, links and fields", usable.length, lines),
      section("Headings and text", other.length, lines.slice(usable.length)),
    ]
      .filter((text) => text !== "")
      .join("\n\n"),
    note: notes.length > 0 ? notes.join(" ") : undefined,
  };
}

/** A group's heading with its total, then its lines: the first `total` of `lines`, if any are left. */
function section(title: string, total: number, lines: string[]): string {
  if (total === 0) {
    return "";
  }
  const own = lines.slice(0, total);
  if (own.length === 0) {
    return `${title} (${total}, none shown)`;
  }
  const count =
    own.length < total ? `${total}, the first ${own.length} shown` : total;
  return [`${title} (${count}):`, ...own].join("\n");
}

/**
 * The entries with each paragraph's pieces of text made one entry, so that a sentence is matched
 * and shown whole when a link or bold word splits it. The paragraph's links stay entries too.
 */
function joinParagraphs(nodes: AXNode[], entries: TreeEntry[]): TreeEntry[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const textOf = (node: AXNode): string => {
    const role = String(node.role?.value ?? "");
    if (role === "StaticText") {
      return node.ignored ? "" : String(node.name?.value ?? "");
    }
    if (role === "LineBreak") {
      return " ";
    }
    const inside = (node.childIds ?? [])
      .map((id) => byId.get(id))
      .map((child) => (child ? textOf(child) : ""))
      .join("");
    // Chrome gives no space between a field or button and the text next to it. A link can be part
    // of a word, so it gets none here either.
    return INTERACTIVE.has(role) && role !== "link" ? ` ${inside} ` : inside;
  };
  const done = new Set<AXNode>();
  return entries.flatMap((entry) => {
    const { paragraph } = entry;
    if (entry.role !== "StaticText" || !paragraph) {
      return [entry];
    }
    if (done.has(paragraph)) {
      return [];
    }
    done.add(paragraph);
    let { parent } = entry;
    while (parent?.paragraph === paragraph) {
      parent = parent.parent;
    }
    const name = clean(textOf(paragraph));
    return [{ ...entry, node: paragraph, role: "paragraph", name, parent }];
  });
}

function isText({ role }: TreeEntry): boolean {
  return role === "StaticText" || role === "paragraph";
}

/** The elements an entry is in, nearest first. */
function around(entry: TreeEntry): TreeEntry[] {
  return entry.parent ? [entry.parent, ...around(entry.parent)] : [];
}

/** The entries that match, best first and otherwise in page order. */
function bestMatches(entries: TreeEntry[], query: Query): Found[] {
  const found = entries.flatMap((entry) => {
    const value = clean(entry.node.value?.value);
    const label = value ? `${entry.name} ${value}` : entry.name;
    const match = matchOf(label, entry.role, query);
    return match ? [{ ...match, entry }] : [];
  });
  const has = (rank: number) => found.some((match) => match.rank === rank);
  let kept = [LOOSE];
  if (has(EXACT)) {
    // The page uses the type word itself, so the same words on another kind are something else.
    kept = [EXACT, RIGHT_KIND];
  } else if (has(RIGHT_KIND) || has(OTHER_KIND)) {
    kept = [RIGHT_KIND, OTHER_KIND];
  }
  return found
    .filter(({ rank }) => kept.includes(rank))
    .sort((a, b) => a.rank - b.rank);
}

/** Without an element that only holds a match of the same name, such as a menu item with a link. */
function innermost(found: Found[]): Found[] {
  const holders = new Set(
    found.flatMap(({ entry }) =>
      around(entry).filter(({ name }) => name === entry.name),
    ),
  );
  return found.filter(({ entry }) => !holders.has(entry));
}

/**
 * `other` without what `usable` already shows: elements such as a cell or heading, whose name only
 * repeats a match they hold or are in, and loose matches when there is a better one to use.
 * Sentences stay: they say more than the link inside them.
 */
function withoutRepeats(usable: Found[], other: Found[]): Found[] {
  const used = new Set(usable.map(({ entry }) => entry));
  const holders = new Set(
    [...usable, ...other].flatMap(({ entry }) => around(entry)),
  );
  const good = usable.some(({ rank }) => rank !== LOOSE);
  return other.filter(({ entry, rank }) => {
    if (good && rank === LOOSE) {
      return false;
    }
    return (
      isText(entry) ||
      (!holders.has(entry) &&
        !around(entry).some((element) => used.has(element)))
    );
  });
}

function matchOf(label: string, role: string, query: Query): Match | undefined {
  if (query.words.length === 0) {
    const at = label.toLowerCase().indexOf(query.raw);
    return at < 0 ? undefined : { rank: EXACT, at, wrongKinds: [] };
  }
  const words = wordsOf(label);
  const exact = findTogether(words, query.words);
  if (exact >= 0) {
    return { rank: EXACT, at: exact, wrongKinds: [] };
  }

  const wrongKinds: string[] = [];
  // Without the type words, except those that are part of this label.
  const rest = query.words.filter((word) => {
    const roles = TYPE_WORDS.get(word);
    if (!roles || findTogether(words, [word]) >= 0) {
      return true;
    }
    if (!roles.includes(role)) {
      wrongKinds.push(word);
    }
    return false;
  });
  if (rest.length === 0) {
    // Only type words, such as "button": every element of that kind. A menu or icon can be a
    // button or link too, but listing all of those would bury the page's real menus and icons.
    const plain = role === "button" || role === "link";
    return wrongKinds.length > 0 || (plain && !query.words.includes(role))
      ? undefined
      : { rank: RIGHT_KIND, at: 0, wrongKinds };
  }
  const together = findTogether(words, rest);
  if (together >= 0) {
    const rank = wrongKinds.length > 0 ? OTHER_KIND : RIGHT_KIND;
    return { rank, at: together, wrongKinds };
  }
  const apart = findApart(words, rest);
  return apart < 0 ? undefined : { rank: LOOSE, at: apart, wrongKinds };
}

/**
 * Where `wanted` is in `words` as one run of whole words, or -1. Compared with the words joined,
 * so that "login", "log in" and "log-in" are the same.
 */
function findTogether(words: Word[], wanted: string[]): number {
  const joined = wanted.join("");
  for (let start = 0; start < words.length; start++) {
    let run = "";
    for (let i = start; i < words.length && run.length < joined.length; i++) {
      run += words[i].text;
    }
    if (run === joined) {
      return words[start].at;
    }
  }
  return -1;
}

/** Where the first of `wanted` is when all are somewhere in `words`, or -1. */
function findApart(words: Word[], wanted: string[]): number {
  let first = Infinity;
  for (let i = 0; i < wanted.length; i++) {
    let at = findTogether(words, [wanted[i]]);
    if (at < 0 && i + 1 < wanted.length) {
      // "log" and "in" are also there in a label that writes "login".
      at = findTogether(words, [wanted[i], wanted[i + 1]]);
      i++;
    }
    if (at < 0) {
      return -1;
    }
    first = Math.min(first, at);
  }
  return first;
}

/** Splits text into words, in any language, also those without spaces between words. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function wordsOf(label: string): Word[] {
  const words: Word[] = [];
  for (const { segment, index, isWordLike } of segmenter.segment(label)) {
    // The segmenter keeps "Element.scrollIntoView" and "main_menu" as one word; split those too.
    // Marks (\p{M}) are part of a letter in Hindi, Thai and others.
    const parts = isWordLike ? segment.matchAll(/[\p{L}\p{M}\p{N}]+/gu) : [];
    for (const part of parts) {
      words.push({ text: fold(part[0]), at: index + part.index });
    }
  }
  return words;
}

/** Without capitals, accents and a plural "s". Only Latin accents: other marks change the letter. */
function fold(word: string): string {
  const plain = word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return /[^s]s$/.test(plain) && plain.length > 3 ? plain.slice(0, -1) : plain;
}

/** One line per match. Lines that would look the same also say what comes before the match. */
function linesOf(
  shown: Found[],
  entries: TreeEntry[],
  refFor: RefFor,
): string[] {
  const looks = shown.map((match) => lineOf(match, entries, () => ""));
  return shown.map((match, index) => {
    const line = lineOf(match, entries, refFor);
    if (looks.indexOf(looks[index]) === looks.lastIndexOf(looks[index])) {
      return line;
    }
    const before = namesBefore(match.entry, entries);
    return before.length > 0
      ? `${line} after ${before.map((name) => quote(name, 40)).join(", ")}`
      : line;
  });
}

/** What a match is in, then the match: `form [ref_3] > button "Send" [ref_7] disabled`. */
function lineOf(
  { entry, rank, at, wrongKinds }: Found,
  entries: TreeEntry[],
  refFor: RefFor,
): string {
  const { iframe } = entry;
  const holders = around(entry);
  // The iframe is shown however deep the match is in it: it says whose content this is.
  const shown = iframe
    ? [
        ...holders.slice(0, holders.indexOf(iframe)).slice(0, MAX_AROUND),
        iframe,
      ]
    : holders.slice(0, MAX_AROUND);
  const path = shown.reverse().map((holder) => {
    const name = nameOf(holder, entries);
    const label = name ? ` ${quote(name, 60)}` : "";
    return `${holder.role}${label}${refOf(holder.node, refFor)}${siteLabel(holder)} > `;
  });
  const { node, role, name } = entry;
  const label = name ? ` ${quote(partAround(name, at), MAX_LABEL + 2)}` : "";
  let mark = "";
  if (rank === LOOSE) {
    mark = " (loose match)";
  } else if (wrongKinds.length > 0 && INTERACTIVE.has(role)) {
    const article = /^[aeiou]/.test(wrongKinds[0]) ? "an" : "a";
    mark = ` (not ${article} ${wrongKinds.join(" or ")})`;
  }
  const start = path.join("");
  switch (role) {
    case "StaticText":
      return `${start}text${label}${mark}`;
    case "paragraph":
      // The ref goes before the text, which can be long.
      return `${start}paragraph${refOf(node, refFor)}${label}${mark}`;
    default:
      return `${start}${role}${label}${refOf(node, refFor)}${stateOf(node)}${siteLabel(entry)}${mark}`;
  }
}

/** An element's name. Chrome gives table rows none, so a row goes by the names of its cells. */
function nameOf(element: TreeEntry, entries: TreeEntry[]): string {
  if (element.name || element.role !== "row") {
    return element.name;
  }
  return entries
    .filter(({ parent }) => parent === element)
    .map(({ name }) => name)
    .join(" ");
}

/** At most MAX_LABEL characters of `text`, from shortly before `at`. */
function partAround(text: string, at: number): string {
  if (text.length <= MAX_LABEL) {
    return text;
  }
  const start = Math.max(
    0,
    Math.min(at - BEFORE_MATCH, text.length - MAX_LABEL),
  );
  const end = start + MAX_LABEL;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** The nearest names before `entry` on the page, back to an entry that looks the same. */
function namesBefore(entry: TreeEntry, entries: TreeEntry[]): string[] {
  const holders = around(entry);
  const names: string[] = [];
  for (
    let i = entries.indexOf(entry) - 1;
    i >= 0 && names.length < MAX_AROUND;
    i--
  ) {
    const { role, name } = entries[i];
    if (role === entry.role && name === entry.name) {
      break;
    }
    if (name && !names.includes(name) && !holders.includes(entries[i])) {
      names.unshift(name);
    }
  }
  return names;
}
