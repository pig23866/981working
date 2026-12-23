# 981working - 智慧作業統整與課表管理系統

> 一套專為班級與學生打造的現代化智慧作業追蹤、課表統整與安全管理系統。支援即時課堂掌握、多維度作業檢視、全班繳交進度追蹤、Firebase Auth 身分驗證與分權存取、資料完整性加密防竄改與 PWA 離線應用。

---

## 核心功能特色

### 1. 智慧課堂與即時課表
- **即時課堂導航橫幅（Current Class Banner）**：根據當前時間顯示「正在進行的課程」與「下一節課教室地點」，並提供上課/下課倒數。
- **週期課表檢視（Weekly Schedule View）**：呈現每週一至週五各節次課表，支援管理員編輯課堂資訊與教室設定。

### 2. 多維度作業管理
- **看板檢視（Board View）**：以「待辦 (Todo)」、「進行中 (In Progress)」、「已完成 (Completed)」、「已繳交 (Submitted)」四階段管理。
- **行事曆檢視（Calendar View）**：視覺化月曆介面，掌握各日期截止作業。
- **學科總覽檢視（Subject Overview View）**：結合 Recharts 按學科分類統計作業數量與完成比例。
- **個人作業與全班作業隔離**：支援「全班同步作業（管理員維護）」與「個人私人作業（僅本人與管理員可見）」。
- **截止倒數與警示（Deadline Alert Banner）**：逾期、今日截止、明日截止分級色彩提醒。
- **子任務進度（Subtasks Checklist）**：每項作業可拆解為多個子任務並追蹤完成度。

### 3. Firebase Auth 身分驗證與 RBAC 分權管理
- **Firebase Authentication（Email/Password）**：不再於前端程式碼硬編碼任何密碼或雜湊值，所有帳號驗證皆交由 Firebase Auth 處理。
- **帳號短碼自動對應**：支援輸入短帳號（如 `Admin`、`98102`），系統自動對應至 `@${VITE_AUTH_EMAIL_DOMAIN}`（預設 `@981working.app`），亦可直接輸入完整 Email。
- **角色型存取控制（RBAC）**：
  - **系統管理員（Admin）**：可管理全班作業、課表、科目、使用者帳號、安全審計日誌、備份還原與全班繳交總覽。
  - **一般學生（User）**：可檢視課表與全班作業、管理自己的個人作業、更新個人作業進度與修改自己的密碼。
- **嚴格 Firestore Security Rules**：預設拒絕所有未驗證請求，個人作業與個人進度依 `ownerUid` 嚴格隔離，稽核日誌僅允許新增且不可竄改（詳見 [firestore.rules](./firestore.rules)）。

### 4. 全班作業繳交進度追蹤
- **全班繳交率總覽（Class Progress Overview）**：統計全班與各學科作業完成比例，支援匯出防公式注入之 CSV 報表。
- **各別作業統計（Assignment Progress Modal）**：供管理員檢視並代為更新學員完成狀態。

### 5. 資料完整性保護與稽核日誌
- **標準 UTF-8 SHA-256 完整性校驗**：本地儲存（Session、作業、課表、日誌、防暴力破解計數）與 JSON 備份檔皆採標準 UTF-8 SHA-256 雜湊驗證（支援向下相容舊版雜湊並靜默升級）。
- **審計日誌系統（Audit Log Modal）**：記錄登入、修改密碼、帳號管理、備份操作與完整性修復事件，同步儲存至 Firestore 並禁止修改。
- **安全分析報告**：詳細弱點分析請參考 [SECURITY_ANALYSIS.md](./docs/SECURITY_ANALYSIS.md)。

### 6. 資料備份與還原
- **一鍵 JSON 匯出／匯入**：支援作業清單與課表的完整 JSON 備份、Checksum 驗證與欄位淨化（URL / 類型 / 長度檢查）。

### 7. PWA 漸進式網頁應用與離線支援
- **離線狀態偵測（Offline Indicator）**：網路中斷時提示離線狀態。
- **Service Worker（Workbox）**：靜態資源快取，支援無網路開啟。
- **可安裝性（PWA Install Prompt）**：支援安裝至手機與桌面。

---

## 快速開始

### 環境需求
- **Node.js**：v18 或更新版本（建議 v20 / v22）
- **套件管理工具**：`npm`（亦支援 `bun`）
- **Firebase 專案**：需在 Firebase Console 啟用 **Email/Password Authentication** 與 **Cloud Firestore**

### 1. 安裝相依套件與設定環境變數
```bash
npm install
cp .env.example .env
```

編輯 `.env`（若有自訂帳號網域）：
```env
VITE_AUTH_EMAIL_DOMAIN="981working.app"
```

> Firebase 連線設定位於 `firebase-applet-config.json`。
> 若需於網頁管理介面直接**重設學員密碼**與**完整刪除帳號**，請從 **Firebase Console → 專案設定 → 服務帳戶** 下載私密金鑰並放入 `local/` 資料夾（已被 `.gitignore` 忽略，不會推送至 Git），或於部署環境設定 `GOOGLE_APPLICATION_CREDENTIALS` / `FIREBASE_SERVICE_ACCOUNT_JSON`。

### 2. Firebase Console 設定與初始化帳號
1. 前往 **Firebase Console → Authentication → Sign-in method**，啟用 **Email/Password** 登入方式。
2. 前往 **Firebase Console → Authentication → Settings → Authorized domains**，確認包含本地開發與正式網域（如 `localhost`）。
3. 使用初始化腳本建立管理員與初始學員帳號（密碼透過環境變數傳入，**不會**寫死在程式碼內）：

   **PowerShell：**
   ```powershell
   $env:ADMIN_PASSWORD = "YourStrongAdminPassword1!"
   $env:STUDENT_INITIAL_PASSWORD = "YourStrongStudentPassword1!"
   node scripts/provision-firebase-auth.mjs
   ```

   **Bash：**
   ```bash
   ADMIN_PASSWORD="YourStrongAdminPassword1!" \
   STUDENT_INITIAL_PASSWORD="YourStrongStudentPassword1!" \
   node scripts/provision-firebase-auth.mjs
   ```

4. 部署安全規則：
   ```bash
   npx -y firebase-tools@latest deploy --only firestore:rules
   ```

   > 若部署規則後才建立管理員帳號，請先在 Firebase Console → Firestore 手動建立 `users/{adminUid}` 文件（欄位：`uid`、`username`、`displayName`、`role: "admin"`、`email`、`createdAt`、`lastLoginAt`）。

### 3. 啟動與建置指令
```bash
# 開發伺服器（前端 port 3000；另開終端機跑 dev:api 可啟用管理員重設密碼 API）
npm run dev
npm run dev:api

# TypeScript 嚴格型別檢查
npm run lint

# 建置生產版本（Vite + PWA + esbuild server.js）
npm run build

# 啟動生產環境伺服器
npm start

# 預覽 Vite 建置產物
npm run preview

# 跨平台清除建置產物
npm run clean
```

啟動後於瀏覽器開啟：`http://localhost:3000`

---

## 專案目錄結構

```text
981working/
├── public/                        # 靜態資源、PWA 圖示、robots.txt
├── scripts/
│   ├── generate-icons.py          # PWA 圖示產生腳本
│   └── provision-firebase-auth.mjs# Firebase Auth 初始帳號建立腳本
├── src/
│   ├── components/                # React UI 元件
│   │   ├── AssignmentCard.tsx
│   │   ├── AssignmentModal.tsx
│   │   ├── AssignmentProgressModal.tsx
│   │   ├── AuditLogModal.tsx
│   │   ├── BackupRestoreModal.tsx
│   │   ├── BoardView.tsx
│   │   ├── CalendarView.tsx
│   │   ├── ChangePasswordModal.tsx
│   │   ├── ClassProgressOverviewModal.tsx
│   │   ├── ConfirmationModal.tsx
│   │   ├── CurrentClassBanner.tsx
│   │   ├── DeadlineAlertBanner.tsx
│   │   ├── LoginView.tsx
│   │   ├── Navbar.tsx
│   │   ├── OfflineIndicator.tsx
│   │   ├── PWAInstallButton.tsx
│   │   ├── SubjectFilterBar.tsx
│   │   ├── SubjectOverviewView.tsx
│   │   ├── UserManagementModal.tsx
│   │   ├── WeeklyScheduleModal.tsx
│   │   └── WeeklyScheduleView.tsx
│   ├── lib/                       # 核心邏輯與工具函式
│   │   ├── auditLogger.ts         # 稽核日誌引擎
│   │   ├── auth.ts                # Firebase Auth 登入、權限與 Session 管理
│   │   ├── backupService.ts       # 備份匯出、Checksum 與欄位驗證
│   │   ├── constants.ts           # 預設科目與標籤常數
│   │   ├── dateUtils.ts           # 日期與截止緊急度計算
│   │   ├── firebase.ts            # Firebase App / Auth / Firestore 封裝
│   │   ├── initialData.ts         # 範例作業資料
│   │   ├── integrity.ts           # 標準 UTF-8 SHA-256 完整性與安全工具
│   │   ├── notifications.ts       # 瀏覽器通知與音效
│   │   ├── pwaRegister.ts         # Service Worker 註冊
│   │   ├── scheduleData.ts        # 課表時間邏輯與預設課表
│   │   ├── securityHeaders.ts     # 集中式 CSP 與安全 HTTP Headers
│   │   ├── storage.ts             # LocalStorage 完整性讀寫封裝
│   │   ├── useOnlineStatus.ts     # 離線狀態偵測 Hook
│   │   └── usePWAInstall.ts       # PWA 安裝提示 Hook
│   ├── App.tsx                    # 主應用與狀態調度
│   ├── main.tsx                   # React 渲染入口
│   ├── types.ts                   # 全域 TypeScript 型別定義
│   └── index.css                  # Tailwind CSS v4 樣式
├── docs/                          # 非程式碼文件與簡報（變更報告、安全分析、簡報）
├── firestore.rules                # Cloud Firestore 安全規則
├── server.ts                      # 生產環境 Express 安全靜態伺服器
├── start.sh                       # 本地服務啟動腳本
├── tsconfig.json                  # TypeScript 嚴格模式設定
├── vite.config.ts                 # Vite、PWA 與 manualChunks 拆分設定
└── package.json                   # 專案相依與 npm 指令
```

---

## 技術棧

- **前端核心**：[React 19](https://react.dev/) + [TypeScript 5.8](https://www.typescriptlang.org/)（Strict 模式）
- **建置工具**：[Vite 6](https://vitejs.dev/)（已設定 `manualChunks` 拆分）
- **樣式處理**：[Tailwind CSS v4](https://tailwindcss.com/)
- **圖表視覺化**：[Recharts](https://recharts.org/)
- **圖示庫**：[Lucide React](https://lucide.dev/)
- **離線與快取**：[vite-plugin-pwa](https://vite-pwa-org.netlify.app/) + [Workbox](https://developer.chrome.com/docs/workbox/)
- **身分驗證與雲端資料庫**：[Firebase Authentication](https://firebase.google.com/docs/auth) + [Cloud Firestore](https://firebase.google.com/docs/firestore) + Firestore Security Rules
- **資料完整性保護**：標準 UTF-8 SHA-256 + Web Crypto API + LocalStorage 陰影快照自癒
- **靜態伺服器**：Express 4 + 集中式安全 HTTP Headers（CSP、HSTS、X-Frame-Options 等）

---

## 授權協議

本專案採用客製化內部授權，保留所有權利。
