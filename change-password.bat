@echo off
REM Run the interactive password change helper. Double-click to launch.
cd /d "%~dp0backend"
node change-password.js
echo.
pause
