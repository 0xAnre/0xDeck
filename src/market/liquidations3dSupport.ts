/**
 * WebGL capability probe for the 3D Liquidations widget.
 *
 * The widget must show an honest message instead of an empty black canvas when
 * the browser cannot give it a 3D context (headless/software browsers included).
 * The probe lives in its own module — with an injectable canvas factory — so it
 * is unit-testable and so the panel can decide **before** the lazy three.js
 * chunk is downloaded.
 */

export type Liq3dWebglSupport = 'webgl2' | 'webgl1' | 'none'

export const LIQ3D_WEBGL_UNAVAILABLE_TITLE = 'WebGL unavailable'
export const LIQ3D_WEBGL_UNAVAILABLE_MESSAGE =
  'This browser cannot create a WebGL context, so the 3D scene cannot be drawn. Candle and liquidation data stay available to other widgets.'

type ContextFactory = (kind: 'webgl2' | 'webgl') => unknown

function canvasContextFactory(): ContextFactory | null {
  if (typeof document === 'undefined') return null
  return (kind) => {
    let canvas: HTMLCanvasElement | null = null
    try {
      canvas = document.createElement('canvas')
      const attributes: WebGLContextAttributes = {
        failIfMajorPerformanceCaveat: false,
        antialias: false,
        depth: true,
      }
      return canvas.getContext(kind, attributes)
    } catch {
      return null
    } finally {
      // The probe context is only used to answer "can this browser do it"; the
      // scene creates its own renderer (and its own context) afterwards.
      canvas?.remove()
    }
  }
}

/**
 * `webgl2` when a WebGL2 context is available, `webgl1` when only WebGL1 is,
 * `none` otherwise. `three` needs WebGL2 for the scene's instancing path, but the
 * caller can still report the weaker capability honestly.
 */
export function detectLiq3dWebglSupport(
  createContext: ContextFactory | null = canvasContextFactory(),
): Liq3dWebglSupport {
  if (!createContext) return 'none'
  try {
    if (createContext('webgl2')) return 'webgl2'
  } catch {
    return 'none'
  }
  try {
    if (createContext('webgl')) return 'webgl1'
  } catch {
    return 'none'
  }
  return 'none'
}
