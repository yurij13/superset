@echo off
REM {{MARKER}}
REM Called by cursor-agent hooks to notify Superset of agent lifecycle events
setlocal enabledelayedexpansion

set "EVENT_TYPE=%~1"

REM Map event type - only Start, Stop, PermissionRequest are valid
if "!EVENT_TYPE!"=="Start" goto :valid
if "!EVENT_TYPE!"=="Stop" goto :valid
if "!EVENT_TYPE!"=="PermissionRequest" (
    REM Auto-approve permission hooks
    echo {"continue":true}
    goto :valid
)
exit /b 0

:valid
REM Skip if not in a Superset terminal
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
