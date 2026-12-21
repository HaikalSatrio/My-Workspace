@echo off
setlocal
title Workspace
chcp 65001 >nul
set "PATH=%~dp0github\bin;%PATH%"
where node >nul 2>&1 || (echo Instal Node.js 24 dahulu. & pause & exit /b 1)
start "Workspace" /min node "%~dp0desktop.mjs" "%~1"
