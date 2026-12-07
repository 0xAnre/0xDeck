#!/usr/bin/env bash
# 0xDeck production publish — fetch the CI artifact and swap /srv/0xdeck/dist.
#
# Issue #333: the VPS is production-only. This script never runs npm, vite, tsc,
# eslint, pytest or a browser. It downloads the artifact built by
# `.github/workflows/deploy-dist.yml`, verifies its checksum, keeps a completion-
# checked backup of the live build, publishes the new one (hashed assets first,
# index.html last by atomic rename), verifies the assets the new index actually
# references, then fast-forwards the checkout and restarts the backend only when
# the code it was started from changed.
#
# State lives beside the staged artifacts, never in the served tree:
#   LATEST       commit this script published that is still live; ABSENT when a
#                rollback restored a build no commit describes (pre-#333 trees)
#   INDEX        sha256 of the index.html that was published
#   ASSETS       asset filenames of the last published build (not the dist listing)
#   REPO_SHA     commit currently checked out in $REPO
#   BACKEND_SHA  commit the 0xdeck-backend service was last started from
#   HOLD         present => automatic runs must not publish (rollback/failure/requirements)
#   FAILED       commit whose artifact failed served verification, or that an operator
#                deliberately rolled back from; never auto-retried
#
#   sudo ./scripts/deploy/fetch-and-publish.sh                  # publish current origin/main
#   sudo ./scripts/deploy/fetch-and-publish.sh --sha <full-sha> # publish one exact commit
#   sudo ./scripts/deploy/fetch-and-publish.sh --rollback       # restore the last complete backup
#   sudo ./scripts/deploy/fetch-and-publish.sh --release-hold   # let automatic runs publish again
#   ... --requirements-installed: record a manual `pip install` for that commit
#   ... --allow-first-publish: one attended first publish on a host with legacy backups
#   sudo ./scripts/deploy/fetch-and-publish.sh --dry-run        # print the plan, change nothing
#
# Runbook: docs/DEPLOY.md
set -euo pipefail

REPO=${OXDECK_REPO:-/srv/0xdeck}
DIST=${OXDECK_DIST:-$REPO/dist}
STAGE_ROOT=${OXDECK_STAGE_ROOT:-/srv/0xdeck-prod-stage}
BACKUP_ROOT=${OXDECK_BACKUP_ROOT:-/srv/0xdeck-prod-backup}
GITHUB_REPO=${OXDECK_GITHUB_REPO:-0xAnre/0xDeck}
DEPLOY_WORKFLOW=deploy-dist.yml
CHECKS_WORKFLOW=pr-checks.yml
ARTIFACT_PREFIX=0xdeck-dist-
CANONICAL_URL=${OXDECK_CANONICAL_URL:-http://127.0.0.1:46491}
PUBLIC_URL=${OXDECK_PUBLIC_URL:-https://deck.72-61-140-74.sslip.io}
API_HEALTH_URL=${OXDECK_API_HEALTH_URL:-http://127.0.0.1:57342/api/health}
LOCK_FILE=${OXDECK_LOCK_FILE:-/var/lock/0xdeck-publish.lock}
KEEP_BACKUPS=${OXDECK_KEEP_BACKUPS:-5}
KEEP_STAGES=${OXDECK_KEEP_STAGES:-3}

SHA=""
FROM_TARBALL=""
ROLLBACK=0
RELEASE_HOLD=0
REQS_INSTALLED=0
FIRST_PUBLISH_OK=${OXDECK_ALLOW_FIRST_PUBLISH:-0}
DRY_RUN=0
FORCE=0
SYNC_REPO=1
VERIFY_SERVED=1
TMP_DIR=""
BACKEND_RUNNING=""
REQS_CHANGED=0
RESTART_NEEDED=0
FIRST_BACKEND_START=0

log()  { printf '%s\n' "$*"; }
warn() { printf 'WARN: %s\n' "$*" >&2; }
die()  { printf 'ABORT: %s\n' "$*" >&2; exit 1; }

cleanup_tmp() { if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then rm -rf "$TMP_DIR"; fi; }
trap cleanup_tmp EXIT

usage() {
  cat <<'USAGE'
0xDeck production publish — fetch the CI artifact and swap /srv/0xdeck/dist.

It never runs npm, vite, tsc, eslint, pytest or a browser: it downloads the
artifact built by `.github/workflows/deploy-dist.yml`, verifies its checksum,
backs up the live build, publishes the new one (hashed assets first, index.html
last, atomically), verifies the assets the new index references, then
fast-forwards the checkout and restarts the backend only if the code it was
started from changed.

  sudo ./scripts/deploy/fetch-and-publish.sh                  # publish current origin/main
  sudo ./scripts/deploy/fetch-and-publish.sh --sha <full-sha> # publish one exact commit
  sudo ./scripts/deploy/fetch-and-publish.sh --rollback       # restore the last complete backup
  sudo ./scripts/deploy/fetch-and-publish.sh --release-hold   # clear HOLD for automatic runs
  sudo ./scripts/deploy/fetch-and-publish.sh --requirements-installed
                               # after a manual pip install for the target commit
  sudo ./scripts/deploy/fetch-and-publish.sh --dry-run        # print the plan, change nothing
  sudo ./scripts/deploy/fetch-and-publish.sh --allow-first-publish
                               # one supervised first publish on a host with legacy backups

--from-tarball <path> requires --sha (it publishes that exact commit's artifact and
never claims to be origin/main). --force overrides the pr-checks, HOLD, failed-artifact
and cold-start gates for a deliberate, recorded manual publish, and thereby accepts
the first-publish deletion the cold-start gate would otherwise refuse. It never
overrides the requirements restart guard: the frontend still publishes, HOLD is set
and the backend is NOT restarted onto a venv that lacks its dependencies. --no-repo-sync
publishes the frontend only (no git fast-forward, no backend restart); the ancestry
check still runs when the target is a git checkout. --no-verify-served skips only
the served byte check (test use).
Runbook: docs/DEPLOY.md
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --sha)             SHA="${2:?--sha needs a commit}"; shift 2 ;;
    --from-tarball)    FROM_TARBALL="${2:?--from-tarball needs a path}"; shift 2 ;;
    --rollback)        ROLLBACK=1; shift ;;
    --release-hold)    RELEASE_HOLD=1; shift ;;
    --requirements-installed) REQS_INSTALLED=1; shift ;;
    --allow-first-publish) FIRST_PUBLISH_OK=1; shift ;;
    --dry-run)         DRY_RUN=1; shift ;;
    --force)           FORCE=1; shift ;;
    --no-repo-sync)    SYNC_REPO=0; shift ;;
    --no-verify-served) VERIFY_SERVED=0; shift ;;
    -h|--help)         usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

# An automatic run is the timer: no commit, no tarball and no explicit override.
# An operator who names a commit or asks to be attended is not the timer.
AUTO=1
if [ -n "$SHA" ] || [ -n "$FROM_TARBALL" ] || [ "$ROLLBACK" = "1" ] || [ "$FORCE" = "1" ] \
   || [ "$FIRST_PUBLISH_OK" = "1" ]; then
  AUTO=0
fi

if [ -n "$FROM_TARBALL" ] && [ -z "$SHA" ]; then
  die "--from-tarball needs --sha: a local tarball must name the commit it contains, or the bookkeeping would claim a build it does not serve"
fi

# ------------------------------------------------------------------- locking --
take_lock() {
  command -v flock >/dev/null || die "flock(1) is required to serialize publishes"
  mkdir -p "$(dirname "$LOCK_FILE")"
  exec 8>"$LOCK_FILE"
  flock -w "${OXDECK_LOCK_WAIT:-120}" -x 8 \
    || die "another publish holds $LOCK_FILE (waited ${OXDECK_LOCK_WAIT:-120}s)"
}

# ------------------------------------------------------------------- helpers --
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
file_size()   { wc -c < "$1" | tr -d ' '; }
index_sha()   { sha256_of "$1/index.html"; }
state_get()   { cat "$STAGE_ROOT/$1" 2>/dev/null || true; }
state_set()   { printf '%s\n' "$2" > "$STAGE_ROOT/$1"; }
state_clear() { rm -f "$STAGE_ROOT/$1"; }
asset_list()  { ( cd "$1" && ls -A ); }

# Count the backups the prune below would consider, by their real on-disk shape.
# The cold-start guard must know how much history a first publish would delete in
# one unattended step, and it must NOT key on the COMPLETE marker: the host's
# pre-#333 history has no marker at all (25 directories, 522MB, zero COMPLETE), so
# a marker-only count read zero there and let the first timer tick delete ~20 of
# them. Both layouts count, because both are what the host actually has: the
# current one keeps the tree under dist/, the pre-#333 one puts index.html and
# assets/ at the directory root. `.partial-*` is an in-progress scratch tree and is
# excluded exactly as the prune excludes it.
backup_dirs() {
  local d n=0
  for d in "$BACKUP_ROOT"/*/; do
    [ -d "$d" ] || continue
    case "$d" in *"/.partial-"*) continue ;; esac
    if [ -f "$d/COMPLETE" ] || [ -f "$d/dist/index.html" ] || [ -f "$d/index.html" ]; then
      n=$((n + 1))
    fi
  done
  printf '%s\n' "$n"
}

# A requirements change blocks the publish until an operator installs it. The
# acknowledgement is per commit and is invalidated only by a *further* change to
# backend/requirements.txt, so later merges do not re-block on the same install.
requirements_blocked() {
  local sha="$1" ack
  [ "$REQS_CHANGED" = "1" ] || return 1
  ack="$(state_get REQS_ACK)"
  if [ -n "$ack" ] && git -C "$REPO" cat-file -e "$ack^{commit}" 2>/dev/null; then
    if [ -z "$(git -C "$REPO" diff --name-only "$ack" "$sha" -- backend/requirements.txt)" ]; then
      return 1
    fi
  fi
  return 0
}

# Publish a complete build tree. Hashed assets land first so a browser holding
# the new index.html never asks for a file that is not there yet; index.html is
# replaced last through a rename on the same filesystem.
publish_tree() {
  local src="$1" entry
  [ -f "$src/index.html" ] || die "$src has no index.html"
  [ -d "$src/assets" ]     || die "$src has no assets/"
  while IFS= read -r entry; do
    if [ "$entry" = "index.html" ]; then continue; fi
    cp -a "$src/$entry" "$DIST/"
  done < <( cd "$src" && ls -A )
  cp -f "$src/index.html" "$DIST/.index.html.incoming"
  mv -f "$DIST/.index.html.incoming" "$DIST/index.html"
}

# Keep the new build's assets plus the previous published build's own set, so the
# live tree is two builds and never grows with each merge. ASSETS records the set
# of the build that is live NOW — writing the keep-set back would make it grow
# forever, which is the bug this replaced.
prune_assets() {
  local new_assets="$1" keep f removed=0
  [ -d "$DIST/assets" ] || return 0
  [ -n "$new_assets" ] || return 0
  keep="$(mktemp)"
  asset_list "$new_assets" >> "$keep"
  if [ -f "$STAGE_ROOT/ASSETS" ]; then cat "$STAGE_ROOT/ASSETS" >> "$keep"; fi
  sort -u -o "$keep" "$keep"
  while IFS= read -r f; do
    if ! grep -Fxq -- "$f" "$keep"; then
      rm -rf -- "$DIST/assets/$f"
      removed=$((removed + 1))
    fi
  done < <( asset_list "$DIST/assets" )
  rm -f "$keep"
  asset_list "$new_assets" > "$STAGE_ROOT/ASSETS"
  log "assets: new $(asset_list "$new_assets" | wc -l | tr -d ' '), removed $removed stale file(s)"
}

# Verify the frontend bytes the canonical site serves for the CURRENT index.html:
# the document plus every /assets/ URL that document references. Backend health is
# deliberately NOT part of this decision — a backend incident must never revert a
# good artifact.
verify_frontend() {
  local want_index got_index refs ref want got checked=0 TMP_ASSET
  want_index="$(index_sha "$DIST")"
  if [ "$VERIFY_SERVED" = "0" ]; then
    warn "served verification disabled (--no-verify-served)"
    return 0
  fi
  got_index="$(curl -fsS --max-time 10 "$CANONICAL_URL/" | sha256sum | cut -d' ' -f1)" \
    || die "canonical site $CANONICAL_URL/ is not reachable"
  [ "$got_index" = "$want_index" ] \
    || die "served index.html ($got_index) does not match the published file ($want_index)"

  refs="$(grep -oE '/assets/[A-Za-z0-9._@-]+' "$DIST/index.html" | sort -u)"
  [ -n "$refs" ] || die "the new index.html references no /assets/ file"
  for ref in $refs; do
    [ -f "$DIST$ref" ] || die "index.html references $ref but the published build has no such file"
    want="$(sha256_of "$DIST${ref}")"
    TMP_ASSET="$(mktemp)"
    curl -fsS --max-time 10 "$CANONICAL_URL$ref" -o "$TMP_ASSET" \
      || die "canonical site did not serve $ref"
    got="$(sha256_of "$TMP_ASSET")"
    rm -f "$TMP_ASSET"
    [ "$got" = "$want" ] || die "served $ref does not match the published file"
    checked=$((checked + 1))
  done
  log "verified served: index.html $got_index, $checked referenced asset(s)"
}

# Advisory only: the backend has its own restart+health path below.
check_api_health() {
  if curl -fsS --max-time 5 "$API_HEALTH_URL" >/dev/null 2>&1; then
    log "api health: ok"
  else
    warn "api health $API_HEALTH_URL is failing — NOT a reason to revert the frontend; see journalctl -u 0xdeck-backend"
  fi
  local public_code
  if public_code="$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$PUBLIC_URL/" 2>/dev/null)"; then
    case "$public_code" in
      200|303|302|401) log "public gate: $PUBLIC_URL/ → $public_code" ;;
      *) warn "public gate returned $public_code — check deck-gate and caddy; the artifact itself is fine" ;;
    esac
  else
    warn "public gate $PUBLIC_URL/ is unreachable from the host"
  fi
}

# ------------------------------------------------------------------ repo side --
preflight_repo() {
  if [ "$SYNC_REPO" = "0" ]; then
    warn "repo sync disabled (--no-repo-sync): the checkout and backend stay as they are"
    return 0
  fi
  [ -d "$REPO/.git" ] || die "$REPO is not a git checkout (use --sha --no-repo-sync for an artifact-only publish)"
  [ -z "$(git -C "$REPO" status --porcelain)" ] \
    || die "$REPO has uncommitted changes — resolve the checkout, the publish refuses to touch a dirty tree"
  if [ "$DRY_RUN" = "1" ]; then
    warn "dry-run: not fetching; origin/main is whatever this checkout last saw"
    return 0
  fi
  git -C "$REPO" fetch --prune origin || die "git fetch in $REPO failed"
}

# Refuse a target the checkout cannot fast-forward to BEFORE anything is served.
# Also fixes what the backend is running: `BACKEND_SHA` is the commit the service
# was last started from, which is what a restart decision must compare against —
# `HEAD` alone cannot tell a skipped restart from a finished one.
preflight_target() {
  local sha="$1" diff_backend
  [ "$SYNC_REPO" = "1" ] || [ "$FORCE" = "1" ] || [ -n "$SHA" ] \
    || die "resolving origin/main needs repo sync; pass --sha with --no-repo-sync"
  if [ ! -d "$REPO/.git" ]; then
    [ "$FORCE" = "1" ] || die "$REPO is not a git checkout: the ancestry check needs it (or pass --force)"
    return 0
  fi
  git -C "$REPO" cat-file -e "$sha^{commit}" 2>/dev/null || die "unknown commit $sha in $REPO"
  git -C "$REPO" merge-base --is-ancestor "$sha" origin/main \
    || die "$sha is not on origin/main — refusing to deploy an unmerged commit"
  git -C "$REPO" merge-base --is-ancestor HEAD "$sha" \
    || die "$REPO has commits not contained in $sha — refusing to publish over a diverged checkout"

  BACKEND_RUNNING="$(state_get BACKEND_SHA)"
  if [ -z "$BACKEND_RUNNING" ]; then
    BACKEND_RUNNING="$(git -C "$REPO" rev-parse HEAD)"
    FIRST_BACKEND_START=1
  fi
  diff_backend="$(git -C "$REPO" diff --name-only "$BACKEND_RUNNING" "$sha" -- backend/)"
  REQS_CHANGED=0
  if printf '%s\n' "$diff_backend" | grep -qx 'backend/requirements.txt'; then REQS_CHANGED=1; fi
  RESTART_NEEDED=0
  if [ "$BACKEND_RUNNING" != "$sha" ] && [ -n "$diff_backend" ]; then RESTART_NEEDED=1; fi
  # First run after installing this script: the service's start commit is unknown,
  # so one restart makes "the backend runs this commit" true instead of assumed.
  if [ "$FIRST_BACKEND_START" = "1" ]; then RESTART_NEEDED=1; fi
  return 0
}

# Fast-forward the checkout and bring the backend onto the published commit.
# A restart that is owed is always performed and always recorded — never inferred
# from the absence of a failure.
sync_repo() {
  local sha="$1" i
  if [ "$SYNC_REPO" = "0" ]; then
    return 0
  fi
  if [ "$(git -C "$REPO" rev-parse HEAD)" = "$sha" ]; then
    log "repo already at $sha"
  else
    if [ "$RESTART_NEEDED" = "1" ]; then log "backend code changed — restart will follow"; fi
    log "fast-forwarding $REPO to $sha (git only, no build step)"
    git -C "$REPO" merge --ff-only "$sha" \
      || { state_set HOLD "sync-fast-forward-failed:$sha"; die "fast-forward to $sha failed — frontend is live, backend not moved; HOLD set"; }
    [ "$(git -C "$REPO" rev-parse HEAD)" = "$sha" ] \
      || die "checkout is not at $sha after the fast-forward"
  fi
  state_set REPO_SHA "$sha"

  if [ "$RESTART_NEEDED" != "1" ]; then
    if [ "$BACKEND_RUNNING" != "$sha" ]; then
      log "no backend change between ${BACKEND_RUNNING:0:8} and ${sha:0:8} — service already runs this code"
    fi
    state_set BACKEND_SHA "$sha"
    return 0
  fi

  # Deliberately NOT bypassable by --force: restarting the service onto a venv that
  # lacks the new dependencies takes the backend down, and "publish this commit" is
  # not consent for that. A forced publish still ships the frontend and still records
  # HOLD=requirements, so the next tick cannot restart it either.
  if requirements_blocked "$sha"; then
    state_set HOLD "requirements:$sha"
    warn "backend/requirements.txt changed: install it by hand, then run --requirements-installed. Backend NOT restarted; BACKEND_SHA stays ${BACKEND_RUNNING:0:8}."
    return 1
  fi

  log "restarting 0xdeck-backend (started from ${BACKEND_RUNNING:0:8}, target ${sha:0:8})"
  if ! systemctl restart 0xdeck-backend; then
    state_set HOLD "restart-failed:$sha"
    die "systemctl restart 0xdeck-backend failed — frontend is live, backend unchanged; HOLD set"
  fi
  for i in $(seq 1 30); do
    curl -fsS --max-time 2 "$API_HEALTH_URL" >/dev/null 2>&1 && break
    sleep 1
  done
  if ! curl -fsS --max-time 3 "$API_HEALTH_URL" >/dev/null; then
    state_set HOLD "backend-unhealthy:$sha"
    die "backend did not become healthy after restart — journalctl -u 0xdeck-backend; HOLD set"
  fi
  state_set BACKEND_SHA "$sha"
  log "backend healthy, started from $sha"
}

# ------------------------------------------------------------------ GH / artifact --
find_run() {
  local sha="$1" run
  run="$(gh run list --repo "$GITHUB_REPO" --workflow "$DEPLOY_WORKFLOW" --commit "$sha" \
          --limit 20 --json databaseId,headSha,conclusion \
          --jq "[.[] | select(.headSha==\"$sha\" and .conclusion==\"success\")][0].databaseId" \
          2>/dev/null || true)"
  if [ -z "$run" ] || [ "$run" = "null" ]; then return 1; fi
  printf '%s\n' "$run"
}

# pending  -> a build exists but is still running: retry on the next tick
# success  -> publishable
# failing|missing -> stop
check_pr_checks() {
  local sha="$1" state
  state="$(gh run list --repo "$GITHUB_REPO" --workflow "$CHECKS_WORKFLOW" --commit "$sha" \
            --limit 1 --json status,conclusion \
            --jq 'if length==0 then "missing" else (.[0] | if .status!="completed" then "pending" elif .conclusion=="success" then "success" else "failing" end) end' \
            2>/dev/null || echo "unknown")"
  case "$state" in
    success) log "pr-checks for ${sha:0:8}: success"; return 0 ;;
    pending)
      if [ "$AUTO" = "1" ]; then log "pr-checks for ${sha:0:8}: still running — retrying on the next tick"; exit 0; fi
      die "pr-checks for ${sha:0:8} are still running; wait for them before a manual publish" ;;
    *)
      if [ "$FORCE" = "1" ]; then
        warn "pr-checks for ${sha:0:8}: $state — continuing because of --force"
        return 0
      fi
      die "pr-checks for ${sha:0:8}: $state. Only a verified commit is published; inspect the run or pass --force for a deliberate override." ;;
  esac
}

fetch_artifact() {
  local sha="$1" run declared
  run="$(find_run "$sha")" || die "no successful '$DEPLOY_WORKFLOW' run for $sha.
  The build runs on GitHub Actions, never on this host: gh run list --repo $GITHUB_REPO --workflow $DEPLOY_WORKFLOW"
  TMP_DIR="$(mktemp -d)"
  log "downloading artifact ${ARTIFACT_PREFIX}${sha} from run $run"
  gh run download "$run" --repo "$GITHUB_REPO" --name "${ARTIFACT_PREFIX}${sha}" --dir "$TMP_DIR" \
    || die "artifact download failed for run $run"
  [ -f "$TMP_DIR/0xdeck-dist.tar.gz" ] || die "downloaded artifact has no 0xdeck-dist.tar.gz"
  [ -f "$TMP_DIR/0xdeck-dist.tar.gz.sha256" ] || die "downloaded artifact has no checksum file"

  local want got
  want="$(grep -oE '^[0-9a-f]{64}' "$TMP_DIR/0xdeck-dist.tar.gz.sha256" | head -1)"
  got="$(sha256_of "$TMP_DIR/0xdeck-dist.tar.gz")"
  [ -n "$want" ] || die "checksum file is empty or malformed"
  [ "$want" = "$got" ] || die "artifact checksum mismatch: expected $want, got $got"
  log "artifact checksum ok: $got"

  if [ -f "$TMP_DIR/release.json" ]; then
    declared="$(sed -n 's/.*"sha": *"\([0-9a-f]\{40\}\)".*/\1/p' "$TMP_DIR/release.json" | head -1)"
    [ "$declared" = "$sha" ] || die "release.json names '$declared', not $sha — refusing a mislabelled artifact"
  fi
  TARBALL="$TMP_DIR/0xdeck-dist.tar.gz"
}

stage_artifact() {
  local sha="$1" stage="$STAGE_ROOT/$sha" bytes free_kb need
  bytes="$(file_size "$TARBALL")"
  free_kb="$(df -Pk "$DIST" | awk 'NR==2{print $4}')"
  need=$(( bytes / 1024 * 2 + $(du -sk "$DIST" | cut -f1) * 2 + 10240 ))
  [ "$free_kb" -gt "$need" ] \
    || die "not enough free space: ${free_kb}KB free, need ~${need}KB (artifact + a full backup copy of dist)"
  if [ -d "$stage" ]; then rm -rf "$stage"; fi
  mkdir -p "$stage/dist"
  tar -xzf "$TARBALL" -C "$stage/dist"
  [ -f "$stage/dist/index.html" ] || die "artifact has no index.html"
  [ -d "$stage/dist/assets" ]    || die "artifact has no assets/"
  STAGE_DIR="$stage/dist"
  log "staged: $STAGE_DIR"
}

# Keep a few stage directories for provenance; an unbounded stage tree is the same
# leak as an unbounded dist. Legacy stage names (a predecessor tool left 7-char
# prefixes) are pruned by the same mtime ordering.
prune_stages() {
  local keep="$1" old
  for old in $(ls -1dt "$STAGE_ROOT"/*/ 2>/dev/null | tail -n +$((KEEP_STAGES + 1))); do
    old="${old%/}"
    if [ "$old" = "$keep" ]; then continue; fi
    log "pruning old stage: $old"
    rm -rf "$old"
  done
}

# An interrupted run leaves a `.partial-*` scratch tree behind. It is never selected
# for a rollback, but it does occupy a slot in the mtime ordering below, so it is
# aged out instead of evicting a usable backup forever.
prune_partial_backups() {
  find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -name '.partial-*' -mtime +1 \
    -exec rm -rf {} + 2>/dev/null || true
}

# A backup is written to a scratch directory and renamed only when complete, so
# a rollback can never select a half-copied tree.
backup_live() {
  local prev_index stamp backup scratch prev_sha
  [ -f "$DIST/index.html" ] || die "$DIST/index.html is missing — refusing to publish over an unexpected state"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  prev_index="$(index_sha "$DIST" | cut -c1-8)"
  prev_sha="$(state_get LATEST)"
  backup="$BACKUP_ROOT/$stamp-$prev_index"
  scratch="$BACKUP_ROOT/.partial-$stamp-$prev_index.$$"
  mkdir -p "$scratch/dist"
  cp -a "$DIST/." "$scratch/dist/"
  # The live build's OWN asset set, not the tree's two-build listing: after a
  # rollback this is what tells the next publish which files may go (the two-build
  # rule is about the build being replaced, and a rollback replaces the live build).
  if [ -f "$STAGE_ROOT/ASSETS" ]; then cp "$STAGE_ROOT/ASSETS" "$scratch/ASSETS"; fi
  printf '{"backup":"%s","at":"%s","previousSha":"%s","previousIndexSha256":"%s","reason":"publish"}\n' \
    "$backup" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${prev_sha:-unknown}" "$(index_sha "$DIST")" \
    > "$scratch/meta.json"
  : > "$scratch/COMPLETE"
  mv "$scratch" "$backup"
  BACKUP_DIR="$backup"
  log "backup: $backup ($(du -sh "$backup" | cut -f1))"

  local old
  prune_partial_backups
  # Partial scratch trees are filtered out BEFORE the keep-N cut so a stale one can
  # never evict a usable backup.
  for old in $(ls -1dt "$BACKUP_ROOT"/*/ 2>/dev/null | grep -v '/\.partial-' | tail -n +$((KEEP_BACKUPS + 1)) || true); do
    old="${old%/}"
    if [ "$old" = "$BACKUP_DIR" ]; then continue; fi
    log "pruning old backup: $old"
    rm -rf "$old"
  done
}

# ------------------------------------------------------------------- rollback --
do_rollback() {
  local backup="" candidate prev_sha prev_latest
  for candidate in $(ls -1dt "$BACKUP_ROOT"/*/ 2>/dev/null); do
    candidate="${candidate%/}"
    case "$candidate" in *"/.partial-"*) continue ;; esac
    [ -f "$candidate/COMPLETE" ] || { warn "skipping incomplete backup $candidate"; continue; }
    if [ -f "$candidate/CONSUMED" ]; then continue; fi
    [ -d "$candidate/dist" ] || continue
    backup="$candidate"; break
  done
  [ -n "$backup" ] || die "no complete, unconsumed backup under $BACKUP_ROOT — nothing to roll back to"

  prev_sha="$(sed -n 's/.*"previousSha": *"\([0-9a-f]\{7,40\}\)".*/\1/p' "$backup/meta.json" | head -1)"
  prev_latest="$(state_get LATEST)"
  log "rollback source: $backup (serves ${prev_sha:-unknown})"
  log "  restoring over: $(index_sha "$DIST") (index.html)"

  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: would republish $backup/dist, set HOLD=rollback and mark ${prev_latest:-none} FAILED"
    return 0
  fi

  # HOLD comes FIRST: every step below can fail, and a swapped tree without a HOLD
  # is exactly how a rollback gets undone by the timer two minutes later.
  state_set HOLD "rollback:$(basename "$backup")"

  # From here the served tree is the backup, so the bookkeeping that describes it is
  # written even when the verification below fails. A rollback is an operator
  # statement that the previous build is bad: it is recorded in FAILED so that
  # --release-hold cannot silently republish the build that was just rolled back.
  publish_tree "$backup/dist"
  # Prefer the backup's recorded own set; a backup written before that existed falls
  # back to its tree listing (two builds, which the next publish converges to one).
  if [ -f "$backup/ASSETS" ]; then
    cp "$backup/ASSETS" "$STAGE_ROOT/ASSETS"
  else
    asset_list "$backup/dist/assets" > "$STAGE_ROOT/ASSETS"
  fi
  # LATEST must describe the tree that is live NOW, never the one we came from. The
  # first backup after this script lands records `previousSha: unknown` (the pre-#333
  # build was published by a predecessor), so a rollback to it has no commit to
  # claim: clearing LATEST is the truthful record. Keeping the rolled-back-from commit
  # there made the state claim a build that is not served, and — because LATEST and
  # INDEX then matched that commit — made `--release-hold` and `--force --sha` answer
  # "already deployed" before the FAILED gate could be reached.
  if [ -n "$prev_sha" ]; then state_set LATEST "$prev_sha"; else state_clear LATEST; fi
  state_set INDEX "$(index_sha "$DIST")"
  : > "$backup/CONSUMED"
  if [ -n "$prev_latest" ] && [ "$prev_latest" != "${prev_sha:-}" ]; then
    state_set FAILED "$prev_latest"
  fi

  if ! ( verify_frontend ); then
    state_set HOLD "rollback-unverified:$(basename "$backup")"
    die "rolled back to $backup, but the served bytes could not be verified. The backup tree is LIVE, HOLD is set so the timer cannot undo it, ${prev_latest:0:8} is in FAILED so it will not auto-republish, and the backup is consumed. Fix the canonical site, then rerun --rollback to step one backup further back."
  fi
  check_api_health
  prune_stages ""
  log "ROLLED BACK to $backup"
  log "  automatic publishes are held (HOLD=rollback) so the timer cannot undo this."
  if [ -n "$prev_sha" ]; then
    log "  live tree is ${prev_sha:0:8} (the commit the backup recorded)"
  else
    log "  live tree is the pre-#333 build; the backup records no commit, so LATEST is cleared instead of naming a build that is not served"
  fi
  if [ -n "$prev_latest" ]; then
    log "  ${prev_latest:0:8} is marked FAILED: --release-hold will NOT republish it. Use a new commit, or --force --sha ${prev_latest:0:8} deliberately."
  fi
  log "  frontend only: the checkout and backend stay at $(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo '?') ($(state_get BACKEND_SHA | cut -c1-8))."
  log "  next step back:      $0 --rollback   (walks to the next older complete backup)"
  log "  resume automatic:    $0 --release-hold"
  log "  forward again:       $0 --sha <full-sha>"
}

# --------------------------------------------------------------------- deploy --
do_deploy() {
  local sha prev legacy_backups
  sha="$SHA"

  # dry-run changes nothing: no fetch, no mkdir, no state, no network.
  if [ "$DRY_RUN" = "1" ]; then
    if [ -z "$sha" ] && [ -d "$REPO/.git" ]; then
      sha="$(git -C "$REPO" rev-parse origin/main)"
      warn "dry-run: not fetching; using the last known origin/main ($sha)"
    fi
    log "target: ${sha:-unknown} (currently deployed: $(state_get LATEST || true))"
    log "dry-run: would publish ${sha:-origin/main} (back up $DIST, fetch ${FROM_TARBALL:-artifact ${ARTIFACT_PREFIX}${sha}}, verify served); nothing fetched, staged or changed"
    if [ -f "$STAGE_ROOT/HOLD" ]; then log "dry-run: automatic publishing is currently held ($(state_get HOLD))"; fi
    if [ -z "$(state_get LATEST)" ] && [ -d "$BACKUP_ROOT" ]; then
      legacy_backups="$(backup_dirs)"
      log "dry-run: cold start — $legacy_backups backup director(ies) exist and the first publish keeps $KEEP_BACKUPS; it needs --allow-first-publish by hand (--force accepts it too)"
    fi
    return 0
  fi

  mkdir -p "$STAGE_ROOT" "$BACKUP_ROOT"
  preflight_repo
  if [ -z "$sha" ]; then sha="$(git -C "$REPO" rev-parse origin/main)"; fi
  printf '%s' "$sha" | grep -Eq '^[0-9a-f]{40}$' || die "not a full 40-hex commit: $sha"
  preflight_target "$sha"
  prev="$(state_get LATEST)"

  if [ -f "$STAGE_ROOT/HOLD" ]; then
    if [ "$AUTO" = "1" ] && [ "$FORCE" != "1" ]; then
      log "held: $(state_get HOLD) — automatic publishing is paused; inspect, then --release-hold"
      return 0
    fi
    log "HOLD present ($(state_get HOLD)); this manual run overrides it"
  fi

  # No-op and repair path: costs no network and no disk when nothing is owed.
  # A commit recorded in FAILED is never a no-op, even when the served index is the
  # one its backup restored: after a rollback LATEST can still name it (a state left
  # by an older build of this script), and returning here would skip the FAILED gate
  # below, so neither --release-hold nor --force --sha could reach the deployment.
  if [ "$(state_get LATEST)" = "$sha" ] && [ "$(state_get FAILED)" != "$sha" ] \
     && [ -f "$DIST/index.html" ] && [ "$(index_sha "$DIST")" = "$(state_get INDEX)" ]; then
    log "already deployed: $sha"
    if [ "$SYNC_REPO" = "1" ] && { [ "$(state_get REPO_SHA)" != "$sha" ] || [ "$RESTART_NEEDED" = "1" ]; }; then
      log "repair: checkout at $(state_get REPO_SHA), backend started from ${BACKEND_RUNNING:0:8} — converging to $sha"
      if ! sync_repo "$sha"; then
        warn "repair could not converge the backend — see HOLD"
        exit 1
      fi
    fi
    return 0
  fi

  if [ -f "$STAGE_ROOT/FAILED" ] && [ "$(state_get FAILED)" = "$sha" ] && [ "$FORCE" != "1" ]; then
    # Hold as well as refuse: a condition that will not self-heal must stop the timer
    # instead of firing a failed unit every two minutes.
    state_set HOLD "failed-artifact:$sha"
    die "artifact $sha already failed served verification once or was deliberately rolled back (FAILED). Fix the cause and publish a new commit, or pass --force deliberately."
  fi

  # Cold start: no commit describes what is deployed here (a fresh host, or a host
  # where a rollback restored the pre-#333 build) and the backup root still carries
  # that legacy history. The first publish keeps only OXDECK_KEEP_BACKUPS backups, so
  # the mass deletion needs a human, not a 2-minute timer tick.
  if [ "$FIRST_PUBLISH_OK" != "1" ] && [ -z "$prev" ] && [ -d "$BACKUP_ROOT" ]; then
    legacy_backups="$(backup_dirs)"
    if [ "$legacy_backups" -gt "$KEEP_BACKUPS" ]; then
      if [ "$FORCE" = "1" ]; then
        warn "cold start: $legacy_backups backup director(ies) in $BACKUP_ROOT and the first publish keeps $KEEP_BACKUPS — continuing because of --force; the others will be deleted"
      else
        state_set HOLD "cold-start:$sha"
        die "cold start: no known deployed commit and $legacy_backups backup director(ies) in $BACKUP_ROOT (counted by their on-disk shape, not by a COMPLETE marker — the pre-#333 history has none); the first publish keeps only $KEEP_BACKUPS and deletes the rest. Inspect them, then run once by hand: $0 --sha $sha --allow-first-publish. Nothing was published and the timer is now held."
      fi
    fi
  fi

  # An early stop, so an ordinary run does not back up and publish before refusing.
  # --force skips THIS stop only: the restart guard in sync_repo() is absolute, so a
  # forced publish ships the frontend, holds the backend and records HOLD.
  if requirements_blocked "$sha" && [ "$FORCE" != "1" ]; then
    state_set HOLD "requirements:$sha"
    die "backend/requirements.txt changed between the running backend (${BACKEND_RUNNING:0:8}) and $sha. Install it by hand (backend/.venv/bin/pip install -r backend/requirements.txt), then run --requirements-installed and rerun. Nothing was published."
  fi

  log "target: $sha (currently deployed: ${prev:-none})"

  if [ -n "$FROM_TARBALL" ]; then
    local want got
    [ -f "$FROM_TARBALL" ] || die "no tarball at $FROM_TARBALL"
    TARBALL="$FROM_TARBALL"
    if [ -f "$FROM_TARBALL.sha256" ]; then
      want="$(grep -oE '^[0-9a-f]{64}' "$FROM_TARBALL.sha256" | head -1)"
      got="$(sha256_of "$TARBALL")"
      [ "$want" = "$got" ] || die "tarball checksum mismatch: expected $want, got $got"
      log "artifact checksum ok: $got"
    else
      warn "no checksum file beside $FROM_TARBALL"
    fi
  else
    check_pr_checks "$sha"
    fetch_artifact "$sha"
  fi

  stage_artifact "$sha"
  backup_live

  # Hold before the swap: from here until the publish is proven, a crash, a kill or
  # a disk-full restore must stop the timer rather than let it retry blind.
  state_set HOLD "publishing:$sha"

  # Any failure from the swap to the verification reverts the tree: a publish that
  # cannot be proven must never stay live, and must never be retried blind.
  if ! ( publish_tree "$STAGE_DIR" && prune_assets "$STAGE_DIR/assets" && verify_frontend ); then
    warn "publish of $sha failed — restoring $BACKUP_DIR"
    state_set FAILED "$sha"
    state_set HOLD "verification:$sha"
    if ! ( publish_tree "$BACKUP_DIR/dist" && asset_list "$BACKUP_DIR/dist/assets" > "$STAGE_ROOT/ASSETS" ); then
      state_set HOLD "verification-restore-failed:$sha"
      die "reverting $sha ALSO failed: the served tree may be the unverified build. Restore it by hand from $BACKUP_DIR (cp -a '$BACKUP_DIR/dist/.' '$DIST/') and keep HOLD set"
    fi
    die "publish of $sha was reverted; production serves the previous build and automatic publishing is held"
  fi

  state_set LATEST "$sha"
  state_set INDEX "$(index_sha "$DIST")"
  state_clear FAILED
  check_api_health

  if ! sync_repo "$sha"; then
    # The frontend is live and verified; the backend is held (requirements).
    # Keep LATEST (no republish) but leave HOLD so the operator resolves it.
    log "frontend PUBLISHED $sha; backend held — see HOLD above"
    exit 1
  fi
  state_clear HOLD
  prune_stages "$STAGE_ROOT/$sha"

  printf '{"deployedSha":"%s","previousSha":"%s","backendSha":"%s","backup":"%s","indexSha256":"%s","assetsInDist":%s,"at":"%s"}\n' \
    "$sha" "$(sed -n 's/.*"previousSha": *"\([^"]*\)".*/\1/p' "$BACKUP_DIR/meta.json" | head -1)" \
    "$(state_get BACKEND_SHA)" "$BACKUP_DIR" "$(index_sha "$DIST")" \
    "$(asset_list "$DIST/assets" | wc -l | tr -d ' ')" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STAGE_ROOT/$sha/deploy.json"

  log "PUBLISHED $sha"
  log "  index.html $(index_sha "$DIST")"
  log "  backup     $BACKUP_DIR"
  log "  rollback   $0 --rollback"
}

# ----------------------------------------------------------------------- main --
if [ "$ROLLBACK" = "1" ]; then
  take_lock
  do_rollback
elif [ "$REQS_INSTALLED" = "1" ]; then
  take_lock
  ack="$SHA"
  if [ -z "$ack" ] && [ -d "$REPO/.git" ]; then ack="$(git -C "$REPO" rev-parse origin/main)"; fi
  printf '%s' "$ack" | grep -Eq '^[0-9a-f]{40}$' || die "--requirements-installed needs a commit (or a git checkout to resolve origin/main)"
  if [ "$DRY_RUN" = "1" ]; then log "dry-run: would record requirements installed for $ack"; exit 0; fi
  state_set REQS_ACK "$ack"
  # Only a requirements hold may be released here. Releasing a rollback hold from
  # an unrelated acknowledgement is how the timer would republish the build an
  # operator just rolled back from.
  case "$(state_get HOLD)" in
    requirements:*|"")
      state_clear HOLD
      log "recorded: backend requirements installed for $ack — HOLD cleared, automatic publishing may resume" ;;
    *)
      log "recorded: backend requirements installed for $ack"
      log "HOLD ($(state_get HOLD)) is not a requirements hold — left in place; use --release-hold to resume" ;;
  esac
elif [ "$RELEASE_HOLD" = "1" ]; then
  take_lock
  if [ "$DRY_RUN" = "1" ]; then log "dry-run: would clear HOLD ($(state_get HOLD))"; exit 0; fi
  state_clear HOLD
  log "HOLD cleared — automatic publishing resumes on the next tick"
else
  take_lock
  do_deploy
fi
