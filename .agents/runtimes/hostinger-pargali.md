# Hostinger Pargali Runtime Adapter — production only

This adapter records how 0xDeck runs on `hostinger-pargali` and what is allowed
to happen there. Since **Issue #333** the host is a **production runtime only**:
development, builds, tests and browser verification happen on the Mac, and
production receives a prebuilt artifact. The role-agnostic process stays in
[../WORKFLOW.md](../WORKFLOW.md); the runbook is [docs/DEPLOY.md](../../docs/DEPLOY.md).

Nothing here authorizes merging, enabling auto-merge, weakening the access gate
or making unrelated infrastructure changes.

## What runs on the host

| Unit | Purpose | Listens |
| --- | --- | --- |
| `0xdeck-backend.service` | FastAPI + DuckDB API, from `/srv/0xdeck/backend` | `127.0.0.1:57342` |
| `caddy.service` | log-in gate + `/srv/0xdeck/dist` + `/api/*` proxy | `*:443`, **`*:46491`** |
| `deck-gate.service` | password gate for the deck host | `127.0.0.1:8791` |
| `pargali-collector.service` | Binance market collector | `:9100` |
| `pargali-normalizer.service` | normalizer | `:9101` |
| `pargali-orderbook-collector.service` | orderbook collector | `:9102` |
| `0xdeck-publish.timer` → `0xdeck-publish.service` | fetches the CI artifact and swaps `/srv/0xdeck/dist` | — |

`0xdeck-preview-287-backend.service` (preview backend on `:57347`) is **stopped
and disabled** since Issue #333. Its unit files stay on disk as a rollback path
only; do not re-enable them.

The host is 2 vCPU / 7.8 GB with **no swap**, shared with the trading stack.
`0xdeck-backend` is bounded (`Nice=10`, `MemoryMax=1200M`).

## Routing

```text
https://deck.72-61-140-74.sslip.io
  /login*, /logout*  → 127.0.0.1:8791 (deck-gate)
  /previews, /previews/*  → gate first, then an explicit 410 (reserved)
  everything else    → gate, then reverse_proxy 127.0.0.1:46491

:46491  root /srv/0xdeck/dist ; /api/* → 127.0.0.1:57342
```

- `/previews/*` is **reserved and retired**: one protected handler answers an
  explicit `410`, and it must stay the last `/previews` matcher so a retired or
  unknown prefix can never fall through to the canonical SPA.
- **`:46491` is not loopback-only, contrary to the chain above.** `ss -ltn` shows
  `*:46491` and `ufw` allows `46491/tcp` on v4 and v6; on that ungated listener
  `/previews/*` answers `200` (SPA fallback) instead of `410`. Measured
  2026-12-07: an external probe times out and the `ufw-user-input` counter for that
  port reads 0 packets, so it is defence-in-depth drift, not a live exposure. Do
  not add a second site block on `:46491`. The fix (loopback bind + UFW removal)
  is an authorized infrastructure change, tracked in
  [docs/DEPLOY.md](../../docs/DEPLOY.md#verification-checklist); this adapter does
  not authorize it.
- `/srv/0xdeck-previews` no longer exists. Never point a Caddy `root *` at it.
- The other site blocks on the host (`srv1888833.hstgr.cloud`, `condor.*`) are
  unrelated and must stay byte-identical.

## Production publish (authorized, automatic)

The user authorized automatic publication of merged `main` (Issue #333): any
commit that reached `main` through a merged PR is published without a separate
per-deploy request. The publish path is a **fetch**, never a build:

1. `deploy-dist.yml` builds on GitHub Actions for the pushed `main` commit and
   uploads `0xdeck-dist-<full-sha>` (tarball + sha256 + `release.json`).
2. `scripts/deploy/fetch-and-publish.sh` (run by `0xdeck-publish.timer` every
   2 minutes, or by hand under a `flock`) is a no-op when `LATEST` already equals
   the target and the served index matches — no `gh` call, no download, no stage.
   Otherwise it verifies the artifact checksum and `release.json`, stages it,
   copies the live build to a complete-marked backup, publishes hashed assets
   first and `index.html` last, prunes everything older than the current and
   previous build, verifies the served document plus every asset it references,
   then fast-forwards `/srv/0xdeck` and restarts `0xdeck-backend` only when
   `backend/` changed.
3. Rollback is one step: `--rollback` republishes the newest complete backup,
   consumes it, writes `HOLD=rollback` **before** the swap and records the
   replaced commit in `FAILED`, so neither the timer nor `--release-hold` can
   republish the build that was rolled back. Rollback is frontend-only.
4. The **first** publish on a host whose deployed commit is unknown, with more
   than `OXDECK_KEEP_BACKUPS` backup directories (counted by their on-disk shape,
   because the pre-#333 ones carry no `COMPLETE` marker), refuses to run unattended
   (`HOLD=cold-start`): it is done once by hand with `--allow-first-publish`.

State files under `/srv/0xdeck-prod-stage/`: `LATEST`, `INDEX`, `ASSETS`,
`REPO_SHA` (checkout), `BACKEND_SHA` (commit the service was last started from),
`REQS_ACK` (acknowledged `pip install`), `HOLD`, `FAILED` (failed verification or a
deliberate rollback). Do not edit them by hand. Staged artifact directories are
pruned to the newest 3 after a publish or rollback; `.partial-*` backup scratch
trees older than a day are removed.

Additional standing conditions:

- Publish only commits on `origin/main` that passed their checks. A missing or
  failing `pr-checks` run is a stop condition (`--force` is the deliberate,
  recorded override); a still-running run is retried on the next tick.
- `backend/requirements.txt` changes stop the publish before anything is served
  (`HOLD=requirements`): install by hand, then `--requirements-installed --sha
  <full-sha>` so the restart is allowed.
- Do not restart the collectors, `deck-gate` or `caddy` for a deploy.
- A dirty `/srv/0xdeck` checkout blocks the publish: resolve it, never `git reset`.
- `--release-hold` after a rollback does **not** revive the rolled-back commit
  (it is in `FAILED`): publish a new commit, or use `--force --sha` deliberately.

## Forbidden on this host

- `npm ci`, `npm install`, `npm run build`, `npm test`, `npm run test:*`,
  `npx playwright`, `pytest`, `uvicorn --reload`, any dev server, any browser.
  A check that needs one of these runs on the Mac or in GitHub Actions.
- Editing `/srv/0xdeck/dist` by hand, or publishing with a tool other than the
  deploy script (the backup and `LATEST` record must stay truthful).
- Creating preview routes, preview backends or per-PR artifact directories.
- Coder worktrees on the host (see [pi.md](pi.md)); read-only git inspection is
  fine.

## What is installed vs what runs

"Production only" is about execution, not inventory. The host still carries
`/srv/0xdeck/node_modules` (354 MB), `node`/`npm`/`npx` v22.23.4, ~85 review probe
files in `/srv/`, `/srv/0xdeck-preview-stage` (26 MB), `/srv/0xdeck-preview-archive`
(27 MB), `/srv/0xdeck-research` (119 MB) and the disabled
`0xdeck-preview-287-backend` unit. `dist` is prebuilt and `node_modules` is
gitignored, so `rm -rf /srv/0xdeck/node_modules` is safe; deleting it and the
probes is a deliberate host-cleanup change, not part of a deploy. The prohibition
above is documentary, which is why a repeat Playwright loop is possible — check
`ps -eo pid,args | grep -E 'playwright|vite'` first when the host is loaded.

## Legacy: the locked Caddy route helper

`scripts/preview-route.mjs` still exists and is the only supported way to remove
a **leftover** preview route: it takes `flock(2)` on `/var/lock/caddyfile.lock`,
re-reads the file inside the lock, validates, installs atomically, verifies the
reserved `410` handler is still last, then reloads Caddy, restoring its backup on
any failure. With previews retired there is no `add`/`repoint` workflow on this
host; `remove` exists only to finish a legacy retirement. Never hand-edit
`/etc/caddy/Caddyfile` for a route change.

## Issue #333 cleanup record (2026-12-07)

| Item | Before | After |
| --- | --- | --- |
| Processes | 134 | 124 |
| Used RAM | 3335 MB | 2445 MB |
| Load (1 min) | 2.29 | 0.59 |
| `0xdeck-preview-287-backend` | running, `:57347` | stopped + disabled |
| `/srv/0xdeck-previews` | 74 MB | moved to the #333 archive |
| Caddy `@pr285` / `@pr287`(+`_api`) | served | removed; reserved `410` kept |
| `/srv/0xdeck-wt{1,2,3}` | 3 × ~383 MB | removed (re-created by a #330 loop at 06:29, removed again 07:00 — see Issue #333) |
| Prod `index.html` sha256 | `a84d575d…` | `a84d575d…` |

The wt3 branch was already pushed before removal: `origin/fix/band-probe-interior`
= `4bca97d` (recorded on Issue #330). Caddyfile backups:
`/etc/caddy/Caddyfile.bak-route-remove-pr285-20261207T061240Z` and
`…-pr287-20261207T061240Z`; the pre-cleanup Caddyfile sha256 was `84220ea4…`.
Full command/evidence/rollback log: Issue #333.
