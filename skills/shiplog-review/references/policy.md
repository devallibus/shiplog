# Review policy, trailers, and CI gate

## Closure evidence

Close only scope backed by evidence: a commit on the default branch, a merged PR, or a linked decision. Memory, an unmerged branch, or an open PR is not closure evidence. Use `Addresses #N (completes T1, T2)` for partial delivery and leave unfinished tasks open.

## Modes (`.shiplog/review.md`)

`.shiplog/review.md` holds one line: `review: project` (default when absent) or `review: cross-model`.

- **`project`:** Follow the repository's own branch protection, required checks, and review setup. No shiplog gate applies.
- **`cross-model`:** Require a current approval from an `OWNER`, `MEMBER`, or `COLLABORATOR` whose declared reviewer differs from every declared code author. A current `request-changes` blocks until a newer qualifying approval appears.

"Different" means a different lowercased `<family>/<version>` string. A new session of the same model is not different. A human reviewer (`Reviewed-by: human/<login>` or a native approval from a trusted human user account) always counts.

## Author trailers and signatures

Model signatures are optional unless the project requires them. In `review: cross-model` mode, commits must declare code authors so model reviewers can be compared against them (human approvals pass even without trailers):

```text
Authored-by: <family>/<version> (<tool>[, qualifier])
```

- `Authored-by` and `Co-Authored-By` trailers on PR commits (plus legacy `Last-code-by:` in the PR body) form the code-author set. Every declared author counts, so a trivial follow-up edit by a second model cannot launder the primary author's code.
- Without a declared author, a model's approval fails in `cross-model` mode; a human approval still passes.
- **Limits:** Identity is declared, not cryptographically proven. The gate prevents accidental self-approval and strictly enforces commit freshness. Never rewrite historical signatures or trailers.

## Enabling the GitHub Action

From `devallibus/shiplog`, copy `.github/workflows/review-gate.yml` and `.github/scripts/review-gate.sh`, then add `.shiplog/review.md`.

On PR, review, and comment events, the workflow checks out the gate script from the **default branch** (never PR code) and posts commit status `shiplog/review-gate` on the PR head SHA. Enforce it by adding `shiplog/review-gate` as a required status check in branch protection or a ruleset.
