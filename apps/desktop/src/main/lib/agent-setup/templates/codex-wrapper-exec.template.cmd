REM Codex notification via notify hook
if not "%SUPERSET_TAB_ID%"=="" if exist "{{NOTIFY_PATH}}" (
    "%REAL_BIN%" -c "notify=[\"{{NOTIFY_PATH}}\"]" %*
    exit /b !errorlevel!
)

"%REAL_BIN%" %*
exit /b !errorlevel!
