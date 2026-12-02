---
name: shiplog
description: Preserve project discussion, decisions, and work context in GitHub. Use when creating or updating tracked issues/PRs, recording decisions or handoffs, recalling past discussion, or resuming tracked work.
---

# Shiplog

Keep the original human discussion available for recollection. Give the next session a small, current account of the work. Use GitHub issues, PRs, and repository links; no separate memory service is required.

## When to use it (proactive by default)

Use **shiplog** automatically whenever a tracked issue is active or a durable decision or bug surfaces — do not wait to be asked:

- **Same-turn capture:** On any user constraint, preference, rejection, or pivot, record verbatim `kind: source` and update `kind: state` in the same turn via `node scripts/shiplog-write.mjs capture` before replying.
- **Proactive filing:** File and link issues proactively when an audit uncovers a real bug or architectural gap.
- **Pre-handoff / pre-compaction flush:** Flush uncaptured decisions before handoffs, compaction, or topic pivots.
- **Opt-out:** Skip only casual non-project chat, trivial edits with no design impact, or user-requested `[omitted at user's request]` segments. An idea may stay a discussion issue without a branch or task list.

## Three records

1. **Original discussion (`kind: source`):** Preserve available human project messages verbatim and in order. Include enough assistant text to understand references and answers. Keep rejected ideas, doubts, and preferences even when they do not change the code. Identify the speaker separately from the agent that records the text. Never present an agent inference as a human decision.
   - **Off-the-record and privacy:** When the user asks to omit something, replace only that segment with `[omitted at user's request]`. Before posting to a public repository, strip private project names, secrets, and local-only references.
   - **Gaps and corrections:** Save in batches at checkpoints and before a handoff or context reduction. Do not invent unavailable messages; record gaps plainly. Add corrections as new linked entries and leave earlier wording intact.
2. **Current summary (`kind: state`):** Keep one editable summary in the tracking issue body: goal, current decisions (linked to their source entries), tasks, checks, and next action. Update it when facts change. Put settled specifications, architecture records, and long research in repository files (`docs/decisions/`, `docs/research/`) and link them from the issue rather than burying them in comments.
3. **Retrieval index (`<!-- shiplog: -->`):** Start new records with a small `kind` and `summary` envelope. Read indexes first with `node scripts/shiplog-read.mjs` before loading full bodies. Task counts come from checkboxes, never stored metadata.

## Working rules

- **Verify live state first:** Before starting or resuming, inspect the actual branch, diff, checks, and PR head. Live code and checks beat stale summary text.
- **Files on disk are not approval:** On session start, resume, or topic pivot, check `docs/memory/INDEX.md` (if present) and `docs/decisions/`. Never revive `[RETIRED]` tools or treat `[UNAPPROVED]` artifacts on disk as canon.
- **Prefer native runtime tools:** When the host provides native worktree, issue, PR, or delegation tools (for example, built-in runtime worktrees, MCP trackers, or orchestrator tools like T3 Code), use them instead of fighting them with raw shell worktrees or duplicate CLI calls.
- **Visual and outcome proof:** When a change affects UI, visuals, media, or user-visible output, show it (screenshots, MP4 attachments, interactive renders, or before/after tables) in the PR so the user can review by looking, not only by reading diffs.
- **Cross-repo work:** Link related issues or PRs across repositories with explicit `owner/repo#N` references.
- **Honest closure:** Report checks not run. Close only scope backed by merged or verified evidence.

## Procedures (1-hop)

All core rules live inside this directory; resolve paths relative to this file.

| Need | Read |
|---|---|
| Write formats, envelopes, atomic writer CLI, handoffs, PR templates | [references/records.md](references/records.md) |
| Plan, start, proactive capture, discovery, commit, PR, and resume | [references/workflow.md](references/workflow.md) |
| Hunt open work, lookup past discussion, reader CLI, optional labels | [references/retrieval.md](references/retrieval.md) |
| Opt-in lifecycle hooks (`SessionStart`, `PreCompact`, `Stop`) | [references/hooks.md](references/hooks.md) |

## Optional companion skills

Install or load these only when a project opts in; core **shiplog** needs none of them:

- **shiplog-memory:** Git-tracked Central Memory (`docs/memory/`) with retired/unapproved path fences, topic routing, drift checks, and compact worker briefs.
- **shiplog-review:** Cross-model PR review protocol, commit trailers, and the `shiplog/review-gate` CI check.
- **shiplog-waves:** Parallel multi-agent / multi-model wave orchestration with one writer per file.
- **shiplog-trace:** Aerospace-style immutable Screen/Action/Rule codes (`AREA-Sxx`, `AREA-Axx`, `AREA-Rxx`), live `?codes=1` overlays, and automated coverage matrices.
