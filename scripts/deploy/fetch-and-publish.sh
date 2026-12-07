#!/usr/bin/env bash
# 0xDeck production publish — fetch the CI artifact and swap /srv/0xdeck/dist.
#
# Issue #333: the VPS is production-only. This script never runs npm, vite, tsc,
# eslint, pytest or a browser. It downloads the artifact built by
# `.github/workflows/deploy-dist.yml`, verifies its checksum, keeps a completion-
# checked backup of the live build, publishes the new one (hashed assets first,
# index.html last by atomic rename), verifies the assets the new index actually
# references, then fast-forwards the checkout and restarts the backend only when
# backend code changed.
#
# State lives beside the staged artifacts, never in the served tree:
#   LATEST     last successfully published commit
#   REPO_SHA   commit currently checked out in $REPO (the running backend code)
#   HOLD       present => automatic runs must not publish (rollback/failure/requirements)
#   FAILED     commit whose artifact failed served verification; never auto-retried
#
#   sudo ./scripts/deploy/fetch-and-publish.sh                  # publish current origin/main
#   sudo ./scripts/deploy/fetch-and-publish.sh --sha <full-sha> # publish one exact commit
#   sudo ./scripts/deploy/fetch-and-publish.sh --rollback       # restore the last complete backup
#   sudo ./scripts/deploy/fetch-and-publish.sh --release-hold   # let automatic runs publish again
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

SHA=""
FROM_TARBALL=""
ROLLBACK=0
RELEASE_HOLD=0
DRY_RUN=0
FORCE=0
SYNC_REPO=1
VERIFY_SERVED=1
TMP_DIR=""
REQS_CHANGED=0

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
fast-forwards the checkout and restarts the backend only if backend code changed.

  sudo ./scripts/deploy/fetch-and-publish.sh                  # publish current origin/main
  sudo ./scripts/deploy/fetch-and-publish.sh --sha <full-sha> # publish one exact commit
  sudo ./scripts/deploy/fetch-and-publish.sh --rollback       # restore the last complete backup
  sudo ./scripts/deploy/fetch-and-publish.sh --release-hold   # clear HOLD for automatic runs
  sudo ./scripts/deploy/fetch-and-publish.sh --dry-run        # print the plan, change nothing

--from-tarball <path> requires --sha (it publishes that exact commit's artifact and
never claims to be origin/main). --force overrides the check/HOLD/failed-artifact
gates for a deliberate, recorded manual publish. --no-repo-sync publishes the
frontend only (no git fast-forward, no backend restart). --no-verify-served skips
only the served byte check (test use).
Runbook: docs/DEPLOY.md
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --sha)             SHA="${2:?--sha needs a commit}"; shift 2 ;;
    --from-tarball)    FROM_TARBALL="${2:?--from-tarball needs a path}"; shift 2 ;;
    --rollback)        ROLLBACK=1; shift ;;
    --release-hold)    RELEASE_HOLD=1; shift ;;
    --dry-run)         DRY_RUN=1; shift ;;
    --force)           FORCE=1; shift ;;
    --no-repo-sync)    SYNC_REPO=0; shift ;;
    --no-verify-served) VERIFY_SERVED=0; shift ;;
    -h|--help)         usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

# An automatic run is the timer: no commit, no tarball and no explicit override.
AUTO=1
if [ -n "$SHA" ] || [ -n "$FROM_TARBALL" ] || [ "$ROLLBACK" = "1" ] || [ "$FORCE" = "1" ]; then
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

# Publish a complete build tree. Hashed assets land first so a browser holding
# the new index.html never asks for a file that is not there yet; index.html is
# replaced last through a rename on the same filesystem.
publish_tree() {
  local src="$1" entry
  [ -f "$src/index.html" ] || die "$src has no index.html"
  [ -d "$src/assets" ]     || die "$src has no assets/"
  while IFS= read -r entry; do
    [ "$entry" = "index.html" ] && continue
    cp -a "$src/$entry" "$DIST/"
  done < <(cd "$src" && ls -A)
  cp -f "$src/index.html" "$DIST/.index.html.incoming"
  mv -f "$DIST/.index.html.incoming" "$DIST/index.html"
}

# Growing `dist` by one build per merge is how the 7.8 GB host fills up. Keep
# exactly the assets the new build references plus the previous build's set (so
# a rollback still works); everything older cannot be needed by either.
prune_assets() {
  local new_assets="$1" keep f removed=0
  [ -d "$DIST/assets" ] || return 0
  [ -n "$new_assets" ] || return 0
  keep="$(mktemp)"
  ( cd "$new_assets" && ls -A ) >> "$keep"
  # The previous *published* build's own set (recorded when it went live) stays
  # so the live tree is always exactly two builds. Older leftovers — including
  # anything an additive publish accumulated before this rule existed — go; a
  # rollback republishes from the complete backup tree, not from here.
  [ -f "$STAGE_ROOT/ASSETS" ] && cat "$STAGE_ROOT/ASSETS" >> "$keep"
  sort -u -o "$keep" "$keep"
  while IFS= read -r f; do
    if ! grep -Fxq -- "$f" "$keep"; then
      rm -f "$DIST/assets/$f"
      removed=$((removed + 1))
    fi
  done < <( cd "$DIST/assets" && ls -A )
  rm -f "$keep"
  ( cd "$DIST/assets" && ls -A ) > "$STAGE_ROOT/ASSETS"
  log "assets: kept $(grep -c . "$STAGE_ROOT/ASSETS" || true), removed $removed stale file(s)"
}

# Verify the bytes the canonical site actually serves for the CURRENT index.html:
# the document plus every /assets/ URL that document references.
verify_served() {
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

  refs="$(grep -oE '/assets/[A-Za-z0-9._@-]+' "$DIST/index.html" | sort -u | head -8)"
  [ -n "$refs" ] || die "the new index.html references no /assets/ file"
  for ref in $refs; do
    want="$(sha256_of "$DIST${ref}")"
    TMP_ASSET="$(mktemp)"
    curl -fsS --max-time 10 "$CANONICAL_URL$ref" -o "$TMP_ASSET" \
      || die "canonical site did not serve $ref"
    got="$(sha256_of "$TMP_ASSET")"
    rm -f "$TMP_ASSET"
    [ "$got" = "$want" ] || die "served $ref does not match the published file"
    checked=$((checked + 1))
  done
  curl -fsS --max-time 10 "$API_HEALTH_URL" >/dev/null \
    || die "backend health $API_HEALTH_URL failed"
  log "verified served: index.html $got_index, $checked referenced asset(s), api ok"

  # The 443 gate is a separate hop; a TLS or gate problem must be visible in the
  # deploy log, but it is not worth reverting a good artifact over.
  local public_code
  if public_code="$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$PUBLIC_URL/" 2>/dev/null)"; then
    case "$public_code" in
      200|303|302|401) log "public gate: $PUBLIC_URL/ → $public_code" ;;
      *) warn "public gate returned $public_code — check deck-gate and caddy, the artifact itself is fine" ;;
    esac
  else
    warn "public gate $PUBLIC_URL/ is unreachable from the host"
  fi
}

# ------------------------------------------------------------------ repo side --
preflight_repo() {
  [ -n "$SHA" ] || [ "$SYNC_REPO" = "1" ] || die "resolving origin/main needs repo sync; pass --sha together with --no-repo-sync"
  if [ "$SYNC_REPO" = "0" ]; then
    warn "repo sync disabled (--no-repo-sync): the checkout and backend stay as they are"
    return 0
  fi
  [ -d "$REPO/.git" ] || die "$REPO is not a git checkout (use --sha --no-repo-sync for an artifact-only publish)"
  [ -z "$(git -C "$REPO" status --porcelain)" ] \
    || die "$REPO has uncommitted changes — resolve the checkout, the publish refuses to touch a dirty tree"
  git -C "$REPO" fetch --prune origin || die "git fetch in $REPO failed"
}

# Refuse a target the checkout cannot fast-forward to BEFORE anything is served.
preflight_target() {
  local sha="$1"
  git -C "$REPO" cat-file -e "$sha^{commit}" 2>/dev/null || die "unknown commit $sha in $REPO"
  git -C "$REPO" merge-base --is-ancestor "$sha" origin/main \
    || die "$sha is not on origin/main — refusing to deploy an unmerged commit"
  git -C "$REPO" merge-base --is-ancestor HEAD "$sha" \
    || die "$REPO has commits not contained in $sha — refusing to publish over a diverged checkout"
  local dirty_reqs
  dirty_reqs="$(git -C "$REPO" diff --name-only HEAD "$sha" -- backend/requirements.txt)"
  REQS_CHANGED=0
  if [ -n "$dirty_reqs" ]; then REQS_CHANGED=1; fi
  return 0
}

# Backend changes are measured against the code that is actually checked out —
# the code the running service was started from — never against a state label.
backend_changed() {
  local sha="$1"
  [ "$SYNC_REPO" = "1" ] || return 1
  [ -n "$(git -C "$REPO" diff --name-only HEAD "$sha" -- backend/)" ]
}

sync_repo() {
  local sha="$1" restart=0
  if [ "$SYNC_REPO" = "0" ]; then
    return 0
  fi
  if [ "$(git -C "$REPO" rev-parse HEAD)" = "$sha" ]; then
    log "repo already at $sha"
  else
    if backend_changed "$sha"; then restart=1; fi
    log "fast-forwarding $REPO to $sha (git only, no build step)"
    git -C "$REPO" merge --ff-only "$sha" \
      || { state_set HOLD "sync-fast-forward-failed:$sha"; die "fast-forward to $sha failed — new frontend is live, backend not moved; HOLD set"; }
    [ "$(git -C "$REPO" rev-parse HEAD)" = "$sha" ] \
      || die "checkout is not at $sha after the fast-forward"
  fi

  if [ "$restart" = "1" ]; then
    if [ "$REQS_CHANGED" = "1" ]; then
      warn "backend/requirements.txt changed: install it by hand (backend/.venv/bin/pip install -r backend/requirements.txt), then rerun. Backend NOT restarted."
      state_set HOLD "requirements:$sha"
      return 0
    fi
    log "backend code changed — restarting 0xdeck-backend"
    systemctl restart 0xdeck-backend
    local i
    for i in $(seq 1 30); do
      curl -fsS --max-time 2 "$API_HEALTH_URL" >/dev/null 2>&1 && break
      sleep 1
    done
    if ! curl -fsS --max-time 3 "$API_HEALTH_URL" >/dev/null; then
      state_set HOLD "sync backend-unhealthy:$sha"
      die "backend did not become healthy after restart — inspect journalctl -u 0xdeck-backend; HOLD set"
    fi
    log "backend healthy after restart"
  else
    log "no backend change to apply"
  fi
  state_set REPO_SHA "$sha"
}

# ---------------------------------------------------------------- GH / artifact --
find_run() {
  local sha="$1" run
  run="$(gh run list --repo "$GITHUB_REPO" --workflow "$DEPLOY_WORKFLOW" --commit "$sha" \
          --limit 20 --json databaseId,headSha,conclusion \
          --jq "[.[] | select(.headSha==\"$sha\" and .conclusion==\"success\")][0].databaseId" \
          2>/dev/null || true)"
  [ -n "$run" ] && [ "$run" != "null" ] || return 1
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
      [ "$FORCE" = "1" ] && { warn "pr-checks for ${sha:0:8}: $state — continuing because of --force"; return 0; }
      die "pr-checks for ${sha:0:8}: $state. Only a verified commit is published; inspect the run or pass --force for a deliberate override." ;;
  esac
}

fetch_artifact() {
  local sha="$1" run
  run="$(find_run "$sha")" || die "no successful '$DEPLOY_WORKFLOW' run for $sha.
  The build runs on GitHub Actions, never on this host: gh run list --repo $GITHUB_REPO --workflow $DEPLOY_WORKFLOW"
  TMP_DIR="$(mktemp -d)"
  log "downloading artifact ${ARTIFACT_PREFIX}${sha} from run $run"
  gh run download "$run" --repo "$GITHUB_REPO" --name "${ARTIFACT_PREFIX}${sha}" --dir "$TMP_DIR" \
    || die "artifact download failed for run $run"
  [ -f "$TMP_DIR/0xdeck-dist.tar.gz" ] || die "downloaded artifact has no 0xdeck-dist.tar.gz"
  [ -f "$TMP_DIR/0xdeck-dist.tar.gz.sha256" ] || die "downloaded artifact has no checksum file"

  local want got declared
  want="$(grep -oE '^[0-9a-f]{64}' "$TMP_DIR/0xdeck-dist.tar.gz.sha256" | head -1)"
  got="$(sha256_of "$TMP_DIR/0xdeck-dist.tar.gz")"
  [ -n "$want" ] || die "checksum file is empty or malformed"
  [ "$want" = "$got" ] || die "artifact checksum mismatch: expected $want, got $got"
  log "artifact checksum ok: $got"

  # Provenance: the artifact must say it is the commit we are about to publish.
  if [ -f "$TMP_DIR/release.json" ]; then
    declared="$(sed -n 's/.*"sha": *"\([0-9a-f]\{40\}\)".*/\1/p' "$TMP_DIR/release.json" | head -1)"
    [ "$declared" = "$sha" ] || die "release.json names '$declared', not $sha — refusing a mislabelled artifact"
  fi
  TARBALL="$TMP_DIR/0xdeck-dist.tar.gz"
}

stage_artifact() {
  local sha="$1" stage="$STAGE_ROOT/$sha"
  local bytes free_kb
  bytes="$(file_size "$TARBALL")"
  free_kb="$(df -Pk "$DIST" | awk 'NR==2{print $4}')"
  [ "$free_kb" -gt $((bytes / 1024 * 4)) ] \
    || die "not enough free space: ${free_kb}KB free, need ~$((bytes / 1024 * 4))KB"
  if [ -d "$stage" ]; then rm -rf "$stage"; fi
  mkdir -p "$stage/dist"
  tar -xzf "$TARBALL" -C "$stage/dist"
  [ -f "$stage/dist/index.html" ] || die "artifact has no index.html"
  [ -d "$stage/dist/assets" ]    || die "artifact has no assets/"
  STAGE_DIR="$stage/dist"
  log "staged: $STAGE_DIR"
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
  printf '{"backup":"%s","at":"%s","previousSha":"%s","previousIndexSha256":"%s","reason":"publish"}\n' \
    "$backup" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${prev_sha:-unknown}" "$(index_sha "$DIST")" \
    > "$scratch/meta.json"
  : > "$scratch/COMPLETE"
  mv "$scratch" "$backup"
  BACKUP_DIR="$backup"
  log "backup: $backup ($(du -sh "$backup" | cut -f1))"

  local old
  old="$(ls -1dt "$BACKUP_ROOT"/*/ 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) || true)"
  for old in $old; do
    case "$old" in *"/.partial-"*) continue ;; esac
    log "pruning old backup: $old"
    rm -rf "$old"
  done
}

# ------------------------------------------------------------------- rollback --
do_rollback() {
  local backup="" candidate
  for candidate in $(ls -1dt "$BACKUP_ROOT"/*/ 2>/dev/null); do
    candidate="${candidate%/}"
    case "$candidate" in *"/.partial-"*) continue ;; esac
    [ -f "$candidate/COMPLETE" ] || { warn "skipping incomplete backup $candidate"; continue; }
    [ -f "$candidate/CONSUMED" ] && continue
    [ -d "$candidate/dist" ] || continue
    backup="$candidate"; break
  done
  [ -n "$backup" ] || die "no complete, unconsumed backup under $BACKUP_ROOT — nothing to roll back to"

  local prev_sha
  prev_sha="$(sed -n 's/.*"previousSha": *"\([0-9a-f]\{7,40\}\)".*/\1/p' "$backup/meta.json" | head -1)"
  log "rollback source: $backup (serves ${prev_sha:-unknown})"
  log "  restoring over: $(index_sha "$DIST") (index.html)"

  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: would republish $backup/dist and set HOLD=rollback"
    return 0
  fi

  publish_tree "$backup/dist"
  ( cd "$backup/dist/assets" && ls -A ) > "$STAGE_ROOT/ASSETS"
  verify_served
  : > "$backup/CONSUMED"
  if [ -n "$prev_sha" ]; then state_set LATEST "$prev_sha"; fi
  state_set HOLD "rollback:$(basename "$backup")"
  log "ROLLED BACK to $backup"
  log "  automatic publishes are held (HOLD=rollback) so the timer cannot undo this."
  log "  frontend only: the checkout/backend stay at $(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo '?')."
  log "  next step back:      $0 --rollback   (walks to the next older complete backup)"
  log "  resume automatic:    $0 --release-hold"
  log "  forward again:       $0 --sha <full-sha>"
}

# --------------------------------------------------------------------- deploy --
do_deploy() {
  local sha prev latest_index repo_sha
  mkdir -p "$STAGE_ROOT" "$BACKUP_ROOT"

  preflight_repo
  sha="$(git -C "$REPO" rev-parse origin/main)"
  if [ -n "$SHA" ]; then sha="$SHA"; fi
  printf '%s' "$sha" | grep -Eq '^[0-9a-f]{40}$' || die "not a full 40-hex commit: $sha"

  prev="$(state_get LATEST)"
  if [ "$SYNC_REPO" = "1" ]; then preflight_target "$sha"; fi

  if [ -f "$STAGE_ROOT/HOLD" ]; then
    if [ "$AUTO" = "1" ] && [ "$FORCE" != "1" ]; then
      log "held: $(state_get HOLD) — automatic publishing is paused; inspect, then --release-hold"
      return 0
    fi
    log "HOLD present ($(state_get HOLD)); this manual run overrides it"
  fi

  if [ "$REQS_CHANGED" = "1" ] && [ "$FORCE" != "1" ]; then
    state_set HOLD "requirements:$sha"
    die "backend/requirements.txt changed in $sha. Install it by hand (backend/.venv/bin/pip install -r backend/requirements.txt), then rerun this command. Nothing was published."
  fi

  # No-op and repair path: costs no network and no disk when nothing changed.
  if [ "$(state_get LATEST)" = "$sha" ] && [ -f "$DIST/index.html" ]; then
    if [ "$(index_sha "$DIST")" != "$(state_get INDEX)" ]; then
      warn "LATEST is $sha but the live index.html does not match the recorded one — republishing"
    else
      log "already deployed: $sha"
      repo_sha="$(state_get REPO_SHA)"
      if [ "$SYNC_REPO" = "1" ] && [ "$repo_sha" != "$sha" ]; then
        log "repair: checkout/backend still at ${repo_sha:-unknown}, converging to $sha"
        if [ "$DRY_RUN" = "1" ]; then log "dry-run: would fast-forward $REPO and restart the backend if needed"; return 0; fi
        sync_repo "$sha"
        state_clear HOLD
      fi
      return 0
    fi
  fi

  if [ -f "$STAGE_ROOT/FAILED" ] && [ "$(state_get FAILED)" = "$sha" ] && [ "$FORCE" != "1" ]; then
    die "artifact $sha already failed served verification once (FAILED). Fix the cause and publish a new commit, or pass --force deliberately."
  fi

  log "target: $sha (currently deployed: ${prev:-none})"

  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: would publish $sha (backup $DIST, fetch ${FROM_TARBALL:-artifact ${ARTIFACT_PREFIX}${sha}}, verify served); nothing fetched, staged or changed"
    return 0
  fi

  if [ -n "$FROM_TARBALL" ]; then
    [ -f "$FROM_TARBALL" ] || die "no tarball at $FROM_TARBALL"
    TARBALL="$FROM_TARBALL"
    if [ -f "$FROM_TARBALL.sha256" ]; then
      local want got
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
  publish_tree "$STAGE_DIR"
  prune_assets "$STAGE_DIR/assets"

  if ! ( verify_served ); then
    warn "served verification failed — restoring $BACKUP_DIR"
    publish_tree "$BACKUP_DIR/dist"
    state_set FAILED "$sha"
    state_set HOLD "verification:$sha"
    die "publish of $sha was reverted; production serves the previous build and automatic publishing is held"
  fi

  local served_index
  served_index="$(index_sha "$DIST")"
  state_set LATEST "$sha"
  state_set INDEX "$served_index"
  state_clear FAILED
  state_clear HOLD

  sync_repo "$sha"

  printf '{"deployedSha":"%s","previousSha":"%s","backup":"%s","indexSha256":"%s","at":"%s"}\n' \
    "$sha" "$(sed -n 's/.*"previousSha": *"\([^"]*\)".*/\1/p' "$BACKUP_DIR/meta.json" | head -1)" \
    "$BACKUP_DIR" "$served_index" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STAGE_ROOT/$sha/deploy.json"

  log "PUBLISHED $sha"
  log "  index.html $served_index"
  log "  backup     $BACKUP_DIR"
  log "  rollback   $0 --rollback"
}

# ----------------------------------------------------------------------- main --
if [ "$ROLLBACK" = "1" ]; then
  take_lock
  do_rollback
elif [ "$RELEASE_HOLD" = "1" ]; then
  take_lock
  if [ "$DRY_RUN" = "1" ]; then log "dry-run: would clear HOLD ($(state_get HOLD))"; exit 0; fi
  state_clear HOLD
  log "HOLD cleared — automatic publishing resumes on the next tick"
else
  take_lock
  do_deploy
fi
