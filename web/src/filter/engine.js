import { LEVELS, KEYWORD_COLORS } from "../protocol.js";
import { esc } from "../util.js";

/**
 * Holds the current filter criteria and answers `matches`/`highlight`. Search
 * terms are compiled once (on change) rather than per row. Both panes share one
 * engine; the filtered pane applies it, the all pane only uses `highlight`.
 */
export class FilterEngine {
  constructor() {
    this.query = "";
    this.mode = "plain"; // "plain" | "regex"
    this.caseSensitive = false;
    this.tagFilter = "";
    this.pidFilter = "";
    this.selectedPid = "";
    this.activeLevels = new Set(LEVELS);
    this.color = "#a78bff";

    // Compiled artifacts.
    this._keywords = [];
    this._keywordColors = [];
    this._regex = null;
    this._regexAlts = [];
    this._regexColors = [];
    this._altRes = [];
  }

  compile() {
    this._keywords = [];
    this._keywordColors = [];
    this._regex = null;
    this._regexAlts = [];
    this._regexColors = [];
    this._altRes = [];
    if (!this.query) return;
    if (this.mode === "regex") {
      try {
        const re = new RegExp(this.query, this.caseSensitive ? "g" : "gi");
        // A regex that matches the empty string (an incomplete pattern like
        // `foo|`, or degenerate ones like `.*`) matches at EVERY character
        // boundary: the filtered pane fills with everything and the global
        // highlight replace injects a <mark> between every pair of characters,
        // freezing the UI. Treat such patterns as not-yet-active, same as a
        // syntactically invalid regex.
        this._regex = re.test("") ? null : re;
      } catch (_) {
        this._regex = null;
      }
      if (this._regex) {
        this._regexAlts = this.query.split(/\|/).map((s) => s.trim()).filter(Boolean);
        this._regexColors = this._regexAlts.map((_, i) => KEYWORD_COLORS[i % KEYWORD_COLORS.length]);
        // Precompile the per-alternative regexes used to pick highlight colors.
        // Building them inside the replace callback (per match, per row, ~25
        // renders/s during live capture) was a major source of regex-mode lag.
        this._altRes = this._regexAlts.map((alt) => {
          try {
            return new RegExp(alt, this.caseSensitive ? "" : "i");
          } catch (_) {
            return null;
          }
        });
      }
    } else {
      this._keywords = this.query.split(/\s+/).filter(Boolean);
      this._keywordColors = this._keywords.map((_, i) => KEYWORD_COLORS[i % KEYWORD_COLORS.length]);
    }
  }

  /** @param {LogEntry} e */
  matches(e) {
    if (!e.none && !this.activeLevels.has(e.level)) return false;
    if (this.query) {
      if (this.mode === "regex" && this._regex) {
        this._regex.lastIndex = 0;
        if (!this._regex.test(e.raw || e.msg || "")) return false;
      } else if (this._keywords.length) {
        const hay = this.caseSensitive ? e.raw || "" : (e.raw || "").toLowerCase();
        for (const kw of this._keywords) {
          const k = this.caseSensitive ? kw : kw.toLowerCase();
          if (!hay.includes(k)) return false;
        }
      }
    }
    if (this.tagFilter && !e.none && !e.tag.toLowerCase().includes(this.tagFilter.toLowerCase())) return false;
    if (this.pidFilter && !e.none && e.pid !== this.pidFilter) return false;
    if (this.selectedPid && !e.none && e.pid !== this.selectedPid) return false;
    return true;
  }

  /** Escape `text` and wrap search hits in colored <mark> spans. */
  highlight(text) {
    const safe = esc(text);
    if (!this.query) return safe;
    if (this.mode === "regex" && this._regex) {
      try {
        this._regex.lastIndex = 0;
        return safe.replace(this._regex, (match) => {
          if (!match) return match; // never wrap empty matches
          let color = this._regexColors[0] || this.color;
          for (let i = 0; i < this._altRes.length; i++) {
            const re = this._altRes[i];
            if (re && re.test(match)) {
              color = this._regexColors[i];
              break;
            }
          }
          return `<mark class="hl" style="background:${color}33;box-shadow:0 0 0 1px ${color}66">${match}</mark>`;
        });
      } catch (_) {
        return safe;
      }
    }
    if (!this._keywords.length) return safe;
    let result = safe;
    for (let i = 0; i < this._keywords.length; i++) {
      const kw = this._keywords[i];
      if (!kw) continue;
      const c = this._keywordColors[i] || this.color;
      const q = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      try {
        result = result.replace(
          new RegExp(`(${q})`, this.caseSensitive ? "g" : "gi"),
          `<mark class="hl" style="background:${c}33;box-shadow:0 0 0 1px ${c}66">$1</mark>`
        );
      } catch (_) {}
    }
    return result;
  }
}
