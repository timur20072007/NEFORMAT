@echo off
setlocal
cd /d "%~dp0"
if not exist "requirements.txt" goto missing_files
if not exist "app.py" goto missing_files
if exist ".venv\Scripts\python.exe" goto check_pip
echo Creating Python environment...
where py >nul 2>&1
if errorlevel 1 goto use_python
py -3 -m venv .venv
goto check_environment
:use_python
python -m venv .venv
:check_environment
if errorlevel 1 goto environment_error
:check_pip
".venv\Scripts\python.exe" -m pip --version >nul 2>&1
if not errorlevel 1 goto check_packages
echo Repairing pip in the environment...
".venv\Scripts\python.exe" -m ensurepip --upgrade
if errorlevel 1 goto environment_error
:check_packages
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, multipart, PIL" >nul 2>&1
if not errorlevel 1 exit /b 0
echo Installing dependencies. Internet access is required...
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto install_error
exit /b 0
:missing_files
echo ERROR: app.py or requirements.txt was not found.
echo Extract the complete NEFORMAT archive before starting the site.
exit /b 1
:environment_error
echo ERROR: Failed to create or repair the Python environment.
echo Check your Python installation and folder permissions.
exit /b 1
:install_error
echo ERROR: Dependency installation failed. Check the messages above and your internet connection.
exit /b 1
