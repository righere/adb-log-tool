/* The frontend's only parser. Wraps the Rust `lognote-wasm` build of
   `lognote_core::parse` and is used exclusively for locally opened files —
   the live stream already arrives parsed from the backend. A tiny JS fallback
   covers the case where the WASM module fails to load. */

const RE_THREADTIME =
  /^(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d+)\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+(\S+)\s*:\s?(.*)$/;

let wasmParseBatch = null;
let ready = false;

/** Load the WASM parser. Returns `{ ok }`; on failure the JS fallback is used. */
export async function initParser() {
  try {
    const mod = await import("../../wasm/lognote_wasm.js");
    await mod.default();
    wasmParseBatch = mod.parse_batch;
    ready = true;
    return { ok: true };
  } catch (e) {
    console.warn("WASM parser init failed, using JS fallback:", e);
    ready = false;
    return { ok: false };
  }
}

export function parserReady() {
  return ready;
}

/** JS fallback: parse one line into a `LogEntry` (or null for blanks). */
function parseLineJs(num, line) {
  if (!line || !line.trim()) return null;
  const m = RE_THREADTIME.exec(line);
  if (m) {
    return {
      num,
      level: m[5],
      time: m[1] + " " + m[2],
      pid: m[3],
      tid: m[4],
      tag: m[6],
      msg: m[7],
      raw: line,
      none: false,
    };
  }
  return { num, level: "NONE", time: "", pid: "", tid: "", tag: "", msg: line, raw: line, none: true };
}

/**
 * Parse a whole text blob into an array of `LogEntry` with sequential nums.
 * @param {string} text
 * @returns {LogEntry[]}
 */
export function parseText(text) {
  if (ready && wasmParseBatch) {
    try {
      const arr = wasmParseBatch(text);
      if (arr && arr.length) return arr;
    } catch (e) {
      console.warn("WASM parse_batch failed, falling back to JS:", e);
    }
  }
  const out = [];
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    const e = parseLineJs(n, line);
    if (e) {
      e.num = n++;
      out.push(e);
    }
  }
  return out;
}
