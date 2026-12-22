@echo off
title Benefits workspace
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Benefits workspace needs Node.js, which is free and not on this computer yet.
  echo.
  echo 1. Install the LTS version from https://nodejs.org
  echo 2. Open this file again.
  echo.
  pause
  exit /b 1
)
node dev\server.mjs --open
pause
