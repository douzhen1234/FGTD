@echo off
REM ============================================================================
REM  FGTD - Windows Development Startup Script
REM  Launches React (localhost:3000) + Electron + Flask Backend (127.0.0.1:5000).
REM ============================================================================
cd /d "%~dp0"

REM Optional NCBI API key from system environment (unlocks up to 10 req/s;
REM when unset, backend runs safely in <= 2.8 req/s standard mode).
if "%FGTD_NCBI_API_KEY%"=="" (
    echo [FGTD] FGTD_NCBI_API_KEY = ^(not set - using ^<=2.8 req/s standard mode^)
) else (
    echo [FGTD] FGTD_NCBI_API_KEY = ^(configured from environment^)
)

REM Prevent opening an external browser: the UI renders inside Electron.
set BROWSER=none

echo [FGTD] Starting FGTD development environment... ^(Ctrl+C to stop^)
call npm start
