import test from 'node:test'
import assert from 'node:assert/strict'
import { hasAlreadySyncedDelete } from '../src/services/syncQueue.ts'

const deletion = { entityType: 'observation', entityId: 'record-1', operation: 'delete' }

test('does not requeue a delete already accepted by the cloud', () => {
  const existing = [{ ...deletion, status: 'synced' }]
  assert.equal(hasAlreadySyncedDelete(existing, deletion), true)
})

test('does not suppress a delete when the prior operation is still pending or failed', () => {
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'pending' }], deletion), false)
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'failed' }], deletion), false)
})

test('does not suppress a new entity or a different operation', () => {
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'synced' }], { ...deletion, entityId: 'record-2' }), false)
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'synced' }], { ...deletion, operation: 'update' }), false)
})
