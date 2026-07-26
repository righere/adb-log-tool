//! Data sources (adb / file / sim) plus device & process listing.
//!
//! Every streaming thread parses lines *in the thread* and emits already-parsed
//! `ServerMessage::Entries` batches, so the frontend main thread never parses
//! the live stream. The auto-save file is written once per flush under a single
//! lock (not once per line) to keep the hot path lock-light.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::process::{Child, Command as ProcCommand, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use std::collections::HashSet;

use crate::emit::Emit;
use crate::parse::parse_line;
use crate::protocol::{Device, Proc, ServerMessage};

pub const ADB: &str = "adb";
const FLUSH_LINES: usize = 300;
const FLUSH_MS: u64 = 40;

pub type SharedChild = Arc<Mutex<Option<Child>>>;
pub type Saver = Arc<Mutex<Option<File>>>;

pub fn adb_args(device: &Option<String>, rest: &[&str]) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(d) = device {
        args.push("-s".to_string());
        args.push(d.clone());
    }
    for a in rest {
        args.push(a.to_string());
    }
    args
}

/// Buffers parsed entries and flushes them as one `Entries` batch every
/// `FLUSH_LINES` lines or `FLUSH_MS` ms. Raw lines are written to the auto-save
/// file once per flush under a single lock acquisition.
struct Batcher<E: Emit> {
    emit: E,
    saver: Saver,
    num: Arc<AtomicU64>,
    entries: Vec<crate::protocol::LogEntry>,
    raw: Vec<String>,
    last: Instant,
}

impl<E: Emit> Batcher<E> {
    fn new(emit: E, saver: Saver, num: Arc<AtomicU64>) -> Self {
        Self { emit, saver, num, entries: Vec::with_capacity(512), raw: Vec::with_capacity(512), last: Instant::now() }
    }

    fn push(&mut self, line: String) {
        if line.trim().is_empty() {
            return;
        }
        let n = self.num.fetch_add(1, Ordering::SeqCst);
        if let Some(e) = parse_line(n, &line) {
            self.raw.push(line);
            self.entries.push(e);
            if self.entries.len() >= FLUSH_LINES || self.last.elapsed().as_millis() as u64 >= FLUSH_MS {
                self.flush();
            }
        }
    }

    fn flush(&mut self) {
        if self.entries.is_empty() {
            return;
        }
        if !self.raw.is_empty() {
            if let Ok(mut guard) = self.saver.lock() {
                if let Some(f) = guard.as_mut() {
                    for l in &self.raw {
                        let _ = writeln!(f, "{}", l);
                    }
                }
            }
            self.raw.clear();
        }
        let batch = std::mem::take(&mut self.entries);
        self.emit.emit(ServerMessage::Entries { entries: batch });
        self.last = Instant::now();
    }
}

// ---------------------------------------------------------------------------
// Streaming sources
// ---------------------------------------------------------------------------

pub fn spawn_adb<E: Emit>(
    emit: E,
    stop: Arc<AtomicBool>,
    child_slot: SharedChild,
    saver: Saver,
    num: Arc<AtomicU64>,
    device: Option<String>,
    pid: Option<String>,
) -> JoinHandle<()> {
    // Clear the device's logcat ring buffer right before following so the
    // stream starts at the live tail almost immediately. Without this,
    // high-volume devices (e.g. a camera-spamming phone) carry hundreds of MB of
    // history that `logcat` dumps first, delaying real-time capture by minutes.
    // Clearing first means the follow begins with a near-empty buffer and reaches
    // live mode within seconds. Best effort — ignore failures (some devices
    // restrict clearing certain buffers).
    let clear_args = adb_args(&device, &["logcat", "-c"]);
    let _ = ProcCommand::new(ADB).args(&clear_args).output();

    let mut args = adb_args(&device, &["logcat", "-v", "threadtime"]);
    if let Some(p) = &pid {
        args.push("--pid".to_string());
        args.push(p.clone());
    }

    let label = {
        let base = match &device {
            Some(d) => format!("adb -s {}", d),
            None => "adb".to_string(),
        };
        match &pid {
            Some(p) => format!("{} logcat --pid={}", base, p),
            None => format!("{} logcat", base),
        }
    };

    let mut child = match ProcCommand::new(ADB)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            emit.emit(ServerMessage::status("error", &format!("无法启动 adb: {}", e)));
            return thread::spawn(|| {});
        }
    };

    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            emit.emit(ServerMessage::status("error", "adb stdout 不可用"));
            return thread::spawn(|| {});
        }
    };
    let stderr = child.stderr.take();
    *child_slot.lock().unwrap() = Some(child);

    if let Some(mut err) = stderr {
        let e2 = emit.clone();
        let stop2 = stop.clone();
        thread::spawn(move || {
            let mut s = String::new();
            if err.read_to_string(&mut s).is_ok() && !s.trim().is_empty() && !stop2.load(Ordering::SeqCst) {
                e2.emit(ServerMessage::status("error", s.trim()));
            }
        });
    }

    emit.emit(ServerMessage::status("connected", &label));

    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut batcher = Batcher::new(emit.clone(), saver, num);
        // Read raw bytes line-by-line and decode lossily. `BufRead::lines()`
        // returns `Err` on the first non-UTF-8 byte — and Android logcat regularly
        // contains non-UTF-8 payloads (native crash dumps, binary blobs). That
        // `Err` used to break this loop and kill the reader thread, which filled
        // adb's stdout pipe, stalled adb, and permanently stopped live capture
        // (observed freezing at the exact line carrying the bad byte). Lossy
        // decoding replaces bad bytes with U+FFFD so the stream never dies.
        let mut buf: Vec<u8> = Vec::with_capacity(1024);
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) => break, // EOF: adb closed stdout
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf);
                    batcher.push(line.trim_end().to_string());
                }
                Err(_) => break, // genuine I/O error (pipe closed)
            }
        }
        batcher.flush();
        if !stop.load(Ordering::SeqCst) {
            emit.emit(ServerMessage::status("ended", "adb logcat 已结束"));
        }
    })
}

pub fn spawn_file<E: Emit>(
    emit: E,
    stop: Arc<AtomicBool>,
    saver: Saver,
    num: Arc<AtomicU64>,
    rel_path: String,
) -> JoinHandle<()> {
    emit.emit(ServerMessage::status("connected", &format!("tail: {}", rel_path)));
    thread::spawn(move || {
        // Resolve the path against CWD first, then fall back to `../web/<path>`
        // (under `tauri dev` the process CWD is `src-tauri/`, while bundled
        // samples such as `sample.logcat` live in the repo's `web/` dir).
        let mut full = Path::new(&rel_path).to_path_buf();
        if !full.exists() {
            let alt = Path::new("../web").join(&rel_path);
            if alt.exists() {
                full = alt;
            }
        }
        if !full.exists() {
            emit.emit(ServerMessage::status("error", &format!("文件不存在: {}", rel_path)));
            return;
        }
        let mut pos = std::fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
        let mut remainder = String::new();
        let mut batcher = Batcher::new(emit.clone(), saver, num);
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(200));
            if stop.load(Ordering::SeqCst) {
                break;
            }
            if let Ok(f) = std::fs::OpenOptions::new().read(true).open(&full) {
                let mut reader = BufReader::new(f);
                if reader.seek(SeekFrom::Start(pos)).is_ok() {
                    let mut buf = String::new();
                    if reader.read_to_string(&mut buf).is_ok() {
                        pos += buf.len() as u64;
                        remainder.push_str(&buf);
                        while let Some(idx) = remainder.find('\n') {
                            let line = remainder[..idx].trim_end().to_string();
                            remainder = remainder[idx + 1..].to_string();
                            batcher.push(line);
                        }
                    }
                }
            }
            batcher.flush();
        }
        batcher.flush();
    })
}

pub fn spawn_sim<E: Emit>(
    emit: E,
    stop: Arc<AtomicBool>,
    saver: Saver,
    num: Arc<AtomicU64>,
) -> JoinHandle<()> {
    emit.emit(ServerMessage::status("connected", "模拟日志流 (sim)"));
    thread::spawn(move || {
        let tags = [
            "TagA", "TagB", "TagC", "displayadapter", "noise", "ActivityManager",
            "WindowManager", "SystemServer", "Binder", "RenderThread",
        ];
        let msgs = [
            "onConnectionChanged state=connected",
            "scheduleTimeoutLocked after 5000ms",
            "display adapter initialized",
            "GC freed 2048K",
            "begin transaction",
            "noise ignored by filter",
            "surfaceflinger composed frame",
            "input dispatching timed out",
            "binder transaction failed",
            "launched activity .MainActivity",
        ];
        let lvls = ["V", "D", "I", "I", "I", "W", "E", "D", "V", "F"];
        let mut rng: u64 = 0x1234_5678_9abc_def0;
        let mut rnd = |a: u32, b: u32| -> u32 {
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((rng >> 33) % ((b - a + 1) as u64) + a as u64) as u32
        };
        let mut batcher = Batcher::new(emit.clone(), saver, num);
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(110));
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let lvl = lvls[rnd(0, (lvls.len() - 1) as u32) as usize];
            let tag = tags[rnd(0, (tags.len() - 1) as u32) as usize];
            let msg = msgs[rnd(0, (msgs.len() - 1) as u32) as usize];
            let n = rnd(0, 999);
            let now = chrono::Local::now();
            let line = format!(
                "{} {} {} {} {} {}: {} #{}",
                now.format("%m-%d"),
                now.format("%H:%M:%S%.3f"),
                rnd(1000, 9999),
                rnd(1000, 9999),
                lvl,
                tag,
                msg,
                n
            );
            batcher.push(line);
            batcher.flush();
        }
        batcher.flush();
    })
}

// ---------------------------------------------------------------------------
// Device / process listing (short-lived threads)
// ---------------------------------------------------------------------------

pub fn list_devices<E: Emit>(emit: E) {
    thread::spawn(move || {
        match ProcCommand::new(ADB).args(["devices", "-l"]).output() {
            Ok(o) => emit.emit(ServerMessage::Devices { devices: parse_devices(&o.stdout, o.status.success()) }),
            Err(e) => emit.emit(ServerMessage::status("error", &format!("adb devices 失败: {}", e))),
        }
    });
}

pub fn parse_devices(stdout: &[u8], ok: bool) -> Vec<Device> {
    let mut devices = Vec::new();
    if !ok {
        return devices;
    }
    let text = String::from_utf8_lossy(stdout);
    for line in text.lines().skip(1) {
        let parts: Vec<&str> = line.trim().split_whitespace().collect();
        if parts.len() >= 2 && parts[1] == "device" {
            let serial = parts[0].to_string();
            let mut model = String::new();
            for p in &parts[2..] {
                if let Some(m) = p.strip_prefix("model:") {
                    model = m.to_string();
                    break;
                }
            }
            devices.push(Device { serial, model });
        }
    }
    devices
}

pub fn list_processes<E: Emit>(emit: E, device: Option<String>, show_all: bool) {
    thread::spawn(move || {
        let pkg_args = adb_args(&device, &["shell", "pm", "list", "packages", "-3"]);
        let pkg_out = ProcCommand::new(ADB).args(&pkg_args).output();
        let mut app_packages: HashSet<String> = HashSet::new();
        let mut use_heuristic = false;
        match &pkg_out {
            Ok(o) if o.status.success() => {
                let text = String::from_utf8_lossy(&o.stdout);
                for line in text.lines() {
                    if let Some(m) = line.trim().strip_prefix("package:") {
                        app_packages.insert(m.trim().to_string());
                    }
                }
                if app_packages.is_empty() {
                    use_heuristic = true;
                }
            }
            _ => use_heuristic = true,
        }

        let ps_args = adb_args(&device, &["shell", "ps", "-A", "-o", "PID,NAME"]);
        let ps_text = match ProcCommand::new(ADB).args(&ps_args).output() {
            Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
            _ => match ProcCommand::new(ADB).args(&adb_args(&device, &["shell", "ps"])).output() {
                Ok(o2) => String::from_utf8_lossy(&o2.stdout).to_string(),
                Err(e) => {
                    emit.emit(ServerMessage::Processes {
                        list: vec![],
                        all_list: vec![],
                        is_app_only: false,
                        error: Some(e.to_string()),
                    });
                    return;
                }
            },
        };

        let (all, apps) = parse_processes(&ps_text, &app_packages, use_heuristic);
        let use_app = !show_all && !apps.is_empty();
        emit.emit(ServerMessage::status(
            "on",
            &format!("进程列表: {} 应用 / {} 总计", apps.len(), all.len()),
        ));
        emit.emit(ServerMessage::Processes {
            list: if use_app { apps } else { all.clone() },
            all_list: all,
            is_app_only: use_app,
            error: None,
        });
    });
}

pub fn parse_processes(
    ps_text: &str,
    app_packages: &HashSet<String>,
    use_heuristic: bool,
) -> (Vec<Proc>, Vec<Proc>) {
    let mut all: Vec<Proc> = Vec::new();
    let mut apps: Vec<Proc> = Vec::new();
    for line in ps_text.lines().skip(1) {
        let parts: Vec<&str> = line.trim().split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        let pid = match parts.iter().find(|p| p.parse::<u32>().is_ok()) {
            Some(p) => p.to_string(),
            None => continue,
        };
        let name = parts[parts.len() - 1].to_string();
        if name.is_empty() {
            continue;
        }
        all.push(Proc { pid: pid.clone(), name: name.clone() });
        let base = name.split(':').next().unwrap_or(&name);
        let is_app = app_packages.contains(base)
            || (use_heuristic
                && base.contains('.')
                && !base.starts_with('/')
                && base.chars().next().map(|c| c.is_ascii_lowercase()).unwrap_or(false));
        if is_app {
            apps.push(Proc { pid, name });
        }
    }
    all.sort_by(|a, b| a.name.cmp(&b.name));
    apps.sort_by(|a, b| a.name.cmp(&b.name));
    (all, apps)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devices_parsed() {
        let out = "List of devices attached\nABC123 device model:Pixel_7 transport_id:1\n";
        let d = parse_devices(out.as_bytes(), true);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].serial, "ABC123");
        assert_eq!(d[0].model, "Pixel_7");
    }

    #[test]
    fn processes_split_app_vs_all() {
        let ps = "PID NAME\n1000 com.example.app\n2 kworker\n";
        let mut pkgs = HashSet::new();
        pkgs.insert("com.example.app".to_string());
        let (all, apps) = parse_processes(ps, &pkgs, false);
        assert_eq!(all.len(), 2);
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].name, "com.example.app");
    }
}
