import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MAX_CLIENT_REQUEST_ID_CHARS,
  createT3ChatRequestId,
  isUsableT3ChatRequestId,
} from './t3ChatRequestId.ts'

describe('createT3ChatRequestId', () => {
  it('returns a usable id', () => {
    const id = createT3ChatRequestId()

    assert.equal(typeof id, 'string')
    assert.ok(id.length > 0)
    assert.ok(isUsableT3ChatRequestId(id))
  })

  it('returns a different id for every send attempt', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createT3ChatRequestId()))

    assert.equal(ids.size, 50)
  })

  it('respects the maximum length T3 accepts', () => {
    assert.ok(createT3ChatRequestId().length <= MAX_CLIENT_REQUEST_ID_CHARS)
    assert.equal(MAX_CLIENT_REQUEST_ID_CHARS, 256)
  })
})

describe('isUsableT3ChatRequestId', () => {
  it('rejects empty and oversized values', () => {
    assert.equal(isUsableT3ChatRequestId(''), false)
    assert.equal(isUsableT3ChatRequestId('   '), false)
    assert.equal(isUsableT3ChatRequestId('x'.repeat(MAX_CLIENT_REQUEST_ID_CHARS + 1)), false)
  })

  it('accepts the ids the panel sends', () => {
    assert.equal(isUsableT3ChatRequestId('send-1'), true)
    assert.equal(isUsableT3ChatRequestId('x'.repeat(MAX_CLIENT_REQUEST_ID_CHARS)), true)
  })
})
