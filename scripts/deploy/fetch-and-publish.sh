#!/usr/bin/env bash
# 0xDeck production publish — fetch the CI artifact and swap /srv/0xdeck/dist.
#
# Issue #333: the VPS is production-only. This script never runs npm, vite, tsc,
# eslint, pytest or a browser. It downloads the artifact built by
# `.github/workflows/deploy-dist.yml`, verifies its checksum, keeps a backup of
# the live build, publishes the new one (hashed assets first, index.html last,
# atomically) and restarts the backend only when backend code changed.
#
#   sudo ./scripts/deploy/fetch-and-publish.sh                  # publish current origin/main
#   sudo ./scripts/deploy/fetch-and-publish.sh --sha <full-sha> # publish one exact commit
#   sudo ./scripts/deploy/fetch-and-publish.sh --rollback       # restore the last backup
#   sudo ./scripts/deploy/fetch-and-publish.sh --dry-run        # plan only, change nothing
#
# Runbook and rollback details: docs/DEPLOY.md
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
API_HEALTH_URL=${OXDECK_API_HEALTH_URL:-http://127.0.0.1:57342/api/health}

SHA=""
FROM_TARBALL=""
ROLLBACK=0
DRY_RUN=0
FORCE=0
SYNC_REPO=1
VERIFY_SERVED=1

log()  { printf '%s\n' "$*"; }
warn() { printf 'WARN: %s\n' "$*" >&2; }
die()  { printf 'ABORT: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
0xDeck production publish — fetch the CI artifact and swap /srv/0xdeck/dist.

It never runs npm, vite, tsc, eslint, pytest or a browser: it downloads the
artifact built by `.github/workflows/deploy-dist.yml`, verifies its checksum,
backs up the live build, publishes the new one (hashed assets first, index.html
last, atomically) and restarts the backend only when backend code changed.

  sudo ./scripts/deploy/fetch-and-publish.sh                  # publish current origin/main
  sudo ./scripts/deploy/fetch-and-publish.sh --sha <full-sha> # publish one exact commit
  sudo ./scripts/deploy/fetch-and-publish.sh --rollback       # restore the last backup
  sudo ./scripts/deploy/fetch-and-publish.sh --dry-run        # plan only, change nothing

Options: --from-tarball <path>  --no-repo-sync  --no-verify-served  --force
Runbook and rollback details: docs/DEPLOY.md
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --sha)             SHA="${2:?--sha needs a commit}"; shift 2 ;;
    --from-tarball)    FROM_TARBALL="${2:?--from-tarball needs a path}"; shift 2 ;;
    --rollback)        ROLLBACK=1; shift ;;
    --dry-run)         DRY_RUN=1; shift ;;
    --force)           FORCE=1; shift ;;
    --no-repo-sync)    SYNC_REPO=0; shift ;;
    --no-verify-served) VERIFY_SERVED=0; shift ;;
    -h|--help)         usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

# ---------------------------------------------------------------- publishing --
# Publish a complete build tree into $DIST. Hashed assets are copied first so a
# browser that already holds the new index.html never requests a missing file;
# index.html is replaced last through a rename, which is atomic on one filesystem.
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

sha256_of() { sha256sum "$1" | cut -d' ' -f1; }

# Verify what the canonical site actually serves, not what we think it serves.
verify_served() {
  local want_index want_asset asset
  want_index="$(sha256_of "$DIST/index.html")"
  if [ "$VERIFY_SERVED" = "0" ]; then
    warn "served verification disabled (--no-verify-served)"
    return 0
  fi
  local got_index
  got_index="$(curl -fsS --max-time 10 "$CANONICAL_URL/" | sha256sum | cut -d' ' -f1)" \
    || die "canonical site $CANONICAL_URL/ is not reachable"
  [ "$got_index" = "$want_index" ] \
    || die "served index.html ($got_index) does not match the published file ($want_index)"

  asset="$(cd "$DIST/assets" && ls -1 | head -1)"
  [ -n "$asset" ] || die "no asset file to verify in $DIST/assets"
  want_asset="$(sha256_of "$DIST/assets/$asset")"
  curl -fsS --max-time 10 "$CANONICAL_URL/assets/$asset" -o /tmp/0xdeck-asset-check \
    || die "canonical site did not serve /assets/$asset"
  [ "$(sha256_of /tmp/0xdeck-asset-check)" = "$want_asset" ] \
    || die "served /assets/$asset does not match the published file"
  rm -f /tmp/0xdeck-asset-check

  curl -fsS --max-time 10 "$API_HEALTH_URL" >/dev/null \
    || die "backend health $API_HEALTH_URL failed"

  log "verified served: index.html $got_index, assets/$asset $want_asset, api ok"
}

write_latest() { printf '%s\n' "$1" > "$STAGE_ROOT/LATEST"; }

# ------------------------------------------------------------------- rollback --
do_rollback() {
  local backup meta
  backup="$(ls -1dt "$BACKUP_ROOT"/*/ 2>/dev/null | head -1 || true)"
  [ -n "$backup" ] || die "no backup under $BACKUP_ROOT — nothing to roll back to"
  backup="${backup%/}"
  [ -d "$backup/dist" ] || die "$backup has no dist/ tree"

  meta="$(cat "$backup/meta.json" 2>/dev/null || echo '{}')"
  log "rollback source: $backup"
  log "  previous state: $(sha256_of "$backup/dist/index.html") (index.html)"
  log "  restoring over: $(sha256_of "$DIST/index.html") (index.html)"

  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: nothing changed"
    return 0
  fi

  publish_tree "$backup/dist"
  verify_served
  write_latest "rollback:$(basename "$backup")"
  log "ROLLED BACK to $backup"
  log "  ${meta:0:200}"
  log "  to go forward again: $0 --sha <full-sha>"
}

# --------------------------------------------------------------------- deploy --
resolve_sha() {
  if [ -n "$SHA" ]; then
    printf '%s\n' "$SHA"
  else
    git -C "$REPO" rev-parse origin/main
  fi
}

# Fail before touching anything: a dirty deployment checkout or a stale
# origin/main would otherwise publish a build the repo does not match.
preflight_repo() {
  if [ "$SYNC_REPO" = "0" ]; then
    warn "repo sync disabled (--no-repo-sync): resolving the target from the last known origin/main"
    return 0
  fi
  [ -d "$REPO/.git" ] || die "$REPO is not a git checkout (keep repo sync on, or use --no-repo-sync)"
  [ -z "$(git -C "$REPO" status --porcelain)" ] \
    || die "$REPO has uncommitted changes — refusing to touch a dirty deployment checkout"
  git -C "$REPO" fetch --prune origin || die "git fetch in $REPO failed"
}

find_run() {
  local sha="$1" run
  run="$(gh run list --repo "$GITHUB_REPO" --workflow "$DEPLOY_WORKFLOW" --branch main \
          --limit 40 --json databaseId,headSha,conclusion \
          --jq "[.[] | select(.headSha==\"$sha\" and .conclusion==\"success\")][0].databaseId" \
          2>/dev/null || true)"
  [ -n "$run" ] && [ "$run" != "null" ] || return 1
  printf '%s\n' "$run"
}

check_pr_checks() {
  local sha="$1" state
  state="$(gh run list --repo "$GITHUB_REPO" --workflow "$CHECKS_WORKFLOW" --commit "$sha" \
            --limit 5 --json conclusion \
            --jq '[.[].conclusion] | if length==0 then "missing" elif all(.=="success") then "success" else "failing" end' \
            2>/dev/null || echo "unknown")"
  case "$state" in
    success) log "pr-checks for $sha: success" ;;
    *)
      if [ "$FORCE" = "1" ]; then
        warn "pr-checks for $sha: $state — continuing because of --force"
      else
        die "pr-checks for $sha: $state. The VPS publishes only a verified commit; inspect the run (or pass --force for a deliberate override)."
      fi
      ;;
  esac
}

fetch_artifact() {
  local sha="$1" run tmp
  run="$(find_run "$sha")" || die "no successful '$DEPLOY_WORKFLOW' run with an artifact for $sha.
  The build runs on GitHub Actions, never on this host. Check: gh run list --repo $GITHUB_REPO --workflow $DEPLOY_WORKFLOW"
  tmp="$(mktemp -d)"
  log "downloading artifact ${ARTIFACT_PREFIX}${sha} from run $run"
  gh run download "$run" --repo "$GITHUB_REPO" --name "${ARTIFACT_PREFIX}${sha}" --dir "$tmp" \
    || die "artifact download failed for run $run"
  [ -f "$tmp/0xdeck-dist.tar.gz" ] || die "downloaded artifact has no 0xdeck-dist.tar.gz"
  [ -f "$tmp/0xdeck-dist.tar.gz.sha256" ] || die "downloaded artifact has no checksum file"

  local want got
  want="$(grep -oE '^[0-9a-f]{64}' "$tmp/0xdeck-dist.tar.gz.sha256" | head -1)"
  got="$(sha256_of "$tmp/0xdeck-dist.tar.gz")"
  [ -n "$want" ] || die "checksum file is empty or malformed"
  [ "$want" = "$got" ] || die "artifact checksum mismatch: expected $want, got $got"

  TARBALL="$tmp/0xdeck-dist.tar.gz"
  RELEASE_JSON="$tmp/release.json"
  log "artifact checksum ok: $got"
}

stage_artifact() {
  local sha="$1" stage="$STAGE_ROOT/$sha"
  [ -n "$TARBALL" ] || die "no artifact to stage"
  if [ -d "$stage" ]; then rm -rf "$stage"; fi
  mkdir -p "$stage/dist"
  tar -xzf "$TARBALL" -C "$stage/dist"
  [ -f "$stage/dist/index.html" ] || die "artifact has no index.html"
  [ -d "$stage/dist/assets" ]    || die "artifact has no assets/"
  if [ -f "$RELEASE_JSON" ]; then cp -f "$RELEASE_JSON" "$stage/release.json"; fi
  STAGE_DIR="$stage/dist"
  log "staged: $STAGE_DIR"
}

backup_live() {
  local prev_index stamp backup
  [ -f "$DIST/index.html" ] || die "$DIST/index.html is missing — refusing to publish over an unexpected state"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  prev_index="$(sha256_of "$DIST/index.html" | cut -c1-8)"
  backup="$BACKUP_ROOT/$stamp-$prev_index"
  mkdir -p "$backup/dist"
  cp -a "$DIST/." "$backup/dist/"
  printf '{"backup":"%s","at":"%s","previousIndexSha256":"%s","reason":"publish"}\n' \
    "$backup" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(sha256_of "$DIST/index.html")" > "$backup/meta.json"
  BACKUP_DIR="$backup"
  log "backup: $backup ($(du -sh "$backup" | cut -f1))"
}

sync_repo() {
  local sha="$1" prev="$2"
  if [ "$SYNC_REPO" = "0" ]; then
    warn "repo sync disabled (--no-repo-sync): backend code stays as it is"
    return 0
  fi

  git -C "$REPO" merge-base --is-ancestor "$sha" origin/main \
    || die "$sha is not on origin/main — refusing to deploy an unmerged commit"

  if [ "$(git -C "$REPO" rev-parse HEAD)" = "$sha" ]; then
    log "repo already at $sha"
  else
    log "fast-forwarding $REPO to $sha (git only, no build step)"
    git -C "$REPO" merge --ff-only "$sha" || die "fast-forward to $sha failed"
  fi

  if [ -n "$prev" ] && [ "$prev" != "none" ] \
     && git -C "$REPO" cat-file -e "$prev^{commit}" 2>/dev/null; then
    local changed
    changed="$(git -C "$REPO" diff --name-only "$prev" "$sha" -- backend/ | head -20)"
    if [ -n "$changed" ]; then
      log "backend code changed — restarting 0xdeck-backend"
      if git -C "$REPO" diff --name-only "$prev" "$sha" -- backend/requirements.txt | grep -q .; then
        warn "backend/requirements.txt changed: run 'backend/.venv/bin/pip install -r backend/requirements.txt' once, by hand (no automatic install)"
      fi
      if [ "$VERIFY_SERVED" = "0" ] || [ "$DRY_RUN" = "1" ]; then
        warn "skipping backend restart in this mode"
      else
        systemctl restart 0xdeck-backend
        local i
        for i in $(seq 1 20); do
          curl -fsS --max-time 2 "$API_HEALTH_URL" >/dev/null 2>&1 && break
          sleep 1
        done
        curl -fsS --max-time 3 "$API_HEALTH_URL" >/dev/null \
          || die "backend did not become healthy after restart — inspect: journalctl -u 0xdeck-backend -n 50"
        log "backend healthy after restart"
      fi
    else
      log "no backend change between ${prev:0:8} and ${sha:0:8}"
    fi
  fi
}

do_deploy() {
  local sha prev want got
  mkdir -p "$STAGE_ROOT" "$BACKUP_ROOT"
  preflight_repo
  sha="$(resolve_sha)"
  printf '%s' "$sha" | grep -Eq '^[0-9a-f]{40}$' || die "not a full 40-hex commit: $sha"
  prev="$(cat "$STAGE_ROOT/LATEST" 2>/dev/null || echo none)"
  log "target: $sha (currently deployed: ${prev:0:44})"

  if [ -n "$FROM_TARBALL" ]; then
    [ -f "$FROM_TARBALL" ] || die "no tarball at $FROM_TARBALL"
    TARBALL="$FROM_TARBALL"
    RELEASE_JSON="/dev/null"
    log "using local tarball: $TARBALL (checksum verified against .sha256 only when present)"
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

  if [ "$prev" = "$sha" ] && [ "$(sha256_of "$DIST/index.html")" = "$(sha256_of "$STAGE_DIR/index.html")" ]; then
    log "already deployed: $sha (index.html matches) — nothing to do"
    return 0
  fi

  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: would back up $DIST and publish $STAGE_DIR (no changes made)"
    return 0
  fi

  backup_live
  publish_tree "$STAGE_DIR"
  # A publish that cannot be verified must not stay live: restore the backup we
  # just made and stop, so the site never serves an unverified build.
  if ! ( verify_served ); then
    warn "served verification failed — restoring the previous build from $BACKUP_DIR"
    publish_tree "$BACKUP_DIR/dist"
    write_latest "unchanged:$prev"
    die "publish of $sha was reverted; production serves the previous build again"
  fi
  write_latest "$sha"
  sync_repo "$sha" "$prev"
  printf '{"deployedSha":"%s","previousSha":"%s","backup":"%s","at":"%s"}\n' \
    "$sha" "$prev" "$BACKUP_DIR" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STAGE_ROOT/$sha/deploy.json"

  log "PUBLISHED $sha"
  log "  index.html $(sha256_of "$DIST/index.html")"
  log "  backup     $BACKUP_DIR"
  log "  rollback   $0 --rollback"
}

if [ "$ROLLBACK" = "1" ]; then
  do_rollback
else
  do_deploy
fi
