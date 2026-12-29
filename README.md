# LOG TOGETHER（一起來記錄）

生態調查紀錄與管理平台。以 Android 為優先，同時保留桌面與手機瀏覽器操作介面。

## 目前已實作
- 森林綠與米白色的響應式介面
- 案件、分區及調查紀錄的本機新增、編輯與管理
- 本機資料保存：Android 使用 SQLCipher SQLite，網頁預覽使用 IndexedDB（必要時保留舊資料遷移）
- 上下班打卡及本機打卡紀錄
- 前景 GPS 軌跡開始、暫停、繼續、停止、改名及刪除
- GPS 軌跡地圖預覽（OpenStreetMap 網路底圖）
- GPS 軌跡 GPX／KML 匯出及非破壞式合併
- 物種名錄本機新增、停用及分類瀏覽
- 管理介面的跨案件本機統計：案件數、有效紀錄數、物種種類、物種數量排行及案件紀錄筆數

## 尚未完成／限制
- 尚未接上正式多人登入、帳號審核及案件成員權限
- 尚未接上 Supabase 或其他雲端手動同步
- GPS 目前為前景定位；Android 原生背景定位服務仍待開發及實機驗證
- OpenStreetMap 底圖需要網路，目前不是離線地圖
- 物種名錄 Excel 整批匯入、照片管理、正式統計匯出及管理員出勤異常通知仍待開發
- 跨案件統計目前只計算此裝置本機資料，不代表全公司雲端統計

請勿將目前版本當作正式多人雲端資料庫使用。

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

Android 專案 App ID：`io.github.dmzen123.logtogether`。
