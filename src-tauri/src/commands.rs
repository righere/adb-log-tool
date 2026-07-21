//! LogNote desktop — thin Tauri adapter over `lognote-core`.
//!
//! Every command forwards to the single `Session<TauriEmit>` held in app state.
//! `TauriEmit` turns core `ServerMessage`s into a `server-message` Tauri event —
//! the exact same frame shape the WebSocket sidecar sends — so the frontend
//! transport layer is identical on desktop and web.

use tauri::{AppHandle, Emitter, State};
#[cfg(debug_assertions)]
use tauri::Manager;

use lognote_core::{Emit, ServerMessage, Session};

use crate::state::AppState;

/// Sink that forwards core messages to the webview as a Tauri event. Cloned
/// into every streaming thread (each thread owns its own clone).
#[derive(Clone)]
pub struct TauriEmit {
    app: AppHandle,
}

impl TauriEmit {
    pub fn new(app: AppHandle) -> Self {
        TauriEmit { app }
    }
}

impl Emit for TauriEmit {
    fn emit(&self, msg: ServerMessage) {
        let _ = self.app.emit("server-message", msg);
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
