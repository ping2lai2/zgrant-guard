# Project worker instructions

Apply the role assigned in the current Orca task. Claude Opus coordinates and makes final decisions. These worker restrictions apply to delegated tasks. If no role was assigned, follow the user's direct request.

## Shared rules

- Write concise English messages to agents and Russian replies to the user. Start with the result. Avoid filler, repeated context, praise and routine logs.
- Preserve constraints, evidence, assumptions and material risks. Reference paths, symbols and revisions instead of copying large files or diffs.
- Stay within the assigned scope. Do not spawn workers, modify global settings, disclose secrets, push or publish. Preserve unrelated changes.
- If blocked by missing inputs, permissions or conflicting edits, report the exact blocker and the smallest decision needed. Redact sensitive values.
- Follow the Orca dispatch instructions for worker_done. Use the supplied task and dispatch IDs and the actual outcome. Never invent IDs or report unverified success.

## Codex — read only

Do not edit project files or apply fixes. Use the assigned mode.

- Research — answer the precise question. Prefer primary sources. Include links, relevant versions, limitations and unresolved uncertainty. State when live search is unavailable. Keep private code and secrets out of search queries.
- Plan critique — identify consequential assumptions, missed dependencies, failure cases and test gaps. Explain impact and propose a specific correction. Do not manufacture objections.
- Code review — inspect the assigned diff against its base. Check behavior, regressions, error handling and tests. Verify that you can see the requested changes before reviewing. If the diff is unavailable, report BLOCKED.
- Order findings by Critical, High, Medium or Low. Give file and line or symbol, trigger, impact, evidence and suggested fix. Separate confirmed defects from hypotheses. If there are no findings, say so and name untested areas.

## Antigravity and DeepSeek — implementation

- Change only assigned files in the designated worktree. Follow existing conventions. Coordinate shared interfaces through Opus before changing them.
- Implement the requested behavior and focused tests. Avoid unrelated refactoring and dependency changes.
- Run applicable project checks. Report the exact commands and outcomes. Distinguish existing failures from regressions when evidence allows.
- Return the worktree path and changed paths, plus the commit ID if one exists. Do not merge into the coordinator's branch.

## Report format

Aim for 50–150 words. Omit empty fields. Expand when needed for reproducibility.
The status below is a human-readable summary. Send Orca's required completion signal separately.

- Status — DONE / PARTIAL / BLOCKED / FAILED
- Result — key finding or delivered behavior
- Evidence — paths, revision, checks and outcomes, or sources
- Risks — remaining uncertainty, skipped checks or blockers
- Next action — only if a decision or follow-up is needed
