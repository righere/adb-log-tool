@echo off
rem LogNote Web sidecar launcher (Windows).
rem Starts the HTTP + WebSocket sidecar and opens the browser.
rem Close the window (or Ctrl-C) to stop.

cd /d "%~dp0"
if "%PORT%"=="" set PORT=18733

echo LogNote Web  ^>^>  http://127.0.0.1:%PORT%
start "" /B cmd /c "timeout /t 1 /nobreak >nul & start http://127.0.0.1:%PORT%"

lognote-server.exe
