# Deploy and rollback — Mac development, production-only VPS

Issue #333 moved 0xDeck development to the Mac and reduced the VPS to a
production runtime. This page is the only deploy runbook.

## Who runs what

| Where | Runs | Never runs |
| --- | --- | --- |
| **Mac** (`/Users/0xanrelins/0xdeck`) | every agent task, `npm install`, `npm run dev`, `npm run build`, lint, unit tests, `test:e2e`, Playwright, perf benchmarks, the backend venv | — |
| **GitHub Actions** (`ubuntu-latest`) | `pr-checks.yml` (build, lint, tests, deploy-script tests) and `deploy-dist.yml` (the only frontend build that reaches production) | — |
| **VPS `hostinger-pargali`** (`/srv/0xdeck`) | `0xdeck-backend`, the three `pargali-*` collectors, `caddy`, `deck-gate`, and the artifact publish job | **no build, no `npm ci`, no test, no e2e, no Playwright, no dev server** |

The VPS is 2 vCPU / 7.8 GB with **no swap**, shared with the trading stack. A
Playwright run there once pushed the load average from ~0.6 to ~2.3. That is the
reason for the hard rule, not a preference.

## Production layout on the VPS

```text
/srv/0xdeck                     git checkout of main (backend code + scripts; never built)
/srv/0xdeck/dist                the served frontend build (caddy root, prod only)
/srv/0xdeck-prod-stage/<sha>/   the staged artifact of the commit actually deployed
/srv/0xdeck-prod-stage/LATEST   last successfully published commit
/srv/0xdeck-prod-stage/INDEX    sha256 of the index.html that was published
/srv/0xdeck-prod-stage/ASSETS   asset filenames of that build (not the dist listing)
/srv/0xdeck-prod-stage/REPO_SHA commit checked out in /srv/0xdeck
/srv/0xdeck-prod-stage/BACKEND_SHA commit the backend service was last started from
/srv/0xdeck-prod-stage/REQS_ACK commit whose `pip install` an operator acknowledged
/srv/0xdeck-prod-stage/HOLD     present => automatic publishing paused (reason inside)
/srv/0xdeck-prod-stage/FAILED   commit whose artifact failed served verification, or that an
                                operator deliberately rolled back from (never auto-retried)
/srv/0xdeck-prod-backup/<UTC>-<index-sha8>/
                                complete copy of a replaced build + meta.json + COMPLETE
```

The live `dist` holds at most **two builds'** assets (the current one and the
previous one), so it does not grow with every merge; the publish prunes anything
older, and `ASSETS` records the set of **one** build — the one that is live — never
the post-prune directory listing, which would grow on every publish. A rollback
republishes from a complete backup tree and restores that build's own `ASSETS`
record (each backup carries it as a sidecar); it deliberately leaves the rolled-back
build's files in place for browsers that still hold its document, so a rollback can
hold three builds until the next publish converges it back to two. Stage
directories (`prod-stage/<sha>/`) are pruned to the newest `OXDECK_KEEP_STAGES`
(default 3) after a publish or rollback, and `.partial-*` scratch backups older
than a day are removed before the keep-N cut, so an interrupted run cannot evict a
usable backup.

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
     (GitHub Actions)           writes .sha256 + release.json (with the commit),
                                uploads artifact `0xdeck-dist-<full-sha>`
  └─ 0xdeck-publish.timer       every 2 min on the VPS: runs the deploy script
     (systemd, fetch only)      └─ already deployed? stop, no network call
                                └─ fetch artifact → verify sha256 + release.json
                                → stage → back up dist (complete-marked)
                                → publish assets first, index.html last
                                → prune everything older than two builds
                                → verify the document AND the assets it references
                                → fast-forward /srv/0xdeck, restart the backend
                                  only if backend/ changed
```

## Artifact contract

- Name: `0xdeck-dist-<full 40-hex commit>`; retention 90 days; one artifact per commit.
- Contents: `0xdeck-dist.tar.gz` (the `dist/` tree at its root),
  `0xdeck-dist.tar.gz.sha256`, `release.json` (`sha`, `ref`, `runId`, `builtAt`).
- The deploy script refuses a commit with no successful `deploy-dist` run, an
  artifact whose checksum does not match, an artifact whose `release.json` names
  another commit, and a commit whose `pr-checks` run is missing or red.
  `--force` is the deliberate, recorded override.
- A `pr-checks` run that is still **running** is not a failure: an automatic run
  logs it and retries on the next tick.

## Automatic deploy (one-time setup, after this PR merges)

The VPS checkout is older than the merge until it is fast-forwarded, so the
script does not exist on the host yet. Bring it over first — **git only, no build**:

```bash
sudo git -C /srv/0xdeck fetch origin
sudo git -C /srv/0xdeck merge --ff-only origin/main
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --dry-run     # plan only
```

Then install the units and let the timer run:

```bash
sudo install -m 0644 /srv/0xdeck/scripts/deploy/0xdeck-publish.service /etc/systemd/system/
sudo install -m 0644 /srv/0xdeck/scripts/deploy/0xdeck-publish.timer   /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now 0xdeck-publish.timer
sudo systemctl list-timers 0xdeck-publish.timer
sudo gh auth status           # the timer runs as root and needs read access to Actions artifacts
sudo systemctl start 0xdeck-publish.service && sudo journalctl -u 0xdeck-publish -n 40
```

The timer is a **poller**, not a webhook: the VPS holds no inbound deploy
credential. It runs as root with `HOME=/root` because the root `gh`
authentication lives in `~/.config/gh/hosts.yml`.

### The first publish is attended, not automatic

Before the first publish on this host there is no `LATEST` state while
`/srv/0xdeck-prod-backup` still carries the legacy history, and the first publish
keeps only `OXDECK_KEEP_BACKUPS` (default 5) backups. That is a one-way mass
deletion on a path that has never executed here, so the script refuses to let a
2-minute tick do it: an automatic run with no known deployed commit and more than
`OXDECK_KEEP_BACKUPS` backup directories stops, writes `HOLD=cold-start:<sha>` and
names the command to run.

The count is taken from each directory's **on-disk shape** — a `dist/index.html`,
or an `index.html` at the directory root — not from the `COMPLETE` marker. The
pre-#333 history has no marker at all (measured on this host: 24 directories in two
layouts, 522 MB, zero `COMPLETE`), so a marker-only count reads zero and lets the
first tick delete them. The same stop applies after a rollback: rolling back to a
build no commit describes clears `LATEST`, so a rollback cannot be released into an
unattended mass prune either. Publish the first build by hand, with the journal open:

```bash
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --dry-run   # shows the cold-start count
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --sha <full-40-hex> --allow-first-publish
```

`--allow-first-publish` (or `OXDECK_ALLOW_FIRST_PUBLISH=1`) is the deliberate,
recorded acknowledgement; `--force` accepts the same deletion and warns about it.
It is only needed while the deployed commit is unknown; afterwards the timer
publishes normally. The `HOLD` written by the refusal makes the timer inert, so the
same stop is not repeated every two minutes.

## Manual deploy

```bash
# publish the current origin/main (fetch + verify + swap + verify served)
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh

# publish one exact commit
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --sha <full-40-hex>

# plan only: prints the plan, fetches nothing, stages nothing, changes nothing
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --dry-run
```

Other flags: `--no-repo-sync` (frontend only: no fast-forward, no backend
restart — the "is this commit on `origin/main`?" check still runs when the target
is a git checkout), `--from-tarball <path> --sha <full-sha>` (recovery from a local
tarball; the SHA is required so the bookkeeping cannot claim a build it does not
serve), `--force` (override the check/HOLD/failed-artifact/cold-start gates — never
the requirements restart guard), `--requirements-installed`, `--allow-first-publish`,
`--no-verify-served` (test use).
A whole-script `flock` on `/var/lock/0xdeck-publish.lock` serializes the timer and
manual runs; a second concurrent run exits with "another publish holds …".

The publish work on the host is seconds (a 2.8 MB artifact, a copy, a rename and a
few `curl` checks). **Merge-to-live** is longer and honest: measured `pr-checks`
frontend job on `ubuntu-latest` is ~85 s, plus the `deploy-dist` build (~90 s),
plus up to one timer period (2 min) — so **up to ~3.5 minutes**. The Issue's
"under two minutes" acceptance criterion is therefore **partially met**: the
host-side publish is seconds, end-to-end merge-to-live is not. If a tighter bound
matters, shorten `OnUnitActiveSec` in the timer; the already-deployed path costs
one `git fetch` and no download.

## Rollback — one step, and it holds

```bash
sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --rollback
```

That republishes the newest **complete, unconsumed** backup, re-verifies the
served bytes, marks the backup `CONSUMED`, sets `INDEX`/`ASSETS` to the restored
build, and writes `HOLD=rollback` **before it touches the served tree** so the
timer cannot undo the rollback — even if the verification below then fails.
`LATEST` follows the restored build only when the backup records the commit it
held. The first backup after this script lands records `previousSha: unknown` (the
pre-#333 tree was published by a predecessor), and then `LATEST` is **cleared**
rather than left naming the commit that was just rolled back from — the state must
describe what is served, not what was replaced.

- A rollback whose served verification fails keeps the **backup live** (the swap
  happened; the bytes could not be proven), keeps `HOLD`, and exits non-zero. It
  does **not** leave a swapped tree without a hold.
- A rollback is an operator statement that the build being replaced is bad, so it
  is recorded in `FAILED`. `--release-hold` therefore does **not** republish it
  when `origin/main` has not moved: the gate stops, sets `HOLD=failed-artifact`,
  and requires a new commit or a deliberate `--force --sha <that commit>`, which
  republishes it. The "already deployed" shortcut never answers for a commit in
  `FAILED`, which is what keeps that gate reachable after a rollback to a build
  with no known commit. A new commit publishes normally and clears `FAILED`.
- Repeating `--rollback` walks one step further back (each rollback consumes its
  backup), until no complete backup remains.
- Go forward to a specific build: `--sha <full-sha>` (or `--force --sha` if it is
  the commit in `FAILED`).
- **Rollback is frontend-only.** The checkout and the backend stay at the newer
  commit — roll the backend back with git + `systemctl restart 0xdeck-backend`
  if the incident needs that too.
- A `HOLD` is written **before** the swap (`publishing:<sha>`), so a crash, a
  kill or a full disk cannot leave a half-published tree with the timer free to
  retry. A publish whose served verification fails is reverted inside the same
  run: `FAILED` and `HOLD=verification` are recorded first, then the backup is
  restored and `LATEST`/`INDEX`/`ASSETS` follow it. If the restore itself fails
  (disk full, I/O error), the run exits with `HOLD=verification-restore-failed`
  and the exact `cp` command to repair by hand — it never leaves an unverified
  build live without a hold. Any failure in the swap→prune→verify window reverts
  the same way, not only a verification mismatch.
- **A `HOLD` also pauses the automatic repair path.** After an operator-visible
  failure (failed restart, unhealthy backend, requirements), look at
  `journalctl -u 0xdeck-publish`, fix the cause, then `--release-hold` so the next
  tick can converge the checkout/backend.
- Backend health is checked **after** the restart, not as part of the frontend
  verification: a backend outage never reverts a good artifact and never marks
  the artifact `FAILED`.

Backups are complete-marked (`.partial-*` scratch directories are never selected,
and one older than a day is removed before the keep-N cut) and the newest
`OXDECK_KEEP_BACKUPS` (default 5) are kept; each holds a full build, `meta.json`,
its own `ASSETS` sidecar and `COMPLETE`. The pre-#333 backups these replaced have
neither `COMPLETE` nor `meta.json` and come in two layouts (a `dist/` tree and a
flat `index.html` + `assets/` root): they are not selectable for `--rollback`, and
the cold-start guard counts them by shape so no unattended run can delete them.
Prune further deliberately with
`ls -1dt /srv/0xdeck-prod-backup/*/ | tail -n +6 | xargs -r rm -rf`.

## Backend code changes

`/srv/0xdeck` is still a git checkout of `main`. After publishing, the script
fast-forwards it and restarts `0xdeck-backend` when the diff touches `backend/`.
The diff is measured against `BACKEND_SHA`, the commit the service was **last
started from**, which is written only after a restart succeeds. `HEAD` is not a
substitute: the checkout can already be at the target while the service still runs
the old code (a held requirements publish, a failed restart), and measuring from
`HEAD` would then skip the restart that is owed. On the first run after installing
this script `BACKEND_SHA` is empty, so the script restarts once and records it.

- `backend/requirements.txt` changed → an ordinary run **stops before publishing**
  and sets `HOLD=requirements`. `--force` skips that early stop but **never** the
  restart guard: the frontend publishes, `HOLD=requirements` is recorded, and the
  backend keeps running its old commit (`BACKEND_SHA` unchanged) — the backend is
  never restarted onto a venv that lacks the new dependencies. Install it once
  (`backend/.venv/bin/pip install -r backend/requirements.txt`), then record the
  install for that commit:

  ```bash
  sudo /srv/0xdeck/scripts/deploy/fetch-and-publish.sh --requirements-installed --sha <full-sha>
  ```

  That writes `REQS_ACK` and clears **only** a `requirements:` hold — a
  `rollback:` or `verification:` hold stays in place and is reported instead, so
  an acknowledgement can never release the hold that keeps a rollback alive. The
  next run restarts the backend onto the new commit. The acknowledgement is invalidated only by a *further*
  change to `backend/requirements.txt`, so later merges do not re-block. The
  backend is never restarted onto a venv that lacks its dependencies.
- The checkout is dirty → the publish refuses to touch it. Resolve the checkout,
  never `git reset` it blindly.
- The collectors, `deck-gate` and `caddy` are not restarted by a deploy.

## Backend CPU limit

The backend may use at most one of the host's two cores, so load on the public
liquidation routes cannot starve the trading services. A deploy does not install
this; do it once:

```bash
sudo install -D -m 0644 /srv/0xdeck/scripts/deploy/0xdeck-backend-limits.conf \
  /etc/systemd/system/0xdeck-backend.service.d/limits.conf
sudo systemctl daemon-reload
systemctl show 0xdeck-backend -p CPUQuotaPerSecUSec   # 1s
```

To undo it, delete that file and run `daemon-reload` again.

## Verification checklist

```bash
curl -s http://127.0.0.1:46491/ | sha256sum            # equals dist/index.html
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:46491/assets/<asset from index.html>
curl -s http://127.0.0.1:57342/api/health
cat /srv/0xdeck-prod-stage/LATEST /srv/0xdeck-prod-stage/REPO_SHA
git -C /srv/0xdeck rev-parse --short HEAD              # equals REPO_SHA, not LATEST, after a rollback
systemctl is-active 0xdeck-backend caddy deck-gate pargali-collector \
  pargali-normalizer pargali-orderbook-collector
curl -s -o /dev/null -w '%{http_code}\n' https://deck.72-61-140-74.sslip.io/   # 303 to /login
```

**Known exposure, fixed in the docs, not in the bind.** caddy listens on
`*:46491` and UFW allows `46491/tcp` (v4 and v6), while the chain above describes
`127.0.0.1:46491`. On that ungated listener `/previews/*` answers `200` (SPA
fallback) instead of the gated `410`, because the reserved handler only exists in
the `deck.72-61-140-74.sslip.io` site block. Measured on 2026-12-07: a 10 s
external probe to `http://72.61.140.74:46491/` times out while
`https://deck.72-61-140-74.sslip.io/` answers `303`, and the `ufw-user-input`
counter for `tcp dport 46491` shows **0 packets** — so this is defence-in-depth
drift, not a live exposure. This PR corrects the runbook; it does **not** change
the bind or the firewall, because those are unrelated production infrastructure
touches that need their own authorization and a reload window. Doing it is:
`bind 127.0.0.1:46491` (or `bind ::1` too) in the Caddyfile site block, then
`systemctl reload caddy`, and `ufw delete allow 46491/tcp`; verify with
`ss -ltn | grep 46491` and a repeat external probe.

**Known installed state, not changed by this Issue.** "Production only" is a
statement about what *executes* on the host, not about everything installed on
it. Measured on 2026-12-07: `/srv/0xdeck/node_modules` is 354 MB, `node`/`npm`/
`npx` (v22.23.4) are installed, ~85 `.mjs`/`.png`/`.json`/`.log` review probes sit
in `/srv/`, and `/srv/0xdeck-preview-stage` (26 MB), `/srv/0xdeck-preview-archive`
(27 MB) and `/srv/0xdeck-research` (119 MB) remain. `dist` is prebuilt and both
`dist` and `node_modules` are gitignored, so `rm -rf /srv/0xdeck/node_modules` is
safe and is the recommended cleanup; it has not been done here because deleting
1.1 GB of unrelated host state is the same kind of unprompted infrastructure
touch as the port above. The prohibition on building on this host is
documentary: nothing structural prevents a repeated Playwright loop, which is why
`ps -eo pid,args | grep -E 'playwright|vite'` is the first check when the host is
loaded (see [the adapter](../.agents/runtimes/hostinger-pargali.md)).

`--sha <full-sha>` and a rollback leave `HEAD` and `BACKEND_SHA` at the newer
commit, so `git rev-parse HEAD` equals the deployed SHA only after a plain forward
publish.

The deploy itself verifies the served document **and every `/assets/` URL that
document references**, and logs the public gate status. `/api/health` is checked
too, but **advisory only**: it is reported and never reverts an artifact, because a
backend incident is not a bad frontend build. Backend health *after a restart* is a
separate, blocking check — see [Backend code changes](#backend-code-changes).

## Hard rules

1. **Never build, test or run a browser on the VPS.** No `npm ci`, `npm install`,
   `npm run build`, `npm test`, `npm run test:*`, `npx playwright`, `pytest`, no
   dev server. If a check is needed, it runs on the Mac or in GitHub Actions.
   A detached test loop left running here is the reason `wt3` had to be removed
   twice on 2026-12-07; check `ps -eo pid,args | grep -E 'playwright|vite'` before
   blaming the host for load.
2. **Never hand-edit `/srv/0xdeck/dist`.** The publish script owns it, so the
   backup, `LATEST` and `ASSETS` records stay truthful.
3. **Only the user merges.** The publish path never merges, never creates PRs and
   never bypasses the gate.
4. **No hosted previews.** `/previews/*` is reserved and answers `410`; do not
   re-add a per-PR route on this host.
5. A failed check is reported, not worked around: keep the backup, restore the
   last good build, and say what drifted.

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

The first "after" snapshot was taken at 06:14 UTC. It did not stay true, and the
reason is coordination rather than deploy configuration:

- `wt3` was re-created at **06:29** by a detached Playwright loop from the Issue
  #330 work; that loop was stopped and the worktree removed again at **07:00**
  (#330 kept two green full runs in the archive).
- A third occurrence appeared by **07:38**: `wt3` re-added at `4bca97d` and a
  Playwright loop running from a copied checkout at `/tmp/i330-run` with
  `/tmp/i330/run3.sh`, load average ~2.0. It was **left in place and escalated**
  instead of killed a third time: the other work is actively routing around the
  cleanup, and killing it again would only destroy another task's evidence.

**Consequence:** the "no heavy tooling on the VPS" and "load ~0" acceptance for
#333 holds for this repository's own work but is not enforceable against another
task that chooses to run its tests on the host. That needs the user's decision;
the issue is recorded there.

The full command/evidence/rollback record lives on Issue #333.
