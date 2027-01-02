import { Capacitor } from '@capacitor/core'
import { createSecureId } from './secureId'
import { bindAuthDeviceOwner, loadAuthDeviceOwner, loadAuthSessionCache, restoreActiveAccountWorkspace, saveAuthSessionCache, setActiveAccountWorkspace } from './storage'

export type AccountRole = 'member' | 'administrative_admin' | 'system_admin'
export type AccountProfile = {
  userId: string
  accountName: string
  nickname: string
  role: AccountRole
  approvalStatus: 'approved' | 'pending' | 'disabled'
}
type AuthSession = { access_token: string; refresh_token: string; expires_at?: number; expires_in?: number; user: { id: string } }
type CachedAuth = { session: AuthSession; profile: AccountProfile; savedAt: string }
const DEVICE_KEY = 'log-together-device-v1'
const config = {
  url: (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, ''),
  anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
}
export const isAuthConfigured = Boolean(config.url && config.anonKey)
export const isAuthPartiallyConfigured = Boolean(config.url || config.anonKey)
export const isMobileDevice = Capacitor.isNativePlatform()

async function readCache(): Promise<CachedAuth | null> {
  try {
    const value = await loadAuthSessionCache()
    return value ? JSON.parse(value) as CachedAuth : null
  } catch { return null }
}
async function writeCache(value: CachedAuth | null): Promise<void> {
  await saveAuthSessionCache(value ? JSON.stringify(value) : null)
}
function deviceId(): string {
  let value = localStorage.getItem(DEVICE_KEY)
  if (!value) {
    value = createSecureId()
    localStorage.setItem(DEVICE_KEY, value)
  }
  return value
}
async function syntheticEmail(accountName: string): Promise<string> {
  const normalized = accountName.trim().toLocaleLowerCase('en-US')
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized))
  const localPart = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
  return `${localPart}@accounts.logtogether.invalid`
}
async function request(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  return fetch(`${config.url}${path}`, {
    ...init,
    headers: {
      apikey: config.anonKey,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  })
}
async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(typeof body.message === 'string' ? body.message : typeof body.error_description === 'string' ? body.error_description : typeof body.error === 'string' ? body.error : '雲端服務暫時無法處理要求')
  return body as T
}
async function loadProfile(userId: string, token: string): Promise<AccountProfile> {
  const response = await request(`/rest/v1/user_profiles?user_id=eq.${encodeURIComponent(userId)}&select=user_id,account_name,nickname,role,approval_status&limit=1`, {}, token)
  const rows = await responseJson<Record<string, string>[]>(response)
  const row = rows[0]
  if (!row) throw new Error('帳號尚未完成啟用，請聯絡系統管理員')
  if (row.approval_status !== 'approved') throw new Error(row.approval_status === 'disabled' ? '此帳號已停用，請聯絡系統管理員' : '此帳號尚未核准')
  return { userId: row.user_id, accountName: row.account_name, nickname: row.nickname, role: row.role as AccountRole, approvalStatus: row.approval_status as AccountProfile['approvalStatus'] }
}
async function claimPhone(token: string): Promise<void> {
  if (!isMobileDevice) return
  const response = await request('/rest/v1/rpc/claim_mobile_session', {
    method: 'POST',
    body: JSON.stringify({ p_device_id: deviceId() }),
  }, token)
  const claimed = await responseJson<boolean>(response)
  if (!claimed) throw new Error('這個帳號已在另一台手機登入。請先在原手機登出，或請系統管理員重設手機登入狀態。')
}
export async function signIn(accountName: string, password: string): Promise<AccountProfile> {
  if (!isAuthConfigured) throw new Error('尚未設定 LOG TOGETHER 專用雲端連線')
  const normalized = accountName.trim()
  if (!normalized || password.length < 6) throw new Error('請輸入帳號及至少 6 個字元的密碼')
  const response = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email: await syntheticEmail(normalized), password }),
  })
  const received = await responseJson<AuthSession>(response)
  const session: AuthSession = { ...received, expires_at: received.expires_at ?? Math.floor(Date.now() / 1000) + (received.expires_in ?? 3600) }
  let phoneClaimed = false
  try {
    const profile = await loadProfile(session.user.id, session.access_token)
    await setActiveAccountWorkspace(profile.userId)
    const owner = await loadAuthDeviceOwner()
    if (owner && owner.userId !== profile.userId) {
      throw new Error(`這台裝置的本機資料已綁定帳號「${owner.accountName}」，請使用原帳號或另一台裝置登入。`)
    }
    await claimPhone(session.access_token)
    phoneClaimed = isMobileDevice
    await bindAuthDeviceOwner(profile.userId, profile.accountName, profile.nickname)
    await writeCache({ session, profile, savedAt: new Date().toISOString() })
    return profile
  } catch (error) {
    if (phoneClaimed) await request('/rest/v1/rpc/release_mobile_session', { method: 'POST', body: '{}' }, session.access_token).catch(() => undefined)
    await request('/auth/v1/logout', { method: 'POST' }, session.access_token).catch(() => undefined)
    throw error
  }
}
export async function restoreSession(): Promise<{ profile: AccountProfile; offline: boolean } | null> {
  await restoreActiveAccountWorkspace()
  const cached = await readCache()
  if (!cached) return null
  await setActiveAccountWorkspace(cached.profile.userId)
  try {
    const owner = await loadAuthDeviceOwner()
    if (owner && owner.userId !== cached.profile.userId) throw new Error('本機資料帳號綁定不一致，為保護資料已停止登入')
    let session = cached.session
    if (session.expires_at && session.expires_at * 1000 < Date.now() + 60_000) {
      const refreshed = await request('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      })
      const received = await responseJson<AuthSession>(refreshed)
      session = { ...received, expires_at: received.expires_at ?? Math.floor(Date.now() / 1000) + (received.expires_in ?? 3600) }
    }
    const userResponse = await request('/auth/v1/user', {}, session.access_token)
    const user = await responseJson<{ id: string }>(userResponse)
    const profile = await loadProfile(user.id, session.access_token)
    await claimPhone(session.access_token)
    await bindAuthDeviceOwner(profile.userId, profile.accountName, profile.nickname)
    await writeCache({ session, profile, savedAt: new Date().toISOString() })
    return { profile, offline: false }
  } catch (error) {
    if (error instanceof TypeError) {
      // Previously authenticated devices may continue working offline with
      // their cached identity. No new account or privilege can be created offline.
      if (cached.profile.approvalStatus === 'approved') return { profile: cached.profile, offline: true }
    }
    await writeCache(null)
    throw error
  }
}
export async function signOut(): Promise<void> {
  const cached = await readCache()
  if (cached) {
    if (isMobileDevice) {
      await request('/rest/v1/rpc/release_mobile_session', { method: 'POST', body: '{}' }, cached.session.access_token).catch(() => undefined)
    }
    await request('/auth/v1/logout', { method: 'POST' }, cached.session.access_token).catch(() => undefined)
  }
  await writeCache(null)
}
export async function manageAccounts<T = unknown>(body: Record<string, unknown>): Promise<T> {
  const cached = await readCache()
  if (!cached) throw new Error('請先登入系統管理員帳號')
  const response = await request('/functions/v1/manage-accounts', {
    method: 'POST',
    body: JSON.stringify(body),
  }, cached.session.access_token)
  return responseJson<T>(response)
}
export async function updateOwnNickname(nickname: string): Promise<AccountProfile> {
  const value = nickname.trim()
  if (!value || value.length > 40) throw new Error('暱稱不可空白，且最多 40 個字元')
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效')
  const response = await request('/rest/v1/user_profiles?user_id=eq.' + encodeURIComponent(cached.profile.userId), {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ nickname: value }),
  }, cached.session.access_token)
  const rows = await responseJson<Array<{ nickname: string }>>(response)
  if (!rows[0]) throw new Error('暱稱更新失敗，請重新登入後再試')
  const profile = { ...cached.profile, nickname: rows[0].nickname }
  await writeCache({ ...cached, profile, savedAt: new Date().toISOString() })
  return profile
}
export async function changeOwnPassword(password: string): Promise<void> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效')
  if (password.length < 6) throw new Error('密碼至少需要 6 個字元')
  const response = await request('/auth/v1/user', {
    method: 'PUT',
    body: JSON.stringify({ password }),
  }, cached.session.access_token)
  await responseJson(response)
}

export type CaseMemberAccount = {
  user_id: string
  membership_role: 'owner' | 'admin' | 'member'
  joined_at: string
  user_profiles: { nickname: string; account_name: string } | null
}
export async function listCaseMembers(projectId: string): Promise<CaseMemberAccount[]> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入')
  const query = new URLSearchParams({
    project_id: `eq.${projectId}`,
    removed_at: 'is.null',
    select: 'user_id,membership_role,joined_at,user_profiles(nickname,account_name)',
    order: 'joined_at.asc',
  })
  const response = await request(`/rest/v1/project_members?${query.toString()}`, {}, cached.session.access_token)
  return responseJson<CaseMemberAccount[]>(response)
}
export type AvailableCaseAccount = { user_id: string; account_name: string; nickname: string }

/** Searches approved accounts through a narrow server-side RPC for local-first member assignment. */
export async function listVisibleApprovedAccounts(searchText: string): Promise<AvailableCaseAccount[]> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入')
  if (!searchText.trim()) return []
  const response = await request('/rest/v1/rpc/search_approved_case_accounts', {
    method: 'POST',
    body: JSON.stringify({ p_query: searchText.trim() }),
  }, cached.session.access_token)
  return responseJson<AvailableCaseAccount[]>(response)
}

export async function listAvailableCaseAccounts(projectId: string): Promise<AvailableCaseAccount[]> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入')
  const response = await request('/rest/v1/rpc/list_available_case_accounts', {
    method: 'POST',
    body: JSON.stringify({ p_project_id: projectId }),
  }, cached.session.access_token)
  return responseJson<AvailableCaseAccount[]>(response)
}
export async function addCaseMember(projectId: string, accountName: string, role: 'member' | 'admin'): Promise<void> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入')
  const response = await request('/rest/v1/rpc/add_project_member', {
    method: 'POST',
    body: JSON.stringify({ p_project_id: projectId, p_account_name: accountName.trim(), p_membership_role: role }),
  }, cached.session.access_token)
  await responseJson(response)
}
export async function removeCaseMember(projectId: string, userId: string): Promise<void> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入')
  const response = await request('/rest/v1/rpc/remove_project_member', {
    method: 'POST',
    body: JSON.stringify({ p_project_id: projectId, p_user_id: userId }),
  }, cached.session.access_token)
  await responseJson(response)
}

export async function updateCaseMemberRole(projectId: string, userId: string, role: 'member' | 'admin'): Promise<void> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入')
  const query = new URLSearchParams({
    project_id: `eq.${projectId}`,
    user_id: `eq.${userId}`,
    removed_at: 'is.null',
  })
  const response = await request(`/rest/v1/project_members?${query.toString()}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ membership_role: role }),
  }, cached.session.access_token)
  const rows = await responseJson<Array<{ user_id: string }>>(response)
  if (!rows.length) throw new Error('角色更新未成功；請確認你仍有此案件的管理權限')
}


/** Returns the current authenticated access token for the sync transport. */
export async function getSyncAccessToken(): Promise<string> {
  const cached = await readCache()
  if (!cached) throw new Error('登入狀態已失效，請重新登入後同步')
  return cached.session.access_token
}


export type GodModeAccount = {
  user_id: string
  account_name: string
  nickname: string
  role: AccountRole
  approval_status: 'approved' | 'pending' | 'disabled'
  created_at: string
  updated_at: string
}
async function godModeRequest<T = unknown>(body: Record<string, unknown>, godToken?: string): Promise<T> {
  const cached = await readCache()
  const headers: Record<string, string> = {}
  if (cached?.session.access_token) headers.Authorization = `Bearer ${cached.session.access_token}`
  if (godToken) headers['x-god-mode-token'] = godToken
  const response = await request('/functions/v1/god-mode', { method: 'POST', headers, body: JSON.stringify(body) })
  return responseJson<T>(response)
}
export async function initializeGodMode(): Promise<{credential:string}> {
  return godModeRequest<{success:boolean;credential:string}>({action:'initialize'})
}
export async function verifyGodMode(credential:string): Promise<{token:string;expiresInSeconds:number}> {
  return godModeRequest<{success:boolean;token:string;expiresInSeconds:number}>({action:'verify',credential})
}
export async function godModeAction<T = unknown>(token:string, action:string, values:Record<string,unknown> = {}):Promise<T> {
  return godModeRequest<T>({action,...values},token)
}

export async function getGodModeStatus(): Promise<{initialized:boolean}> {
  return godModeRequest<{initialized:boolean}>({action:'status'})
}
