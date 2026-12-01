---
name: shiplog-waves
description: Coordinate parallel multi-agent and multi-model waves with strict file ownership, native runtime worktrees, visual review proof, and cross-repo links.
---

# Shiplog waves

Opt-in companion skill to **shiplog** for running parallel worker agents or threads (such as T3 Code Mission Control, subagents, or cross-provider waves). Use only when delegation is authorized and the work splits into genuinely independent lanes.

## When to fan out

- Split only into independent lanes where no worker blocks another's inputs.
- Keep small, tightly coupled, or sequential changes local in one session.
- Parallel read-only exploration is always safe, but read-only review by the same model does not satisfy a cross-model review gate.

## One writer per file or directory

- Assign every worker an explicit directory or file set. Two active lanes must **never** edit the same file.
- Shared files (`CHANGELOG.md`, lockfiles, tracking issue summaries, project charters, registries) stay with the coordinator or one named owner.
- **Checkout isolation:** Prefer the host runtime's native isolation (for example, worktree-isolated subagents or host delegation tools such as T3 Code's `delegate_task` / `t3_thread_launch`). Create raw `git worktree add` directories in the shell only when the runtime has no native worktree mechanism.

## Wave brief contract

Every worker prompt must be self-contained (assume zero parent chat history):

- **Goal:** One concrete outcome (and Action/Screen IDs if the repo uses **shiplog-trace**).
- **Canon & path fences:** When the repo has `docs/memory/INDEX.md`, paste a compact memory brief (`brief --topic ... --paths ... --compact` from **shiplog-memory**, or the matching fences and locked rules from `docs/memory/`) so zero-history workers never revive `[RETIRED]` tools or treat `[UNAPPROVED]` artifacts on disk as canon.
- **Owned paths:** Exact directories/files the worker may create or modify.
- **Forbidden changes:** Out-of-scope files, interfaces, decisions, and git actions (e.g., *"Do not run `git commit` or push; coordinator reconciles"*).
- **Stop conditions:** When to pause and report instead of widening scope.
- **Checks & proof:** Exact commands to run, plus visual/outcome proof (screenshots, MP4 attachments, interactive HTML, or before/after tables) for any user-visible change.
- **Report format:** Changed files, commit/diff summary, check results, unverified gaps, and discovered follow-ups.

## Coordinator verification and cleanup

Treat every worker report as a claim until verified:

1. Compare reported changes against actual diffs (`git status`, `git diff`) and verify zero edits outside owned paths.
2. Inspect check outputs directly (or re-run checks) and inspect visual proof when user-facing.
3. Reconcile shared files, commit cleanly, and link cross-repo dependencies with `owner/repo#N`.
4. Record only durable outcomes, decisions, failed approaches, and open risks in the tracking issue or `docs/decisions/` — never spam one issue comment per dispatch.
5. **Cleanup:** Settle or close finished host threads (when the host supports thread lifecycle management, such as `t3_thread_organize` `settle`) and remove merged shell worktrees together with their build outputs (`git worktree remove PATH` and `git branch -d BRANCH`). Report cleanup only after it runs.
