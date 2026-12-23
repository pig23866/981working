@echo off
chcp 65001 >nul
setlocal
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

echo [啟動] 正在背景啟動管理後端 API（http://127.0.0.1:3001）...
start "981working-api" /min cmd /c "npm run dev:api"

echo [啟動] 正在啟動開發伺服器：http://localhost:3000
echo        按下 Ctrl+C 可停止伺服器。
echo.
call npm run dev

if errorlevel 1 (
  echo.
  echo [錯誤] 伺服器異常結束。
)
pause
