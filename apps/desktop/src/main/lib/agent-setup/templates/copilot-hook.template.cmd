@echo off
REM {{MARKER}}
REM Called by GitHub Copilot CLI hooks to notify Superset of agent lifecycle events
setlocal enabledelayedexpansion

REM Event name is passed as %1
set "EVENT_TYPE=%~1"

REM Map Copilot event names to Superset event types
if "!EVENT_TYPE!"=="sessionStart" set "EVENT_TYPE=Start"
if "!EVENT_TYPE!"=="sessionEnd" set "EVENT_TYPE=Stop"
if "!EVENT_TYPE!"=="userPromptSubmitted" set "EVENT_TYPE=Start"
if "!EVENT_TYPE!"=="postToolUse" set "EVENT_TYPE=Start"
if "!EVENT_TYPE!"=="preToolUse" set "EVENT_TYPE=PermissionRequest"

REM Must output valid JSON to avoid blocking the agent
echo {}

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
