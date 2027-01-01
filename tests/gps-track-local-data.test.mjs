import test from 'node:test'
import assert from 'node:assert/strict'
import { getGpsTrackReleaseBlockers } from '../src/services/gpsTrackLocalData.ts'

const track = (overrides = {}) => ({
  id: 'track-1', name: '山區調查', startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T01:00:00.000Z',
  status: 'completed', remoteId: 'track-1', syncStatus: 'synced', createdAt: '', updatedAt: '', ...overrides,
})
const queueItem = (status) => ({
  id: 'queue-track', entityType: 'gps_track', entityId: 'track-1', operation: 'update', payload: {},
  idempotencyKey: 'gps-track-key', status, attemptCount: 0, createdAt: '', updatedAt: '',
})

test('completed synced GPS track with cloud copy can pass local release preconditions', () => {
  assert.deepEqual(getGpsTrackReleaseBlockers(track(), [], 100), [])
})

test('GPS track release requires a completed track and local points', () => {
  assert.ok(getGpsTrackReleaseBlockers(track({ status: 'recording' }), [], 100).includes('只有已完成的 GPS 軌跡可以釋放座標'))
  assert.ok(getGpsTrackReleaseBlockers(track(), [], 0).includes('本機沒有可釋放的 GPS 座標'))
})

test('GPS track release is blocked by pending, failed or conflicted sync work', () => {
  for (const status of ['pending', 'uploading', 'failed', 'conflict']) {
    assert.ok(getGpsTrackReleaseBlockers(track(), [queueItem(status)], 100).includes('這條軌跡仍有待同步、失敗或衝突項目'))
  }
})

test('GPS track can use a completed synced queue entry as proof of upload', () => {
  assert.deepEqual(getGpsTrackReleaseBlockers(track({ remoteId: undefined, syncStatus: 'local' }), [queueItem('synced')], 100), [])
})

test('GPS track without cloud confirmation cannot release local points', () => {
  assert.ok(getGpsTrackReleaseBlockers(track({ remoteId: undefined, syncStatus: 'local' }), [], 100).includes('軌跡尚未確認同步完成'))
})

test('already released GPS track cannot be released twice', () => {
  assert.ok(getGpsTrackReleaseBlockers(track({ localPointsReleased: true }), [], 100).includes('這條軌跡的本機座標已經釋放'))
})

test('interrupted GPS download stays marked for retry without changing other tracks', async () => {
  const { markGpsTrackDownloadPending } = await import('../src/services/gpsTrackLocalData.ts')
  const other = track({ id: 'track-2', localPointsReleased: false })
  const data = { gpsTracks: [track(), other] }
  const pending = markGpsTrackDownloadPending(data, track({ localPointsReleased: false }))
  assert.equal(pending.gpsTracks.find(item => item.id === 'track-1').localPointsReleased, true)
  assert.equal(pending.gpsTracks.find(item => item.id === 'track-2').localPointsReleased, false)
})
