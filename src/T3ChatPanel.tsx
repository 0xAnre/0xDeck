import { SendIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  T3ChatRequestError,
  fetchT3Chat,
  sendT3ChatMessage,
} from '@/api/t3ChatClient'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Bubble, BubbleContent, BubbleGroup } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  canSubmitT3ChatMessage,
  deriveT3ChatView,
  describeT3ChatError,
  formatT3ChatTimestamp,
  reconcilePendingEcho,
  type T3ChatMessage,
  type T3ChatPayload,
  type T3ChatPendingEcho,
} from '@/t3Chat/t3ChatState'
import { createT3ChatRequestId } from '@/t3Chat/t3ChatRequestId'

/**
 * Poll cadence while a turn is running. Each poll also asks the backend to wait
 * for the active T3 run, so the reply usually appears on the first one instead
 * of after a fixed delay.
 *
 * Polls are serialized: the next one is scheduled only after the previous one
 * settled, so a 15 s wait can actually complete and one panel never holds more
 * than one backend/`t3_thread_wait` call at a time. The wait itself is clamped
 * by the backend below its MCP transport timeout.
 */
const POLL_INTERVAL_MS = 3000
const POLL_WAIT_MS = 15000
const SEND_WAIT_MS = 15000

function bubbleVariant(role: T3ChatMessage['role']) {
  if (role === 'user') return 'default' as const
  if (role === 'system') return 'destructive' as const
  return 'muted' as const
}

function MessageRow({ message }: { message: T3ChatMessage }) {
  const meta = [
    message.role === 'plan' ? 'plan' : '',
    formatT3ChatTimestamp(message.createdAt),
    message.truncated ? 'truncated' : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <Bubble
        align={message.role === 'user' ? 'end' : 'start'}
        variant={bubbleVariant(message.role)}
        className="max-w-[85%]"
      >
        <BubbleContent className="max-h-64 overflow-y-auto whitespace-pre-wrap">
          {message.text}
        </BubbleContent>
      </Bubble>
      {meta ? (
        <span className="px-1 text-[0.625rem] text-muted-foreground tabular-nums">{meta}</span>
      ) : null}
    </div>
  )
}

export function T3ChatPanel() {
  const [payload, setPayload] = useState<T3ChatPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [echo, setEcho] = useState<T3ChatPendingEcho | null>(null)

  const requestSeq = useRef(0)
  const historyRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inFlight = useRef(false)
  const mounted = useRef(true)
  // Reused while an unchanged draft is retried: T3 treats the same key as the
  // same send instead of queuing a duplicate turn.
  const pendingSend = useRef<{ text: string; clientRequestId: string } | null>(null)

  const load = useCallback(async (waitMs: number, options: { replace?: boolean } = {}) => {
    // A poll must never overlap the previous one; only a user-initiated reload
    // replaces an in-flight request, and aborting is for that and unmount only.
    if (inFlight.current && options.replace !== true) return
    if (options.replace === true) abortRef.current?.abort()

    const controller = new AbortController()
    abortRef.current = controller
    inFlight.current = true
    requestSeq.current += 1
    const seq = requestSeq.current

    try {
      const next = await fetchT3Chat(waitMs, controller.signal)
      if (!mounted.current || seq !== requestSeq.current) return
      setPayload(next)
      setErrorMessage(null)
      setEcho((current) => reconcilePendingEcho(current, next.messages).echo)
    } catch (error) {
      if (!mounted.current || seq !== requestSeq.current) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (error instanceof T3ChatRequestError) {
        setErrorMessage(describeT3ChatError(error.status, error.message))
      } else {
        setErrorMessage(describeT3ChatError(0))
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        inFlight.current = false
      }
      if (mounted.current && seq === requestSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    // Start outside the commit phase so the first response cannot update state
    // synchronously while this effect runs.
    const timer = window.setTimeout(() => {
      void load(0)
    }, 0)
    return () => {
      mounted.current = false
      window.clearTimeout(timer)
      abortRef.current?.abort()
    }
  }, [load])

  const view = deriveT3ChatView({ loading, payload, errorMessage, sending, echo })

  useEffect(() => {
    // Keep polling while the conversation is pending, a send is in flight or the
    // optimistic echo is still unconfirmed.
    if (!view.pending) return

    let cancelled = false
    let timer = 0

    const tick = async () => {
      if (cancelled) return
      await load(POLL_WAIT_MS)
      if (cancelled) return
      timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
    }

    timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [view.pending, load])

  useEffect(() => {
    const node = historyRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [view.messages.length, view.pending])

  const canSubmit = canSubmitT3ChatMessage(draft, view.maxMessageChars, view.canSend)

  const submit = async () => {
    const text = draft.trim()
    if (!canSubmit || !text) return
    const retrying = pendingSend.current
    const clientRequestId =
      retrying && retrying.text === text ? retrying.clientRequestId : createT3ChatRequestId()
    pendingSend.current = { text, clientRequestId }

    setSending(true)
    setErrorMessage(null)
    try {
      await sendT3ChatMessage(text, clientRequestId)
      pendingSend.current = null
      setDraft('')
      setEcho({ text, seenIds: (payload?.messages ?? []).map((message) => message.id) })
      await load(SEND_WAIT_MS, { replace: true })
    } catch (error) {
      setErrorMessage(
        error instanceof T3ChatRequestError
          ? describeT3ChatError(error.status, error.message)
          : describeT3ChatError(0),
      )
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2">
      <div
        aria-live="polite"
        className="min-h-0 flex-1 overflow-y-auto"
        ref={historyRef}
      >
        {view.phase === 'loading' ? (
          <div className="flex flex-col gap-2 p-1">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="ml-auto h-8 w-1/2" />
            <Skeleton className="h-8 w-3/5" />
          </div>
        ) : null}

        {view.phase === 'error' ? (
          <Alert variant="destructive">
            <AlertTitle>Chat unavailable</AlertTitle>
            <AlertDescription>
              <span>{view.errorMessage}</span>
              <Button
                className="mt-2"
                onClick={() => void load(0, { replace: true })}
                size="sm"
                type="button"
                variant="outline"
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {view.phase === 'not-configured' ? (
          <Empty className="border-0">
            <EmptyHeader>
              <EmptyTitle>Bridge not configured</EmptyTitle>
              <EmptyDescription>
                This backend has no T3 conversation bound yet. Set these on the backend and
                restart it:
              </EmptyDescription>
            </EmptyHeader>
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-left font-mono text-[0.625rem] text-muted-foreground">
              {view.missingSettings.map((setting) => (
                <li key={setting}>{setting}</li>
              ))}
            </ul>
          </Empty>
        ) : null}

        {view.phase === 'empty' ? (
          <Empty className="border-0">
            <EmptyHeader>
              <EmptyTitle>No messages yet</EmptyTitle>
              <EmptyDescription>
                This panel is bound to one T3 Code conversation. Send the first message below.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}

        {view.phase === 'ready' ? (
          <BubbleGroup className="p-1">
            {view.failed ? (
              <Alert variant="destructive">
                <AlertTitle>Last turn failed</AlertTitle>
                <AlertDescription>
                  {view.failureReason ?? 'T3 reported the last turn as failed.'}
                </AlertDescription>
              </Alert>
            ) : null}

            {view.messages.map((message) => (
              <MessageRow key={message.id} message={message} />
            ))}

            {view.pending ? (
              <div className="flex items-center gap-2 px-1 py-0.5 text-xs text-muted-foreground">
                <Spinner className="size-3" />
                <span>
                  {view.conversation?.status === 'waiting'
                    ? 'T3 needs an answer in the T3 app'
                    : 'T3 is working…'}
                </span>
              </div>
            ) : null}

            {view.pendingEchoVisible ? (
              <span className="px-1 text-[0.625rem] text-muted-foreground">
                Sent · waiting for T3 to accept it
              </span>
            ) : null}
          </BubbleGroup>
        ) : null}
      </div>

      {view.errorMessage && view.phase !== 'error' ? (
        <Alert variant="destructive">
          <AlertTitle>Request failed</AlertTitle>
          <AlertDescription>{view.errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex shrink-0 items-end gap-1.5">
        <Textarea
          aria-label="Message the T3 conversation"
          className="min-h-0 flex-1 resize-none text-xs"
          disabled={view.phase === 'not-configured'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void submit()
            }
          }}
          placeholder={view.phase === 'not-configured' ? 'Bridge not configured' : 'Message T3…'}
          rows={2}
          value={draft}
        />
        <Button
          aria-label="Send message"
          disabled={!canSubmit}
          onClick={() => void submit()}
          size="icon"
          type="button"
        >
          <SendIcon />
        </Button>
      </div>

      {draft.trim().length > view.maxMessageChars ? (
        <span className="text-[0.625rem] text-destructive">
          {draft.trim().length} / {view.maxMessageChars} characters
        </span>
      ) : null}
    </div>
  )
}
