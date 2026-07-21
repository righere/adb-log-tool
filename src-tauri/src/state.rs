//! App state: a single `Session` (from `lognote-core`) shared across commands.
//!
//! The session is created in `main`'s setup hook once the `AppHandle` is
//! available (needed to build the `TauriEmit` sink), so it is wrapped in an
//! `Option` and a `Mutex` for interior mutability behind Tauri's shared state.

use std::sync::Mutex;

use lognote_core::Session;

use crate::commands::TauriEmit;

pub struct AppState {
    pub session: Mutex<Option<Session<TauriEmit>>>,
}

impl AppState {
    pub fn new() -> Self {
        AppState { session: Mutex::new(None) }
    }
}
