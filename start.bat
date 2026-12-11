@echo off
setlocal
set "NEFORMAT_LAUNCH_EXIT=0"
cd /d "%~dp0"
if not exist "setup.bat" goto missing_setup
call "%~dp0setup.bat"
if errorlevel 1 goto failed
echo.
echo Open http://127.0.0.1:8000 in your browser.
echo Keep this window open. Press Ctrl+C to stop the server.
echo.
".venv\Scripts\python.exe" -m uvicorn app:app --host 127.0.0.1 --port 8000
if errorlevel 1 goto failed
goto done
:missing_setup
echo ERROR: setup.bat was not found. Extract the complete project archive.
:failed
set "NEFORMAT_LAUNCH_EXIT=1"
echo.
echo The server could not start. Copy or photograph the error messages above.
:done
pause
exit /b %NEFORMAT_LAUNCH_EXIT%
