import { SERVER_MSG, CLIENT_MSG } from "../protocol.js";
import { createTransport, whenTauriReady } from "../transport/index.js";
import { esc } from "../util.js";

/**
 * Owns the live data channel and its UI: device/process pickers, connect /
 * pause / clear / auto-save, and the `ServerMessage` dispatch.
 *
 * A single transport (Tauri events or a WebSocket to the sidecar) is opened
 * once at startup and kept alive; "connect" sends a `start` frame and "断开"
 * sends `stop`, so device/process listing works before streaming begins. The
 * live stream now arrives already parsed as `entries` batches — the frontend
 * never parses it.
 */
export class LiveController {
  constructor(app) {
    this.app = app;
    this.dom = app.dom;
    this.transport = null;
    this.tauri = null;
    this.channelReady = false;
    this.streaming = false;
    this.paused = false;
    this.liveTotal = 0;

    this.selectedDevice = "";
    this.selectedPid = "";
    this.selectedProcessName = "";
    this.processList = [];
    this.allProcessList = [];
    this.showAllProcesses = false;
    this.autoSaveEnabled = false;

    this.onMessage = this.onMessage.bind(this);
  }

  init() {
    whenTauriReady((tauri) => {
      this.tauri = tauri;
      this.transport = createTransport(tauri);
      this.transport
        .connect({
          onMessage: this.onMessage,
          onOpen: () => {
            this.channelReady = true;
            this.refreshDevices();
          },
          onClose: () => this._onChannelClosed(),
          onError: () => {},
        })
        .catch(() => {});
    });
    this._wireControls();
  }

  isTauri() {
    return !!this.tauri;
  }

  // -- status helpers -------------------------------------------------------
  setStatus(state, text) {
    this.dom.liveStatus.dataset.state = state;
    this.dom.liveStatusText.textContent = text;
  }

  _label(src) {
    if (src === "adb") {
      return (
        (this.selectedDevice ? `adb -s ${this.selectedDevice}` : "adb") +
        (this.selectedPid ? ` logcat --pid=${this.selectedPid}` : " logcat")
      );
    }
    return src === "file" ? "文件" : "模拟流";
  }

  _updateCount() {
    this.dom.liveCount.textContent = `已接收 ${this.liveTotal.toLocaleString()} 行`;
  }

  // -- streaming ------------------------------------------------------------
  toggleStream() {
    if (this.streaming) this.stopStream();
    else this.startStream();
  }

  startStream() {
    if (!this.transport || !this.channelReady) {
      this.setStatus("error", "sidecar 未就绪");
      return;
    }
    const src = this.dom.liveSource.value;
    this.app.panes.clear();
    this.liveTotal = 0;
    this._updateCount();
    this.paused = false;
    this.dom.pauseBtn.textContent = "⏸ 暂停";

    this.transport.send(CLIENT_MSG.START, {
      source: src,
      device: src === "adb" ? this.selectedDevice || null : null,
      pid: src === "adb" ? this.selectedPid || null : null,
      path: src === "file" ? "sample.logcat" : null,
    });

    this.streaming = true;
    this.dom.connectBtn.textContent = "断开";
    this.dom.pauseBtn.hidden = false;
    this.dom.clearBtn.hidden = false;
    this.app.particles.pause();
    this.setStatus("on", "已连接 · " + this._label(src));

    if (src === "adb") {
      this.transport.send(CLIENT_MSG.LIST_DEVICES);
      this.transport.send(CLIENT_MSG.LIST_PROCESSES, {
        device: this.selectedDevice || null,
        showAll: this.showAllProcesses,
      });
    }
  }

  stopStream() {
    if (this.transport) this.transport.send(CLIENT_MSG.STOP);
    this.streaming = false;
    this.dom.connectBtn.textContent = "实时连接";
    this.dom.pauseBtn.hidden = true;
    this.dom.clearBtn.hidden = true;
    this._resetAutoSave();
    this.app.particles.resume();
    this.setStatus("off", "未连接");
  }

  _onChannelClosed() {
    this.channelReady = false;
    this.streaming = false;
    this.dom.connectBtn.textContent = "实时连接";
    this.dom.pauseBtn.hidden = true;
    this.dom.clearBtn.hidden = true;
    this._resetAutoSave();
    this.app.particles.resume();
    this.setStatus("off", "未连接");
  }

  _resetAutoSave() {
    this.autoSaveEnabled = false;
    this.dom.autoSaveBtn.classList.remove("active");
    this.dom.autoSaveBtn.textContent = "📥 自动保存";
    this.dom.autoSaveStatus.textContent = "";
  }

  // -- message dispatch -----------------------------------------------------
  onMessage(m) {
    if (!m || !m.t) return;
    switch (m.t) {
      case SERVER_MSG.ENTRIES:
        if (this.paused || !m.entries || !m.entries.length) return;
        this.liveTotal += m.entries.length;
        this.app.panes.onEntries(m.entries);
        this._updateCount();
        break;
      case SERVER_MSG.STATUS:
        if (m.state === "error") this.setStatus("error", m.msg || "错误");
        else if (m.state === "ended") this.setStatus("off", m.msg || "已结束");
        else if (m.state === "connected" || m.state === "on") this.setStatus("on", m.msg || "已连接");
        break;
      case SERVER_MSG.DEVICES:
        if (m.devices) {
          this._populateDevices(m.devices);
          if (!this.selectedDevice && m.devices.length) {
            this.selectedDevice = m.devices[0].serial;
            this.dom.devicePicker.value = this.selectedDevice;
          }
          if (this.streaming) {
            this.transport.send(CLIENT_MSG.LIST_PROCESSES, {
              device: this.selectedDevice || null,
              showAll: this.showAllProcesses,
            });
          }
        }
        break;
      case SERVER_MSG.PROCESSES:
        if (m.error) console.warn("获取进程列表失败:", m.error);
        else this._populateProcesses(m.list, m.allList);
        break;
      case SERVER_MSG.SAVE_STATUS:
        if (m.enabled) {
          this.dom.autoSaveStatus.textContent = `保存中 → ${m.path || ""}`;
        } else {
          this.dom.autoSaveStatus.textContent = m.path ? `已保存: ${m.path}` : "";
          if (this.autoSaveEnabled) this._resetAutoSave();
        }
        break;
    }
  }

  // -- devices --------------------------------------------------------------
  refreshDevices() {
    if (this.channelReady && this.transport) this.transport.send(CLIENT_MSG.LIST_DEVICES);
  }

  _populateDevices(devices) {
    const prev = this.selectedDevice;
    const sel = this.dom.devicePicker;
    sel.innerHTML = '<option value="">自动选择</option>';
    for (const d of devices) {
      const opt = document.createElement("option");
      opt.value = d.serial;
      opt.textContent = d.model ? `${d.model} (${d.serial})` : d.serial;
      sel.appendChild(opt);
    }
    if (prev) sel.value = prev;
  }

  // -- processes ------------------------------------------------------------
  _populateProcesses(list, allList) {
    this.processList = list || [];
    this.allProcessList = allList || list || [];
    this.reflectSelectedProcess();
  }

  reflectSelectedProcess() {
    this.dom.processSearchInput.value =
      this.selectedPid && this.selectedProcessName
        ? `${this.selectedProcessName} (${this.selectedPid})`
        : "";
    this.dom.refreshProcessesBtn.title = this.showAllProcesses ? "切换为仅应用进程" : "切换为全部进程";
    this.dom.refreshProcessesBtn.textContent = this.showAllProcesses ? "📱" : "🔄";
  }

  _renderProcessDrop(filterText) {
    const list = this.showAllProcesses ? this.allProcessList : this.processList;
    const f = (filterText || "").toLowerCase().trim();
    const filtered = f ? list.filter((p) => p.name.toLowerCase().includes(f) || p.pid.includes(f)) : list;
    let html = '<div class="process-search-item" data-pid="" data-name="">📋 全部进程（不过滤）</div>';
    if (filtered.length === 0) {
      html += '<div class="process-search-empty">无匹配进程</div>';
    } else {
      for (const p of filtered) {
        const sel = p.pid === this.selectedPid ? " selected" : "";
        html += `<div class="process-search-item${sel}" data-pid="${esc(p.pid)}" data-name="${esc(p.name)}">${esc(p.name)} <span class="pid-muted">(${esc(p.pid)})</span></div>`;
      }
    }
    this.dom.processSearchDrop.innerHTML = html;
    this.dom.processSearchDrop.hidden = false;
  }

  _selectProcess(pid, name) {
    this.selectedPid = pid || "";
    this.selectedProcessName = name || "";
    this.app.filter.selectedPid = this.selectedPid;

    // New pid → only capture that process; clear existing rows.
    this.app.panes.clear();
    this.liveTotal = 0;
    this._updateCount();

    if (this.streaming) this.transport.send(CLIENT_MSG.SET_PID, { pid: pid || null });
    this.dom.processSearchDrop.hidden = true;
    this.reflectSelectedProcess();
    this.app.panes.applyFilterChange();
  }

  // -- auto save ------------------------------------------------------------
  toggleAutoSave() {
    this.autoSaveEnabled = !this.autoSaveEnabled;
    this.dom.autoSaveBtn.classList.toggle("active", this.autoSaveEnabled);
    this.dom.autoSaveBtn.textContent = this.autoSaveEnabled ? "📥 保存中…" : "📥 自动保存";
    if (this.channelReady && this.transport) {
      this.transport.send(CLIENT_MSG.AUTO_SAVE, { enabled: this.autoSaveEnabled });
    } else if (this.autoSaveEnabled) {
      this.dom.autoSaveStatus.textContent = "（需先连接实时源）";
    }
  }

  // -- wiring ---------------------------------------------------------------
  _wireControls() {
    const d = this.dom;
    d.connectBtn.addEventListener("click", () => this.toggleStream());
    d.pauseBtn.addEventListener("click", () => {
      this.paused = !this.paused;
      d.pauseBtn.textContent = this.paused ? "▶ 继续" : "⏸ 暂停";
      if (this.transport) this.transport.send(this.paused ? CLIENT_MSG.PAUSE : CLIENT_MSG.RESUME);
    });
    d.clearBtn.addEventListener("click", () => {
      this.app.panes.clear();
      this.liveTotal = 0;
      this._updateCount();
    });
    d.autoSaveBtn.addEventListener("click", () => this.toggleAutoSave());

    d.devicePicker.addEventListener("change", () => {
      this.selectedDevice = d.devicePicker.value || "";
      if (this.streaming) this.transport.send(CLIENT_MSG.SET_DEVICE, { device: this.selectedDevice || null });
    });
    d.refreshDevicesBtn.addEventListener("click", () => this.refreshDevices());

    d.processSearchInput.addEventListener("focus", () => {
      d.processSearchInput.value = "";
      this._renderProcessDrop("");
    });
    d.processSearchInput.addEventListener("input", () => this._renderProcessDrop(d.processSearchInput.value));
    d.processSearchInput.addEventListener("blur", () => {
      setTimeout(() => {
        d.processSearchDrop.hidden = true;
        this.reflectSelectedProcess();
      }, 200);
    });
    d.processSearchDrop.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const item = e.target.closest(".process-search-item");
      if (!item) return;
      this._selectProcess(item.dataset.pid, item.dataset.name);
    });
    d.refreshProcessesBtn.addEventListener("click", () => {
      this.showAllProcesses = !this.showAllProcesses;
      if (this.allProcessList.length && this.processList.length) {
        this.reflectSelectedProcess();
      } else if (this.channelReady && this.transport) {
        this.transport.send(CLIENT_MSG.LIST_PROCESSES, {
          device: this.selectedDevice || null,
          showAll: this.showAllProcesses,
        });
      }
    });
  }
}
