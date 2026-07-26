import { LEVEL_COLOR } from "../protocol.js";

/**
 * Build (or update, when `row` is supplied) a single `.log-row` element for
 * `entry`. Rows are recycled by the virtual list, so this fills a pooled node
 * in place instead of always allocating. `filter.highlight` colors search hits;
 * with no active query we use `textContent` to skip innerHTML parsing.
 *
 * @param {LogEntry} entry
 * @param {import("../filter/engine.js").FilterEngine} filter
 * @param {HTMLElement} [row] node to reuse
 */
export function renderRow(entry, filter, row) {
  if (!row) {
    row = document.createElement("div");
    const t = document.createElement("span");
    t.className = "c-time";
    const l = document.createElement("span");
    l.className = "c-level";
    const badge = document.createElement("span");
    badge.className = "badge";
    l.appendChild(badge);
    const pid = document.createElement("span");
    pid.className = "c-pid";
    const tid = document.createElement("span");
    tid.className = "c-tid";
    const tag = document.createElement("span");
    tag.className = "c-tag";
    const msg = document.createElement("span");
    msg.className = "c-msg";
    row.append(t, l, pid, tid, tag, msg);
    row._cells = { t, l, badge, pid, tid, msg, tag };
  }
  const { t, badge, pid, tid, msg, tag } = row._cells;

  row.className = "log-row" + (entry.none ? " none" : "");
  row.dataset.num = entry.num;

  t.textContent = entry.time || "";

  if (entry.none) {
    badge.style.display = "none";
    badge.textContent = "";
  } else {
    badge.style.display = "";
    badge.style.setProperty("--c", LEVEL_COLOR[entry.level] || LEVEL_COLOR.NONE);
    badge.textContent = entry.level;
  }

  tag.textContent = entry.tag || "";
  pid.textContent = entry.pid || "";
  tid.textContent = entry.tid || "";

  msg.className = "c-msg" + (entry.none ? " muted" : "");
  if (filter.query) msg.innerHTML = filter.highlight(entry.msg);
  else msg.textContent = entry.msg;

  return row;
}
