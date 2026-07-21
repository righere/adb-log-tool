//! Per-connection session state and control-frame dispatch. One `Session` is
//! owned by the Tauri app (single window) and one per WebSocket connection in
//! the sidecar. Stopping a stream joins its thread cooperatively (no sleeps).

use std::fs::File;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use crate::emit::Emit;
use crate::protocol::{ClientMessage, ServerMessage};
use crate::source::{self, Saver, SharedChild};

pub struct Session<E: Emit> {
    emit: E,
    stop: Arc<AtomicBool>,
    child: SharedChild,
    handle: Option<JoinHandle<()>>,
    saver: Saver,
    save_path: Option<String>,
    num: Arc<AtomicU64>,
    source_type: Option<String>,
    device: Option<String>,
    adb_pid: Option<String>,
    file_path: Option<String>,
}

impl<E: Emit> Session<E> {
    pub fn new(emit: E) -> Self {
        Session {
            emit,
            stop: Arc::new(AtomicBool::new(false)),
            child: Arc::new(Mutex::new(None)),
            handle: None,
            saver: Arc::new(Mutex::new(None)),
            save_path: None,
            num: Arc::new(AtomicU64::new(0)),
            source_type: None,
            device: None,
            adb_pid: None,
            file_path: None,
        }
    }

    /// Dispatch a decoded control frame.
    pub fn handle(&mut self, msg: ClientMessage) {
        match msg {
            ClientMessage::Start { source, device, pid, path } => self.start(source, device, pid, path),
            ClientMessage::Stop => self.stop(),
            ClientMessage::Pause => self.pause(),
            ClientMessage::Resume => self.resume(),
            ClientMessage::SetPid { pid } => self.set_pid(pid),
            ClientMessage::SetDevice { device } => self.set_device(device),
            ClientMessage::ListDevices => source::list_devices(self.emit.clone()),
            ClientMessage::ListProcesses { device, show_all } => {
                let dev = device.or_else(|| self.device.clone());
                source::list_processes(self.emit.clone(), dev, show_all);
            }
            ClientMessage::AutoSave { enabled } => self.auto_save(enabled),
        }
    }

    pub fn start(&mut self, source: String, device: Option<String>, pid: Option<String>, path: Option<String>) {
        self.source_type = Some(source.clone());
        self.device = device.clone();
        self.adb_pid = pid.clone();
        self.file_path = path.clone();
        match source.as_str() {
            "file" => self.spawn_file(path.unwrap_or_else(|| "sample.logcat".to_string())),
            "sim" => self.spawn_sim(),
            _ => self.spawn_adb(pid, device),
        }
    }

    /// Cooperative stop: raise the flag, kill any child (closing adb stdout so
    /// its reader loop exits), then join the streaming thread. No blind sleeps.
    fn stop_stream(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.kill();
        }
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        self.stop.store(false, Ordering::SeqCst);
    }

    pub fn stop(&mut self) {
        self.stop_stream();
        self.source_type = None;
        self.emit.emit(ServerMessage::status("off", "已断开"));
    }

    pub fn pause(&mut self) {
        self.stop_stream();
        self.emit.emit(ServerMessage::status("off", "已暂停抓取"));
    }

    pub fn resume(&mut self) {
        let src = self.source_type.clone();
        let dev = self.device.clone();
        let pid = self.adb_pid.clone();
        let path = self.file_path.clone();
        match src.as_deref() {
            Some("file") => self.spawn_file(path.unwrap_or_else(|| "sample.logcat".to_string())),
            Some("sim") => self.spawn_sim(),
            _ => self.spawn_adb(pid, dev),
        }
    }

    pub fn set_pid(&mut self, pid: Option<String>) {
        self.adb_pid = pid.clone();
        let dev = self.device.clone();
        self.spawn_adb(pid, dev);
    }

    pub fn set_device(&mut self, device: Option<String>) {
        self.device = device.clone();
        let pid = self.adb_pid.clone();
        let src = self.source_type.clone();
        if src.as_deref() == Some("adb") || src.is_none() {
            self.spawn_adb(pid, device.clone());
        }
        source::list_processes(self.emit.clone(), device, false);
    }

    pub fn auto_save(&mut self, enabled: bool) {
        let mut saver = self.saver.lock().unwrap();
        if enabled {
            let dir = Path::new("saves");
            let _ = std::fs::create_dir_all(dir);
            let fp = dir.join(format!("lognote-{}.log", timestamp()));
            match File::create(&fp) {
                Ok(f) => {
                    *saver = Some(f);
                    let p = fp.to_string_lossy().to_string();
                    self.save_path = Some(p.clone());
                    self.emit.emit(ServerMessage::SaveStatus { enabled: true, path: Some(p) });
                }
                Err(e) => self.emit.emit(ServerMessage::status("error", &format!("无法创建保存文件: {}", e))),
            }
        } else {
            *saver = None;
            let p = self.save_path.take();
            self.emit.emit(ServerMessage::SaveStatus { enabled: false, path: p });
        }
    }

    pub fn list_devices(&self) {
        source::list_devices(self.emit.clone());
    }

    pub fn list_processes(&self, device: Option<String>, show_all: bool) {
        let dev = device.or_else(|| self.device.clone());
        source::list_processes(self.emit.clone(), dev, show_all);
    }

    fn spawn_adb(&mut self, pid: Option<String>, device: Option<String>) {
        self.stop_stream();
        self.handle = Some(source::spawn_adb(
            self.emit.clone(),
            self.stop.clone(),
            self.child.clone(),
            self.saver.clone(),
            self.num.clone(),
            device,
            pid,
        ));
    }

    fn spawn_file(&mut self, path: String) {
        self.stop_stream();
        self.source_type = Some("file".to_string());
        self.handle = Some(source::spawn_file(
            self.emit.clone(),
            self.stop.clone(),
            self.saver.clone(),
            self.num.clone(),
            path,
        ));
    }

    fn spawn_sim(&mut self) {
        self.stop_stream();
        self.source_type = Some("sim".to_string());
        self.handle = Some(source::spawn_sim(
            self.emit.clone(),
            self.stop.clone(),
            self.saver.clone(),
            self.num.clone(),
        ));
    }
}

impl<E: Emit> Drop for Session<E> {
    fn drop(&mut self) {
        self.stop_stream();
    }
}

fn timestamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}
