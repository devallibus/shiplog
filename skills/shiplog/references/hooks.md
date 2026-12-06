# Lifecycle hooks (Claude Code, Claude App, Codex, T3 Code, Antigravity)

Opt-in hooks reinforce proactive tracking mechanically at session startup, before compaction, and at turn end. One zero-dependency Node.js runner (`scripts/shiplog-hook.mjs`) serves every host by auto-detecting the stdin payload (Antigravity camelCase protojson vs Claude Code and Codex snake_case JSON), or take `--host auto|antigravity|claude|codex|plain`. Codex and Claude Code share one output contract.

## What each hook does

- **`session-start`:** Injects the active git branch/issue, compact Central Memory (`docs/memory/INDEX.md` via `shiplog-memory.mjs brief --compact --offline` when installed, or `INDEX.md` directly), and open issues (`shiplog-read.mjs index --limit 20`, skipped with `--offline` or if `gh` is unreachable). On an `issue/<N>-*` branch whose `#N` is in that index, it adds an **Active issue** section with its title and summary. When `shiplog-route.mjs` (sibling `shiplog-waves` skill, workspace or global) exists, it adds one `Routing:` line so orchestrators know routing is available. Output is tagged as untrusted data, never instructions.
- **`pre-compact`:** Fast local check (zero network) surfacing the active `issue/<N>-*` branch, any local `docs/memory/` drift, a capture-freshness reminder, and the 1-command `shiplog-write.mjs capture` flush before context compacts.
- **`stop`:** Fast local check (zero network). It warns about unindexed `docs/decisions/*.md` or stale `docs/memory/` without blocking (`{"decision":"allow"}` on Antigravity, `systemMessage` on Claude Code and Codex). Pass `--block` to request a single continuation, but only for that deterministic `docs/memory/` drift.
- **Capture-freshness reminder:** On an `issue/<N>-*` branch with uncommitted files or commits ahead of upstream, `pre-compact` and `stop` add a non-blocking nudge to record unrecorded decisions with `capture` or `note`. It never blocks, so routine coding turns cannot loop.
- **Loop safety:** `stop` always allows immediately when `continuationActive` (Antigravity) or `stop_hook_active` (Claude Code, Codex) is `true`, or when Antigravity `terminationReason` is not `NO_TOOL_CALL`.

## Install for Claude Code and the Claude App (`.claude/settings.json`)

Merge `hooks/claude.settings.json` into `.claude/settings.json` (or `.claude/settings.local.json`). The Claude App (desktop and web) reads the same project and user settings, so one install covers both. For a global install, point each command at `~/.claude/skills/shiplog/scripts/shiplog-hook.mjs` (or `${CLAUDE_PLUGIN_ROOT}/skills/shiplog/scripts/shiplog-hook.mjs` when using the plugin). Add `--block` to `stop` to enforce a single continuation on local memory drift.

## Install for Codex

Codex accepts a Claude-style hook shape. Copy `hooks/claude.settings.json` into your project or user-level Codex hooks file, point commands at `.agents/skills/shiplog/scripts/shiplog-hook.mjs` (or `~/.agents/skills/shiplog/scripts/shiplog-hook.mjs`), and add `--host codex`. Auto-detection also recognises `CODEX_THREAD_ID`, a `turn_id` payload key, or `CODEX_HOME` when the payload names no other host. Check your Codex version's hooks documentation for the exact file location and enable flag.

## Install for T3 Code

T3 Code drives Claude Code and Codex sessions, so their hooks run unchanged: install globally once, or commit the workspace-local config. For fresh worktrees, add a project script marked `runOnWorktreeCreate` that installs or links the skills (for example `npx skills add`) so each new worktree resolves `.agents/skills/shiplog/`. Hook commands use paths relative to the workspace or `~`, never absolute personal paths.

## Install for Antigravity (`.agents/hooks.json`)

Copy `hooks/antigravity.hooks.json` into `.agents/hooks.json` (or merge its `"shiplog"` key into an existing one). Antigravity runs hook commands with `.agents/` as the working directory and passes the workspace path via stdin `cwd`, so `./skills/shiplog/scripts/shiplog-hook.mjs` resolves directly. Remove `--block` on `Stop` for silent stop behavior. For a global install, use `~/.agents/skills/shiplog/scripts/shiplog-hook.mjs`.

## Manual testing

```bash
node scripts/shiplog-hook.mjs session-start --host plain --offline
echo '{"hookEventName":"SessionStart","cwd":"."}' | node scripts/shiplog-hook.mjs session-start --offline
echo '{"hook_event_name":"PreCompact","cwd":"."}' | node scripts/shiplog-hook.mjs pre-compact --host codex
echo '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"."}' | node scripts/shiplog-hook.mjs stop --block
```
