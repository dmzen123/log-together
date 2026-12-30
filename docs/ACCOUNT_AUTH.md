# LOG TOGETHER 帳號登入與帳號管理

## 已確定的帳號規則

- 使用者以「帳號 + 密碼」登入，不要求使用者提供電子郵件。
- 使用者登入後可自行修改顯示暱稱及登入密碼；暱稱修改僅開放更新自己的 profile 欄位。
- 帳號全系統唯一、不分大小寫；登入前會去除前後空白。
- 密碼至少 6 個字元。
- 同一帳號同一時間只允許一台手機登入；不同桌面瀏覽器不受手機裝置名額限制。
- 已登入且曾完成授權的裝置，離線時仍可使用已下載的本機案件資料。
- 每台裝置的本機資料會綁定首次登入帳號；在本機資料尚未具備多人權限隔離前，不允許另一個帳號在同一裝置直接讀取前一帳號的未同步資料。
- 系統角色分為一般成員、區域管理員、系統管理員；區域管理員不等於系統管理員。
- 系統管理員才可建立、停用帳號、重設他人密碼及調整系統角色。
- 帳號暱稱預設為帳號名稱；使用者可在後續個人設定中修改暱稱。

## 實作方式

Supabase Auth 以帳號名稱的 SHA-256 雜湊產生內部合成地址（雜湊值加上 `@accounts.logtogether.invalid`）。此地址不會顯示給使用者，
也不代表需要電子郵件信箱。帳號由受保護的 Edge Function 建立，不開放匿名註冊。

資料表 `user_profiles` 保存帳號名稱、暱稱、角色及啟用狀態。
`user_mobile_sessions` 以每位使用者一筆資料鎖定手機裝置；第二台不同手機
無法取得使用權，必須先在原手機登出或由系統管理員清除舊裝置登入狀態。

Android 的登入工作階段會存入 SQLCipher 加密資料庫的獨立 `auth_session` 表；瀏覽器預覽則使用瀏覽器本機儲存。離線使用只允許曾成功登入並保存授權資料的裝置。

Edge Function `manage-accounts` 只允許已啟用的 system_admin 呼叫，
並使用伺服器端 service-role key 建立帳號、調整狀態及重設密碼。
service-role key 絕不可放進前端環境變數或提交到 Git。

## 部署前必要條件

LOG TOGETHER 必須使用獨立的 Supabase 專案，不能共用出差排班系統的專案。
目前尚未取得 LOG TOGETHER 專用的 Project URL、anon/publishable key，
也尚未確認專案已建立，因此此目錄目前是待部署的後端基礎，尚未連線啟用。

部署順序：
1. 建立專用 Supabase 專案（Free 方案即可）。
2. 在 SQL Editor 執行 `supabase/migrations/202612300001_account_auth.sql`。
3. 設定 Edge Function secrets：`SUPABASE_URL`、`SUPABASE_ANON_KEY`、
   `SUPABASE_SERVICE_ROLE_KEY`，僅在 Supabase 伺服器端設定。
4. 部署 `manage-accounts` Edge Function。
5. 在 Supabase Dashboard 的 Authentication → Users 建立第一位使用者。若首個帳號名稱採用 `sysadmin`，Email 請填入其內部雜湊別名 `d577adc54e95f42f15de2e7c134669888b7d6fb74df97bd62cb4f5b73c281db4@accounts.logtogether.invalid`，設定初始密碼並確認使用者。其他帳號名稱會由程式自動轉換為相同規則的內部別名。
6. 在 SQL Editor 將該使用者升為第一位系統管理員（將 Email 換成實際建立的內部帳號）：

   ```sql
   insert into public.user_profiles (user_id, account_name, nickname, role, approval_status)
   select id, 'sysadmin', 'sysadmin', 'system_admin', 'approved'
   from auth.users
   where email = 'd577adc54e95f42f15de2e7c134669888b7d6fb74df97bd62cb4f5b73c281db4@accounts.logtogether.invalid';
   ```

7. 確認 RLS、手機裝置鎖定、停用帳號及至少保留一位系統管理員的行為。
8. 再把前端登入畫面接到專案設定，完成登入、離線恢復及管理員操作的端到端測試。

## 尚未宣稱完成的部分

- 尚未連接真實 Supabase 專案。
- 尚未部署 Edge Function 或執行 SQL migration。
- 前端登入閘門、帳號管理畫面、個人暱稱／密碼設定及離線授權快取已有初版程式；仍待專案設定與端到端測試。
- 尚未完成第二台手機拒絕登入的實際測試。
- 本機既有案件資料仍沒有可靠的真實 user ID 對應；不可在未完成帳號綁定及資料遷移前，直接開啟雲端 RLS 同步。
