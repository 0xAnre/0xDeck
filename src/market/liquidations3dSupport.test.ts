import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LIQ3D_WEBGL_UNAVAILABLE_MESSAGE,
  detectLiq3dWebglSupport,
} from './liquidations3dSupport.ts'

describe('detectLiq3dWebglSupport', () => {
  it('reports webgl2 when a WebGL2 context is available', () => {
    const asked: string[] = []
    const support = detectLiq3dWebglSupport((kind) => {
      asked.push(kind)
      return kind === 'webgl2' ? { renderer: 'gl' } : null
    })
    assert.equal(support, 'webgl2')
    assert.deepEqual(asked, ['webgl2'])
  })

  it('falls back to webgl1 when only WebGL1 exists', () => {
    const support = detectLiq3dWebglSupport((kind) =>
      kind === 'webgl' ? { renderer: 'gl' } : null,
    )
    assert.equal(support, 'webgl1')
  })

  it('reports none when neither context can be created', () => {
    assert.equal(detectLiq3dWebglSupport(() => null), 'none')
  })

  it('reports none instead of throwing when the probe throws', () => {
    assert.equal(
      detectLiq3dWebglSupport(() => {
        throw new Error('blocked by policy')
      }),
      'none',
    )
  })

  it('reports none without a document (server/test environment)', () => {
    assert.equal(detectLiq3dWebglSupport(null), 'none')
  })

  it('has an honest unavailable message', () => {
    assert.match(LIQ3D_WEBGL_UNAVAILABLE_MESSAGE, /cannot create a WebGL context/i)
  })
})
