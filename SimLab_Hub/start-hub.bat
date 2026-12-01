@echo off
title SimLab Hub
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0hub.ps1"
echo.
echo The hub stopped. Press a key to close this window.
pause >nul
