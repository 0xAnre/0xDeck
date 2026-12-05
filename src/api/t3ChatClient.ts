import type {
  T3ChatPayload,
  T3ChatSentReceipt,
} from '@/t3Chat/t3ChatState'
import { t3ChatApiPath } from '@/t3Chat/t3ChatApiBase'

/**
 * Same-origin route; the backend holds the MCP endpoint and the credential.
 *
 * This is the only API path in the app that follows the build base: a canonical
 * build resolves to `/api/t3/chat`, while a per-PR preview build (served under
 * `/previews/pr-<n>/`) resolves to `/previews/pr-<n>/api/t3/chat`, where the
 * preview-scoped route reaches an isolated preview backend. `API_BASE` and every
 * other caller keep the production `/api` contract.
 */
export const T3_CHAT_PATH = t3ChatApiPath(import.meta.env.BASE_URL)

export class T3ChatRequestError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'T3ChatRequestError'
    this.status = status
  }
}

async function readErrorDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json()
    if (body && typeof body === 'object' && 'detail' in body) {
      const detail = (body as { detail?: unknown }).detail
      if (typeof detail === 'string' && detail.trim()) return detail
    }
  } catch {
    // Fall through to the plain-text attempt.
  }
  try {
    const text = await response.text()
    return text.trim() || null
  } catch {
    return null
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch (error) {
    throw new T3ChatRequestError(
      0,
      error instanceof Error && error.message
        ? `T3 chat request failed: ${error.message}`
        : 'T3 chat request failed.',
    )
  }

  if (!response.ok) {
    throw new T3ChatRequestError(response.status, (await readErrorDetail(response)) ?? '')
  }

  return (await response.json()) as T
}

/**
 * Read the configured conversation.
 *
 * `waitMs > 0` lets the backend wait for the in-flight turn before answering, so
 * the panel can show the completed reply without a tight polling loop. The
 * backend clamps that wait below its own MCP transport timeout.
 */
export function fetchT3Chat(waitMs = 0, signal?: AbortSignal): Promise<T3ChatPayload> {
  const query = waitMs > 0 ? `?wait_ms=${Math.round(waitMs)}` : ''
  return requestJson<T3ChatPayload>(`${T3_CHAT_PATH}${query}`, { signal })
}

/**
 * Send one message.
 *
 * `clientRequestId` is T3's idempotency key: retrying the same text with the
 * same id is one operation, not two queued turns.
 */
export function sendT3ChatMessage(
  text: string,
  clientRequestId?: string,
): Promise<T3ChatSentReceipt> {
  const body = clientRequestId ? { text, clientRequestId } : { text }
  return requestJson<{ configured: boolean; sent: T3ChatSentReceipt }>(
    `${T3_CHAT_PATH}/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  ).then((payload) => payload.sent)
}
