# 品質檢查與驗收清單

本文件區分可在 CI 自動完成的檢查，以及必須等待專用雲端環境、物種名錄或實體裝置的驗收項目。

## 可自動執行的檢查

每次推送至 `phase-4/local-first-architecture` 時，GitHub Actions 會執行：

- `npm run test:unit`：同步三方合併、手動同步佇列、本機資料庫 migration 及安全識別碼測試。
- `npm run lint:core`：本次新增／調整的核心合併與 migration 模組 ESLint 檢查。
- `npm run build`：TypeScript 與 Vite 網頁建置。
- PostgreSQL migration smoke tests：帳號、案件成員 RLS、同步資料表及私人照片權限。
- Android debug APK 建置：驗證 Capacitor Android 專案可編譯；不等同實機驗收。

## 本機邏輯測試涵蓋

### 同步欄位合併

- 本機與雲端修改不同欄位時合併。
- 同一欄位被雙方修改成不同值時產生衝突。
- 雙方修改成相同值時不產生衝突。
- 巢狀物件欄位順序不同但內容相同時不誤判衝突。
- 新增欄位可保留雙方不同欄位。
- 陣列順序仍視為有意義。
- 巢狀資料同欄位衝突可正確回報。

### 手動同步佇列\n\n- 案件、分區、紀錄等新增依父項目先上傳。\n- 刪除依相反關聯順序執行，避免先刪父項目。\n- 同一筆資料多欄位衝突會逐欄保存；尚有未解決欄位時，整筆同步工作維持阻擋。\n- 衝突尚未處理時繼續編輯同一筆資料，會更新原本被阻擋的工作，不會新增可繞過衝突的待同步項目。\n- 單筆上傳失敗不阻擋同批其他項目。\n- 單批筆數及批次上限受到限制。\n\n### 安全識別碼\n\n- 優先使用平台 UUID 產生器。\n- 不支援 UUID API 時，改用密碼學安全亂數產生 UUID v4。\n- 安全亂數不可用時直接停止，不使用 `Math.random` 降級。\n\n### 本機資料庫 migration

- Schema 與預設選項完成後才寫入版本並提交交易。
- 中途發生 SQL 錯誤時執行 rollback，不提交版本。

## 尚需外部條件的驗收

以下不會因 CI 建置成功而自動視為通過：

- 專用 Supabase 專案部署 migration、Edge Function、Storage policies 及真實登入／同步 E2E。
- 兩台裝置之間的案件、照片、GPS 軌跡、衝突與中斷續傳驗收。
- Android 實機的定位權限、鎖屏背景 GPS、系統省電、相機／照片存取及 SQLCipher 資料持續性。
- 正式物種名錄 Excel 匯入、欄位對應及匯入後抽查。

## 執行方式

使用 Node.js 24：

```sh
npm install
npm run test:unit
npm run lint:core
npm run build
```
