//! Minimal static file host for the sidecar. Serves the `web/` frontend with
//! correct MIME types and a path-traversal guard.

use std::fs;
use std::io::Write;
use std::net::TcpStream;
use std::path::Path;

use crate::{safe_join, strip_query};

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "wasm" => "application/wasm",
        "json" => "application/json; charset=utf-8",
        "logcat" | "txt" => "text/plain; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn write_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
}

pub fn serve(stream: &mut TcpStream, method: &str, target: &str, root: &Path) -> std::io::Result<()> {
    if method != "GET" && method != "HEAD" {
        write_response(stream, "405 Method Not Allowed", "text/plain; charset=utf-8", b"Method Not Allowed");
        return Ok(());
    }

    let mut url_path = strip_query(target).to_string();
    if url_path == "/" || url_path.is_empty() {
        url_path = "/index.html".to_string();
    }

    let full = match safe_join(root, &url_path) {
        Some(p) => p,
        None => {
            write_response(stream, "403 Forbidden", "text/plain; charset=utf-8", b"Forbidden");
            return Ok(());
        }
    };

    if !full.is_file() {
        write_response(stream, "404 Not Found", "text/plain; charset=utf-8", b"Not found");
        return Ok(());
    }

    match fs::read(&full) {
        Ok(body) => {
            let ct = mime_for(&full);
            if method == "HEAD" {
                write_response(stream, "200 OK", ct, b"");
            } else {
                write_response(stream, "200 OK", ct, &body);
            }
        }
        Err(_) => write_response(stream, "500 Internal Server Error", "text/plain; charset=utf-8", b"Read error"),
    }
    Ok(())
}
