//! Transport-agnostic sink. Tauri wraps `AppHandle::emit`; the sidecar wraps a
//! channel drained by the WebSocket writer. This is what decouples the data
//! sources from any particular transport.

use crate::protocol::ServerMessage;

// Only `Send + Clone + 'static` is required: each streaming thread owns its own
// clone, so the sink is never shared by reference across threads.
pub trait Emit: Clone + Send + 'static {
    fn emit(&self, msg: ServerMessage);
}
