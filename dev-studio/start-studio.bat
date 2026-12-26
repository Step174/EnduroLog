@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "PORT=8777"
set "URL=http://127.0.0.1:%PORT%/"
set "PYCMD="

rem ---- find a REAL Python 3 (skip the Microsoft Store stub) ----
call :try "py -3"
call :try "python"
call :try "python3"
if not defined PYCMD for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do call :try "%%D\python.exe"
if not defined PYCMD for /d %%D in ("C:\Python3*") do call :try "%%D\python.exe"
if not defined PYCMD for /d %%D in ("C:\Program Files\Python3*") do call :try "%%D\python.exe"
rem last-resort: any bundled interpreter that is already installed on this machine
if not defined PYCMD for %%D in ("C:\Program Files\FreeCAD 1.0\bin\python.exe" "C:\Program Files\FreeCAD 1.1\bin\python.exe") do call :try "%%D"

if not defined PYCMD (
  echo.
  echo  [EnduroLog Studio] Real Python 3 was not found on PATH.
  echo  The "python" entry may be the Microsoft Store stub.
  echo.
  echo  Fix: install Python from https://python.org and tick "Add python.exe to PATH",
  echo  then run this file again. Or launch manually with any Python 3, e.g.:
  echo      "C:\path\to\python.exe" server.py
  echo.
  pause
  exit /b 1
)

echo ============================================================
echo   EnduroLog Dev-Studio
echo   Python : !PYCMD!
echo   URL    : %URL%
echo   Stop   : Ctrl+C in this window
echo ============================================================

rem ---- open the default browser shortly after the server is up ----
start "" /min cmd /c "ping -n 3 127.0.0.1 >nul & start %URL%"

!PYCMD! server.py %PORT%

echo Server stopped.
pause
exit /b

:try
if defined PYCMD exit /b 0
set "T=%~1"
rem an explicit existing interpreter path: accept directly (quote it, it may contain spaces)
if exist "!T!" (
  set "PYCMD="!T!""
  exit /b 0
)
rem a bare command like "py -3" / "python": probe it, reject the Microsoft Store stub
for /f "delims=" %%V in ('!T! -c "import sys;print(1 if sys.version_info[0]>=3 else 0)" 2^>nul') do if "%%V"=="1" set "PYCMD=!T!"
exit /b 0
