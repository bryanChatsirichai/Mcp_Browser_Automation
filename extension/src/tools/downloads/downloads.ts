// The downloads the agent's tabs start: check_downloads, the "Save as" window that lets the user
// choose where each file goes, and the `downloads` that runTool adds to a result.
// Design: docs/Status/How-it-works/downloads.md.
//
//   onDeterminingFilename   Chrome asks for each new download's name, and holds it meanwhile:
//                             not started by the agent's tabs → left alone, and never recorded
//                             from a blocked site             → cancelled
//                             otherwise                       → "Save as", or saved at once when
//                                                               the user turned askWhereToSave off
//   newDownloads            the downloads no result has mentioned yet
//   listDownloads           check_downloads
// Only the ids and names are kept here; the state always comes from Chrome's own list.

import { takeDownloadStart } from "../../cdp/download-starts.js";
import { checkUrl } from "../../policy/policy.js";
import { log } from "../../shared/log.js";
import { loadSettings } from "../../shared/settings.js";
import { sleep } from "../../shared/sleep.js";
import { bringToFront } from "../input/file-upload.js";

const MAX_RECORDS = 50;
/** One call's wait, as for file_upload: some MCP clients end a call after 60 s. */
const WAIT_MS = 45_000;
/** Past this, so on the second wait, the note says to stop and tell the user. */
const TELL_USER_AFTER_MS = 60_000;
const POLL_MS = 250;
/** Left for the reply to reach the relay before the call's deadline. */
const REPLY_MARGIN_MS = 1_000;
/** Chrome holds a download for 15 s at most, then saves it without asking. */
const FRONT_LIMIT_MS = 4_000;
/**
 * No API opens "Save as" for a download that a page started. Chrome does so by itself when the
 * suggested folder cannot be created, as here with a name over every file system's limit, and then
 * offers the usual Downloads folder.
 */
const IMPOSSIBLE_FOLDER = "x".repeat(300);

type DownloadItem = chrome.downloads.DownloadItem;
type DownloadState =
  | "waiting_for_user"
  | "downloading"
  | "checking"
  | "paused"
  | "complete"
  | "deleted"
  | "cancelled"
  | "failed"
  | "blocked"
  | "unknown";

/** The states that end by themselves or when the user answers, so a wait goes on. */
const PENDING: ReadonlySet<DownloadState> = new Set<DownloadState>([
  "waiting_for_user",
  "downloading",
  "checking",
]);

interface DownloadRecord {
  /** Chrome's download id. */
  id: number;
  /** The name when it started; the user may save it under another. */
  name: string;
  /** The host the file came from; missing for a file that a page or save_page_as_pdf made itself. */
  site?: string;
  startedAt: number;
  /** Cancelled because the site policy refuses its site. */
  blocked: boolean;
  /** A tool result has mentioned it. */
  told: boolean;
  /** A result has shown how it ended, so a wait is for others. */
  ended: boolean;
}

/** What the model sees of one download. */
export interface DownloadInfo {
  /** Missing for a blocked site's file. */
  name?: string;
  state: DownloadState;
  /** Where it is on this computer, once it is complete. */
  file?: string;
  /** Bytes; missing while the site has not said how large the file is. */
  size?: number;
  received?: number;
  /** Chrome's reason for a failure, such as NETWORK_FAILED. */
  error?: string;
  site?: string;
  startedAt?: string;
}

/** The names and "Save as" choice for the files save_page_as_pdf hands to Chrome, by their data: URL. */
const ownFiles = new Map<string, { name: string; ask: boolean }>();

/** Changes run one after another, so two downloads at once cannot overwrite each other's record. */
let lastChange: Promise<unknown> = Promise.resolve();

/** Kept in session storage: Chrome may stop the worker, and closing the browser clears it. */
async function loadRecords(): Promise<DownloadRecord[]> {
  const { downloads } = await chrome.storage.session.get<{
    downloads?: DownloadRecord[];
  }>("downloads");
  return downloads ?? [];
}

function changeRecords(
  change: (records: DownloadRecord[]) => DownloadRecord[],
): Promise<void> {
  const next = lastChange.then(async () => {
    const downloads = change(await loadRecords()).slice(-MAX_RECORDS);
    await chrome.storage.session.set({ downloads });
  });
  lastChange = next.catch(() => undefined);
  return next;
}

/** The user disconnected: the next agent starts with an empty list. The files stay. */
export function forgetDownloads(): Promise<void> {
  return changeRecords(() => []);
}

/**
 * chrome.downloads.onDeterminingFilename, for every download in the browser. Returns true when
 * `suggest` is called later; Chrome holds the download until then.
 */
export function onDeterminingFilename(
  item: DownloadItem,
  suggest: (suggestion?: chrome.downloads.FilenameSuggestion) => void,
): true | undefined {
  if (item.byExtensionId === chrome.runtime.id) {
    const own = ownFiles.get(item.url);
    if (own) {
      suggest(suggestionFor(own.name, own.ask));
      return undefined;
    }
    // Not to be saved unasked: only saveFile starts downloads, and it lists each one first.
    void cancel(item.id).finally(() => suggest());
    return true;
  }
  const tabId = takeDownloadStart(item);
  if (tabId === undefined) {
    return undefined;
  }
  void decide(item, tabId).then(suggest, async (error: unknown) => {
    // Without an answer Chrome would save the file unasked.
    log(`[downloads] cancelled after an error: ${String(error)}`);
    await cancel(item.id).catch(() => undefined);
    suggest();
  });
  return true;
}

/** Records the agent's download, and returns the name to give Chrome, or cancels it. */
async function decide(
  item: DownloadItem,
  tabId: number,
): Promise<chrome.downloads.FilenameSuggestion | undefined> {
  const settings = await loadSettings();
  const source = sourceOf(item.finalUrl);
  let blocked = false;
  try {
    checkUrl(source, settings);
  } catch {
    blocked = true;
    await cancel(item.id);
  }
  await changeRecords((records) => [
    ...records,
    {
      id: item.id,
      name: item.filename,
      site: source ? new URL(source).host : undefined,
      startedAt: Date.now(),
      blocked,
      told: false,
      ended: false,
    },
  ]);
  if (blocked) {
    return undefined;
  }
  if (settings.askWhereToSave) {
    await showBrowser(tabId);
  }
  return suggestionFor(item.filename, settings.askWhereToSave);
}

/** Cancels a download and takes it off Chrome's list, where it would only puzzle the user. */
async function cancel(id: number): Promise<void> {
  await chrome.downloads.cancel(id);
  await chrome.downloads.erase({ id });
}

function suggestionFor(
  name: string,
  ask: boolean,
): chrome.downloads.FilenameSuggestion {
  return { filename: ask ? `${IMPOSSIBLE_FOLDER}/${name}` : name };
}

/** The address a file came from: the page's own for a blob: URL, "" when a page made it as data:. */
function sourceOf(url: string): string {
  if (url.startsWith("data:") || url.startsWith("blob:null")) {
    return "";
  }
  return url.replace(/^blob:/, "");
}

/** "Save as" opens over the browser window, so behind the app the user is in unless brought up. */
async function showBrowser(tabId: number): Promise<void> {
  await Promise.race([
    loadSettings()
      .then((policy) => bringToFront(tabId, policy))
      .catch(() => false),
    sleep(FRONT_LIMIT_MS),
  ]);
}

/**
 * Saves a file the extension made, by the same rules as a page's download, and returns how it
 * stands: at the end, or after WAIT_MS while the user has not answered "Save as".
 */
export async function saveFile(
  tabId: number,
  name: string,
  dataUrl: string,
  deadline: number,
): Promise<{ download: DownloadInfo; note?: string }> {
  const { askWhereToSave: ask } = await loadSettings();
  if (ask) {
    await showBrowser(tabId);
  }
  ownFiles.set(dataUrl, { name, ask });
  try {
    const id = await chrome.downloads.download({ url: dataUrl });
    await changeRecords((records) => [
      ...records,
      {
        id,
        name,
        startedAt: Date.now(),
        blocked: false,
        told: true,
        ended: false,
      },
    ]);
    const { downloads, note } = await listDownloads(true, deadline, id);
    return { download: downloads[0], ...(note ? { note } : {}) };
  } finally {
    ownFiles.delete(dataUrl);
  }
}

/** The downloads that no result has mentioned yet; each is returned once. */
export async function newDownloads(): Promise<DownloadInfo[]> {
  const records = (await loadRecords()).filter(({ told }) => !told);
  if (records.length === 0) {
    return [];
  }
  const found = await Promise.all(records.map(describe));
  await markSeen(records, []);
  // The location is left to check_downloads: this only says that a download began.
  return found.map(({ name, state, site }) => ({ name, state, site }));
}

/**
 * The recorded downloads, newest first. With `wait`, returns once none is still going and one has
 * ended that no result has shown before, or after WAIT_MS. `onlyId` limits it to one download.
 */
export async function listDownloads(
  wait: boolean,
  deadline: number,
  onlyId?: number,
): Promise<{ downloads: DownloadInfo[]; note?: string }> {
  const endBy = Math.min(Date.now() + WAIT_MS, deadline - REPLY_MARGIN_MS);
  for (;;) {
    const records = (await loadRecords())
      .filter(({ id }) => onlyId === undefined || id === onlyId)
      .reverse();
    const downloads = await Promise.all(records.map(describe));
    const pending = records.filter((_, i) => PENDING.has(downloads[i].state));
    const ended = records.filter((record) => !pending.includes(record));
    const news = ended.some((record) => !record.ended);
    if (!wait || (pending.length === 0 && news) || Date.now() >= endBy) {
      await markSeen(records, ended);
      const note = noteFor(records, downloads, pending);
      return { downloads, ...(note ? { note } : {}) };
    }
    await sleep(POLL_MS);
  }
}

async function markSeen(
  shown: DownloadRecord[],
  ended: DownloadRecord[],
): Promise<void> {
  const has = (list: DownloadRecord[], id: number) =>
    list.some((record) => record.id === id);
  await changeRecords((records) =>
    records.map((record) => ({
      ...record,
      told: record.told || has(shown, record.id),
      ended: record.ended || has(ended, record.id),
    })),
  );
}

/** One download as it stands now, from Chrome's own list. */
async function describe(record: DownloadRecord): Promise<DownloadInfo> {
  const { id, site } = record;
  const startedAt = new Date(record.startedAt).toISOString();
  if (record.blocked) {
    return { state: "blocked", site, startedAt };
  }
  const [item] = await chrome.downloads.search({ id });
  const state = item ? stateOf(item) : "unknown";
  return {
    // Chrome knows no path until the user has chosen one.
    name: item?.filename.split(/[\\/]/).pop() || record.name,
    state,
    ...(state === "complete" ? { file: item.filename } : {}),
    ...(item && item.totalBytes >= 0 ? { size: item.totalBytes } : {}),
    ...(state === "downloading" ? { received: item.bytesReceived } : {}),
    ...(state === "failed" ? { error: item.error } : {}),
    site,
    startedAt,
  };
}

function stateOf(item: DownloadItem): DownloadState {
  if (item.state === "complete") {
    return item.exists ? "complete" : "deleted";
  }
  if (item.state === "interrupted") {
    return item.error === "USER_CANCELED" ? "cancelled" : "failed";
  }
  if (!item.filename) {
    return "waiting_for_user";
  }
  if (item.paused) {
    return "paused";
  }
  // Chrome's `danger` can still say "safe" while it holds back a risky file, so go by the bytes.
  return item.totalBytes >= 0 && item.bytesReceived >= item.totalBytes
    ? "checking"
    : "downloading";
}

/** What to do next about the downloads that have not ended; undefined when there are none. */
function noteFor(
  records: DownloadRecord[],
  downloads: DownloadInfo[],
  pending: DownloadRecord[],
): string | undefined {
  if (records.length === 0) {
    return (
      "No download has started in your tabs. The site may still be preparing the file: call again with wait: true. " +
      "If nothing comes, look at the page, and ask the user whether the browser is asking to allow several downloads."
    );
  }
  if (pending.length === 0) {
    return undefined;
  }
  const notes: string[] = [];
  const states = new Set(downloads.map(({ state }) => state));
  if (states.has("waiting_for_user")) {
    notes.push(
      'The browser\'s "Save as" window is open: the user chooses where the file goes, or cancels.',
    );
  }
  if (states.has("checking")) {
    notes.push(
      "A file has arrived but the browser has not released it. If it stays so, the browser is asking the user " +
        "whether to keep it: only they can decide.",
    );
  }
  const oldest = Math.min(...pending.map(({ startedAt }) => startedAt));
  notes.push(
    Date.now() - oldest < TELL_USER_AFTER_MS
      ? "To wait, call check_downloads with wait: true."
      : "Tell the user how it stands, and ask them to say when to look again. Then stop waiting; other work can go on.",
  );
  return notes.join(" ");
}
