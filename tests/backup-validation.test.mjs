import test from 'node:test'
import assert from 'node:assert/strict'
import { hasUniqueIds } from '../src/services/backupValidation.ts'

test('accepts non-empty globally unique identifiers', () => {
  assert.equal(hasUniqueIds([{ id: 'project-a' }, { id: 'zone-a' }, { id: 'record-a' }]), true)
})

test('rejects duplicate identifiers even when they appear in different parent groups', () => {
  const zonesAcrossProjects = [
    { id: 'zone-shared', projectId: 'project-a' },
    { id: 'zone-shared', projectId: 'project-b' },
  ]
  assert.equal(hasUniqueIds(zonesAcrossProjects), false)
})

test('rejects missing, blank, or non-string identifiers', () => {
  assert.equal(hasUniqueIds([{ id: '' }]), false)
  assert.equal(hasUniqueIds([{ id: '  ' }]), false)
  assert.equal(hasUniqueIds([{ id: 123 }]), false)
  assert.equal(hasUniqueIds([{}]), false)
  assert.equal(hasUniqueIds([null]), false)
})
