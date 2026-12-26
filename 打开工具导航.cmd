@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18+ is required for automatic tool startup.
  echo Opening offline navigation instead.
  start "" "%~dp0ToolMap\index.html"
  pause
  exit /b 1
)
set "TOOLMAP_OPEN_BROWSER=1"
node "Assets\development\scripts\navigation-server.cjs"
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
