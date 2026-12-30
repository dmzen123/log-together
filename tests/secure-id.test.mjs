import test from 'node:test'
import assert from 'node:assert/strict'
import { createSecureId } from '../src/services/secureId.ts'

test('uses the platform UUID generator when available', () => {
  const value = createSecureId({ randomUUID: () => 'platform-uuid', getRandomValues: bytes => bytes })
  assert.equal(value, 'platform-uuid')
})

test('builds a valid version 4 UUID from cryptographic random bytes', () => {
  const value = createSecureId({
    getRandomValues: bytes => {
      bytes.fill(0xff)
      return bytes
    },
  })
  assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('fails closed instead of falling back to predictable randomness', () => {
  assert.throws(() => createSecureId(undefined), /安全亂數產生器不可用/)
})
