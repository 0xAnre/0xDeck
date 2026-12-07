#!/usr/bin/env bash
# Tests for scripts/deploy/fetch-and-publish.sh (Issue #333).
#
# Runs entirely in a throwaway tree: a fake git repo, a fake `gh`, a fake
# `systemctl` and a real local HTTP server standing in for Caddy. Nothing here
# touches /srv, the VPS or the network.
#
#   bash scripts/deploy/fetch-and-publish.test.sh        # or: npm run test:deploy
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/fetch-and-publish.sh"
ROOT="$(mktemp -d)"
PASS=0
FAIL=0
HTTP_PID=""
CURRENT_TEST=""

cleanup() {
  [ -n "$HTTP_PID" ] && kill "$HTTP_PID" 2>/dev/null
  rm -rf "$ROOT"
}
trap cleanup EXIT

ok()   { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
start_test() { CURRENT_TEST="$1"; printf '\n%s\n' "$1"; }

# ---------------------------------------------------------------- fixture ----
REPO="$ROOT/repo"
DIST="$ROOT/dist"
STAGE="$ROOT/stage"
BACKUP="$ROOT/backup"
BIN="$ROOT/bin"
mkdir -p "$REPO" "$DIST/assets" "$STAGE" "$BACKUP" "$BIN"

# fake `gh`: artifacts are pre-staged per commit under $ROOT/artifacts/<sha>/
cat > "$BIN/gh" <<'GH'
#!/usr/bin/env bash
echo "$*" >> "${GH_LOG:-/dev/null}"
case "$*" in
  *"run list"*"deploy-dist.yml"*) printf '%s\n' "${GH_DEPLOY_RUN:-1001}" ;;
  *"run list"*"pr-checks.yml"*)   printf '%s\n' "${GH_CHECKS_STATE:-success}" ;;
  *"run download"*)
    dir=""; want=""
    args=("$@")
    for ((i=0;i<${#args[@]};i++)); do
      case "${args[i]}" in
        --dir) dir="${args[i+1]}" ;;
        --name) want="${args[i+1]}" ;;
      esac
    done
    sha="${want#0xdeck-dist-}"
    src="${GH_ARTIFACTS:-}/$sha"
    [ -d "$src" ] || { echo "no artifact for $sha" >&2; exit 1; }
    mkdir -p "$dir"
    cp -a "$src/." "$dir/"
    ;;
  *) : ;;
esac
GH
chmod +x "$BIN/gh"

# fake `systemctl`: records restarts, always succeeds
cat > "$BIN/systemctl" <<'SC'
#!/usr/bin/env bash
echo "$*" >> "${SYSTEMCTL_LOG:-/dev/null}"
exit 0
SC
chmod +x "$BIN/systemctl"
export PATH="$BIN:$PATH"

# fake git repo whose commits each carry a backend file and a dist tarball
cd "$REPO" || exit 1
git init -q -b main .
git config user.email t@example.com
git config user.name test
mkdir -p backend
printf 'openai\n' > backend/requirements.txt
printf 'v1\n' > backend/app.txt
git add -A && git commit -qm A
SHA_A="$(git rev-parse HEAD)"

printf 'v2\n' > backend/app.txt
git add -A && git commit -qm B
SHA_B="$(git rev-parse HEAD)"

printf 'v3\n' > backend/app.txt
git add -A && git commit -qm C
SHA_C="$(git rev-parse HEAD)"
git init -q --bare "$ROOT/origin.git"
git remote add origin "$ROOT/origin.git"
git push -q -u origin main
git fetch -q --prune origin
git checkout -q --detach "$SHA_A"     # deployment checkout lags origin/main
cd - >/dev/null || exit 1

# build an "artifact" for a commit: index referencing that build's assets
make_artifact() {
  local sha="$1" tag="$2" dir="$ROOT/artifacts/$1"
  mkdir -p "$dir"
  mkdir -p "$ROOT/tree-$tag/assets"
  printf '<html><script src="/assets/%s-1.js"></script><link rel="stylesheet" href="/assets/%s.css"></html>\n' "$tag" "$tag" \
    > "$ROOT/tree-$tag/index.html"
  printf 'js-%s\n' "$tag" > "$ROOT/tree-$tag/assets/$tag-1.js"
  printf 'css-%s\n' "$tag" > "$ROOT/tree-$tag/assets/$tag.css"
  # every build also emits a chunk nobody references from index.html
  printf 'chunk-%s\n' "$tag" > "$ROOT/tree-$tag/assets/chunk-$tag.js"
  tar -czf "$dir/0xdeck-dist.tar.gz" -C "$ROOT/tree-$tag" .
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$dir/0xdeck-dist.tar.gz" | cut -d' ' -f1 > "$dir/0xdeck-dist.tar.gz.sha256"
  else
    shasum -a 256 "$dir/0xdeck-dist.tar.gz" | cut -d' ' -f1 > "$dir/0xdeck-dist.tar.gz.sha256"
  fi
  printf '{"sha":"%s","ref":"main","runId":"1001"}\n' "$sha" > "$dir/release.json"
}
make_artifact "$SHA_A" A
make_artifact "$SHA_B" B
make_artifact "$SHA_C" C

# live dist starts as build A
printf '<html><script src="/assets/old-1.js"></script></html>\n' > "$DIST/index.html"
printf 'old\n' > "$DIST/assets/old-1.js"

GH_LOG="$ROOT/gh.log"; export GH_LOG
GH_ARTIFACTS="$ROOT/artifacts"; export GH_ARTIFACTS
SYSTEMCTL_LOG="$ROOT/systemctl.log"; export SYSTEMCTL_LOG
: > "$GH_LOG"; : > "$SYSTEMCTL_LOG"

# HTTP server standing in for Caddy's canonical site. An ephemeral port plus a
# readiness poll keeps the suite from failing when a fixed port is taken.
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()'; }
serve() {
  local dir="$1" port="${2:-}" tries=0
  [ -n "$HTTP_PID" ] && kill "$HTTP_PID" 2>/dev/null
  if [ -z "$port" ]; then port="$(free_port)"; fi
  python3 -m http.server "$port" --bind 127.0.0.1 --directory "$dir" >/dev/null 2>&1 &
  HTTP_PID=$!
  until curl -fsS -m 1 "http://127.0.0.1:$port/" >/dev/null 2>&1; do
    tries=$((tries+1)); [ "$tries" -gt 60 ] && { echo "server did not start on $port" >&2; exit 9; }
    sleep 0.2
  done
  SERVE_PORT="$port"
}
serve "$DIST"
CANON="http://127.0.0.1:$SERVE_PORT"

run_deploy() {
  env OXDECK_REPO="$REPO" \
      OXDECK_DIST="$DIST" \
      OXDECK_STAGE_ROOT="$STAGE" \
      OXDECK_BACKUP_ROOT="$BACKUP" \
      OXDECK_CANONICAL_URL="$CANON" \
      OXDECK_PUBLIC_URL="$CANON" \
      OXDECK_API_HEALTH_URL="$CANON/index.html" \
      OXDECK_LOCK_FILE="$ROOT/publish.lock" \
      bash "$SCRIPT" "$@"
}

# ---------------------------------------------------------------- tests ------
start_test "1. first publish"
out="$(run_deploy --sha "$SHA_A" 2>&1)"; code=$?
check "exit 0"            "[ $code -eq 0 ]"
check "index published"   "grep -q A-1.js '$DIST/index.html'"
check "asset published"   "[ -f '$DIST/assets/A-1.js' ]"
check "LATEST = A"        "[ \"\$(cat '$STAGE/LATEST')\" = '$SHA_A' ]"
check "REPO_SHA = A"      "[ \"\$(cat '$STAGE/REPO_SHA')\" = '$SHA_A' ]"
check "backup complete"   "ls '$BACKUP'/*/COMPLETE >/dev/null 2>&1"
check "no HOLD"           "[ ! -f '$STAGE/HOLD' ]"
check "pre-existing asset kept in backup" "ls '$BACKUP'/*/dist/assets/old-1.js >/dev/null 2>&1"

start_test "2. idempotent re-run is a no-op with no network call"
: > "$GH_LOG"
out="$(run_deploy --sha "$SHA_A" 2>&1)"; code=$?
check "exit 0"            "[ $code -eq 0 ]"
check "says already deployed" "printf '%s' \"\$out\" | grep -q 'already deployed'"
check "no gh call"        "[ ! -s '$GH_LOG' ]"

start_test "3. publish B prunes stale assets, keeps A for rollback"
out="$(run_deploy --sha "$SHA_B" 2>&1)"; code=$?
check "exit 0"              "[ $code -eq 0 ]"
check "index is B"          "grep -q B-1.js '$DIST/index.html'"
check "B assets present"    "[ -f '$DIST/assets/B-1.js' ] && [ -f '$DIST/assets/chunk-B.js' ]"
check "A assets kept"       "[ -f '$DIST/assets/A-1.js' ]"
check "pre-A asset pruned"  "[ ! -f '$DIST/assets/old-1.js' ]"
check "LATEST = B"          "[ \"\$(cat '$STAGE/LATEST')\" = '$SHA_B' ]"
check "backend restarted"   "grep -q 'restart 0xdeck-backend' '$SYSTEMCTL_LOG'"

start_test "4. rollback restores A, holds automatic publishing, consumes the backup"
out="$(run_deploy --rollback 2>&1)"; code=$?
check "exit 0"              "[ $code -eq 0 ]"
check "index back to A"     "grep -q A-1.js '$DIST/index.html'"
check "HOLD written"        "[ -f '$STAGE/HOLD' ]"
check "LATEST back to A"    "[ \"\$(cat '$STAGE/LATEST')\" = '$SHA_A' ]"
check "one backup consumed" "[ \$(ls '$BACKUP'/*/CONSUMED 2>/dev/null | wc -l) -eq 1 ]"

start_test "5. automatic run respects HOLD (timer cannot undo a rollback)"
: > "$GH_LOG"
out="$(run_deploy 2>&1)"; code=$?
check "exit 0"              "[ $code -eq 0 ]"
check "reports hold"        "printf '%s' \"\$out\" | grep -q 'held:'"
check "still on A"          "grep -q A-1.js '$DIST/index.html'"
check "no gh call"          "[ ! -s '$GH_LOG' ]"

start_test "6. second rollback walks one step further back"
out="$(run_deploy --rollback 2>&1)"; code=$?
check "exit 0"              "[ $code -eq 0 ]"
check "index now the pre-A build" "grep -q old-1.js '$DIST/index.html'"
check "two backups consumed" "[ \$(ls '$BACKUP'/*/CONSUMED 2>/dev/null | wc -l) -eq 2 ]"

start_test "7. --release-hold clears HOLD and a manual publish overrides it"
out="$(run_deploy --release-hold 2>&1)"; code=$?
check "exit 0"            "[ $code -eq 0 ]"
check "HOLD cleared"      "[ ! -f '$STAGE/HOLD' ]"
out="$(run_deploy --sha "$SHA_C" 2>&1)"; code=$?
check "publish C ok"      "[ $code -eq 0 ] && grep -q C-1.js '$DIST/index.html'"
printf 'publish C output:\n%s\n' "$out" | sed 's/^/    /'""

start_test "8. diverged checkout is refused before anything is published"
cd "$REPO" && printf 'local\n' > backend/local.txt && git add -A && git commit -qm local && cd - >/dev/null
before="$(cat "$DIST/index.html")"
out="$(run_deploy --sha "$SHA_A" 2>&1)"; code=$?
check "non-zero exit"        "[ $code -ne 0 ]"
check "index unchanged"      "[ \"\$(cat '$DIST/index.html')\" = \"\$before\" ]"
check "explains divergence"  "printf '%s' \"\$out\" | grep -q 'not contained in'"
cd "$REPO" && git reset -q --hard "$SHA_C" && git update-ref refs/remotes/origin/main "$SHA_C" && cd - >/dev/null

start_test "9. requirements change stops before publishing"
cd "$REPO" && printf 'newpkg\n' >> backend/requirements.txt && git add -A && git commit -qm reqs && git push -q origin HEAD:main && git checkout -q --detach "$SHA_C" && cd - >/dev/null
SHA_R="$(git -C "$REPO" rev-parse origin/main)"
before="$(cat "$DIST/index.html")"
out="$(run_deploy 2>&1)"; code=$?
check "non-zero exit"     "[ $code -ne 0 ]"
check "nothing published" "[ \"\$(cat '$DIST/index.html')\" = \"\$before\" ]"
check "HOLD = requirements" "grep -q requirements '$STAGE/HOLD'"
check "REQS_ACK absent"     "[ ! -f '$STAGE/REQS_ACK' ]"
run_deploy --release-hold >/dev/null 2>&1

start_test "10. checksum mismatch is refused and nothing changes"
make_artifact "$SHA_R" R
printf 'tampered\n' >> "$ROOT/artifacts/$SHA_R/0xdeck-dist.tar.gz"
before="$(cat "$DIST/index.html")"
out="$(run_deploy --sha "$SHA_R" --force 2>&1)"; code=$?
check "non-zero exit"      "[ $code -ne 0 ]"
check "checksum mentioned" "printf '%s' \"\$out\" | grep -q 'checksum mismatch'"
check "index unchanged"    "[ \"\$(cat '$DIST/index.html')\" = \"\$before\" ]"

start_test "11. served-verification failure reverts and marks the artifact failed"
make_artifact "$SHA_R" R          # restore the artifact tampered in test 10
rm -rf "$ROOT/wrong" && mkdir -p "$ROOT/wrong" && printf '<html><script src="/assets/R-1.js"></script></html>\n' > "$ROOT/wrong/index.html"
serve "$ROOT/wrong"
WRONG="http://127.0.0.1:$SERVE_PORT"
good_index="$(cat "$DIST/index.html")"
out="$(env OXDECK_REPO="$REPO" OXDECK_DIST="$DIST" OXDECK_STAGE_ROOT="$STAGE" \
  OXDECK_BACKUP_ROOT="$BACKUP" OXDECK_CANONICAL_URL="$WRONG" \
  OXDECK_API_HEALTH_URL="$CANON/index.html" OXDECK_PUBLIC_URL="$WRONG" \
  OXDECK_LOCK_FILE="$ROOT/publish.lock" bash "$SCRIPT" --sha "$SHA_R" --force 2>&1)"; code=$?
check "non-zero exit"     "[ $code -ne 0 ]"
check "index reverted"    "[ \"\$(cat '$DIST/index.html')\" = \"\$good_index\" ]"
check "FAILED recorded"   "[ \"\$(cat '$STAGE/FAILED' 2>/dev/null)\" = '$SHA_R' ]"
check "HOLD recorded"     "grep -q verification '$STAGE/HOLD'"
serve "$DIST"
CANON="http://127.0.0.1:$SERVE_PORT"

# simulate the documented manual step: install the new requirements and move the
# checkout to that commit, then let automatic publishing resume
cd "$REPO" && git checkout -q --detach "$SHA_R" && cd - >/dev/null
run_deploy --requirements-installed --sha "$SHA_R" >/dev/null 2>&1
run_deploy --release-hold >/dev/null 2>&1
out="$(run_deploy 2>&1)"; code=$?
check "same artifact refused" "[ $code -ne 0 ] && printf '%s' \"\$out\" | grep -q 'failed served verification'"
check "refusal holds the timer" "grep -q failed-artifact '$STAGE/HOLD'"
: > "$GH_LOG"
out="$(run_deploy 2>&1)"; code=$?
check "timer inert after the refusal" "[ $code -eq 0 ] && ! grep -q 'PUBLISHED' <<< \"\$out\" && [ ! -s '$GH_LOG' ]"
run_deploy --release-hold >/dev/null 2>&1
check "HOLD released"   "[ ! -f '$STAGE/HOLD' ]"

start_test "12. pending pr-checks retries quietly instead of failing"
cd "$REPO" && printf 'v4\n' > backend/app.txt && git add -A && git commit -qm D && git push -q origin HEAD:main && cd - >/dev/null
SHA_D="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_D" D
: > "$GH_LOG"
out="$(GH_CHECKS_STATE=pending run_deploy 2>&1)"; code=$?
check "exit 0"          "[ $code -eq 0 ]"
check "says retrying"   "printf '%s' \"\$out\" | grep -q 'retrying on the next tick'"
check "not published"   "! grep -q D-1.js '$DIST/index.html'"

start_test "13. a failing pr-checks run blocks the publish"
before="$(cat "$DIST/index.html")"
out="$(GH_CHECKS_STATE=failing run_deploy 2>&1)"; code=$?
check "non-zero exit"   "[ $code -ne 0 ]"
check "index unchanged" "[ \"\$(cat '$DIST/index.html')\" = \"\$before\" ]"

start_test "14. publish D, then the no-op path repairs a stale REPO_SHA"
out="$(run_deploy 2>&1)"; code=$?
check "publish D ok"      "[ $code -eq 0 ] && grep -q D-1.js '$DIST/index.html'"
check "LATEST = D"        "[ \"\$(cat '$STAGE/LATEST')\" = '$SHA_D' ]"
printf '%s\n' "$SHA_A" > "$STAGE/REPO_SHA"
out="$(run_deploy 2>&1)"; code=$?
check "exit 0"            "[ $code -eq 0 ]"
check "repair announced"  "printf '%s' \"\$out\" | grep -q 'repair: checkout'"
check "REPO_SHA = D"      "[ \"\$(cat '$STAGE/REPO_SHA')\" = '$SHA_D' ]"

start_test "14b. dist holds exactly two builds' assets (bounded growth)"
cd "$REPO" && printf 'v5\n' > backend/app.txt && git add -A && git commit -qm E && git push -q origin HEAD:main && cd - >/dev/null
SHA_E="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_E" E
out="$(run_deploy 2>&1)"; code=$?
check "publish E ok"       "[ $code -eq 0 ] && grep -q E-1.js '$DIST/index.html'"
check "assets bounded"     "[ \$(ls '$DIST/assets' | wc -l) -le 6 ]"
check "D assets kept"      "[ -f '$DIST/assets/D-1.js' ]"
check "C assets dropped"   "[ ! -f '$DIST/assets/C-1.js' ]"
check "B assets dropped"   "[ ! -f '$DIST/assets/B-1.js' ]"

start_test "14c. a failed restart is not laundered into 'converged'"
cat > "$BIN/systemctl" <<'SC'
#!/usr/bin/env bash
echo "$*" >> "${SYSTEMCTL_LOG:-/dev/null}"
if [ -f "${SYSTEMCTL_FAIL:-/nonexistent}" ]; then exit 1; fi
exit 0
SC
chmod +x "$BIN/systemctl"
cd "$REPO" && printf 'v6\n' > backend/app.txt && git add -A && git commit -qm F && git push -q origin HEAD:main && cd - >/dev/null
SHA_F="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_F" F
: > "$SYSTEMCTL_LOG"; touch "$ROOT/fail-systemctl"
out="$(SYSTEMCTL_FAIL="$ROOT/fail-systemctl" run_deploy 2>&1)"; code=$?
check "non-zero exit"        "[ $code -ne 0 ]"
check "HOLD = restart-failed" "grep -q restart-failed '$STAGE/HOLD'"
check "BACKEND_SHA not advanced" "[ \"\$(cat '$STAGE/BACKEND_SHA')\" != '$SHA_F' ]"
rm -f "$ROOT/fail-systemctl"
run_deploy --release-hold >/dev/null 2>&1
out="$(run_deploy 2>&1)"; code=$?
check "repair restart runs"  "grep -q 'restarting 0xdeck-backend' <<< \"\$out\""
check "repair converged"     "[ \"\$(cat '$STAGE/BACKEND_SHA')\" = '$SHA_F' ]"
check "repair cleared HOLD"  "[ ! -f '$STAGE/HOLD' ]"

start_test "14d. an aborted rollback still holds automatic publishing"
before="$(cat "$DIST/index.html")"
kill "$HTTP_PID" 2>/dev/null; HTTP_PID=""
out="$(run_deploy --rollback 2>&1)"; code=$?
check "non-zero exit"     "[ $code -ne 0 ]"
check "HOLD present"      "[ -f '$STAGE/HOLD' ]"
check "HOLD says rollback" "grep -q rollback '$STAGE/HOLD'"
serve "$DIST"
CANON="http://127.0.0.1:$SERVE_PORT"
: > "$GH_LOG"
out="$(run_deploy 2>&1)"; code=$?
check "timer stays held"  "[ $code -eq 0 ] && ! grep -q 'PUBLISHED' <<< \"\$out\""
run_deploy --release-hold >/dev/null 2>&1
check "HOLD cleared again" "[ ! -f '$STAGE/HOLD' ]"

start_test "14e. --no-repo-sync still refuses a commit that is not on origin/main"
cd "$REPO" && git checkout -q -b side origin/main && printf 'side\n' > backend/side.txt && git add -A && git commit -qm side && cd - >/dev/null
SHA_SIDE="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_SIDE" SIDE
git -C "$REPO" checkout -q --detach origin/main
before="$(cat "$DIST/index.html")"
out="$(run_deploy --sha "$SHA_SIDE" --no-repo-sync 2>&1)"; code=$?
check "non-zero exit"     "[ $code -ne 0 ]"
check "refused as unmerged" "printf '%s' \"\$out\" | grep -q 'not on origin/main'"
check "index unchanged"   "[ \"\$(cat '$DIST/index.html')\" = \"\$before\" ]"

start_test "14f. a backend health failure does not revert the frontend or poison the artifact"
# frontend-only commit: no restart, so the bad health endpoint is a pre-existing
# backend problem that must not revert a good artifact
cd "$REPO" && mkdir -p src && printf 'v7\n' > src/frontend.txt && git add -A && git commit -qm G && git push -q origin HEAD:main && cd - >/dev/null
SHA_G="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_G" G
out="$(env OXDECK_REPO="$REPO" OXDECK_DIST="$DIST" OXDECK_STAGE_ROOT="$STAGE" \
  OXDECK_BACKUP_ROOT="$BACKUP" OXDECK_CANONICAL_URL="$CANON" OXDECK_PUBLIC_URL="$CANON" \
  OXDECK_API_HEALTH_URL="http://127.0.0.1:1/api/health" OXDECK_LOCK_FILE="$ROOT/publish.lock" \
  bash "$SCRIPT" 2>&1)"; code=$?
check "deploy still succeeds" "[ $code -eq 0 ]"
check "G published"           "grep -q G-1.js '$DIST/index.html'"
check "no FAILED for a backend problem" "[ ! -f '$STAGE/FAILED' ]"
check "health warned"         "printf '%s' \"\$out\" | grep -q 'api health'"

start_test "14g. a directory inside dist/assets does not abort the publish"
mkdir -p "$DIST/assets/legacy/sub" && printf 'x\n' > "$DIST/assets/legacy/sub/f.txt"
cd "$REPO" && printf 'v8\n' > src/frontend.txt && git add -A && git commit -qm H && git push -q origin HEAD:main && cd - >/dev/null
SHA_H="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_H" H
out="$(run_deploy 2>&1)"; code=$?
check "exit 0"              "[ $code -eq 0 ]"
check "H published"         "grep -q H-1.js '$DIST/index.html'"
check "legacy dir pruned"   "[ ! -d '$DIST/assets/legacy' ]"

start_test "15. --from-tarball without --sha is refused"
out="$(run_deploy --from-tarball "$ROOT/artifacts/$SHA_A/0xdeck-dist.tar.gz" 2>&1)"; code=$?
check "non-zero exit"   "[ $code -ne 0 ]"
check "explains why"    "printf '%s' \"\$out\" | grep -q 'needs --sha'"

start_test "16. concurrent publish is refused by the lock"
( exec 9>"$ROOT/publish.lock"; flock -x 9; sleep 4 ) &
holder=$!
sleep 0.7
out="$(OXDECK_LOCK_WAIT=1 run_deploy --sha "$SHA_A" 2>&1)"; code=$?
wait "$holder" 2>/dev/null
check "non-zero exit"   "[ $code -ne 0 ]"
check "lock message"    "printf '%s' \"\$out\" | grep -q 'holds'"

start_test "17. dry-run writes nothing and makes no network call"
before_listing="$(ls -R "$DIST" "$STAGE" | sort)"
: > "$GH_LOG"
out="$(run_deploy --dry-run --rollback 2>&1)"; code=$?
check "exit 0"          "[ $code -eq 0 ]"
check "says dry-run"    "printf '%s' \"\$out\" | grep -q 'dry-run'"
check "tree unchanged"  "[ \"\$(ls -R '$DIST' '$STAGE' | sort)\" = \"\$before_listing\" ]"

# A build is 3 files (2 referenced from index.html + 1 chunk nobody references), so a
# stable two-build live tree is exactly 6 files and ASSETS always describes ONE build.
start_test "18. five sequential publishes keep the asset set stable (B1)"
seq_tag=0
for tag in Q1 Q2 Q3 Q4 Q5; do
  seq_tag=$((seq_tag + 1))
  cd "$REPO" && printf 'q%s\n' "$seq_tag" > src/frontend.txt && git add -A && git commit -qm "$tag" \
    && git push -q origin HEAD:main && cd - >/dev/null
  seq_sha="$(git -C "$REPO" rev-parse HEAD)"
  make_artifact "$seq_sha" "$tag"
  out="$(run_deploy 2>&1)"; code=$?
  check "$tag: published"            "[ $code -eq 0 ] && grep -q '$tag-1.js' '$DIST/index.html'"
  check "$tag: exactly two builds"   "[ \$(ls '$DIST/assets' | wc -l) -eq 6 ]"
  check "$tag: ASSETS is one build"  "[ \$(grep -c . '$STAGE/ASSETS') -eq 3 ]"
done
check "first sequential build gone"     "[ ! -f '$DIST/assets/Q1-1.js' ]"
check "second sequential build gone"    "[ ! -f '$DIST/assets/Q2-1.js' ]"
check "third sequential build gone"     "[ ! -f '$DIST/assets/Q3-1.js' ]"
check "previous build still rollbackable" "[ -f '$DIST/assets/Q4-1.js' ]"
check "live build present"              "[ -f '$DIST/assets/Q5-1.js' ]"
check "no unbounded stage tree"         "[ \$(ls -1d '$STAGE'/*/ | wc -l) -le 3 ]"

start_test "19. a rollback whose verification fails keeps the backup live and the timer inert (B2/M1)"
rollback_target=""
for candidate in $(ls -1dt "$BACKUP"/*/); do
  candidate="${candidate%/}"
  case "$candidate" in *"/.partial-"*) continue ;; esac
  [ -f "$candidate/COMPLETE" ] || continue
  [ -f "$candidate/CONSUMED" ] && continue
  rollback_target="$candidate"; break
done
check "a complete unconsumed backup exists" "[ -n '$rollback_target' ]"
rolled_back_from="$(cat "$STAGE/LATEST")"
rm -rf "$ROOT/wrongrb" && mkdir -p "$ROOT/wrongrb" \
  && printf '<html><script src="/assets/WRONG-1.js"></script></html>\n' > "$ROOT/wrongrb/index.html"
serve "$ROOT/wrongrb"
WRONG_RB="http://127.0.0.1:$SERVE_PORT"
out="$(env OXDECK_REPO="$REPO" OXDECK_DIST="$DIST" OXDECK_STAGE_ROOT="$STAGE" \
  OXDECK_BACKUP_ROOT="$BACKUP" OXDECK_CANONICAL_URL="$WRONG_RB" \
  OXDECK_API_HEALTH_URL="$CANON/index.html" OXDECK_PUBLIC_URL="$WRONG_RB" \
  OXDECK_LOCK_FILE="$ROOT/publish.lock" bash "$SCRIPT" --rollback 2>&1)"; code=$?
check "non-zero exit"                 "[ $code -ne 0 ]"
check "service stays on the backup"   "cmp -s '$rollback_target/dist/index.html' '$DIST/index.html'"
check "HOLD present"                  "[ -f '$STAGE/HOLD' ]"
check "HOLD says rollback"            "grep -q rollback '$STAGE/HOLD'"
check "LATEST follows the rollback"   "[ \"\$(cat '$STAGE/LATEST')\" != '$rolled_back_from' ]"
check "rolled-back-from marked FAILED" "[ \"\$(cat '$STAGE/FAILED')\" = '$rolled_back_from' ]"
check "backup consumed"               "[ -f '$rollback_target/CONSUMED' ]"
check "rolled-back-from assets still served-safe" "[ -f '$DIST/assets/Q5-1.js' ]"
check "ASSETS names the restored build" "[ \$(grep -c . '$STAGE/ASSETS') -eq 3 ]"
serve "$DIST"
CANON="http://127.0.0.1:$SERVE_PORT"
: > "$GH_LOG"
out="$(run_deploy 2>&1)"; code=$?
check "timer inert after the failed rollback" \
  "[ $code -eq 0 ] && ! grep -q 'PUBLISHED' <<< \"\$out\" && [ ! -s '$GH_LOG' ] && cmp -s '$rollback_target/dist/index.html' '$DIST/index.html'"
run_deploy --release-hold >/dev/null 2>&1
: > "$GH_LOG"
out="$(run_deploy 2>&1)"; code=$?
check "release-hold does not resurrect the rolled-back build" \
  "[ $code -ne 0 ] && printf '%s' \"\$out\" | grep -q 'deliberately rolled back'"
check "still on the rollback"          "cmp -s '$rollback_target/dist/index.html' '$DIST/index.html'"
run_deploy --release-hold >/dev/null 2>&1
cd "$REPO" && printf 'post-rollback\n' > src/frontend.txt && git add -A && git commit -qm Q6 \
  && git push -q origin HEAD:main && cd - >/dev/null
SHA_Q6="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_Q6" Q6
out="$(run_deploy 2>&1)"; code=$?
check "a new commit moves forward"     "[ $code -eq 0 ] && grep -q Q6-1.js '$DIST/index.html'"
check "forward publish converges to two builds" "[ \$(ls '$DIST/assets' | wc -l) -eq 6 ]"
check "forward publish clears HOLD"    "[ ! -f '$STAGE/HOLD' ]"
check "forward publish clears FAILED"  "[ ! -f '$STAGE/FAILED' ]"

start_test "20. cold start with legacy backups needs an explicit first-publish guard (M4)"
COLD_DIST="$ROOT/cold-dist"
COLD_STAGE="$ROOT/cold-stage"
COLD_BACKUP="$ROOT/cold-backup"
cp -a "$DIST" "$COLD_DIST"
mkdir -p "$COLD_STAGE" "$COLD_BACKUP"
for n in 1 2 3 4 5 6 7; do
  d="$COLD_BACKUP/2026120${n}T000000Z-abc0000$n"
  mkdir -p "$d/dist/assets"
  cp "$COLD_DIST/index.html" "$d/dist/index.html"
  printf 'legacy-%s\n' "$n" > "$d/dist/assets/legacy-$n.js"
  printf '{"previousSha":"unknown"}\n' > "$d/meta.json"
  : > "$d/COMPLETE"
done
# an interrupted run's scratch tree must not evict a usable backup
mkdir -p "$COLD_BACKUP/.partial-20260101T000000Z-deadbeef.4242/dist"
printf 'old\n' > "$COLD_BACKUP/.partial-20260101T000000Z-deadbeef.4242/dist/index.html"
# portable "3 days ago": BSD date takes -v, GNU date takes -d
if old_stamp="$(date -u -v-3d +%Y%m%d%H%M 2>/dev/null)"; then :; else old_stamp="$(date -u -d '3 days ago' +%Y%m%d%H%M)"; fi
touch -t "$old_stamp" "$COLD_BACKUP/.partial-20260101T000000Z-deadbeef.4242"
serve "$COLD_DIST"
COLD_CANON="http://127.0.0.1:$SERVE_PORT"
cold_run() {
  env OXDECK_REPO="$REPO" OXDECK_DIST="$COLD_DIST" OXDECK_STAGE_ROOT="$COLD_STAGE" \
      OXDECK_BACKUP_ROOT="$COLD_BACKUP" OXDECK_CANONICAL_URL="$COLD_CANON" \
      OXDECK_PUBLIC_URL="$COLD_CANON" OXDECK_API_HEALTH_URL="$COLD_CANON/index.html" \
      OXDECK_LOCK_FILE="$ROOT/cold.lock" bash "$SCRIPT" "$@"
}
before_cold="$(ls -1 "$COLD_DIST/assets" | wc -l)"
out="$(cold_run 2>&1)"; code=$?
check "unattended cold start refuses"   "[ $code -ne 0 ] && printf '%s' \"\$out\" | grep -q 'cold start'"
check "cold start names the flag"       "printf '%s' \"\$out\" | grep -q 'allow-first-publish'"
check "cold start holds the timer"      "grep -q cold-start '$COLD_STAGE/HOLD'"
check "no legacy backup deleted yet"    "[ \$(ls -1d '$COLD_BACKUP'/*/ | wc -l) -eq 7 ]"
out="$(cold_run 2>&1)"; code=$?
check "timer inert after the cold-start stop" "[ $code -eq 0 ] && ! grep -q 'PUBLISHED' <<< \"\$out\""
check "still 7 legacy backups"          "[ \$(ls -1d '$COLD_BACKUP'/*/ | wc -l) -eq 7 ]"
out="$(cold_run --sha "$SHA_Q6" --allow-first-publish 2>&1)"; code=$?
check "attended first publish succeeds" "[ $code -eq 0 ] && grep -q Q6-1.js '$COLD_DIST/index.html'"
check "backups bounded to 5"            "[ \$(ls -1d '$COLD_BACKUP'/*/ | wc -l) -eq 5 ]"
check "cold start prunes accumulated assets" "[ \$(ls -1 '$COLD_DIST/assets' | wc -l) -eq 3 ]"
check "stale partial scratch removed"   "[ ! -d '$COLD_BACKUP/.partial-20260101T000000Z-deadbeef.4242' ]"
check "HOLD cleared"                   "[ ! -f '$COLD_STAGE/HOLD' ]"
start_test "21. a requirements acknowledgement never releases a rollback hold (F1)"
serve "$DIST"; CANON="http://127.0.0.1:$SERVE_PORT"   # test 20 moved the server to the cold fixture
run_deploy --rollback >/dev/null 2>&1
check "rollback hold set"     "grep -q rollback '$STAGE/HOLD'"
out="$(run_deploy --requirements-installed --sha "$SHA_H" 2>&1)"; code=$?
check "ack succeeds"          "[ $code -eq 0 ]"
check "rollback hold kept"    "grep -q rollback '$STAGE/HOLD'"
check "ack says it kept it"   "printf '%s' \"\$out\" | grep -q 'not a requirements hold'"
: > "$GH_LOG"
out="$(run_deploy 2>&1)"; code=$?
check "timer still inert"     "[ $code -eq 0 ] && ! grep -q PUBLISHED <<< \"\$out\""
check "no gh call"            "[ ! -s '$GH_LOG' ]"
run_deploy --release-hold >/dev/null 2>&1

start_test "22. a failed publish whose restore also fails still holds the timer (F2)"
cd "$REPO" && printf 'v9\n' > src/frontend.txt && git add -A && git commit -qm Q7 \
  && git push -q origin HEAD:main && cd - >/dev/null
SHA_Q7="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_Q7" Q7
out="$(run_deploy 2>&1)"; code=$?
printf 'Q7 publish output:\n%s\n' "$out" | tail -12
check "published Q7 first"   "[ $code -eq 0 ] && grep -q Q7-1.js '$DIST/index.html'"
last_backup="$(ls -1dt "$BACKUP"/*/ | head -1)"; last_backup="${last_backup%/}"
printf 'backup used: %s\n' "$last_backup"
rm -rf "$ROOT/wrong2" && mkdir -p "$ROOT/wrong2"
printf '<html><script src="/assets/Q6-1.js"></script></html>\n' > "$ROOT/wrong2/index.html"
serve "$ROOT/wrong2"; WRONG2="http://127.0.0.1:$SERVE_PORT"
cd "$REPO" && printf 'v10\n' > src/frontend.txt && git add -A && git commit -qm Q8 \
  && git push -q origin HEAD:main && cd - >/dev/null
SHA_Q8="$(git -C "$REPO" rev-parse HEAD)"; make_artifact "$SHA_Q8" Q8
chmod 555 "$DIST"                        # every copy into dist fails: publish AND restore
out="$(env OXDECK_REPO="$REPO" OXDECK_DIST="$DIST" OXDECK_STAGE_ROOT="$STAGE" \
  OXDECK_BACKUP_ROOT="$BACKUP" OXDECK_CANONICAL_URL="$WRONG2" \
  OXDECK_PUBLIC_URL="$WRONG2" OXDECK_API_HEALTH_URL="$CANON/index.html" \
  OXDECK_LOCK_FILE="$ROOT/publish.lock" bash "$SCRIPT" --sha "$SHA_Q8" --force 2>&1)"; code=$?
chmod 755 "$DIST"
printf 'restore-failure output (code %s):\n---\n%s\n---\n' "$code" "$(printf '%s' "$out" | tail -8)"
check "non-zero exit"          "[ $code -ne 0 ]"
check "restore failure held"   "grep -q 'verification-restore-failed' '$STAGE/HOLD'"
check "failure recorded"       "[ \"\$(cat '$STAGE/FAILED')\" = '$SHA_Q8' ]"
check "operator told how"      "printf '%s' \"\$out\" | grep -q 'Restore it by hand'"
serve "$DIST"; CANON="http://127.0.0.1:$SERVE_PORT"

printf 'before cold start: %s asset(s) in dist\n' "$before_cold"
printf '\n--------------------------------------------\n'
printf 'passed %d, failed %d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
