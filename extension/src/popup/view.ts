// Text the popup shows. Kept free of DOM and chrome.* so node --test can load it.

import type {
  ConnectionState,
  JavaScriptMode,
  Settings,
} from "../shared/settings.js";

export const STATUS_COPY: Record<
  ConnectionState,
  { title: string; detail: string }
> = {
  disconnected: {
    title: "Disconnected",
    detail: "Start the relay, then press Connect.",
  },
  connecting: {
    title: "Connecting…",
    detail: "Reaching the relay.",
  },
  connected: {
    title: "Connected",
    detail: "Agents can now use this browser through the relay.",
  },
  unreachable: {
    title: "Relay not responding",
    detail:
      "No relay answers at this URL. Start it below; the extension keeps retrying.",
  },
  unauthorized: {
    title: "Refused",
    detail: "The relay refused this browser.",
  },
  replaced: {
    title: "Taken over",
    detail:
      "Another browser took over the relay. Press Reconnect to take it back.",
  },
};

/** One-line site policy summary for the collapsed "Site access" row: "2 blocked · all sites". */
export function siteAccessSummary(
  settings: Pick<Settings, "blockedSites" | "allowedSites" | "allowFileUrls">,
): string {
  const { blockedSites, allowedSites, allowFileUrls } = settings;
  return [
    blockedSites.length ? `${blockedSites.length} blocked` : "none blocked",
    allowedSites.length ? `only ${allowedSites.length} allowed` : "all sites",
    ...(allowFileUrls ? ["file:// on"] : []),
  ].join(" · ");
}

/**
 * The JavaScript setting as shown on the collapsed "Run code on websites" row. The option names
 * are repeated in the JS_OFF message (approval.ts) and the tool description (relay/mcp/tools.ts).
 */
export const JAVASCRIPT_SUMMARY: Record<JavaScriptMode, string> = {
  off: "never",
  ask: "asks first",
  allow: "always allowed",
};

/** The "Save as" setting as shown on the collapsed "Downloads" row. */
export function downloadsSummary(askWhereToSave: boolean): string {
  return askWhereToSave ? "asks where to save" : "saved without asking";
}

/** The command that registers the relay's /mcp endpoint with Claude Code, for every project. */
export function claudeCodeCommand(savedUrl: string): string {
  const base = savedUrl.replace(/\/+$/, "");
  return `claude mcp add --scope user --transport http browser ${base}/mcp`;
}
