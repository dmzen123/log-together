import test from 'node:test'
import assert from 'node:assert/strict'
import { claimLegacyWorkspaceOwnership, parseActiveWorkspaceUserId, resolveAccountWorkspaceDatabaseNames } from '../src/services/accountWorkspace.ts'

test('first account keeps the legacy local workspace', async () => {
  assert.deepEqual(
    await resolveAccountWorkspaceDatabaseNames('user-a', null),
    {
      nativeDatabaseName: 'log_together',
      browserDatabaseName: 'log-together-local',
    },
  )
})

test('the account already bound to the legacy workspace keeps its existing data', async () => {
  assert.deepEqual(
    await resolveAccountWorkspaceDatabaseNames('user-a', 'user-a'),
    {
      nativeDatabaseName: 'log_together',
      browserDatabaseName: 'log-together-local',
    },
  )
})

test('a different account receives a deterministic isolated workspace', async () => {
  const accountA = await resolveAccountWorkspaceDatabaseNames('user-a', 'user-a')
  const accountB = await resolveAccountWorkspaceDatabaseNames('user-b', 'user-a')
  const accountBAgain = await resolveAccountWorkspaceDatabaseNames('user-b', 'user-a')

  assert.notEqual(accountA.nativeDatabaseName, accountB.nativeDatabaseName)
  assert.notEqual(accountA.browserDatabaseName, accountB.browserDatabaseName)
  assert.deepEqual(accountB, accountBAgain)
  assert.match(accountB.nativeDatabaseName, /^log_together_u_[a-f0-9]{32}$/)
  assert.match(accountB.browserDatabaseName, /^log-together-local-u-[a-f0-9]{32}$/)
})

test('rejects an empty account identifier before selecting a workspace', async () => {
  await assert.rejects(
    resolveAccountWorkspaceDatabaseNames('  ', null),
    /無法識別登入帳號/,
  )
})


test('valid account workspace selector restores its account identity', () => {
  assert.equal(parseActiveWorkspaceUserId(JSON.stringify({ userId: 'user-b', nativeDatabaseName: 'tampered' })), 'user-b')
})

test('malformed or empty account workspace selectors are rejected', () => {
  assert.throws(() => parseActiveWorkspaceUserId('{broken'), /資料索引格式錯誤/)
  assert.throws(() => parseActiveWorkspaceUserId(JSON.stringify({ nativeDatabaseName: 'log_together' })), /缺少有效帳號/)
  assert.throws(() => parseActiveWorkspaceUserId(JSON.stringify({ userId: '  ' })), /缺少有效帳號/)
})


test('claims identity-less legacy cases and records for the first bound account', () => {
  const legacy = {
    projects: [{ id: 'old-case', name: '舊案件', members: ['目前使用者'], zones: [] }],
    records: [
      { id: 'old-record', authorNicknameSnapshot: '目前使用者' },
      { id: 'named-record', authorNicknameSnapshot: '舊紀錄者' },
      { id: 'nickname-record', authorNicknameSnapshot: '舊暱稱' },
    ],
  }
  const claimed = claimLegacyWorkspaceOwnership(legacy, 'user-a', 'account-a', '舊暱稱')
  assert.equal(claimed.projects[0].creatorUserId, 'user-a')
  assert.deepEqual(claimed.projects[0].memberAccounts, [{ userId: 'user-a', nickname: '舊暱稱', role: 'owner' }])
  assert.equal(claimed.records[0].authorUserId, 'user-a')
  assert.equal(claimed.records[1].authorUserId, undefined)
  assert.equal(claimed.records[2].authorUserId, 'user-a')
})

test('does not overwrite identities already present in legacy data', () => {
  const data = {
    projects: [{ id: 'case', creatorUserId: 'existing-owner', members: ['Owner'], memberAccounts: [{ userId: 'existing-owner', nickname: 'Owner', role: 'owner' }] }],
    records: [{ id: 'record', authorUserId: 'existing-author', authorNicknameSnapshot: 'Author' }],
  }
  assert.equal(claimLegacyWorkspaceOwnership(data, 'user-b', 'Second account'), data)
})

