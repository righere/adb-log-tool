//! Single source of truth for threadtime log parsing. Compiled to native (used
//! by the backend streaming threads) and to wasm (used by the frontend for
//! local file open). The old JS `parseLineJs` duplicate is removed.

use once_cell::sync::Lazy;
use regex::Regex;

use crate::protocol::LogEntry;

// `MM-DD HH:MM:SS.mmm  PID  TID  LEVEL  TAG: message`
static RE_THREADTIME: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d+)\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+(\S+)\s*:\s?(.*)$")
        .expect("threadtime regex")
});

/// Parse a single raw line into a `LogEntry`. Blank lines return `None`.
pub fn parse_line(num: u64, line: &str) -> Option<LogEntry> {
    if line.trim().is_empty() {
        return None;
    }
    if let Some(c) = RE_THREADTIME.captures(line) {
        Some(LogEntry {
            num,
            level: c[5].to_string(),
            time: format!("{} {}", &c[1], &c[2]),
            pid: c[3].to_string(),
            tid: c[4].to_string(),
            tag: c[6].to_string(),
            msg: c[7].to_string(),
            raw: line.to_string(),
            none: false,
        })
    } else {
        Some(LogEntry {
            num,
            level: "NONE".to_string(),
            time: String::new(),
            pid: String::new(),
            tid: String::new(),
            tag: String::new(),
            msg: line.to_string(),
            raw: line.to_string(),
            none: true,
        })
    }
}

/// Parse a whole text blob (e.g. an opened file), assigning sequential `num`s.
pub fn parse_batch(text: &str) -> Vec<LogEntry> {
    let mut out = Vec::new();
    let mut num: u64 = 0;
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(e) = parse_line(num, line) {
            num += 1;
            out.push(e);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_threadtime() {
        let e = parse_line(7, "07-19 20:44:03.123 1234 5678 E ActivityManager: boom").unwrap();
        assert_eq!(e.num, 7);
        assert_eq!(e.level, "E");
        assert_eq!(e.time, "07-19 20:44:03.123");
        assert_eq!(e.pid, "1234");
        assert_eq!(e.tid, "5678");
        assert_eq!(e.tag, "ActivityManager");
        assert_eq!(e.msg, "boom");
        assert!(!e.none);
    }

    #[test]
    fn non_matching_is_none() {
        let e = parse_line(0, "just some free text").unwrap();
        assert!(e.none);
        assert_eq!(e.level, "NONE");
        assert_eq!(e.msg, "just some free text");
    }

    #[test]
    fn blank_is_skipped() {
        assert!(parse_line(0, "   ").is_none());
    }

    #[test]
    fn batch_assigns_sequential_nums() {
        let v = parse_batch("07-19 20:44:03.1 1 2 I T: a\n\n07-19 20:44:03.2 1 2 W T: b\n");
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].num, 0);
        assert_eq!(v[1].num, 1);
        assert_eq!(v[1].level, "W");
    }
}
