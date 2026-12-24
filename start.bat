@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PY=python"
where python >nul 2>nul
if errorlevel 1 (
    echo [PhotoMoments] 未检测到 Python，请先安装 Python 3.10+ 并加入 PATH。
    pause
    exit /b 1
)

%PY% -c "import PIL, PIL.Image, pillow_heif, cv2" >nul 2>nul
if errorlevel 1 (
    echo [PhotoMoments] 正在安装本地依赖（仅从 PyPI 下载代码包，不上传任何照片）...
    %PY% -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [PhotoMoments] 依赖安装失败，请检查网络后重试。
        pause
        exit /b 1
    )
)

echo [PhotoMoments] 启动本地服务 http://127.0.0.1:8765
start "" "http://127.0.0.1:8765"
%PY% app.py
pause
