@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Please install Node.js 22 or later from https://nodejs.org & pause & exit /b 1)
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:4173"
node server.mjs
pause
