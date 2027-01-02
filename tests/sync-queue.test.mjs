import test from 'node:test'
import assert from 'node:assert/strict'
import { hasAlreadySyncedDelete, hasTerminalRevokedOperation, observationSnapshotsEqual, hasRemoteMutationConfirmation, shouldSkipZoneDeleteWhenProjectDeleted, getCascadeDeletedZoneIds } from '../src/services/syncQueue.ts'

const deletion = { entityType: 'observation', entityId: 'record-1', operation: 'delete' }

test('does not requeue a delete already accepted by the cloud', () => {
  const existing = [{ ...deletion, status: 'synced' }]
  assert.equal(hasAlreadySyncedDelete(existing, deletion), true)
})

test('does not requeue a delete already settled as revoked after membership removal', () => {
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'revoked' }], deletion), true)
})

test('does not suppress a delete when the prior operation is still pending or failed', () => {
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'pending' }], deletion), false)
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'failed' }], deletion), false)
})

test('does not suppress a new entity or a different operation', () => {
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'synced' }], { ...deletion, entityId: 'record-2' }), false)
  assert.equal(hasAlreadySyncedDelete([{ ...deletion, status: 'synced' }], { ...deletion, operation: 'update' }), false)
})

test('does not treat account identity backfill as an observation edit', () => {
  const before = { id: 'record-1', species: '白頭翁', count: 1, authorUserId: 'local-user' }
  const after = { ...before, authorUserId: 'user-123', authorNicknameSnapshot: '調查員' }
  assert.equal(observationSnapshotsEqual(before, after), true)
})

test('still detects changes to actual observation fields', () => {
  const before = { id: 'record-1', species: '白頭翁', count: 1, authorUserId: 'local-user' }
  const after = { ...before, count: 2, authorUserId: 'user-123' }
  assert.equal(observationSnapshotsEqual(before, after), false)
})


test('does not treat a filtered or empty cloud mutation response as success', () => {
  assert.equal(hasRemoteMutationConfirmation([]), false)
  assert.equal(hasRemoteMutationConfirmation(null), false)
  assert.equal(hasRemoteMutationConfirmation({ id: 'project-1' }), false)
  assert.equal(hasRemoteMutationConfirmation([{ id: 'project-1' }]), true)
})

test('case deletion relies on the database cascade instead of queueing zone deletes', () => {
  assert.equal(shouldSkipZoneDeleteWhenProjectDeleted(['case-1'], [], 'case-1'), true)
  assert.equal(shouldSkipZoneDeleteWhenProjectDeleted(['case-1'], ['case-1'], 'case-1'), false)
  assert.equal(shouldSkipZoneDeleteWhenProjectDeleted(['case-1'], [], 'other-case'), false)
})


test('collects child zones that the cloud removes with a parent case', () => {
  assert.deepEqual(getCascadeDeletedZoneIds([
    { entityType: 'project', operation: 'delete', payload: { zones: [{ id: 'zone-1' }, { id: 'zone-2' }] } },
    { entityType: 'zone', operation: 'delete', payload: { id: 'zone-3' } },
  ]), ['zone-1', 'zone-2'])
})


test('treats revoked project updates as terminal and does not requeue them', () => {
  const prior = [{ entityType: 'project', entityId: 'case-1', operation: 'update', status: 'revoked' }]
  assert.equal(hasTerminalRevokedOperation(prior, { entityType: 'project', entityId: 'case-1' }), true)
  assert.equal(hasTerminalRevokedOperation(prior, { entityType: 'project', entityId: 'case-2' }), false)
})
