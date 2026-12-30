// The wire format between relay and extension: JSON text frames over one WebSocket.
// The relay imports this file directly and Node strips its types, so it must stay erasable
// (no enums, no namespaces) and must not touch `chrome`.
//
// Message sequence on one socket:
//   extension → hello            relay → ready        (handshake; relay closes 4401 if no hello in 5 s)
//   extension → ping             relay → pong         (keep-alive; only the extension pings)
//   relay     → call {id,tool}   extension → result {id, ok, data | error}   (one result per call id)
//
// ping/pong are JSON messages, not WebSocket control frames: the browser WebSocket API cannot send those.

/** Every tool the extension implements. Adding a name here without a handler is a compile error. */
export type ToolName =
  | "tabs_list"
  | "tab_open"
  | "tab_close"
  | "navigate"
  | "get_page_text"
  | "read_page"
  | "find"
  | "computer"
  | "form_input"
  | "file_upload"
  | "javascript_tool"
  | "handle_dialog"
  | "read_console_messages"
  | "read_network_requests"
  | "check_downloads"
  | "save_page_as_pdf";

export interface Hello {
  type: "hello";
  token: string;
  browser: string;
  version: string;
}
export interface Ready {
  type: "ready";
}
export interface Ping {
  type: "ping";
}
export interface Pong {
  type: "pong";
}
export interface Call {
  type: "call";
  id: string;
  tool: ToolName;
  args: Record<string, unknown>;
}

/** `code` is a short upper-case id such as NO_TAB; `message` says what the model should do next. */
export interface ErrorBody {
  code: string;
  message: string;
}

/**
 * A call's outcome. The relay passes `data` to the model as JSON, except two fields it reads
 * itself: `image` (a ToolImage, sent as an image part) and `pageBusy` (auto-wait stopped with a
 * page load or a request still open, so a batch stops after that step).
 */
export type Result =
  | { type: "result"; id: string; ok: true; data: unknown }
  | { type: "result"; id: string; ok: false; error: ErrorBody };

export type ToRelay = Hello | Ping | Result;
export type ToExtension = Ready | Pong | Call;

// WebSocket close codes. Both sides branch on them, so they are defined once here.

/** The user pressed Disconnect in the popup. The relay stops auto-starting the browser until a new hello. */
export const CLOSE_BY_USER = 1000;
/** Bad token, or no `hello` in time. The extension must not retry. */
export const CLOSE_UNAUTHORIZED = 4401;
/** Another browser connected and took over the relay. The extension must not retry. */
export const CLOSE_REPLACED = 4409;

export interface TabsListArgs {
  createIfEmpty?: boolean;
}

export interface TabCloseArgs {
  tabId: number;
}

export interface NavigateArgs {
  url: string;
  tabId?: number;
}

/** tabId is required: checkToolCall checks the tab's current URL only when one is given. */
export interface GetPageTextArgs {
  tabId: number;
  offset?: number;
}

export interface ReadPageArgs {
  tabId: number;
  filter?: "all" | "interactive";
  /** Deepest printed level, 1 to 50, default 15 (the relay rejects other values). */
  depth?: number;
  /** A ref from an earlier read_page: print only that element and what is inside it. */
  refId?: string;
  /** Output limit, default 50,000 characters. */
  maxChars?: number;
}

export interface FindArgs {
  tabId: number;
  /** The words to look for. */
  query: string;
  /** A ref from find or read_page: search only inside that element. */
  refId?: string;
}

/** [x0, y0, x1, y1]: the top-left and bottom-right corners of an area, in the full frame. */
export type Region = [number, number, number, number];

export interface ComputerArgs {
  action:
    | "screenshot"
    | "zoom"
    | "wait"
    | "wait_for"
    | "left_click"
    | "right_click"
    | "double_click"
    | "triple_click"
    | "left_click_drag"
    | "hover"
    | "type_text"
    | "press_key"
    | "scroll"
    | "scroll_to";
  tabId: number;
  /**
   * Shrinks the screenshot or zoom image to save tokens. 0.1 to 1, default 1 (the relay rejects other values).
   * Clicks always use full-size positions, so the model must scale them up by 1/scale before sending them to the relay.
   */
  scale?: number;
  /** zoom: the area to enlarge. */
  region?: Region;
  /** wait: seconds to pause, 0 to 10 (the relay rejects other values). */
  duration?: number;
  /**
   * Clicks, hover and scroll: [x, y] in the full frame, whatever scale the screenshot was taken at.
   * left_click_drag: where to let go.
   */
  coordinate?: [number, number];
  /** left_click_drag: where to press, in the same frame as coordinate. */
  startCoordinate?: [number, number];
  /** Clicks, hover and scroll: an element's ref from read_page, in place of coordinate. scroll_to: the element. */
  ref?: string;
  /** type_text: text to type into the focused element. wait_for: text to wait for on the page. */
  text?: string;
  /** wait_for: text to wait to disappear from the page, in place of text. */
  textGone?: string;
  /** wait_for: seconds to wait, 1 to 30 (the relay rejects other values). Defaults to 10. */
  timeout?: number;
  /** type_text: keys to press after the text, in press_key's format, such as "Enter". */
  submitKey?: string;
  /** press_key: space-separated keys or chords, such as "Enter", "ctrl+a" or "Tab Tab Enter". */
  keys?: string;
  /** scroll: direction to turn the mouse wheel at coordinate. */
  scrollDirection?: "up" | "down" | "left" | "right";
  /** scroll: ticks to scroll, 1 to 10 (the relay rejects other values). Defaults to 3. */
  scrollAmount?: number;
}

export interface FormInputArgs {
  tabId: number;
  /** A ref from read_page naming a select, checkbox, radio, date, time or range input. */
  ref: string;
  /** Checkbox and radio: a boolean. Select: an option's value or text, an array for a multi-select. Others: the value string. */
  value: string | number | boolean | string[];
}

export interface FileUploadArgs {
  tabId: number;
  /** A ref from read_page naming an upload button or box. */
  ref: string;
}

export interface JavascriptToolArgs {
  action: "javascript_exec";
  tabId: number;
  /** The JavaScript code to run. */
  text: string;
}

export interface HandleDialogArgs {
  tabId: number;
  /** true presses OK (Leave on a leave-page dialog), false presses Cancel (Stay). */
  accept: boolean;
  /** prompt only: the text the page receives when accept is true. Defaults to the text it filled in. */
  promptText?: string;
}

export interface ReadConsoleMessagesArgs {
  tabId: number;
  /** Only errors: console.error and console.assert, uncaught errors, and Chrome's errors. */
  onlyErrors?: boolean;
  /** Only messages containing this text, capitals ignored. Plain text, not a regular expression. */
  pattern?: string;
  /** The newest N messages, 1 to 1,000 (the relay rejects other values). Defaults to 100. */
  limit?: number;
}

export interface ReadNetworkRequestsArgs {
  tabId: number;
  /** Only requests whose URL contains this text, capitals ignored. Plain text. */
  urlPattern?: string;
  /** Only requests that failed or got a status of 400 or more. */
  onlyFailed?: boolean;
  /** Also successful images, fonts, style sheets, scripts and media, hidden by default. */
  all?: boolean;
  /** The newest N requests, 1 to 500 (the relay rejects other values). Defaults to 50. */
  limit?: number;
  /** A request's number from the list: that request in full, instead of the list. */
  requestId?: number;
  /** With requestId: the reply character to start from, the nextOffset of the previous call. */
  offset?: number;
}

export interface CheckDownloadsArgs {
  /** Wait up to 45 s for the downloads to end. */
  wait?: boolean;
}

export interface SavePageAsPdfArgs {
  tabId: number;
}

/**
 * An image file carried as text, since JSON, the WebSocket and MCP results carry only text.
 * In a result's `image` field, the relay sends it to the model as an image part instead of JSON text.
 */
export interface ToolImage {
  data: string;
  mimeType: string;
}
