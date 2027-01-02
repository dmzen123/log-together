import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeThreeWay, requireRemoteRowForUpdate } from '../src/services/merge.ts'

test('merges edits to different fields from both devices', () => {
  const result = mergeThreeWay(
    { species: '麻雀', count: 2, notes: '' },
    { species: '樹麻雀', count: 2, notes: '' },
    { species: '麻雀', count: 3, notes: '靠近溪流' },
  )
  assert.deepEqual(result.merged, { species: '樹麻雀', count: 3, notes: '靠近溪流' })
  assert.deepEqual(result.conflicts, [])
})

test('reports a conflict only when the same field changed differently', () => {
  const result = mergeThreeWay(
    { count: 2, notes: '' },
    { count: 4, notes: '本機備註' },
    { count: 5, notes: '' },
    { localUpdatedAt: '2026-12-30T01:00:00Z', remoteUpdatedAt: '2026-12-30T02:00:00Z' },
  )
  assert.deepEqual(result.merged, { count: 5, notes: '本機備註' })
  assert.deepEqual(result.conflicts, [{
    fieldName: 'count', localValue: 4, remoteValue: 5,
    localUpdatedAt: '2026-12-30T01:00:00Z', remoteUpdatedAt: '2026-12-30T02:00:00Z',
  }])
})

test('does not report identical concurrent edits as conflicts', () => {
  const result = mergeThreeWay({ count: 2 }, { count: 3 }, { count: 3 })
  assert.deepEqual(result, { merged: { count: 3 }, conflicts: [] })
})

test('compares nested object values independent of key order', () => {
  const result = mergeThreeWay(
    { details: { habitat: '森林', gps: { lat: 24, lng: 121 } } },
    { details: { habitat: '森林', gps: { lat: 24, lng: 121 } } },
    { details: { gps: { lng: 121, lat: 24 }, habitat: '森林' } },
  )
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(result.merged, { details: { gps: { lng: 121, lat: 24 }, habitat: '森林' } })
})

test('preserves remote additions and local field additions', () => {
  const result = mergeThreeWay(
    { species: '白頭翁' },
    { species: '白頭翁', notes: '樹梢觀察' },
    { species: '白頭翁', count: 2 },
  )
  assert.deepEqual(result.merged, { species: '白頭翁', count: 2, notes: '樹梢觀察' })
  assert.deepEqual(result.conflicts, [])
})

test('treats array order as meaningful', () => {
  const result = mergeThreeWay(
    { tags: ['A', 'B'] },
    { tags: ['A', 'B'] },
    { tags: ['B', 'A'] },
  )
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(result.merged.tags, ['B', 'A'])
})

test('reports concurrent changes to nested values', () => {
  const result = mergeThreeWay(
    { gps: { lat: 24, lng: 121 } },
    { gps: { lat: 24.1, lng: 121 } },
    { gps: { lat: 24.2, lng: 121 } },
  )
  assert.equal(result.conflicts.length, 1)
  assert.equal(result.conflicts[0].fieldName, 'gps')
})


test('imports cloud-only history rows without replacing local history', async () => {
  const { mergeByIdPreservingLocal } = await import('../src/services/merge.ts')
  const local = [{ id: 'history-local', after: { count: 2 } }]
  const remote = [
    { id: 'history-local', after: { count: 999 } },
    { id: 'history-cloud', after: { count: 3 } },
  ]
  assert.deepEqual(mergeByIdPreservingLocal(local, remote), [
    { id: 'history-local', after: { count: 2 } },
    { id: 'history-cloud', after: { count: 3 } },
  ])
})


test('fails closed when an update cannot find its remote row', () => {
  assert.throws(
    () => requireRemoteRowForUpdate([]),
    /雲端資料已不存在或目前帳號已失去存取權/,
  )
  const row = { id: 'existing-row' }
  assert.equal(requireRemoteRowForUpdate([row]), row)
})
