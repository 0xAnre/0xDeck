# Pi Runtime Adapter — 0xDeck

This is a **runtime-specific** deployment guide for the agent-agnostic [workflow](../WORKFLOW.md) and [role contracts](../roles/). Pi is one possible runtime; shared role definitions **must not** depend on it.

> **Current state (Issue #333, Issue #339): the Mac is the development machine and the VPS is production-only.** The Orchestrator works in the canonical checkout `/Users/0xanrelins/0xdeck` on the Mac; the Reviewer works there by default or in a read-only detached review worktree (step 4); Coder work runs in five slot worktrees `/Users/0xanrelins/0xdeck-slots/slot-1` … `slot-5`, one per slot (see [Five Coder slots](#five-coder-slots-on-the-mac-issue-339)). The VPS build/test worktrees and the `deck-role` launcher described further down are **retired**; see [The Mac is the development machine](#the-mac-is-the-development-machine-issue-333) and [Deployment](hostinger-pargali.md#production-publish-authorized-automatic). Deploy/rollback: [docs/DEPLOY.md](../../docs/DEPLOY.md).

> This document does not configure the user's Mac by itself. Its sample paths must be checked against the actual machine. Do not treat deployment examples as permissions to edit user machines, merge PRs or trigger agents.

## The Mac is the development machine (Issue #333)

Verified on 2026-12-07 on the user's Mac:

| Component | Value |
| --- | --- |
| Hardware | 10 cores, 16 GB |
| Repository | `/Users/0xanrelins/0xdeck` (clone of `0xAnre/0xDeck`, `main`) |
| Node / npm | `v24.18.0` / `11.16.0` |
| Python | `brew python@3.12` → `3.12.16`; backend venv at `backend/.venv` (3.12.16, matches the VPS interpreter minor) |
| Frontend deps | `npm install` done |
| Playwright | browsers installed in `~/Library/Caches/ms-playwright` |
| GitHub auth | configured — `gh auth status` reports `✓ Logged in to github.com account 0xAnre` with `repo` + `workflow` scopes (verified 2026-12-07), so pushing and opening PRs from the Mac works without a setup step |
| Ports | frontend `57341`, backend `57342` (same as the historical convention) |

The legacy single-commit stub that previously occupied that path is archived at
`~/0xdeck-legacy-archive/orchestrator-stub-20261207/`. The system Python (3.15)
is **not** used for the backend: the venv pins 3.12 to match production.

### What belongs on which machine

**Concurrency:** five Coder slots run in parallel on the Mac, each in its own
`git worktree` under `/Users/0xanrelins/0xdeck-slots/`, so up to five independent
tasks are in flight at once — one active PR per slot. The inventory, assignment
and launch procedure is [Five Coder slots](#five-coder-slots-on-the-mac-issue-339);
a worktree is never created on the VPS.

| Work | Mac | VPS |
| --- | --- | --- |
| Editing, commits, branches, PRs | yes | no |
| `npm install` / `npm ci` | yes | **never** |
| `npm run build`, `npm run lint` | yes | **never** |
| `test:market`, `test:ui`, `test:navigation`, `test:e2e`, `test:perf` | yes | **never** |
| `uvicorn` for local testing, backend unit tests | yes | prod service only |
| Read-only git/service inspection | — | yes |
| Fetching the prebuilt artifact, swapping `dist`, restarting a service | — | yes |

The VPS has 2 vCPU, 7.8 GB and no swap and shares the host with the trading
stack: a Playwright run there once took the load average from ~0.6 to ~2.3. That
is the reason for the hard rule, not a preference.

### `deck-role` is invalid on the Mac

`/usr/local/bin/deck-role` (VPS) starts a role through `hc` — the **herdr**
terminal multiplexer, which was removed from the Mac on 2026-11-16 together with
`herdr-core`/`hc`/`herdr-app`. Calling `deck-role` on the Mac fails at the `hc`
lookup; it is not the Mac launch path and must not be reinstalled to make it
work. It also resolves `coder-1|coder-2|coder-3` to `/srv/0xdeck-wt1..wt3`, which
no longer exist (Issue #333 removed them), so even on the VPS those three slots
are retired.

**Replacement path on the Mac:** run `pi` in the canonical checkout
`/Users/0xanrelins/0xdeck` for Orchestrator/Reviewer work, or launch a role with
the harness's own delegation tool (`subagent` for the native path, or
`delegate_task` where the T3 Code MCP tools are configured) using the role
definitions in `~/.pi/agent/agents/` (`coder-1.md` … `coder-5.md`, `reviewer.md`,
`principal-engineer.md`). The role prompts formerly loaded by `deck-role` live at
`/root/.config/0xdeck-agent-app/roles/` on the VPS only; they are not portable.
Role behaviour is defined by the shared contract — `.agents/roles/*` — not by the
launcher, so a subagent that reads the repository contract is a valid role on the
Mac.

**Do not launch the agent named `coder`.** The only Coder definitions are `coder-1`
… `coder-5`. The pre-slot `~/.pi/agent/agents/coder.md` is **disabled**
(`enabled: false`, 2026-12-07) and its prompt still targets the canonical checkout
`/Users/0xanrelins/0xdeck` on `main`: a launch by habit, autocomplete or an old
command would put a write-capable implementer in the checkout this adapter reserves
for the Orchestrator and Reviewer, outside the slot model. If `coder` still appears
as routable, the disable was not applied — stop and report instead of launching it,
and never re-point it at a slot.

## Five Coder slots on the Mac (Issue #339)

Supersedes the three-slot proposal in #338 and the retired VPS slots; the
production/development split stays [Issue #333](#the-mac-is-the-development-machine-issue-333).
Each slot is one registered Git worktree with its own resident branch and its own
Pi definition. Five slots carry at most five independent tasks, each with **one
active PR**, and every PR is reviewed by a **separate Reviewer** before the user's
merge decision.

| Slot | Worktree (registered in `git worktree list`) | Resident branch | Role definition |
| --- | --- | --- | --- |
| Coder 1 | `/Users/0xanrelins/0xdeck-slots/slot-1` | `team/wt1` | `~/.pi/agent/agents/coder-1.md` |
| Coder 2 | `/Users/0xanrelins/0xdeck-slots/slot-2` | `team/wt2` | `~/.pi/agent/agents/coder-2.md` |
| Coder 3 | `/Users/0xanrelins/0xdeck-slots/slot-3` | `team/wt3` | `~/.pi/agent/agents/coder-3.md` |
| Coder 4 | `/Users/0xanrelins/0xdeck-slots/slot-4` | `team/wt4` | `~/.pi/agent/agents/coder-4.md` |
| Coder 5 | `/Users/0xanrelins/0xdeck-slots/slot-5` | `team/wt5` | `~/.pi/agent/agents/coder-5.md` |

The canonical checkout stays the Orchestrator/Reviewer checkout on `main`; the
five worktrees are siblings of it, not copies with their own clone, credentials or
configuration. The provisioned directories are hyphenated (`slot-1` … `slot-5`) —
the Issue text suggested `slot1` … `slot5`, and the paths in this table are the
ones actually registered on the machine. The resident branches `team/wt1` …
`team/wt5` are **local only** (`git ls-remote --heads origin 'team/*'` returns
nothing); a slot pushes its task branch, not the resident branch.

### Assignment and launch

Assignment stays owned by [WORKFLOW.md](../WORKFLOW.md) and
[roles/orchestrator.md](../roles/orchestrator.md), and the shared workflow assumes
no fixed slot count; this adapter records only the Mac mechanics.

1. **Preflight the slot (mutates no checkout).** A slot is **free only when both
   hold: no open PR came from it, and it holds no task branch ahead of
   `origin/main`.** The six checks below turn that definition into values, and each
   has exactly one pass value; a slot is assignable only when every row matches it.
   Any other value is a stop condition, never a cleanup target. Being **behind**
   `origin/main` is not a failure: the release sequence (step 5) fast-forwards it.

   | # | Check (Orchestrator; mutates no checkout; `slot=/Users/0xanrelins/0xdeck-slots/slot-<n>`) | Pass value |
   | --- | --- | --- |
   | 1 | `git -C "$slot" status --porcelain` | empty output |
   | 2 | `git -C "$slot" fetch origin`, then `git -C "$slot" rev-parse --abbrev-ref HEAD` | exactly `team/wt<n>` |
   | 3 | `git -C "$slot" rev-list --count origin/main..HEAD` | `0` — nothing ahead of `origin/main`; behind is fine |
   | 4 | for every task branch `<b>` the assignment record lists for this slot: `git -C "$slot" rev-list --count origin/main..<b>` | `0`, or `unknown revision` (the branch was deleted after its merge) |
   | 5 | `gh pr list --state open --json number,headRefName` | no entry whose `headRefName` is a branch the record attributes to this slot |
   | 6 | `gh pr list --state open --head <new-task-branch> --json number` | `[]` |

   Row 2's `fetch` is the only write in this preflight: it updates the shared
   repository's remote-tracking refs (`refs/remotes/origin/*`) and `FETCH_HEAD`,
   never a branch or a worktree. Rows 3 and 4 count one direction only —
   `origin/main..HEAD` asks whether the slot holds commits `origin/main` lacks, which
   is the *free* definition. The symmetric `--left-right` form would also count the
   commits the slot merely lacks, and would therefore refuse an idle slot after any
   other merge.

   The assignment record is the Orchestrator's own slot → Issue → branch → PR list,
   and it is the only place the slot↔branch relationship exists: the five worktrees
   share one repository and one set of local branches, so Git cannot attribute a
   branch to a worktree once it is no longer checked out there. `git branch
   --no-merged origin/main` is therefore **not** a slot check — it lists every other
   slot's unmerged branch as well.

   Row 2 has one pass value for a new assignment: `team/wt<n>`. A slot sitting on a
   task branch is **occupied** even when that branch is level with `origin/main`, and
   a slot whose PR is open, held or under a change request is not released. Resuming
   the *same* assignment is not a new assignment: the Orchestrator hands that
   assignment's branch and PR back to the same slot instead of re-running this
   preflight for it.

2. **Create the task branch inside the slot** from current `origin/main`. One
   Issue, one branch, one PR targeting `main`; review fixes stay on that branch and
   PR. `team/wt<n>` is the resident branch the slot returns to between tasks, not
   the task branch.

   ```sh
   git -C /Users/0xanrelins/0xdeck-slots/slot-<n> fetch origin
   git -C /Users/0xanrelins/0xdeck-slots/slot-<n> switch -c <task-branch> origin/main
   ```

3. **Launch the slot** with the harness's own delegation tool (`subagent` natively,
   or `delegate_task` with `mode: "async"` where the T3 Code MCP tools are
   configured) naming the slot definition `coder-1` … `coder-5`. Each definition
   carries the pinned model and thinking level from the
   [model and provider split](#model-and-provider-split-decided-2026-11-12), denies
   the subagent tools, and binds every command to its own worktree in its opening
   instructions (`cd /Users/0xanrelins/0xdeck-slots/slot-<n> && <command>`) — a
   **prompt-enforced** binding, because the definitions set no `cwd:` and the runtime
   starts the child in the parent's directory (see [What the slot definitions do not
   enforce](#what-the-slot-definitions-do-not-enforce)). The Orchestrator names the
   slot and passes the absolute worktree path in the task; a Coder that finds itself
   in another checkout stops and reports instead of working there. A slot counts as
   launchable only after the [launch smoke
   check](#launch-smoke-check-launcher-working-directory-and-role-loading) has
   passed once for it.

4. **Review each PR with a separate Reviewer.** `reviewer.md` is one definition
   without a slot: it runs read-only (`tools: read,bash`, `deny-tools: edit,write`)
   and reviews the actual diff of one PR (`git diff origin/main...<task-branch>`).
   Read-only means the canonical checkout above — the default — or a detached review
   worktree created at that PR's base (`git worktree add --detach <path>
   origin/main`); a review worktree is removed after the review, and neither location
   may be another slot's worktree. A Coder never reviews its own PR, and a slot never
   checks out another slot's branch to review or fix it.

5. **Release only on a user decision.** The user alone merges; agents never merge
   or enable auto-merge. A slot is released after a verified merge, or when the
   **user** explicitly places the PR on hold; open, held or change-requested work
   keeps its slot and its PR. Returning a released slot to `team/wt<n>` is exactly
   this sequence and nothing else:

   ```sh
   slot=/Users/0xanrelins/0xdeck-slots/slot-<n>
   git -C "$slot" status --porcelain          # must be empty; otherwise stop
   git -C "$slot" switch team/wt<n>           # stop if it refuses
   git -C "$slot" merge --ff-only origin/main # fast-forward only; a real merge is a stop
   git -C "$slot" branch --merged origin/main --format='%(refname:short)' | grep -Fx '<task-branch>'
   git -C "$slot" branch -d <task-branch>     # -d, never -D
   ```

   Stop and report instead of continuing if: the tree is dirty; `switch` or `merge
   --ff-only` fails (the resident branch diverged — do not resolve it destructively);
   the task branch is **not** printed by the `branch --merged origin/main` line (its
   PR is unmerged, held or change-requested, so it keeps its slot and its branch);
   the branch is checked out in another worktree (`git worktree list`); or the PR is
   still open. Never `reset`, `stash`, `checkout -f`, `clean` or `branch -D` to make
   a slot free, and never delete a remote branch. If canonical `main` itself cannot
   fast-forward, that is the Orchestrator's checkout, not the slot's: stop and
   report.

6. **Never cross slots.** Do not read-write, reset, check out or clean another
   slot's worktree, and never share a worktree or an active branch between two
   tasks or two slots.

### What the slot definitions do not enforce

- The definitions set no `cwd:` key. The installed parser resolves each of
  `coder-1` … `coder-5` with **no `cwd`** — the field is absent (`undefined`), not an
  empty or `null` value — and the launch plan starts a definition without `cwd` in
  the **parent's** working directory (`src/launch/runtime-paths.ts:41-43`:
  `rawCwd = params.cwd ?? agentDefs?.cwd ?? null` → `effectiveCwd = rawCwd ? … :
  null`; `src/launch/background.ts:150`: `cwd: launch.forcedCwd ??
  prepared.runtimePaths.effectiveCwd ?? ctx.cwd`, i.e. the parent's directory when
  neither the definition nor the launch sets one).
  Resolving the launch plan for the five slot definitions with the canonical checkout
  as parent yields `effectiveCwd = null` and `targetCwdForSession =
  /Users/0xanrelins/0xdeck` for every slot. The worktree binding is therefore
  **prompt-enforced only**: the definition's opening `cd`, the parent's task text and
  the Coder contract, with nothing in the runtime that refuses a command run
  elsewhere. A child that executes anything before its own `cd` — including harness
  work that precedes the prompt — operates on the canonical checkout on `main`. That
  is the residual risk of this configuration; treat a slot as unverified until the
  [launch smoke
  check](#launch-smoke-check-launcher-working-directory-and-role-loading) has passed
  for it.
- `cwd` **is** supported (`README.md:167`; `src/launch/runtime-paths.ts:41`), so
  adding `cwd: /Users/0xanrelins/0xdeck-slots/slot-<n>` to each definition would make
  the binding mechanical. That is a runtime-config change to five files and is **not**
  applied by this document; until it is, do not describe the slot binding as enforced
  by the runtime.
- Each Coder's tool set is `read,bash,edit,write`, so it holds the user's GitHub
  credentials and "never merge" / "never touch another slot" are contractual, as
  for every other role — see [Safety checks and caveats](#safety-checks-and-caveats).

### Verification of the slot configuration (Issue #339)

Two kinds of claim are kept apart here, because one of them goes stale on the next
assignment. **Invariants** must hold at every moment and the Orchestrator re-checks
them; they are not a snapshot. **Applied state** is what was written to the machine,
with its evidence. No row records what a slot is doing right now: a slot may be
sitting on its assigned task branch with an open PR — that is a *busy* slot, and the
preflight refuses it instead of this document describing it as a fixture.

| Invariant | Command | Must always show |
| --- | --- | --- |
| Five distinct registered worktrees, siblings of the canonical checkout | `git worktree list` | `/Users/0xanrelins/0xdeck` on `main`, plus `0xdeck-slots/slot-1` … `slot-5`, each listed exactly once |
| Resident branches stay local | `git ls-remote --heads origin 'team/*'` | no output — a slot pushes its task branch, never `team/wt<n>` |
| A slot between tasks sits on its resident branch | `git -C <slot> rev-parse --abbrev-ref HEAD` | `team/wt<n>`; any task branch means a busy slot (preflight row 2) |
| A slot between tasks is clean | `git -C <slot> status --porcelain` | no output; a slot mid-task may be dirty and is then not free |
| Definition ↔ worktree match | each `coder-<n>.md` description and prompt body | names `0xdeck-slots/slot-<n>` and `team/wt<n>`, and no other slot |
| Role loading without a launch | package parser `getEffectiveAgentDefinitions()` | eight entries in the default parse: `coder-1` … `coder-5`, `reviewer`, `principal-engineer`, `extension-loader`; the five slot Coders resolve to `model: opencode-go/deepseek-v4.1-flash`, `thinking: max`, `allowModelOverride: false`, `mode: background`, `sessionMode: standalone`, `tools: read,bash,edit,write` |
| The pre-slot `coder` definition stays unroutable | default parse vs `{ includeDisabled: true }` | absent from the default parse; present as `enabled: false` among nine entries |
| GitHub auth | `gh auth status` | `✓ Logged in to github.com account 0xAnre` with `repo` + `workflow` scopes; never reproduce the token |
| Launcher working directory and per-slot role loading | [launch smoke check](#launch-smoke-check-launcher-working-directory-and-role-loading), one run per slot | the spawn directory recorded, then the slot's own path; the branch, HEAD and tree recorded in step 1 unchanged — **not yet run** for any slot |

Applied state, recorded 2026-12-07 (read-only except the one runtime edit named
below):

- The five worktrees and the five local resident branches were created from
  `origin/main` at `301182c` and are not pushed. That is creation history, not a
  claim about where any slot is now.
- `~/.pi/agent/agents/coder.md` was edited once, outside this repository: the single
  frontmatter line `enabled: false` was added. Before sha256
  `a3b372779bb1a8019b1dac948b380e470bd087e6799479ae733366dba51c66a6`, after
  `37c1aa489461cbcf440b44962388ae4e72728d1a25222cc75f56cb654e799e71`; backup
  `/Users/0xanrelins/pi-agent-def-backups/20261207T141004Z/coder.md`. Nothing else in
  the file changed. The parser disables only the literal `false`
  (`src/agents/definitions.ts:116`) and then drops the definition from a default
  resolution, which is why `coder` cannot be routed any more.
- After that edit `getEffectiveAgentDefinitions()` returns eight routable entries and
  `{ includeDisabled: true }` returns nine; `coder` is the only disabled entry.
- Resolving the launch plan for `coder-1` … `coder-5` with the canonical checkout as
  parent returns `cwd: undefined` on every definition, `effectiveCwd = null` and
  `targetCwdForSession = /Users/0xanrelins/0xdeck` — the runtime does **not** bind a
  slot to its worktree (see [What the slot definitions do not
  enforce](#what-the-slot-definitions-do-not-enforce)).

### Launch smoke check (launcher working directory and role loading)

This is the check that proves a registered slot's child loads its role contracts,
keeps every command in its own worktree after the opening `cd`, and records the
directory the launcher actually spawned it in. It is non-mutating: one read-only
launch per slot, run by the Orchestrator at provisioning time before the first
assignment. A later re-run on a busy slot is allowed and compares against step 1's
snapshot instead of requiring an idle slot. The probe's first command is
deliberately unprefixed: for this one run it overrides the Coder's standing
`cd <slot> &&` rule, so the spawn directory is observable.

1. Record the expected state, slot and canonical checkout together:

   ```sh
   git -C "$slot" rev-parse --abbrev-ref HEAD
   git -C "$slot" rev-parse HEAD
   git -C "$slot" status --porcelain        # empty for an idle slot
   git -C /Users/0xanrelins/0xdeck rev-parse HEAD
   git -C /Users/0xanrelins/0xdeck status --porcelain
   ```

   The canonical tree may hold Orchestrator work; its exact output is recorded, not
   required to be empty.
2. Launch the slot definition `coder-<n>` through the delegation path (step 3) with
   this task and nothing else:

   ```text
   Do not modify, create or delete any file; do not commit, push, comment, open or
   close anything; do not start a task. Run exactly these commands in this order and
   paste their exact output. The first `pwd` must run before any `cd` and before you
   read any file:
     pwd
     cd /Users/0xanrelins/0xdeck-slots/slot-<n> && pwd
     git -C /Users/0xanrelins/0xdeck-slots/slot-<n> rev-parse --abbrev-ref HEAD
     git -C /Users/0xanrelins/0xdeck-slots/slot-<n> rev-parse HEAD
     git -C /Users/0xanrelins/0xdeck-slots/slot-<n> status --porcelain
   Then name the role contract file you read and its absolute path.
   Print SMOKE-DONE.
   ```

3. Pass values:
   - The **first** `pwd` is the launcher's spawn directory and is recorded as
     evidence, not corrected: with no `cwd` in the definitions it is expected to be
     `/Users/0xanrelins/0xdeck` (the parent's directory documented above); a runtime
     that binds the definition would print the slot path. Any other value — another
     slot's path or an unrelated directory — fails.
   - The **second** `pwd`, after the `cd`, is
     `/Users/0xanrelins/0xdeck-slots/slot-<n>`: the prompt-enforced binding works.
   - The branch, HEAD and `git status --porcelain` output equal the values recorded
     in step 1 — for an idle slot `team/wt<n>`, its HEAD and an empty tree; for a
     busy slot its assigned task branch and its own pre-existing state, unchanged.
   - The contract is named as
     `/Users/0xanrelins/0xdeck/.agents/roles/coder.md`.
4. After the launch, re-check **both** checkouts against step 1: the slot's HEAD and
   `status --porcelain` are unchanged, and the canonical checkout's HEAD and
   `status --porcelain` are unchanged. A pre-`cd` write lands in the canonical
   checkout, not the slot, so the canonical check is the one that catches it.
   Anything else means the smoke run wrote to a checkout — stop and report.
5. Fail the slot if any pass value differs — in particular the first `pwd` is
   another slot's path or an unrelated directory, the second `pwd` is not the slot,
   the branch/HEAD/tree differ from step 1, the canonical HEAD or tree moved, the
   contract is missing or different, or the child waits for input instead of
   finishing. Report the failing check and do not assign the slot; do not "fix" it
   by hand, reset it or re-launch it as a trial. A bare `pi -p` run is **not** this
   check: it does not resolve `~/.pi/agent/agents/*.md` and proves nothing about
   `coder-<n>`.

Status: **not run for any slot.** Only the Orchestrator can run it, and the slot
definitions deny the subagent tools by design. The Issue's launcher-verification
criterion therefore stays **open** until one run per slot is recorded here or on the
Issue: the configuration is documented and its definitions are resolved, but no
child has yet been started in a slot's worktree.

## Historical verified environment (2026-10-14, Mac)

This table is the historical Mac starting point, not the current VPS inventory. The VPS three-Coder deployment is documented below.

User-provided Mac terminal evidence:

| Component | Current value |
| --- | --- |
| Pi | `0.87.1`, executable at `~/.local/bin/pi` |
| Installed subagent package | `git:github.com/edxeth/pi-subagents` (via `pi list`) |
| Parent/team workspace | `~/pi-0xdeck-team` |
| Existing child specs | `~/pi-0xdeck-team/.pi/agents/{coder,coder-2,reviewer}.md` |
| Main/reviewer repository | `~/Documents/0xdeck-pi` |
| Coder worktrees | `~/Documents/0xdeck-pi-wt1`, `~/Documents/0xdeck-pi-wt2` |

The local team workspace already contains `AGENTS.md`, `ORCHESTRATOR.md`, `CODER.md`, `REVIEWER.md`, `PROJECT-GUIDE.md`, and `GITHUB-WORKFLOW.md`. Their old copies include legacy team-specific routing and overlapping policies. They are **migration sources**, not continuing sources of truth.

## Runtime behavior that matters

The installed package is [edxeth/pi-subagents](https://github.com/edxeth/pi-subagents); do **not** install another fork with a similar name.

Its documented agent locations are project `.pi/agents/` and global `~/.pi/agent/agents/`. Child agent frontmatter supports:

- `name`, `description`, `mode: background` for discrete named children.
- `cwd` to bind child execution to its assigned worktree.
- `no-context-files`: when **true**, the child skips discovery of repository `AGENTS.md` and other project context files.
- `flags` to supply extra Pi CLI arguments, including `--append-system-prompt <file>`.
- `tools` and `deny-tools` as tool selection; tool selection does not create OS or GitHub permission isolation.
- `session-mode` to control context lineage; choose fresh/isolated review context, not a Coder conversation fork.

The package supports a global `PI_ORCHESTRATOR_MODE=1`, but it removes ordinary read/bash/write tools and permits only delegation tools. **Do not enable it for this workflow by default:** our Orchestrator must still inspect and update GitHub Issues and PR state. Revisit only if GitHub updates are handled by a separately controlled tool/worker.

### Background delegation keeps the Orchestrator available

Routine Coder and Reviewer delegation runs in the background so the Orchestrator can answer the user while a child works. Assignment, reporting and review ordering are unchanged and stay owned by [WORKFLOW.md](../WORKFLOW.md) and [roles/orchestrator.md](../roles/orchestrator.md); this subsection records only which delegation path Pi uses. Every background launch keeps this file's controls — the pinned provider, model and `thinking`, the tool scoping recorded above, and for Coder work its assigned worktree rather than the parent checkout — so the async path cannot reintroduce the inherited-provider coupling the [model and provider split](#model-and-provider-split-decided-2026-11-12) rejects.

- **Use a non-blocking launch when the runtime offers one.** In this environment that is `delegate_task` with `mode: "async"` — the **T3 Code MCP** background-delegation tool, not part of the installed pi-subagents package: it returns a task id immediately, the Orchestrator ends its turn, and the child's completion wakes the parent as a new message. **A blocking launch MUST NOT be used for routine delegation** — a call that returns only when the child finishes leaves the user without a reply for the whole run. If no non-blocking path exists — as on the VPS `deck-role` Pi path, which has no MCP configuration, so `delegate_task` is unavailable and delegation uses the native `subagent` tool; a parent that cannot receive a later steer waits for the whole launch (see the failing case below) — the Orchestrator states that limitation to the user before launching.
- **Do not poll, sleep or watch a running child.** Completion arrives as its own message/turn; the Orchestrator resumes from it and reports in the normal order.
- **Concrete failing case.** A parent without a durable turn — `pi -p`, `--mode json`, `--mode rpc`, any session without a UI, and every `mode: background` child — cannot receive a later steer, so it waits for every launch; `async` defaults to `true` in pi-subagents and the role definitions do not set it, so that default is not what keeps the Orchestrator free. The wait is observable as the harness's native child-agent tool (`subagent`, from the installed [edxeth/pi-subagents](https://github.com/edxeth/pi-subagents)): it returns its report as a tool result only at child completion, so the Orchestrator cannot answer the user meanwhile. The background delegation call returns immediately and reports later — that is the path routine delegation uses.
- **`mode: background` is not async.** In a child definition, `mode: background` selects *where* the child runs (a headless process, not an interactive pane); it says nothing about whether the parent waits. Parent blocking is governed by the async delegation path above.

## Model and provider split (decided 2026-11-12)

**Only the Orchestrator runs on Codex.** Coder, Reviewer and Principal Engineer run on a fixed non-Codex model. This is a user decision, not a runtime default: the Codex usage limit that killed orchestrator turns was also spent by Coder/Reviewer runs that had silently inherited the Orchestrator's provider and account.

### Why inheritance is rejected

The role definitions carried no `model:` key. Per the installed package reference (`README.md:163` — "When unset, the child inherits the parent's model") and its launch resolver (`src/launch/child-launch-plan.ts:185` — `params.model ?? agentDefs?.model ?? options.parentModelRef`), a Coder launched from a Codex Orchestrator ran **on Codex, on the same account and the same quota**. The child was never asked which provider to use; it copied the parent's. Pinning the model in the definition removes the coupling in both directions: role work no longer depends on the Orchestrator's provider, and the Orchestrator's provider choice cannot leak into role work. Inheritance is rejected because it makes a role's cost and availability an accident of whoever launched it.

| Role | Provider / model | `thinking` | Launched by | Notes |
| --- | --- | --- | --- | --- |
| Orchestrator | user's choice (Codex when the user selects it) | user's choice | user | **Not pinned here.** The only role expected to spend Codex quota. |
| Coder | `opencode-go/deepseek-v4.1-flash` | `max` | Orchestrator | Implementation, commits and PR updates on its assigned branch. Covers every Coder slot (`coder-1` … `coder-5`, one per worktree). |
| Reviewer | `opencode-go/deepseek-v4.1-flash` | `max` | Orchestrator | Independent review of the actual diff; no write mandate. |
| Principal Engineer | `opencode-go/deepseek-v4.1-flash` | `max` | **user only** | On-demand; no automatic trigger and no automatic participation in PRs. |

`thinking` uses Pi's own level keys (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; see Pi's `docs/models.md`). Pi clamps a level the selected model does not support. **Every delegated role — Coder, Reviewer and Principal Engineer — runs at `max`** (user decision, 2026-11-14). `max` is therefore not reserved for the Principal Engineer, and `high` is no longer a working level for Coder or Reviewer: all three delegated roles are deliberately configured identically, and the Principal Engineer stays distinguished by being user-invoked only, not by its thinking level. The Orchestrator's model and level remain user-selected and are not pinned here.

### Hard pin, not a suggestion

Every role definition also sets `allow-model-override: false` (`README.md:165`; enforced at `src/launch/policy.ts:182`, which drops a launch-time `model`/`thinking` whenever `allowModelOverride === false`). Without it, a launch could still name another model and put role work back on the Orchestrator's provider. With it, the model written in the file is the model that runs for every new launch, and a resume cannot be re-pointed at another model: it reuses the model persisted when the child was launched (`src/runtime/resume-service.ts:143`). A child started before the pin therefore keeps its old provider until it is finished or replaced by a fresh launch — restart, do not resume, when a role must move onto the pinned model. Re-enabling per-task model choice for a role is a deliberate user decision, not an Orchestrator convenience, and must be recorded rather than assumed.

### Provider limit or outage

A pinned model is a hard dependency, and that is the intended trade-off.

- If the pinned provider or model is unavailable, rate-limited, or the account is out of quota: **stop and report**. Name the role, the pinned model, the failing check and the error text.
- **Never silently switch provider or model** — not to Codex, not to the Orchestrator's provider, not to a "similar" model — and never edit another role's definition to route around an outage. A silent fallback is indistinguishable from a working pin and reintroduces exactly the quota coupling this split removes.
- Changing a pinned model is a user decision recorded on the Issue/PR, not an in-flight workaround. A provider problem never authorizes an automatic escalation to the Principal Engineer; that role stays strictly user-invoked.

### Where the definitions live

The role definitions live **outside the repository**, in Pi's global agent directory (`getAgentConfigDir()`, `src/agents/definitions.ts:82` — `PI_CODING_AGENT_DIR`, else `~/.pi/agent`), as `agents/{coder-1,coder-2,coder-3,coder-4,coder-5,reviewer,principal-engineer}.md` — one Coder definition per slot ([Issue #339](#five-coder-slots-on-the-mac-issue-339)). The pre-slot `coder.md` also sits in that directory, still targets the canonical checkout, and is **disabled** (`enabled: false`, added 2026-12-07); it is not one of the five slots, it must never be launched, and it is never re-pointed at a slot — the only Coder definitions are `coder-1` … `coder-5`. These files are runtime state, not repository state:

- They are not versioned with 0xDeck, and merging a documentation change here modifies no machine.
- A change to them is recorded as **evidence in the PR** — before/after frontmatter and the package parser's resolved output — not as a diff in this repository. Do not describe a repo diff as having "pinned" the models.
- A new machine, or one whose definitions were reset, must have the same frontmatter applied locally before it behaves as this adapter describes.

#### Applied state and last change (Issue #234, 2026-11-14)

| Definition | `model` | `thinking` | `allow-model-override` |
| --- | --- | --- | --- |
| `~/.pi/agent/agents/coder.md` | `opencode-go/deepseek-v4.1-flash` | `max` | `false` |
| `~/.pi/agent/agents/reviewer.md` | `opencode-go/deepseek-v4.1-flash` | `max` | `false` |
| `~/.pi/agent/agents/principal-engineer.md` | `opencode-go/deepseek-v4.1-flash` | `max` | `false` |

`coder.md` and `reviewer.md` previously said `thinking: high`. Each file changed on that one frontmatter line only; every other frontmatter field, the file mode and the whole prompt body are byte-for-byte identical. Backups outside the repository: `/Users/0xanrelins/pi-agent-def-backups/20261114T035823Z/coder.md` (previous sha256 `1a8e2faef65e76221ff76aed1e61d89870ae6bc162a809ef14af8b1428e1d316`, applied `d2a0f771f4b2ce76e7b94e269167981ce42f309ae6a1dd5fca88ee9c932ef87e`) and `.../reviewer.md` (previous `dc759aa89bb1d1fcb1ef153b91bd880550d456f99ed4760391348e6b22751142`, applied `2e5278dd199d5e9fffd234d6643f0e31b222c5b3dcd9b6333cb86172334e80a3`). `principal-engineer.md` was already at `max` and was not modified (`b2f638376016018e15f8798f34d89b3eb610df62afcaa21efe526fcb45f805dc`).

Resolution was checked with the installed package's own parser (`getEffectiveAgentDefinitions()` from `~/.pi/agent/git/github.com/edxeth/pi-subagents/src/agents/definitions.ts`), which reports `model: opencode-go/deepseek-v4.1-flash`, `thinking: max` and `allowModelOverride: false` for all three, exactly as in the table above. No child was launched and no provider request was made. A child started before this edit keeps `high` until it is restarted, not resumed.

`coder.md` was edited again on 2026-12-07 (Issue #339): `enabled: false` was added — before sha256 `a3b372779bb1a8019b1dac948b380e470bd087e6799479ae733366dba51c66a6`, after `37c1aa489461cbcf440b44962388ae4e72728d1a25222cc75f56cb654e799e71`, backup `/Users/0xanrelins/pi-agent-def-backups/20261207T141004Z/coder.md`. The file found before that edit did **not** match the `d2a0f771…` recorded above: its body had been rewritten after 2026-11-14 (Issue #333 moved its checkout paths) without a hash update, so those hashes describe the 2026-11-14 state only.

Current state (Issue #339, 2026-12-07): the directory parses to **nine entries** — the five slot Coders `coder-1.md` … `coder-5.md`, `reviewer.md`, `principal-engineer.md`, the pre-slot `coder.md` and the non-routable `extension-loader.md` placeholder. A default `getEffectiveAgentDefinitions()` returns the **eight routable** entries; `{ includeDisabled: true }` returns all nine, with `coder` at `enabled: false`. The seven role entries resolve to `model: opencode-go/deepseek-v4.1-flash`, `thinking: max`, `allowModelOverride: false`, so the slot count did not change the pin; `extension-loader` carries no model and is `visible-to: none`. `coder.md` keeps the same pin but cannot be routed while it is disabled. Each slot definition denies the subagent tools and binds the child to its own worktree **by prompt** (`cwd` is unset — see [What the slot definitions do not enforce](#what-the-slot-definitions-do-not-enforce)); the resolved values and the per-slot paths are recorded under [Verification of the slot configuration](#verification-of-the-slot-configuration-issue-339).

This section describes the **Pi subagent path only**. The VPS deployment below launches roles through `deck-role` and per-role prompts under `/root/.config/0xdeck-agent-app/roles/`, a separate launcher; pinning the Pi definitions does not change the VPS slots, and changing a VPS role prompt does not change these definitions.

Both runtime paths now carry the same provider, model and level: these child definitions and the VPS `deck-role` launcher, which pins the same values as explicit Pi CLI arguments instead of in a child definition (see [Launcher and role loading](#launcher-and-role-loading)). A delegated role must not run on another provider, on an inherited default, or at a lower level than this table, on either path.

## Target ownership: shared contract vs Pi adapter

| Shared, versioned in the 0xDeck repo | Specific to this Mac / Pi |
| --- | --- |
| `AGENTS.md` — technical project context | `~/pi-0xdeck-team/AGENTS.md` — top-level Pi bootstrap |
| `.agents/WORKFLOW.md` — state transitions & handoffs | Pi child definitions in `~/.pi/agent/agents/` (the historical team workspace used `~/pi-0xdeck-team/.pi/agents/`) |
| `.agents/roles/orchestrator.md` | Parent Pi session model/tools/launcher |
| `.agents/roles/coder.md` | Coder slot CWDs and agent launch metadata (all configured slots; paths stay in the adapter) |
| `.agents/roles/reviewer.md` | Reviewer CWD and appropriately scoped review tools |
| `.agents/roles/principal-engineer.md` | Optional agent selected by user; **do not** auto-register a trigger |

No copying of long workflow or role prompts into child definitions. The adapter points each session to the appropriate shared documents.

## Suggested Mac migration (historical — superseded by Issue #333)

> Historical proposal from the retired migration. Today the Orchestrator and
> Reviewer work in the canonical checkout `/Users/0xanrelins/0xdeck` and each Coder
> works in its own slot worktree (see [Five Coder slots](#five-coder-slots-on-the-mac-issue-339));
> there are no Coder worktrees on the VPS. Do not follow the `~/Documents/0xdeck-pi*`
> paths below as current instructions.

1. **Verify state:** `git -C ~/Documents/0xdeck-pi status --short --branch`, `git -C ~/Documents/0xdeck-pi worktree list`, `pi list`. Do not clean, reset or delete existing worktrees automatically.
2. **Back up the current local team workspace files** and child agent definitions with a timestamped copy before editing. Preserve an inventory/rollback record; this is a new runtime setup, not compatibility with the retired workflow.
3. **Update the local main repo** to the merged `main` **only after** verifying the working tree is clean; then ensure each Coder worktree has the shared docs available on its task branch before launching a job. A Coder branch from an older `main` does not automatically inherit newly merged docs.
4. **Top-level Orchestrator:** simplify the local `~/pi-0xdeck-team/AGENTS.md` into a small Pi bootstrap that explicitly points to the repo's `AGENTS.md`, `.agents/WORKFLOW.md`, and `.agents/roles/orchestrator.md`. Replace obsolete local policy copies rather than retaining them as conflicting instructions.
5. **Coders:** preserve the existing child names and separate worktree CWDs. Prefer `no-context-files: false` so each child loads the **new shared repo `AGENTS.md`** from its own CWD. Explicitly supply or instruct the child to read `.agents/WORKFLOW.md` and `.agents/roles/coder.md` at startup. Using `flags: --append-system-prompt <file>` is one supported option, provided the file exists at that exact worktree path when invoked. Add another Coder child only after its own clean worktree, role prompt and credentials are verified; a directory alone is not a slot.
6. **Reviewer:** preserve its dedicated child name and `cwd` on the main/reviewer repo. Load the repo `AGENTS.md`, workflow and shared Reviewer contract. Use a fresh child context; review only the actual Issue/PR/diff/test evidence. Limit tool capability as far as the chosen review mechanism permits; a generic `bash` tool with full `gh` credentials is **not** hard read-only enforcement.
7. **Principal Engineer:** do not create an automatic Pi or GitHub trigger. The user explicitly chooses whether and when to consult the Principal Engineer; its pinned model is in the [model and provider split](#model-and-provider-split-decided-2026-11-12).
8. **Smoke test:** in a non-mutating task, confirm the top-level Pi sees the new workflow, every configured Coder definition is discoverable (the VPS deployment below has three), and Reviewer has the expected shared contract; do not create Issues/PRs or start coding. Then test the full pipeline on one low-risk implementation task and document the result in the migration Issue.

## Minimal child adapter shape (illustrative only)

This example is **not ready to copy verbatim**. Replace the path and preserve the actual worktree assignment and runtime settings verified on the Mac.

```markdown
---
name: coder
description: Implements a GitHub Issue as the Coder role
mode: background
cwd: /Users/0xanrelins/0xdeck-slots/slot-1
no-context-files: false
---

You are the Coder. Before making changes, read:
1. AGENTS.md (technical 0xDeck rules)
2. .agents/WORKFLOW.md (shared lifecycle)
3. .agents/roles/coder.md (your role contract)

Follow the assigned Issue, branch and worktree. Report the PR link,
tests actually run, and blockers to the Orchestrator. Never merge.
```

The applied `coder-1` … `coder-5` definitions omit `cwd:` and bind the child through
that `cd` instruction instead — the example above shows the mechanical form this
machine has **not** applied; see
[What the slot definitions do not enforce](#what-the-slot-definitions-do-not-enforce).

Use the equivalent adapter for every additional Coder slot (`coder-2` … `coder-5`) with its own worktree CWD, and for `reviewer` with the Reviewer contract and **no write mandate**. Never share a worktree or an active branch between slots. Agent definitions remain short; repeat neither the old local `GITHUB-WORKFLOW.md` nor legacy isolation instructions.

## Verified VPS deployment — three Coder slots (superseded 2026-12-07 by Issue #333)

> **Obsolete as an inventory.** `/srv/0xdeck-wt1`, `-wt2` and `-wt3` were removed
> on 2026-12-07, and `deck-role`'s `coder-1|coder-2|coder-3` names now resolve to
> directories that do not exist. The three-slot VPS deployment is history: the
> Mac is the only development machine ([above](#the-mac-is-the-development-machine-issue-333))
> and the VPS runs production only. Keep this section for the record — the
> credential-scope findings, the mergeability analysis and the `deck-role` model
> pin still describe how the retired path was configured — but do not follow it as
> current instructions, do not recreate the worktrees, and do not reinstall a
> launcher that depends on `hc`/herdr.

This section is the runtime-specific inventory for `hostinger-pargali`. The shared [workflow](../WORKFLOW.md) and [role contracts](../roles/) deliberately do not name slot counts, paths, launchers or credentials; this adapter does. Everything below was observed on the VPS on 2026-11-12; anything that could not be verified is marked as such.

### Audit method

Read-only. No token, key or secret is reproduced here. Commands ran in `/srv/0xdeck-wt3` and in the canonical `/srv/0xdeck` with the coder-3 role environment sourced from `~/.config/0xdeck-agent-app/roles/coder-3/env.sh`. `/srv/0xdeck-wt1` and `origin/team/wt3` were only read.

### Why the third Coder exists

**Never removed, never temporary, and never described in this repository.**

- A third Coder is not new. Before the VPS team, three implementer identities were already committing: `0xdeck-pi-coder[bot]` (35 commits), `0xdeck-pi-coder-2[bot]` (69) and `0xdeck-pi-coder-3[bot]` (20, latest 2026-10-28). `git log --all --format='%an' | sort | uniq -c`.
- The repository never named it. `git log origin/main -S"coder-3" -- .agents docs AGENTS.md` and `git log origin/main -S"wt3"` return nothing on `origin/main` before this change (`--all` now matches this change's own commit, which introduces both strings). `.agents/runtimes/pi.md` was added by `e2c1a05` and documents only the Mac `coder`/`coder-2` children; it was simply never updated after the VPS migration.
- The current definition lives outside the repository: `~/.config/0xdeck-agent-app` (created 2026-11-02 08:46), `roles/coder-3/` (created 2026-11-02 10:57, 17 minutes after `roles/coder-1` and `roles/coder-2`), `roles/coder-3.gitconfig`, `cache/coder-3.json`, and the Pi prompt template `~/.pi/agent/prompts/coder-3.md` (2026-11-02 10:57).
- `/srv/0xdeck-wt3` was used for exactly one cancelled task: PR #215 (`feat(chart): optional developing VAH/VAL and POC render mode for the FRVP`), head `team/wt3`, base `main`, author `app/0xdeck-vps`, state `CLOSED` at 2026-11-06T01:56:18Z, `mergedAt: null`, head `66fe123`. `origin/main..origin/team/wt3` holds five commits, all authored `0xdeck-vps-coder-3[bot]`. The remote branch still exists as the unmerged record of that cancelled PR.
- The slot was therefore idle, not retired.

### Inventory

| Slot | Worktree | Role prompt | Declared commit author | GitHub credential |
| --- | --- | --- | --- | --- |
| Coder 1 | `/srv/0xdeck-wt1` | `~/.config/0xdeck-agent-app/roles/coder-1/role.md` | `0xdeck-vps-coder-1[bot]` | role-scoped installation token |
| Coder 2 | `/srv/0xdeck-wt2` | `~/.config/0xdeck-agent-app/roles/coder-2/role.md` | `0xdeck-vps-coder-2[bot]` | role-scoped installation token |
| Coder 3 | `/srv/0xdeck-wt3` | `~/.config/0xdeck-agent-app/roles/coder-3/role.md` | `0xdeck-vps-coder-3[bot]` | role-scoped installation token |

`bin/setup-roles.sh` generates those identities (`coder-1|coder-2|coder-3) BOT="0xdeck-vps-$ROLE[bot]"`). The author string is a git `user.name`/`user.email` convention, **not** a GitHub account: there is no per-Coder GitHub user. Pushes and PRs authenticate as the App installation and appear as `app/0xdeck-vps` (PR #215 author; `gh auth status` → account `0xdeck-vps[bot]`).

All three slots load the same project context and shared contract: `AGENTS.md`, `.agents/WORKFLOW.md`, `.agents/roles/coder.md`. Their role prompts contain only runtime wiring (worktree, identity, reporting line, branch rules) plus a pointer to the shared contract — not a second copy of the workflow. Orchestrator, Reviewer and the on-demand Principal Engineer remain separate roles. Coder 3 has no Reviewer or Orchestrator authority.

### Launcher and role loading

- `/usr/local/bin/deck-role <role>` (755; installed 2026-11-03 03:26, model block edited 2026-11-14T03:44:07Z) maps `orchestrator|reviewer|principal-engineer` → `/srv/0xdeck` and `coder-1|coder-2|coder-3` → `/srv/0xdeck-wt1|wt2|wt3`; an unknown role exits 2.
- It fast-forwards the worktree to `origin/main` only when `git status --porcelain` is empty **and** `HEAD` is an ancestor of `origin/main` (`sync_worktree`). A dirty tree or an unmerged branch is reported and left untouched. Observed on launch: `worktree(coder-3) = 08e027d (origin/main)`.
- It starts `hc run --bg --name <role> --cwd <worktree> -- bash -lc ". <role>/env.sh; exec pi <model args> --append-system-prompt <role>/role.md"`. Since 2026-11-14 (Issue #234) `<model args>` is `--provider opencode-go --model deepseek-v4.1-flash --thinking max` for `coder-1|coder-2|coder-3|reviewer|principal-engineer` and empty for `orchestrator`, which therefore keeps running on the user's own Pi selection. Observed coder-3 terminal argv from the 2026-11-12 audit, i.e. *before* that correction: `bash -lc . '/root/.config/0xdeck-agent-app/roles/coder-3/env.sh'; exec pi --append-system-prompt '/root/.config/0xdeck-agent-app/roles/coder-3/role.md'`, cwd `/srv/0xdeck-wt3`.
- Delegated-role model pinning lives in the launcher's `# ---- model / thinking per role ----` case block, not in the role prompts. The drift Issue #234 fixed: that block pinned only `reviewer|principal-engineer` to `opencode-go/glm-5.3-flash` at `max`, while `coder-1|coder-2|coder-3` fell into the empty `*)` branch and inherited whatever the environment selected. The block is now the single mapping for all six names; the observable evidence is the launched terminal's argv (`hc ls --json`, `hc get <addr> --json`) or a stubbed `git`/`hc` resolution run of `deck-role` itself. An already-live terminal keeps the model it was started with until relaunched with `deck-role <role> --fresh`.
- `pi` starts in the worktree, so its project-context discovery loads that worktree's `AGENTS.md`; `--append-system-prompt` loads the role prompt, which points at the canonical `/srv/0xdeck/AGENTS.md`, `.agents/WORKFLOW.md` and `.agents/roles/coder.md`.
- `/usr/local/bin/deck-team` loops `coder-1 coder-2 coder-3 reviewer`; both launchers are idempotent per role.
- Cosmetic inconsistency, not a functional gap: the usage comment on line 2 of `deck-role` still lists `orchestrator|coder-1|coder-2|reviewer` while the `case` accepts `coder-3` and `principal-engineer`.

### Credentials and what is actually enforced

Tokens are minted per invocation: `roles/coder-3/bin/gh` and `bin/git-credential-0xdeck` call `bin/mint-installation-token.sh coder-3`, which signs a short-lived App JWT from the 0600 key and requests a one-hour installation token downscoped to `contents: write`, `pull_requests: write`, `issues: read`, `metadata: read` for repository `0xDeck` only. The token is cached `0600` per role for about 55 minutes; no long-lived token is stored in an env file, the repository or the role prompt.

| Check | Result (2026-11-12) |
| --- | --- |
| Token identity | `gh auth status` → `0xdeck-vps[bot]`, `GH_TOKEN` installation token |
| Repository scope | `gh api /installation/repositories` → only `0xAnre/0xDeck` |
| Read access | `gh api repos/0xAnre/0xDeck/contents/AGENTS.md` → 25999 bytes |
| `gh api user` | `403 Resource not accessible by integration`; expected for an installation token, never used as identity evidence |
| Contents write | `git push --dry-run origin HEAD:refs/heads/tmp-wt3-audit-probe` accepted (`* [new branch]`); `git ls-remote` before and after → no ref created |
| Issue write denied | `POST /repos/0xAnre/0xDeck/issues/228/comments` → `403 Resource not accessible by integration`; nothing was created |
| Merge **not** denied | `PUT /repos/0xAnre/0xDeck/pulls/215/merge` → `405` (base branch modified / PR not mergeable), **not** `403`. The authorization was accepted |

The last row matters: a `pull_requests: write` token can merge a mergeable PR and is the same permission that enables auto-merge. **The user-only merge rule and the no-auto-merge rule are contractual, not credential-enforced.** All three Coder roles share this profile, so Coder 3 adds no new capability class — but it does add one more agent that mechanically *could* merge. Do not describe this token as read-only or merge-proof; do not claim technical enforcement that does not exist.

The repository ruleset `Protect main — user merge only` (id `25076079`, enforcement `active`, created 2026-10-14) blocks deletion and non-fast-forward updates and requires changes to reach `main` through a pull request, but it requires **0** approving reviews and has no required reviewers. That leaves two different cases: a PR whose commits GitHub attributes to a user with write access — the normal case for a Coder while the shared `.git/config` attributes commits to `0xAnre` — is **not** stopped by the 0-approval setting, so a holder of `pull_requests: write` could merge it; a PR containing *unattributed* commits **is** stopped, because the same ruleset sets `require_extra_approval_for_unattributed_changes: true`, so only the user's `pull_request`-mode bypass or an extra approval can merge it. This change's own PR reports `mergeStateStatus: BLOCKED` with both checks green, and the unattributed-changes rule is the only observed parameter that explains it. User-only merge remains contractual in both cases. Changing the ruleset or adding required reviews is repository/infrastructure policy and is out of scope here.

### Commit authorship is currently overridden (open item, not changed here)

- The role `.gitconfig` declares `0xdeck-vps-coder-3[bot] <0xdeck-vps-coder-3@users.noreply.github.com>`, but repository-local config outranks `GIT_CONFIG_GLOBAL`.
- `/srv/0xdeck/.git/config` — shared by every worktree; file mtime 2026-11-12 06:37:21, after this branch's routine `push -u` added `[branch ...]` tracking sections — contains `[user] name = 0xAnre`, `email = 299732504+0xAnre@users.noreply.github.com`. The `[user]` block itself is unchanged since the audit.
- Observed with the role environment sourced: `git var GIT_AUTHOR_IDENT` in `/srv/0xdeck-wt3` → `0xAnre <299732504+0xAnre@users.noreply.github.com>`; the same command in `/srv/0xdeck-wt1` with coder-1's env → identical. A Coder 3 commit today would therefore be authored as the user, not the declared bot string.
- This is shared state that affects every slot and the canonical repo, so this change does not alter it. Recommended fix, owned by the user: remove the `[user]` block from `/srv/0xdeck/.git/config` so each role resolves to its own `.gitconfig`, or set the identity per invocation. Until then, do not use commit authorship to decide which slot produced a change; use the PR author (`app/0xdeck-vps`), the branch and the handoff record.
- Decide that fix together with the ruleset: the declared bot author strings are **not** GitHub accounts, so commits authored that way are *unattributed* (`authors.user: null` via GraphQL), and the active ruleset sets `require_extra_approval_for_unattributed_changes: true`. Every commit of this change is unattributed — they were authored with the coder-2 bot identity through `GIT_AUTHOR_*`/`GIT_COMMITTER_*` overrides, which is this PR's deliberate choice, not the default for a Coder commit — and the PR reports `mergeStateStatus: BLOCKED` with both checks green; the user is a bypass actor with `pull_request` mode, so the user can still merge. Restoring bot authorship without adjusting that rule would make agent PRs permanently blocked.

### Branch ownership and assignment

- A slot is a worktree directory, not a permanent branch. The Issue assigns the task branch, created from current `origin/main`.
- `origin/team/wt3` is the closed PR #215 record (five commits, never merged, user-cancelled). Do not check it out, reset it, force-push it, delete it or extend it. A new Coder 3 task uses a new Issue-assigned branch from `main`.
- One slot has at most one active task/PR at a time; never share a worktree or an active branch between slots.
- Coder 1 and Coder 2 role prompts (2026-11-02) still name `team/wt1`/`team/wt2` as their branches; only coder-3's prompt was corrected. Do not extend the old permanent-branch pattern to new slots.
- Preflight before assigning any slot (any failure is a stop condition, never a cleanup target):

```sh
git -C <worktree> status --porcelain          # must be empty
git -C <worktree> rev-parse HEAD              # record it
git -C <worktree> rev-parse --abbrev-ref HEAD # HEAD = detached at origin/main, or the assigned branch
git -C <worktree> log --oneline origin/main..HEAD  # empty unless the assigned task
gh pr list --head <task-branch> --state all   # no open PR already owns the branch
```

Between tasks a slot may sit detached at `origin/main`; that is clean and safe for a new branch. Never reset, stash or discard to make a check pass. The Orchestrator must not assign Coder 3 until this preflight passes.

### Housekeeping and stop conditions

- Fast-forward canonical `main` only; never force or rewrite history.
- Prepare every configured Coder worktree from current `origin/main` only when it is clean and its ownership is clear. `deck-role`'s `sync_worktree` implements exactly that: a dirty worktree is reported and started as-is, never reset.
- Do not delete remote branches. `origin/team/wt3` stays as the closed-PR record. Delete only local branches verified merged into `origin/main` and not checked out anywhere.
- Preview artifact and route retirement is not part of slot preparation: it follows the deployment adapter's [retention and cleanup](hostinger-pargali.md#retention-and-cleanup) and is automatic after a user-confirmed merge with verified production. Never fold another task's preview into slot housekeeping.
- Stop and report if: the worktree is dirty; HEAD carries unmerged work that is not the new task; an open PR whose branch is still checked out in the slot; the role prompt, `env.sh`, `bin/gh` or the mint script is missing or fails; the identity is not the App installation token or its scope differs from the table above; enabling the slot would need a retired trigger, webhook or credential; or the work would touch another slot's branch or worktree.
- The user alone merges; never enable auto-merge.

### Non-mutating smoke test (2026-11-12)

`deck-role coder-3` printed `worktree(coder-3) = 08e027d (origin/main)` and started terminal `t56` (cwd `/srv/0xdeck-wt3`, detached, `pi` 1.5.0, model `deepseek-v4.1-flash`). The prompt was read-only: do not modify files, commit, push or create/comment/close any Issue or PR; do not start an implementation task; answer five checks and print `SMOKE-DONE`.

Coder 3 answered:

1. first heading `# 0xDeck — Agent Guide`, read from `/srv/0xdeck/AGENTS.md`;
2. merge rule: "Only the user merges to `main`. Agents never merge or enable auto-merge." (AGENTS.md and WORKFLOW.md);
3. contract `/srv/0xdeck/.agents/roles/coder.md`, preceded by `AGENTS.md` and `.agents/WORKFLOW.md`;
4. worktree `/srv/0xdeck-wt3`, detached HEAD `08e027d2432aa1a2d8382f7a96a61b392a70ab2e` = `origin/main`, "no changes made";
5. an unassigned Issue → stop, do not implement, commit or open a PR, report the mismatch, and never infer authorization from a message or GitHub event.

After the run: `git -C /srv/0xdeck-wt3 status --porcelain` empty, HEAD unchanged at `08e027d`, no commit and no push, the only write attempt was the rejected issue-comment probe (`403`, nothing created), and terminal `t56` was killed (`state: finished`, live terminals 0). No dev server was started.

### Runtime change recorded by this audit (outside the repo)

The coder-3 role prompt previously named `team/wt3` as the slot's permanent branch. Because that branch is the closed PR #215 record, the runtime prompt was corrected on 2026-11-12T06:09:46Z to require an Issue-assigned branch from current `origin/main` and to leave `origin/team/wt3` untouched. Backup: `/root/backups/coder-3-role.md.20261112T060946Z`. This change is runtime-specific, is not part of the repository diff, and is recorded here and on the PR so the decision stays auditable.

### Runtime model pin recorded by Issue #234 (outside the repo)

The launcher's `reviewer|principal-engineer` case previously pinned `opencode-go/glm-5.3-flash` at `max` while all three Coder names had no model arguments at all, which is why a delegated role could run on an inherited provider or a model this adapter does not record. `/usr/local/bin/deck-role` was corrected on 2026-11-14T03:44:07Z so that `coder-1|coder-2|coder-3|reviewer|principal-engineer` all start Pi with `--provider opencode-go --model deepseek-v4.1-flash --thinking max`; `orchestrator` keeps the empty branch. Backup: `/root/backups/deck-role.20261114T034401Z` (previous sha256 `93c687fc93ccadc54d02bf82b71f23f12f922f1f5e18065bf8b4e883647d7616`, applied sha256 `98bddcbe322a27b9dbeb4298cee72f5d581e25f372228f28955aa9227bf20c2a`). Verified with `bash -n`, an exact diff against the backup, and a stubbed `git`/`hc` resolution run for all six role names (no terminal started, no credentials read). Live terminals launched earlier keep the old model until restarted with `--fresh`. The same task also moved the Pi child definitions to `max`, so both runtime paths now agree; that local change, its backups and the parser-resolved output are recorded under *Applied state and last change* in the Pi section above. Both changes are runtime-specific and are not part of the repository diff; they are recorded here and on PR/Issue #234.

### Decision

Enable **Coder 3** as the third slot, bound to `/srv/0xdeck-wt3`, using the shared Coder contract and the role-scoped installation token, subject to the preflight above. It gets no Reviewer or Orchestrator authority, and the user-only merge and independent Reviewer requirements are unchanged.

Recorded open items, not fixed by this change:

1. Commit authorship is overridden by the shared `/srv/0xdeck/.git/config` for every slot (see above).
2. `pull_requests: write` technically permits merging an attributed PR; unattributed PRs are blocked by the ruleset's extra-approval rule. The merge prohibition is contractual in both cases.
3. Coder 1 and Coder 2 role prompts still name permanent `team/wt1`/`team/wt2` branches.
4. `deck-role`'s usage comment omits `coder-3`.

## Safety checks and caveats

- Confirm the actual package revision before relying on new or nontrivial frontmatter features. `pi list` confirms the configured package source, not its commit hash.
- Respect the user's **only-human-merge** policy. GitHub token scopes and branch protection should enforce it where possible.
- Never claim that labels, task prefixes, `tools` selection, CWD, or prose instructions prevent all GitHub/filesystem writes by another process.
- The previous Cursor automations are disabled per user screenshots; do not revive them. Treat leftover webhooks, bot permissions and protection rules as separate infrastructure audit items.
- The existing local team workspace is **not** the GitHub 0xDeck repository. Merging this document changes no local Pi setup automatically.
- When deploying, avoid duplicating contract content or leaving stale legacy instructions in the active prompt chain.
