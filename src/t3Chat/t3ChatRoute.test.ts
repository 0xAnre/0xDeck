import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { T3_CHAT_ROUTE } from './t3ChatRoute.ts'

describe('T3_CHAT_ROUTE', () => {
  it('is the production bridge route under the shared API base', () => {
    // Spelled out so a regression is caught even if the constant itself is
    // changed; the backend mounts the bridge on exactly this path.
    assert.equal(T3_CHAT_ROUTE, '/api/t3/chat')
  })

  it('never emits a double slash or a trailing slash', () => {
    assert.ok(T3_CHAT_ROUTE.startsWith('/api/'))
    assert.ok(!T3_CHAT_ROUTE.includes('//'))
    assert.ok(!T3_CHAT_ROUTE.endsWith('/'))
  })
})
