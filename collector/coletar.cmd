@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
    echo Instale o Node.js 22 ou superior e execute novamente.
    exit /b 1
)
for /f %%i in ('node -p "Date.now()"') do set "TOKENSIGHT_STARTED_MS=%%i"
if not exist "node_modules\.package-lock.json" (
    echo Preparando a dependencia local do coletor...
    call npm.cmd ci --no-audit --no-fund
    if errorlevel 1 exit /b 1
)
set "TOKENSIGHT_RESTART_SECONDS=5"
:coletar
node coletor.mjs %*
set "TOKENSIGHT_STATUS=%errorlevel%"
if not "%TOKENSIGHT_STATUS%"=="2" exit /b %TOKENSIGHT_STATUS%
echo O coletor sera reaberto em %TOKENSIGHT_RESTART_SECONDS% segundos. Ctrl+C encerra.
timeout /t %TOKENSIGHT_RESTART_SECONDS% /nobreak >nul
if errorlevel 1 exit /b 2
if %TOKENSIGHT_RESTART_SECONDS% LSS 60 set /a "TOKENSIGHT_RESTART_SECONDS*=2"
if %TOKENSIGHT_RESTART_SECONDS% GTR 60 set "TOKENSIGHT_RESTART_SECONDS=60"
for /f %%i in ('node -p "Date.now()"') do set "TOKENSIGHT_STARTED_MS=%%i"
goto coletar
