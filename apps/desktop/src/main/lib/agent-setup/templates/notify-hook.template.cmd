@echo off
REM {{MARKER}}
REM Called by CLI agents (Claude Code, Codex, etc.) when they complete or need input
setlocal enabledelayedexpansion

REM Get JSON input from argument
set "INPUT=%~1"

REM Skip if not in a Superset terminal
if "%SUPERSET_TAB_ID%"=="" exit /b 0

REM Extract event type - look for hook_event_name in JSON
set "EVENT_TYPE="
echo !INPUT! | findstr /c:"hook_event_name" >nul 2>&1
if not errorlevel 1 (
    for /f "tokens=4 delims=:,}" %%a in ('echo !INPUT! ^| findstr /r "hook_event_name"') do (
        set "RAW=%%a"
        set "EVENT_TYPE=!RAW:"=!"
        set "EVENT_TYPE=!EVENT_TYPE: =!"
    )
)

REM Fallback: check for Codex "agent-turn-complete" type
if "!EVENT_TYPE!"=="" (
    echo !INPUT! | findstr /c:"agent-turn-complete" >nul 2>&1
    if not errorlevel 1 set "EVENT_TYPE=Stop"
)

REM Map UserPromptSubmit to Start
if "!EVENT_TYPE!"=="UserPromptSubmit" set "EVENT_TYPE=Start"

REM Skip if no event type found
if "!EVENT_TYPE!"=="" exit /b 0

REM Determine port
set "PORT=%SUPERSET_PORT%"
if "%PORT%"=="" set "PORT={{DEFAULT_PORT}}"

REM Send notification via curl (available on Windows 10+)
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
