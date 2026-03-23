@echo off
title CYBER RITUAL INITIATED
color 0B

:: Navigate to script folder
cd /d "%~dp0"

:: Kill previous Node processes if any
echo Checking for previous servers...
taskkill /f /im node.exe >nul 2>&1

:: Reset start.txt
echo. > start.txt
echo Reset start.txt [✓]

:: Start server in a new window
start "Cyber Timer Server" cmd /k "node server.js"
echo Server launched [✓]

:: Wait for server to spin up
timeout /t 2 > nul

:: Launch browser view
start http://localhost:5500
echo Timer UI opened [✓]

echo ---
echo Cyber Ritual Boot Complete
exit
