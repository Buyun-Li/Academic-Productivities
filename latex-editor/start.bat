@echo off
title Folio
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Folio needs Node.js. Opening the download page: install the "LTS" version,
  echo   then double-click start.bat again.
  start "" "https://nodejs.org/en/download"
  echo.
  pause
  exit /b 1
)

rem Use the system proxy settings (if any) for downloads such as LanguageTool.
set NODE_USE_ENV_PROXY=1

node scripts\ensure-deps.js
if errorlevel 1 ( pause & exit /b 1 )

call npm start
echo.
echo   Folio has stopped.
pause
