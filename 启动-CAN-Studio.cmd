@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem Prefer the portable Node.js shipped under .tooling; fall back to system Node.
set "NODE_DIR=%~dp0.tooling\node-v22.24.0-win-x64"
if exist "%NODE_DIR%\node.exe" set "PATH=%NODE_DIR%;%PATH%"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js was not found. Install Node.js LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

echo Starting CAN Studio (electron-vite dev)...
call npm.cmd run dev
if errorlevel 1 pause
