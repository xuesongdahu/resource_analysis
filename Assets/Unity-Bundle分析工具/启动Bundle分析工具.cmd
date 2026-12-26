@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)
set "OPEN_BROWSER=1"
node server.cjs
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
