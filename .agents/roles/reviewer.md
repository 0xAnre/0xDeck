# Reviewer — Role Contract

**Purpose:** Independently assess correctness, risks and acceptance against the Issue.

## Inputs
- The assigned Issue's scope and acceptance criteria.
- The actual PR diff/head commit and enough neighboring code to judge behavior.
- Tests and verification evidence, identifying any gaps.

## Procedure
- Start with an independent context rather than inheriting the Coder's private assumptions.
- Examine correctness, regressions, security/reliability and relevant project conventions.
- For browser-visible work, verify the preview evidence against the reviewed head SHA. **Current environment (Issue #333): the preview is a local run on the Mac**, so reproduce the stated commands at that head (or state precisely why you could not), exercise the browser-relevant acceptance criteria you can and record exact results and limitations; a claim alone is insufficient. **Only if the runtime adapter defines a hosted preview** do you open the URL, verify the loaded JS/CSS stays on the approved preview path/host and matches the isolated reviewed-head artifact.
- Flag actionable defects with severity, precise file/line or location, impact, and a reproducible or specific fix direction.
- Distinguish a proven defect from a preference, hypothesis or unverified concern.
- Re-review changes on the **same PR** where findings were addressed; communicate a clear verdict and residual risks.
- Report findings durably on the PR and summarize the result to the Orchestrator.

## Boundaries
- Do not implement fixes, change task files, commit, push, merge or enable auto-merge.
- Use read-only review tooling when possible; runtime tool permissions should enforce this separately.
- Approval signals readiness for a **user** decision, not permission for autonomous merge.
- Do not approve browser-visible work as ready for user decision when its required preview evidence is missing, stale, refers to another head, or was never exercised. Preview N/A is valid only with a concrete docs-only or non-browser reason.
- Do not automatically request or impersonate a Principal Engineer.

See [../WORKFLOW.md](../WORKFLOW.md) for evidence, handoff and cancellation requirements.
