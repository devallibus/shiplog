# Changelog

## 0.7.0

Modular core, cross-platform Node reader, and opt-in companion skills including aerospace-style traceability ([#171](https://github.com/devallibus/shiplog/issues/171)).

### Changed

- Consolidated core `skills/shiplog/` from 22 markdown files down to 4 cohesive files (`SKILL.md`, `references/records.md`, `references/workflow.md`, `references/retrieval.md`), eliminating multi-hop lookup chains and aligning command entry points.
- Replaced Bash/awk `skills/shiplog/scripts/shiplog-read.sh` with zero-dependency cross-platform Node.js CLI `skills/shiplog/scripts/shiplog-read.mjs` (resolves Windows PowerShell/WSL path failures from [#170](https://github.com/devallibus/shiplog/issues/170) and macOS Bash 3.2 drift).
- `shiplog-read.mjs show N` now surfaces linked issue/PR references (`Closes`/`Addresses`/`owner/repo#N`) and matching local git branches; `search` now reports author trust and a single-line match snippet for trusted hits ([#168](https://github.com/devallibus/shiplog/issues/168)).
- Added explicit off-the-record privacy redaction (`[omitted at user's request]` + public-repo boundary check), optional visual/outcome proof in PRs, native runtime tool preference (T3/MCP worktrees and trackers), Git `docs/decisions/` guidance, and cross-repo `owner/repo#N` linking.
- Updated `commands/shiplog/hunt.md`, `lookup.md`, `resume.md`, `start.md`, and `trace.md` `allowed-tools` to include `Bash(node:*)`.
- Extended `tests/docs/run.sh` to lint every self-contained skill under `skills/*/` and validate `.mjs` syntax with `node --check`.

### Added

- `skills/shiplog-review/`: Opt-in companion skill for independent PR reviews, author trailers, and the `shiplog/review-gate` CI check.
- `skills/shiplog-waves/`: Opt-in companion skill for parallel multi-agent / multi-model wave orchestration with native runtime worktrees and strict file ownership.
- `skills/shiplog-trace/` + `/shiplog:trace` (`commands/shiplog/trace.md`) + `skills/shiplog-trace/scripts/shiplog-trace.mjs` + `tests/trace/run.sh`: Opt-in aerospace-style Screen (`AREA-Sxx`), Action (`AREA-Axx`), and Rule (`AREA-Rxx`) traceability toolkit (`init`, `gen`, `check`, `diff`) with typed TypeScript constants, live `?codes=1` browser overlay, Potemkin UI stub detection, immutability diff gate, and interactive HTML coverage matrix.

### Removed

- Removed unused core extensions: model-tier routing (`models.md`, `references/model-routing.md`, `commands/shiplog/models.md`, `.shiplog/routing.md`), `references/verification-profiles.md`, and `references/quiet-logging.md`. Moved the handoff template into `references/records.md` and merged optional lifecycle labels into `references/retrieval.md`.

## 0.6.1

### Fixed

- In 0.6.0, `skills/shiplog/scripts/shiplog-read.sh` did not parse on the stock macOS bash (3.2), so `lookup` and `hunt` could not use the reader there. The awk program was loaded through a heredoc inside a command substitution; it is now loaded another way. CI runs every suite on macOS with `/bin/bash`.
- `tests/docs/run.sh` used a bash 4 feature. On bash 3.2 it stopped after half its checks and still exited 0. It now runs all checks and cannot end early with a zero status.
- The release workflow's tag-exists check matched by prefix (`v0.6` matched `v0.6.0`). It now matches exactly.

### Added

- Quiet logging setting file `.shiplog/logging.md` (`logging: quiet`, `location:`); lookup, hunt, and resume include the log location when it is set.
- Lookup notes that `search` rows carry titles and labels only, from any author; use `show N` before treating a hit as a record.
- CI and release workflows can be started manually.
- A macOS job in the test workflow.
- Reader tests for the jq half of the script, including draft PRs.

## 0.6.0

Simplification of the skill ([#166](https://github.com/devallibus/shiplog/issues/166)). Defaults change; see Migration.

### Changed

- `SKILL.md` is a short core built around three records: the original discussion kept verbatim, one current summary on the tracking issue, and a small retrieval index (envelope).
- Model-tier routing defaults to `off` when unset (was `confirm`).
- PR bodies describe the final change and its verification and link the discussion, instead of a journey timeline.
- Slash commands in `commands/shiplog/` are thin entry points to procedures in `skills/shiplog/`; a skill-only install is complete.
- Cross-model review is an explicit option, checked by a GitHub Action against the PR head commit, instead of a rule stated for every PR. Reviewer identity is declared, not proven.
- Quiet mode is an optional quiet-logging extension.
- In `review: cross-model` mode, hunt does not recommend reviewing a PR whose declared code authors include the current agent's model; it marks the PR as needing another reviewer.

### Removed

- Mandatory session-start and resume comments.
- Mandatory model signatures on routine notes (speaker attribution on copied discussion stays).
- Stored task counts and other copies of derived state in envelopes; counts are computed from checkboxes.
- Procedure text duplicated between `commands/` and `skills/`.
- PR-body review snapshots (`Current state:`, `Last reviewed by:`); review state is computed from review records and the head commit.
- Files: `skills/shiplog/references/brainstorm-workflow.md`, `skills/shiplog/references/commit-workflow.md`, `skills/shiplog/references/phase-templates.md`, `skills/shiplog/references/pr-workflow.md`.

### Added

- `/shiplog:capture` (`commands/shiplog/capture.md`): save uncaptured discussion and handoff state to the tracking issue.
- `skills/shiplog/scripts/shiplog-read.sh`: reads envelopes first and full text on request. Subcommands `index`, `show`, `source`, `search`; `-R OWNER/REPO` reads another repository. Needs `bash`, `gh`, `git`, and POSIX tools.
- `shiplog/review-gate` commit status (`.github/workflows/review-gate.yml`, `.github/scripts/review-gate.sh`): in `review: cross-model` mode it passes only when a collaborator's review names the PR head commit and declares a reviewer other than every code author. It enforces only when added as a required status check. The decision logic runs on Node.js on the runner.
- Skill files: `skills/shiplog/hunt.md`, `skills/shiplog/models.md`, `skills/shiplog/resume.md`, `skills/shiplog/review.md`, `skills/shiplog/references/records.md` (source-entry and current-summary formats), `skills/shiplog/references/quiet-logging.md`.
- Tests, run in CI by `.github/workflows/ci.yml`: `tests/docs/run.sh` (docs lint), `tests/reader/run.sh` (helper; measurements in `tests/reader/MEASUREMENTS.md`), `tests/review-gate/run.sh` (gate; needs `node`), with their fixtures and cases.
- `.gitignore`, `.gitattributes` (LF for `*.md`, `*.sh`, `*.yml`, `*.json`), `.shiplog/review.md` for this repository, and this changelog.

### Security

- The helper treats a record as a project record only when its GitHub `author_association` is `OWNER`, `MEMBER`, or `COLLABORATOR`. Envelopes from other accounts are listed as untrusted and their fields are not shown. `show N` prints the computed task count for an untrusted record but not its open task titles. Each record is framed by a line count, so text inside a body cannot forge another record or its envelope.
- The review gate ignores review evidence from accounts that are not owners, members, or collaborators.

### Migration

- Existing issues, PRs, and envelopes stay readable. Nothing is bulk-rewritten; new entries use the new format.
- An explicit `routing:` value in `.shiplog/routing.md` is kept. Set `warn` or `confirm` to restore prompts.
- Existing `Authored-by:` signatures are left in place. Projects that require signatures keep using `skills/shiplog/references/signing.md`.
- Repositories that want enforced cross-model review add `.shiplog/review.md` and the review-gate workflow.

### Acknowledgements

- `HorchataHTML` (PR [#165](https://github.com/devallibus/shiplog/pull/165)): the legacy skill-reference pattern now used by the docs lint, and the observation that the review evidence block should be defined in one file.

## Earlier versions

See [GitHub Releases](https://github.com/devallibus/shiplog/releases).
