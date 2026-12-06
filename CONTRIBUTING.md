# Contributing to shiplog

Thanks for contributing. This file covers repository layout, tests, versioning, and workflow rules.

## Repository layout: self-contained skills, one definition per rule

- Every skill lives in its own directory under `skills/<name>/` (`shiplog`, `shiplog-memory`, `shiplog-review`, `shiplog-waves`, `shiplog-trace`). Each skill must be self-contained: all links resolve inside that skill directory and every file in it is reachable from its `SKILL.md`.
- `commands/shiplog/*.md` are thin plugin entry points pointing to files under `skills/`; none restates skill rules.
- Each rule is defined in exactly one file. Link to it rather than copying it.

## Tests

```bash
bash tests/docs/run.sh          # skill/command docs lint + JS/shell syntax
bash tests/docs/run.sh --self-test
bash tests/reader/run.sh        # skills/shiplog/scripts/shiplog-read.mjs
bash tests/writer/run.sh        # skills/shiplog/scripts/shiplog-write.mjs
bash tests/hooks/run.sh         # skills/shiplog/scripts/shiplog-hook.mjs & templates
bash tests/memory/run.sh        # skills/shiplog-memory/scripts/shiplog-memory.mjs
bash tests/router/run.sh        # skills/shiplog-waves/scripts/shiplog-route.mjs
bash tests/trace/run.sh         # skills/shiplog-trace/scripts/shiplog-trace.mjs
bash tests/review-gate/run.sh   # .github/scripts/review-gate.sh
```

All eight suites run offline in CI via [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on Ubuntu, macOS, and Windows. They require `node` (18+), `bash`, and `git` (Git Bash on Windows). Keep LF line endings on `*.md`, `*.sh`, `*.mjs`, `*.yml`, and `*.json`.

## Versioning

**shiplog** follows [semver](https://semver.org/). The version lives in `.claude-plugin/plugin.json`.

### Bump rule

If a PR touches `commands/`, `skills/`, or `.claude-plugin/`, bump `version` in `.claude-plugin/plugin.json` and add a matching `## X.Y.Z` heading in [CHANGELOG.md](CHANGELOG.md). [`version-bump-check.yml`](.github/workflows/version-bump-check.yml) enforces the bump on every PR to the default branch.

While on `0.x.y`:
- **MINOR (`0.X.0`):** New, removed, or renamed skill, command, script, or breaking default change.
- **PATCH (`0.x.Y`):** Bug fixes, wording updates, or cleanups that keep documented behavior.

### Releases

Pushing a changed version in `.claude-plugin/plugin.json` to the default branch triggers [`release.yml`](.github/workflows/release.yml) to tag `vX.Y.Z` and create the GitHub Release. Manual fallback:

```bash
gh release create vX.Y.Z --notes-file <release-notes-file> --target <default-branch>
```

## Workflow

**shiplog** uses its own workflow ([`skills/shiplog/SKILL.md`](skills/shiplog/SKILL.md)) plus [`skills/shiplog-review/SKILL.md`](skills/shiplog-review/SKILL.md):

- Branch from the default branch as `issue/<id>-<slug>`.
- Commit subjects use `<type>(#<id>): <msg>` or `<type>(#<id>/<Tn>): <msg>`.
- PR bodies follow [`skills/shiplog/references/records.md`](skills/shiplog/references/records.md). Use `Closes #N` only for full delivery.
- This repository sets `review: cross-model` in [`.shiplog/review.md`](.shiplog/review.md): declare commit authors with `Authored-by:` or `Co-Authored-By:` trailers so a different model's review can pass `shiplog/review-gate` (human approvals need no trailers).
