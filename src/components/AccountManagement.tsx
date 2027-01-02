import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { manageAccounts } from '../services/auth'
import type { AccountRole } from '../services/auth'

type Account = { user_id: string; account_name: string; nickname: string; role: AccountRole; approval_status: 'approved' | 'pending' | 'disabled'; created_at: string }
type Props = { onClose: () => void }

export default function AccountManagement({ onClose }: Props) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountName, setAccountName] = useState('')
  const [nickname, setNickname] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<AccountRole>('member')
  const [resetFor, setResetFor] = useState('')
  const [resetPassword, setResetPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function refresh() {
    const result = await manageAccounts<{ accounts: Account[] }>({ action: 'list' })
    setAccounts(result.accounts)
  }
  useEffect(() => { refresh().catch(reason => setError(reason instanceof Error ? reason.message : '讀取帳號失敗')) }, [])

  async function create(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError(''); setMessage('')
    try {
      await manageAccounts({ action: 'create', accountName, nickname: nickname.trim() || accountName, password, role })
      setAccountName(''); setNickname(''); setPassword(''); setRole('member')
      setMessage('帳號已建立')
      await refresh()
    } catch (reason) { setError(reason instanceof Error ? reason.message : '建立帳號失敗') }
    finally { setBusy(false) }
  }
  async function update(userId: string, patch: Record<string, string>) {
    setBusy(true); setError(''); setMessage('')
    try { if (patch.resetMobileSession) { await manageAccounts({ action: 'reset-mobile-session', userId }); setMessage('已解除此帳號的手機登入鎖定') } else { await manageAccounts({ action: 'update', userId, ...patch }); setMessage('帳號資料已更新') } await refresh() }
    catch (reason) { setError(reason instanceof Error ? reason.message : '更新帳號失敗') }
    finally { setBusy(false) }
  }
  async function resetPasswordFor(userId: string) {
    if (resetPassword.length < 6) { setError('新密碼至少需要 6 個字元'); return }
    setBusy(true); setError('')
    try {
      await manageAccounts({ action: 'reset-password', userId, password: resetPassword })
      setResetFor(''); setResetPassword(''); setMessage('密碼已重設；該帳號的其他登入工作階段已登出')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '重設密碼失敗') }
    finally { setBusy(false) }
  }

  return <div className="account-overlay" role="dialog" aria-modal="true" aria-label="帳號管理">
    <section className="account-dialog">
      <header><div><span>ACCOUNT ADMINISTRATION</span><h2>帳號管理</h2><p>僅系統管理員可以建立帳號及調整系統角色。</p></div><button onClick={onClose} aria-label="關閉">×</button></header>
      {error && <div className="account-message error">{error}</div>}
      {message && <div className="account-message">{message}</div>}
      <form className="account-create" onSubmit={create}>
        <h3>建立帳號</h3>
        <div className="account-fields">
          <label>帳號<input value={accountName} onChange={event => setAccountName(event.target.value)} required maxLength={64} autoComplete="off"/></label>
          <label>暱稱（選填）<input value={nickname} onChange={event => setNickname(event.target.value)} placeholder="預設使用帳號名稱"/></label>
          <label>初始密碼<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={6}/></label>
          <label>帳號角色<select value={role} onChange={event => setRole(event.target.value as AccountRole)}><option value="member">一般成員</option><option value="administrative_admin">行政管理員</option><option value="system_admin">系統管理員</option></select></label>
        </div>
        <button className="auth-submit" disabled={busy}>建立帳號</button>
      </form>
      <div className="account-list-heading"><h3>現有帳號</h3><button onClick={() => refresh().catch(reason => setError(String(reason)))}>重新整理</button></div>
      <div className="account-list">{accounts.map(item => <article key={item.user_id}>
        <div className="account-row-main"><strong>{item.nickname}</strong><span>{item.account_name}</span><small>{item.role === 'system_admin' ? '系統管理員' : item.role === 'administrative_admin' ? '行政管理員' : '一般成員'} · {item.approval_status === 'approved' ? '啟用中' : item.approval_status === 'disabled' ? '已停用' : '待核准'}</small></div>
         <div className="account-row-actions">
           {item.role !== 'system_admin' && <>
             <select aria-label="調整角色" value={item.role} disabled={busy} onChange={event => update(item.user_id, { role: event.target.value })}><option value="member">一般成員</option><option value="administrative_admin">行政管理員</option><option value="system_admin">系統管理員</option></select>
             <button onClick={() => update(item.user_id, { approvalStatus: item.approval_status === 'disabled' ? 'approved' : 'disabled' })} disabled={busy}>{item.approval_status === 'disabled' ? '重新啟用' : '停用'}</button>
             <button onClick={() => update(item.user_id, { resetMobileSession: 'true' })} disabled={busy}>解除手機登入</button>
           </>}
           <button onClick={() => { setResetFor(resetFor === item.user_id ? '' : item.user_id); setResetPassword('') }} disabled={busy}>重設密碼</button>
         </div>
        {resetFor === item.user_id && <div className="account-reset"><input type="password" value={resetPassword} onChange={event => setResetPassword(event.target.value)} minLength={6} placeholder="輸入新密碼（至少 6 字元）"/><button onClick={() => resetPasswordFor(item.user_id)} disabled={busy}>確認重設</button></div>}
      </article>)}</div>
    </section>
  </div>
}
