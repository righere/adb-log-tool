//! LogNote Web sidecar — the single-backend replacement for the old Node
//! bridge (`web/bridge/server.mjs`). Serves the static `web/` frontend over
//! HTTP and streams parsed log entries over WebSocket, delegating every data
//! source to `lognote_core::Session` so there is exactly one implementation.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::thread;
use std::time::Duration;

use lognote_core::{ClientMessage, Emit, ServerMessage, Session};
use tungstenite::handshake::derive_accept_key;
use tungstenite::protocol::{Role, WebSocket};
use tungstenite::Message;

mod static_files;

/// Sink that forwards messages to the connection's writer via a bounded
/// channel using a NON-BLOCKING send. If the channel is full (the frontend
/// can't keep up — typically during the massive initial logcat-buffer dump on
/// high-volume devices), the batch is dropped instead of blocking the producing
/// source thread.
///
/// This is deliberate: a blocking send would backpressure all the way up to
/// adb's stdout pipe. Once that pipe fills, adb stalls writing to it, which can
/// kill adb's logcat stream on the device and permanently wedge live capture
/// (observed: a 10M-line device buffer froze the stream at ~206k lines).
/// Dropping keeps the reader thread draining adb's pipe so the stream stays
/// alive. Dropped batches are historical lines the frontend's ring buffer would
/// evict immediately anyway; normal live capture never fills the channel, so
/// nothing is dropped in steady state.
#[derive(Clone)]
struct ChannelEmit {
    tx: SyncSender<ServerMessage>,
}
impl Emit for ChannelEmit {
    fn emit(&self, msg: ServerMessage) {
        let _ = self.tx.try_send(msg);
    }
}

fn main() {
    let port: u16 = std::env::var("PORT").ok().and_then(|s| s.parse().ok()).unwrap_or(18733);
    let web_root = resolve_web_root();
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind sidecar port");
    println!("LogNote sidecar  →  http://localhost:{}  (WebSocket same-origin)", port);
    println!("web root: {}", web_root.display());

    for stream in listener.incoming() {
        if let Ok(stream) = stream {
            let root = web_root.clone();
            thread::spawn(move || {
                if let Err(e) = handle_connection(stream, root) {
                    eprintln!("connection error: {}", e);
                }
            });
        }
    }
}

/// Locate the `web/` directory: `LOGNOTE_WEB` env override, else `web` relative
/// to the current dir, else `../../web` relative to the binary.
fn resolve_web_root() -> PathBuf {
    if let Ok(p) = std::env::var("LOGNOTE_WEB") {
        return PathBuf::from(p);
    }
    let cwd_web = std::env::current_dir().map(|d| d.join("web")).unwrap_or_default();
    if cwd_web.is_dir() {
        return cwd_web;
    }
    PathBuf::from("web")
}

fn handle_connection(mut stream: TcpStream, web_root: PathBuf) -> std::io::Result<()> {
    let head = read_request_head(&mut stream)?;
    let (method, target, headers) = match parse_request_head(&head) {
        Some(v) => v,
        None => return Ok(()),
    };

    let is_upgrade = headers
        .get("upgrade")
        .map(|v| v.to_ascii_lowercase().contains("websocket"))
        .unwrap_or(false);

    if is_upgrade {
        serve_websocket(stream, &target, &headers)
    } else {
        static_files::serve(&mut stream, &method, &target, &web_root)
    }
}

/// Read bytes until the end of the HTTP header block (`\r\n\r\n`). Reads a byte
/// at a time so we never consume WebSocket frame bytes that follow.
fn read_request_head(stream: &mut TcpStream) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::with_capacity(1024);
    let mut byte = [0u8; 1];
    while stream.read(&mut byte)? == 1 {
        buf.push(byte[0]);
        if buf.len() >= 4 && &buf[buf.len() - 4..] == b"\r\n\r\n" {
            break;
        }
        if buf.len() > 64 * 1024 {
            break;
        }
    }
    Ok(buf)
}

fn parse_request_head(head: &[u8]) -> Option<(String, String, HashMap<String, String>)> {
    let text = String::from_utf8_lossy(head);
    let mut lines = text.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Some((method, target, headers))
}

// ---------------------------------------------------------------------------
// WebSocket session
// ---------------------------------------------------------------------------

fn serve_websocket(
    mut stream: TcpStream,
    target: &str,
    headers: &HashMap<String, String>,
) -> std::io::Result<()> {
    let key = match headers.get("sec-websocket-key") {
        Some(k) => k.clone(),
        None => return Ok(()),
    };
    let accept = derive_accept_key(key.as_bytes());
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Accept: {}\r\n\r\n",
        accept
    );
    stream.write_all(response.as_bytes())?;

    // Poll reads so we can interleave draining the outgoing channel.
    stream.set_read_timeout(Some(Duration::from_millis(50)))?;
    let mut ws = WebSocket::from_raw_socket(stream, Role::Server, None);

    let (tx, rx) = sync_channel::<ServerMessage>(1024);
    let mut session = Session::new(ChannelEmit { tx });

    // Auto-start only when a `source` query param is given (legacy direct-URL
    // use). The current frontend opens the channel to `/` and sends an explicit
    // `start` frame, so device/process listing works before streaming begins.
    let query = parse_query(target);
    if let Some(source) = query.get("source").cloned() {
        session.start(
            source,
            query.get("device").cloned(),
            query.get("pid").cloned(),
            query.get("path").cloned(),
        );
    }

    loop {
        match ws.read() {
            Ok(Message::Text(text)) => {
                if let Ok(cm) = serde_json::from_str::<ClientMessage>(&text) {
                    session.handle(cm);
                }
            }
            Ok(Message::Ping(p)) => {
                let _ = ws.send(Message::Pong(p));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(_) => break,
        }

        // Drain everything the source threads produced.
        let mut wrote = false;
        while let Ok(msg) = rx.try_recv() {
            match serde_json::to_string(&msg) {
                Ok(json) => {
                    if ws.send(Message::Text(json)).is_err() {
                        return Ok(());
                    }
                    wrote = true;
                }
                Err(_) => {}
            }
        }
        let _ = wrote;
    }
    Ok(())
}

/// Parse `path?a=b&c=d` into a map with minimal percent-decoding.
fn parse_query(target: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some((_, qs)) = target.split_once('?') {
        for pair in qs.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                map.insert(k.to_string(), percent_decode(v));
            }
        }
    }
    map
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push((h * 16 + l) as u8);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

// Re-export so static_files can reuse the helper.
pub(crate) fn strip_query(target: &str) -> &str {
    target.split('?').next().unwrap_or(target)
}

pub(crate) fn safe_join(root: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(url_path);
    let rel = decoded.trim_start_matches('/');
    let candidate = root.join(rel);
    let canon_root = root.canonicalize().ok()?;
    let canon = candidate.canonicalize().ok()?;
    if canon.starts_with(&canon_root) {
        Some(canon)
    } else {
        None
    }
}
