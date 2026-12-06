# Changelog

## 0.10.0

Executable multi-model routing, T3 Code & Claude App coordinator/child orchestration, atomic issue filing (`open`/`note`), chronological Git + GitHub `timeline`, and Codex/T3/active-issue hook upgrades ([#179](https://github.com/devallibus/shiplog/issues/179), [#180](https://github.com/devallibus/shiplog/issues/180), [#181](https://github.com/devallibus/shiplog/issues/181), [#182](https://github.com/devallibus/shiplog/issues/182)).

### Added

- `skills/shiplog-waves/scripts/shiplog-route.mjs`, `skills/shiplog-waves/data/models.json`, `skills/shiplog-waves/references/{routing,runtimes}.md`, `commands/shiplog/waves.md` (`/shiplog:waves`), `.shiplog/routing.json`, and `tests/router/run.sh`: Zero-dependency executable model router (`profiles`, `models`, `pick`, `init`, `validate`, `sync`) with 8 canonical task profiles, curated practitioner cards, 4-layer user/team configuration (`.shiplog/routing.json` > `~/.shiplog/routing.json` > `~/.shiplog/cache/models.json` > shipped `data/models.json`), custom models/profiles, `disabled_providers`/`disabled_models`, `default_coordinator`, live T3 `orchestrator_capabilities` intersection with effort clamping and multi-binding fallback, `--exclude-authors` cross-vendor review selection, and T3 Code / Claude App / Codex playbooks ([#182](https://github.com/devallibus/shiplog/issues/182)).
- `shiplog-write.mjs open` and `note`: Atomic issue filing with trusted-author-only open-issue deduplication (exit code `4` on match unless `--no-dedupe`), optional initial `kind: source` comment + decision-table linking, and enveloped `decision`/`handoff` comments ([#180](https://github.com/devallibus/shiplog/issues/180)).
- `shiplog-read.mjs timeline <N | TEXT> [--limit N] [--offline] [--json]`: Chronological through-line stitching GitHub issues, PRs, trusted comments, and review verdicts with local git commits, parsed `Authored-by:`/`Co-Authored-By:` model trailers, and `docs/{memory,decisions,research}/` citations, with full `--offline` local degradation ([#181](https://github.com/devallibus/shiplog/issues/181)).
- Added `shiplog-route.mjs --help` to the Windows PowerShell CLI smoke check in `.github/workflows/ci.yml`.

### Changed

- `skills/shiplog/scripts/shiplog-hook.mjs` and `skills/shiplog/references/hooks.md`: Added `--host codex` + auto-detection, active `issue/<N>-*` highlight and `shiplog-route.mjs` hint on `session-start`, non-blocking dirty/ahead issue-branch capture reminders on `pre-compact`/`stop` (keeping `--block` scoped strictly to deterministic `docs/memory/` drift), and T3 Code / Claude App / Codex setup docs ([#180](https://github.com/devallibus/shiplog/issues/180)).
- Evolved `skills/shiplog-waves/SKILL.md` in place with Mode A (scoped lane worker) vs Mode B (dedicated issue owner) contracts, coordinator single-writer rules, and 2-tier auto-dispatch guardrails ([#182](https://github.com/devallibus/shiplog/issues/182)).
- Updated `skills/shiplog/SKILL.md`, `skills/shiplog/references/{workflow,records,retrieval}.md`, `skills/shiplog-review/SKILL.md`, `commands/shiplog/{plan,lookup}.md`, `README.md`, and `CONTRIBUTING.md` ([#179](https://github.com/devallibus/shiplog/issues/179)).

## 0.9.0

Proactive-by-default tracking, atomic writer CLI (`shiplog-write.mjs`), and opt-in lifecycle hooks (`shiplog-hook.mjs`) for Claude Code and Antigravity ([#177](https://github.com/devallibus/shiplog/issues/177)).

### Added

- `skills/shiplog/scripts/shiplog-write.mjs` + `tests/writer/run.sh`: Zero-dependency cross-platform atomic writer (`source`, `decide`, `state`, `capture`) with `-R OWNER/REPO` support, PowerShell-safe OS temp JSON payloads, dynamic backtick fencing, envelope normalization, and automatic Decisions-table linking in `kind: state` issue bodies.
- `skills/shiplog/scripts/shiplog-hook.mjs`, `skills/shiplog/references/hooks.md`, `skills/shiplog/hooks/antigravity.hooks.json`, `skills/shiplog/hooks/claude.settings.json`, and `tests/hooks/run.sh`: Opt-in lifecycle hooks for `SessionStart` (injects active branch, compact `docs/memory/` brief, and open issue index), `PreCompact`, and loop-safe `Stop` drift checks supporting both Antigravity camelCase protojson and Claude Code JSON contracts.
- Added PowerShell `--help` smoke checks for `shiplog-write.mjs` and `shiplog-hook.mjs` in `.github/workflows/ci.yml`.

### Changed

- `skills/shiplog/SKILL.md` and `skills/shiplog/references/workflow.md`: Replaced passive trigger wording with proactive-by-default same-turn capture triggers (user constraints/rejections/pivots, proactive bug/gap filing, pre-handoff/pre-compaction flush) while keeping `[omitted at user's request]` opt-outs.
- `skills/shiplog/references/records.md`, `commands/shiplog/capture.md`, `skills/shiplog-memory/SKILL.md`, `README.md`, and `CONTRIBUTING.md`: Documented `shiplog-write.mjs`, lifecycle hooks, Decisions tables, and workspace-local (`.agents/skills/` + `.claude/skills/`) vs global installation.

## 0.8.0

Central Memory companion skill (`shiplog-memory`) and core reader closed-issue / local-doc recall ([#175](https://github.com/devallibus/shiplog/issues/175)).

### Added

- `skills/shiplog-memory/` + `/shiplog:memory` (`commands/shiplog/memory.md`) + `skills/shiplog-memory/scripts/shiplog-memory.mjs` + `tests/memory/run.sh`: Opt-in, self-contained Central Memory toolkit (`init`, `brief`, `delta`, `check`, plus `bootstrap` alias for `delta --all`). Stores git-tracked team canon in `docs/memory/INDEX.md` (≤120 lines) and `docs/memory/topics/<slug>.md` (≤150 lines) with optional gitignored `.shiplog/local.md` machine-local overlay.
- Path-bound fences (`RETIRED`, `UNAPPROVED`, `LOCKED`) with bidirectional glob/directory matching (including Windows backslash normalization) and workspace disk checks (`STILL ON DISK — DO NOT USE`, `ON DISK — UNVETTED`) always emitted at the top of `brief` and never truncated by `--budget`.
- Live drift detection combining unindexed `docs/{decisions,design,research}/*.md`, commits since the last commit touching `docs/memory/`, and trust-gated GitHub issue/PR deltas strictly newer than `synced_at` (stamped from GitHub's max `updated_at` via `delta --stamp`), degrading gracefully offline.
- 1-hop cross-repo federation via `brief --include-linked` and `brief -R OWNER/REPO`, plus CI validation via `check [--strict]`.
- Added `.shiplog/local.md` to `.gitignore` and PowerShell `--help` smoke check for `shiplog-memory.mjs` in `.github/workflows/ci.yml`.

### Changed

- `skills/shiplog/scripts/shiplog-read.mjs`: Added `--state open|closed|all`, `--label`, and `--since` flags to `index` (emitting `closed-issue`, `merged-pr`, and `closed-pr` types for closed records while preserving the 9-column TSV contract), and extended `search` to include local `docs/**/*.md` hits (`doc <path>:<line> <snippet>`).
- Updated `skills/shiplog/SKILL.md`, `references/retrieval.md`, `references/workflow.md`, and `skills/shiplog-waves/SKILL.md` to prevent disk-state illusions and inject compact `Canon & path fences` into zero-history worker briefs.

### Security

- Validated `-R` and `GH_REPO` repository slugs in `shiplog-read.mjs` and `shiplog-memory.mjs` against `OWNER/REPO` traversal patterns.
- `shiplog-memory.mjs check` hard-fails if `.shiplog/local.md` is tracked in git, and `brief` refuses `Sibling Repos` from a tracked `.shiplog/local.md`.

## 0.7.1

Reader and `shiplog-trace` hardening from the 0.7.0 cross-model review ([#173](https://github.com/devallibus/shiplog/issues/173)).

### Fixed

- `shiplog-trace.mjs`: tighten code/UI scanning so stray quoted strings (such as log messages) no longer spoof code wiring or hide `POTEMKIN_STUB` actions, while continuing to flag retired-ID leaks anywhere in live code.
- `shiplog-trace.mjs`: validate `screens`/`actions`/`rules` as arrays, check that explicit `area` matches the ID prefix, reject unknown CLI flags and missing values starting with `--`, escape `project` in TS headers and `|` in Markdown tables, add pill styling for `UNEXPECTED_DEFERRED`, place `<!-- GENERATED BY shiplog-trace.mjs -->` at the top of generated HTML reports, and use `Object.prototype.hasOwnProperty` in `trace-overlay.js` so prototype keys (like `constructor`) cannot spoof catalog entries.
- `shiplog-read.mjs`: strip control characters from `source` bodies, neutralize leading `==>` lines in untrusted `--include-untrusted` bodies so they cannot forge record headers, handle multi-word queries in `search` snippets, and preserve local branch/commit lookups when `GH_REPO` is set in the environment without `-R`.
- Phrased host-specific tool names in `skills/shiplog/SKILL.md` and `skills/shiplog-waves/SKILL.md` as examples of host-native tools.

### Added

- Cross-platform mock-`gh` live-path tests in `tests/reader/run.sh` covering `index`, `show` (`--paginate --slurp` + local branches), `source` (leading-zero normalization, comment-to-issue ownership rejection, untrusted boundary neutralization), and `search` (trust gating + multi-word snippets).
- Regression tests in `tests/trace/run.sh` for strict flag parsing, registry validation, stray quoted-string Potemkin checks, HTML report marker placement, and prototype-safe overlay lookups.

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
