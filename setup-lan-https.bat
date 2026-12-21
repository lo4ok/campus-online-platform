@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-lan-https.ps1"
if errorlevel 1 ( echo HTTPS setup failed. & pause & exit /b 1 )
echo.
echo HTTPS setup complete. Read README-HTTPS-ANDROID.md.
pause
