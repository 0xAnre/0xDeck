/**
 * Pure state derivation for the T3 Code chat widget.
 *
 * The panel renders exactly what these functions return, so every visible state
 * (loading, not configured, empty, populated, pending, failed, request error) is
 * unit-testable without a browser, a React runtime or a T3 environment.
 *
 * Scope is one configured conversation: there is no thread list, no creation,
 * no tab set and no streaming state here.
 */

export type T3ChatRole = 'user' | 'assistant' | 'plan' | 'system'

export type T3ChatMessage = {
  id: string
  role: T3ChatRole
  text: string
  status: string
  createdAt: string
  truncated: boolean
}

export type T3ChatConversation = {
  title: string
  status: string
  pending: boolean
  pendingRequests: number
  failed: boolean
  failureReason: string | null
}

export type T3ChatPayload = {
  configured: boolean
  missing: readonly string[]
  limits: { maxMessageChars: number; maxWaitMs?: number }
  conversation: T3ChatConversation | null
  messages: readonly T3ChatMessage[]
}

export type T3ChatSentReceipt = {
  runId: string | null
  delivery: string
  status: string
}

/** A message the user just sent, shown until the backend reports it. */
export type T3ChatPendingEcho = {
  text: string
  /** Message ids that already existed when this text was sent. */
  seenIds: readonly string[]
}

export type T3ChatPhase = 'loading' | 'not-configured' | 'error' | 'empty' | 'ready'

export type T3ChatView = {
  phase: T3ChatPhase
  messages: readonly T3ChatMessage[]
  conversation: T3ChatConversation | null
  pending: boolean
  failed: boolean
  failureReason: string | null
  title: string
  statusLabel: string
  errorMessage: string | null
  missingSettings: readonly string[]
  maxMessageChars: number
  canSend: boolean
  pendingEchoVisible: boolean
}

export const DEFAULT_MAX_MESSAGE_CHARS = 8000
export const PENDING_ECHO_ID = 'pending-echo'

const STATUS_LABELS: Record<string, string> = {
  idle: 'Idle',
  preparing: 'Starting',
  queued: 'Queued',
  starting: 'Starting',
  running: 'Working',
  waiting: 'Needs input',
  completed: 'Idle',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Stopped',
  rolled_back: 'Rolled back',
  unknown: 'Unknown',
}

export function describeT3ChatStatus(status: string): string {
  return STATUS_LABELS[status] ?? status
}

/**
 * Decide whether the optimistic echo is still needed.
 *
 * The echo disappears as soon as the backend returns a user message with the
 * same text that was not already present when the send started, so a repeated
 * identical message never hides the fresh one.
 */
export function reconcilePendingEcho(
  echo: T3ChatPendingEcho | null,
  messages: readonly T3ChatMessage[],
): { echo: T3ChatPendingEcho | null; visible: boolean } {
  if (!echo) return { echo: null, visible: false }

  const delivered = messages.some(
    (message) =>
      message.role === 'user' &&
      message.text === echo.text &&
      !echo.seenIds.includes(message.id),
  )

  return delivered ? { echo: null, visible: false } : { echo, visible: true }
}

export type T3ChatDeriveInput = {
  loading: boolean
  payload: T3ChatPayload | null
  errorMessage: string | null
  sending: boolean
  echo: T3ChatPendingEcho | null
}

export function deriveT3ChatView({
  loading,
  payload,
  errorMessage,
  sending,
  echo,
}: T3ChatDeriveInput): T3ChatView {
  const maxMessageChars = payload?.limits.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS

  if (!payload) {
    return {
      phase: loading ? 'loading' : errorMessage ? 'error' : 'loading',
      messages: [],
      conversation: null,
      pending: false,
      failed: false,
      failureReason: null,
      title: 'T3 Chat',
      statusLabel: '',
      errorMessage,
      missingSettings: [],
      maxMessageChars,
      canSend: false,
      pendingEchoVisible: false,
    }
  }

  if (!payload.configured) {
    return {
      phase: 'not-configured',
      messages: [],
      conversation: null,
      pending: false,
      failed: false,
      failureReason: null,
      title: 'T3 Chat',
      statusLabel: '',
      errorMessage,
      missingSettings: payload.missing,
      maxMessageChars,
      canSend: false,
      pendingEchoVisible: false,
    }
  }

  const conversation = payload.conversation
  const reconciliation = reconcilePendingEcho(echo, payload.messages)
  const messages = reconciliation.visible
    ? [
        ...payload.messages,
        {
          id: PENDING_ECHO_ID,
          role: 'user' as const,
          text: echo?.text ?? '',
          status: 'pending',
          createdAt: '',
          truncated: false,
        },
      ]
    : [...payload.messages]

  const pending = conversation?.pending === true || sending || reconciliation.visible
  const failed = conversation?.failed === true
  const hasMessages = messages.length > 0

  return {
    phase: hasMessages || pending || failed ? 'ready' : 'empty',
    messages,
    conversation,
    pending,
    failed,
    failureReason: conversation?.failureReason ?? null,
    title: conversation?.title ?? 'T3 Chat',
    statusLabel: describeT3ChatStatus(conversation?.status ?? 'unknown'),
    errorMessage,
    missingSettings: [],
    maxMessageChars,
    canSend: !sending,
    pendingEchoVisible: reconciliation.visible,
  }
}

export function canSubmitT3ChatMessage(
  draft: string,
  maxMessageChars: number,
  canSend: boolean,
): boolean {
  const text = draft.trim()
  return canSend && text.length > 0 && text.length <= maxMessageChars
}

/**
 * Readable text for a failed chat request.
 *
 * A `404` means the backend serving this page has no bridge route at all — an
 * older backend than the frontend build, since the bridge is an ordinary `/api`
 * route of the canonical site; saying so is more useful than a generic error.
 */
export function describeT3ChatError(status: number, detail?: string | null): string {
  const trimmed = detail?.trim()
  if (status === 404) {
    return 'The T3 chat bridge is not part of the backend serving this page (HTTP 404).'
  }
  if (status === 503) {
    return trimmed || 'The T3 chat bridge is not configured on the backend.'
  }
  if (trimmed) return trimmed
  return `T3 chat request failed (HTTP ${status}).`
}

export function formatT3ChatTimestamp(value: string): string {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}
