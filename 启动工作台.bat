@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting Role Prompt Guider v1 ...
python "角色提示词引导器\workspace_server.py"
if errorlevel 1 (
  echo.
  echo [ERROR] Start failed. Check that Python 3.9+ is installed and available in PATH.
  pause
)