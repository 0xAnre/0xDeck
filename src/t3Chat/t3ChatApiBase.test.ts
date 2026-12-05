import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { T3_CHAT_ROUTE, t3ChatApiPath } from './t3ChatApiBase.ts'

describe('t3ChatApiPath', () => {
  it('keeps the literal production route on the canonical base', () => {
    assert.equal(t3ChatApiPath('/'), '/api/t3/chat')
    assert.equal(t3ChatApiPath('/'), T3_CHAT_ROUTE)
    // The production contract, spelled out so a regression is caught even if the
    // constant itself is changed.
    assert.equal(t3ChatApiPath('/'), '/api/t3/chat')
    assert.equal(T3_CHAT_ROUTE, '/api/t3/chat')
  })

  it('scopes the route under a per-PR preview base', () => {
    assert.equal(t3ChatApiPath('/previews/pr-287/'), '/previews/pr-287/api/t3/chat')
  })

  it('does not depend on a trailing slash in the base', () => {
    assert.equal(t3ChatApiPath('/previews/pr-287'), '/previews/pr-287/api/t3/chat')
    assert.equal(t3ChatApiPath('/previews/pr-289/'), '/previews/pr-289/api/t3/chat')
  })

  it('normalizes extra, duplicated and missing leading slashes', () => {
    assert.equal(t3ChatApiPath('//previews/pr-287//'), '/previews/pr-287/api/t3/chat')
    assert.equal(t3ChatApiPath('previews/pr-287'), '/previews/pr-287/api/t3/chat')
  })

  it('treats a missing or empty base as the production root', () => {
    assert.equal(t3ChatApiPath(undefined), '/api/t3/chat')
    assert.equal(t3ChatApiPath(''), '/api/t3/chat')
    assert.equal(t3ChatApiPath('   '), '/api/t3/chat')
    assert.equal(t3ChatApiPath('//'), '/api/t3/chat')
  })

  it('never emits a double slash or a trailing slash', () => {
    for (const base of ['/', '', undefined, '/previews/pr-287/', '//previews/pr-287//']) {
      const path = t3ChatApiPath(base)
      assert.ok(path.startsWith('/'), `${String(base)} -> ${path}`)
      assert.ok(!path.includes('//'), `${String(base)} -> ${path}`)
      assert.ok(!path.endsWith('/'), `${String(base)} -> ${path}`)
    }
  })
})
