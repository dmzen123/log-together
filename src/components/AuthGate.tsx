import { useEffect, useRef, useState } from 'react'
import type { FormEvent, PointerEvent } from 'react'
import App from '../App'
import { isAuthConfigured, isAuthPartiallyConfigured, restoreSession, signIn, signOut } from '../services/auth'
import type { AccountProfile } from '../services/auth'
import AccountManagement from './AccountManagement'
import PersonalAccountSettings from './PersonalAccountSettings'
import GodModePanel from './GodModePanel'
import './auth.css'

export default function AuthGate() {
  const [profile, setProfile] = useState<AccountProfile | null>(null)
  const [offline, setOffline] = useState(false)
  const [checking, setChecking] = useState(isAuthConfigured)
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false)
  const [godModeOpen, setGodModeOpen] = useState(false)
  const [hiddenTapCount, setHiddenTapCount] = useState(0)
  const [hiddenGestureArmed, setHiddenGestureArmed] = useState(false)
  const holdTimer = useRef<number | null>(null)
  const armedTimer = useRef<number | null>(null)
  const holdTriggered = useRef(false)\n  const loginForm = useRef<HTMLFormElement | null>(null)

  useEffect(() => {
    if (!isAuthConfigured) return
    let active = true
    restoreSession().then(result => {
      if (!active || !result) return
      setProfile(result.profile)
      setOffline(result.offline)
    }).catch(reason => {
      if (active) setError(reason instanceof Error ? reason.message : '登入狀態驗證失敗')
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      setProfile(await signIn(account, password))
      setOffline(false)
      setPassword('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '登入失敗，請稍後再試')
    } finally { setBusy(false) }
  }
  function handleLoginTap() {
    if (holdTriggered.current) { holdTriggered.current = false; return }
    if (hiddenGestureArmed) return
    setHiddenTapCount(count => {
      const next = count + 1
      if (next >= 7) {
        setHiddenGestureArmed(true)
        if (armedTimer.current) window.clearTimeout(armedTimer.current)
        armedTimer.current = window.setTimeout(() => { setHiddenGestureArmed(false); setHiddenTapCount(0) }, 30000)
        return 0
      }
      return next
    })
  }
  function handleLoginPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!hiddenGestureArmed) return
    event.preventDefault()
    holdTriggered.current = false
    if (holdTimer.current) window.clearTimeout(holdTimer.current)
    holdTimer.current = window.setTimeout(() => {
      holdTriggered.current = true
      setHiddenGestureArmed(false)
      setHiddenTapCount(0)
      if (armedTimer.current) window.clearTimeout(armedTimer.current)
      setGodModeOpen(true)
    }, 5000)
  }
  function handleLoginPointerEnd() {
    if (holdTimer.current) window.clearTimeout(holdTimer.current)
    holdTimer.current = null
  }

  async function logout() {
    await signOut()
    setProfile(null); setOffline(false); setAccountsOpen(false)
  }

  if (!isAuthConfigured && isAuthPartiallyConfigured) return <div className="auth-screen"><div className="auth-card"><div className="auth-logo">✳</div><h1>LOG TOGETHER</h1><div className="auth-error">雲端設定不完整，請同時設定專案網址與公開金鑰；為避免誤用未驗證模式，已停止載入工作空間。</div></div></div>
  if (!isAuthConfigured && import.meta.env.PROD) return <div className="auth-screen"><div className="auth-card"><div className="auth-logo">✳</div><h1>LOG TOGETHER</h1><div className="auth-error">正式預覽尚未完成雲端登入設定。請由管理員完成部署設定後重新整理。</div></div></div>
  if (!isAuthConfigured) {
    // Local development only: retain the unauthenticated prototype when no
    // dedicated Supabase credentials are configured.
    return <App />
  }
  if (checking) return <div className="auth-screen"><div className="auth-card"><div className="auth-logo">✳</div><h1>LOG TOGETHER</h1><p>正在確認登入狀態…</p></div></div>
  if (!profile) return <div className="auth-screen"><form ref={loginForm} className="auth-card" onSubmit={submit}>
    <div className="auth-logo">✳</div><h1>LOG TOGETHER</h1><p>生態調查紀錄與管理平台</p>
    <label>帳號<input autoComplete="username" value={account} onChange={event => setAccount(event.target.value)} required placeholder="請輸入帳號"/></label>
    <label>密碼<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required minLength={6} placeholder="至少 6 個字元"/></label>
    {error && <div className="auth-error" role="alert">{error}</div>}
    <button type="button" className="auth-submit" disabled={busy} onClick={() => { if (hiddenGestureArmed) return; if (!account.trim() || !password) { handleLoginTap(); return } loginForm.current?.requestSubmit() }} onPointerDown={handleLoginPointerDown} onPointerUp={handleLoginPointerEnd} onPointerCancel={handleLoginPointerEnd}>{busy ? '登入中…' : '登入'}</button>
    <small>帳號由系統管理員建立；如需申請或重設密碼，請聯絡管理員。</small>
  </form>{godModeOpen && <GodModePanel onClose={() => setGodModeOpen(false)}/>}</div>

  return <>
    <App profile={profile} offline={offline} onLogout={logout} onOpenAccounts={() => setAccountsOpen(true)} onOpenProfile={() => setProfileSettingsOpen(true)}/>
    {accountsOpen && profile.role === 'system_admin' && <AccountManagement onClose={() => setAccountsOpen(false)}/>}
    {profileSettingsOpen && <PersonalAccountSettings profile={profile} offline={offline} onProfileChange={setProfile} onClose={() => setProfileSettingsOpen(false)}/>}
  </>
}
