// Service worker entry point (manifest.json "background"). Chrome runs this file when the browser
// starts, when the extension is loaded or reloaded, and again whenever one of the events below
// wakes a worker it had stopped. It only wires those events to connection/connection.ts,
// approval/window.ts and tools/downloads/downloads.ts.
//
// Files, in the order one tool call passes through them:
//   connection/connection.ts  the WebSocket to the relay: connect, hello/ready, ping, retry
//   connection/calls.ts       runs each call from the relay, one at a time, and sends one result back
//   tools/tools.ts            the handler for each tool name
//   approval/window.ts        javascript_tool in "ask" mode: the window where the user allows a run
//   tools/tabs/tabs.ts        the Chrome work: the "MCP Browser" tab group and its tabs
//   tools/page/               reading a page's content
//   tools/wait/               waiting for the page after an action, and wait_for
//   tools/input/input.ts      mouse and keyboard input
//   tools/downloads/          the agent's downloads, "Save as" and save_page_as_pdf
//   policy/policy.ts          which URLs the agent may use (checked before every tool)
//   cdp/cdp.ts                the DevTools Protocol link to each tab (chrome.debugger)
// Logs: chrome://extensions › Browser Bridge › Inspect views: service worker. Lines about a call
// carry the same short call id as the relay log.

import {
  onApprovalMessage,
  onApprovalWindowRemoved,
} from "./approval/window.js";
import { detachCdpFromAllTabs } from "./cdp/cdp.js";
import {
  reconnectIfAllowed,
  restartWithNewSettings,
} from "./connection/connection.js";
import { connectionChanged } from "./shared/settings.js";
import type { Settings } from "./shared/settings.js";
import {
  forgetDownloads,
  onDeterminingFilename,
} from "./tools/downloads/downloads.js";

const RECONNECT_ALARM = "reconnect";

main();

/**
 * Registers the event listeners and connects. Chrome requires the listeners to be registered
 * while this file first runs, so main() is called at top level, not after an await.
 */
function main(): void {
  // The popup never messages the worker: it saves settings, and this listener reacts.
  // The change event also wakes a stopped worker.
  chrome.storage.onChanged.addListener(onStorageChanged);
  // The approval window: its page fetches the request and sends the answer; closing it refuses.
  chrome.runtime.onMessage.addListener(onApprovalMessage);
  chrome.windows.onRemoved.addListener(onApprovalWindowRemoved);
  chrome.downloads.onDeterminingFilename.addListener(onDeterminingFilename);
  // The alarm wakes a worker that Chrome stopped and retries a lost connection.
  chrome.alarms.onAlarm.addListener(onAlarm);
  void ensureReconnectAlarm();
  // The onStartup listener is what makes Chrome run the worker when the browser starts. The
  // top-level call covers every other start (install, reload, a wake by storage or the alarm).
  // When both run, connect() makes sure only one socket opens.
  chrome.runtime.onStartup.addListener(() => void reconnectIfAllowed());
  void reconnectIfAllowed();
}

/** Reconnects with the new settings, but only when a setting the connection uses changed. */
function onStorageChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
): void {
  if (area !== "local" || !changes.settings) {
    return;
  }
  const before = changes.settings.oldValue as Partial<Settings> | undefined;
  const after = changes.settings.newValue as Partial<Settings> | undefined;
  if (connectionChanged(before, after)) {
    void restartWithNewSettings();
    // Disconnecting releases every tab, so Chrome's "started debugging this browser" bar goes away.
    if (!after?.enabled) {
      void detachCdpFromAllTabs();
      void forgetDownloads();
    }
  }
}

function onAlarm(alarm: chrome.alarms.Alarm): void {
  if (alarm.name === RECONNECT_ALARM) {
    void reconnectIfAllowed();
  }
}

/**
 * Creates the reconnect alarm only when it is missing. create() replaces an alarm of the same name
 * and restarts its countdown, so calling it on every wake would keep pushing the next retry back.
 */
async function ensureReconnectAlarm(): Promise<void> {
  if (!(await chrome.alarms.get(RECONNECT_ALARM))) {
    await chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
  }
}
