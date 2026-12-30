import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { addCaseMember, listCaseMembers, listAvailableCaseAccounts, listVisibleApprovedAccounts, removeCaseMember, updateCaseMemberRole } from '../services/auth'
import type { AvailableCaseAccount, CaseMemberAccount } from '../services/auth'
import type { ProjectMemberIdentity } from '../services/storage'

type Props = {
  projectId: string
  projectName: string
  offline: boolean
  localMode: boolean
  localMembers: ProjectMemberIdentity[]
  onAddLocal: (account: AvailableCaseAccount, role: 'member' | 'admin') => void
  onRemoveLocal: (userId: string) => void
  onRoleChangeLocal: (userId: string, role: 'member' | 'admin') => void
  onClose: () => void
}

export default function CaseMemberManagement({ projectId, projectName, offline, localMode, localMembers, onAddLocal, onRemoveLocal, onRoleChangeLocal, onClose }: Props) {
  const [members, setMembers] = useState<CaseMemberAccount[]>([])
  const [availableAccounts, setAvailableAccounts] = useState<AvailableCaseAccount[]>([])
  const [accountName, setAccountName] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function refresh() {
    if (localMode) {
      setAvailableAccounts(accountName.trim() ? await listVisibleApprovedAccounts(accountName) : [])
      return
    }
    const [nextMembers, nextAccounts] = await Promise.all([listCaseMembers(projectId), listAvailableCaseAccounts(projectId)])
    setMembers(nextMembers)
    setAvailableAccounts(nextAccounts)
  }
  useEffect(() => {
    let active = true
    const load = localMode
      ? Promise.resolve().then(() => { if (active) setAvailableAccounts([]) })
      : Promise.all([listCaseMembers(projectId), listAvailableCaseAccounts(projectId)]).then(([nextMembers, nextAccounts]) => {
          if (active) { setMembers(nextMembers); setAvailableAccounts(nextAccounts) }
        })
    load.catch(reason => { if (active) setError(reason instanceof Error ? reason.message : '讀取案件成員或可加入帳號失敗') })
    return () => { active = false }
  }, [projectId, localMode])

  useEffect(() => {
    if (!localMode || !accountName.trim() || offline) return
    let active = true
    const timer = window.setTimeout(() => {
      listVisibleApprovedAccounts(accountName).then(accounts => {
        if (active) setAvailableAccounts(accounts)
      }).catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : '搜尋可加入帳號失敗')
      })
    }, 180)
    return () => { active = false; window.clearTimeout(timer) }
  }, [accountName, localMode, offline])

  const displayedMembers = localMode
    ? localMembers.map(member => ({
        user_id: member.userId,
        membership_role: member.role,
        joined_at: '',
        user_profiles: { nickname: member.nickname, account_name: availableAccounts.find(account => account.user_id === member.userId)?.account_name ?? '' },
      } as CaseMemberAccount))
    : members
  const activeIds = new Set(displayedMembers.map(member => member.user_id))
  const filteredAccounts = availableAccounts.filter(account => !activeIds.has(account.user_id))

  async function add(event: FormEvent) {
    event.preventDefault()
    if (offline || busy || !accountName.trim()) return
    setBusy(true); setError(''); setMessage('')
    try {
      if (localMode) {
        const account = filteredAccounts.find(item => item.account_name.toLocaleLowerCase() === accountName.trim().toLocaleLowerCase())
        if (!account) throw new Error('請從帳號建議清單選擇有效帳號')
        onAddLocal(account, role)
      } else {
        await addCaseMember(projectId, accountName, role)
        await refresh()
      }
      setAccountName('')
      setMessage(localMode ? '成員已加入本機案件；案件同步上傳時會一併建立雲端成員關係' : '案件成員已新增或重新加入')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '新增成員失敗') }
    finally { setBusy(false) }
  }
  async function remove(userId: string) {
    if (offline || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      if (localMode) onRemoveLocal(userId)
      else { await removeCaseMember(projectId, userId); await refresh() }
      setMessage(localMode ? '已從本機案件移除成員' : '已移除此案件成員；既有調查紀錄仍會保留')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '移除成員失敗') }
    finally { setBusy(false) }
  }

  async function changeRole(userId: string, nextRole: 'member' | 'admin') {
    if (offline || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      if (localMode) onRoleChangeLocal(userId, nextRole)
      else { await updateCaseMemberRole(projectId, userId, nextRole); await refresh() }
      setMessage(nextRole === 'admin' ? '已升級為案件管理員' : '已調整為一般成員')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '變更案件角色失敗') }
    finally { setBusy(false) }
  }

  return <div className="account-overlay" role="dialog" aria-modal="true" aria-label="案件成員管理">
    <section className="account-dialog">
      <header><div><span>CASE MEMBERS</span><h2>案件成員管理</h2><p>{projectName}</p></div><button onClick={onClose} aria-label="關閉">×</button></header>
      {localMode && <div className="account-message">本機案件：成員指派會先保存在本機，案件上傳同步時再建立雲端成員關係。</div>}
      {offline && <div className="account-message error">目前為離線模式，無法查詢帳號或變更成員。</div>}
      {error && <div className="account-message error" role="alert">{error}</div>}
      {message && <div className="account-message">{message}</div>}
      <form className="account-create" onSubmit={add}>
        <h3>新增成員</h3>
        <div className="account-fields">
          <label>選擇帳號<input list={`case-accounts-${projectId}`} value={accountName} onChange={event => setAccountName(event.target.value)} required maxLength={64} placeholder="輸入帳號或暱稱搜尋" disabled={offline || busy}/><datalist id={`case-accounts-${projectId}`}>{filteredAccounts.map(account => <option key={account.user_id} value={account.account_name} label={account.nickname}/>)}</datalist></label>
          <label>案件角色<select value={role} onChange={event => setRole(event.target.value as 'member' | 'admin')} disabled={offline || busy}><option value="member">一般成員</option><option value="admin">案件管理員</option></select></label>
        </div>
        <button className="auth-submit" disabled={offline || busy || !accountName.trim()}>{busy ? '處理中…' : '新增成員'}</button>
        <small>輸入帳號開頭即可從目前帳號可見範圍內的已核准帳號中選取；已加入本案件的帳號不會列出。</small>
      </form>
      <div className="account-list-heading"><h3>目前成員</h3><button onClick={() => refresh().catch(reason => setError(String(reason)))} disabled={busy || localMode}>重新整理</button></div>
      <div className="account-list">{displayedMembers.map(member => {
        const name = member.user_profiles?.nickname || member.user_profiles?.account_name || '未知帳號'
        const isOwner = member.membership_role === 'owner'
        return <article key={member.user_id}>
          <div className="account-row-main"><strong>{name}</strong><span>{member.user_profiles?.account_name ?? ''}</span><small>{isOwner ? '案件建立者' : member.membership_role === 'admin' ? '案件管理員' : '一般成員'}</small></div>
          {!isOwner && <div className="account-row-actions">
            <label className="sr-only" htmlFor={`case-role-${member.user_id}`}>調整{name}的案件角色</label>
            <select id={`case-role-${member.user_id}`} value={member.membership_role === 'admin' ? 'admin' : 'member'} disabled={offline || busy} onChange={event => void changeRole(member.user_id, event.target.value as 'member' | 'admin')}>
              <option value="member">一般成員</option><option value="admin">案件管理員</option>
            </select>
            <button onClick={() => remove(member.user_id)} disabled={offline || busy}>移出案件</button>
          </div>}
        </article>
      })}{displayedMembers.length === 0 && !error && <p>目前沒有可顯示的案件成員。</p>}</div>
    </section>
  </div>
}
