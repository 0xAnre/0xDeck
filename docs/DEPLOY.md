# Deploy and rollback — Mac development, production-only VPS

Issue #333 moved 0xDeck development to the Mac and reduced the VPS to a
production runtime. This page is the only deploy runbook.

## Who runs what

| Where | Runs | Never runs |
| --- | --- | --- |
| **Mac** (`/Users/0xanrelins/0xdeck`) | every agent task, `npm install`, `npm run dev`, `npm run build`, lint, unit tests, `test:e2e`, Playwright, perf benchmarks, the backend venv | — |
| **GitHub Actions** (`ubuntu-latest`) | `pr-checks.yml` (build, lint, tests) and `deploy-dist.yml` (the only frontend build that reaches production) | — |
| **VPS `hostinger-pargali`** (`/srv/0xdeck`) | `0xdeck-backend`, the three `pargali-*` collectors, `caddy`, `deck-gate`, and the artifact publish job | **no build, no `npm ci`, no test, no e2e, no Playwright** |

The VPS has no `node_modules` install step and no browser. It is 2 vCPU / 7.8 GB
with no swap; a build there competes with the collectors and the trading stack.

## Production layout on the VPS

```text
/srv/0xdeck                      git checkout of main (backend code + scripts; never built)
/srv/0xdeck/dist                 the served frontend build (caddy root, prod only)
/srv/0xdeck-prod-stage/<sha>/    one immutable staged artifact per deployed commit
/srv/0xdeck-prod-stage/LATEST    the deployed commit ("rollback:<backup>" after a rollback)
/srv/0xdeck-prod-backup/<UTC>-<index-sha8>/
                                 full copy of the replaced build + meta.json (rollback source)
```

Routing is unchanged: `https://deck.72-61-140-74.sslip.io/` → `deck-gate`
(`:8791`) → `127.0.0.1:46491` → `root /srv/0xdeck/dist`, and `/api/*` on that
block proxies to `127.0.0.1:57342`.

There are **no hosted PR previews** (Issue #333). The `/previews/*` prefix stays
reserved behind the same gate and answers `410`; a preview is a local run on the
Mac (`npm run dev` on `:57341`).

## Pipeline

```text
merge to main
  └─ deploy-dist.yml            builds `dist/`, packages 0xdeck-dist.tar.gz,
     (GitHub Actions)           writes 0xdeck-dist.tar.gz.sha256 + release.json,
                                uploads artifact `0xdeck-dist-<full-sha>=`
  └─ 0xdeck-publish.timer       every 2 min on the VPS: runs the deploy script
     (systemd, fetch only)      └─ fetch artifact → verify checksum → stage
                                → back up dist → publish (assets first,
                                  index.html last, atomic)
                                → verify what is actually served
                                → fast-forward /srv/0xdeck, restart the backend
                                  only if backend/ changed
```

## Artifact contract

- Name: `0xdeck-dist-<full 40-hex commit>`; retention 90 days.
- Contents: `0xdeck-dist.tar.gz` (the `dist/` tree at its root),
  `0xdeck-dist.tar.gz.sha256`, `release.json` (`sha`, `ref`, `runId`, `builtAt`).
- The deploy script refuses an artifact whose checksum does not match and refuses
  a commit that has no successful `deploy-dist` run.
- It also refuses a commit whose `pr-checks` run is missing or not `success`, so
  production only publishes a commit that passed its checks. `--force` is the
  deliberate, recorded override.

## Automatic deploy (one-time setup)

Do this **after** this runbook and the script are on `main`:

```bash
install -m 0644 /srv/0xdeck/scripts/deploy/0xdeck-publish.service /etc/systemd/system/
install -m 0644 /srv/0xdeck/scripts/deploy/0xdeck-publish.timer   /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now 0xdeck-publish.timer
systemctl list-timers 0xdeck-publish.timer
```

The timer is a **poller**, not a webhook: the VPS holds no inbound deploy
credential. It needs the root `gh` authentication (`~/.config/gh/hosts.yml`)
for read access to Actions artifacts.

## Manual deploy

```bash
# publish the current origin/main (fetch + verify + swap + verify served)
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh

# publish one exact commit
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --sha <full-40-hex>

# plan only, change nothing
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --dry-run
```

Useful flags: `--no-repo-sync` (artifact only, no `git pull`, no backend
restart), `--from-tarball <path>` (deploy a local tarball, for recovery),
`--force` (skip the `pr-checks` gate), `--no-verify-served` (test only).

Deploy duration on the VPS is a few seconds (a 2.8 MB artifact copy plus the
served checks); it never includes a build.

## Rollback — one step

```bash
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --rollback
```

That restores the **most recent backup** of `/srv/0xdeck/dist` (the build that
was live before the last publish), re-verifies what is served, and writes
`rollback:<backup>` to `LATEST`. It prints both `index.html` hashes.

- Repeated rollbacks walk backwards through `/srv/0xdeck-prod-backup/` in
  timestamp order.
- To go forward again: `--sha <full-sha>` for a commit whose artifact still
  exists, or `--from-tarball <path>` from a stage directory.
- A publish whose served verification fails is **reverted automatically** inside
  the same run (the backup it just made is restored), so a broken artifact never
  stays live.

Backups are kept indefinitely and cost about 3 MB each; prune deliberately, e.g.
`ls -1dt /srv/0xdeck-prod-backup/*/ | tail -n +6 | xargs -r rm -rf`.

## Backend code changes

`/srv/0xdeck` is still a git checkout of `main`. After publishing, the script
fast-forwards it and restarts `0xdeck-backend` when the diff touches `backend/`.
Two cases need a human:

- `backend/requirements.txt` changed → run
  `backend/.venv/bin/pip install -r backend/requirements.txt` once (the script
  warns and does not install).
- The checkout is dirty → the publish refuses to touch it. Resolve the checkout,
  never `git reset` it blindly.

The collectors, `deck-gate` and `caddy` are not restarted by a deploy.

## Verification checklist

```bash
curl -s http://127.0.0.1:46491/ | sha256sum            # equals dist/index.html
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:46491/assets/<asset>
curl -s http://127.0.0.1:57342/api/health
git -C /srv/0xdeck rev-parse --short HEAD              # equals the deployed sha
cat /srv/0xdeck-prod-stage/LATEST
systemctl is-active 0xdeck-backend caddy deck-gate pargali-collector \
  pargali-normalizer pargali-orderbook-collector
curl -s -o /dev/null -w '%{http_code}\n' https://deck.72-61-140-74.sslip.io/   # 303 to /login
```

## Hard rules

1. **Never build, test or run a browser on the VPS.** No `npm ci`, `npm run
   build`, `npm test`, `npm run test:e2e`, Playwright. If a check is needed, it
   runs on the Mac or in GitHub Actions.
2. **Never hand-edit `/srv/0xdeck/dist`.** It is replaced by the publish script
   only, so the backup and `LATEST` stay truthful.
3. **Only the user merges.** The publish path never merges, never creates PRs and
   never bypasses the gate.
4. **No hosted previews.** `/previews/*` is reserved and answers `410`; do not
   re-add a per-PR route on this host.
5. A failed check is reported, not worked around: keep the backup, keep what is
   live, and say what drifted.

## History — Issue #333 cleanup (2026-12-07)

| Metric | Before | After |
| --- | --- | --- |
| VPS processes | 134 | 124 |
| Used RAM | 3335 MB | 2445 MB |
| Load (1 min) | 2.29 | 0.59 |
| Preview backend `:57347` | running | stopped + disabled |
| `/srv/0xdeck-previews` | 74 MB | moved to the #333 archive |
| Caddy `/previews/pr-285`, `/previews/pr-287` | served | removed (reserved `410` handler kept) |
| Worktrees `/srv/0xdeck-wt{1,2,3}` | 3 × ~383 MB | removed (wt3 pushed at `4bca97d`) |
| Prod `index.html` sha256 | `a84d575d…` | `a84d575d…` (unchanged) |

The full command/evidence/rollback record lives on Issue #333.
