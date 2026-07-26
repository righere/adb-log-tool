import { renderRow } from "./row.js";
import { nearBottom } from "../util.js";

/**
 * Windowed virtual list. Renders only the rows visible in `container`
 * (plus a small overscan), backed by a `view` object that decouples the DOM
 * from the data model:
 *
 *   view = { length: number, getEntry(rowIndex): LogEntry }
 *
 * A spacer div holds the full scroll height; an absolutely-positioned rows
 * container is translated to the first visible row. Row elements are pooled and
 * refilled in place, so memory and per-frame work stay ~O(viewport) regardless
 * of how many entries exist. This replaces the old MAX_ROWS DOM-eviction hack
 * and the chunked re-render scheduler.
 */
export class VirtualList {
  constructor(container, { filter, emptyEl = null, overscan = 8, onRowClick = null, onRowDblClick = null } = {}) {
    this.container = container;
    this.filter = filter;
    this.emptyEl = emptyEl;
    this.overscan = overscan;
    this.view = { length: 0, getEntry: () => null };
    this.rowHeight = 0;
    this.stick = true; // follow the tail when new rows arrive
    this.autoScroll = true;
    this._raf = 0;
    this._pool = [];
    // Cumulative count of rows dropped from the FRONT of the view (ring-buffer
    // eviction), as of the last refresh. When more rows drop while the user is
    // parked mid-list, we shift scrollTop up by the evicted height so the rows
    // under the viewport stay anchored instead of scrolling out from under them.
    this._lastFirst = 0;
    // Cross-pane link highlight: the entry `num` to mark, driven by _render so
    // it survives row pooling/re-rendering, plus a timer that clears it. We key
    // off `num` (not a DOM node) because pooled elements are constantly reused.
    this._flashNum = null;
    this._flashTimer = 0;

    container.classList.add("virtual");
    const kept = emptyEl && emptyEl.parentNode === container ? [emptyEl] : [];
    container.replaceChildren(...kept);
    this.spacer = document.createElement("div");
    this.spacer.className = "vl-spacer";
    this.rowsEl = document.createElement("div");
    this.rowsEl.className = "vl-rows";
    container.append(this.spacer, this.rowsEl);
    if (emptyEl && emptyEl.parentNode !== container) container.append(emptyEl);

    container.addEventListener("scroll", () => {
      this.stick = nearBottom(container);
      this._scheduleRender();
    });
    window.addEventListener("resize", () => this._scheduleRender());

    if (onRowClick) {
      this.rowsEl.addEventListener("click", (ev) => {
        const row = ev.target.closest(".log-row");
        if (row) onRowClick(row);
      });
    }
    if (onRowDblClick) {
      this.rowsEl.addEventListener("dblclick", (ev) => {
        const row = ev.target.closest(".log-row");
        if (row) onRowDblClick(row);
      });
    }
  }

  setAutoScroll(v) {
    this.autoScroll = v;
  }

  /**
   * Stop following the tail and hold the current viewport. Used when the user
   * clicks a filtered row to link: capture keeps running in the background, but
   * this pane stays put until the user explicitly scrolls to bottom again.
   */
  stopAutoScroll() {
    this.autoScroll = false;
    this.stick = false;
  }

  /** Point the list at a new data view (e.g. after opening a file). */
  setView(view) {
    this.view = view;
    this.stick = true;
    this._syncFirst();
    this.refresh(true);
  }

  /**
   * Re-baseline the eviction anchor to the view's current front position. Call
   * after any absolute repositioning so the next refresh only compensates for
   * evictions that happen *after* this point.
   */
  _syncFirst() {
    this._lastFirst = this.view.firstIndex ? this.view.firstIndex() : 0;
  }

  _measure() {
    if (this.rowHeight || this.view.length === 0) return;
    const probe = renderRow(this.view.getEntry(0), this.filter);
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    this.rowsEl.appendChild(probe);
    this.rowHeight = probe.offsetHeight || 34;
    this.rowsEl.removeChild(probe);
  }

  /** Recompute total height after data changed; keep tail if sticking. */
  refresh(forceBottom = false) {
    const len = this.view.length;
    if (this.emptyEl) {
      const empty = len === 0;
      this.emptyEl.hidden = !empty;
      this.spacer.style.display = empty ? "none" : "";
      this.rowsEl.style.display = empty ? "none" : "";
      if (empty) {
        this.rowsEl.replaceChildren();
        return;
      }
    }
    this._measure();
    const h = len * this.rowHeight;
    const following = (this.stick && this.autoScroll) || forceBottom;
    this.spacer.style.height = h + "px";
    const first = this.view.firstIndex ? this.view.firstIndex() : 0;
    if (following) {
      this.container.scrollTop = this.container.scrollHeight;
    } else if (this.rowHeight && first > this._lastFirst) {
      // Rows were evicted from the top since the last refresh. While held this
      // normally doesn't happen (eviction is deferred); when it does (headroom
      // exhausted, filtered-pane eviction), shift scrollTop up by the evicted
      // height so the rows under the viewport stay anchored.
      const dropped = first - this._lastFirst;
      this.container.scrollTop = Math.max(0, this.container.scrollTop - dropped * this.rowHeight);
    }
    this._lastFirst = first;
    this._render();
  }

  _scheduleRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._render();
    });
  }

  _render() {
    const len = this.view.length;
    if (len === 0 || !this.rowHeight) {
      // Keep pooled nodes mounted (just hidden) rather than tearing them out —
      // see the in-place update note below.
      for (const el of this._pool) el.style.display = "none";
      return;
    }
    const scrollTop = this.container.scrollTop;
    const clientH = this.container.clientHeight;
    let start = Math.floor(scrollTop / this.rowHeight) - this.overscan;
    let end = Math.ceil((scrollTop + clientH) / this.rowHeight) + this.overscan;
    if (start < 0) start = 0;
    if (end > len) end = len;
    const count = Math.max(0, end - start);

    while (this._pool.length < count) {
      this._pool.push(renderRow(this.view.getEntry(start), this.filter));
    }

    this.rowsEl.style.transform = `translateY(${start * this.rowHeight}px)`;
    // Update pooled rows IN PLACE and keep them mounted in index order. We must
    // NOT rebuild the child list every frame: `replaceChildren` detaches and
    // re-appends every node, and during live capture that fires ~25×/s — any
    // node under the mouse loses and regains `:hover` on each pass, making the
    // hover (and any other) highlight strobe. Reusing the same mounted nodes and
    // only rewriting their content keeps the cursor's row stable.
    for (let i = 0; i < count; i++) {
      const entry = this.view.getEntry(start + i);
      const el = renderRow(entry, this.filter, this._pool[i]);
      // renderRow resets className each call, so add the link highlight here for
      // the matching row only — pooled reuse can never leave it on a stale row.
      if (this._flashNum != null && entry && entry.num === this._flashNum) {
        el.classList.add("linked-flash");
      }
      el.style.display = "";
      if (el.parentNode !== this.rowsEl) this.rowsEl.appendChild(el);
    }
    // Hide surplus pooled rows beyond the current window (kept mounted at tail).
    for (let i = count; i < this._pool.length; i++) {
      this._pool[i].style.display = "none";
    }
  }

  /** Center `rowIndex` in the viewport (used by cross-pane linking). */
  scrollToRow(rowIndex) {
    this._measure();
    if (!this.rowHeight) return;
    const target = rowIndex * this.rowHeight - this.container.clientHeight / 2 + this.rowHeight / 2;
    this.container.scrollTop = Math.max(0, target);
    this.stick = nearBottom(this.container);
    this._syncFirst();
    this._render();
  }

  /**
   * Briefly highlight the row with entry `num` (cross-pane link target). The
   * highlight is applied in `_render` by matching `num`, so it tracks the row
   * across pooling, eviction and scrolling, and never strobes from re-renders.
   */
  flashRow(num, ms = 1200) {
    this._flashNum = num;
    if (this._flashTimer) clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => {
      this._flashNum = null;
      this._flashTimer = 0;
      this._render();
    }, ms);
    this._render();
  }

  scrollToTop() {
    this.stick = false;
    this.container.scrollTop = 0;
    this._syncFirst();
    this._render();
  }

  scrollToBottom() {
    this.stick = true;
    this.container.scrollTop = this.container.scrollHeight;
    this._syncFirst();
    this._render();
  }
}
