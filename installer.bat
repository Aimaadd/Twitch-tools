@echo off
title Twitch Overlay - Installeur ^& Mises a jour
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\installer.ps1" %*
echo.
pause
