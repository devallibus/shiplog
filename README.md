# shiplog

**shiplog** preserves project discussion, decisions, and work context in GitHub issues and PRs so you can recall what you said and any next agent session can pick up the work cleanly. It ships as a compact 5-file core skill (with zero-dependency reader, atomic writer, and opt-in lifecycle hooks) plus four optional companion skills for Claude Code, Codex, Antigravity, and Cursor.

## Install

Install into the **workspace** (`.agents/skills/` and `.claude/skills/`, recommended for teams and isolated ACP/worktree sandboxes that may not scan global home directories) or add `-g` for a global user install:

```bash
# Workspace-local install (recommended for ACP/worktree runtimes)
npx skills add devallibus/shiplog --skill shiplog
npx skills add devallibus/shiplog --skill shiplog-memory   # optional: Central Memory & path fences
npx skills add devallibus/shiplog --skill shiplog-review   # optional: cross-model PR gate
npx skills add devallibus/shiplog --skill shiplog-waves    # optional: parallel multi-agent waves
npx skills add devallibus/shiplog --skill shiplog-trace    # optional: aerospace-style action codes

# Global user install (all skills at once)
npx skills add devallibus/shiplog --skill '*' -g -y
```

Each directory under `skills/` is self-contained. Run `npx skills update` (or `npx skills update -g`) to refresh.

As a Claude Code plugin, which installs all skills plus the slash commands `/shiplog:plan`, `/shiplog:start`, `/shiplog:capture`, `/shiplog:commit`, `/shiplog:pr`, `/shiplog:lookup`, `/shiplog:hunt`, `/shiplog:resume`, `/shiplog:memory`, `/shiplog:review`, `/shiplog:waves`, and `/shiplog:trace`:

```bash
/plugin marketplace add devallibus/shiplog
/plugin install shiplog@shiplog
```

From a local checkout: `claude --plugin-dir .`. Slash commands are thin wrappers over [`skills/shiplog/`](skills/shiplog/SKILL.md) and its companion skills; plain natural language works without them.

## Core skill: three records, atomic read/write, and opt-in hooks

1. **Original discussion (`kind: source`):** Verbatim human messages in order, with rejected ideas, doubts, and explicit `[omitted at user's request]` privacy redactions. Corrections are appended with `Corrects: URL`, never rewritten.
2. **One current summary (`kind: state`):** Editable tracking issue body (goal, current decisions table linked to source comments, tasks, checks, next action). Settled specs and long research live in git under `docs/decisions/` and `docs/research/`, linked from the issue.
3. **Compact retrieval & atomic write CLIs:** Zero-dependency cross-platform Node CLIs [`skills/shiplog/scripts/shiplog-read.mjs`](skills/shiplog/scripts/shiplog-read.mjs) and [`skills/shiplog/scripts/shiplog-write.mjs`](skills/shiplog/scripts/shiplog-write.mjs):

```bash
node skills/shiplog/scripts/shiplog-read.mjs index [--state open|closed|all]  # issues & PRs, one line each
node skills/shiplog/scripts/shiplog-read.mjs show 42         # envelope, computed tasks, linked refs/branches, comment index
node skills/shiplog/scripts/shiplog-read.mjs source 42       # exact verbatim text of trusted `kind: source` comments
node skills/shiplog/scripts/shiplog-read.mjs search "auth"   # matching issues, PRs, commits, and local `docs/**/*.md`
node skills/shiplog/scripts/shiplog-read.mjs timeline 42     # chronological Git commits, trailers, docs, and GitHub records
node skills/shiplog/scripts/shiplog-write.mjs open --title "..." --summary "..." --speaker user --stdin
node skills/shiplog/scripts/shiplog-write.mjs capture 42 --speaker user --summary "..." --stdin --title "..." --decision "..."
node skills/shiplog/scripts/shiplog-write.mjs note 42 --kind decision --summary "..." --stdin
```

Add `-R OWNER/REPO` to target another repository. Task counts are computed from checkboxes, and only records from `OWNER`, `MEMBER`, or `COLLABORATOR` accounts count as project records. Runs identically on Windows PowerShell, macOS, and Linux with no Bash/WSL quoting quirks.

Core layout (1-hop maximum):
- [`skills/shiplog/SKILL.md`](skills/shiplog/SKILL.md) — proactive-by-default rules and routing table
- [`skills/shiplog/references/records.md`](skills/shiplog/references/records.md) — envelopes, atomic writer CLI (`shiplog-write.mjs`), templates, shell-safe fallback
- [`skills/shiplog/references/workflow.md`](skills/shiplog/references/workflow.md) — plan, start, same-turn capture, proactive filing, commit, PR, resume
- [`skills/shiplog/references/retrieval.md`](skills/shiplog/references/retrieval.md) — hunt, lookup, reader CLI, optional lifecycle labels
- [`skills/shiplog/references/hooks.md`](skills/shiplog/references/hooks.md) — opt-in `SessionStart`, `PreCompact`, and `Stop` hooks (`shiplog-hook.mjs`) for Antigravity, Claude Code/App, Codex, and T3 Code

## Companion skills (opt-in)

| Skill | Purpose | Key files |
|---|---|---|
| **shiplog-memory** | Git-tracked Central Memory (`docs/memory/`) with retired/unapproved path fences, topic routing, live drift detection, 1-hop cross-repo federation, and compact worker briefs. | [`skills/shiplog-memory/SKILL.md`](skills/shiplog-memory/SKILL.md), [`skills/shiplog-memory/scripts/shiplog-memory.mjs`](skills/shiplog-memory/scripts/shiplog-memory.mjs) |
| **shiplog-review** | Independent PR reviews, commit author trailers, and the `shiplog/review-gate` CI check (`review: cross-model`). | [`skills/shiplog-review/SKILL.md`](skills/shiplog-review/SKILL.md), [`.github/workflows/review-gate.yml`](.github/workflows/review-gate.yml), [`.shiplog/review.md`](.shiplog/review.md) |
| **shiplog-waves** | Multi-model task routing (`shiplog-route.mjs` + configurable `data/models.json`, 4-layer user/repo overrides, live T3 capability intersection, cross-vendor review picks) and T3 Code / Claude App / Codex parallel wave orchestration. | [`skills/shiplog-waves/SKILL.md`](skills/shiplog-waves/SKILL.md), [`skills/shiplog-waves/scripts/shiplog-route.mjs`](skills/shiplog-waves/scripts/shiplog-route.mjs), [`skills/shiplog-waves/data/models.json`](skills/shiplog-waves/data/models.json) |
| **shiplog-trace** | Aerospace-style immutable Screen (`AREA-Sxx`), Action (`AREA-Axx`), and Rule (`AREA-Rxx`) codes wired into typed constants, live `?codes=1` browser overlays, and an automated coverage matrix that catches Potemkin UI stubs and deleted IDs. | [`skills/shiplog-trace/SKILL.md`](skills/shiplog-trace/SKILL.md), [`skills/shiplog-trace/scripts/shiplog-trace.mjs`](skills/shiplog-trace/scripts/shiplog-trace.mjs) |

### Quick start: `shiplog-memory`

```bash
node skills/shiplog-memory/scripts/shiplog-memory.mjs init
node skills/shiplog-memory/scripts/shiplog-memory.mjs brief --paths src/ --compact
node skills/shiplog-memory/scripts/shiplog-memory.mjs delta --stamp
node skills/shiplog-memory/scripts/shiplog-memory.mjs check
```

### Quick start: `shiplog-waves`

```bash
node skills/shiplog-waves/scripts/shiplog-route.mjs profiles
node skills/shiplog-waves/scripts/shiplog-route.mjs pick math-systems --json
node skills/shiplog-waves/scripts/shiplog-route.mjs pick review --exclude-authors claude/sonnet-5.5 --json
node skills/shiplog-waves/scripts/shiplog-route.mjs init --scope user   # or --scope repo (.shiplog/routing.json)
```

### Quick start: `shiplog-trace`

```bash
node skills/shiplog-trace/scripts/shiplog-trace.mjs init
node skills/shiplog-trace/scripts/shiplog-trace.mjs gen --file actions.json
node skills/shiplog-trace/scripts/shiplog-trace.mjs check --file actions.json --format html --out trace-matrix.html
node skills/shiplog-trace/scripts/shiplog-trace.mjs diff --file actions.json --base origin/main
```

Files under `.shiplog/` are repository settings (such as `.shiplog/review.md`), never command definitions.

## Requirements

- **Node.js 18+** (runs `shiplog-read.mjs`, `shiplog-write.mjs`, `shiplog-hook.mjs`, `shiplog-memory.mjs`, `shiplog-route.mjs`, and `shiplog-trace.mjs` identically on Windows, macOS, and Linux)
- [`gh`](https://cli.github.com/), authenticated with `gh auth login`
- `git`, in a repository with a GitHub remote

## Upgrading from 0.6

- Old issues, PRs, and envelopes remain readable with zero migration.
- `shiplog-read.sh` is replaced by `node skills/shiplog/scripts/shiplog-read.mjs` (fixes Windows WSL path collisions and macOS Bash 3.2 drift).
- Model-tier routing (previously the `models` command), verification profiles, and quiet logging were removed from core; handoffs now live directly in `records.md`.
- Cross-model review and parallel orchestration moved into opt-in sibling skills (`shiplog-review`, `shiplog-waves`); aerospace-style traceability is new (`shiplog-trace`, `/shiplog:trace`).

Details: [CHANGELOG.md](CHANGELOG.md). Contributing and versioning: [CONTRIBUTING.md](CONTRIBUTING.md). MIT; see [LICENSE](LICENSE).
