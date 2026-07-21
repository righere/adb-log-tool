/* Protocol constants + type docs. Mirrors `crates/lognote-core/src/protocol.rs`
   (the single source of truth). Server → frontend messages use a `t`
   discriminator; the frontend switches on `m.t` in `main.js`. */

export const LEVELS = ["V", "D", "I", "W", "E", "F"];

export const LEVEL_COLOR = {
  V: "#9aa7b5",
  D: "#5b9bff",
  I: "#39c06b",
  W: "#f5b942",
  E: "#ff5d5d",
  F: "#ff2e63",
  NONE: "#8b94a3",
};

export const KEYWORD_COLORS = [
  "#ff5d5d", "#f5b942", "#39c06b", "#5b9bff",
  "#a78bff", "#ff6b9d", "#00d4ff", "#ff9d5d",
];

/**
 * @typedef {Object} LogEntry
 * @property {number} num   monotonically increasing line number
 * @property {string} level V|D|I|W|E|F, or "NONE" for unparsed lines
 * @property {string} time  "MM-DD HH:MM:SS.mmm"
 * @property {string} pid
 * @property {string} tid
 * @property {string} tag
 * @property {string} msg
 * @property {string} raw   original line
 * @property {boolean} none true when the line did not match threadtime
 */

/** Server → frontend message discriminators (`ServerMessage` in core). */
export const SERVER_MSG = {
  ENTRIES: "entries",
  STATUS: "status",
  DEVICES: "devices",
  PROCESSES: "processes",
  SAVE_STATUS: "save_status",
};

/** Frontend → server control actions (`ClientMessage` in core). */
export const CLIENT_MSG = {
  START: "start",
  STOP: "stop",
  PAUSE: "pause",
  RESUME: "resume",
  SET_PID: "set_pid",
  SET_DEVICE: "set_device",
  LIST_DEVICES: "list_devices",
  LIST_PROCESSES: "list_processes",
  AUTO_SAVE: "auto_save",
};
