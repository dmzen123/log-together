import test from 'node:test'
import assert from 'node:assert/strict'
import { runManualSyncWithStore } from '../src/services/syncRunner.ts'

function item(id, entityType, operation = 'create', createdAt = '2026-12-30T00:00:00.000Z') {
  return {
    id, entityType, entityId: 'entity-' + id, operation, payload: { id },
    idempotencyKey: 'key-' + id, status: 'pending', attemptCount: 0,
    createdAt, updatedAt: createdAt,
  }
}

function fakeStore(items) {
  const state = new Map(items.map(value => [value.id, { ...value }]))
  const conflicts = []
  const transitions = []
  return {
    state, conflicts, transitions,
    async getDue(limit) {
      return [...state.values()]
        .filter(value => (value.status === 'pending' || value.status === 'failed') && (!value.nextAttemptAt || value.nextAttemptAt <= new Date().toISOString()))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, limit)
    },
    async markUploading(id) { state.get(id).status = 'uploading'; transitions.push([id, 'uploading']) },
    async markFailed(id, message) { state.get(id).status = 'failed'; state.get(id).lastError = message; state.get(id).nextAttemptAt = '2999-01-01T00:00:00.000Z'; transitions.push([id, 'failed']) },
    async markRevoked(id, message) { state.get(id).status = 'revoked'; state.get(id).lastError = message; transitions.push([id, 'revoked']) },
    async markConflicted(id, message) { state.get(id).status = 'conflict'; state.get(id).lastError = message; transitions.push([id, 'conflict']) },
    async markSynced(id) { state.get(id).status = 'synced'; transitions.push([id, 'synced']) },
    async recordConflict(value) { conflicts.push(value) },
  }
}

test('manual sync uploads parents before children and deletes in reverse order', async () => {
  const store = fakeStore([
    item('obs-delete', 'observation', 'delete'),
    item('project-create', 'project'),
    item('zone-create', 'zone'),
    item('zone-delete', 'zone', 'delete'),
    item('obs-create', 'observation'),
    item('project-delete', 'project', 'delete'),
  ])
  const pushed = []
  const result = await runManualSyncWithStore(store, {
    async push(value) { pushed.push(value.id); return { status: 'accepted' } },
  })
  assert.deepEqual(pushed, [
    'project-create', 'zone-create', 'obs-create',
    'obs-delete', 'zone-delete', 'project-delete',
  ])
  assert.deepEqual(result, { attempted: 6, uploaded: 6, conflicted: 0, failed: 0 })
  assert.ok([...store.state.values()].every(value => value.status === 'synced'))
})

test('manual sync saves every field conflict and keeps processing later items', async () => {
  const store = fakeStore([item('conflict', 'observation'), item('ok', 'zone')])
  const result = await runManualSyncWithStore(store, {
    async push(value) {
      if (value.id === 'conflict') return {
        status: 'conflict',
        conflicts: [
          { fieldName: 'count', localValue: 4, remoteValue: 5 },
          { fieldName: 'notes', localValue: '本機', remoteValue: '雲端' },
        ],
      }
      return { status: 'accepted' }
    },
  })
  assert.deepEqual(result, { attempted: 2, uploaded: 1, conflicted: 1, failed: 0 })
  assert.equal(store.conflicts.length, 2)
  assert.equal(store.state.get('conflict').status, 'conflict')
  assert.equal(store.state.get('ok').status, 'synced')
})

test('manual sync marks one failed upload and continues the batch', async () => {
  const store = fakeStore([item('bad', 'project'), item('good', 'zone')])
  const result = await runManualSyncWithStore(store, {
    async push(value) {
      if (value.id === 'bad') throw new Error('network interrupted')
      return { status: 'accepted' }
    },
  })
  assert.deepEqual(result, { attempted: 2, uploaded: 1, conflicted: 0, failed: 1 })
  assert.equal(store.state.get('bad').status, 'failed')
  assert.equal(store.state.get('bad').lastError, 'network interrupted')
  assert.equal(store.state.get('good').status, 'synced')
})

test('manual sync respects batch and batch-count limits', async () => {
  const store = fakeStore([
    item('a', 'project', 'create', '2026-12-30T00:00:00.000Z'),
    item('b', 'project', 'create', '2026-12-30T00:00:01.000Z'),
    item('c', 'project', 'create', '2026-12-30T00:00:02.000Z'),
  ])
  const result = await runManualSyncWithStore(store, {
    async push() { return { status: 'accepted' } },
  }, { batchSize: 2, maxBatches: 1 })
  assert.equal(result.attempted, 2)
  assert.equal(result.uploaded, 2)
  assert.equal(store.state.get('c').status, 'pending')
})

test('manual sync orders every supported entity and reverses dependency order for deletes', async () => {
  const store = fakeStore([
    item('gps-delete', 'gps_track', 'delete'),
    item('photo-create', 'photo'),
    item('attendance-create', 'attendance_event'),
    item('history-create', 'observation_history'),
    item('track-create', 'gps_track'),
    item('observation-create', 'observation'),
    item('project-create', 'project'),
    item('zone-create', 'zone'),
    item('photo-delete', 'photo', 'delete'),
    item('history-delete', 'observation_history', 'delete'),
    item('attendance-delete', 'attendance_event', 'delete'),
  ])
  const pushed = []
  const result = await runManualSyncWithStore(store, {
    async push(value) {
      pushed.push(value.id)
      return { status: 'accepted' }
    },
  })

  assert.deepEqual(pushed, [
    'project-create',
    'zone-create',
    'observation-create',
    'history-create',
    'photo-create',
    'attendance-create',
    'track-create',
    'gps-delete',
    'attendance-delete',
    'photo-delete',
    'history-delete',
  ])
  assert.deepEqual(result, { attempted: 11, uploaded: 11, conflicted: 0, failed: 0 })
})


test('manual sync settles deletes when the user no longer has case access', async () => {
  const store = fakeStore([item('revoked-delete', 'observation', 'delete')])
  const result = await runManualSyncWithStore(store, {
    async push() { throw new Error('雲端資料已不存在或目前帳號已失去存取權') },
  })
  assert.deepEqual(result, { attempted: 1, uploaded: 0, conflicted: 0, failed: 0 })
  assert.equal(store.state.get('revoked-delete').status, 'revoked')
})
