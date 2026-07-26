/* =========================================================================
   LogNote · entry point (native ES module)

   Assembles the data model (LogStore), filter engine, dual virtual-list panes,
   the live data channel (Tauri events or WebSocket sidecar), and the static
   UI controls. The live stream arrives already parsed as `entries` batches from
   the Rust backend; local file open uses the WASM parser.
   ========================================================================= */
import { $ } from "./util.js";
import { LogStore } from "./state/store.js";
import { FilterEngine } from "./filter/engine.js";
import { Panes } from "./render/panes.js";
import { createParticles } from "./ui/particles.js";
import { LiveController } from "./ui/live.js";
import { initControls } from "./ui/controls.js";
import { initParser } from "./parse/parser.js";
import { getTauri } from "./transport/index.js";

function cacheDom() {
  return {
    // panes
    allList: $("#allLogList"),
    filteredList: $("#filteredLogList"),
    allEmpty: $("#allEmpty"),
    filteredEmpty: $("#filteredEmpty"),
    allStats: $("#allStats"),
    filteredStats: $("#filteredStats"),
    allScrollTop: $("#allScrollTop"),
    allScrollBottom: $("#allScrollBottom"),
    filteredScrollTop: $("#filteredScrollTop"),
    filteredScrollBottom: $("#filteredScrollBottom"),
    filteredPane: $("#filteredPane"),
    dualPane: $("#dualPane"),
    splitter: $("#splitter"),

    // filters
    search: $("#search"),
    tagFilter: $("#tagFilter"),
    pidFilter: $("#pidFilter"),
    modePlain: $("#modePlain"),
    modeRegex: $("#modeRegex"),
    caseToggle: $("#caseToggle"),
    levels: $("#levels"),

    // save filter / history
    saveFilterBtn: $("#saveFilterBtn"),
    saveModal: $("#saveModal"),
    saveFilterName: $("#saveFilterName"),
    saveModalConfirm: $("#saveModalConfirm"),
    saveModalCancel: $("#saveModalCancel"),
    colorSwatches: $("#colorSwatches"),
    historyBtn: $("#historyBtn"),
    historyDrop: $("#historyDrop"),

    // file / export
    openBtn: $("#openBtn"),
    fileInput: $("#fileInput"),
    saveAllBtn: $("#saveAllBtn"),
    saveFilteredBtn: $("#saveFilteredBtn"),

    // misc controls
    autoScroll: $("#autoScroll"),
    maxRowsInput: $("#maxRowsInput"),
    themeBtn: $("#themeBtn"),
    particlesBtn: $("#particlesBtn"),
    layoutBtn: $("#layoutBtn"),
    colPidBtn: $("#colPidBtn"),
    colTidBtn: $("#colTidBtn"),

    // log detail modal
    detailModal: $("#detailModal"),
    detailMeta: $("#detailMeta"),
    detailRaw: $("#detailRaw"),
    detailCopy: $("#detailCopy"),
    detailOk: $("#detailOk"),
    detailClose: $("#detailClose"),

    // live channel
    liveStatus: $("#liveStatus"),
    liveStatusText: $("#liveStatusText"),
    liveCount: $("#liveCount"),
    liveSource: $("#liveSource"),
    connectBtn: $("#connectBtn"),
    pauseBtn: $("#pauseBtn"),
    clearBtn: $("#clearBtn"),
    autoSaveBtn: $("#autoSaveBtn"),
    autoSaveStatus: $("#autoSaveStatus"),
    devicePicker: $("#devicePicker"),
    refreshDevicesBtn: $("#refreshDevicesBtn"),
    processSearchInput: $("#processSearchInput"),
    processSearchDrop: $("#processSearchDrop"),
    refreshProcessesBtn: $("#refreshProcessesBtn"),

    // footer
    wasmStatus: $("#wasmStatus"),
  };
}

function main() {
  const dom = cacheDom();

  const store = new LogStore();
  const filter = new FilterEngine();
  const app = { dom, store, filter };

  app.panes = new Panes({
    store,
    filter,
    dom,
    // Double-click on a row → detail dialog (implemented in controls.js).
    onRowDetail: (entry) => app.showRowDetail && app.showRowDetail(entry),
  });
  app.particles = createParticles($("#bg"));
  app.live = new LiveController(app);

  initControls(app);
  app.live.init();

  // Background effect (paused automatically while a stream is active).
  app.particles.start();

  // WASM parser (local file open only) + sample data.
  initParser().then(({ ok }) => {
    if (ok) {
      dom.wasmStatus.textContent = "Rust WASM core 已就绪";
      dom.wasmStatus.classList.add("ok");
    } else {
      dom.wasmStatus.textContent = "JS 降级模式（WASM 加载失败）";
      dom.wasmStatus.classList.add("fallback");
    }
    loadSample(app);
  });

  wireDevTools();
}

/** Fetch and display the bundled sample log so the panes are never empty. */
async function loadSample(app) {
  try {
    const res = await fetch("sample.logcat");
    const { parseText } = await import("./parse/parser.js");
    app.panes.replaceAll(parseText(await res.text()));
  } catch (e) {
    console.warn("loadSample failed:", e);
  }
}

/** Tauri desktop: Cmd/Ctrl+Shift+I toggles the WebKit inspector. */
function wireDevTools() {
  document.addEventListener("keydown", (e) => {
    const toggle = (e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "I" || e.key === "i");
    if (!toggle) return;
    const tauri = getTauri();
    if (!tauri) return;
    e.preventDefault();
    tauri.invoke("open_devtools").catch((err) => console.warn("open_devtools failed:", err));
  });
}

main();
