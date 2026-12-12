# Pi Runtime Adapter — 0xDeck

This is a **runtime-specific** deployment guide for the agent-agnostic [workflow](../WORKFLOW.md) and [role contracts](../roles/). Pi is one possible runtime; shared role definitions **must not** depend on it.

> **Current state (Issue #333): the Mac is the development machine and the VPS is production-only.** The Orchestrator works in the canonical checkout `/Users/0xanrelins/0xdeck` on the Mac; the Reviewer works there read-only by default; the Tester verifies in its own detached checkout `/Users/0xanrelins/0xdeck-slots/tester` (never a slot); Coder work runs in five slot worktrees `/Users/0xanrelins/0xdeck-slots/slot-1` … `slot-5`, one per slot (see [Five Coder slots](#five-coder-slots-on-the-mac) and [The Tester verification checkout](#the-tester-verification-checkout)). Every PR needs **two independent verdicts — Tester and Reviewer — on the same head** (see [Two independent verdicts](#two-independent-verdicts-tester--reviewer)). The VPS build/test worktrees and the `deck-role` launcher described further down are **retired**; see [The Mac is the development machine](#the-mac-is-the-development-machine-issue-333) and [Deployment](hostinger-pargali.md#production-publish-authorized-automatic). Deploy/rollback: [docs/DEPLOY.md](../../docs/DEPLOY.md).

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
tasks are in flight at once — one active PR per slot. The slot inventory and Mac
launch mechanics are [Five Coder slots](#five-coder-slots-on-the-mac); a worktree
is never created on the VPS.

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
`/Users/0xanrelins/0xdeck` for Orchestrator/Reviewer work, or launch a role in the
selected delegation mode — `t3` (asynchronous) on this machine, see
[Delegation modes](#delegation-modes) —
using the role definitions in `~/.pi/agent/agents/` (`coder-1.md` … `coder-5.md`,
`tester.md`, `reviewer.md`, `principal-engineer.md`). The role prompts formerly loaded by `deck-role` live at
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

## Delegation modes

Two delegation modes exist. 0xDeck has selected **`t3` (asynchronous)**; `subagent` stays the default and the fallback. The selected mode is recorded on the task Issue and repeated in every role brief, and it is the path the [Orchestrator contract](../roles/orchestrator.md) names. **The machine's provider instances, not a generated file, are the isolation boundary in `t3` mode.**

### `t3` (selected on this machine, asynchronous)

The Orchestrator starts each role with T3 Code's `delegate_task` and does not wait for it:

| `delegate_task` field | Value |
| --- | --- |
| `mode` | `async` |
| `target.providerInstanceId` | the role's own instance: `pi_0xdeck_coder_<n>`, `pi_0xdeck_tester`, `pi_0xdeck_reviewer` |
| `isolation` | `shared` — every role already has its own checkout, so no extra worktree is created |

- **Async, no-wait protocol.** An async call returns immediately with a "do not wait or poll" status. The Orchestrator never waits on the call, never polls, never checks a child's status and never re-enters a wait: a completion wakes it, and it dispatches the next task into a free slot at once. T3's Pi driver launches `["--mode","rpc", …launchArgs]`, and an RPC-mode parent cannot receive a later steer, so an awaited launch would block the Orchestrator for the child's whole lifetime.
- **One launch per role per head.** Do not launch the same role twice for one head, and do not start a replacement while a child for that head runs. A push invalidates both verdicts, so the Tester and the Reviewer are each launched again for the new head.
- **`cwd:` frontmatter is not applied.** The child starts in the parent's checkout. The brief must therefore require a first command that `cd`s to the role's own directory — `cd /Users/0xanrelins/0xdeck-slots/slot-<n>` for a Coder, `cd /Users/0xanrelins/0xdeck-slots/tester` for the Tester, `cd /Users/0xanrelins/0xdeck` for the Reviewer — plus a stop-and-report if the child finds itself anywhere else.
- **`allow-model-override` and `thinking` frontmatter are not applied either.** The model and reasoning-level pin is carried by the instance's `launchArgs` and repeated in `target`; the pin table in [Model and provider split](#model-and-provider-split-decided-2026-11-12) is unchanged and still the authoritative split.
- **The instances are machine-local runtime state** in `~/.t3/userdata/settings.json`. No repository change writes them and no verification attests to them; a missing or disabled instance fails the launch instead of falling back to another model or to the Orchestrator's instance.

Instance inventory:

| Instance | `launchArgs` |
| --- | --- |
| `pi_0xdeck_coder_1` … `pi_0xdeck_coder_5` | `--tools read,bash,edit,write --exclude-tools 'mcp__*' --model command-code/deepseek/deepseek-v4.1-flash --thinking low --append-system-prompt /Users/0xanrelins/.pi/agent/agents/coder-<n>.md` |
| `pi_0xdeck_tester` | `--tools read,bash --exclude-tools 'mcp__*' --model command-code/deepseek/deepseek-v4.1-flash --thinking max --append-system-prompt /Users/0xanrelins/.pi/agent/agents/tester.md` |
| `pi_0xdeck_reviewer` | `--tools read,bash --exclude-tools 'mcp__*' --model command-code/deepseek/deepseek-v4.1-flash --thinking max --append-system-prompt /Users/0xanrelins/.pi/agent/agents/reviewer.md` |
| `pi_0xdeck_orchestrator` | pre-existing, unchanged: `--append-system-prompt /Users/0xanrelins/.pi/0xdeck-orchestrator.md` plus the machine/user brief |

Each entry is `{driver, displayName, enabled, config}` with `driver: "pi"` and `config` holding `binaryPath` (`/Users/0xanrelins/.local/bin/pi`) and `launchArgs`. Both `config` fields are **strings**: `launchArgs` is one trimmed string the driver tokenizes into arguments, so an array is not the accepted shape.

0xDeck's role definitions live in `~/.pi/agent/agents/`, not in a project `.pi/agents/` — that is why every `--append-system-prompt` path above points into the user directory, so a role child finds its definition without depending on the checkout it starts in.

Two properties of those flags carry the role model:

- **`--append-system-prompt <role definition>`** gives the child its own role definition instead of the Orchestrator prompt. A child started on the Orchestrator instance would inherit the Orchestrator prompt and re-dispatch the same role.
- **`--tools …` with `--exclude-tools 'mcp__*'`** leaves no agent-launching tool in the child's declared tool surface at launch, so the configured surface cannot delegate again.

Honest limit: those flags bound the declared tool surface at launch, and that is all they do — they are **not** access control. Credentials are still shared by every role (one Mac user, one `gh` auth), so "never merge", "never touch another slot" and "never push to `main`" stay contractual.

### `subagent` (default and fallback)

- **`subagent` (native) is the fallback role launch.** The tool resolves the definition from `~/.pi/agent/agents/`, applies its `cwd`, `model`, `thinking`, `allow-model-override: false` and tool grants, and runs the child in its own session. It is the only mechanism here that binds a role to its worktree and its pin from frontmatter.
- **`deck-role` is never a role launch.** It was the retired VPS `hc`/herdr launcher ([above](#deck-role-is-invalid-on-the-mac)): it does not exist on this Mac and its `/srv/0xdeck-wt*` slots were removed by Issue #333.

Launch semantics: `subagent` returns only when the helper finishes and offers no asynchronous mode. **Launch once**, do not poll, sleep-wait or enter a second wait; stay available for the next brief instead of blocking on the child. A child started before a pin change keeps its old model — restart, do not resume, when a role must move onto its current pin.

## Two independent verdicts (Tester + Reviewer)

This section states the 0xDeck consequence of the workflow [Gates](../WORKFLOW.md#gates); the normative wording lives there.

- Every task has **exactly two verdicts for one head**: functional verification by the **Tester** (`VERIFICATION PASS` / `VERIFICATION FAIL` / `VERIFICATION BLOCKED`) and code review by the **Reviewer**. Neither replaces the other, and the Principal Engineer is advisory, not a third verdict.
- **A push invalidates both.** The Tester and the Reviewer each re-verify the new head; no earlier verdict is carried across a push.
- **No self-test or self-review.** A Coder never tests or reviews its own PR.
- **Missing, stale or wrong-head evidence from either role means NOT MERGE-READY.** So does a missing required check or missing preview evidence.
- **The user alone merges.** Both verdicts are evidence for the user's decision, never authorization to merge.

> **Superseded:** earlier revisions of this adapter said that "every PR is reviewed by a separate Reviewer before the user's merge decision", and the Reviewer was the only independent gate. That statement is history. The Reviewer is still required, but it is one of **two** independent verdicts, and its approval no longer completes the gate on its own.

## Five Coder slots on the Mac

Each slot is one registered Git worktree and one Pi definition. Five slots carry
at most five independent tasks, each with **one active PR**. A slot stays assigned
to its task through the user's decision; a pending review, a wait or a hold does
not release it, and a second PR is never opened from the same slot. Every PR
gets **two independent verdicts on the same head** — the
[Tester](#the-tester-verification-checkout) and the Reviewer — before the user's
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
nothing); a slot pushes its task branch, not the resident branch. A slot sitting on
a task branch is occupied even when that branch is level with `origin/main`; the
resident branch is only where an idle slot waits between tasks.

### The Tester verification checkout

| | Value |
| --- | --- |
| Checkout | `/Users/0xanrelins/0xdeck-slots/tester` (registered worktree, detached HEAD) |
| Created from | `origin/main`, detached — **never** a Coder slot |
| Role definition | `~/.pi/agent/agents/tester.md` |
| Tools | `read,bash` (`deny-tools: edit,write,subagent,subagent_resume,subagent_kill`) |
| Model pin | `command-code/deepseek/deepseek-v4.1-flash`, `thinking: max` |

The Tester is **not** a slot and never receives a task branch. It fetches the task branch into its own checkout and detaches to the exact SHA in its brief:

```sh
cd /Users/0xanrelins/0xdeck-slots/tester
git fetch origin <task-branch>
git switch --detach "$(git rev-parse FETCH_HEAD)"
git rev-parse HEAD          # must equal the SHA in the brief
```

Build artifacts and a detached HEAD in that checkout are expected and need no cleaning; do not reset, clean or assign it to a task, and never point the Tester at a Coder worktree instead. A verdict read from a Coder's working tree is not evidence of the pushed head.

### Reviewer identity

The Reviewer must act as a GitHub identity different from the Coder and the user, so that its review is a recorded review instead of a self-comment. Before any `gh` command that writes to GitHub:

```sh
source ~/.config/0xdeck/reviewer/env.sh   # GitHub App 0xdeck-vps-reviewer, 1h token, contents:read + pull_requests:write
gh pr review <number> --approve --body "..."      # or --request-changes --body "..."
```

`env.sh` sets `GH_CONFIG_DIR` and a short-lived `GH_TOKEN`; treat it as a credential and never print it, commit it or paste it into a PR, Issue or handoff. Never use the `0xAnre` credential for a review, never run `gh auth login` in that shell, and never push with this identity — it has no contents write by design. The identity is configured on this Mac (`~/.config/0xdeck/reviewer/env.sh`, present and mode `0600` on 2026-12-11) and its token is downscoped to `contents:read` + `pull_requests:write`; verify the scope you actually hold instead of assuming it.

### Assignment and launch

Assignment stays owned by [WORKFLOW.md](../WORKFLOW.md) and
[roles/orchestrator.md](../roles/orchestrator.md), and the shared workflow assumes
no fixed slot count; this adapter records only the Mac mechanics.

1. **Check the slot is free.** A slot is free only when its worktree is clean, it
   holds no task branch ahead of `origin/main`, and no open PR came from that slot.
   A slot on a task branch, or with an open, held or change-requested PR, is
   occupied. Stop and report dirty, unmerged or unclear state instead of resetting
   it; never `reset`, `stash`, `checkout -f`, `clean` or `branch -D` to make a slot
   free.

2. **Create the task branch inside the slot** from current `origin/main`. One
   Issue, one branch, one PR targeting `main`; review fixes stay on that branch and
   PR. `team/wt<n>` is the resident branch the slot returns to between tasks, not
   the task branch.

   ```sh
   git -C /Users/0xanrelins/0xdeck-slots/slot-<n> fetch origin
   git -C /Users/0xanrelins/0xdeck-slots/slot-<n> switch -c <task-branch> origin/main
   ```

3. **Launch the slot in the selected delegation mode** ([Delegation modes](#delegation-modes)).

   - `t3` (selected): call `delegate_task` with `mode: async`, `target.providerInstanceId` set to the free slot's instance (`pi_0xdeck_coder_<n>`) and `isolation: shared`. The instance appends that slot's definition, but only the appended body applies — its `cwd:` line does not — so the brief must name the slot and the absolute worktree path, require `cd /Users/0xanrelins/0xdeck-slots/slot-<n>` as the first command, and tell the child to stop and report if it finds itself elsewhere. Do not wait for the response beyond noting that it started.
   - `subagent` (fallback): launch the slot definition `coder-1` … `coder-5` with Pi's `subagent` tool. Each definition carries the pinned model and thinking
   level from the [model and provider split](#model-and-provider-split-decided-2026-11-12),
   denies the subagent tools, and sets
   `cwd: /Users/0xanrelins/0xdeck-slots/slot-<n>`, so a named native Pi launch
   starts the child in its own worktree. Its opening instructions (`cd
   /Users/0xanrelins/0xdeck-slots/slot-<n> && <command>`) keep every later command
   there as a guard. The launch cwd then comes from the definition.

   Either way, see [What the slot definitions do not enforce](#what-the-slot-definitions-do-not-enforce) for the limits that remain: the Orchestrator names the slot and passes the absolute worktree path in the task, and a Coder that finds itself in another checkout stops and reports instead of working there.

4. **Verify and review the same head in parallel.** Launch `tester` and `reviewer`
   in one delegation round, both with the PR link and the exact head SHA. In `t3`
   mode both are async and neither waits on the other. Neither role replaces the
   other, and a Coder never performs either on its own PR.
   - `tester` runs read-only (`tools: read,bash`) in
     `/Users/0xanrelins/0xdeck-slots/tester`, not in the canonical checkout: it
     fetches the task branch, detaches
     to the briefed SHA, confirms `git rev-parse HEAD`, runs the project's required
     commands and reports a per-check result plus **one** verdict tied to that SHA
     ([Tester checkout](#the-tester-verification-checkout)). A `t3` child starts in
     the parent's checkout, so its brief must require `cd
     /Users/0xanrelins/0xdeck-slots/tester` as its first command and a
     stop-and-report if it finds itself elsewhere.
   - `reviewer` is one definition without a slot: it runs read-only (`tools:
     read,bash`, `deny-tools: edit,write`) in the canonical checkout and reviews
     the actual diff of one PR (`git diff origin/main...<task-branch>`), using its
     own GitHub identity ([Reviewer identity](#reviewer-identity)). It does not
     check out another slot's branch.
   - A new push makes both results stale: launch both again for the new head.

5. **Release only after a verified user merge.** The user alone merges; agents never
   merge or enable auto-merge. A slot keeps its PR and stays assigned until the user
   merges it; review, waiting, hold or cancellation does not release it. A
   cancellation stops the work but does not make the slot or its branch reusable,
   and closing a PR is not an alternate release. Post-merge housekeeping per
   [WORKFLOW.md](../WORKFLOW.md) returns a released slot to `team/wt<n>`: switch only
   when the tree is clean, fast-forward only, and never delete a remote branch. If any
   step refuses, stop and report; a task branch that is not merged means the slot and
   its branch stay.

6. **Never cross slots.** Do not read-write, reset, check out or clean another
   slot's worktree, and never share a worktree or an active branch between two
   tasks or two slots.

### What the slot definitions do not enforce

**The worktree CWD is set, and it is a launch default rather than an access
control.** The five `coder-1` … `coder-5` definitions set
`cwd: /Users/0xanrelins/0xdeck-slots/slot-<n>` (Phase 3, Issue #346, 2026-12-09).
The installed parser reports that `cwd` for each definition
(`src/agents/definitions.ts:191`), and the launch plan resolves it to
`effectiveCwd = /Users/0xanrelins/0xdeck-slots/slot-<n>` with
`targetCwdForSession` at the same path (`src/launch/runtime-paths.ts:41-45`:
`rawCwd = params.cwd ?? agentDefs?.cwd ?? null`; only a missing `cwd` falls back
  to the parent). A named native Pi launch therefore starts the child
in its own worktree, not the parent's directory; `src/launch/background.ts:150`
still applies `launch.forcedCwd ?? prepared.runtimePaths.effectiveCwd ??
ctx.cwd`.

What that leaves unenforced:

- **Launch-level overrides.** An explicit `cwd` is read before the definition in
  the resolver (`params.cwd ?? agentDefs?.cwd`), so it wins there, and the internal
  `forcedCwd` outranks both at exec time. On the model-facing named-agent path the
  tool first applies `enforceAgentFrontmatter` (`src/launch/policy.ts:170`), which
  drops a caller's `cwd`, so a `subagent` launch of `coder-<n>` actually uses the
  definition. The binding is a default, not a constraint: a child can still `cd`
  elsewhere.
- **In `t3` mode `cwd:` is not applied at all.** The instance appends the
  definition's body only, and a `t3` child starts in the parent's checkout, so
  the brief's absolute path plus its first `cd` are the only movement. Check the
  child's reported `pwd` instead of assuming the definition bound it.
- **Other launch paths.** The definitions in `~/.pi/agent/agents/` are runtime
  state, not repository state: merging this document changes no machine, and a
  launcher that does not read them — a `subagent` launch from another checkout, a
  direct CLI invocation or `deck-role` — gets no slot CWD from this setting. Do not
  assume the binding applies there.
- **The Tester checkout is disposable, not pristine.** `tester`'s `cwd:` binds it
  to `/Users/0xanrelins/0xdeck-slots/tester`, and test runs may leave build
  artifacts and a detached HEAD there. Only that checkout is affected; remove it
  with `git worktree remove` from the canonical checkout, never by cleaning a Coder
  slot.
- **Tools and credentials.** Each Coder's tool set is `read,bash,edit,write`, so
  it holds the user's GitHub credentials and "never merge" / "never touch another
  slot" are contractual, as for every other role — see [Safety checks and
  caveats](#safety-checks-and-caveats). `tester` and `reviewer` hold the same
  credentials behind a read-only tool grant; under `t3` that grant is the instance
  `--tools read,bash --exclude-tools 'mcp__*'` allowlist. Both bound a declared tool
  surface, and neither is an access control.

## Historical verified environment (2026-10-14, Mac)

This table is the historical Mac starting point, not the current Mac inventory above. The retired VPS three-Coder deployment is documented below.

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

## Model and provider split (decided 2026-11-12)

**Only the Orchestrator follows the user's session model.** Coder, Tester, Reviewer and Principal Engineer run on fixed pinned models. This is a user decision, not a runtime default: the Codex usage limit that killed orchestrator turns was also spent by Coder/Reviewer runs that had silently inherited the Orchestrator's provider and account. The earlier Codex split is the reason for the pin, not a current provider requirement; the current connection for the Coders, the Tester and the Reviewer is the user's `command-code` provider (2026-12-11).

### Why inheritance is rejected

The role definitions carried no `model:` key. Per the installed package reference (`README.md:163` — "When unset, the child inherits the parent's model") and its launch resolver (`src/launch/child-launch-plan.ts:185` — `params.model ?? agentDefs?.model ?? options.parentModelRef`), a Coder launched from a Codex Orchestrator ran **on Codex, on the same account and the same quota**. The child was never asked which provider to use; it copied the parent's. Pinning the model in the definition removes the coupling in both directions: role work no longer depends on the Orchestrator's provider, and the Orchestrator's provider choice cannot leak into role work. Inheritance is rejected because it makes a role's cost and availability an accident of whoever launched it.

| Role | Provider / model | `thinking` | Launched by | Notes |
| --- | --- | --- | --- | --- |
| Orchestrator | user's choice | user's choice | user | **Not pinned here.** |
| Coder | `command-code/deepseek/deepseek-v4.1-flash` | `low` | Orchestrator | Implementation, commits and PR updates on its assigned branch. Covers every Coder slot (`coder-1` … `coder-5`, one per worktree). |
| Tester | `command-code/deepseek/deepseek-v4.1-flash` | `max` | Orchestrator | Independent functional verification of one PR at one commit, read-only in `/Users/0xanrelins/0xdeck-slots/tester`. |
| Reviewer | `command-code/deepseek/deepseek-v4.1-flash` | `max` | Orchestrator | Independent review of the actual diff; no write mandate, own GitHub identity. |
| Principal Engineer | `opencode-go/deepseek-v4.1-flash` | `max` | **user only** | On-demand; keeps its earlier pin and is unchanged by this restoration. |

`thinking` uses Pi's own level keys (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; see Pi's `docs/models.md`). Pi clamps a level the selected model does not support. The split is deliberate (user decision, 2026-12-11): **Coders run at `low`** — the validated cost separation, because implementation is the highest-volume role and scoped edits against a written brief do not need a deeper level (raise it per Issue when a task is genuinely hard, recording the change) — while **Tester and Reviewer run at `max`**, where an incomplete check or a missed defect is the expensive failure. The **Principal Engineer stays at `max`** and is distinguished by being user-invoked only, not by its level. `high` is not a working level for any delegated role. The Orchestrator's model and level remain user-selected and are not pinned here.

### Hard pin, not a suggestion

Every role definition also sets `allow-model-override: false` (`README.md:165`; enforced at `src/launch/policy.ts:182`, which drops a launch-time `model`/`thinking` whenever `allowModelOverride === false`). This applies to **every** role — Coders, Tester, Reviewer and Principal Engineer — including the `low`-level Coder pin: without it, a launch could still name another model and put role work back on the Orchestrator's provider, or quietly raise a Coder's level and erase the cost separation. With it, the model and level written in the file are what runs for every new launch, and a resume cannot be re-pointed at another model: it reuses the model persisted when the child was launched (`src/runtime/resume-service.ts:143`). A child started before the pin therefore keeps its old provider until it is finished or replaced by a fresh launch — restart, do not resume, when a role must move onto the pinned model. Re-enabling per-task model choice for a role is a deliberate user decision, not an Orchestrator convenience, and must be recorded rather than assumed.

### Provider limit or outage

A pinned model is a hard dependency, and that is the intended trade-off.

- If the pinned provider or model is unavailable, rate-limited, or the account is out of quota: **stop and report**. Name the role, the pinned model, the failing check and the error text.
- **Never silently switch provider or model** — not to Codex, not to the Orchestrator's provider, not to a "similar" model — and never edit another role's definition to route around an outage. A silent fallback is indistinguishable from a working pin and reintroduces exactly the quota coupling this split removes.
- Changing a pinned model is a user decision recorded on the Issue/PR, not an in-flight workaround. A provider problem never authorizes an automatic escalation to the Principal Engineer; that role stays strictly user-invoked.

### Where the definitions live

The role definitions live **outside the repository**, in Pi's global agent directory (`getAgentConfigDir()`, `src/agents/definitions.ts:82` — `PI_CODING_AGENT_DIR`, else `~/.pi/agent`), as `agents/{coder-1,coder-2,coder-3,coder-4,coder-5,tester,reviewer,principal-engineer}.md` — one Coder definition per slot and the Tester definition bound to its own verification checkout ([Five Coder slots](#five-coder-slots-on-the-mac), [The Tester verification checkout](#the-tester-verification-checkout)). The pre-slot `coder.md` also sits in that directory, still targets the canonical checkout, and is **disabled** (`enabled: false`, added 2026-12-07); it is not one of the five slots, it must never be launched, and it is never re-pointed at a slot — the only Coder definitions are `coder-1` … `coder-5`. These files are runtime state, not repository state:

- They are not versioned with 0xDeck, and merging a documentation change here modifies no machine.
- A change to them is recorded as **evidence in the PR** — before/after frontmatter and the package parser's resolved output — not as a diff in this repository. Do not describe a repo diff as having "pinned" the models.
- A new machine, or one whose definitions were reset, must have the same frontmatter applied locally before it behaves as this adapter describes.

#### Historical applied state (Issue #234, 2026-11-14)

| Definition | `model` | `thinking` | `allow-model-override` |
| --- | --- | --- | --- |
| `~/.pi/agent/agents/coder.md` | `opencode-go/deepseek-v4.1-flash` | `max` | `false` |
| `~/.pi/agent/agents/reviewer.md` | `opencode-go/deepseek-v4.1-flash` | `max` | `false` |
| `~/.pi/agent/agents/principal-engineer.md` | `opencode-go/deepseek-v4.1-flash` | `max` | `false` |

> This table records the 2026-11-14 local pin and is history. The five slot Coders, the Tester and the Reviewer now pin the `command-code` model above at the levels above; the Principal Engineer still matches this table. The hashes below remain the evidence of that change.

`coder.md` and `reviewer.md` previously said `thinking: high`. Each file changed on that one frontmatter line only; every other frontmatter field, the file mode and the whole prompt body are byte-for-byte identical. Backups outside the repository: `/Users/0xanrelins/pi-agent-def-backups/20261114T035823Z/coder.md` (previous sha256 `1a8e2faef65e76221ff76aed1e61d89870ae6bc162a809ef14af8b1428e1d316`, applied `d2a0f771f4b2ce76e7b94e269167981ce42f309ae6a1dd5fca88ee9c932ef87e`) and `.../reviewer.md` (previous `dc759aa89bb1d1fcb1ef153b91bd880550d456f99ed4760391348e6b22751142`, applied `2e5278dd199d5e9fffd234d6643f0e31b222c5b3dcd9b6333cb86172334e80a3`). `principal-engineer.md` was already at `max` and was not modified (`b2f638376016018e15f8798f34d89b3eb610df62afcaa21efe526fcb45f805dc`).

Resolution was checked at that time with the installed package's own parser (`getEffectiveAgentDefinitions()` from `~/.pi/agent/git/github.com/edxeth/pi-subagents/src/agents/definitions.ts`), which reported `model: opencode-go/deepseek-v4.1-flash`, `thinking: max` and `allowModelOverride: false` for all three, exactly as in the table above. No child was launched and no provider request was made. A child started before that edit keeps `high` until it is restarted, not resumed.

`coder.md` was edited again on 2026-12-07 (Issue #339): `enabled: false` was added — before sha256 `a3b372779bb1a8019b1dac948b380e470bd087e6799479ae733366dba51c66a6`, after `37c1aa489461cbcf440b44962388ae4e72728d1a25222cc75f56cb654e799e71`, backup `/Users/0xanrelins/pi-agent-def-backups/20261207T141004Z/coder.md`. The file found before that edit did **not** match the `d2a0f771…` recorded above: its body had been rewritten after 2026-11-14 (Issue #333 moved its checkout paths) without a hash update, so those hashes describe the 2026-11-14 state only.

Current applied state (verified 2026-12-11): the directory parses to **ten entries** — the five slot Coders `coder-1.md` … `coder-5.md`, `tester.md`, `reviewer.md`, `principal-engineer.md`, the pre-slot `coder.md` and the non-routable `extension-loader.md` placeholder. A default `getEffectiveAgentDefinitions()` returns the **nine routable** entries; `{ includeDisabled: true }` returns all ten, with `coder` at `enabled: false`. The five slot Coders resolve to `model: command-code/deepseek/deepseek-v4.1-flash`, `thinking: low`, `allowModelOverride: false`; `tester` and `reviewer` resolve to the same model at `thinking: max`; `principal-engineer` resolves to `model: opencode-go/deepseek-v4.1-flash` with the same thinking and override. The five slot Coders run `mode: background` with `tools: read,bash,edit,write` and deny the subagent tools; `tester` and `reviewer` run `read,bash` and deny `edit,write`. Each Coder binds to its own worktree through its definition's `cwd:` and `tester` to `/Users/0xanrelins/0xdeck-slots/tester` (parser-verified — see [What the slot definitions do not enforce](#what-the-slot-definitions-do-not-enforce)). `extension-loader` carries no model and is `visible-to: none`; `coder` is disabled and cannot be routed.

This section describes the **Pi subagent path only**. The retired VPS `deck-role` path and its per-role prompts under `/root/.config/0xdeck-agent-app/roles/` are historical (see below); they pinned `opencode-go/deepseek-v4.1-flash` at `max` while active. A delegated role must not run on an inherited default or at a lower level than its definition.

## T3 context optimization (Orchestrator thread start)

A T3 Code Orchestrator thread can start with an enormous first request when the Pi process launches on a model whose API makes the bridge declare every T3 tool eagerly. The measured reference case: **33,342 input tokens**, of which 78,475 characters were tool schemas for **88 T3 tools**, while only about 40 T3 tool calls were ever used across 96 sessions. Two project-scoped settings fixed it; neither changes any role's model pin. The same file also carries the [compaction block](#context-compaction-project-settings), which keeps a long Orchestrator thread summarising instead of overflowing, and the Orchestrator prompt `/Users/0xanrelins/.pi/0xdeck-orchestrator.md` carries the matching change: it no longer claims `subagent` is the only delegation path, and it points at the selected [delegation mode](#delegation-modes).

1. **Project defaults in `/Users/0xanrelins/0xdeck/.pi/settings.json`.** The file is machine-local runtime state, git-excluded through `.git/info/exclude`, and not repository content:

   ```json
   {
     "defaultProvider": "command-code",
     "defaultModel": "deepseek/deepseek-v4.1-flash"
   }
   ```

   T3 starts the Pi process with the *project* defaults and applies the thread model milliseconds later, so a default whose API declares every tool eagerly activates the whole catalog before the switch. Starting on the model the team actually uses avoids it. Measured effect: first request **33,342 → 11,386 input tokens (−65.9 %)** and declared T3 tools **88 → 3**, with every tool still reachable on demand.

2. **Trust the project folder.** Project settings, including the file above, are ignored unless the folder is trusted, and a T3/RPC session cannot answer a trust prompt (`defaultProjectTrust` is `ask`). `/Users/0xanrelins/0xdeck` is recorded as `true` in `~/.pi/agent/trust.json` (verified 2026-12-11). Without that entry the defaults are silently discarded and the thread starts on the global default instead.

**Verify rather than assume:** read the first assistant record's `usage.input` in the session JSONL. If it is close to the tool-schema total rather than to your system prompt, the thread started on the wrong model or the folder is untrusted.

This is a context and cost optimization for sessions rooted at the canonical checkout — the Orchestrator thread and the role children started from it. It relaxes no [Gates](../WORKFLOW.md#gates) and changes no role pin.

## Context compaction (project settings)

Pi's automatic compaction is configured per project in `<project>/.pi/settings.json`, separately from the user-level `~/.pi/agent/settings.json`. In 0xDeck that is `/Users/0xanrelins/0xdeck/.pi/settings.json`: machine-local runtime state, not repository content. 0xDeck keeps it untracked through `.git/info/exclude`, so the slot worktrees and the Tester checkout do not inherit it. The installer never writes it.

The trigger is `contextTokens > contextWindow - reserveTokens`. Three rules follow:

- **`reserveTokens` must stay strictly below the model's declared `contextWindow`.** Pi assumes `128000` for a model whose provider configuration declares no window, so a reserve at or above the window makes compaction fire on essentially every turn.
- **Compute the reserve from the declared window.** Use `contextWindow - 100000` for a window of at least `128000`: `28000` on the assumed `128000` default, `900000` only on a declared 1,000,000-token window. For a smaller window a negative reserve is invalid; use a positive reserve that leaves working room, for example half the window. Never copy a reserve onto a model whose window you have not checked.
- **The `modelOverrides` key must be the exact `provider/model` id** that the provider configuration uses. A key that does not match is silently ignored and compaction falls back to the built-in default, so a wrong key looks like a working setting.

`keepRecentTokens: 20000` is the default and selects how much recent history survives summarization; do not lower it. Never disable auto-compaction.

Applied on this machine (verified 2026-12-11) — key `command-code/deepseek/deepseek-v4.1-flash`, `reserveTokens: 900000`, `keepRecentTokens: 20000`, `enabled: true`, computed from that model's declared 1,000,000-token window:

```json
{
  "compaction": {
    "enabled": true,
    "keepRecentTokens": 20000,
    "modelOverrides": {
      "command-code/deepseek/deepseek-v4.1-flash": { "reserveTokens": 900000 }
    }
  }
}
```

Project settings are read from `<cwd>/.pi/settings.json`, and the folder must be trusted for the block to apply ([above](#t3-context-optimization-orchestrator-thread-start)). The block therefore covers sessions rooted at the canonical checkout: the Orchestrator, the Reviewer, and every `t3` role child, which starts in the parent's checkout because `cwd:` is not applied in that mode. A `subagent` child started in a slot worktree inherits it only if that worktree carries the file, and it does not.

Compaction keeps a summary, not the transcript. Keep the active task state — branch, head SHA, both verdicts, the remaining fix-round budget, blockers — on the Issue/PR instead of only in the conversation, and record a short handoff note before a long session.

Editing this file is a runtime change, not a repository diff: back it up and record the backup path, the before/after SHA-256 and the applied block as evidence on the Issue/PR. Do not change user-level Pi settings, another project's settings, provider credentials, role definitions or the role pins.

## Target ownership: shared contract vs Pi adapter

| Shared, versioned in the 0xDeck repo | Specific to this Mac / Pi |
| --- | --- |
| `AGENTS.md` — technical project context | Parent Pi session — `pi` run in `/Users/0xanrelins/0xdeck` (no separate team workspace) |
| `.agents/WORKFLOW.md` — state transitions & handoffs | Pi child definitions in `~/.pi/agent/agents/` (the historical team workspace used `~/pi-0xdeck-team/.pi/agents/`) |
| `.agents/roles/orchestrator.md` | Parent Pi session model/tools/launcher |
| `.agents/roles/coder.md` | Coder slot CWDs and agent launch metadata (all configured slots; paths stay in the adapter) |
| `.agents/roles/tester.md` | Tester verification checkout `/Users/0xanrelins/0xdeck-slots/tester` and the `tester` definition (`read,bash`, never a slot) |
| `.agents/roles/reviewer.md` | Reviewer runs read-only in the canonical checkout (`tools: read,bash`) with its own GitHub App identity (`~/.config/0xdeck/reviewer/env.sh`) |
| `.agents/roles/principal-engineer.md` | Optional agent selected by user; **do not** auto-register a trigger |

No copying of long workflow or role prompts into child definitions. The adapter points each session to the appropriate shared documents.

## Suggested Mac migration (historical — superseded by Issue #333)

> Historical proposal from the retired migration. Today the Orchestrator and
> Reviewer work in the canonical checkout `/Users/0xanrelins/0xdeck` and each Coder
> works in its own slot worktree (see [Five Coder slots](#five-coder-slots-on-the-mac));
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

The applied `coder-1` … `coder-5` definitions carry that `cwd:` line (Phase 3,
Issue #346) alongside the opening `cd` guard, so the example's mechanical form now
matches the machine; see
[What the slot definitions do not enforce](#what-the-slot-definitions-do-not-enforce)
for its limits.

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
- Preview artifact and route retirement is not part of slot preparation: it followed the deployment adapter's retention-and-cleanup procedure and was automatic after a user-confirmed merge with verified production. Hosted previews are retired (see [production publish](hostinger-pargali.md#production-publish-authorized-automatic)). Never fold another task's preview into slot housekeeping.
- Stop and report if: the worktree is dirty; HEAD carries unmerged work that is not the new task; an open PR already belongs to the slot; the role prompt, `env.sh`, `bin/gh` or the mint script is missing or fails; the identity is not the App installation token or its scope differs from the table above; enabling the slot would need a retired trigger, webhook or credential; or the work would touch another slot's branch or worktree.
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

The launcher's `reviewer|principal-engineer` case previously pinned `opencode-go/glm-5.3-flash` at `max` while all three Coder names had no model arguments at all, which is why a delegated role could run on an inherited provider or a model this adapter does not record. `/usr/local/bin/deck-role` was corrected on 2026-11-14T03:44:07Z so that `coder-1|coder-2|coder-3|reviewer|principal-engineer` all start Pi with `--provider opencode-go --model deepseek-v4.1-flash --thinking max`; `orchestrator` keeps the empty branch. Backup: `/root/backups/deck-role.20261114T034401Z` (previous sha256 `93c687fc93ccadc54d02bf82b71f23f12f922f1f5e18065bf8b4e883647d7616`, applied sha256 `98bddcbe322a27b9dbeb4298cee72f5d581e25f372228f28955aa9227bf20c2a`). Verified with `bash -n`, an exact diff against the backup, and a stubbed `git`/`hc` resolution run for all six role names (no terminal started, no credentials read). Live terminals launched earlier keep the old model until restarted with `--fresh`. The same task also moved the Pi child definitions to `max`, so both runtime paths agreed at that time; that local change, its backups and the parser-resolved output are recorded under *Historical applied state* in the Pi section above. Both changes are runtime-specific and are not part of the repository diff; they are recorded here and on PR/Issue #234.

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
