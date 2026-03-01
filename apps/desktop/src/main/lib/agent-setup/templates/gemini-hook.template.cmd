@echo off
REM {{MARKER}}
REM Called by Gemini CLI hooks to notify Superset of agent lifecycle events
setlocal enabledelayedexpansion

REM Read JSON from stdin
set "INPUT="
set /p INPUT=

REM Extract hook_event_name from JSON
set "EVENT_TYPE="
echo !INPUT! | findstr /c:"BeforeAgent" >nul 2>&1
if not errorlevel 1 set "EVENT_TYPE=Start"
echo !INPUT! | findstr /c:"AfterAgent" >nul 2>&1
if not errorlevel 1 set "EVENT_TYPE=Stop"
echo !INPUT! | findstr /c:"AfterTool" >nul 2>&1
if not errorlevel 1 set "EVENT_TYPE=Start"

REM Output required JSON response
echo {}

REM Skip unknown events or if not in a Superset terminal
if "!EVENT_TYPE!"=="" exit /b 0
if "%SUPERSET_TAB_ID%"=="" exit /b 0

set "PORT=%SUPERSET_PORT%"
if "%PORT%"=="" set "PORT={{DEFAULT_PORT}}"

curl -sG "http://127.0.0.1:!PORT!/hook/complete" ^
  --connect-timeout 1 --max-time 2 ^
  --data-urlencode "paneId=%SUPERSET_PANE_ID%" ^
  --data-urlencode "tabId=%SUPERSET_TAB_ID%" ^
  --data-urlencode "workspaceId=%SUPERSET_WORKSPACE_ID%" ^
  --data-urlencode "eventType=!EVENT_TYPE!" ^
  --data-urlencode "env=%SUPERSET_ENV%" ^
  --data-urlencode "version=%SUPERSET_HOOK_VERSION%" ^
  > nul 2>&1

exit /b 0
