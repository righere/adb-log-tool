/* Shared small helpers used across modules. */

/** HTML-escape for safe innerHTML insertion. */
export const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/** Trailing-edge debounce. */
export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

/** `YYYYMMDD-HHMMSS` timestamp for download filenames. */
export function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Trigger a client-side download of `text`. */
export function saveAs(filename, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** True when `el` is scrolled within `slack` px of the bottom. */
export function nearBottom(el, slack = 120) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < slack;
}

export const $ = (s, root = document) => root.querySelector(s);
