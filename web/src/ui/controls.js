import { LEVELS } from "../protocol.js";
import { debounce, esc, saveAs, timestamp } from "../util.js";
import { parseText } from "../parse/parser.js";

const LS_SPLIT = "lognote-split-ratio";
const LS_FILTERS = "lognote-saved-filters";
const LS_THEME = "lognote-theme";
const LS_MAX_ROWS = "lognote-max-rows";
const LS_LAYOUT = "lognote-layout";
const LS_COLS = "lognote-cols";

/**
 * Wires all non-live UI: search/level/tag/pid filters, the save-filter modal,
 * saved-filter history, theme cycling, the draggable splitter, magnetic
 * buttons, scroll-to-top/bottom, the max-rows cap, file open / drag-drop, and
 * the particle toggle. Filter edits recompute the filtered pane incrementally
 * via `panes.applyFilterChange()`.
 */
export function initControls(app) {
  const { dom, filter, panes, particles } = app;

  // -- search / mode / case -------------------------------------------------
  dom.search.addEventListener(
    "input",
    debounce((e) => {
      filter.query = e.target.value.trim();
      panes.applyFilterChange();
    }, 90)
  );
  dom.tagFilter.addEventListener(
    "input",
    debounce((e) => {
      filter.tagFilter = e.target.value.trim();
      panes.applyFilterChange();
    }, 90)
  );
  dom.pidFilter.addEventListener(
    "input",
    debounce((e) => {
      filter.pidFilter = e.target.value.trim();
      panes.applyFilterChange();
    }, 90)
  );

  dom.modePlain.addEventListener("click", () => {
    filter.mode = "plain";
    dom.modePlain.classList.add("active");
    dom.modeRegex.classList.remove("active");
    dom.search.placeholder = "搜索关键字（空格分隔=AND）…";
    panes.applyFilterChange();
  });
  dom.modeRegex.addEventListener("click", () => {
    filter.mode = "regex";
    dom.modeRegex.classList.add("active");
    dom.modePlain.classList.remove("active");
    dom.search.placeholder = "正则表达式匹配…";
    panes.applyFilterChange();
  });
  dom.caseToggle.addEventListener("click", () => {
    filter.caseSensitive = !filter.caseSensitive;
    dom.caseToggle.classList.toggle("active", filter.caseSensitive);
    panes.applyFilterChange();
  });

  // -- level chips ----------------------------------------------------------
  function syncLevelChips() {
    dom.levels.querySelectorAll(".chip").forEach((c) => {
      const l = c.dataset.level;
      c.classList.toggle(
        "active",
        l === "ALL" ? filter.activeLevels.size === LEVELS.length : filter.activeLevels.has(l)
      );
    });
  }
  dom.levels.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    const lvl = b.dataset.level;
    if (lvl === "ALL") {
      filter.activeLevels = new Set(LEVELS);
    } else {
      if (filter.activeLevels.size === LEVELS.length) filter.activeLevels = new Set();
      if (filter.activeLevels.has(lvl)) filter.activeLevels.delete(lvl);
      else filter.activeLevels.add(lvl);
      if (filter.activeLevels.size === 0) filter.activeLevels = new Set(LEVELS);
    }
    syncLevelChips();
    panes.applyFilterChange();
  });

  // -- filter color ---------------------------------------------------------
  function applyFilterColor(color) {
    filter.color = color;
    if (dom.filteredPane) dom.filteredPane.style.setProperty("--filter-color", color);
  }

  // -- filter state (de)serialization --------------------------------------
  function getFilterState() {
    return {
      query: filter.query,
      searchMode: filter.mode,
      caseSensitive: filter.caseSensitive,
      tagFilter: filter.tagFilter,
      pidFilter: filter.pidFilter,
      activeLevels: [...filter.activeLevels],
      selectedPid: app.live.selectedPid,
      selectedProcessName: app.live.selectedProcessName,
      color: filter.color,
    };
  }
  function applyFilterState(s) {
    filter.query = s.query || "";
    filter.mode = s.searchMode || "plain";
    filter.caseSensitive = s.caseSensitive || false;
    filter.tagFilter = s.tagFilter || "";
    filter.pidFilter = s.pidFilter || "";
    filter.activeLevels = new Set(s.activeLevels || LEVELS);
    filter.selectedPid = s.selectedPid || "";

    app.live.selectedPid = s.selectedPid || "";
    app.live.selectedProcessName = s.selectedProcessName || "";

    // Reflect into the UI.
    dom.search.value = filter.query;
    dom.tagFilter.value = filter.tagFilter;
    dom.pidFilter.value = filter.pidFilter;
    dom.modePlain.classList.toggle("active", filter.mode === "plain");
    dom.modeRegex.classList.toggle("active", filter.mode === "regex");
    dom.caseToggle.classList.toggle("active", filter.caseSensitive);
    syncLevelChips();
    app.live.reflectSelectedProcess();

    applyFilterColor(s.color || "#a78bff");
    panes.applyFilterChange();
  }

  // -- saved-filter storage -------------------------------------------------
  function loadSavedFilters() {
    try {
      return JSON.parse(localStorage.getItem(LS_FILTERS)) || [];
    } catch (_) {
      return [];
    }
  }
  function storeSavedFilters(list) {
    try {
      localStorage.setItem(LS_FILTERS, JSON.stringify(list));
    } catch (_) {}
  }
  function saveCurrentFilter(name, color) {
    const list = loadSavedFilters();
    const entry = { name, ...getFilterState(), color: color || filter.color, savedAt: Date.now() };
    const idx = list.findIndex((f) => f.name === name);
    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    if (list.length > 50) list.length = 50;
    storeSavedFilters(list);
  }

  // -- save-filter modal ----------------------------------------------------
  let selectedSaveColor = "#a78bff";
  dom.saveFilterBtn.addEventListener("click", () => {
    dom.saveFilterName.value = "";
    selectedSaveColor = filter.color;
    dom.colorSwatches.querySelectorAll(".color-swatch").forEach((s) => {
      s.classList.toggle("active", s.dataset.color === selectedSaveColor);
    });
    dom.saveModal.hidden = false;
    dom.saveFilterName.focus();
  });
  dom.colorSwatches.addEventListener("click", (e) => {
    const sw = e.target.closest(".color-swatch");
    if (!sw) return;
    selectedSaveColor = sw.dataset.color;
    dom.colorSwatches.querySelectorAll(".color-swatch").forEach((s) => s.classList.remove("active"));
    sw.classList.add("active");
  });
  dom.saveModalCancel.addEventListener("click", () => {
    dom.saveModal.hidden = true;
  });
  dom.saveModal.addEventListener("click", (e) => {
    if (e.target === dom.saveModal) dom.saveModal.hidden = true;
  });
  dom.saveModalConfirm.addEventListener("click", () => {
    const name = dom.saveFilterName.value.trim();
    if (!name) return;
    saveCurrentFilter(name, selectedSaveColor);
    applyFilterColor(selectedSaveColor);
    dom.saveModal.hidden = true;
  });
  dom.saveFilterName.addEventListener("keydown", (e) => {
    if (e.key === "Enter") dom.saveModalConfirm.click();
    if (e.key === "Escape") dom.saveModalCancel.click();
  });

  // -- history dropdown -----------------------------------------------------
  function buildHistoryDrop() {
    const list = loadSavedFilters();
    if (list.length === 0) {
      dom.historyDrop.innerHTML = `<div class="history-empty">暂无保存的过滤条件</div>`;
    } else {
      dom.historyDrop.innerHTML = list
        .map(
          (f, i) => `
        <div class="history-item" data-idx="${i}">
          <span class="history-item-dot" style="background:${f.color || "#a78bff"}"></span>
          <span class="history-item-name" title="${esc(f.name)}">${esc(f.name)}</span>
          <span class="history-item-preview">${esc(f.query || "(无关键字)")}</span>
          <button class="history-item-del" data-del="${i}" title="删除">×</button>
        </div>`
        )
        .join("");
    }
    dom.historyDrop.hidden = false;
  }
  dom.historyBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    buildHistoryDrop();
  });
  document.addEventListener("click", () => {
    dom.historyDrop.hidden = true;
  });
  dom.historyDrop.addEventListener("click", (e) => {
    e.stopPropagation();
    const del = e.target.closest("[data-del]");
    if (del) {
      const idx = parseInt(del.dataset.del, 10);
      const list = loadSavedFilters();
      list.splice(idx, 1);
      storeSavedFilters(list);
      buildHistoryDrop();
      return;
    }
    const item = e.target.closest(".history-item");
    if (item) {
      const idx = parseInt(item.dataset.idx, 10);
      const list = loadSavedFilters();
      if (list[idx]) {
        applyFilterState(list[idx]);
        dom.historyDrop.hidden = true;
      }
    }
  });

  // -- export ---------------------------------------------------------------
  dom.saveAllBtn.addEventListener("click", () => {
    const entries = app.store.entries;
    if (!entries.length) return;
    saveAs(`lognote-all-${timestamp()}.log`, entries.map((e) => e.raw).join("\n") + "\n");
  });
  dom.saveFilteredBtn.addEventListener("click", () => {
    const { filteredIndex } = panes;
    if (!filteredIndex.length) return;
    const text = filteredIndex.map((i) => app.store.at(i).raw).join("\n");
    if (text) saveAs(`lognote-filtered-${timestamp()}.log`, text + "\n");
  });

  // -- file open / drag-drop ------------------------------------------------
  function loadFileText(text) {
    panes.replaceAll(parseText(text));
  }
  dom.openBtn.addEventListener("click", () => dom.fileInput.click());
  dom.fileInput.addEventListener("change", (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => loadFileText(r.result);
    r.readAsText(f);
  });
  ["dragover", "drop"].forEach((ev) =>
    dom.dualPane.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (ev === "drop" && e.dataTransfer.files[0]) {
        const r = new FileReader();
        r.onload = () => loadFileText(r.result);
        r.readAsText(e.dataTransfer.files[0]);
      }
    })
  );

  // -- auto-scroll + scroll buttons ----------------------------------------
  dom.autoScroll.addEventListener("change", () => {
    panes.setAutoScroll(dom.autoScroll.checked);
    if (dom.autoScroll.checked) {
      panes.allList.scrollToBottom();
      panes.filteredList.scrollToBottom();
    }
  });
  dom.allScrollTop.addEventListener("click", () => {
    dom.autoScroll.checked = false;
    panes.setAutoScroll(false);
    panes.allList.scrollToTop();
  });
  dom.allScrollBottom.addEventListener("click", () => {
    dom.autoScroll.checked = true;
    panes.setAutoScroll(true);
    panes.allList.scrollToBottom();
  });
  dom.filteredScrollTop.addEventListener("click", () => panes.filteredList.scrollToTop());
  dom.filteredScrollBottom.addEventListener("click", () => {
    dom.autoScroll.checked = true;
    panes.setAutoScroll(true);
    panes.filteredList.scrollToBottom();
  });

  // -- max rows (ring-buffer cap) ------------------------------------------
  function applyMaxRows(v) {
    if (isNaN(v) || v < 100) v = 100;
    if (v > 200000) v = 200000;
    dom.maxRowsInput.value = v;
    panes.setCap(v);
    try {
      localStorage.setItem(LS_MAX_ROWS, String(v));
    } catch (_) {}
  }
  dom.maxRowsInput.addEventListener("change", () => applyMaxRows(parseInt(dom.maxRowsInput.value, 10)));
  try {
    const saved = parseInt(localStorage.getItem(LS_MAX_ROWS), 10);
    if (saved >= 100 && saved <= 200000) {
      dom.maxRowsInput.value = saved;
      panes.setCap(saved);
    } else {
      panes.setCap(parseInt(dom.maxRowsInput.value, 10) || 20000);
    }
  } catch (_) {}

  // -- theme ----------------------------------------------------------------
  const order = ["system", "light", "dark"];
  const icon = { system: "🌗", light: "☀️", dark: "🌙" };
  function applyTheme(t) {
    if (t === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
    dom.themeBtn.textContent = icon[t];
    try {
      localStorage.setItem(LS_THEME, t);
    } catch (_) {}
  }
  let theme = "system";
  try {
    theme = localStorage.getItem(LS_THEME) || "system";
  } catch (_) {}
  applyTheme(theme);
  dom.themeBtn.addEventListener("click", () => {
    theme = order[(order.indexOf(theme) + 1) % order.length];
    applyTheme(theme);
  });

  // -- particle toggle ------------------------------------------------------
  if (dom.particlesBtn) {
    const reflectParticles = () => {
      dom.particlesBtn.classList.toggle("active", particles.isEnabled());
      dom.particlesBtn.title = particles.isEnabled() ? "关闭粒子背景" : "开启粒子背景";
    };
    reflectParticles();
    dom.particlesBtn.addEventListener("click", () => {
      particles.setEnabled(!particles.isEnabled());
      reflectParticles();
    });
  }

  // -- draggable splitter + layout toggle -----------------------------------
  let splitRatio = 0.5;
  let layoutVertical = false; // false = 左右并列，true = 上下堆叠
  try {
    const saved = parseFloat(localStorage.getItem(LS_SPLIT));
    if (saved >= 0.2 && saved <= 0.8) splitRatio = saved;
    layoutVertical = localStorage.getItem(LS_LAYOUT) === "vertical";
  } catch (_) {}
  function applyLayout() {
    const pct = splitRatio * 100;
    dom.dualPane.classList.toggle("vertical", layoutVertical);
    if (layoutVertical) {
      dom.dualPane.style.gridTemplateColumns = "1fr";
      dom.dualPane.style.gridTemplateRows = `${pct}% 6px 1fr`;
    } else {
      dom.dualPane.style.gridTemplateRows = "";
      dom.dualPane.style.gridTemplateColumns = `${pct}% 6px 1fr`;
    }
    if (dom.layoutBtn) {
      dom.layoutBtn.textContent = layoutVertical ? "⬓ 布局" : "⬒ 布局";
      dom.layoutBtn.title = layoutVertical ? "切换为左右并列布局" : "切换为上下堆叠布局";
    }
  }
  applyLayout();
  if (dom.layoutBtn) {
    dom.layoutBtn.addEventListener("click", () => {
      layoutVertical = !layoutVertical;
      applyLayout();
      try {
        localStorage.setItem(LS_LAYOUT, layoutVertical ? "vertical" : "horizontal");
      } catch (_) {}
    });
  }
  // -- 自定义显示列（PID/TID，作用于两个窗格，持久化）------------------------
  const colState = { pid: false, tid: false };
  try {
    const saved = JSON.parse(localStorage.getItem(LS_COLS) || "{}");
    colState.pid = !!saved.pid;
    colState.tid = !!saved.tid;
  } catch (_) {}
  function applyCols() {
    document.body.classList.toggle("show-pid", colState.pid);
    document.body.classList.toggle("show-tid", colState.tid);
    if (dom.colPidBtn) dom.colPidBtn.classList.toggle("active", colState.pid);
    if (dom.colTidBtn) dom.colTidBtn.classList.toggle("active", colState.tid);
  }
  function toggleCol(key) {
    colState[key] = !colState[key];
    applyCols();
    try {
      localStorage.setItem(LS_COLS, JSON.stringify(colState));
    } catch (_) {}
  }
  applyCols();
  if (dom.colPidBtn) dom.colPidBtn.addEventListener("click", () => toggleCol("pid"));
  if (dom.colTidBtn) dom.colTidBtn.addEventListener("click", () => toggleCol("tid"));

  dom.splitter.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dom.splitter.classList.add("active");
    document.body.style.userSelect = "none";
    document.body.style.cursor = layoutVertical ? "row-resize" : "col-resize";
    const startX = e.clientX;
    const startY = e.clientY;
    const containerW = dom.dualPane.offsetWidth;
    const containerH = dom.dualPane.offsetHeight;
    const startRatio = splitRatio;
    function onMove(ev) {
      const dx = layoutVertical ? ev.clientY - startY : ev.clientX - startX;
      const container = layoutVertical ? containerH : containerW;
      splitRatio = Math.max(0.2, Math.min(0.8, startRatio + dx / container));
      applyLayout();
    }
    function onUp() {
      dom.splitter.classList.remove("active");
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      try {
        localStorage.setItem(LS_SPLIT, String(splitRatio));
      } catch (_) {}
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });

  // -- magnetic buttons -----------------------------------------------------
  document.querySelectorAll(".magnetic").forEach((btn) => {
    btn.addEventListener("mousemove", (e) => {
      const r = btn.getBoundingClientRect();
      btn.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.25}px, ${
        (e.clientY - r.top - r.height / 2) * 0.35
      }px)`;
    });
    btn.addEventListener("mouseleave", () => (btn.style.transform = ""));
  });

  // -- log detail dialog（双击日志行触发，见 panes.onRowDetail） -------------
  function showRowDetail(entry) {
    const meta = [];
    if (entry.time) meta.push(`<span>时间 <b>${esc(entry.time)}</b></span>`);
    if (!entry.none && entry.level) meta.push(`<span>级别 <b>${esc(entry.level)}</b></span>`);
    if (entry.pid) meta.push(`<span>PID <b>${esc(entry.pid)}</b></span>`);
    if (entry.tid) meta.push(`<span>TID <b>${esc(entry.tid)}</b></span>`);
    if (entry.tag) meta.push(`<span>标签 <b>${esc(entry.tag)}</b></span>`);
    meta.push(`<span>行号 <b>${entry.num}</b></span>`);
    dom.detailMeta.innerHTML = meta.join("");
    dom.detailRaw.textContent = entry.raw || entry.msg || "";
    dom.detailModal.hidden = false;
  }
  app.showRowDetail = showRowDetail;

  function closeDetail() {
    dom.detailModal.hidden = true;
  }
  dom.detailOk.addEventListener("click", closeDetail);
  dom.detailClose.addEventListener("click", closeDetail);
  dom.detailModal.addEventListener("click", (e) => {
    if (e.target === dom.detailModal) closeDetail();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !dom.detailModal.hidden) closeDetail();
  });
  dom.detailCopy.addEventListener("click", () => {
    const text = dom.detailRaw.textContent || "";
    navigator.clipboard
      .writeText(text)
      .then(() => {
        dom.detailCopy.textContent = "✅ 已复制";
        setTimeout(() => (dom.detailCopy.textContent = "📋 复制"), 1200);
      })
      .catch(() => {
        dom.detailCopy.textContent = "❌ 复制失败";
        setTimeout(() => (dom.detailCopy.textContent = "📋 复制"), 1200);
      });
  });

  // Initial chip state.
  syncLevelChips();
}
