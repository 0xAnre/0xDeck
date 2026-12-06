# Hostinger Pargali Deployment Adapter — 0xDeck

This adapter maps the shared [preview and merge-readiness contract](../WORKFLOW.md#preview-and-merge-readiness-contract) to the current VPS. It defines operational outcomes for the configured deployment and records two **separate** user-granted standing authorizations: routine per-PR [preview routing](#standing-authorization-for-routine-task-previews), and [production publishing](#standing-authorization-for-user-confirmed-production-deploys) of a user-confirmed merged `main` state. Neither one authorizes weakening authentication, merging a PR, enabling auto-merge or making unrelated infrastructure changes.

## Standing authorization for routine task previews

The user granted **standing authorization** for routine preview work on the existing configured deck host (source: user instruction recorded on PR #251, comment `7062638053`; codified by Issue #253). Within its scope, do not ask the user for fresh approval on every PR, push or SHA refresh:

- create a per-PR preview route and its immutable `pr-<number>/<full-head-sha>/` artifact directory;
- re-publish and re-point that route to the new current head after each push;
- perform scoped lifecycle cleanup of that PR's preview directory and route after the user's merge decision, or on an explicitly recorded cleanup instruction for a held or cancelled task, or an explicitly approved expiry. For a user-confirmed merge this cleanup is mandatory and automatic under [retention and cleanup](#retention-and-cleanup) — do not ask again; a hold or cancel keeps the preview until the user explicitly asks for cleanup.

Scope is the existing protected host and its `/previews/pr-<number>/` prefix only. This standing permission does **not** authorize weakening or bypassing authentication and access policy, disclosing credentials, new hosts or backends, publishing to `/srv/0xdeck/dist` or production, unrelated Caddy or infrastructure edits, merging or auto-merging. Preview work stays preview work: publishing a merged `main` state is authorized only separately, under the [user-confirmed production authorization](#standing-authorization-for-user-confirmed-production-deploys), and everything else still needs its own authorization. A broader action the user already explicitly authorized takes precedence over this section instead of being asked again. Every guardrail below — existing gate/access policy, immutable PR/SHA artifacts and prefix asset isolation, canonical-target protection, exact-head and loaded-asset verification, independent review, backup/validation/rollback of any config change, and retention until the user's decision — remains in force.

## Artifact convention

The canonical `main` build remains `/srv/0xdeck/dist` and is never a PR-preview target; it changes only through a [user-confirmed production publish](#standing-authorization-for-user-confirmed-production-deploys). Browser-visible PR artifacts use an isolated, immutable directory keyed by PR number and full head SHA:

```text
/srv/0xdeck-previews/pr-<number>/<full-head-sha>/dist/
```

The deployed directory must contain only artifacts built from that exact head. A non-secret `preview.json` in the served artifact root must identify the PR, full head SHA, build time, build/check result and asset-isolation strategy. A mutable convenience pointer or route may select the current SHA for a PR, but evidence and review must still name the immutable SHA. The marker is supporting evidence only: it cannot prove which JavaScript or CSS the browser loaded.

## Routing and asset isolation

An authorized VPS operator must configure one of these protected strategies. Record the chosen strategy and real URL on the PR.

### Same-host preview prefix

Use a stable per-PR prefix such as `https://<configured-host>/previews/pr-<number>/`.

- Build with the Vite `base` set to that exact pathname, including its trailing slash. Generated HTML script, stylesheet, icon and other asset URLs must resolve beneath the same preview prefix.
- Route that prefix only to the selected PR/SHA artifact directory, with any single-page-app fallback contained inside that directory.
- Do not allow preview requests to fall through to the canonical host root. A build that emits `/assets/...` or other root-absolute application assets is invalid for this strategy because the browser could load `/srv/0xdeck/dist`.

### Dedicated protected preview host

Use a dedicated protected hostname whose `/` is rooted only at the selected PR/SHA artifact directory.

- The hostname must not share a document root or fallback with the canonical deployment, so root-absolute `/assets/...` requests still resolve only to the preview artifact.
- Preserve the existing access policy on the dedicated host and record the exact hostname-to-artifact mapping in deployment evidence.

For both strategies:

- Preserve the existing password gate and access policy. Never publish credentials in the URL, repository, deployment record, logs or handoff.
- Never write to or replace `/srv/0xdeck/dist` to publish a preview; production publishing has its own authorization and procedure.
- If the application needs API/WebSocket routing, keep the existing protected upstream behavior unless the Issue explicitly authorizes an isolated backend. A static preview with unavailable backend behavior must record that limitation and cannot satisfy affected acceptance criteria.
- Caddy or host changes outside the [standing authorization](#standing-authorization-for-routine-task-previews) are infrastructure work and require explicit user authorization and their own verification. If neither strategy is configured and verified, the browser-visible task is **NOT MERGE-READY**; do not fall back to the canonical site.

## Preview route changes: the locked helper (required)

`/etc/caddy/Caddyfile` is one shared file that several agents edit over the course of a day — a Coder publishing or re-pointing its own PR route, the Orchestrator retiring a merged task's route. An ad-hoc read-modify-write is unsafe: on 2026-12-06 a scoped cleanup of `pr-308` also removed `@pr309`, which another task had added seconds earlier, because the cleanup edited a stale copy of the file. Backup, validation and reload do not prevent that; only a lock plus a re-read **inside** the lock does.

Every preview route change goes through [`scripts/preview-route.mjs`](../../scripts/preview-route.mjs), committed in the repository and run with node on this host:

```bash
# first publication of this PR's preview route (pointing at the immutable head artifact)
sudo node scripts/preview-route.mjs add <pr> <full-40-hex-sha>

# after a push: move this PR's own route to the new head
sudo node scripts/preview-route.mjs repoint <pr> <full-40-hex-sha>

# retirement (Orchestrator only, once the preconditions below hold)
sudo node scripts/preview-route.mjs remove <pr>

# retirement when the PR also published an @pr<N>_api preview-backend route
sudo node scripts/preview-route.mjs remove <pr> --remove-backend-route
```

The helper needs `Node >= 22.18 or >= 24.2` (`import.meta.main`) and the `caddy` binary on `PATH`. An older runtime is refused with exit `3` and a JSON error instead of exiting `0` without a result.

A preview route is **never** edited by hand, and never re-pointed or removed by a process that did not take the lock. `add`/`repoint`/`remove` are the only supported path; hand-writing a `Caddyfile.candidate-*` and installing it is not a preview procedure.

A PR may publish a second, separate `@pr<N>_api` route in front of an isolated preview backend (`pr-287` does, for `127.0.0.1:57347`). `remove` then **refuses** (exit `4`, naming the `@pr<N>_api` matcher line) instead of deleting only the static route and leaving a live gated preview-backend route behind while the record says the preview was retired. `add` and `repoint` keep such a route and record it under `warnings`. Retire it only once the backend service is confirmed stopped, by re-running the retirement with the explicit `--remove-backend-route` opt-in, which takes that PR's `@pr<N>_api` matcher, its handler and its comment together with the static route.

What the helper guarantees for every command:

- **One exclusive lock.** An `flock(2)` on `/var/lock/caddyfile.lock` is held for the whole read → edit → `caddy validate` → install → verify → `systemctl reload caddy` cycle, so concurrent invocations serialize instead of racing. A lock that cannot be taken within `--timeout` (default 30 s) exits `5` and changes nothing.
- **Read inside the lock.** The file is re-read after the lock is taken and every edit is computed from that snapshot, so a change another process made seconds earlier is included instead of clobbered.
- **Refuses wrong-state edits.** `add` refuses when the route already exists, `repoint` and `remove` refuse when it does not, and `repoint` refuses a no-op. Routes are matched by anchored PR number, so `remove 7` never touches `pr-71` or `pr-711`.
- **Touches only the target.** `remove` deletes exactly that PR's comment, matcher, handler and bare-prefix redirect (plus one trailing blank line) — and, with `--remove-backend-route`, its `@pr<N>_api` matcher, handler and comment as well — and refuses when the surrounding region mentions another PR. `add` inserts one block immediately before the reserved handler's comment block; `add` then `remove` round-trip the file byte-identically.
- **The reserved handler stays last.** The route is always inserted *before* the `# Retired previews` / `@previews` handler, never after it. The helper refuses to run when that handler is missing, duplicated, no longer the last `/previews` matcher, or no longer answers with an explicit `respond` — a fallthrough to the canonical app — and it verifies the same properties on the installed file.
- **Backup, validate, install, verify, reload.** A timestamped backup (`Caddyfile.bak-route-<action>-pr<pr>-<UTC>`, plus a `-2`, `-3`, … suffix when two edits of the same PR and action fall in the same second, so a pre-image is never overwritten) is written first, the candidate is validated with `caddy validate --config <candidate> --adapter caddyfile`, installed by atomic rename, re-read from disk to prove it matches the validated candidate and that the route is present or absent and the reserved handler is still last, and only then reloaded with `systemctl reload caddy` (live path only). A candidate that fails any of those checks is never reloaded, so a rejected edit never reaches the service.
- **Rollback on any failure, reported truthfully.** A rejected candidate, a failed reload or a failed verification restores the backup byte-for-byte and exits non-zero (`6` validation, `7` apply); the file is never left half-edited. When a reload had already run, the helper reloads the restored file as well and records it in `reload.rollbackReload`; `reload.rolledBack` is `true` only when that rollback reload actually ran and exited `0`, and it is absent when no reload was needed. `rollback.attempted: false` means nothing was installed, so nothing was restored. The command prints one JSON object carrying `verification.checks`, `backupPath`, `reload`, `rollback` and the byte deltas.

The artifact directory is confined to `/srv/0xdeck-previews/pr-<pr>/`: `--dir` may narrow it inside that directory and is refused (exit `4`) for anything else, including `/srv/0xdeck/dist`, so a typo cannot point a preview at the canonical build. The value is character-whitelisted (`A–Z a–z 0–9 . _ / -`, otherwise a usage error, exit `2`) **before** anything is read or written, because it is interpolated into the `root *` line; and it is resolved the same way the retirement precondition below requires: symlinks on the deepest existing ancestor are followed, the **resolved** path must still sit inside the PR root, and a `pr-<number>` directory that is itself a symlink is refused. `--file <path>`, `--lock <path>`, `--caddy <path>` and `--dry-run` exist for staging copies and for `npm run test:preview-route` (which uses `OXDECK_PREVIEW_ROOT` to point the confinement at a throwaway root); a run against any path other than the live `/etc/caddy/Caddyfile` never reloads the service.

**Ownership.** A Coder may `add` and `repoint` **its own** PR route while publishing a head. Only the Orchestrator runs `remove` (retirement), after the preconditions below hold. A helper refusal is a state to report, never something to work around with a manual edit.

## Publish and verify previews

For each current PR head, the Coder or authorized deployment owner:

1. Confirms the worktree is on the PR branch and records the full `git rev-parse HEAD` value.
2. Chooses and records one asset-isolation strategy. For a same-host prefix, builds with the exact matching Vite `base`; for a dedicated host, verifies its root and fallbacks are confined to the selected SHA artifact.
3. Runs the Issue-required automated checks and builds that head without targeting `/srv/0xdeck/dist`.
4. Inspects generated HTML before publishing. Script, stylesheet, icon and other browser-delivered asset URLs must resolve within the chosen preview prefix or dedicated host; reject root-absolute URLs under the same-host strategy.
5. Publishes the build only to the matching isolated SHA directory and writes its non-secret `preview.json`.
6. Points the PR's route at that immutable SHA with the [locked helper](#preview-route-changes-the-locked-helper-required): `add <pr> <sha>` for the first publication, `repoint <pr> <sha>` after a push. The JSON result must carry `verification.passed: true` (and `reload.passed: true` on the live path); `backupPath` names the configuration backup kept for rollback. A non-zero exit means the route was not changed or was rolled back — report that JSON instead of editing the file by hand.
7. Verifies the protected URL is user-openable and that its `preview.json` names the same full SHA and strategy.
8. Captures browser/network evidence for every loaded JavaScript and CSS resource: the requested URL must stay beneath the approved preview prefix or on the dedicated preview hostname, and the served response checksum must match the corresponding file in the immutable SHA artifact directory. Record any other acceptance-relevant asset requests and confirm they follow the same boundary. A preview page that loads canonical-root assets fails verification even when `preview.json` is correct.
9. Exercises the browser-relevant acceptance criteria at the URL and records exact results and limitations on the PR.

Every push invalidates earlier preview and asset-origin evidence. Publish a new SHA directory, re-point the per-PR route with `repoint`, and repeat all verification before review or user handoff. Do not mutate the old SHA directory to represent a different commit.

## Retention and cleanup

The Orchestrator owns retention and cleanup and performs it as part of post-merge housekeeping ([shared contract](../WORKFLOW.md#post-merge-preview-cleanup-mandatory)); the Coder supplies the preview and production evidence. Cleanup of preview artifacts does not close an Issue, merge a PR or delete a Git branch.

### Retention

Keep the current verified SHA directory and route while the PR is open, its review is pending, the user holds it, the task was cancelled, or the merge decision is outstanding. A cancelled task is terminal but is not a cleanup approval: retire its preview only on an explicit user cleanup instruction. An explicit user-approved expiry is the only other way to retire a preview early; record the timestamp and resulting availability risk on the PR before applying it. Never retire another task's preview.

### Automatic retirement of a merged task's preview

Once the user confirms a merge, retirement is mandatory and needs no new permission. It is one step of post-merge housekeeping, not a cron job, webhook or daemon.

Preconditions — any failure keeps the preview and blocks cleanup:

1. The PR is `MERGED`, not merely closed, and its merge commit is contained in `origin/main`.
2. The required checks and independent review passed at that same head.
3. The change's applicable production publication succeeded and was verified. Name the **deployed** SHA explicitly — it is often a later commit than the task's merge commit, because a production publish includes everything merged so far (for example PR #251 merged as `1c7b54f` and shipped in the `a76c681` deploy). Prove `git merge-base --is-ancestor <task-merge-sha> <deployed-sha>`, require a release record and verification evidence for that **deployed** SHA (`/srv/0xdeck-prod-stage/<deployed-sha>/release.json`, whose provenance names the merged PRs/commits it contains where recorded), and require the live `/srv/0xdeck/dist/index.html` checksum to match what is served. A task does not need its own stage directory keyed by its merge SHA, and a missing per-merge-SHA directory is not a blocker when the deployed SHA verifiably contains it. A docs-only or otherwise unpublished change records publication as not applicable instead of skipping the check silently.
4. `realpath -e` of each candidate directory is exactly `/srv/0xdeck-previews/pr-<number>`, with no symlink component, and the route's `root *` path resolves inside it.

Procedure:

1. Archive non-secret audit evidence outside every served root, for example `/srv/0xdeck-preview-archive/<issue>-<UTC-timestamp>/`: PR/merge/production references, each SHA's `preview.json`/`deployment.json`/`checksums.sha256`, a file inventory, sizes, and the configuration diff, hashes and backup path. This archive is **metadata, not a build backup**: it does not contain the served artifact bundles. Never copy cookies, session data or credentials.
2. Delete only the exact verified `/srv/0xdeck-previews/pr-<number>` directories and their SHA subdirectories. No broad glob, no unresolved path, no other PR, and never `/srv/0xdeck/dist`, production staging or backups, Caddy backups or a credential store.
3. Retire the route with the [locked helper](#preview-route-changes-the-locked-helper-required): `sudo node scripts/preview-route.mjs remove <number>`. It takes the exclusive lock, re-reads the live file, refuses when that PR has no route, writes a timestamped `Caddyfile.bak-route-remove-pr<number>-<UTC>` backup, validates the candidate, installs it atomically, verifies the installed route is gone and the reserved handler is still last, and only then reloads Caddy. **If that PR also published an `@pr<N>_api` preview-backend route the helper refuses (exit `4`, naming the matcher line) instead of retiring only half of the PR**: confirm the backend service is stopped, then re-run with `--remove-backend-route`, which removes that matcher, its handler and its comment together with the static route. Never hand-edit the live file and never install a hand-written candidate; `/login*`, `/logout*`, the canonical `handle`, the API/WebSocket upstream and the other site blocks stay byte-identical because the helper only touches that PR's own blocks.
4. Keep the reserved prefix from falling through to the canonical app — unconditionally, not only when no preview remains. Exactly one protected handler for `/previews` and `/previews/*` stays **after** every surviving preview route, using the same `forward_auth 127.0.0.1:8791 { uri /auth }` and answering an explicit `410` (or `404`), so a retired, unmatched or future PR prefix cannot reach the canonical SPA, and it behaves the same for the bare and slashed forms. Route order decides this: the reserved handler must be the last `/previews` matcher, never before a valid preview route. The helper enforces exactly that and refuses to edit a file that violates it; a refusal is a blocker to report, not a reason to hand-edit.
5. Treat a non-zero helper exit as a stop condition. The helper restores its own backup byte-for-byte and reports `rollback` plus the configuration backup path in its JSON, but a failure at validation, reload or verification still means the retirement did not take effect as intended: keep that JSON and the backup, and report the drift instead of retrying or rewriting the file. The backup restores **configuration only**.
6. Verify at the protected actual endpoints: the canonical root and its loaded JavaScript/CSS checksums match `/srv/0xdeck/dist`; anonymous requests for the app, the API and every retired prefix still reach the gate; each surviving preview still loads; `/login`, `/logout`, the API/WebSocket route and the other host blocks are unchanged.
7. Record the removed roots and bytes, configuration diff/hashes/backup, reload result and exact endpoint checks on the Issue/PR before handback. Rollback is the helper's automatic restore of the recorded backup (or, for a manual recovery, that backup plus `systemctl reload caddy`) for **configuration only**; the deleted build artifacts are not part of the metadata archive and must be rebuilt from the commits recorded in their `preview.json` (full head SHA + preview base path) if a retired preview has to exist again.

Cleanup stops and reports instead of overwriting when: the PR is not actually merged; its merge commit is not on `origin/main`; the locked helper refuses the removal or exits non-zero; the retirement would leave an `@pr<N>_api` preview-backend route behind (the helper refuses without `--remove-backend-route`) or that preview backend service is still running; same-head checks or review are missing; the production verification is missing or failed; a directory does not resolve exactly as expected; an unknown, foreign or held preview or route would be affected; the configuration has drifted from the reviewed candidate; or validation/reload/endpoint checks fail.

## Standing authorization for user-confirmed production deploys

The user added a **separate standing authorization** for production: once the user reports that a task PR is merged, publish that merged `main` state to the existing production site without asking for that permission again (source: user instruction recorded on Issue #256). This section records the authorization and its conditions; it does not create it. The authorization is active whenever the user gives it, including before this document reaches `main`, and it is independent of the [preview authorization](#standing-authorization-for-routine-task-previews) above.

### Trigger: a user report or user instruction

Only the user's own statement that a specific PR is merged, or an explicit user instruction to deploy it, starts production work. GitHub `pull_request`/`push` events, webhooks, PR comments, bot mentions, labels, merged-PR notifications and an agent noticing that some PR was merged are **not** triggers, and a merged PR the user did not report in the current task is not a deployment task. Do not scan `origin/main` for work to publish.

### Preconditions: verified before publishing

1. **Actual merge.** The reported PR is `MERGED` — not merely closed, and not approved-and-open — and its merge commit is contained in `origin/main`. Record the PR number and the full merged commit SHA.
2. **Same-head gates.** The required checks passed and an independent review approved that same head. A merge that happened with a failing, missing or superseded head is a stop condition, not an implicit override.
3. **Exact target.** Publish that merged commit and nothing else: no unmerged branch, other PR head, cherry-pick or unrelated later commit, and no blanket deployment of unrelated merged work.
4. **No collateral change.** The deploy changes only the built frontend artifact. The existing password gate and access policy, backend service, API and WebSocket upstream, Caddy routing, hosts and ports stay as they are; anything else is unrelated infrastructure that needs its own authorization.

### Procedure that stays in force

The authorization removes repeated permission questions, not the existing safety steps. Under the current convention on this host:

- **Stage** the exact merged commit outside the served root, under `/srv/0xdeck-prod-stage/<full-sha>/dist/`, with a manifest and a non-secret release record naming the target SHA, the previous state, the backup path and the verification performed.
- **Back up** the live `/srv/0xdeck/dist` and its manifest before replacing anything, under a recorded path such as `/srv/0xdeck-prod-backup/<timestamp>-<previous-index-sha256>/`, and record the rollback step for that backup.
- **Publish safely** from the staged artifact: copy new hashed assets and root statics first, keep the previous hashed assets in place, and replace `index.html` last and atomically, so an interrupted or partial publish never serves a half-built site.
- **Verify what is actually served** at the protected production URL: `index.html` and every loaded JavaScript, CSS, icon and font must return `200` and match the staged artifact by checksum, with no preview-prefix or external asset origin. Record the URL, deployed SHA, exact checks, results and verification time in the PR or Issue.
- **Preserve user state and access.** Never remove or bypass the password gate, never publish credentials in URLs, files, logs or handoffs, and do not change the site origin or wipe browser-stored preferences (theme, candle colors, workspaces, widget settings).

### Stop conditions versus permission questions

Real failures are reported, not converted into a new request for permission: the PR is not actually merged, the merged commit is not on `origin/main`, same-head checks or independent review are missing or red, staging, backup, publish or served-artifact verification fails, served checksums do not match the staged artifact, or completing the deploy would require touching auth, backend, Caddy, hosts or unrelated infrastructure. Stop before changing production, keep the backup and staged artifacts, and report the drift and the current production state. When the user's report and the preconditions do hold, do not ask again for a permission this section already grants.

### Not authorized by this section

This section does not authorize an agent to merge or enable auto-merge, to publish unmerged commits or an unmerged head, to weaken, bypass or remove authentication or access policy, to change unrelated infrastructure, or to deploy a commit the user did not report. Those still need their own explicit authorization, and a failure here never expands the authority granted above.
