@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ==========================================
echo   981working 智慧作業統整與課表系統
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [錯誤] 找不到 Node.js，請先安裝 Node.js v18 以上版本。
  echo 下載網址：https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [提示] 尚未安裝相依套件，正在執行 npm install...
  call npm install
  if errorlevel 1 (
    echo [錯誤] npm install 失敗，請檢查網路或錯誤訊息。
    pause
    exit /b 1
  )
  echo.
)

set "HAS_ADMIN_KEY=0"
if exist "local\serviceAccountKey.json" set "HAS_ADMIN_KEY=1"
if exist "serviceAccountKey.json" set "HAS_ADMIN_KEY=1"
for %%F in ("local\*-firebase-adminsdk-*.json" "*-firebase-adminsdk-*.json") do (
  if exist "%%~F" set "HAS_ADMIN_KEY=1"
)
if "!HAS_ADMIN_KEY!"=="1" (
  echo [狀態] 已偵測到 Firebase Admin 金鑰（支援網頁重設密碼與完整刪帳號）。
) else (
  echo [提示] 未偵測到 Firebase Admin 金鑰（可將金鑰放入 local\ 以啟用管理員重設密碼）。
)

set "API_RUNNING=0"
netstat -ano 2>nul | findstr /R /C:":3001 .*LISTENING" >nul
if not errorlevel 1 (
  set "API_RUNNING=1"
  echo [提示] Port 3001 管理後端 API 已在執行中，略過重複啟動。
)

set "STARTED_API=0"
if "!API_RUNNING!"=="0" (
  echo [啟動] 正在背景啟動管理後端 API：http://127.0.0.1:3001
  start "981working-api" /min cmd /c "npm run dev:api"
  set "STARTED_API=1"
)

echo [啟動] 正在啟動前端開發伺服器：http://localhost:3000
echo        按下 Ctrl+C 可停止並清理伺服器。
echo ==========================================
echo.
call npm run dev
set "DEV_EXIT=%ERRORLEVEL%"

if "!STARTED_API!"=="1" (
  echo.
  echo [清理] 正在關閉背景管理後端 API...
  taskkill /fi "WINDOWTITLE eq 981working-api*" /t /f >nul 2>nul
)

if not "%DEV_EXIT%"=="0" (
  echo.
  echo [錯誤] 開發伺服器異常結束（代碼 %DEV_EXIT%）。
)
pause
