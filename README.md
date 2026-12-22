# LOG TOGETHER（一起來記錄）

生態調查紀錄與管理平台。此版本為第一階段可操作介面原型，保留既有 React + TypeScript + Vite + Capacitor / Android 專案設定。

## 目前包含
- 森林綠與米白色的響應式介面
- 一般使用者／管理員介面預覽切換
- 首頁、案件列表、建立案件表單、案件/分區切換
- 調查紀錄列表及示範新增流程
- 打卡、GPS 軌跡、資料同步及管理功能入口

## 重要限制
目前案件、紀錄、帳號、打卡及同步數字皆為前端示範資料；尚未接上正式 SQLite、Supabase、登入驗證、GPS 定位或背景軌跡。請勿用此原型保存正式調查資料。下一階段會依已確認規格逐一實作本機資料庫、帳號權限、雲端同步及原生 GPS。

## 開發
需使用 Node.js 24 以上（原開發電腦環境為 Node.js 26）。

```bash
npm install
npm run dev
```

正式編譯：

```bash
npm run build
```

Android 專案保留原本 App ID：`io.github.dmzen123.logtogether`。
