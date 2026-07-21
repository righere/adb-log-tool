//! Wire protocol shared by every transport (Tauri events and the WebSocket
//! sidecar). This is the single source of truth for message shapes — the
//! frontend mirror lives in `web/src/protocol.js`.

use serde::{Deserialize, Serialize};

/// One parsed log line. `none == true` marks a line that did not match the
/// threadtime format (kept verbatim in `msg`/`raw`).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct LogEntry {
    pub num: u64,
    pub level: String,
    pub time: String,
    pub pid: String,
    pub tid: String,
    pub tag: String,
    pub msg: String,
    pub raw: String,
    pub none: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Device {
    pub serial: String,
    pub model: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Proc {
    pub pid: String,
    pub name: String,
}

/// Server → frontend messages. Serialized with a `t` discriminator so the
/// frontend `onMessage` can switch on `m.t`.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "t")]
pub enum ServerMessage {
    /// A batch of already-parsed entries (replaces the old raw `line`/`lines`).
    #[serde(rename = "entries")]
    Entries { entries: Vec<LogEntry> },
    #[serde(rename = "status")]
    Status { state: String, msg: String },
    #[serde(rename = "devices")]
    Devices { devices: Vec<Device> },
    #[serde(rename = "processes")]
    Processes {
        list: Vec<Proc>,
        #[serde(rename = "allList")]
        all_list: Vec<Proc>,
        #[serde(rename = "isAppOnly")]
        is_app_only: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    #[serde(rename = "save_status")]
    SaveStatus { enabled: bool, path: Option<String> },
}

impl ServerMessage {
    pub fn status(state: &str, msg: &str) -> Self {
        ServerMessage::Status { state: state.to_string(), msg: msg.to_string() }
    }
}

/// Frontend → server control frames. The Tauri host builds these from invoke
/// commands; the sidecar parses them from WebSocket text frames.
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "t")]
pub enum ClientMessage {
    #[serde(rename = "start")]
    Start {
        source: String,
        device: Option<String>,
        pid: Option<String>,
        path: Option<String>,
    },
    #[serde(rename = "stop")]
    Stop,
    #[serde(rename = "pause")]
    Pause,
    #[serde(rename = "resume")]
    Resume,
    #[serde(rename = "set_pid")]
    SetPid { pid: Option<String> },
    #[serde(rename = "set_device")]
    SetDevice { device: Option<String> },
    #[serde(rename = "list_devices")]
    ListDevices,
    #[serde(rename = "list_processes")]
    ListProcesses {
        device: Option<String>,
        #[serde(rename = "showAll", default)]
        show_all: bool,
    },
    #[serde(rename = "auto_save")]
    AutoSave { enabled: bool },
}
