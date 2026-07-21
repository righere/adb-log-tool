# LogNote — macOS Desktop App

Native Tauri desktop app for macOS (Apple Silicon / arm64).

## Install

1. Double-click `LogNote_0.1.0_aarch64.dmg` to mount.
2. Drag `LogNote.app` into `/Applications`.
3. Launch from Launchpad / Spotlight. First launch may require right-click → **Open** (or `xattr -cr /Applications/LogNote.app`) to clear the "unverified developer" Gatekeeper warning.

## Features

- **Three sources**: live `adb` (device/emulator), local logcat file, built-in simulator.
- **Dual pane**: full log on the left, filtered results on the right. Click any filtered row to jump-and-flash the matching row in the full log.
- **Virtual scrolling**: only the visible window is rendered; memory stays flat regardless of capture length.
- **Filter**: keyword (space = AND), regex, case-sensitive toggle, level chips, tag / pid filter; filter presets are saved.
- **Ring-buffer cap**: configurable (default 5000, 100–50000); when full the oldest lines are dropped while capture continues.
- **Offline**: no network calls, no CDN.

## Requirements

- macOS 11 (Big Sur) or later, Apple Silicon (arm64).
- For `adb` source: Android Platform Tools installed, `adb` in `PATH`, device with USB debugging enabled.

## Cross-platform builds

Tauri cannot cross-compile. Windows / Linux / Intel-Mac builds must run on their respective hosts. The repo's `.github/workflows/release.yml` matrix workflow handles this in CI.

Local rebuild on this Mac:

```bash
npm install
DEVELOPER_DIR=/Library/Developer/CommandLineTools npm run build
# → target/release/bundle/dmg/LogNote_<ver>_aarch64.dmg
```
