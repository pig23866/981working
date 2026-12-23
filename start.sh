#!/usr/bin/env bash
set -euo pipefail

# 定位專案目錄
PROJECT_DIR="$(cd "$(dirname "$(realpath "$0")")" && pwd)"
cd "$PROJECT_DIR"

echo "=========================================="
echo "  981working 智慧作業統整與課表系統"
echo "=========================================="

# 檢查 Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "[錯誤] 找不到 Node.js，請先安裝 Node.js v18 以上版本。"
  exit 1
fi

# 檢查相依套件是否安裝
if [ ! -d "node_modules" ]; then
  echo "[提示] 正在安裝相依套件 (npm install)..."
  npm install
fi

# 檢查 Firebase Admin 金鑰狀態
if [ -f "local/serviceAccountKey.json" ] || [ -f "serviceAccountKey.json" ] || compgen -G "local/*-firebase-adminsdk-*.json" >/dev/null || compgen -G "*-firebase-adminsdk-*.json" >/dev/null; then
  echo "[狀態] 已偵測到 Firebase Admin 金鑰（支援網頁重設密碼與完整刪帳號）。"
else
  echo "[提示] 未偵測到 Firebase Admin 金鑰（可將金鑰放入 local/ 以啟用管理員重設密碼）。"
fi

# 檢查是否已有其他進程佔用 port 3000
if command -v lsof >/dev/null 2>&1 && lsof -Pi :3000 -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "[提示] Port 3000 目前已有服務在執行中 (http://localhost:3000)。"
  read -p "是否要終止現有 3000 埠進程並重啟？ (y/N): " -r answer
  if [[ "$answer" =~ ^[Yy]$ ]]; then
    PID=$(lsof -Pi :3000 -sTCP:LISTEN -t)
    if [ -n "$PID" ]; then
      kill -9 $PID 2>/dev/null || true
      sleep 1
    fi
  else
    exit 0
  fi
fi

API_PID=""
cleanup() {
  if [ -n "$API_PID" ] && kill -0 "$API_PID" 2>/dev/null; then
    echo ""
    echo "[清理] 正在關閉背景管理後端 API (PID: $API_PID)..."
    kill "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# 啟動管理後端 API (port 3001)
if command -v lsof >/dev/null 2>&1 && lsof -Pi :3001 -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "[提示] Port 3001 管理後端 API 已在執行中，略過重複啟動。"
else
  echo "[啟動] 正在背景啟動管理後端 API：http://127.0.0.1:3001"
  npm run dev:api &
  API_PID=$!
fi

echo "[啟動] 正在啟動前端開發伺服器：http://localhost:3000"
echo "       按下 Ctrl+C 可同時停止前後端伺服器。"
echo "=========================================="

npm run dev
