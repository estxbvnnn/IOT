@echo off
rem Doble clic: arranca el concentrador en este PC (busca la placa por MAC y elige la Pi o el stack local).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0iniciar-concentrador-pc.ps1" %*
pause
