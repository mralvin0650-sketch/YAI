@echo off
setlocal EnableExtensions
title REFEREE-0
cd /d "%~dp0"

echo.
echo  ========================================
echo            REFEREE-0 STARTER
echo  ========================================
echo.

if exist "server.mjs" goto check_public
echo [CANNOT START] server.mjs was not found.
echo.
echo Do not run this file from inside the ZIP preview.
echo Right-click the ZIP, choose "Extract All", then run
echo start-windows.bat from the extracted folder.
echo.
pause
exit /b 1

:check_public
if exist "public\index.html" goto check_node
echo [CANNOT START] public\index.html was not found.
echo Extract every file into the same folder and try again.
echo.
pause
exit /b 1

:check_node
where node >nul 2>nul
if not errorlevel 1 goto check_node_version
echo [CANNOT START] Node.js 20 or newer is not installed.
echo Download it from https://nodejs.org/
echo Install Node.js, then run this file again.
echo.
pause
exit /b 1

:check_node_version
set "NODE_MAJOR="
for /f "tokens=1 delims=." %%V in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR goto node_version_error
if %NODE_MAJOR% GEQ 20 goto prepare_env

:node_version_error
echo [CANNOT START] Node.js 20 or newer is required.
echo Current version:
node --version
echo Download it from https://nodejs.org/
echo.
pause
exit /b 1

:prepare_env
if exist ".env" goto run_server
copy /Y ".env.example" ".env" >nul
echo [READY] Created .env. DEMO mode works without API keys.

:run_server
set "REFEREE_PORT="
for /f "delims=" %%P in ('powershell.exe -NoProfile -Command "$used = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port; $p = 4173; while (($used -contains $p) -and ($p -le 4193)) { $p++ }; if ($p -le 4193) { Write-Output $p }"') do set "REFEREE_PORT=%%P"

if defined REFEREE_PORT goto port_ready
echo [CANNOT START] No free port was found between 4173 and 4193.
echo Close an older REFEREE-0 server window and try again.
echo.
pause
exit /b 1

:port_ready
set "PORT=%REFEREE_PORT%"
set "REFEREE_URL=http://127.0.0.1:%REFEREE_PORT%/?pipeline=finer-feasibility-threshold-v7"

echo [STARTING] FINER x LINER evidence pipeline.
echo [PIPELINE] finer-feasibility-threshold-v7
echo [ADDRESS] http://127.0.0.1:%REFEREE_PORT%
if not "%REFEREE_PORT%"=="4173" echo [NOTICE] Port 4173 is already in use. Using port %REFEREE_PORT% to avoid opening an older server.
echo.
echo Keep this window open while using REFEREE-0.
echo Press Ctrl+C in this window to stop the server.
echo.

start "" powershell.exe -NoProfile -WindowStyle Hidden -Command "$status = 'http://127.0.0.1:%REFEREE_PORT%/api/version'; for ($i = 0; $i -lt 40; $i++) { try { $result = Invoke-RestMethod -Uri $status -TimeoutSec 1; if ($result.pipelineVersion -eq 'finer-feasibility-threshold-v7') { Start-Process '%REFEREE_URL%'; exit 0 } } catch {}; Start-Sleep -Milliseconds 250 }; exit 1"
node server.mjs

set "REFEREE_EXIT_CODE=%errorlevel%"
echo.
echo [SERVER STOPPED] Exit code: %REFEREE_EXIT_CODE%
echo Read the error message above. This window will remain open.
echo.
pause
exit /b %REFEREE_EXIT_CODE%
