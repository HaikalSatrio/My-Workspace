@echo off
setlocal
title Astra AI Factory
chcp 65001 >nul
set "PATH=%~dp0github\bin;%PATH%"
where node >nul 2>&1 || (echo Instal Node.js 24 dahulu. & pause & exit /b 1)
node "%~dp0astra.mjs" "%~1"
if errorlevel 1 pause
