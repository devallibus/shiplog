#!/usr/bin/env bash
# Offline tests for skills/shiplog/scripts/shiplog-hook.mjs and hook JSON templates.
# Compatible with stock macOS bash 3.2, Linux bash, and Windows Git Bash.
# Usage: bash tests/hooks/run.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
hook="$here/../../skills/shiplog/scripts/shiplog-hook.mjs"
agy_tpl="$here/../../skills/shiplog/hooks/antigravity.hooks.json"
claude_tpl="$here/../../skills/shiplog/hooks/claude.settings.json"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

pass=0
fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1)); printf 'PASS %s\n' "$1"
  else
    fail=$((fail + 1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
  fi
}

native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

hook_path=$(native_path "$hook")
agy_path=$(native_path "$agy_tpl")
claude_path=$(native_path "$claude_tpl")

# 1. Validate shipped JSON templates
check "antigravity.hooks.json parses cleanly and uses flat SessionStart/Stop arrays" "yes" "$(node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const ok = d.shiplog && Array.isArray(d.shiplog.SessionStart) && d.shiplog.SessionStart[0].type === "command"
    && Array.isArray(d.shiplog.Stop) && d.shiplog.Stop[0].command.includes("shiplog-hook.mjs stop");
  console.log(ok ? "yes" : "no");
' "$agy_path")"

check "claude.settings.json parses cleanly with SessionStart, PreCompact, Stop" "yes" "$(node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const ok = d.hooks && Array.isArray(d.hooks.SessionStart) && Array.isArray(d.hooks.PreCompact) && Array.isArray(d.hooks.Stop);
  console.log(ok ? "yes" : "no");
' "$claude_path")"

# 2. Create mock repo with docs/memory/INDEX.md, retired file on disk, and issue/77-demo branch
repo="$work/repo"
mkdir -p "$repo/docs/memory/topics" "$repo/docs/decisions" "$repo/tools"
printf 'print("old")\n' >"$repo/tools/old.py"
printf '# ADR 001\n' >"$repo/docs/decisions/001-base.md"
cat <<'EOF' >"$repo/docs/memory/INDEX.md"
<!-- shiplog:
kind: memory
summary: Demo memory.
version: 1
synced_at: 2026-12-01T10:00:00Z
-->

# Project Memory

## Path Fences

| Path | Status | Provenance | Note |
|---|---|---|---|
| `tools/old.py` | RETIRED | #1 | Retired script. |

## Canon

- [LOCKED] Use flat planes (#1, docs/decisions/001-base.md).

## Topics

| Topic | File | Touches | Summary |
|---|---|---|---|
EOF
(
  cd "$repo"
  git init -b issue/77-demo >/dev/null 2>&1
  git config user.email test@example.com
  git config user.name Tester
  git add docs/memory/INDEX.md docs/decisions/001-base.md tools/old.py
  git commit -m "init" >/dev/null 2>&1
)

# Mock gh stub for SessionStart index injection
mkdir -p "$work/bin"
cat <<'EOF' >"$work/bin/gh-stub.mjs"
const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "token") { console.log("tok"); process.exit(0); }
if (args[0] === "repo" && args[1] === "view") { console.log("o/r"); process.exit(0); }
if (args[0] === "api" && args.some((a) => a.startsWith("repos/o/r/issues?state=open"))) {
  console.log(JSON.stringify([{
    number: 77, state: "open", title: "Demo open issue",
    user: { login: "alice" }, author_association: "OWNER", labels: [],
    body: "<!-- shiplog:\nkind: state\nsummary: Active tracked work\n-->"
  }]));
  process.exit(0);
}
process.exit(1);
EOF
stub_path=$(native_path "$work/bin/gh-stub.mjs")
repo_native=$(native_path "$repo")

# 3. Antigravity SessionStart emits nested systemMessage.systemMessage with fences + open index
agy_start=$(printf '{"hookEventName":"SessionStart","conversationId":"c1","cwd":"%s"}' "$repo_native" | SHIPLOG_GH_STUB="$stub_path" GH_TOKEN=stub GH_REPO=o/r node "$hook_path" session-start)
check "Antigravity SessionStart emits injectSteps with fences and open issue #77" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const msg = d.injectSteps && d.injectSteps[0] && d.injectSteps[0].systemMessage && d.injectSteps[0].systemMessage.systemMessage || "";
  const ok = msg.includes("issue/77-demo") && msg.includes("RETIRED | STILL ON DISK") && msg.includes("Demo open issue");
  console.log(ok ? "yes" : "no");
' "$agy_start")"

check "SessionStart highlights the active issue #77 from the open index" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const msg = d.injectSteps[0].systemMessage.systemMessage;
  const ok = msg.includes("### Active issue #77 (current branch)") && msg.includes("Demo open issue") && msg.includes("Active tracked work")
    && msg.indexOf("### Active issue #77") < msg.indexOf("### Open Issues & PRs");
  console.log(ok ? "yes" : "no");
' "$agy_start")"

# 4. Claude Code SessionStart emits hookSpecificOutput.additionalContext
claude_start=$(printf '{"hook_event_name":"SessionStart","session_id":"s1","cwd":"%s"}' "$repo_native" | SHIPLOG_GH_STUB="$stub_path" GH_TOKEN=stub GH_REPO=o/r node "$hook_path" session-start --offline)
check "Claude Code SessionStart emits hookSpecificOutput.additionalContext offline" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const ctx = d.hookSpecificOutput && d.hookSpecificOutput.additionalContext || "";
  const ok = d.hookSpecificOutput && d.hookSpecificOutput.hookEventName === "SessionStart" && ctx.includes("RETIRED | STILL ON DISK");
  console.log(ok ? "yes" : "no");
' "$claude_start")"

# 5. Stop when clean allows stop on both hosts
agy_stop_clean=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Antigravity Stop allows when no local drift" '{"decision":"allow"}' "$agy_stop_clean"

# 6. Add unindexed ADR -> Stop --block continues once, then continuationActive=true stops loop
printf '# ADR 002\nNew decision.\n' >"$repo/docs/decisions/002-new.md"

agy_stop_drift=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Antigravity Stop --block returns continue on unindexed ADR drift" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.decision === "continue" && String(d.reason || "").includes("002-new.md") ? "yes" : "no");
' "$agy_stop_drift")"

agy_stop_loop=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":true,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Antigravity Stop breaks loop when continuationActive=true" '{"decision":"allow"}' "$agy_stop_loop"

agy_stop_err=$(printf '{"hookEventName":"Stop","terminationReason":"ERROR","continuationActive":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Antigravity Stop allows on non-NO_TOOL_CALL terminationReason" '{"decision":"allow"}' "$agy_stop_err"

claude_stop_warn=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop)
check "Claude Code Stop (default) emits non-blocking systemMessage on drift" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(!d.decision && String(d.systemMessage || "").includes("002-new.md") ? "yes" : "no");
' "$claude_stop_warn")"

claude_stop_block=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Claude Code Stop --block returns block on drift" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.decision === "block" && String(d.reason || "").includes("002-new.md") ? "yes" : "no");
' "$claude_stop_block")"

claude_stop_loop=$(printf '{"hook_event_name":"Stop","stop_hook_active":true,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Claude Code Stop breaks loop when stop_hook_active=true" '{}' "$claude_stop_loop"

# 7. Claude Code PreCompact emits active issue #77 and drift reminder
claude_compact=$(printf '{"hook_event_name":"PreCompact","session_id":"s1","cwd":"%s"}' "$repo_native" | node "$hook_path" pre-compact)
check "Claude Code PreCompact includes active issue #77 and drift details" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const msg = String(d.systemMessage || "");
  console.log(msg.includes("#77") && msg.includes("002-new.md") && msg.includes("shiplog-write.mjs capture 77") ? "yes" : "no");
' "$claude_compact")"

# 8. Regression: unstaged edit to tracked indexed doc (" M docs/decisions/001-base.md") and untracked subdir (-uall)
rm -f "$repo/docs/decisions/002-new.md"
printf 'Updated tracked ADR line.\n' >>"$repo/docs/decisions/001-base.md"
agy_stop_unstaged=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Stop detects leading-space unstaged tracked doc edit" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.decision === "continue" && String(d.reason || "").includes("docs/decisions/001-base.md") ? "yes" : "no");
' "$agy_stop_unstaged")"

(cd "$repo" && git checkout -- docs/decisions/001-base.md)
mkdir -p "$repo/docs/design/sub"
printf '# Sub design\n' >"$repo/docs/design/sub/001-sub.md"
agy_stop_subdir=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop --block)
check "Stop detects new untracked design doc inside untracked directory (-uall)" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.decision === "continue" && String(d.reason || "").includes("docs/design/sub/001-sub.md") ? "yes" : "no");
' "$agy_stop_subdir")"

check "Stop --block reason carries docs/memory drift only, never the capture reminder" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.decision === "continue" && !String(d.reason || "").includes("capture check") ? "yes" : "no");
' "$agy_stop_subdir")"

claude_stop_both=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo_native" | node "$hook_path" stop)
check "Claude Code Stop (default) shows drift plus capture reminder without blocking" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const m = String(d.systemMessage || "");
  console.log(!d.decision && m.includes("001-sub.md") && m.includes("capture check: issue #77") ? "yes" : "no");
' "$claude_stop_both")"

# 8b. Codex host: explicit flag and auto-detection reuse the Claude Code output contract
codex_start=$(printf '{"hook_event_name":"SessionStart","session_id":"s1","cwd":"%s"}' "$repo_native" | node "$hook_path" session-start --host codex --offline)
check "--host codex SessionStart emits hookSpecificOutput.additionalContext" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const ctx = d.hookSpecificOutput && d.hookSpecificOutput.additionalContext || "";
  console.log(d.hookSpecificOutput.hookEventName === "SessionStart" && ctx.includes("issue/77-demo") ? "yes" : "no");
' "$codex_start")"
codex_env=$(printf '{"cwd":"%s"}' "$repo_native" | CODEX_THREAD_ID=thread-1 node "$hook_path" session-start --offline)
check "auto-detects Codex from CODEX_THREAD_ID" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.hookSpecificOutput && d.hookSpecificOutput.hookEventName === "SessionStart" ? "yes" : "no");
' "$codex_env")"
codex_home=$(printf '{"cwd":"%s"}' "$repo_native" | env -u CODEX_THREAD_ID CODEX_HOME=/tmp/codex-home node "$hook_path" session-start --offline)
check "auto-detects Codex from CODEX_HOME when the payload names no host" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.hookSpecificOutput && d.hookSpecificOutput.hookEventName === "SessionStart" ? "yes" : "no");
' "$codex_home")"
codex_payload=$(printf '{"turn_id":"t1","cwd":"%s"}' "$repo_native" | env -u CODEX_THREAD_ID -u CODEX_HOME node "$hook_path" session-start --offline)
check "auto-detects Codex from payload turn_id" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.hookSpecificOutput && d.hookSpecificOutput.hookEventName === "SessionStart" ? "yes" : "no");
' "$codex_payload")"
plain_start=$(printf '{"cwd":"%s"}' "$repo_native" | env -u CODEX_THREAD_ID -u CODEX_HOME node "$hook_path" session-start --offline)
plain_ok=no
case "$plain_start" in '[shiplog SessionStart'*) plain_ok=yes ;; esac
check "no host signals still falls back to plain text" "yes" "$plain_ok"

# 8c. Second repo on issue/88-active: route hint, non-matching issue, dirty/ahead capture reminders
repo2="$work/repo2"
bare="$work/remote.git"
mkdir -p "$repo2/skills/shiplog-waves/scripts"
printf '// route stub\n' >"$repo2/skills/shiplog-waves/scripts/shiplog-route.mjs"
printf 'base\n' >"$repo2/README.md"
git init --bare -b issue/88-active "$bare" >/dev/null 2>&1
(
  cd "$repo2"
  git init -b issue/88-active >/dev/null 2>&1
  git config user.email test@example.com
  git config user.name Tester
  git add -A
  git commit -m "init" >/dev/null 2>&1
  git remote add origin "$(native_path "$bare")"
  git push -u origin issue/88-active >/dev/null 2>&1
)
repo2_native=$(native_path "$repo2")

route_start=$(printf '{"hook_event_name":"SessionStart","session_id":"s2","cwd":"%s"}' "$repo2_native" | SHIPLOG_GH_STUB="$stub_path" GH_TOKEN=stub GH_REPO=o/r node "$hook_path" session-start)
check "SessionStart emits a one-line shiplog-route.mjs hint when installed" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const ctx = d.hookSpecificOutput.additionalContext;
  const hints = ctx.split("\n").filter((l) => l.includes("shiplog-route.mjs"));
  console.log(hints.length === 1 && hints[0].startsWith("Routing:") ? "yes" : "no");
' "$route_start")"
check "SessionStart skips the Active issue section when #88 is not in the open index" "no" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.hookSpecificOutput.additionalContext.includes("### Active issue") ? "yes" : "no");
' "$route_start")"

claude_stop_clean2=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --block)
check "Stop stays silent on a clean, pushed issue branch" '{}' "$claude_stop_clean2"

printf 'scratch\n' >"$repo2/scratch.txt"
claude_stop_dirty=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --block)
check "Claude Stop --block only reminds (never blocks) on a dirty issue branch" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const m = String(d.systemMessage || "");
  console.log(!d.decision && !d.reason && m.includes("capture check: issue #88") && m.includes("1 uncommitted file") ? "yes" : "no");
' "$claude_stop_dirty")"
codex_stop_dirty=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --host codex --block)
check "Codex Stop --block only reminds on a dirty issue branch" "$claude_stop_dirty" "$codex_stop_dirty"
agy_stop_dirty=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --block)
check "Antigravity Stop --block allows with a systemMessage reminder on a dirty issue branch" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(d.decision === "allow" && String(d.systemMessage || "").includes("uncommitted") ? "yes" : "no");
' "$agy_stop_dirty")"
claude_compact_dirty=$(printf '{"hook_event_name":"PreCompact","session_id":"s2","cwd":"%s"}' "$repo2_native" | node "$hook_path" pre-compact)
check "PreCompact adds the capture-freshness reminder on a dirty issue branch" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  const m = String(d.systemMessage || "");
  console.log(m.includes("capture check: issue #88") && m.includes("note 88 --kind decision|handoff") ? "yes" : "no");
' "$claude_compact_dirty")"

(cd "$repo2" && git add -A && git commit -m "work" >/dev/null 2>&1)
claude_stop_ahead=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop)
check "Stop reminds when commits are ahead of upstream on a clean tree" "yes" "$(node -e '
  const d = JSON.parse(process.argv[1]);
  console.log(String(d.systemMessage || "").includes("1 commit ahead of upstream") ? "yes" : "no");
' "$claude_stop_ahead")"
claude_stop_loop2=$(printf '{"hook_event_name":"Stop","stop_hook_active":true,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --block)
check "Reminder never fires inside a continuation loop" '{}' "$claude_stop_loop2"

(cd "$repo2" && git push >/dev/null 2>&1)
agy_stop_synced=$(printf '{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","continuationActive":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --block)
check "Stop returns to a plain allow once pushed and clean" '{"decision":"allow"}' "$agy_stop_synced"

(cd "$repo2" && git checkout -b feature/no-issue >/dev/null 2>&1)
printf 'more\n' >"$repo2/scratch2.txt"
claude_stop_nonissue=$(printf '{"hook_event_name":"Stop","stop_hook_active":false,"cwd":"%s"}' "$repo2_native" | node "$hook_path" stop --block)
check "No reminder on a dirty branch that is not issue/<N>-*" '{}' "$claude_stop_nonissue"

# 9. Invalid flags rejected
if node "$hook_path" session-start --bogus >/dev/null 2>&1; then
  check "rejects unknown flag" "non-zero" "0"
else
  check "rejects unknown flag" ok ok
fi

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
