import test from 'node:test'
import assert from 'node:assert/strict'
import { nextQueueStatusAfterConflictResolution } from '../src/services/conflictResolution.ts'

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
