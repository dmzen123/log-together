import { useEffect, useState } from 'react'
import { godModeAction, getGodModeStatus, initializeGodMode, signIn, verifyGodMode } from '../services/auth'
import type { GodModeAccount, AccountRole } from '../services/auth'

type Props = { onClose: () => void }
const roleLabel: Record<AccountRole, string> = { member: '一般使用者', administrative_admin: '行政管理員', system_admin: '系統管理員' }

export default function GodModePanel({ onClose }: Props) {
  const [credential, setCredential] = useState('')
  const [token, setToken] = useState('')
  const [accounts, setAccounts] = useState<GodModeAccount[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [generated, setGenerated] = useState('')
  const [rotationId, setRotationId] = useState('')
  const [confirmedSaved, setConfirmedSaved] = useState(false)
  const [initialized, setInitialized] = useState<boolean | null>(null)
  const [bootstrap, setBootstrap] = useState({account:'',password:''})
  const [form, setForm] = useState({ accountName: '', nickname: '', password: '', role: 'member' as AccountRole })
  const [resetPasswords, setResetPasswords] = useState<Record<string,string>>({})

  useEffect(() => { getGodModeStatus().then(v=>setInitialized(v.initialized)).catch(e=>setError(e instanceof Error ? e.message : '無法讀取設定狀態')) }, [])

  async function refresh() {
    if (!token) return
    const result = await godModeAction<{accounts:GodModeAccount[]}>(token, 'list')
    setAccounts(result.accounts)
  }
  useEffect(() => {
    if (!token) return
    refresh().catch(e => { setError(e instanceof Error ? e.message : '讀取帳號失敗'); setToken('') })
    return undefined
  }, [token])

  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try { await task() } catch (e) { setError(e instanceof Error ? e.message : '操作失敗') }
    finally { setBusy(false) }
  }
  async function initialize() {
    await run(async () => {
      await signIn(bootstrap.account, bootstrap.password)
      const result = await initializeGodMode()
      setGenerated(result.credential)
      setRotationId((result as {rotationId?:string}).rotationId || '')
      setInitialized(false)
      setMessage('已產生首次憑證。請先保存並確認，確認前上帝模式尚未啟用。')
    })
  }
  async function login() {
    await run(async () => {
      const result = await verifyGodMode(credential.trim())
      setToken(result.token); setCredential(''); setMessage('驗證成功。閒置 5 分鐘後會自動失效。')
    })
  }
  async function createAccount() {
    await run(async () => {
      await godModeAction(token,'create',form)
      setForm({accountName:'',nickname:'',password:'',role:'member'})
      await refresh(); setMessage('帳號已建立')
    })
  }
  async function updateAccount(userId:string, values:Record<string,unknown>) {
    await run(async () => { await godModeAction(token,'update',{userId,...values}); await refresh(); setMessage('帳號權限已更新') })
  }
  async function deleteAccount(account:GodModeAccount) {
    if (!window.confirm(`確定永久刪除帳號「${account.account_name}」？此操作無法復原。`)) return
    await run(async () => { await godModeAction(token,'delete',{userId:account.user_id}); await refresh(); setMessage('帳號已刪除') })
  }
  async function resetPassword(userId:string) {
    const password = resetPasswords[userId] || ''
    await run(async () => { await godModeAction(token,'reset-password',{userId,password}); setResetPasswords(old=>({...old,[userId]:''})); setMessage('密碼已重設，原登入工作階段已撤銷') })
  }
  async function startRotation() {
    await run(async () => {
      const result = await godModeAction<{credential:string;rotationId:string;message:string}>(token,'rotate-start')
      setGenerated(result.credential); setRotationId(result.rotationId); setConfirmedSaved(false); setMessage(result.message)
    })
  }
  async function confirmRotation() {
    await run(async () => {
      await godModeAction(token, token ? 'rotate-confirm' : 'initialize-confirm',{rotationId})
      setGenerated(''); setRotationId(''); setToken(''); setMessage('憑證已更換，請使用新憑證重新登入')
    })
  }
  async function logout() {
    try { await godModeAction(token,'logout') } catch {}
    setToken(''); setAccounts([]); setGenerated(''); setRotationId(''); setMessage('已離開上帝模式')
  }

  return <div className="account-overlay" style={{zIndex:80}}>
    <section className="account-dialog" style={{width:'min(100%,980px)'}}>
      <header><div><span>RECOVERY CONTROL</span><h2>上帝模式</h2><p>最高權限管理與帳號救援</p></div><button onClick={onClose} aria-label="關閉">×</button></header>
      {error && <div className="account-message error" role="alert">{error}</div>}
      {message && <div className="account-message">{message}</div>}
      {!token && !generated && initialized === true && <div className="account-create">
        <h3>獨立憑證驗證</h3>
        <label className="god-label">上帝模式憑證<input type="password" autoComplete="off" value={credential} onChange={e=>setCredential(e.target.value)} placeholder="輸入獨立憑證"/></label>
        <button className="auth-submit" disabled={busy || !credential.trim()} onClick={login}>驗證並進入</button>
        <p className="god-help">憑證與一般登入密碼分開；連續錯誤 5 次將暫時鎖定 15 分鐘。</p>
      </div>}
      {initialized === false && !token && !generated && <div className="account-create">
        <h3>首次初始化</h3>
        <p>請以指定的系統管理員帳號登入後建立獨立憑證。這只會執行一次。</p>
        <label className="god-label">管理員帳號<input autoComplete="username" value={bootstrap.account} onChange={e=>setBootstrap(v=>({...v,account:e.target.value}))} placeholder="jack90179"/></label>
        <label className="god-label">管理員密碼<input type="password" autoComplete="current-password" value={bootstrap.password} onChange={e=>setBootstrap(v=>({...v,password:e.target.value}))}/></label>
        <button className="auth-submit" disabled={busy || !bootstrap.account.trim() || bootstrap.password.length<6} onClick={initialize}>驗證身分並初始化</button>
      </div>}
      {initialized === null && <p>正在確認上帝模式設定…</p>}
      {generated && <>
        <div className="account-create">
          <h3>{rotationId ? '新憑證' : '首次建立的上帝模式憑證'}</h3>
          <p>請立即複製並保存在安全的位置。此憑證只會顯示這一次，請勿截圖或傳給他人。</p>
          <div className="god-secret">{generated}</div>
          <button className="god-secondary" onClick={()=>navigator.clipboard?.writeText(generated)}>複製憑證</button>
          {rotationId && <>
            <label className="god-check"><input type="checkbox" checked={confirmedSaved} onChange={e=>setConfirmedSaved(e.target.checked)}/> 我已將新憑證保存至安全位置，並確認可以取回。</label>
            <button className="auth-submit" disabled={!confirmedSaved || busy} onClick={confirmRotation}>確認保存並啟用新憑證</button>
            <p className="god-help">未確認前舊憑證仍有效；新憑證準備程序 30 分鐘後逾時。</p>
          </>}
          {!rotationId && <><label className="god-check"><input type="checkbox" checked={confirmedSaved} onChange={e=>setConfirmedSaved(e.target.checked)}/> 我已將首次憑證保存至安全位置，並確認可以取回。</label><button className="auth-submit" disabled={!confirmedSaved || busy} onClick={()=>run(async()=>{await godModeAction('', 'initialize-confirm',{rotationId});setGenerated('');setInitialized(true);setBootstrap(v=>({...v,password:''}));setConfirmedSaved(false);setMessage('上帝模式已啟用，請使用剛才保存的憑證登入。')})}>確認保存並啟用上帝模式</button></>}
        </div>
      </>}
      {token && <>
        <div className="account-list-heading"><h3>平台帳號管理（{accounts.length}）</h3><div><button onClick={()=>run(refresh)}>重新整理</button> <button onClick={startRotation}>更換上帝模式憑證</button> <button onClick={logout}>離開上帝模式</button></div></div>
        <div className="account-create">
          <h3>新增平台帳號</h3>
          <div className="account-fields">
            <label>帳號<input value={form.accountName} onChange={e=>setForm(v=>({...v,accountName:e.target.value}))}/></label>
            <label>暱稱<input value={form.nickname} onChange={e=>setForm(v=>({...v,nickname:e.target.value}))}/></label>
            <label>初始密碼<input type="password" value={form.password} onChange={e=>setForm(v=>({...v,password:e.target.value}))}/></label>
            <label>權限<select value={form.role} onChange={e=>setForm(v=>({...v,role:e.target.value as AccountRole}))}><option value="member">一般使用者</option><option value="administrative_admin">行政管理員</option><option value="system_admin">系統管理員</option></select></label>
          </div>
          <button className="auth-submit" disabled={busy || !form.accountName.trim() || form.password.length<8} onClick={createAccount}>建立帳號</button>
        </div>
        <div className="account-list">{accounts.map(account=><article key={account.user_id}>
          <div className="account-row-main"><strong>{account.nickname || account.account_name}</strong><span>{account.account_name} · {roleLabel[account.role]}</span><small>{account.approval_status==='approved'?'啟用中':account.approval_status==='disabled'?'已停用':'待核准'}</small></div>
          <div className="account-row-actions">
            <select value={account.role} onChange={e=>updateAccount(account.user_id,{role:e.target.value})}><option value="member">一般使用者</option><option value="administrative_admin">行政管理員</option><option value="system_admin">系統管理員</option></select>
            <select value={account.approval_status} onChange={e=>updateAccount(account.user_id,{approvalStatus:e.target.value})}><option value="approved">啟用</option><option value="disabled">停用</option></select>
            <button onClick={()=>deleteAccount(account)}>刪除</button>
          </div>
          <div className="account-reset"><input type="password" placeholder="輸入新密碼（至少 8 字元）" value={resetPasswords[account.user_id]||''} onChange={e=>setResetPasswords(v=>({...v,[account.user_id]:e.target.value}))}/><button disabled={(resetPasswords[account.user_id]||'').length<8} onClick={()=>resetPassword(account.user_id)}>重設密碼</button></div>
        </article>)}</div>
      </>}
    </section>
  </div>
}
