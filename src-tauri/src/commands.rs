//! LogNote desktop — thin Tauri adapter over `lognote-core`.
//!
//! Every command forwards to the single `Session<TauriEmit>` held in app state.
//! `TauriEmit` turns core `ServerMessage`s into a `server-message` Tauri event —
//! the exact same frame shape the WebSocket sidecar sends — so the frontend
//! transport layer is identical on desktop and web.

use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TryRecvError};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, State};
#[cfg(debug_assertions)]
use tauri::Manager;

use lognote_core::{Emit, LogEntry, ServerMessage, Session};

use crate::state::AppState;

/// Mirror of the frontend ring-buffer capacity (`store.cap`). Entries beyond
/// this within one drain cycle would be evicted on arrival anyway, so the
/// drain thread trims them before paying the serialization cost.
const RING_CAP: usize = 20000;
/// Minimum gap between `server-message` events. Each Tauri emit serializes the
/// payload and evaluates it in the WebView — a per-call cost far higher than a
/// WebSocket frame — so events are paced well below the 300-line/40ms batch
/// rate of the streaming threads (~127 emits/s observed on camera-spam devices,
/// which saturated the WKWebView main thread and froze the UI).
const EMIT_INTERVAL: Duration = Duration::from_millis(50);

/// Sink that forwards core messages to the webview as a Tauri event.
///
/// Unlike the sidecar (whose `ChannelEmit` drains into a WebSocket writer),
/// `AppHandle::emit` has no transport buffer to absorb bursts, so this sink
/// adds the same bounded-channel backpressure: streaming threads `try_send`
/// and drop under pressure, and a drain thread coalesces queued `Entries`
/// batches into one event per `EMIT_INTERVAL`. Cloned into every streaming
/// thread (each thread owns its own clone).
#[derive(Clone)]
pub struct TauriEmit {
    tx: SyncSender<ServerMessage>,
}

impl TauriEmit {
    pub fn new(app: AppHandle) -> Self {
        // Same capacity as the sidecar's ChannelEmit: ~1024 batches of slack
        // before drops, which only happens if the WebView stops consuming.
        let (tx, rx) = sync_channel::<ServerMessage>(1024);
        thread::spawn(move || drain(app, rx));
        TauriEmit { tx }
    }
}

impl Emit for TauriEmit {
    fn emit(&self, msg: ServerMessage) {
        // Non-blocking: dropping a batch under pressure beats stalling the
        // reader thread (which would back up adb's stdout pipe).
        let _ = self.tx.try_send(msg);
    }
}

/// Drain loop: block on the next message, absorb everything else queued,
/// merge all `Entries` payloads into a single batch (trimmed to `RING_CAP`),
/// then emit non-entry messages individually and the merged batch as one
/// event. Exits when the session (all senders) is dropped.
fn drain(app: AppHandle, rx: Receiver<ServerMessage>) {
    while let Ok(first) = rx.recv() {
        let mut entries: Vec<LogEntry> = Vec::new();
        let mut others: Vec<ServerMessage> = Vec::new();
        let absorb = |m: ServerMessage, entries: &mut Vec<LogEntry>, others: &mut Vec<ServerMessage>| {
            match m {
                ServerMessage::Entries { entries: batch } => entries.extend(batch),
                other => others.push(other),
            }
        };
        absorb(first, &mut entries, &mut others);
        loop {
            match rx.try_recv() {
                Ok(m) => absorb(m, &mut entries, &mut others),
                Err(TryRecvError::Empty) | Err(TryRecvError::Disconnected) => break,
            }
        }
        if entries.len() > RING_CAP {
            let cut = entries.len() - RING_CAP;
            entries.drain(..cut);
        }
        for m in others {
            let _ = app.emit("server-message", m);
        }
        if !entries.is_empty() {
            let _ = app.emit("server-message", ServerMessage::Entries { entries });
        }
        thread::sleep(EMIT_INTERVAL);
    }
}

/// Run a closure against the mutable session. The session is created in the
/// `setup` hook, so it is always present by the time any command runs.
fn with_session<F: FnOnce(&mut Session<TauriEmit>)>(state: &State<AppState>, f: F) {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(session) = guard.as_mut() {
            f(session);
        }
    }
}

#[tauri::command]
pub fn start_source(
    state: State<AppState>,
    source: String,
    device: Option<String>,
    pid: Option<String>,
    path: Option<String>,
) {
    with_session(&state, |s| s.start(source, device, pid, path));
}

#[tauri::command]
pub fn stop_source(state: State<AppState>) {
    with_session(&state, |s| s.stop());
}

#[tauri::command]
pub fn send_pause(state: State<AppState>) {
    with_session(&state, |s| s.pause());
}

#[tauri::command]
pub fn send_resume(state: State<AppState>) {
    with_session(&state, |s| s.resume());
}

#[tauri::command]
pub fn send_set_pid(state: State<AppState>, pid: Option<String>) {
    with_session(&state, |s| s.set_pid(pid));
}

#[tauri::command]
pub fn send_set_device(state: State<AppState>, device: Option<String>) {
    with_session(&state, |s| s.set_device(device));
}

#[tauri::command]
pub fn send_list_devices(state: State<AppState>) {
    with_session(&state, |s| s.list_devices());
}

#[tauri::command]
pub fn send_list_processes(state: State<AppState>, device: Option<String>, show_all: bool) {
    with_session(&state, |s| s.list_processes(device, show_all));
}

#[tauri::command]
pub fn send_auto_save(state: State<AppState>, enabled: bool) {
    with_session(&state, |s| s.auto_save(enabled));
}

/// Toggle the WebKit DevTools (inspector) window for desktop debugging. Only
/// meaningful in debug builds (`tauri dev`); in release `open_devtools` is
/// cfg-gated away by Tauri, so this becomes a harmless no-op.
#[tauri::command]
pub fn open_devtools(app: AppHandle) {
    #[cfg(not(debug_assertions))]
    let _ = &app;
    #[cfg(debug_assertions)]
    {
        if let Some(w) = app.get_webview_window("main") {
            if w.is_devtools_open() {
                let _ = w.close_devtools();
            } else {
                let _ = w.open_devtools();
            }
        }
    }
}
