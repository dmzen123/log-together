import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { addCaseMember, listAvailableCaseAccounts, listCaseMembers, removeCaseMember } from '../services/auth'
import type { AvailableCaseAccount, CaseMemberAccount } from '../services/auth'

type Props = { projectId: string; projectName: string; offline: boolean; onClose: () => void }

export default function CaseMemberManagement({ projectId, projectName, offline, onClose }: Props) {
  const [members, setMembers] = useState<CaseMemberAccount[]>([])
  const [availableAccounts, setAvailableAccounts] = useState<AvailableCaseAccount[]>([])
  const [accountName, setAccountName] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function refresh() {
    const [nextMembers, nextAccounts] = await Promise.all([listCaseMembers(projectId), listAvailableCaseAccounts(projectId)])
    setMembers(nextMembers)
    setAvailableAccounts(nextAccounts)
  }
  useEffect(() => {
    let active = true
    Promise.all([listCaseMembers(projectId), listAvailableCaseAccounts(projectId)]).then(([nextMembers, nextAccounts]) => {
      if (active) { setMembers(nextMembers); setAvailableAccounts(nextAccounts) }
    }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : '讀取案件成員或可加入帳號失敗') })
    return () => { active = false }
  }, [projectId])

  async function add(event: FormEvent) {
    event.preventDefault()
    if (offline || busy || !accountName.trim()) return
    setBusy(true); setError(''); setMessage('')
    try {
      await addCaseMember(projectId, accountName, role)
      setAccountName('')
      setMessage('案件成員已新增或重新加入')
      await refresh()
    } catch (reason) { setError(reason instanceof Error ? reason.message : '新增成員失敗') }
    finally { setBusy(false) }
  }
  async function remove(userId: string) {
    if (offline || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      await removeCaseMember(projectId, userId)
      setMessage('已移除此案件成員；既有調查紀錄仍會保留')
      await refresh()
    } catch (reason) { setError(reason instanceof Error ? reason.message : '移除成員失敗') }
    finally { setBusy(false) }
  }

  return <div className="account-overlay" role="dialog" aria-modal="true" aria-label="案件成員管理">
    <section className="account-dialog">
      <header><div><span>CASE MEMBERS</span><h2>案件成員管理</h2><p>{projectName}</p></div><button onClick={onClose} aria-label="關閉">×</button></header>
      {offline && <div className="account-message error">目前為離線模式，無法變更雲端成員。</div>}
      {error && <div className="account-message error" role="alert">{error}</div>}
      {message && <div className="account-message">{message}</div>}
      <form className="account-create" onSubmit={add}>
        <h3>新增成員</h3>
        <div className="account-fields">
          <label>選擇帳號<input list={`case-accounts-${projectId}`} value={accountName} onChange={event => setAccountName(event.target.value)} required maxLength={64} placeholder="輸入帳號或暱稱搜尋" disabled={offline || busy}/><datalist id={`case-accounts-${projectId}`}>{availableAccounts.map(account => <option key={account.user_id} value={account.account_name} label={account.nickname}/>)}</datalist></label>
          <label>案件角色<select value={role} onChange={event => setRole(event.target.value as 'member' | 'admin')} disabled={offline || busy}><option value="member">一般成員</option><option value="admin">案件管理員</option></select></label>
        </div>
        <button className="auth-submit" disabled={offline || busy || !accountName.trim()}>{busy ? '處理中…' : '新增成員'}</button>
        <small>輸入帳號開頭即可從符合的已啟用帳號中選取；括號旁會顯示對應暱稱。已加入本案件的帳號不會列出。案件建立者固定為擁有者，可設定多位案件管理員。</small>
      </form>
      <div className="account-list-heading"><h3>目前成員</h3><button onClick={() => refresh().catch(reason => setError(String(reason)))} disabled={busy}>重新整理</button></div>
      <div className="account-list">{members.map(member => {
        const name = member.user_profiles?.nickname || member.user_profiles?.account_name || '未知帳號'
        const isOwner = member.membership_role === 'owner'
        return <article key={member.user_id}>
          <div className="account-row-main"><strong>{name}</strong><span>{member.user_profiles?.account_name ?? ''}</span><small>{isOwner ? '案件建立者' : member.membership_role === 'admin' ? '案件管理員' : '一般成員'}</small></div>
          {!isOwner && <div className="account-row-actions"><button onClick={() => remove(member.user_id)} disabled={offline || busy}>移出案件</button></div>}
        </article>
      })}{members.length === 0 && !error && <p>目前沒有可顯示的案件成員。</p>}</div>
    </section>
  </div>
}
