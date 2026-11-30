@echo off
rem Builds NEXUS AI for Windows: Setup .exe, .msi and portable .exe into the "release" folder.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 20 or newer from https://nodejs.org and run this again.
  pause
  exit /b 1
)
where pnpm >nul 2>nul
if errorlevel 1 (
  echo Installing pnpm...
  call npm install -g pnpm || goto :fail
)

echo.
echo [1/3] Installing dependencies...
call pnpm install || goto :fail

echo.
echo [2/3] Compiling the app...
call pnpm run electron:build || goto :fail

echo.
echo [3/3] Packaging Setup .exe, .msi and portable .exe (first run downloads the packaging tools)...
call pnpm exec electron-builder --win --x64 || goto :fail

echo.
echo Done. Your installers are in: %~dp0release
start "" "%~dp0release"
pause
exit /b 0

:fail
echo.
echo Build failed. Scroll up for the first error message.
pause
exit /b 1
