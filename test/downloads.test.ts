// The agent's downloads, through runTool and Chrome's onDeterminingFilename, with a stand-in for
// `chrome`. It copies what they depend on in Chrome: an item has no path until a place is chosen,
// a suggested folder that cannot exist opens "Save as", and an unanswered item is saved.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const TAB = 1;
const EXTENSION = "our-extension";
const noEvents = { addListener() {}, removeListener() {} };

interface Item {
  id: number;
  url: string;
  finalUrl: string;
  filename: string;
  state: string;
  error?: string;
  exists: boolean;
  paused: boolean;
  bytesReceived: number;
  totalBytes: number;
  byExtensionId?: string;
}
type Suggestion = { filename?: string } | undefined;

let items = new Map<number, Item>();
let session: Record<string, unknown> = {};
let settings: Record<string, unknown> = {};
let fronted: number[] = [];
let printed = "JVBERi0=";
let storageFull = false;
let nextId = 1;
let sendEvent!: (
  source: { tabId: number; sessionId?: string },
  method: string,
  params: object,
) => void;
const commands: Array<{ sessionId?: string; method: string }> = [];

Object.assign(globalThis, {
  chrome: {
    runtime: { id: EXTENSION },
    debugger: {
      onDetach: noEvents,
      onEvent: {
        addListener: (listener: typeof sendEvent) => (sendEvent = listener),
      },
      attach: async () => {},
      sendCommand: async (target: { sessionId?: string }, method: string) => {
        commands.push({ sessionId: target.sessionId, method });
        return method === "Page.printToPDF" ? { data: printed } : {};
      },
    },
    downloads: {
      search: async ({ id }: { id: number }) =>
        items.has(id) ? [{ ...items.get(id)! }] : [],
      cancel: async (id: number) => {
        Object.assign(items.get(id)!, {
          state: "interrupted",
          error: "USER_CANCELED",
          filename: "",
        });
      },
      erase: async ({ id }: { id: number }) => void items.delete(id),
      download: async ({ url }: { url: string }) => {
        const { item } = begin({ url, name: "download.pdf", ours: true });
        return item.id;
      },
    },
    tabs: {
      onUpdated: noEvents,
      onCreated: noEvents,
      get: async (id: number) => ({ id, title: 'Your "receipt": 12/2026' }),
      query: async () => [
        { id: TAB, title: "Shop", url: "https://shop.example/" },
      ],
      update: async (id: number) => {
        fronted.push(id);
        return undefined; // the rest of bringToFront is file_upload's, and tested there
      },
    },
    tabGroups: { query: async () => [{ id: 9 }] },
    storage: {
      local: { get: async () => ({ settings }) },
      session: {
        get: async (key: string) => structuredClone({ [key]: session[key] }),
        set: async (change: object) => {
          if (storageFull) throw new Error("no space");
          Object.assign(session, structuredClone(change));
        },
      },
    },
  },
});

// Loaded after the stand-in: cdp.ts registers its listeners on `chrome` as it loads.
const { runTool } = await import("../extension/dist/tools/tools.js");
const { forgetDownloads, onDeterminingFilename } =
  await import("../extension/dist/tools/downloads/downloads.js");
const { pdfName } = await import("../extension/dist/tools/downloads/pdf.js");

/** Chrome's side of one new download, up to the name the extension suggests for it. */
function begin(options: {
  url: string;
  finalUrl?: string;
  name?: string;
  ours?: boolean;
}): { item: Item; held: boolean; answered: Promise<Suggestion> } {
  const { url, finalUrl = url, name = "report.csv", ours } = options;
  const item: Item = {
    id: nextId++,
    url,
    finalUrl,
    filename: "",
    state: "in_progress",
    exists: true,
    paused: false,
    bytesReceived: 0,
    totalBytes: 100,
    ...(ours ? { byExtensionId: EXTENSION } : {}),
  };
  items.set(item.id, item);
  let answer!: (suggestion: Suggestion) => void;
  const answered = new Promise<Suggestion>((resolve) => (answer = resolve));
  const held =
    onDeterminingFilename(
      { ...item, filename: name } as unknown as Parameters<
        typeof onDeterminingFilename
      >[0],
      (suggestion) => {
        // A folder name longer than any file system allows: Chrome asks the user instead.
        if (!(suggestion?.filename ?? "").startsWith("x".repeat(256))) {
          save(item, suggestion?.filename ?? name);
        }
        answer(suggestion);
      },
    ) === true;
  return { item, held, answered };
}

/** The user chose a place, or the file went straight to the Downloads folder. */
function save(item: Item, name: string): void {
  if (item.state === "in_progress") item.filename = `C:\\Downloads\\${name}`;
}
function finish(item: Item): void {
  Object.assign(item, { state: "complete", bytesReceived: item.totalBytes });
}
/** A page in the agent's tab starts a download, as Chrome reports it. */
function fromPage(url: string, source: object = {}): void {
  sendEvent({ tabId: TAB, ...source }, "Page.downloadWillBegin", { url });
}

const call = (tool: string, args: object = {}, ms = 30_000) =>
  runTool(tool, { ...args }, Date.now() + ms) as Promise<Record<string, any>>;
const list = async (args: object = {}, ms?: number) =>
  call("check_downloads", args, ms);

beforeEach(() => {
  items = new Map();
  session = {};
  settings = {};
  fronted = [];
});

test("a download of the agent's tab opens Save as, and its location is listed once it is saved", async () => {
  fromPage("https://shop.example/report");
  const { item, held, answered } = begin({
    url: "https://shop.example/report",
  });
  assert.equal(held, true);
  const suggestion = await answered;
  assert.match(suggestion!.filename!, /^x{256,}\/report\.csv$/);
  assert.deepEqual(fronted, [TAB]);

  const waiting = await list();
  assert.equal(waiting.downloads[0].state, "waiting_for_user");
  assert.equal(waiting.downloads[0].name, "report.csv");
  assert.equal(waiting.downloads[0].file, undefined);
  assert.match(waiting.note, /Save as/);

  save(item, "sales.csv");
  finish(item);
  const done = await list();
  assert.equal(done.downloads[0].state, "complete");
  assert.equal(done.downloads[0].name, "sales.csv");
  assert.equal(done.downloads[0].file, "C:\\Downloads\\sales.csv");
  assert.equal(done.downloads[0].site, "shop.example");
  assert.equal(done.note, undefined);
});

test("the user's own download is left alone and never listed", async () => {
  const { held } = begin({ url: "https://bank.example/statement" });
  assert.equal(held, false);
  assert.deepEqual((await list()).downloads, []);
  assert.equal((await call("tabs_list")).newDownloads, undefined);
});

test("one start covers one download: the same link used later by the user is theirs", async () => {
  fromPage("https://shop.example/a");
  await begin({ url: "https://shop.example/a" }).answered;
  assert.equal(begin({ url: "https://shop.example/a" }).held, false);
});

test("a redirect, a new-tab link, an iframe and a file the page made all count as the agent's", async () => {
  fromPage("https://cdn.example/file");
  assert.ok(
    begin({
      url: "https://shop.example/go",
      finalUrl: "https://cdn.example/file",
    }).held,
  );
  sendEvent({ tabId: TAB }, "Page.windowOpen", {
    url: "https://shop.example/new",
  });
  assert.ok(
    begin({
      url: "https://shop.example/new",
      finalUrl: "https://cdn.example/new",
    }).held,
  );
  fromPage("https://frame.example/f", { sessionId: "iframe" });
  assert.ok(begin({ url: "https://frame.example/f" }).held);
  fromPage("blob:https://shop.example/1-2-3");
  const { held, answered } = begin({ url: "blob:https://shop.example/1-2-3" });
  assert.ok(held);
  await answered;
  assert.equal((await list()).downloads[0].site, "shop.example");
});

test("Chrome is asked to report downloads that start in an iframe of another site", () => {
  sendEvent({ tabId: TAB }, "Target.attachedToTarget", { sessionId: "ad" });
  assert.ok(
    commands.some(
      ({ sessionId, method }) => sessionId === "ad" && method === "Page.enable",
    ),
  );
});

test("a file from a blocked site is cancelled, and only its site is named", async () => {
  for (const askWhereToSave of [true, false]) {
    items = new Map();
    session = {};
    settings = { blockedSites: ["files.example"], askWhereToSave };
    fromPage("https://files.example/secret-name");
    const { item, answered } = begin({
      url: "https://files.example/secret-name",
      name: "secret-name.csv",
    });
    await answered;
    assert.equal(item.state, "interrupted");
    const result = await list();
    assert.equal(result.downloads[0].state, "blocked");
    assert.equal(result.downloads[0].site, "files.example");
    assert.doesNotMatch(JSON.stringify(result), /secret-name/);
  }
});

test("a blob: file made by a blocked site is cancelled too", async () => {
  settings = { blockedSites: ["files.example"] };
  fromPage("blob:https://files.example/1");
  const { item, answered } = begin({ url: "blob:https://files.example/1" });
  await answered;
  assert.equal(item.state, "interrupted");
});

test("with the setting off a file is saved at once, without bringing Chrome up", async () => {
  settings = { askWhereToSave: false };
  fromPage("https://shop.example/report");
  const { answered } = begin({ url: "https://shop.example/report" });
  assert.deepEqual(await answered, { filename: "report.csv" });
  assert.deepEqual(fronted, []);
});

test("an error while deciding cancels the download instead of letting Chrome save it", async () => {
  storageFull = true;
  try {
    fromPage("https://shop.example/report");
    const { item, answered } = begin({ url: "https://shop.example/report" });
    await answered;
    assert.equal(item.state, "interrupted");
  } finally {
    storageFull = false;
  }
});

test("the next result of any tool mentions a new download, once", async () => {
  fromPage("https://shop.example/report");
  await begin({ url: "https://shop.example/report" }).answered;
  assert.deepEqual((await call("tabs_list")).newDownloads, [
    { name: "report.csv", state: "waiting_for_user", site: "shop.example" },
  ]);
  assert.equal((await call("tabs_list")).newDownloads, undefined);
});

test("every way a download can stand is told apart", async () => {
  settings = { askWhereToSave: false };
  const cases: Array<[Partial<Item>, object]> = [
    [{ bytesReceived: 40 }, { state: "downloading", received: 40, size: 100 }],
    [{ bytesReceived: 100 }, { state: "checking" }],
    [{ totalBytes: -1, bytesReceived: 40 }, { state: "downloading" }],
    [{ paused: true }, { state: "paused" }],
    [{ state: "complete", exists: false }, { state: "deleted" }],
    [{ state: "interrupted", error: "USER_CANCELED" }, { state: "cancelled" }],
    [
      { state: "interrupted", error: "NETWORK_FAILED" },
      { state: "failed", error: "NETWORK_FAILED" },
    ],
  ];
  for (const [change, expected] of cases) {
    fromPage("https://shop.example/x");
    const { item, answered } = begin({ url: "https://shop.example/x" });
    await answered;
    Object.assign(item, change);
    const [newest] = (await list()).downloads;
    assert.partialDeepStrictEqual(newest, expected);
    assert.equal(newest.file, undefined);
    if (change.totalBytes === -1) assert.equal(newest.size, undefined);
  }
  items.clear();
  assert.equal((await list()).downloads[0].state, "unknown");
});

test("wait returns when the download ends, also one that starts during the wait", async () => {
  settings = { askWhereToSave: false };
  // An older one that was already reported must not end the wait.
  fromPage("https://shop.example/old");
  const old = begin({ url: "https://shop.example/old" });
  await old.answered;
  finish(old.item);
  await list();

  const waiting = list({ wait: true });
  setTimeout(() => {
    fromPage("https://shop.example/late");
    const { item, answered } = begin({ url: "https://shop.example/late" });
    void answered.then(() => setTimeout(() => finish(item), 300));
  }, 300);
  const started = Date.now();
  const { downloads } = await waiting;
  assert.equal(downloads[0].state, "complete");
  assert.equal(downloads.length, 2);
  assert.ok(Date.now() - started < 3_000);
});

test("a wait that runs out says to wait again, and after a minute to tell the user", async () => {
  fromPage("https://shop.example/report");
  await begin({ url: "https://shop.example/report" }).answered;
  // The deadline is what ends this wait: 1 s before it.
  const first = await list({ wait: true }, 1_500);
  assert.match(first.note, /call check_downloads with wait: true/);
  const [record] = session.downloads as Array<{ startedAt: number }>;
  record.startedAt -= 61_000;
  assert.match((await list()).note, /Tell the user/);
});

test("with nothing downloaded the note says what may be going on", async () => {
  assert.match((await list()).note, /No download has started/);
});

test("the newest 50 are kept, and disconnecting forgets them all", async () => {
  settings = { askWhereToSave: false };
  for (let i = 0; i < 52; i++) {
    fromPage(`https://shop.example/${i}`);
    await begin({ url: `https://shop.example/${i}`, name: `${i}.csv` })
      .answered;
  }
  const { downloads } = await list();
  assert.equal(downloads.length, 50);
  assert.equal(downloads[0].name, "51.csv");
  await forgetDownloads();
  assert.deepEqual((await list()).downloads, []);
});

test("two downloads at the same moment are both recorded", async () => {
  fromPage("https://shop.example/1");
  fromPage("https://shop.example/2");
  await Promise.all([
    begin({ url: "https://shop.example/1" }).answered,
    begin({ url: "https://shop.example/2" }).answered,
  ]);
  assert.equal((await list()).downloads.length, 2);
});

test("save_page_as_pdf asks where to save, and names the file after the page", async () => {
  const saved = call("save_page_as_pdf", { tabId: TAB });
  setTimeout(() => {
    const [item] = items.values();
    assert.equal(item.filename, "", "waits for the user");
    save(item, "Your receipt 12 2026.pdf");
    finish(item);
  }, 400);
  const { tabId, download, newDownloads } = await saved;
  assert.equal(tabId, TAB);
  assert.equal(download.state, "complete");
  assert.equal(download.file, "C:\\Downloads\\Your receipt 12 2026.pdf");
  assert.equal(newDownloads, undefined, "not mentioned twice");
  assert.deepEqual(fronted, [TAB]);
});

test("save_page_as_pdf goes by its own age: an older file still waiting does not end its wait", async () => {
  fromPage("https://shop.example/old");
  await begin({ url: "https://shop.example/old" }).answered;
  const [older] = session.downloads as Array<{ startedAt: number }>;
  older.startedAt -= 94_000;
  // The deadline is what ends this wait: 1 s before it.
  const { download, note } = await call(
    "save_page_as_pdf",
    { tabId: TAB },
    1_500,
  );
  assert.equal(download.state, "waiting_for_user");
  assert.match(note, /call check_downloads with wait: true/);
});

test("save_page_as_pdf saves at once when the setting is off", async () => {
  settings = { askWhereToSave: false };
  const saved = call("save_page_as_pdf", { tabId: TAB });
  setTimeout(() => finish([...items.values()][0]), 300);
  const { download } = await saved;
  assert.equal(download.file, "C:\\Downloads\\Your receipt 12 2026.pdf");
});

test("pdfName leaves only what a file name may hold", () => {
  assert.equal(pdfName('a/b\\c:d*e?"f"<g>|h'), "a b c d e f g h.pdf");
  assert.equal(pdfName("  ..hidden.. "), "hidden.pdf");
  assert.equal(pdfName("领収書 – été"), "领収書 – été.pdf");
  assert.equal(pdfName("\u202e///"), "page.pdf");
  assert.equal(pdfName("x".repeat(500)).length, 104);
});
