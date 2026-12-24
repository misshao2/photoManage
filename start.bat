@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

call :find_python

if not defined PY (
  echo [PhotoMoments] 没有检测到可用的 Python。
  echo [PhotoMoments] 即将自动安装 Python 3.12，需要联网，请稍候...
  call :install_python
  set "PY="
  set "PYDEPS="
  call :find_python
)

if not defined PY (
  echo [PhotoMoments] Python 自动安装没有成功。
  echo 请确认电脑已联网，或手动安装 Python 3.10 以上：https://www.python.org/downloads/
  echo 安装时勾选 Add python.exe to PATH，然后重新双击 start.bat。
  pause
  exit /b 1
)

if defined PYDEPS set "PY=%PYDEPS%"

"%PY%" -c "import PIL, PIL.Image, pillow_heif, cv2" >nul 2>nul
if errorlevel 1 (
  echo [PhotoMoments] 正在安装本地依赖，需要联网，照片不会上传...
  "%PY%" -m pip install -r requirements.txt
  if errorlevel 1 (
    echo [PhotoMoments] 依赖安装失败，请检查网络后重新双击 start.bat。
    pause
    exit /b 1
  )
)

netstat -ano | findstr /C:":8765" | findstr /I "LISTENING" >nul
if not errorlevel 1 (
  echo [PhotoMoments] 服务已经在运行，正在打开页面。
  start "" "http://127.0.0.1:8765"
  pause
  exit /b 0
)

echo [PhotoMoments] 正在启动，浏览器会自动打开 http://127.0.0.1:8765
echo [PhotoMoments] 使用期间请不要关闭这个窗口。
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:8765'"
"%PY%" app.py
echo.
echo [PhotoMoments] 服务已停止。
pause
exit /b 0

:find_python
call :probe "%~dp0.venv\Scripts\python.exe"
call :probe "%~dp0venv\Scripts\python.exe"
for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do call :probe "%%~D\python.exe"
for /d %%D in ("%ProgramFiles%\Python3*") do call :probe "%%~D\python.exe"
for /d %%D in ("%ProgramFiles(x86)%\Python3*") do call :probe "%%~D\python.exe"
call :probe_py
call :probe_name python
call :probe_name python3
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\python\versions\*") do call :probe "%%~D\python.exe"
for %%P in ("%USERPROFILE%\.local\bin\python.exe" "%USERPROFILE%\.local\bin\python3.exe" "%USERPROFILE%\.local\bin\python3.12.exe" "%USERPROFILE%\.local\bin\python3.13.exe") do call :probe "%%~P"
exit /b 0

:install_python
where winget >nul 2>nul
if not errorlevel 1 (
  echo [PhotoMoments] 正在通过系统安装程序安装 Python...
  winget install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements
  if not errorlevel 1 exit /b 0
  echo [PhotoMoments] 系统安装程序没有成功，改为下载官方安装包...
)
set "INSTALLER=%TEMP%\photomoments-python-3.12.10-amd64.exe"
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe' -OutFile $env:TEMP\photomoments-python-3.12.10-amd64.exe -UseBasicParsing; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo [PhotoMoments] 下载 Python 安装包失败。
  exit /b 1
)
echo [PhotoMoments] 正在安装下载好的 Python...
"%INSTALLER%" /quiet InstallAllUsers=0 PrependPath=1 Include_pip=1 Include_test=0
exit /b 0

:probe_py
for /f "delims=" %%I in ('py -3 -c "import sys; print(sys.executable)" 2^>nul') do call :probe "%%I"
exit /b 0

:probe_name
for /f "delims=" %%I in ('where %~1 2^>nul') do call :probe "%%I"
exit /b 0

:probe
set "CAND=%~1"
if not exist "%CAND%" exit /b 0
echo "%CAND%" | findstr /I /C:"\WindowsApps\" >nul
if not errorlevel 1 exit /b 0
"%CAND%" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if errorlevel 1 exit /b 0
if not defined PY set "PY=%CAND%"
"%CAND%" -c "import PIL, PIL.Image, pillow_heif, cv2" >nul 2>nul
if not errorlevel 1 if not defined PYDEPS set "PYDEPS=%CAND%"
exit /b 0