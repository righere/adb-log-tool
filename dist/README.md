# LogNote Distribution

Pre-built packages for LogNote — a real-time Android logcat analyzer with dual-pane virtual scrolling, regex/keyword filtering, and a particle background.

## Packages

### Web (`lognote-web/` or `lognote-web-macos-arm64.zip`)

A standalone Web build: a Rust sidecar hosts the frontend over HTTP and streams parsed logs via WebSocket. Works on any platform that has the sidecar binary.

- **macOS / Linux**: `chmod +x start.sh && ./start.sh`
- **Windows**: double-click `start.bat`

Opens `http://127.0.0.1:18733` automatically. Override with `PORT=8080 ./start.sh`.

The sidecar binary is platform-specific. Cross-platform builds (Windows / Linux / Intel Mac) are produced by the GitHub Actions workflow in `.github/workflows/release.yml`.

### Desktop App (`app/macos/`)

Native Tauri desktop app for macOS (Apple Silicon). Double-click the `.dmg` to install, then launch `LogNote` from Applications.

## Cross-platform builds

Tauri cannot cross-compile — a macOS host builds macOS, a Windows host builds Windows, etc. The repo includes `.github/workflows/release.yml` which runs a matrix build on macOS (arm64 + x64), Windows, and Ubuntu, producing:

- sidecar zip per platform (`lognote-web-<platform>.zip`)
- Tauri app bundle per platform (`.dmg` / `.msi` / `.deb`)

### Build on macOS

```bash
# Web sidecar
cargo build -p lognote-server --release
# Tauri desktop (if Xcode license not accepted, prefix with DEVELOPER_DIR=/Library/Developer/CommandLineTools)
npm install
npm run build
```

### Build on Windows

One-time environment setup:

1. **Rust toolchain** — download `rustup-init.exe` from <https://rustup.rs>.
2. **Node.js** — LTS from <https://nodejs.org> (20.x+), tick "Add to PATH" during install.
3. **wasm-pack** (for the Web WASM build):
   ```powershell
   cargo install wasm-pack
   ```
4. **Visual Studio Build Tools** (MSVC linker required by Tauri) — install the "Desktop development with C++" workload from [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/). rustup usually prompts for this automatically.

Clone the repo, then:

```powershell
# Web sidecar
cargo build -p lognote-server --release
#  → target\release\lognote-server.exe

# Package the Web build
mkdir dist\lognote-web-windows-x64
copy target\release\lognote-server.exe dist\lognote-web-windows-x64\
xcopy /E /I web dist\lognote-web-windows-x64\web
copy dist\lognote-web\start.bat dist\lognote-web-windows-x64\
copy dist\lognote-web\README.md  dist\lognote-web-windows-x64\
# Users double-click start.bat → http://127.0.0.1:18733

# Tauri desktop
npm install
npm run build
#  → target\release\bundle\nsis\LogNote_0.1.0_x64-setup.exe
#  → target\release\bundle\msi\LogNote_0.1.0_x64-EN-US.msi
```

#### Common Windows issues

| Symptom | Fix |
|---------|-----|
| `cargo build` fails with missing MSVC linker | Install "Desktop development with C++" workload in VS Build Tools |
| `wasm-pack build` reports LLVM errors | Reinstall: `cargo install wasm-pack --force` |
| `npm run build` can't find `tauri` | Run `npm install` first, or use `npx tauri build` |
| Generated MSI/EXE won't launch | Windows Defender may flag unsigned binaries; right-click → "Run as administrator" |

### Build on Linux

```bash
# Web sidecar
cargo build -p lognote-server --release
# Tauri desktop (requires libwebkit2gtk, libgtk-3, libappindicator, etc. — see Tauri docs)
npm install
npm run build
```

### Release via CI

Push a `v*` tag to trigger the matrix build and download all artifacts from the Actions page:

```bash
git tag v0.1.0
git push origin v0.1.0
```
