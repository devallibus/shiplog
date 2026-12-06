---
name: shiplog-waves
description: Coordinate parallel multi-agent, multi-model waves with task-profile model routing, strict file ownership, native runtime worktrees, and verified settle-out.
---

# Shiplog waves

Opt-in companion to **shiplog** for running parallel worker threads (T3 Code, Claude App or Claude Code, Codex, Antigravity, or any host with child agents) and routing each lane to the right model. Use only when delegation is authorized and the work splits into independent lanes.

| Need | Read |
|------|------|
| Task profiles, per-user and per-team config, CLI reference, cross-model review routing | [references/routing.md](references/routing.md) |
| Host playbooks: T3 Code, Claude App / Claude Code, Codex, Antigravity | [references/runtimes.md](references/runtimes.md) |

Routing runs through `scripts/shiplog-route.mjs` (Node 18+, no dependencies) over the curated registry `data/models.json`. Anyone can override that registry per user or per repo without editing it.

## Coordinator loop

1. **Capture:** collect the asks, findings, and follow-ups for this wave.
2. **Dedupe and file:** search existing issues first; file or update one tracking issue per real unit of work.
3. **Route:** pick a model per lane with `node scripts/shiplog-route.mjs pick <profile>`, passing the host's live capabilities when available. Use the emitted `target`; keep the fallback chain for retries.
4. **Dispatch:** start one child thread per lane with a self-contained brief (below) and the host's native isolation.
5. **Verify and settle:** treat each report as a claim, check it (below), reconcile shared files, then settle or close the child threads.

## Worker modes

- **Mode A, scoped lane worker:** owns an explicit file set inside a shared wave. Commits on its own branch or worktree, never pushes or comments on issues, and reports back to the coordinator.
- **Mode B, dedicated issue owner:** owns one whole issue end to end (branch, PR, review request) and links its own PR to the issue.

## Ownership rules

- **One writer per file.** Two active lanes never edit the same file or directory.
- **Coordinator owns shared state:** the shared tracking issue, `CHANGELOG.md`, versions, lockfiles, registries, and integration wiring. Workers propose changes to these in their report.
- Prefer host-native isolation (worktree-isolated children). Create raw `git worktree add` directories only when the host has none, and remove them after merge.

## Auto-dispatch guardrails

- **Tier 1, dispatch without asking:** read-only research, review, and Mode A lanes the user already approved for this wave.
- **Tier 2, confirm first:** new Mode B owners, anything that pushes, opens PRs, comments publicly, spends notable credits, or touches files outside the approved plan.
- Stop and ask when a lane needs a file another lane owns, or when routing returns no candidate.

## Wave brief contract

Every brief must stand alone (the worker has zero parent history):

- **Goal:** one concrete outcome, with issue number and Action/Screen IDs when the repo uses **shiplog-trace**.
- **Canon and path fences:** when the repo has `docs/memory/INDEX.md`, paste the **shiplog-memory** brief (`brief --topic ... --paths ... --compact`) so workers never revive `[RETIRED]` tools or treat `[UNAPPROVED]` files as canon.
- **Mode, owned paths, forbidden changes:** Mode A or B, exact files the worker may touch, and what it must not do (shared files, pushes, issue comments).
- **Stop conditions:** when to report instead of widening scope.
- **Checks and proof:** exact commands, plus visual proof (screenshots, clips, before/after tables) for user-visible changes.
- **Report format:** branch and commit, changed files, check output, unverified gaps, candidate follow-ups, and an `Authored-by:` identity so review routing can exclude the author.

## Verification and cleanup

1. Compare reported changes with the real diff (`git status`, `git diff --stat`) and confirm zero edits outside owned paths.
2. Re-run or inspect the checks yourself, and inspect visual proof when user-facing.
3. Route review with the review profile and `--exclude-authors` set to the lane's `Authored-by` identities, so no model reviews its own work.
4. Reconcile shared files, commit cleanly, and link cross-repo dependencies as `owner/repo#N`.
5. Record only durable outcomes, decisions, failed approaches, and open risks in the tracking issue or `docs/decisions/`, not one comment per dispatch.
6. **Cleanup:** settle finished threads (for example T3 `t3_thread_organize` with `settle`) and remove merged worktrees with their build output. Report cleanup only after it runs.
