import { LEVELS } from "../protocol.js";
import { VirtualList } from "./virtualList.js";

function zeroCounts() {
  const c = { NONE: 0 };
  for (const l of LEVELS) c[l] = 0;
  return c;
}

function statsLine(total, counts) {
  return (
    `${total.toLocaleString()} 行 · ` +
    `V:${counts.V} D:${counts.D} I:${counts.I} W:${counts.W} E:${counts.E} F:${counts.F}`
  );
}

// While held (user clicked a row to read), eviction is deferred so the rows
// under the viewport keep their indices and the scrollbar stays put. The
// buffer may temporarily overshoot `cap` by up to this many rows; beyond that
// the oldest rows are dropped anyway (memory stays bounded) and the eviction
// anchoring in VirtualList compensates the scroll position.
const HOLD_HEADROOM = 200000;

/**
 * Owns both virtual lists and the filtered-index projection over the store.
 *
 * The all pane views the store directly; the filtered pane views an index array
 * of matching store positions. On each incoming batch we test only the *new*
 * entries once (amortized O(1) per line) and maintain the index + filtered
 * counts incrementally; a full rescan happens only when the filter changes.
 * Cross-pane linking maps a clicked filtered row's `num` back to the all pane
 * via the store's O(1) `num → index`.
 */
export class Panes {
  constructor({ store, filter, dom, onRowDetail = null }) {
    this.store = store;
    this.filter = filter;
    this.dom = dom;
    this.onRowDetail = onRowDetail;

    /** @type {number[]} store indices that match the current filter */
    this.filteredIndex = [];
    this.filteredCounts = zeroCounts();
    // Cumulative count of filtered rows dropped from the FRONT of the index by
    // ring-buffer eviction. Anchors the filtered pane's scroll stabilization,
    // mirroring `store.firstNum` for the all pane.
    this.filteredDropped = 0;
    // Held mode: the user clicked a row to read. New entries keep flowing into
    // the store and rendering below, but eviction is deferred (see
    // HOLD_HEADROOM) so the clicked row keeps its index and the scrollbar
    // stays exactly where it was. Resuming auto-scroll evicts back to cap.
    this.held = false;

    this.allList = new VirtualList(dom.allList, {
      filter,
      emptyEl: dom.allEmpty,
      // Clicking any row holds both panes so the user can read while capture
      // keeps appending below.
      onRowClick: () => this._holdBothPanes(),
      onRowDblClick: (row) => this._showDetail(row),
    });
    this.filteredList = new VirtualList(dom.filteredList, {
      filter,
      emptyEl: dom.filteredEmpty,
      onRowClick: (row) => this._linkToAll(row),
      onRowDblClick: (row) => this._showDetail(row),
    });

    this.allList.setView({
      length: 0,
      getEntry: (i) => this.store.at(i),
      firstIndex: () => this.store.firstNum,
    });
    this.filteredList.setView({
      length: 0,
      getEntry: (r) => this.store.at(this.filteredIndex[r]),
      firstIndex: () => this.filteredDropped,
    });
    this._syncViews();
  }

  _syncViews() {
    // View length is read live from the store / index on each refresh.
    this.allList.view.length = this.store.size;
    this.filteredList.view.length = this.filteredIndex.length;
  }

  setAutoScroll(v) {
    this.allList.setAutoScroll(v);
    this.filteredList.setAutoScroll(v);
    if (v) this._resumeLive();
  }

  /** Append a batch of parsed entries from the live stream. */
  onEntries(entries) {
    const fc = this.filteredCounts;
    for (const e of entries) {
      this.store.push(e);
      if (this.filter.matches(e)) {
        this.filteredIndex.push(this.store.size - 1);
        fc[e.level] = (fc[e.level] || 0) + 1;
      }
    }
    // Held: defer eviction (bounded by HOLD_HEADROOM) so held viewports and
    // scrollbars stay absolutely still while new rows append below.
    const limit = this.held ? this.store.cap + HOLD_HEADROOM : this.store.cap;
    const evicted = this.store.evictTo(limit);
    if (evicted.length) this._absorbEviction(evicted);
    this._syncViews();
    this._refresh();
  }

  /** After the store drops `evicted` from the front, shift the filtered index. */
  _absorbEviction(evicted) {
    const k = evicted.length;
    const fc = this.filteredCounts;
    const before = this.filteredIndex.length;
    let w = 0;
    for (let r = 0; r < this.filteredIndex.length; r++) {
      const idx = this.filteredIndex[r];
      if (idx < k) {
        const e = evicted[idx];
        fc[e.level] = (fc[e.level] || 0) - 1;
      } else {
        this.filteredIndex[w++] = idx - k;
      }
    }
    this.filteredIndex.length = w;
    // `before - w` matching rows fell off the front; advance the anchor so the
    // filtered pane's scroll stabilization can track the shift.
    this.filteredDropped += before - w;
  }

  /** Replace all entries (file open / sample). Rebuilds the filtered index. */
  replaceAll(list) {
    this.held = false;
    this.store.replaceAll(list);
    this.rebuildFiltered();
    this._syncViews();
    this.allList.refresh(false);
    this.filteredList.refresh(false);
    this.allList.scrollToTop();
    this.filteredList.scrollToTop();
    this._updateStats();
  }

  clear() {
    this.held = false;
    this.store.clear();
    this.filteredIndex = [];
    this.filteredCounts = zeroCounts();
    this.filteredDropped = 0;
    this._syncViews();
    this.allList.refresh(false);
    this.filteredList.refresh(false);
    this._updateStats();
  }

  /** Change the ring-buffer capacity, evicting immediately if it shrank. */
  setCap(cap) {
    this.store.cap = cap;
    const evicted = this.store.evictToCap();
    if (evicted.length) this._absorbEviction(evicted);
    this._syncViews();
    this._refresh();
  }

  /** Full rescan of the store to rebuild the filtered projection. */
  rebuildFiltered() {
    this.filter.compile();
    this.filteredIndex = [];
    this.filteredCounts = zeroCounts();
    this.filteredDropped = 0;
    const n = this.store.size;
    for (let i = 0; i < n; i++) {
      const e = this.store.at(i);
      if (this.filter.matches(e)) {
        this.filteredIndex.push(i);
        this.filteredCounts[e.level] = (this.filteredCounts[e.level] || 0) + 1;
      }
    }
    // Rebind view getter (index array reference changed).
    this.filteredList.view.getEntry = (r) => this.store.at(this.filteredIndex[r]);
  }

  /** Recompute the filtered pane after a filter change (both panes re-highlight). */
  applyFilterChange() {
    this.rebuildFiltered();
    this._syncViews();
    this.filteredList.refresh(false);
    this.filteredList.scrollToTop();
    this.allList.refresh(false); // re-highlight visible rows
    this._updateStats();
  }

  _refresh() {
    this.allList.refresh(false);
    this.filteredList.refresh(false);
    this._updateStats();
  }

  _updateStats() {
    const total = this.store.size;
    this.dom.allStats.textContent = total === 0 ? "—" : statsLine(total, this.store.levelCounts);
    const fcount = this.filteredIndex.length;
    if (fcount === 0) {
      this.dom.filteredStats.textContent = total > 0 ? "无匹配" : "—";
    } else {
      this.dom.filteredStats.textContent = statsLine(fcount, this.filteredCounts);
    }
  }

  /**
   * Hold both panes: auto-follow stops and eviction is deferred, so the
   * scrollbar and the rows under the viewport stay exactly where they are.
   * Capture keeps running — new rows keep appending below (scroll height
   * grows). Triggered by clicking any row in either pane.
   */
  _holdBothPanes() {
    this.held = true;
    this.allList.stopAutoScroll();
    this.filteredList.stopAutoScroll();
    if (this.dom.autoScroll) this.dom.autoScroll.checked = false;
  }

  /** Leave held mode: evict the overshoot back to cap and resume following. */
  _resumeLive() {
    if (!this.held) return;
    this.held = false;
    const evicted = this.store.evictToCap();
    if (evicted.length) this._absorbEviction(evicted);
    this._syncViews();
    this._refresh();
  }

  /** Look up the store entry for a rendered row (either pane). */
  _entryForRow(row) {
    const num = parseInt(row.dataset.num, 10);
    if (isNaN(num)) return null;
    const idx = this.store.indexOfNum(num);
    return idx < 0 ? null : this.store.at(idx);
  }

  _showDetail(row) {
    if (!this.onRowDetail) return;
    const entry = this._entryForRow(row);
    if (entry) this.onRowDetail(entry);
  }

  _linkToAll(row) {
    // Any click holds both panes — even on rows that can't be linked
    // (continuation lines, entries already evicted from the ring buffer).
    this._holdBothPanes();
    if (row.classList.contains("none")) return;
    const num = parseInt(row.dataset.num, 10);
    if (isNaN(num)) return;
    const idx = this.store.indexOfNum(num);
    if (idx < 0) return; // evicted from the ring buffer — safe no-op
    this.allList.scrollToRow(idx);
    this.allList.flashRow(num);
  }
}
