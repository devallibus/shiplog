---
name: shiplog
description: Preserve project discussion, decisions, and work context in GitHub. Use when creating or updating tracked issues/PRs, recording decisions or handoffs, recalling past discussion, or resuming tracked work.
---

# Shiplog

Keep the original human discussion available for recollection. Give the next session a small, current account of the work. Use GitHub issues, PRs, and repository links; no separate memory service is required.

## When to use it (proactive by default)

Use **shiplog** automatically whenever a tracked issue is active or a durable decision or bug surfaces — do not wait to be asked:

- **Same-turn capture:** On any user constraint, preference, rejection, or pivot, record verbatim `kind: source` and update `kind: state` in the same turn via `node scripts/shiplog-write.mjs capture` (or `open` when no issue exists yet) before replying.
- **Proactive filing:** File and link issues proactively via `node scripts/shiplog-write.mjs open` (trusted-author dedupe) when an audit uncovers a real bug or architectural gap.
- **Pre-handoff / pre-compaction flush:** Flush uncaptured decisions (`capture` or `note --kind decision|handoff`) before handoffs, compaction, or topic pivots.
- **Opt-out:** Skip casual non-project chat, trivial edits without design impact, or `[omitted at user's request]` segments.

## Three records

1. **Original discussion (`kind: source`):** Preserve available human project messages verbatim and in order, with enough assistant text to keep references clear. Keep rejected ideas, doubts, and preferences. Identify the speaker separately from the recorder; never present agent inference as a human decision.
   - **Off-the-record and privacy:** Replace user-requested omissions with `[omitted at user's request]`. Before posting to a public repository, strip private names, secrets, and local paths.
   - **Gaps and corrections:** Save in batches before handoffs or compaction. Record gaps plainly; append corrections with `Corrects: URL` instead of rewriting earlier entries.
2. **Current summary (`kind: state`):** Keep one editable tracking issue body: goal, current decisions (linked to source comments), tasks, checks, and next action. Put settled specs and long research in `docs/decisions/` or `docs/research/` and link them from the issue.
3. **Retrieval index (`<!-- shiplog: -->`):** Start new records with a small `kind` and `summary` envelope. Read indexes or chronological through-lines first with `node scripts/shiplog-read.mjs` (`index`, `show`, `search`, `timeline`) before loading full bodies. Task counts come from checkboxes.

## Working rules

- **Verify live state first:** Inspect the actual branch, diff, checks, and PR head before starting or resuming; live code beats stale prose.
- **Files on disk are not approval:** On startup, resume, or pivot, check `docs/memory/INDEX.md` (if present) and `docs/decisions/`. Never revive `[RETIRED]` tools or treat `[UNAPPROVED]` files as canon.
- **Prefer native runtime tools:** Use host-native worktree, issue, PR, or delegation tools (such as T3 Code or MCP trackers) instead of fighting them with raw shell worktrees.
- **Visual and outcome proof:** Include screenshots, clips, renders, or before/after tables in PRs for user-visible changes.
- **Cross-repo work:** Link related issues or PRs with explicit `owner/repo#N` references.
- **Honest closure:** Report checks not run. Close only scope backed by merged or verified evidence.

## Procedures (1-hop)

Resolve paths relative to this file:

| Need | Read |
|---|---|
| Write formats, envelopes, atomic writer CLI (`open`, `capture`, `note`), handoffs, PR templates | [references/records.md](references/records.md) |
| Plan, start, proactive capture, discovery, commit, PR, and resume | [references/workflow.md](references/workflow.md) |
| Hunt open work, lookup, `timeline` through-line, reader CLI, optional labels | [references/retrieval.md](references/retrieval.md) |
| Opt-in lifecycle hooks (`SessionStart`, `PreCompact`, `Stop`) | [references/hooks.md](references/hooks.md) |

## Optional companion skills

Install or load only when a project opts in; core **shiplog** needs none of them:

- **shiplog-memory:** Git-tracked Central Memory (`docs/memory/`) with retired/unapproved path fences, topic routing, drift checks, and compact worker briefs.
- **shiplog-review:** Cross-model PR review protocol, commit trailers, and the `shiplog/review-gate` CI check.
- **shiplog-waves:** Multi-model task routing (`shiplog-route.mjs`), T3 Code/Claude/Codex thread orchestration, and one-writer-per-file parallel waves.
- **shiplog-trace:** Immutable Screen/Action/Rule codes (`AREA-Sxx`, `AREA-Axx`, `AREA-Rxx`), live `?codes=1` overlays, and automated coverage matrices.
