import test from 'node:test'
import assert from 'node:assert/strict'
import { DELETED_RECORD_RETENTION_MS, isDeletedRecordExpired, purgeExpiredDeletedRecords } from '../src/services/deletedRecordRetention.ts'

const now = Date.parse('2027-01-01T12:00:00.000Z')
const base = {
  version: 3,
  projects: [],
  records: [
    { id: 'active', projectId: 'p', deletedAt: undefined },
    { id: 'recent', projectId: 'p', deletedAt: new Date(now - DELETED_RECORD_RETENTION_MS + 1000).toISOString() },
    { id: 'expired', projectId: 'p', deletedAt: new Date(now - DELETED_RECORD_RETENTION_MS).toISOString() },
  ],
  photos: [
    { id: 'photo-active', observationId: 'active' },
    { id: 'photo-recent', observationId: 'recent' },
    { id: 'photo-expired', observationId: 'expired' },
  ],
  recordHistory: [
    { id: 'history-active', recordId: 'active' },
    { id: 'history-recent', recordId: 'recent' },
    { id: 'history-expired', recordId: 'expired' },
  ],
  attendanceEvents: [], gpsTracks: [], gpsTrackPoints: [], speciesCatalog: [], habitats: [], behaviors: [],
}

test('retains deleted observations until the full 24-hour window has elapsed', () => {
  assert.equal(isDeletedRecordExpired(base.records[1].deletedAt, now), false)
  assert.equal(isDeletedRecordExpired(base.records[2].deletedAt, now), true)
})

test('purges expired observations with their photos and edit history, preserving recent data', () => {
  const result = purgeExpiredDeletedRecords(base, now)
  assert.deepEqual(result.records.map(item => item.id), ['active', 'recent'])
  assert.deepEqual(result.photos.map(item => item.id), ['photo-active', 'photo-recent'])
  assert.deepEqual(result.recordHistory.map(item => item.id), ['history-active', 'history-recent'])
})

test('does not mutate data when nothing has expired', () => {
  const input = { ...base, records: base.records.slice(0, 2) }
  const result = purgeExpiredDeletedRecords(input, now)
  assert.equal(result, input)
})
