# 981working 專案修復與安全性重構報告

- **日期**：2026-12-23
- **專案目錄**：`981working`
- **目標**：解決編輯器 2,800+ TypeScript 錯誤、修復程式碼與建置問題、消除高危依賴漏洞、遷移至 Firebase Authentication + 嚴格 Firestore Security Rules，並清理舊架構殘留資料。

---

## 一、重點成果總覽

| 指標項目 | 修改前 | 修改後 |
| :--- | :--- | :--- |
| TypeScript `--strict` 錯誤 | **2,837 個** | **0 個**（含 `--noUnusedLocals --noUnusedParameters`） |
| `npm audit` 漏洞 | **15 個**（3 critical / 6 high / 6 moderate） | **4 個**（**0 critical / 0 high** / 4 moderate） |
| 主程式 Bundle 體積 | `1,566.68 kB`（gzip `426.86 kB`） | `304.94 kB`（gzip `70.69 kB`） |
| 前端硬編碼密碼與 `passwordHash` | 寫死管理員與學員預設密碼 | **完全移除**（改由 Firebase Auth 驗證） |
| Firestore Security Rules | `allow read: if true` 全面開放 | **Default Deny + `request.auth` + RBAC** |
| `sync.sh` Git 追蹤狀態 | 已納入版控 | 已從 Git 移除追蹤並加入 `.gitignore`（保留本機檔） |

---

## 二、詳細修改項目

### 1. TypeScript 型別環境與嚴格檢查
- 安裝缺少的 React 19 型別定義：`@types/react`（`^19.3.4`）、`@types/react-dom`（`^19.3.0`），根除因缺少 `JSX.IntrinsicElements` 引起的 2,837 個連鎖型別錯誤。
- 更新 `tsconfig.json`：
  - 開啟 `"strict": true`。
  - 新增 `"include": ["src", "server.ts", "vite.config.ts"]` 與 `"exclude": ["dist", "dev-dist", "node_modules", "server.js"]`，避免掃描建置產物。
- 清理全部 **53 處**未使用的 import、區域變數與參數（涵蓋 `src/App.tsx`、13 個元件檔、`src/lib/dateUtils.ts`、`src/lib/auth.ts`、`src/lib/integrity.ts`）。

### 2. 邏輯與實作缺陷修復
- **`src/lib/integrity.ts`（UTF-8 SHA-256 修復）**：
  - 修正 `lengthProperty` 型別拓寬錯誤（`let` → `const`）。
  - 原本 `sha256Sync` 直接使用 `charCodeAt(i)` 位移，導致中文等非 ASCII 字元產生非標準雜湊；改以 `TextEncoder` 編碼 UTF-8 位元組執行標準 SHA-256（已與 Node `crypto.createHash('sha256')` 比對一致）。
  - 保留舊版雜湊演算法僅供向下相容驗證：`loadWithIntegrity` 遇舊版快取雜湊會靜默升級不遺失資料，`verifyExportChecksum` 仍可匯入舊版備份 JSON。
- **`src/lib/auth.ts`（避免改名覆寫密碼）**：
  - 修正原本同步官方姓名時一併覆寫 `passwordHash` 的邏輯（後續已整體遷移至 Firebase Auth，不再儲存 `passwordHash`）。
- **`package.json`（跨平台與設定整理）**：
  - `"name"` 由 `"react-example"` 更名為 `"981working"`。
  - `"clean"` 腳本由 Linux 專用的 `rm -rf` 改為跨平台 Node `fs.rmSync`。
  - 移除不再使用的 `bcryptjs` 與 `@types/bcryptjs`。

### 3. 依賴安全性更新與建置效能優化
- 執行非破壞性 `npm audit fix`，修補 `vite`（`6.4.5 → 6.4.6`）、`cross-spawn`、`websocket-driver`、`es-toolkit`、`terser`、`semver`、`ws`、`websocket-extensions` 等漏洞（消除全部 3 個 critical）。
- 升級 `firebase` 至 `13.5.1`，修補 `@grpc/grpc-js` 相關漏洞（消除全部 high 漏洞；目前僅剩 4 個來自建置期套件 `vite-plugin-pwa` 的 moderate 提示）。
- 更新 `vite.config.ts`：加入 `build.rollupOptions.output.manualChunks`（相容 Windows 路徑分隔符），將大型依賴拆分爲 `vendor-firebase`、`vendor-charts`、`vendor-react`、`vendor-icons`，主程式 chunk 降至 `304.94 kB`。

### 4. Firebase Authentication 整合與去硬編碼密碼
- **`src/types.ts`**：
  - `AppUser` / `SessionUser` 改採 `uid` 與 `email`，移除 `passwordHash`。
  - `Assignment` 與 `AssignmentProgress` 新增 `ownerUid`，`AuditLogActor` 新增可選 `uid`。
- **`src/lib/firebase.ts`**：
  - 整合 `firebase/auth`（`signInWithEmailAndPassword`、`signOut`、`onAuthStateChanged`、`reauthenticateWithCredential`、`updatePassword`、`sendPasswordResetEmail`）。
  - 實作短帳號自動對應 Email（透過 `VITE_AUTH_EMAIL_DOMAIN`，預設 `981working.app`，例如 `Admin` → `admin@981working.app`、`98102` → `98102@981working.app`）。
  - 管理員建立新帳號改用臨時 Secondary Firebase App（`createFirebaseUserAsAdmin`），建立完畢即銷毀，不會中斷目前管理員登入狀態。
  - `users` 集合改以 Firebase Auth `uid` 為文件 ID，且不寫入任何密碼欄位；登入時間更新改採 `updateDoc` 僅更新 `lastLoginAt`。
  - **查詢權限隔離**：一般學生訂閱 `assignments` 改為拆成兩個查詢（`where('scope', '==', 'class')` 與 `where('ownerUid', '==', uid)`）於前端合併（不需複合索引）；`assignment_progress` 改以 `where('ownerUid', '==', uid)` 查詢。
- **`src/lib/auth.ts`**：
  - 完全移除硬編碼管理員密碼（`Aa123456789`）、學員預設密碼公式與 `bcryptjs`。
  - 保留防暴力破解本機鎖定機制與純顯示名稱對照表 `OFFICIAL_STUDENT_SEEDS`。
- **UI 元件同步更新**：
  - `src/App.tsx`：新增 `authReady` 狀態監聽 `onAuthStateChanged`；個人作業與進度全面改以 `ownerUid` 歸屬與過濾。
  - `src/components/LoginView.tsx`、`src/components/AssignmentModal.tsx`、`src/components/ChangePasswordModal.tsx`、`src/components/UserManagementModal.tsx`：改為非同步 Firebase Auth 流程；管理員重設他人密碼改為寄送重設信或引導至 Firebase Console。
- **新增初始化腳本**：`scripts/provision-firebase-auth.mjs`（透過環境變數 `ADMIN_PASSWORD`、`STUDENT_INITIAL_PASSWORD` 建立初始帳號與 `users/{uid}` 文件，程式碼不含任何密碼）。
- **環境變數範本**：`.env.example` 新增 `VITE_AUTH_EMAIL_DOMAIN="981working.app"`。

### 5. Cloud Firestore Security Rules 重寫
- 重寫 `firestore.rules`（由 `firestore-rules-author` 專責撰寫並完成 21 項攻擊向量審查）：
  - **Default Deny**：根路徑全面拒絕，零 `allow read/write: if true`。
  - **RBAC 驗證**：`isAdmin()` 依據 `users/$(request.auth.uid).data.role == 'admin'` 判斷。
  - **`users/{uid}`**：僅本人或管理員可讀；僅管理員可建立/刪除（且不可刪除自己）；禁止寫入 `passwordHash`；本人僅能更新 `lastLoginAt`，防止自我提權。
  - **`assignments/{assignmentId}`**：全班作業僅管理員可寫；個人作業僅 `ownerUid == request.auth.uid` 或管理員可讀寫刪，鎖定不可變欄位 `id`、`createdAt`、`scope`、`ownerUid`。
  - **`schedule` / `subjects`**：登入後可讀、僅管理員可寫並驗證型別與範圍。
  - **`assignment_progress/{progressId}`**：僅本人（`ownerUid == request.auth.uid`）或管理員可讀寫，驗證 `progressId` 格式並防範 ID 搶佔，僅管理員可刪除。
  - **`audit_logs/{logId}`**：僅管理員可讀/刪，登入者可新增自身紀錄（禁止偽造 `role: 'admin'`），`update: if false` 確保不可竄改。
  - **`test/{docId}`**：僅管理員可讀寫。

### 6. Git 與文件整理
- **`.gitignore`**：新增 `sync.sh`，並執行 `git rm --cached sync.sh`，確保 `sync.sh` 保留於本機但不會推送到遠端倉庫。
- **`README.md`**：
  - 移除 `sync.sh` 相關章節與目錄樹項目。
  - 修正失效的本機絕對路徑連結為 `./SECURITY_ANALYSIS.md`。
  - 補充 Firebase Auth、`.env`、初始化腳本與 `firestore.rules` 部署說明及最新技術棧。

---

## 三、Firebase 雲端實作變更紀錄（透過 Microsoft Edge）

針對 Firebase 專案 `agile-skyline-446819-m4`（Firestore 資料庫 `ai-studio-fc1d099f-837b-42c6-b5cb-2d629f2eaadd`）：

1. **Authentication → 登入方式**：已啟用 **電子郵件/密碼（Email/Password）**。
2. **Authentication → 設定 → 授權網域**：已新增 `localhost`。
3. **Firestore → 資料**：手動建立初始管理員權限文件 `users/KLOwEg9U6RZUUV79bKiVuCp3q9Y2`（`role: "admin"`）。
4. **Firestore → 安全性**：已發布新版嚴格 `firestore.rules`（語法驗證通過、0 錯誤）。
5. **帳號初始化**：已執行 `node scripts/provision-firebase-auth.mjs`，建立 1 位管理員與 14 位學員之 Firebase Auth 帳號與 `users/{uid}` 文件。
6. **舊資料清理**：已從 Firestore `users` 集合刪除 15 筆舊架構、含 `passwordHash` 之帳號文件（`98005`～`98402`、`Admin`），僅保留 15 筆新版 UID 文件。

---

## 四、異動檔案清單

### 新增檔案
- `scripts/provision-firebase-auth.mjs`
- `CHANGES_REPORT.md`（本報告）

### 停止追蹤（保留本機檔案）
- `sync.sh`

### 修改檔案
- 設定與文件：`.env.example`、`.gitignore`、`README.md`、`firestore.rules`、`package.json`、`package-lock.json`、`tsconfig.json`、`vite.config.ts`
- 核心程式：`src/App.tsx`、`src/types.ts`、`src/lib/auth.ts`、`src/lib/dateUtils.ts`、`src/lib/firebase.ts`、`src/lib/integrity.ts`
- UI 元件：`src/components/AssignmentCard.tsx`、`src/components/AssignmentModal.tsx`、`src/components/AssignmentProgressModal.tsx`、`src/components/AuditLogModal.tsx`、`src/components/BackupRestoreModal.tsx`、`src/components/BoardView.tsx`、`src/components/CalendarView.tsx`、`src/components/ChangePasswordModal.tsx`、`src/components/ClassProgressOverviewModal.tsx`、`src/components/CurrentClassBanner.tsx`、`src/components/LoginView.tsx`、`src/components/SubjectOverviewView.tsx`、`src/components/UserManagementModal.tsx`、`src/components/WeeklyScheduleModal.tsx`、`src/components/WeeklyScheduleView.tsx`

---

## 五、驗證紀錄

| 驗證項目 | 指令 / 方式 | 結果 |
| :--- | :--- | :--- |
| TypeScript 嚴格檢查 | `npx tsc --noEmit --strict --noUnusedLocals --noUnusedParameters --noFallthroughCasesInSwitch` | 通過（0 錯誤） |
| UTF-8 SHA-256 一致性 | 以中文 payload 對比 Node `crypto.createHash('sha256')` | 通過（`match: true`） |
| 生產建置 | `npm run build`（Vite + PWA + esbuild `server.js`） | 通過（`BUILD_EXIT:0`） |
| 高危依賴漏洞 | `npm audit --audit-level=high` | 通過（0 critical / 0 high） |
| `sync.sh` 排除推送 | `git ls-files sync.sh` / `git check-ignore sync.sh` / `Test-Path sync.sh` | 未追蹤、受忽略、本機保留 |
| Firestore 規則發布 | Firebase Console 發布與語法檢查 | 通過並已上線 |
