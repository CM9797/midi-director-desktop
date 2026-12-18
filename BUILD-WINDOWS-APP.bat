@echo off
setlocal EnableExtensions
title Midi Director — Developer Windows Installer Builder

REM ============================================================================
REM DEVELOPER-ONLY BUILD SCRIPT (Excluded from end-user Midi Director Setup.exe)
REM End users NEVER see or run this script — ship only:
REM   release\Midi Director Setup.exe  (plus release\latest.yml for auto-updates)
REM ============================================================================

REM 1. Always switch to this script's own folder (prevents C:\Windows\System32 ENOENT)
cd /d "%~dp0"

echo.
echo ============================================================================
echo   MIDI DIRECTOR — DEVELOPER WINDOWS INSTALLER BUILDER (NSIS + AUTO-UPDATER)
echo ============================================================================
echo   Project Folder: %CD%
echo.

REM ============================================================================
REM PRE-BUILD VERIFICATION: Native Windows Virtual MIDI Driver Binaries
REM Checks for teVirtualMIDI64.dll and teVirtualMIDISetup.exe in resources\drivers
REM ============================================================================
set "MISSING_DRIVER_FILES=0"
if not exist "resources\drivers\teVirtualMIDI64.dll" set "MISSING_DRIVER_FILES=1"
if not exist "resources\drivers\teVirtualMIDISetup.exe" set "MISSING_DRIVER_FILES=1"

if "%MISSING_DRIVER_FILES%"=="1" (
    echo ============================================================================
    echo   [WARNING] NATIVE WINDOWS VIRTUAL MIDI DRIVER BINARIES MISSING!
    echo ============================================================================
    if not exist "resources\drivers\teVirtualMIDI64.dll" (
        echo   MISSING: resources\drivers\teVirtualMIDI64.dll
    )
    if not exist "resources\drivers\teVirtualMIDISetup.exe" (
        echo   MISSING: resources\drivers\teVirtualMIDISetup.exe
    )
    echo.
    echo   Without these files from the Tobias Erichsen teVirtualMIDI SDK, the
    echo   built installer will fall back to loopMIDI / jzz instead of spawning
    echo   built-in "Midi Director Out" and "Midi Director In" WinMM ports.
    echo   See resources\drivers\README.txt for exact placement instructions.
    echo ============================================================================
    echo.
    choice /C YN /M "Continue building Midi Director Setup.exe without bundled driver binaries"
    if errorlevel 2 (
        echo Build paused so you can place teVirtualMIDI64.dll and teVirtualMIDISetup.exe into resources\drivers\.
        pause
        exit /b 1
    )
    echo.
) else (
    echo [OK] Verified native WinMM virtual MIDI driver binaries in resources\drivers\:
    echo      - resources\drivers\teVirtualMIDI64.dll
    echo      - resources\drivers\teVirtualMIDISetup.exe
    echo.
)

if not exist "package.json" (
    echo [ERROR] package.json was not found in "%CD%".
    echo Make sure BUILD-WINDOWS-APP.bat sits inside the Midi Director project root.
    pause
    exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js 20 LTS or newer is required on this developer machine.
    echo Download it from https://nodejs.org/ and re-run this script.
    pause
    exit /b 1
)

echo [1/5] Checking optional bundled Android companion APK...
if exist "assets\mobile\MidiDirector.apk" (
    echo       Found assets\mobile\MidiDirector.apk — will be bundled inside Setup.exe!
) else (
    echo       Note: assets\mobile\MidiDirector.apk not found yet.
    echo       (Optional: run BUILD-ANDROID-APK.bat first to bundle the Android .apk inside Setup.exe.)
)

echo.
echo [2/5] Installing dependencies (pure JS MIDI stack + koffi FFI, zero node-gyp)...
call npm.cmd install --legacy-peer-deps
if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and retry.
    pause
    exit /b 1
)

echo.
echo [3/5] Cleaning stale build outputs (dist, dist-electron, release)...
if exist "dist" rmdir /s /q "dist"
if exist "dist-electron" rmdir /s /q "dist-electron"
if exist "release" rmdir /s /q "release"

echo.
echo [4/5] Compiling React UI + Electron Main Process & Preload Bridge...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Vite frontend build failed.
    pause
    exit /b 1
)

call npm.cmd run build:electron
if errorlevel 1 (
    echo [ERROR] Electron bundle build failed.
    pause
    exit /b 1
)

echo.
echo [5/5] Packaging standalone Windows NSIS installer (Midi Director Setup.exe + latest.yml)...
call npm.cmd run dist
if errorlevel 1 (
    echo [ERROR] electron-builder packaging failed.
    pause
    exit /b 1
)

echo.
echo ============================================================================
echo   BUILD COMPLETE!
echo   End-User Installer : release\Midi Director Setup.exe
echo   Auto-Updater Feed  : release\latest.yml
echo ============================================================================
echo   Share ONLY "Midi Director Setup.exe" with church/theater booth users.
echo   Upload both files to GitHub Releases (or your update server) for 1-click auto-updates.
echo.

if exist "release" (
    start "" explorer "%CD%\release"
)
pause
exit /b 0
