//! Thin wasm-bindgen surface over `lognote_core::parse`. This is the *only*
//! frontend parser (the old JS `parseLineJs` duplicate is gone) and is used for
//! locally opened files; the live stream arrives already parsed from the
//! backend.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use lognote_core::parse;

/// Serialize to a plain JS value (JSON-compatible: `u64` becomes a JS number,
/// not a BigInt, so `entry.num` stays usable as a Map key / array index).
fn to_js<T: Serialize>(value: &T) -> JsValue {
    let serializer = serde_wasm_bindgen::Serializer::json_compatible();
    value.serialize(&serializer).unwrap_or(JsValue::NULL)
}

/// Parse one line. Returns the entry object, or `null` for blank input.
#[wasm_bindgen]
pub fn parse_line(num: u32, line: &str) -> JsValue {
    match parse::parse_line(num as u64, line) {
        Some(entry) => to_js(&entry),
        None => JsValue::NULL,
    }
}

/// Parse a whole text blob into an array of entries with sequential `num`s.
#[wasm_bindgen]
pub fn parse_batch(text: &str) -> JsValue {
    to_js(&parse::parse_batch(text))
}
