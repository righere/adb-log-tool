import { LEVELS } from "../protocol.js";

/** Zeroed per-level counter map (including the NONE bucket). */
function zeroCounts() {
  const c = { NONE: 0 };
  for (const l of LEVELS) c[l] = 0;
  return c;
}

/**
 * Ring-buffer store of parsed entries.
 *
 * Entries are appended in `num` order; when the buffer exceeds `cap` the oldest
 * are dropped in one batch (amortized O(1) per line). `firstNum` tracks the
 * `num` of `entries[0]`, giving an O(1) `num → index` map for cross-pane
 * linking. All-pane per-level counts are maintained incrementally so the stats
 * line never rescans the buffer.
 */
export class LogStore {
  constructor(cap = 20000) {
    this.cap = cap;
    /** @type {LogEntry[]} */
    this.entries = [];
    this.firstNum = 0;
    this.levelCounts = zeroCounts();
  }

  get size() {
    return this.entries.length;
  }

  at(i) {
    return this.entries[i];
  }

  /** Map a global `num` to a current buffer index, or -1 if evicted/unknown. */
  indexOfNum(num) {
    const i = num - this.firstNum;
    return i >= 0 && i < this.entries.length ? i : -1;
  }

  clear() {
    this.entries = [];
    this.firstNum = 0;
    this.levelCounts = zeroCounts();
  }

  /** Replace all contents (file open / sample load). Resets counts. */
  replaceAll(list) {
    this.entries = list.slice();
    this.firstNum = list.length ? list[0].num : 0;
    this.levelCounts = zeroCounts();
    for (const e of this.entries) this.levelCounts[e.level] = (this.levelCounts[e.level] || 0) + 1;
  }

  /** Append one entry (no eviction). Call `evictToCap` after a batch. */
  push(entry) {
    if (this.entries.length === 0) this.firstNum = entry.num;
    this.entries.push(entry);
    this.levelCounts[entry.level] = (this.levelCounts[entry.level] || 0) + 1;
  }

  /**
   * Drop oldest entries so the buffer fits `cap`. Runs once per batch.
   * @returns {LogEntry[]} the evicted entries (in order), for downstream
   *   filtered-index bookkeeping. Empty when nothing was evicted.
   */
  evictToCap() {
    return this.evictTo(this.cap);
  }

  /**
   * Drop oldest entries so the buffer fits `limit` (>= cap while the panes are
   * held: eviction is deferred so held viewports stay still, but memory stays
   * bounded).
   */
  evictTo(limit) {
    const over = this.entries.length - limit;
    if (over <= 0) return [];
    const evicted = this.entries.splice(0, over);
    for (const e of evicted) this.levelCounts[e.level] = (this.levelCounts[e.level] || 0) - 1;
    this.firstNum += over;
    return evicted;
  }
}
