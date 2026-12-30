import { useState } from 'react'
import type { FormEvent } from 'react'
import { changeOwnPassword, updateOwnNickname } from '../services/auth'
import type { AccountProfile } from '../services/auth'
import './auth.css'

type Props = { profile: AccountProfile; offline: boolean; onProfileChange: (profile: AccountProfile) => void; onClose: () => void }

export default function PersonalAccountSettings({ profile, offline, onProfileChange, onClose }: Props) {
  const [nickname, setNickname] = useState(profile.nickname)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function saveNickname(event: FormEvent) {
    event.preventDefault()
    if (busy || offline) return
    setBusy(true); setError(''); setMessage('')
    try {
      const updated = await updateOwnNickname(nickname)
      onProfileChange(updated); setNickname(updated.nickname); setMessage('暱稱已更新')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '暱稱更新失敗') }
    finally { setBusy(false) }
  }

  async function savePassword(event: FormEvent) {
    event.preventDefault()
    if (busy || offline) return
    if (newPassword.length < 6) { setError('新密碼至少需要 6 個字元'); return }
    if (newPassword !== confirmPassword) { setError('兩次輸入的新密碼不一致'); return }
    setBusy(true); setError(''); setMessage('')
    try {
      await changeOwnPassword(newPassword)
      setNewPassword(''); setConfirmPassword(''); setMessage('密碼已更新。請妥善保管新密碼。')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '密碼更新失敗') }
    finally { setBusy(false) }
  }

  return <div className="account-overlay" role="dialog" aria-modal="true" aria-label="個人帳號設定">
    <section className="account-dialog personal-account-dialog">
      <header><div><span>PERSONAL ACCOUNT</span><h2>個人帳號設定</h2><p>帳號：{profile.accountName}</p></div><button onClick={onClose} aria-label="關閉">×</button></header>
      {offline && <div className="account-message">目前離線中，可以繼續使用已保存的本機資料；暱稱與密碼修改需連線後操作。</div>}
      {error && <div className="account-message error" role="alert">{error}</div>}
      {message && <div className="account-message" role="status">{message}</div>}
      <form className="account-create" onSubmit={saveNickname}>
        <h3>修改暱稱</h3>
        <div className="account-fields"><label>顯示暱稱<input value={nickname} onChange={event => setNickname(event.target.value)} maxLength={40} required disabled={busy || offline}/></label></div>
        <button className="auth-submit" disabled={busy || offline || nickname.trim() === profile.nickname}>儲存暱稱</button>
      </form>
      <form className="account-create" onSubmit={savePassword}>
        <h3>修改登入密碼</h3>
        <div className="account-fields">
          <label>新密碼<input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} minLength={6} autoComplete="new-password" required disabled={busy || offline} placeholder="至少 6 個字元"/></label>
          <label>再次輸入新密碼<input type="password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} minLength={6} autoComplete="new-password" required disabled={busy || offline} placeholder="再次確認新密碼"/></label>
        </div>
        <button className="auth-submit" disabled={busy || offline}>更新密碼</button>
      </form>
    </section>
  </div>
}