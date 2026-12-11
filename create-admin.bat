@echo off
setlocal
cd /d "%~dp0"
if not exist "setup.bat" goto missing_setup
call "%~dp0setup.bat"
if errorlevel 1 goto done
".venv\Scripts\python.exe" manage.py create-admin
goto done
:missing_setup
echo ERROR: setup.bat was not found. Extract the complete project archive.
:done
pause
