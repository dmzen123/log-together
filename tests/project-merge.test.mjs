import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeDownloadedCaseData, mergeDownloadedProject, shouldAppendDownloadedProject } from '../src/services/projectMerge.ts'

const project = (overrides = {}) => ({
  id: 'case-1', name: '本機案件名稱', description: '本機描述',
  memberAccounts: [{ userId: 'removed-user', nickname: '舊成員', role: 'member' }],
  members: ['舊成員'],
  zones: [{ id: 'zone-1', name: '本機分區', sortOrder: 0 }],
  ...overrides,
})

test('cloud empty membership clears stale local members', () => {
  const merged = mergeDownloadedProject(project(), project({ memberAccounts: [], members: [] }), new Set())
  assert.deepEqual(merged.memberAccounts, [])
  assert.deepEqual(merged.members, [])
})

test('cloud membership and roles replace stale local membership', () => {
  const cloud = project({ memberAccounts: [{ userId: 'new-user', nickname: '新成員', role: 'admin' }], members: ['新成員'] })
  const merged = mergeDownloadedProject(project(), cloud, new Set())
  assert.deepEqual(merged.memberAccounts, cloud.memberAccounts)
  assert.deepEqual(merged.members, cloud.members)
})

test('pending local project edits survive while cloud membership remains authoritative', () => {
  const local = project({ name: '尚未上傳的案件名稱' })
  const cloud = project({ name: '雲端舊名稱', memberAccounts: [{ userId: 'cloud-user', nickname: '雲端成員', role: 'admin' }], members: ['雲端成員'] })
  const merged = mergeDownloadedProject(local, cloud, new Set(['project:case-1']))
  assert.equal(merged.name, '尚未上傳的案件名稱')
  assert.deepEqual(merged.memberAccounts, cloud.memberAccounts)
})

test('pending local zones survive; cloud changes apply and removed cloud zones disappear', () => {
  const local = project({ zones: [
    { id: 'zone-1', name: '待同步修改', sortOrder: 0 },
    { id: 'zone-local', name: '本機新增待同步', sortOrder: 1 },
    { id: 'zone-deleted', name: '雲端已刪除', sortOrder: 2 },
  ] })
  const cloud = project({ zones: [
    { id: 'zone-1', name: '雲端舊名稱', sortOrder: 0 },
    { id: 'zone-cloud', name: '雲端新增', sortOrder: 1 },
  ] })
  const merged = mergeDownloadedProject(local, cloud, new Set(['zone:zone-1', 'zone:zone-local']))
  assert.deepEqual(merged.zones, [
    { id: 'zone-1', name: '待同步修改', sortOrder: 0 },
    { id: 'zone-local', name: '本機新增待同步', sortOrder: 1 },
    { id: 'zone-cloud', name: '雲端新增', sortOrder: 1 },
  ])
})


test('a previously synced case absent from cloud is hidden and its stale members are cleared', async () => {
  const { revokeDownloadedProjectAccess } = await import('../src/services/projectMerge.ts')
  const local = project({ remoteId: 'case-1', syncStatus: 'synced' })
  const revoked = revokeDownloadedProjectAccess(local, true)
  assert.equal(revoked.accessRevoked, true)
  assert.deepEqual(revoked.memberAccounts, [])
  assert.deepEqual(revoked.members, [])
  assert.equal(revoked.zones.length, local.zones.length)
})

test('a never-synced local case is not revoked when absent from cloud', async () => {
  const { revokeDownloadedProjectAccess } = await import('../src/services/projectMerge.ts')
  const local = project({ syncStatus: 'local' })
  assert.equal(revokeDownloadedProjectAccess(local, false), local)
})


test('pending local zone deletion is not resurrected from cloud', () => {
  const local = project({ zones: [{ id: 'zone-kept', name: '保留', sortOrder: 0 }] })
  const cloud = project({ zones: [
    { id: 'zone-kept', name: '保留', sortOrder: 0 },
    { id: 'zone-pending-delete', name: '已在本機刪除', sortOrder: 1 },
  ] })
  const merged = mergeDownloadedProject(local, cloud, new Set(['zone:zone-pending-delete']))
  assert.deepEqual(merged.zones, [{ id: 'zone-kept', name: '保留', sortOrder: 0 }])
})

test('pending local project deletion is not resurrected from cloud', () => {
  assert.equal(shouldAppendDownloadedProject('case-pending-delete', new Set(), new Set(['project:case-pending-delete'])), false)
  assert.equal(shouldAppendDownloadedProject('case-new-cloud', new Set(), new Set()), true)
  assert.equal(shouldAppendDownloadedProject('case-already-local', new Set(['case-already-local']), new Set()), false)
})


test('cloud refresh preserves the local-only released-history marker', () => {
  const local = project({ localDataReleased: true })
  const cloud = project({ name: '雲端最新案件名稱' })
  const merged = mergeDownloadedProject(local, cloud, new Set())
  assert.equal(merged.name, '雲端最新案件名稱')
  assert.equal(merged.localDataReleased, true)
})

test('case history download merges into the latest workspace without losing unrelated case edits', () => {
  const caseA = project({ remoteId: 'case-1', syncStatus: 'synced' })
  const caseB = project({ id: 'case-2', name: '另一案件', zones: [{ id: 'zone-b', name: '分區 B', sortOrder: 0 }] })
  const record = (id, projectId, species) => ({
    id, projectId, zoneId: projectId === 'case-1' ? 'zone-1' : 'zone-b',
    species, count: 1, surveyDate: '2026-01-01', surveyTime: '08:00',
    habitat: '', behavior: '', notes: '', createdAt: '', updatedAt: '',
  })
  const localData = {
    version: 3,
    projects: [caseA, caseB],
    records: [
      record('record-a-stale', 'case-1', '舊雲端資料'),
      record('record-a-pending', 'case-1', '尚未同步紀錄'),
      record('record-b-new', 'case-2', '另一案件剛新增'),
    ],
    photos: [
      { id: 'photo-pending', observationId: 'record-a-pending', localUri: 'data:image/jpeg;base64,AA==', mimeType: 'image/jpeg', fileSizeBytes: 1, createdAt: '' },
      { id: 'photo-b', observationId: 'record-b-new', localUri: 'data:image/jpeg;base64,AA==', mimeType: 'image/jpeg', fileSizeBytes: 1, createdAt: '' },
    ],
    recordHistory: [
      { id: 'history-pending', recordId: 'record-a-pending', changedAt: '', before: {}, after: {} },
      { id: 'history-b', recordId: 'record-b-new', changedAt: '', before: {}, after: {} },
    ],
    attendanceEvents: [], gpsTracks: [], gpsTrackPoints: [], speciesCatalog: [], habitats: [], behaviors: [],
  }
  const cloud = {
    project: project({ name: '雲端案件最新名稱', zones: [{ id: 'zone-1', name: '雲端分區', sortOrder: 0 }] }),
    records: [record('record-a-cloud', 'case-1', '雲端新紀錄')],
    photos: [],
    recordHistory: [],
  }
  // The parent observation's pending status must protect its local
  // attachments/history even if a child queue entry is unexpectedly absent.
  const merged = mergeDownloadedCaseData(localData, 'case-1', cloud, new Set([
    'observation:record-a-pending',
  ]))
  assert.deepEqual(merged.records.map(item => item.id).sort(), ['record-a-cloud', 'record-a-pending', 'record-b-new'].sort())
  assert.deepEqual(merged.photos.map(item => item.id).sort(), ['photo-pending', 'photo-b'].sort())
  assert.deepEqual(merged.recordHistory.map(item => item.id).sort(), ['history-pending', 'history-b'].sort())
  assert.equal(merged.projects.find(item => item.id === 'case-1').name, '雲端案件最新名稱')
  assert.equal(merged.records.find(item => item.id === 'record-b-new').species, '另一案件剛新增')
})
