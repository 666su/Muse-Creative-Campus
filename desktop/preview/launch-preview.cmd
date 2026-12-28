@echo off
setlocal
cd /d "%~dp0"
node "%~dp0launch-preview.mjs" %*
if errorlevel 1 pause
