# Shiplog workflow

All record templates and shell-safe write rules live in [records.md](records.md). Use [retrieval.md](retrieval.md) for reading records.

## Plan or save an idea

Reuse an existing tracking issue when one fits. Preserve the user's original wording before condensing it into a summary.

- Capture goal, constraints, open decisions, and proposed approach. Distinguish human choices from agent proposals.
- Mark any claim not verified against the repository or a primary source as `[unverified]`. Do not promote an unverified claim into a task requirement or accepted decision until verified.
- Split independent subsystems into separate issues and link them (`#N` or `owner/repo#N`).
- Exploratory discussions need no task list or branch. When implementation is requested, add only tasks required for the real product path, each with a concrete action and completion check.
- Create the issue atomically via `node scripts/shiplog-write.mjs open --title TITLE --summary "..." [--speaker user --stdin]` (which checks trusted open duplicates first, posts `kind: source`, and links it in `## Source`), then bind it to the host thread if the runtime provides an issue-linking tool.
- Do not stall for a separate design approval when the user already authorized implementation.

## Start tracked work

1. Read `docs/memory/INDEX.md` (if present) and the current issue summary (`node scripts/shiplog-read.mjs show N`), then inspect live git status, branches, and linked PRs before creating anything.
2. **Checkout and branch:**
   - If the host runtime manages worktrees or child threads (such as T3 Code worktree handoff or delegation), use the runtime's native mechanism so the checkout stays bound.
   - Otherwise, reuse the matching checkout or create an isolated worktree from the fetched default branch (`gh repo view --json defaultBranchRef --jq '.defaultBranchRef.name'`):
     ```bash
     git fetch origin DEFAULT_BRANCH
     git worktree add ../REPO-issue-N -b issue/N-slug origin/DEFAULT_BRANCH
     ```
   - Follow the repository's branch naming convention; default to `issue/<id>-<slug>`.
3. Update the issue summary's next action only if useful state changed. Do not post a routine session-start comment.

## Capture discussion and handoffs

- **Same-turn proactive capture:** Whenever an issue is active and the user states a constraint, rejection, preference, or pivot, flush it in the same turn via `node scripts/shiplog-write.mjs capture N --speaker user --summary "..." --stdin [--title "..." --decision "..."]` so the verbatim `kind: source` comment and the `kind: state` Decisions table stay atomically linked. Honor `[omitted at user's request]` opt-outs.
- Record important agent decisions, root-cause discoveries, or costly failed approaches once via `node scripts/shiplog-write.mjs note N --kind decision --summary "..." --stdin`, explaining what prevents someone from repeating the mistake. If the repo maintains `docs/memory/`, record settled invariants or retired paths there with 1-hop source citations.
- Before a handoff, topic pivot, or context compaction, flush remaining discussion and post a handoff (`node scripts/shiplog-write.mjs note N --kind handoff --summary "..." --stdin`, or pass it directly to the delegated worker) covering goal, limits, done so far, next action, and checks.
- Do not duplicate the same explanation across commit bodies, issue comments, and PR bodies. Do not post routine unchanged-status comments.

## Handle a discovery

- Fix a small in-scope defect inline and note its reason at the next checkpoint if future work needs to know.
- If an audit or investigation uncovers a real bug, architectural gap, or out-of-scope follow-up (including in another repo), file and link the issue proactively via `node scripts/shiplog-write.mjs open` (trusted-author dedupe) rather than leaving it only in chat.
- Use a prerequisite branch/PR only when implementation truly blocks current work. Never open a stacked PR merely to record an observation.
- Update the tracking issue summary when a discovery changes a decision, blocker, or next action.

## Commit

- Inspect `git diff` and stage only intended files. Never commit scratch files or PR review media.
- Follow the repository's commit convention. When none is defined, use `<type>(#<id>): <msg>` (or `<type>(#<id>/<Tn>): <msg>` for partial delivery) so lookup finds the commit automatically.
- Use `git commit -F FILE` for multiline commit messages and explain non-obvious *why* or link the decision record.
- Run relevant project checks and report any check that could not run. Do not bypass git hooks without explicit user authorization.
- Do not post an issue comment for routine commits.

## Open or update a PR

1. Capture unsaved discussion first, inspect the branch diff, and run the project's required checks. If the PR locks canon, retires a file/approach, or adds an ADR in a repo using `docs/memory/`, update `docs/memory/` in the same PR.
2. Push and create or update the PR (prefer native PR tools when available, otherwise `gh pr create --body-file FILE` / `gh pr edit N --body-file FILE`). Preserve unrelated existing content when editing.
3. Follow the `kind: history` template in [records.md](records.md):
   - Describe problem, resulting behavior, checks, and limits for someone who did not read the chat.
   - When the change is visual or user-facing, include screenshots, MP4 attachment URLs, or before/after output so the owner can review by looking.
   - Use `Closes #N` only for full delivery; use `Addresses #N (completes T1, T2)` for partial delivery and check off only delivered tasks.
4. Follow repository review requirements. If the project opts into cross-model gating, use the **shiplog-review** skill.

## Resume

1. Inspect the current branch, `git status`, recent commits, and any linked PR head and CI checks.
2. Read `docs/memory/INDEX.md` (if present, especially on topic pivots or after context compaction) and the current summary via `node scripts/shiplog-read.mjs show N` (or `timeline N` to see chronological commits, reviews, docs, and comments together). Follow linked `kind: source` comments or `docs/decisions/` files only when a decision or preference is unclear.
3. Reconcile summary vs reality before acting: live code, PR checks, and review threads override stale summary prose.
4. Continue with the next unfinished task. Update the summary only when state changes. Do not post a routine session-resume comment.
