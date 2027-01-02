import test from 'node:test'
import assert from 'node:assert/strict'
import { countProjectLocalData, getProjectReleaseBlockers, isUnpublishedLocalTombstone, markProjectDataPresent, removeProjectSurveyDataLocally, requiresCloudZoneDeletionVerification } from '../src/services/projectLocalData.ts'

const project = (overrides = {}) => ({
  id: 'case-a', name: '案件 A', startDate: '2026-01-01', endDate: '2026-01-02', description: '',
  status: '已完成', zones: [{ id: 'zone-a', name: '分區 A', sortOrder: 0 }], members: [],
  remoteId: 'case-a', syncStatus: 'synced', createdAt: '2026-01-01T00:00:00.000Z', ...overrides,
})
const data = () => ({
  version: 3,
  projects: [project(), project({ id: 'case-b', name: '案件 B', zones: [{ id: 'zone-b', name: '分區 B', sortOrder: 0 }], remoteId: 'case-b' })],
  records: [
    { id: 'record-a', projectId: 'case-a', zoneId: 'zone-a', species: '白頭翁', count: 1, surveyDate: '2026-01-01', surveyTime: '08:00', habitat: '', behavior: '', notes: '', createdAt: '', updatedAt: '', syncStatus: 'synced' },
    { id: 'record-b', projectId: 'case-b', zoneId: 'zone-b', species: '麻雀', count: 2, surveyDate: '2026-01-02', surveyTime: '09:00', habitat: '', behavior: '', notes: '', createdAt: '', updatedAt: '', syncStatus: 'synced' },
  ],
  photos: [
    { id: 'photo-a', observationId: 'record-a', localUri: 'data:image/jpeg;base64,AA==', mimeType: 'image/jpeg', fileSizeBytes: 1, createdAt: '' },
    { id: 'photo-b', observationId: 'record-b', localUri: 'data:image/jpeg;base64,AA==', mimeType: 'image/jpeg', fileSizeBytes: 1, createdAt: '' },
  ],
  recordHistory: [
    { id: 'history-a', recordId: 'record-a', changedAt: '', before: {}, after: {} },
    { id: 'history-b', recordId: 'record-b', changedAt: '', before: {}, after: {} },
  ],
  attendanceEvents: [{ id: 'attendance-1', eventType: 'clock_in', recordedAt: '', latitude: null, longitude: null, accuracyM: null, syncStatus: 'synced' }],
  gpsTracks: [{ id: 'track-1', name: '測試軌跡', startedAt: '', endedAt: '', status: 'completed', createdAt: '', updatedAt: '', syncStatus: 'synced' }],
  gpsTrackPoints: [{ id: 'point-1', trackId: 'track-1', sequenceNo: 1, recordedAt: '', latitude: 24, longitude: 121, altitudeM: null, accuracyM: null, speedMps: null, headingDegrees: null }],
  speciesCatalog: [], habitats: ['樹林'], behaviors: ['停棲'],
})
const queueItem = (entityType, entityId, status = 'pending') => ({
  id: 'queue-' + entityId, entityType, entityId, operation: 'update', payload: {}, idempotencyKey: 'key-' + entityId,
  status, attemptCount: 0, createdAt: '', updatedAt: '',
})

test('counts only survey data belonging to the requested case', () => {
  assert.deepEqual(countProjectLocalData(data(), 'case-a'), { records: 1, photos: 1, history: 1 })
})

test('local release removes only case observations, their photos and history', () => {
  const before = data()
  const after = removeProjectSurveyDataLocally(before, 'case-a')
  assert.deepEqual(after.records.map(item => item.id), ['record-b'])
  assert.deepEqual(after.photos.map(item => item.id), ['photo-b'])
  assert.deepEqual(after.recordHistory.map(item => item.id), ['history-b'])
  assert.equal(after.projects.length, 2)
  assert.equal(after.projects[0].zones[0].id, 'zone-a')
  assert.equal(after.attendanceEvents.length, 1)
  assert.equal(after.gpsTracks.length, 1)
  assert.equal(after.gpsTrackPoints.length, 1)
  assert.equal(after.records.length + after.photos.length, 2)
})

test('release is blocked for an active case', () => {
  const blockers = getProjectReleaseBlockers(project({ status: '進行中' }), data(), [])
  assert.ok(blockers.includes('只有已完成案件可以釋放本機資料'))
})

test('release is blocked when a related sync item is pending, failed or conflicted', () => {
  for (const status of ['pending', 'failed', 'conflict']) {
    const blockers = getProjectReleaseBlockers(project(), data(), [queueItem('observation', 'record-a', status)])
    assert.ok(blockers.includes('此案件仍有待同步、失敗或衝突項目'))
  }
})

test('synced queue entries do not block release', () => {
  const blockers = getProjectReleaseBlockers(project(), data(), [queueItem('observation', 'record-a', 'synced')])
  assert.deepEqual(blockers, [])
})

test('release is blocked until the case itself is confirmed synced', () => {
  const blockers = getProjectReleaseBlockers(project({ syncStatus: 'pending' }), data(), [])
  assert.ok(blockers.includes('案件本身尚未確認同步完成'))
})


test('release is blocked by a queued photo whose local metadata row is missing', () => {
  const queuedPhoto = { ...queueItem('photo', 'orphan-photo', 'failed'), payload: { observationId: 'record-a' } }
  const blockers = getProjectReleaseBlockers(project(), data(), [queuedPhoto])
  assert.ok(blockers.includes('此案件仍有待同步、失敗或衝突項目'))
})

test('release refuses a case with no locally retained survey data', () => {
  const emptyCaseData = { ...data(), records: [], photos: [], recordHistory: [] }
  const blockers = getProjectReleaseBlockers(project(), emptyCaseData, [])
  assert.ok(blockers.includes('此案件目前沒有可釋放的本機歷史資料'))
})


test('release is blocked by queued zone and observation deletions absent from local rows', () => {
  const queuedZoneDelete = { ...queueItem('zone', 'already-removed-zone', 'pending'), payload: { projectId: 'case-a' } }
  const queuedObservationDelete = { ...queueItem('observation', 'expired-record', 'pending'), payload: { projectId: 'case-a' } }
  const blockers = getProjectReleaseBlockers(project(), data(), [queuedZoneDelete, queuedObservationDelete])
  assert.ok(blockers.includes('此案件仍有待同步、失敗或衝突項目'))
})

test('release is blocked by photo and history queues linked to a queued observation deletion', () => {
  const queuedObservationDelete = { ...queueItem('observation', 'expired-record', 'failed'), payload: { projectId: 'case-a' } }
  const queuedPhoto = { ...queueItem('photo', 'orphan-photo', 'pending'), payload: { observationId: 'expired-record' } }
  const queuedHistory = { ...queueItem('observation_history', 'orphan-history', 'conflict'), payload: { recordId: 'expired-record' } }
  const blockers = getProjectReleaseBlockers(project(), data(), [queuedObservationDelete, queuedPhoto, queuedHistory])
  assert.ok(blockers.includes('此案件仍有待同步、失敗或衝突項目'))
})


test('new local case data clears only that case local-release marker', () => {
  const before = { ...data(), projects: [project({ localDataReleased: true }), project({ id: 'case-b', name: '案件 B', remoteId: 'case-b', localDataReleased: true })] }
  const after = markProjectDataPresent(before, 'case-a')
  assert.equal(after.projects.find(item => item.id === 'case-a').localDataReleased, false)
  assert.equal(after.projects.find(item => item.id === 'case-b').localDataReleased, true)
})


test('cloud zone deletion verification also runs when only the zone carries remote identity', () => {
  const parentWithoutCloudIdentity = project({ remoteId: undefined, syncStatus: 'local' })
  assert.equal(requiresCloudZoneDeletionVerification(parentWithoutCloudIdentity, { id: 'zone-a', name: '分區 A', sortOrder: 0, remoteId: 'zone-a' }), true)
  assert.equal(requiresCloudZoneDeletionVerification(parentWithoutCloudIdentity, { id: 'zone-a', name: '分區 A', sortOrder: 0, syncStatus: 'synced' }), true)
  assert.equal(requiresCloudZoneDeletionVerification(parentWithoutCloudIdentity, { id: 'zone-a', name: '分區 A', sortOrder: 0 }), false)
})


test('only expired never-uploaded soft-deleted local records are excluded from cloud backup checks', () => {
  const now = Date.parse('2027-01-02T00:00:00.000Z')
  assert.equal(isUnpublishedLocalTombstone({ deletedAt: '2027-01-01T09:00:00.000Z', syncStatus: 'local' }, now), true)
  assert.equal(isUnpublishedLocalTombstone({ deletedAt: '2027-01-01T23:30:00.000Z', syncStatus: 'local' }, now), false)
  assert.equal(isUnpublishedLocalTombstone({ deletedAt: '2027-01-01T09:00:00.000Z', remoteId: 'record-1', syncStatus: 'synced' }, now), false)
  assert.equal(isUnpublishedLocalTombstone({ deletedAt: undefined, syncStatus: 'local' }, now), false)
  assert.equal(isUnpublishedLocalTombstone({ deletedAt: '2027-01-01T09:00:00.000Z', syncStatus: 'pending' }, now), false)
})
