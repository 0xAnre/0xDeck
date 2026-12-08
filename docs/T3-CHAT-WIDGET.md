# T3 Chat widget (single conversation)

A native 0xDeck widget (`t3-chat`, body `src/T3ChatPanel.tsx`) that shows the
message history of **one already-configured T3 Code conversation**, sends a
message to that same conversation and shows the completed reply in the same
panel.

The bridge is a backend module (`backend/app/t3_chat/`), not a separate service.
It talks to the T3 Code [outside-agent MCP endpoint](https://t3.codes/docs/outside-agents)
and the browser only ever talks to `/api/t3/chat`.

## Scope

| In scope | Out of scope (deliberately) |
|----------|-----------------------------|
| One configured conversation's text history | Thread list, search, projects |
| Send one text message, queued behind a running turn | Creating threads, forks, subagents |
| Pending state while a turn runs | Token-by-token streaming |
| Failed state with a readable reason | Attachments, images, file diffs, approvals |
| Empty and not-configured states | A second chat service or a per-user chat store |

The widget also adds no tabs and no per-instance conversation selection: every
instance of the template reads the same configured conversation, and the
conversation id is resolved only on the backend.

## Configuration (backend only)

All four settings live in the backend process environment. None of them is
serialized into a browser response.

| Variable | Required | Meaning |
|----------|----------|---------|
| `OXDECK_T3_MCP_URL` | yes | Full MCP endpoint, e.g. `https://<environment-address>/mcp` |
| `OXDECK_T3_CONVERSATION_ID` | yes | The one T3 thread id this widget is bound to |
| `OXDECK_T3_MCP_TOKEN_FILE` | one of | File holding the OAuth bearer token (preferred; keep it out of unit text and process listings) |
| `OXDECK_T3_MCP_TOKEN` | one of | Same token inline, for a local run. The file wins when both are set |
| `OXDECK_T3_MCP_TIMEOUT_SECONDS` | no | Per-request timeout, clamped to 2–60 s (default 20) |

```bash
# example: systemd drop-in for the backend
sudo systemctl edit 0xdeck-backend   # or your unit name
#   [Service]
#   Environment=OXDECK_T3_MCP_URL=https://<environment-address>/mcp
#   Environment=OXDECK_T3_CONVERSATION_ID=<thread-id>
#   Environment=OXDECK_T3_MCP_TOKEN_FILE=/root/.config/0xdeck-t3-chat/token
sudo install -m 600 -o root -g root /dev/null /root/.config/0xdeck-t3-chat/token
# write the token into that file (never into the repository or a unit file)
sudo systemctl restart 0xdeck-backend
```

Rules the resolver enforces:

- `https://` is required for a non-loopback host; `http://` is accepted only for
  `127.0.0.1`/`localhost`, matching T3's OAuth requirement.
- The URL must include a path (`/mcp`), so a bare host is rejected.
- A missing variable produces a **state**, not a crash: the widget renders
  "Bridge not configured" and lists the variable names (never values).
- An unreadable or empty credential file, or a missing URL path, produces a
  `503` naming the variable only — never the path, the token or the value.

### OAuth prerequisite

T3 Code's outside-agent MCP endpoint uses OAuth. The token the bridge needs is
an ordinary MCP client sign-in:

1. In T3 Code, open **Settings → Sharing & access** (or the command palette:
   *Use T3 Code in another app (MCP)*) and copy the **MCP URL**.
2. Approve the sign-in once — through your T3 Connect account, an already
   authorized browser, or a one-time pairing code from
   **Settings → Sharing & access** / `t3 auth pairing create`.
3. Choose an access level: **Read only** is enough to display history;
   sending a message needs **Supervised** or **Full access**.
4. Put the resulting bearer token in the credential file. Sign-ins last
   **30 days**; renew before expiry and revoke them in
   **Settings → Sharing & access**.

The bridge does not run the OAuth flow itself, has no client id/secret and never
opens a browser: it consumes an already-issued token, which keeps the credential
out of the request path of an ordinary page load.

## Endpoints and access boundary

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/t3/chat` | Configured state, conversation title/status, text history, `pending` |
| `POST` | `/api/t3/chat/messages` | Send `{"text": "...", "clientRequestId": "..."}` to the configured conversation |

- `GET` accepts `wait_ms` (0–20000). When the conversation has an active run, the
  backend calls `t3_thread_wait` for that run and re-reads the conversation, so
  the panel usually gets the completed reply in one request instead of polling.
  The accepted maximum is not the effective maximum: the wait is clamped to the
  configured MCP transport timeout minus a 2 s headroom, so a socket timeout can
  never turn a completed reply into a `502`. With the default 20 s timeout the
  effective maximum is 18 s, and `GET` reports it as `limits.maxWaitMs`.
- `POST` accepts an optional `clientRequestId` (1–256 characters). T3 reuses the
  key to retry a call as the same operation, so a retried send with the same
  text and the same id cannot queue the message twice; the panel keeps that id
  while it retries an unchanged draft. The effective id is echoed in the
  response, and a server-generated one is used when the caller omits it.
- An unconfigured backend answers `GET` with `200 {"configured": false, ...}` and
  `POST` with `503`, so the widget can explain the deployment state.
- Upstream failures are `502` with a readable, redacted `detail`
  (`thread_not_found`, `thread_not_sendable`, `capability_denied`, transport
  errors, and a tool result the bridge cannot read). An empty or oversized
  message, or an unusable `clientRequestId`, is `400`.

**Protection:** both routes are mounted under `/api/*` on the canonical host, so
they sit behind the same Caddy `forward_auth 127.0.0.1:8791 { uri /auth }`
password gate as `/api/datasets/*` and `/api/health`. No new gate, no bypass, no
second auth mechanism was added, and the backend does not receive or forward
browser credentials: the gate authenticates the request *before* it reaches the
backend, exactly as for every other API route (`/etc/caddy/Caddyfile`,
`deck.72-61-140-74.sslip.io` → `handle` → `forward_auth` → `:46491` →
`/api/*` → `127.0.0.1:57342`). The bridge token is used only on the server side
and never leaves it.

## Behaviour

- **History**: the newest ~100 `user_message` / `assistant_message` /
  `proposed_plan` timeline items from T3's `messages` view, ordered by T3
  `position`. A plan item is rendered as its own `plan` bubble. Inherited
  (parent-thread) items and empty text items are filtered out; truncated items
  are marked.
- **Pending**: `thread.status` in `preparing | queued | starting | running |
  waiting`, or a request of the widget's own is in flight. The panel shows a
  spinner row and keeps polling every 3 s, each poll asking the backend to wait
  up to 15 s for the active run.
- **Polling is serialized**: the next poll is scheduled only after the previous
  one settled, and aborting is reserved for unmount and for a user-initiated
  reload. One panel therefore never holds more than one backend / MCP call, and
  the 15 s wait can actually complete instead of being cancelled every 3 s.
- **Completed**: `idle | completed` clears the pending row and the reply is
  rendered in the same list.
- **Failed**: `thread.status === "failed"` renders a destructive alert. The
  reason comes from the newest `error` timeline item of the failed run, read
  from a bounded tail of T3's **`activity`** view — the `messages` view never
  returns `error` items. When that item is missing, the panel shows its generic
  failure text rather than another run's error. History stays visible.
- **Empty**: a configured conversation with no messages shows an empty state.
- **Not configured**: lists the missing environment variables.

Sending uses `mode: "queue"`, the documented behaviour for a busy thread: the
message becomes the next turn and nothing is interrupted. The panel shows the
text optimistically until the backend returns the same message id, and passes an
idempotency `clientRequestId` so retrying a failed send does not duplicate it.

## Tests

```bash
# backend (fake MCP transport; no socket, no live conversation). CI installs only
# backend/requirements.txt, which has no pytest, so unittest is the CI command.
cd backend && OXDECK_DISABLE_LIQUIDATION_COLLECTOR=1 \
  python -m unittest tests.test_t3_chat

# frontend state derivation (pending, failed, empty, populated, not configured),
# the idempotency key and the build-base route resolution
npm run test:t3chat
```

`backend/tests/test_t3_chat.py` covers configuration resolution, message and
`proposed_plan` mapping, the `activity` failure-reason read, send with and
without a `clientRequestId`, pending → completed via `t3_thread_wait`, the
wait-budget clamp, `502`/`400`/`503` error paths (including an unusable tool
result), the JSON-RPC handshake with one-time initialization under concurrent
callers, SSE framing, and that the bearer token never appears in a response body
or a log record.

## Limitations

- Text only, no streaming: a reply appears when the turn completes.
- The panel shows the newest page of messages (about 100 items), not an
  unbounded transcript.
- One conversation per backend; the conversation id is not selectable in the UI.
- A `GET` that waits for a reply holds one backend worker thread for up to the
  clamped wait (18 s by default). Polling is serialized, so a panel never holds
  more than one; several panels in several tabs do multiply that, which is why
  the wait is bounded rather than open-ended.

## Route resolution and local preview

The widget calls the ordinary `/api` route of its own origin
(`src/t3Chat/t3ChatRoute.ts`: the shared `API_BASE` plus `/t3/chat`), the same
contract as every other backend caller. There is no build-base prefix and no
second route shape: the app is always built and served from the site root, and a
hosted per-PR preview build no longer exists — Issue #333 retired it, and the
reserved `/previews/*` prefix answers `410`. `/api/t3/chat` therefore sits behind
the production `forward_auth` password gate exactly like `/api/datasets/*`.

A preview of this widget is a **local run on the Mac** (never on the VPS, see
[docs/DEPLOY.md](./DEPLOY.md)). Start both halves and give the backend a T3
conversation:

```bash
# terminal 1 — backend on :57342 (vite proxies /api to it)
cd backend && source .venv/bin/activate
OXDECK_DISABLE_LIQUIDATION_COLLECTOR=1 \
OXDECK_T3_MCP_URL=https://<environment-address>/mcp \
OXDECK_T3_CONVERSATION_ID=<thread-id> \
OXDECK_T3_MCP_TOKEN_FILE=$HOME/.config/0xdeck-t3-chat/token \
  uvicorn app.main:app --reload --port 57342

# terminal 2 — frontend on :57341
npm run dev
```

Without `OXDECK_T3_MCP_URL` / `OXDECK_T3_CONVERSATION_ID` the backend still
starts and answers `200 {"configured": false, "missing": [...]}`; the panel then
renders its not-configured state and names the missing variables instead of
failing. A `404` means the backend serving the page has no bridge route at all
(an older backend than the frontend build), which the panel states explicitly.
