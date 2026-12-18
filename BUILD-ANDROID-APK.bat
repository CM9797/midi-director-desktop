@echo off
setlocal EnableExtensions
title Midi Director — Developer Native Android .APK Builder (Capacitor)

REM ============================================================================
REM DEVELOPER-ONLY ANDROID BUILD SCRIPT (Excluded from Midi Director Setup.exe)
REM Compiles MidiDirector.apk via Capacitor + Gradle and copies it into:
REM   assets\mobile\MidiDirector.apk   (bundled into Midi Director Setup.exe)
REM   public\downloads\MidiDirector.apk (served in local web dev mode)
REM End users download the .apk directly over booth Wi-Fi via QR code on port 8080!
REM ============================================================================

REM 1. Always switch to this script's own folder (prevents C:\Windows\System32 ENOENT)
cd /d "%~dp0"

echo.
echo ============================================================================
echo   MIDI DIRECTOR — DEVELOPER ANDROID .APK BUILDER (CAPACITOR + GRADLE)
echo ============================================================================
echo   Project Folder: %CD%
echo.

if not exist "package.json" (
    echo [ERROR] package.json not found in "%CD%".
    pause
    exit /b 1
)

if not exist "capacitor.config.json" (
    echo [ERROR] capacitor.config.json not found in "%CD%".
    pause
    exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js 20 LTS or newer is required on this developer PC.
    pause
    exit /b 1
)

where java >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Java JDK 17+ was not found in PATH.
    echo Install Android Studio (includes OpenJDK) or Eclipse Temurin JDK 17, then re-run.
    pause
    exit /b 1
)

if "%ANDROID_HOME%"=="" (
    if exist "%LOCALAPPDATA%\Android\Sdk" (
        set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
        set "ANDROID_SDK_ROOT=%LOCALAPPDATA%\Android\Sdk"
    )
)

if "%ANDROID_HOME%"=="" (
    echo [ERROR] Android SDK was not found.
    echo Install Android Studio and open SDK Manager once so %%LOCALAPPDATA%%\Android\Sdk is created.
    pause
    exit /b 1
)

echo [1/6] Installing Node & Capacitor dependencies...
call npm.cmd install --legacy-peer-deps
if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
)

echo.
echo [2/6] Building production mobile web bundle (dist/)...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Vite build failed.
    pause
    exit /b 1
)

echo.
echo [3/6] Initializing / syncing Capacitor Android project...
if not exist "android" (
    call npx.cmd cap add android
    if errorlevel 1 (
        echo [ERROR] Failed to initialize Capacitor Android project.
        pause
        exit /b 1
    )
)

call npx.cmd cap sync android
if errorlevel 1 (
    echo [ERROR] Capacitor sync failed.
    pause
    exit /b 1
)

echo.
echo [4/6] Enabling local booth Wi-Fi cleartext HTTP/WebSocket traffic in AndroidManifest.xml...
node -e "const fs=require('fs');const p='android/app/src/main/AndroidManifest.xml';if(fs.existsSync(p)){let xml=fs.readFileSync(p,'utf8');if(!xml.includes('usesCleartextTraffic')){xml=xml.replace('<application','<application android:usesCleartextTraffic=\"true\"');fs.writeFileSync(p,xml,'utf8');console.log('       Patched AndroidManifest.xml for local booth LAN access.');}}"
if errorlevel 1 (
    echo [ERROR] Failed to update AndroidManifest.xml.
    pause
    exit /b 1
)

echo.
echo [5/6] Compiling native Android APK via Gradle (assembleDebug)...
pushd android
call gradlew.bat assembleDebug
set "GRADLE_EXIT=%ERRORLEVEL%"
popd
if not "%GRADLE_EXIT%"=="0" (
    echo [ERROR] Gradle APK compilation failed. Verify Android SDK Platform Tools and JDK 17+.
    pause
    exit /b 1
)

set "APK_SOURCE=android\app\build\outputs\apk\debug\app-debug.apk"
if not exist "%APK_SOURCE%" (
    echo [ERROR] Expected APK not found at %APK_SOURCE%.
    pause
    exit /b 1
)

echo.
echo [6/6] Copying compiled APK into assets\mobile\MidiDirector.apk...
if not exist "assets\mobile" mkdir "assets\mobile"
if not exist "public\downloads" mkdir "public\downloads"
copy /Y "%APK_SOURCE%" "assets\mobile\MidiDirector.apk" >nul
copy /Y "%APK_SOURCE%" "public\downloads\MidiDirector.apk" >nul

echo.
echo ============================================================================
echo   SUCCESS! Native Android APK built and ready for local Wi-Fi distribution:
echo     - assets\mobile\MidiDirector.apk    (bundled inside Midi Director Setup.exe)
echo     - public\downloads\MidiDirector.apk (served on http://[PC-IP]:8080/download/MidiDirector.apk)
echo ============================================================================
echo   Next: Run BUILD-WINDOWS-APP.bat so Midi Director Setup.exe bundles this APK!
echo.
pause
exit /b 0
