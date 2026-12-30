import test from 'node:test'
import assert from 'node:assert/strict'
import { nextQueueStatusAfterConflictResolution, refreshConflictedQueueItem } from '../src/services/conflictResolution.ts'

test('keeps the entity blocked while any field conflict remains unresolved', () => {
  assert.equal(nextQueueStatusAfterConflictResolution('local', 2), 'conflict')
  assert.equal(nextQueueStatusAfterConflictResolution('remote', 1), 'conflict')
})

test('requeues after the final local or remote field conflict is resolved', () => {
  assert.equal(nextQueueStatusAfterConflictResolution('local', 0), 'pending')
  assert.equal(nextQueueStatusAfterConflictResolution('remote', 0), 'pending')
})

test('explicit merged value can requeue after the final field conflict is resolved', () => {
  assert.equal(nextQueueStatusAfterConflictResolution('merged', 0), 'pending')
  assert.equal(nextQueueStatusAfterConflictResolution('merged', 1), 'conflict')
})

test('new local edits refresh the existing blocked queue item instead of creating a pending operation', () => {
  const prior = {
    id: 'queue-1',
    entityType: 'observation',
    entityId: 'record-1',
    operation: 'update',
    payload: { count: 2, notes: '舊備註' },
    status: 'conflict',
    updatedAt: '2026-12-30T00:00:00.000Z',
  }
  const refreshed = refreshConflictedQueueItem(prior, {
    operation: 'update',
    payload: { count: 3, notes: '最新備註' },
  }, '2026-12-30T01:00:00.000Z')
  assert.equal(refreshed.id, 'queue-1')
  assert.equal(refreshed.status, 'conflict')
  assert.deepEqual(refreshed.payload, { count: 3, notes: '最新備註' })
  assert.equal(refreshed.updatedAt, '2026-12-30T01:00:00.000Z')
})

test('a blocked create remains a create when edited again before first upload', () => {
  const prior = { operation: 'create', payload: { name: 'A' }, status: 'conflict', updatedAt: 'old' }
  const refreshed = refreshConflictedQueueItem(prior, { operation: 'update', payload: { name: 'B' } }, 'new')
  assert.equal(refreshed.operation, 'create')
  assert.equal(refreshed.status, 'conflict')
  assert.deepEqual(refreshed.payload, { name: 'B' })
})
