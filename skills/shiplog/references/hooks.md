# Lifecycle hooks (Claude Code and Antigravity)

Opt-in hooks reinforce proactive tracking mechanically at session startup, before compaction, and at turn end. One zero-dependency Node.js runner (`scripts/shiplog-hook.mjs`) serves both hosts by auto-detecting stdin payloads (Antigravity camelCase protojson vs Claude Code snake_case JSON).

## What each hook does

- **`session-start`:** Injects the active git branch/issue, compact Central Memory (`docs/memory/INDEX.md` via `shiplog-memory.mjs brief --compact --offline` when installed, or `INDEX.md` directly), and open issues (`shiplog-read.mjs index --limit 20`, skipped with `--offline` or if `gh` is unreachable). Output is tagged as untrusted data, never instructions.
- **`pre-compact`:** Fast local check (zero network) surfacing the active `issue/<N>-*` branch, any local `docs/memory/` drift, and the 1-command `shiplog-write.mjs capture` flush reminder before context compacts.
- **`stop`:** Fast local drift check (zero network) flagging unindexed `docs/decisions/*.md` or stale `docs/memory/`. By default it warns without blocking (`{"decision":"allow"}` on Antigravity, `systemMessage` on Claude Code). Pass `--block` to request a single continuation when local drift exists.
- **Loop safety:** `stop` always allows immediately when `continuationActive` (Antigravity) or `stop_hook_active` (Claude Code) is `true`, or when Antigravity `terminationReason` is not `NO_TOOL_CALL`.

## Install for Antigravity (`.agents/hooks.json`)

Copy `hooks/antigravity.hooks.json` into `.agents/hooks.json` (or merge its `"shiplog"` key into an existing `.agents/hooks.json`). Antigravity runs hook commands with `.agents/` as the process working directory and passes the workspace path via stdin `cwd`, so workspace-local `.agents/skills/shiplog/` resolves directly via `./skills/shiplog/scripts/shiplog-hook.mjs`. Remove `--block` on `Stop` if you prefer silent stop behavior.

For a global install, replace `./skills/shiplog/scripts/shiplog-hook.mjs` with `~/.agents/skills/shiplog/scripts/shiplog-hook.mjs`.

## Install for Claude Code (`.claude/settings.json`)

Merge `hooks/claude.settings.json` into `.claude/settings.json` (or `.claude/settings.local.json`). For a global install, point the command at `~/.claude/skills/shiplog/scripts/shiplog-hook.mjs` (or `${CLAUDE_PLUGIN_ROOT}/skills/shiplog/scripts/shiplog-hook.mjs` when using the plugin). Add `--block` to `stop` to enforce a single continuation on local memory drift.

## Manual testing

```bash
node scripts/shiplog-hook.mjs session-start --host plain --offline
echo '{"hookEventName":"SessionStart","cwd":"."}' | node scripts/shiplog-hook.mjs session-start --offline
echo '{"hook_event_name":"PreCompact","cwd":"."}' | node scripts/shiplog-hook.mjs pre-compact
echo '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"."}' | node scripts/shiplog-hook.mjs stop --block
```
