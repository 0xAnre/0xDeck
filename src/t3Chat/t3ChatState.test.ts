import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_MAX_MESSAGE_CHARS,
  PENDING_ECHO_ID,
  canSubmitT3ChatMessage,
  deriveT3ChatView,
  describeT3ChatError,
  describeT3ChatStatus,
  formatT3ChatTimestamp,
  reconcilePendingEcho,
  type T3ChatMessage,
  type T3ChatPayload,
  type T3ChatPendingEcho,
} from './t3ChatState.ts'

function message(overrides: Partial<T3ChatMessage> = {}): T3ChatMessage {
  return {
    id: 'item-1',
    role: 'user',
    text: 'hello',
    status: 'completed',
    createdAt: '2026-12-05T09:00:00.000Z',
    truncated: false,
    ...overrides,
  }
}

function payload(overrides: Partial<T3ChatPayload> = {}): T3ChatPayload {
  return {
    configured: true,
    missing: [],
    limits: { maxMessageChars: 8000 },
    conversation: {
      title: 'Bridge smoke conversation',
      status: 'idle',
      pending: false,
      pendingRequests: 0,
      failed: false,
      failureReason: null,
    },
    messages: [message()],
    ...overrides,
  }
}

const idle = { loading: false, payload: null, errorMessage: null, sending: false, echo: null }

describe('deriveT3ChatView', () => {
  it('reports loading before the first response', () => {
    const view = deriveT3ChatView({ ...idle, loading: true, payload: null })

    assert.equal(view.phase, 'loading')
    assert.equal(view.canSend, false)
    assert.deepEqual(view.messages, [])
  })

  it('reports a request error with no payload', () => {
    const view = deriveT3ChatView({ ...idle, errorMessage: 'boom' })

    assert.equal(view.phase, 'error')
    assert.equal(view.errorMessage, 'boom')
    assert.equal(view.canSend, false)
  })

  it('reports a not-configured bridge and lists the missing settings', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({
        configured: false,
        missing: ['OXDECK_T3_MCP_URL', 'OXDECK_T3_MCP_TOKEN_FILE'],
        conversation: null,
        messages: [],
      }),
    })

    assert.equal(view.phase, 'not-configured')
    assert.deepEqual(view.missingSettings, [
      'OXDECK_T3_MCP_URL',
      'OXDECK_T3_MCP_TOKEN_FILE',
    ])
    assert.equal(view.canSend, false)
  })

  it('reports an empty conversation as the empty state', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({ messages: [] }),
    })

    assert.equal(view.phase, 'empty')
    assert.equal(view.pending, false)
    assert.equal(view.canSend, true)
  })

  it('keeps the failed state readable while showing the history', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({
        conversation: {
          title: 'Bridge smoke conversation',
          status: 'failed',
          pending: false,
          pendingRequests: 0,
          failed: true,
          failureReason: 'Provider rejected the model request',
        },
      }),
    })

    assert.equal(view.phase, 'ready')
    assert.equal(view.failed, true)
    assert.equal(view.failureReason, 'Provider rejected the model request')
    assert.equal(view.messages.length, 1)
  })

  it('marks a running turn as pending and still allows a queued message', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({
        conversation: {
          title: 'Bridge smoke conversation',
          status: 'running',
          pending: true,
          pendingRequests: 0,
          failed: false,
          failureReason: null,
        },
      }),
    })

    assert.equal(view.phase, 'ready')
    assert.equal(view.pending, true)
    assert.equal(view.statusLabel, 'Working')
    assert.equal(view.canSend, true)
  })

  it('shows the optimistic echo until the backend returns the message', () => {
    const echo: T3ChatPendingEcho = { text: 'new question', seenIds: ['item-1'] }

    const waiting = deriveT3ChatView({
      ...idle,
      payload: payload(),
      sending: true,
      echo,
    })

    assert.equal(waiting.phase, 'ready')
    assert.equal(waiting.pending, true)
    assert.equal(waiting.pendingEchoVisible, true)
    assert.equal(waiting.canSend, false)
    assert.equal(waiting.messages.at(-1)?.id, PENDING_ECHO_ID)
    assert.equal(waiting.messages.at(-1)?.text, 'new question')

    const delivered = deriveT3ChatView({
      ...idle,
      payload: payload({
        messages: [message(), message({ id: 'item-2', text: 'new question' })],
      }),
      echo,
    })

    assert.equal(delivered.pendingEchoVisible, false)
    assert.equal(
      delivered.messages.filter((entry) => entry.text === 'new question').length,
      1,
    )
  })

  it('uses the configured message limit', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({ limits: { maxMessageChars: 42 } }),
    })

    assert.equal(view.maxMessageChars, 42)
  })

  it('renders a proposed plan as its own message', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({
        messages: [
          message(),
          message({ id: 'item-2', role: 'plan', text: 'Plan: read the file first' }),
          message({ id: 'item-3', role: 'assistant', text: 'Done.' }),
        ],
      }),
    })

    assert.equal(view.phase, 'ready')
    assert.deepEqual(
      view.messages.map((entry) => entry.role),
      ['user', 'plan', 'assistant'],
    )
  })

  it('keeps polling while a turn is pending', () => {
    const view = deriveT3ChatView({
      ...idle,
      payload: payload({
        conversation: {
          title: 'T',
          status: 'running',
          pending: true,
          pendingRequests: 0,
          failed: false,
          failureReason: null,
        },
      }),
    })

    assert.equal(view.pending, true)
  })
})

describe('reconcilePendingEcho', () => {
  it('returns no echo when nothing is pending', () => {
    assert.deepEqual(reconcilePendingEcho(null, [message()]), {
      echo: null,
      visible: false,
    })
  })

  it('keeps the echo while the backend has not returned the text', () => {
    const echo: T3ChatPendingEcho = { text: 'next', seenIds: ['item-1'] }
    const result = reconcilePendingEcho(echo, [message()])

    assert.equal(result.visible, true)
    assert.deepEqual(result.echo, echo)
  })

  it('drops the echo once a new user message carries the same text', () => {
    const echo: T3ChatPendingEcho = { text: 'next', seenIds: ['item-1'] }
    const result = reconcilePendingEcho(echo, [
      message(),
      message({ id: 'item-2', text: 'next' }),
    ])

    assert.equal(result.visible, false)
    assert.equal(result.echo, null)
  })

  it('ignores a pre-existing identical message that was already seen', () => {
    const echo: T3ChatPendingEcho = { text: 'hello', seenIds: ['item-1'] }
    const result = reconcilePendingEcho(echo, [message()])

    assert.equal(result.visible, true)
  })

  it('does not treat a plan with the same text as the delivered message', () => {
    const echo: T3ChatPendingEcho = { text: 'same text', seenIds: [] }
    const result = reconcilePendingEcho(echo, [
      message({ id: 'item-2', role: 'plan', text: 'same text' }),
    ])

    assert.equal(result.visible, true)
  })
})

describe('canSubmitT3ChatMessage', () => {
  it('rejects empty, whitespace-only and oversized drafts', () => {
    assert.equal(canSubmitT3ChatMessage('', 100, true), false)
    assert.equal(canSubmitT3ChatMessage('   ', 100, true), false)
    assert.equal(canSubmitT3ChatMessage('x'.repeat(101), 100, true), false)
  })

  it('rejects every draft while sending is disabled', () => {
    assert.equal(canSubmitT3ChatMessage('hello', 100, false), false)
  })

  it('accepts a normal draft', () => {
    assert.equal(canSubmitT3ChatMessage('  hello  ', 100, true), true)
  })
})

describe('describeT3ChatError', () => {
  it('explains a missing bridge route in a static preview', () => {
    assert.match(describeT3ChatError(404), /not part of the backend serving this page/)
  })

  it('prefers the backend detail when there is one', () => {
    assert.equal(
      describeT3ChatError(502, 'T3 MCP bridge is unavailable. refused.'),
      'T3 MCP bridge is unavailable. refused.',
    )
  })

  it('falls back to a status message', () => {
    assert.equal(describeT3ChatError(500), 'T3 chat request failed (HTTP 500).')
  })

  it('describes a not-configured backend without a detail', () => {
    assert.match(describeT3ChatError(503), /not configured/)
  })
})

describe('helpers', () => {
  it('labels known run statuses and passes unknown ones through', () => {
    assert.equal(describeT3ChatStatus('running'), 'Working')
    assert.equal(describeT3ChatStatus('completed'), 'Idle')
    assert.equal(describeT3ChatStatus('brand-new-status'), 'brand-new-status')
  })

  it('formats only valid timestamps', () => {
    assert.equal(formatT3ChatTimestamp(''), '')
    assert.equal(formatT3ChatTimestamp('not-a-date'), '')
    assert.notEqual(formatT3ChatTimestamp('2026-12-05T09:00:00.000Z'), '')
  })

  it('exposes the backend default message limit', () => {
    assert.equal(DEFAULT_MAX_MESSAGE_CHARS, 8000)
  })
})
