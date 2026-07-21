# LogNote Web

Cross-platform Web build of LogNote — a real-time Android logcat analyzer with dual-pane virtual scrolling, regex/keyword filtering, and a particle background.

## What's inside

```
lognote-web/
├── lognote-server       # Rust sidecar: HTTP static host + WebSocket log stream
├── web/                 # Frontend (HTML/CSS/JS, no build step)
├── start.sh             # macOS / Linux launcher
├── start.bat            # Windows launcher
└── README.md
```

## Quick start

### macOS / Linux

```bash
chmod +x start.sh
./start.sh
```

### Windows

Double-click `start.bat`, or from a Command Prompt:

```cmd
start.bat
```

The sidecar starts on `http://127.0.0.1:18733` and opens the browser automatically. Override the port with `PORT=8080 ./start.sh` (or `set PORT=8080` on Windows).

Press **Ctrl-C** (or close the window on Windows) to stop.

## Data sources

Once the UI is open, pick a source from the top bar:

- **Simulate** — generates synthetic logcat traffic for demos (no device needed).
- **File** — parse a local `.log` / `.txt` file.
- **ADB** — stream from a connected Android device (requires `adb` in PATH).

## Notes

- The sidecar binary is built for the platform you downloaded for. Cross-platform builds (Windows / Linux / other macOS architectures) are produced by the GitHub Actions workflow in `.github/workflows/release.yml`.
- The sidecar binds to `127.0.0.1` only — it is not exposed to the network.
- Frontend assets in `web/` are served directly from disk; edits take effect on the next browser refresh.
- To rebuild this package on another platform, see the "Cross-platform builds" section in the parent `dist/README.md`.
