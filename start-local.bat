@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if not exist "%~dp0scripts\start-local.ps1" (
  echo ERROR: scripts\start-local.ps1 was not found. Extract the full project archive first.
  pause
  exit /b 1
)
echo ============================================================
echo CAMPUS - LOCAL NETWORK STARTUP
echo Checks Node.js, dependencies, .env, HTTPS, Caddy, LiveKit,
echo firewall rules and prevents duplicate server processes.
echo ============================================================
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-local.ps1"
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" echo Campus stopped with an error. Read the diagnostic message above.
pause
exit /b %EXIT_CODE%
