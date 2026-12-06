---
name: shiplog-review
description: Run and verify independent PR reviews and cross-model review gates for repositories using shiplog.
---

# Shiplog review

Opt-in companion skill to **shiplog** for structured PR reviews, commit-author attribution, and the `shiplog/review-gate` CI check. Read [references/policy.md](references/policy.md) for gate modes, freshness rules, author trailers, and Action setup.

## Check review state

1. Read repository requirements: branch protection or rulesets, required checks, and `.shiplog/review.md` (`review: project` when absent).
2. Read the PR head commit: `gh pr view N --json headRefOid,commits,body` (or native PR tool).
3. Collect evidence from owner/member/collaborator accounts: native GitHub reviews (`gh api repos/O/R/pulls/N/reviews`) and comments carrying `Reviewed-by:` (`gh pr view N --json comments`).
4. A review is **current** only when its reviewed commit equals the PR head SHA (full SHA or unique 7+ char prefix; native reviews use `commit_id`). Any older push makes prior reviews stale.
5. Report exact evidence: reviewer, disposition, reviewed commit, and freshness. Never invent an approval. Bot findings and "no findings" notes are not approvals.

In `cross-model` mode, the `shiplog/review-gate` commit status evaluates the same rule automatically. When **shiplog-waves** is installed, run `shiplog-route.mjs pick review --exclude-authors <authors>` to pick a qualifying cross-vendor reviewer automatically.

## Post a review

1. Read the requirements and full diff at the current head (`gh pr diff N`).
2. If approving with follow-ups, open the follow-up issue first so its number can be linked.
3. Post one comment (`gh pr comment N --body-file FILE` or native PR respond tool):

```markdown
<Findings, or "No blocking findings." Tag non-blocking items [follow-up].>

Reviewed-by: <family>/<version> (<tool>[, <qualifier>])
Disposition: approve | approve-with-follow-ups | request-changes
Scope: <what you checked, e.g. full diff + test output>
Reviewed commit: <full head SHA>
Follow-ups: #<issue> | none
```

- Always declare your true model identity; never write `human/...` for an agent.
- In `cross-model` mode, inspect the PR commits' `Authored-by:` and `Co-Authored-By:` trailers (plus any `Last-code-by:` line). If your model matches any declared code author, state plainly that your review does not satisfy the cross-model gate.
- Never copy review state into the PR body; state is computed from review evidence and the head SHA.
