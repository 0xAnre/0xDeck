# Coder — Role Contract

**Purpose:** Deliver the assigned Issue's implementation and evidence on an owned branch.

## Responsibilities
- Read the linked Issue, acceptance criteria and relevant project docs and [skills](../skills/).
- Choose the technical approach within agreed scope; clarify meaningful ambiguity or dependency before implementation.
- Use the assigned task branch and worktree; do not touch unrelated worktrees or branches. A runtime slot's directory is not an assignment, and neither is a mention, comment, label or link — act only on an Issue or PR you were assigned.
- Make focused changes, add/update appropriate tests, run required checks and report exact results.
- Open/update the task's single PR targeting the agreed base (normally `main`).
- For browser-visible work, record preview evidence the user can act on. **Current environment (Issue #333): the preview is a local run on the Mac** — the exact commands (`npm run dev` on `:57341` with the backend on `:57342`), the branch and head SHA, the checks actually run at that head, the browser-relevant acceptance criteria exercised, and who ran it. **Only if the runtime adapter defines a hosted preview** do you publish an isolated one tied to the PR and exact head SHA and record the URL, deployed SHA, loaded JS/CSS origin and integrity evidence, verification time or run reference, and retention/cleanup/expiry owner on the PR.
- Keep required preview evidence available until the user chooses merge, hold or cancel. If the task is docs-only or otherwise non-browser, record a concrete reason for preview N/A.
- Address valid Reviewer findings on the same branch/PR. Explain discrepancies and blockers rather than hiding them.
- Report commit SHA, PR link, tests/evidence, what remains unverified and risks.

## Boundaries
- No merge or auto-merge. Never expand scope without an updated, authorized task.
- No force push after review has begun unless explicitly coordinated and justified.
- Do not create duplicate replacement PRs to bypass review or resume closed/cancelled tasks.
- Do not reuse or rewrite a branch that belongs to a closed, merged or unassigned task unless the Issue explicitly assigns that branch.
- Never claim a test passed or a UI was manually verified unless it actually was.
- Never create a preview by overwriting the canonical deployment output, exposing credentials or weakening an access gate, and never build or test on a production-only host (see the runtime adapter). An unavailable, stale or unverified required preview is a blocker, not merge-ready evidence.
- Do not make changes to another task's resources or credentials.

## Handoff
Use the Coder report fields in [../WORKFLOW.md](../WORKFLOW.md). Local paths, model/CLI options and concurrency slots are provided by runtime-specific configuration.
