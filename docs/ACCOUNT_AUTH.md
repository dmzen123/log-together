# LOG TOGETHER 帳號登入與帳號管理

## 已確定的帳號規則

- 使用者以「帳號 + 密碼」登入，不要求使用者提供電子郵件。
- 使用者登入後可自行修改顯示暱稱及登入密碼；暱稱修改僅開放更新自己的 profile 欄位。
- 帳號全系統唯一、不分大小寫；登入前會去除前後空白。
- 密碼至少 6 個字元。
- 同一帳號同一時間只允許一台手機登入；不同桌面瀏覽器不受手機裝置名額限制。
- 已登入且曾完成授權的裝置，離線時仍可使用已下載的本機案件資料。
- 同一裝置可切換多個帳號；每個帳號使用獨立的本機 SQLite／IndexedDB 工作空間、登入快取與同步佇列。舊版資料保留給原帳號，不同帳號不可讀取彼此未同步資料。
- 系統角色分為一般成員、區域管理員、系統管理員；區域管理員不等於系統管理員。
- 案件另有獨立的案件角色：建立者（owner）、案件管理員（admin）、一般成員（member）；同一案件可有多位管理員。
- 系統管理員才可建立、停用帳號、重設他人密碼及調整系統角色。
- 帳號暱稱預設為帳號名稱；使用者可在後續個人設定中修改暱稱。

## 實作方式

Supabase Auth 以帳號名稱的 SHA-256 雜湊產生內部合成地址（雜湊值加上 `@accounts.logtogether.invalid`）。此地址不會顯示給使用者，
也不代表需要電子郵件信箱。帳號由受保護的 Edge Function 建立，不開放匿名註冊。

資料表 `user_profiles` 保存帳號名稱、暱稱、角色及啟用狀態。案件資料使用獨立的 `projects`、`project_members`、`zones`、`observations` 表，並由 PostgreSQL RLS 強制執行案件存取權限。
`user_mobile_sessions` 以每位使用者一筆資料鎖定手機裝置；第二台不同手機
無法取得使用權，必須先在原手機登出或由系統管理員清除舊裝置登入狀態。

Android 的登入工作階段會存入 SQLCipher 加密資料庫的獨立 `auth_session` 表；瀏覽器預覽則使用瀏覽器本機儲存。離線使用只允許曾成功登入並保存授權資料的裝置。

Edge Function `manage-accounts` 只允許已啟用的 system_admin 呼叫，
並使用伺服器端 service-role key 建立帳號、調整狀態及重設密碼。
service-role key 絕不可放進前端環境變數或提交到 Git。

## 案件成員與資料權限

第二個 migration `202612300002_case_membership_rls.sql` 建立案件權限基礎：

- 新案件建立時，建立者自動成為該案件唯一的 owner。
- owner 可指派多位 admin；owner 與 admin 均可管理案件成員及分區。
- 案件成員只能讀取自己加入的案件、成員名單、分區及該案件調查紀錄。
- 案件管理員可新增／移除成員；新增時以帳號名稱查找已啟用帳號，不必公開列出全系統帳號。
- owner 不可被移除或降級；案件可以有多位 admin。
- 調查紀錄只能由原作者修改或刪除；案件 owner/admin 也不能修改其他人的紀錄。
- 案件標記完成或封存後，案件與調查資料唯讀；案件管理員重新開放後才能繼續編輯。
- 刪除有調查紀錄的分區或仍有紀錄的案件會被外鍵限制，避免誤刪資料。
- 區域管理員不會自動看到所有案件；系統管理員的帳號管理權也不會自動轉成案件成員權限。

此 migration 目前只是已提交的後端程式，尚未在真實 Supabase 專案執行。前端案件資料仍以本機資料為主，尚未把既有案件與真實 user ID 綁定；在後續完成資料綁定與同步前，不可宣稱多人案件權限已正式啟用。

## 部署前必要條件

LOG TOGETHER 必須使用獨立的 Supabase 專案，不能共用出差排班系統的專案。
目前尚未取得 LOG TOGETHER 專用的 Project URL、anon/publishable key，
也尚未確認專案已建立，因此此目錄目前是待部署的後端基礎，尚未連線啟用。

部署順序：
1. 建立專用 Supabase 專案（Free 方案即可）。
2. 依序在 SQL Editor 執行 `supabase/migrations/` 內所有 Migration，按檔名前方流水號由小到大執行（001 至 010），不可跳過中間版本。
3. 部署 `manage-accounts` Edge Function。Supabase 會自動提供 `SUPABASE_URL`、
   `SUPABASE_ANON_KEY` 與 `SUPABASE_SERVICE_ROLE_KEY` 等平台保留環境變數；
   不要在 Secrets 頁面自行建立 `SUPABASE_*` 名稱，也不要把 service-role key 放進前端或 Git。
4. 在 GitHub repository 的 Settings → Secrets and variables → Actions 新增兩個 Repository secrets：
   `VITE_SUPABASE_URL`（專用專案 URL）及 `VITE_SUPABASE_ANON_KEY`（Supabase 公開 anon/publishable key）。
   這兩項只供前端連線；不得使用 service-role key。
5. 在 Supabase Dashboard 的 Authentication → Users 建立第一位使用者。若首個帳號名稱採用 `sysadmin`，Email 請填入其內部雜湊別名 `d577adc54e95f42f15de2e7c134669888b7d6fb74df97bd62cb4f5b73c281db4@accounts.logtogether.invalid`，設定初始密碼並確認使用者。其他帳號名稱會由程式自動轉換為相同規則的內部別名。
6. 在 SQL Editor 將該使用者升為第一位系統管理員（將 Email 換成實際建立的內部帳號）：

   ```sql
   insert into public.user_profiles (user_id, account_name, nickname, role, approval_status)
   select id, 'sysadmin', 'sysadmin', 'system_admin', 'approved'
   from auth.users
   where email = 'd577adc54e95f42f15de2e7c134669888b7d6fb74df97bd62cb4f5b73c281db4@accounts.logtogether.invalid';
   ```

7. 確認 RLS、手機裝置鎖定、停用帳號及至少保留一位系統管理員的行為。
8. GitHub Pages 預覽工作流程會在編譯時讀取上述兩個 GitHub Actions secrets；缺少任一項會停止部署，正式預覽也不會退回無登入的本機模式。完成設定後重新執行預覽工作流程，再測試登入、離線恢復及管理員操作。

## 尚未宣稱完成的部分

- 尚未連接真實 Supabase 專案。
- 尚未部署 Edge Function 或執行 SQL migration。
- 前端登入閘門、帳號管理畫面、個人暱稱／密碼設定及離線授權快取已有初版程式；仍待專案設定與端到端測試。
- 尚未完成第二台手機拒絕登入的實際測試。
- 案件成員管理與 RLS migration 尚未在真實 Supabase 專案執行或端到端驗證。
- 前端尚未整合真實案件成員管理介面及本機／雲端案件資料同步。
- 本機既有案件資料仍沒有可靠的真實 user ID 對應；不可在未完成帳號綁定及資料遷移前，直接開啟雲端 RLS 同步。


## Local account ownership and case permissions

The local workspace now carries stable account identity fields instead of treating display names as authorization:

- Each case stores `creatorUserId` and case membership identities (`userId`, nickname snapshot, and `owner/admin/member` role).
- Each observation stores `authorUserId`. Only that author can edit or delete the observation; a case owner or administrator does not gain permission to edit another person's record.
- Existing local prototype data is assigned to the first authenticated account on the device. Legacy `local-user` and nickname-only demonstration members are converted to that account's owner identity; nickname strings never grant access.
- Each account uses a separate local SQLite/IndexedDB workspace, auth cache, and sync queue on the same device. The legacy workspace remains assigned to its original owner; switching accounts never opens another account's unsynchronized observations.
- Local case lists and history are filtered by authenticated membership. Case and zone management is limited to the creator or case administrators.
- Case member UI and authenticated RPC client are implemented for cloud-backed cases. The action remains unavailable for local-only cases until a dedicated LOG TOGETHER Supabase project exists and that case has been synced. The local demonstration nickname prompt has been removed.

## Manual-sync data foundation

The local relational schema now includes `sync_entity_map`, alongside the existing `sync_queue` and `sync_conflicts` tables. It records entity type, local ID, remote ID, owning account, local revision, last-synced revision, server timestamp, and sync state. Case, zone, and observation IDs remain stable UUIDs so later manual sync can preserve relationships.

This is a data foundation only: upload/download, conflict resolution UI, and cloud case membership activation are not enabled until the dedicated project and sync workflow are configured.


## Offline sync queue foundation

Local workspace saves now compare the last committed snapshot with the new snapshot and append changed entities to a durable local queue. Supported queue entities are cases, zones, observations and their edit history, photos, attendance events, and GPS track metadata. GPS point streams remain in their dedicated paged storage path and are intentionally not expanded into one queue row per location fix.

- New entities become `create`; changed entities become `update`; removed entities and soft-deleted observations/tracks become `delete`.
- Pending/failed work for the same entity is coalesced to the newest local state. An item already in flight or marked synced is not silently overwritten.
- Every queue item carries an idempotency key, payload snapshot, attempt count, last error, and retry schedule. A separate `conflict` state prevents field conflicts from being mistaken for transient network failures.
- Retry delay uses exponential backoff starting at 30 seconds and capped at 24 hours. Failed items can be returned to the pending queue by the user.
- Native Android stores queue/conflict rows in the SQLCipher-backed SQLite database. Browser mode stores them in the existing IndexedDB database; the localStorage fallback uses a separate queue key.
- Conflict rows preserve both local and remote field values and timestamps. Conflict queue entries are held aside from retryable failures; resolution status can be retained without discarding the original values.

This phase does not enable cloud transport. The queue is durable local preparation, not proof that data has reached a server. A dedicated LOG TOGETHER Supabase project, authenticated upload/download adapter, field-level merge engine, photo upload flow, and paged GPS point transfer are still required before users can perform a real manual sync.


## Manual cloud synchronization

The local-first queue is connected to a dedicated Supabase transport in `src/services/supabaseSync.ts`.
Cloud operations are explicit: users press **開始上傳同步** or **下載雲端資料**; no always-on background sync is enabled.

- Upload queue batches drain sequentially with parent-before-child ordering (case → zone → observation). Deletions run child-first.
- Case member assignments are synchronized through the protected `add_project_member_by_user_id` RPC after the case exists.
- Observation records retain their original author and case identity. RLS continues to enforce the case membership and author-only edit rules.
- GPS track metadata is uploaded first. GPS coordinates are read locally in keyset pages of 500 points and upserted by stable point ID. The server stores the last completed sequence number in `gps_track_sync_progress`; retries resume from that checkpoint.
- Photos are compressed JPEG data URLs in the local workspace. Upload uses a stable private Storage object path and upsert semantics; photo metadata is stored in `observation_photos`. Download uses short-lived signed URLs and stores the downloaded image locally.
- Every queue operation uses an idempotency key recorded only after the associated upload succeeds. A retry after a partial failure safely repeats the current entity operation.
- Queue items keep the pre-edit base payload. On updates, the transport compares base/local/remote field values: independent field edits merge automatically; fields changed on both sides are recorded as conflicts. The user can retain the local value (which queues a retry against the remote baseline) or adopt the remote value.
- A manual upload session drains multiple bounded batches. If connectivity is lost during an active session, failed items remain queued with backoff; when the browser reports the connection restored, the active session resumes. If the app is closed while an item is marked uploading, startup recovers that item and resumes the previously interrupted session. There is no automatic background sync when the user has not started a session.
- Download writes GPS points in pages to the local GPS store and merges remote cases, zones, records, attendance and photos without re-queuing the downloaded rows.

### Cloud setup and remaining verification

Apply every SQL migration in `supabase/migrations/` in ascending filename order. In addition to the account, case-membership, and sync foundations (001–007), the latest migrations add the shared species catalog and its normalized unique-name index (008), manager-only attendance-gap warnings (009), and immediate approval-status enforcement across case and account-owned data (010).

This code is not yet live against a real Supabase instance. The dedicated LOG TOGETHER Supabase project URL/key have not been provided, so live Auth, RLS, Storage upload/download, two-device conflict tests, and real interrupted-network resume tests remain blocked. Do not use the separate scheduling application's Supabase project. GitHub Actions validates TypeScript/Vite compilation and unit tests. SQL migrations and SQL regression scripts have not yet been executed against the dedicated Supabase database; they still require database-side verification.
