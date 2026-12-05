/**
 * Idempotency key for one send attempt.
 *
 * T3's `t3_thread_send` accepts a `clientRequestId` and treats a retry carrying
 * the same key as the same operation, so a lost HTTP response cannot queue the
 * message twice. The panel therefore reuses the key while it retries an
 * unchanged draft and starts a new one for a new message.
 *
 * Kept free of `import.meta.env` and of the DOM so plain-node tests can import
 * it; `crypto.randomUUID` is used when the runtime has it, with a
 * `getRandomValues` fallback and a last-resort non-cryptographic id.
 */

/** T3's own limit for `clientRequestId`. */
export const MAX_CLIENT_REQUEST_ID_CHARS = 256

function randomHex(bytes: number): string | null {
  const webCrypto = globalThis.crypto
  if (!webCrypto || typeof webCrypto.getRandomValues !== 'function') return null
  const buffer = new Uint8Array(bytes)
  webCrypto.getRandomValues(buffer)
  return Array.from(buffer, (value) => value.toString(16).padStart(2, '0')).join('')
}

export function createT3ChatRequestId(): string {
  const webCrypto = globalThis.crypto
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID()
  }

  const hex = randomHex(16)
  if (hex) return hex

  return `t3-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** Defensive check before a value leaves the browser for the bridge. */
export function isUsableT3ChatRequestId(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= MAX_CLIENT_REQUEST_ID_CHARS
}
