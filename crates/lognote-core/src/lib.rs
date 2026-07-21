//! LogNote core: single source of truth for the wire protocol, threadtime
//! parsing, and the adb/file/sim data sources. Compiled both to native (Tauri
//! host + WebSocket sidecar) and to wasm (frontend parsing of opened files).

pub mod parse;
pub mod protocol;

// Sources spawn OS processes and threads — native targets only.
#[cfg(not(target_arch = "wasm32"))]
pub mod emit;
#[cfg(not(target_arch = "wasm32"))]
pub mod session;
#[cfg(not(target_arch = "wasm32"))]
pub mod source;

#[cfg(not(target_arch = "wasm32"))]
pub use emit::Emit;
#[cfg(not(target_arch = "wasm32"))]
pub use session::Session;

pub use parse::{parse_batch, parse_line};
pub use protocol::{ClientMessage, Device, LogEntry, Proc, ServerMessage};
