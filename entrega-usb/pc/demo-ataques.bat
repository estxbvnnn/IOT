@echo off
rem Doble clic: demo de ataques contra la Pi (muestra que el cifrado los bloquea).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0demo-ataques.ps1" %*
pause