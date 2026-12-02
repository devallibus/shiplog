#!/usr/bin/env bash
# Offline tests for skills/shiplog/scripts/shiplog-write.mjs (no network; requires node).
# Compatible with stock macOS bash 3.2, Linux bash, and Windows Git Bash.
# Usage: bash tests/writer/run.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
writer="$here/../../skills/shiplog/scripts/shiplog-write.mjs"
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

mkdir -p "$work/bin" "$work/state"
cat <<'EOF' >"$work/bin/gh-stub.mjs"
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const stateDir = process.env.WRITER_STATE_DIR;
const issueFile = path.join(stateDir, "issue-42.json");
const logFile = path.join(stateDir, "calls.jsonl");

if (args[0] === "auth" && args[1] === "token") {
  console.log("stub-token");
  process.exit(0);
}
if (args[0] === "repo" && args[1] === "view") {
  console.log("o/r");
  process.exit(0);
}
if (args[0] === "api") {
  let method = "GET";
  let inputFile = "";
  let ep = "";
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "-X") method = args[++i];
    else if (args[i] === "--input") inputFile = args[++i];
    else if (args[i].startsWith("repos/")) ep = args[i];
  }
  const payload = inputFile ? JSON.parse(fs.readFileSync(inputFile, "utf8")) : null;
  fs.appendFileSync(logFile, JSON.stringify({ method, ep, payload }) + "\n", "utf8");

  if (process.env.WRITER_STUB_FAIL === "1") {
    process.stderr.write("simulated gh api failure\n");
    process.exit(1);
  }

  if (method === "POST" && ep === "repos/o/r/issues/42/comments") {
    const countFile = path.join(stateDir, "comment-seq.txt");
    const seq = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 9001;
    fs.writeFileSync(countFile, String(seq), "utf8");
    console.log(JSON.stringify({
      id: seq,
      html_url: `https://github.com/o/r/issues/42#issuecomment-${seq}`,
      body: payload.body
    }));
    process.exit(0);
  }
  if (method === "GET" && ep === "repos/o/r/issues/42") {
    console.log(fs.readFileSync(issueFile, "utf8"));
    process.exit(0);
  }
  if (method === "PATCH" && ep === "repos/o/r/issues/42") {
    const cur = JSON.parse(fs.readFileSync(issueFile, "utf8"));
    cur.body = payload.body;
    fs.writeFileSync(issueFile, JSON.stringify(cur), "utf8");
    console.log(JSON.stringify(cur));
    process.exit(0);
  }
}
process.stderr.write("unexpected gh call: " + JSON.stringify(args) + "\n");
process.exit(1);
EOF

stub_path=$(native_path "$work/bin/gh-stub.mjs")
writer_path=$(native_path "$writer")
state_dir=$(native_path "$work/state")

cat <<'EOF' >"$work/state/issue-42.json"
{
  "number": 42,
  "html_url": "https://github.com/o/r/issues/42",
  "title": "Test issue",
  "body": "<!-- shiplog:\nkind: state\nsummary: Initial tracking summary.\n-->\n\n## Goal\nShip atomic writer.\n\n## Tasks\n- [ ] T1: Implement writer\n"
}
EOF

run_w() {
  SHIPLOG_GH_STUB="$stub_path" WRITER_STATE_DIR="$state_dir" GH_TOKEN=stub GH_REPO=o/r node "$writer_path" "$@"
}

# 1. source via --body-file with inner triple backticks, PowerShell $vars, and CRLF
printf 'Use `$env:FOO` literally.\r\n```js\r\nconsole.log("ok");\r\n```\r\n' >"$work/msg1.txt"
src_url=$(run_w source 042 --speaker user --summary "User insists on literal quoting --> safe" --body-file "$(native_path "$work/msg1.txt")")
check "source normalizes leading zero and returns html_url" "https://github.com/o/r/issues/42#issuecomment-9001" "$src_url"

# Verify posted comment used 4-backtick outer fence, kept $env:FOO literal, neutralized -->, and had no CR
check "source uses 4-backtick outer fence for inner triple backticks" "yes" "$(node -e '
  const fs = require("fs");
  const lines = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
  const b = lines[0].payload.body;
  const ok = b.includes("````text\n") && b.includes("$env:FOO") && !b.includes("\r") && b.includes("-- > safe") && b.includes("kind: source");
  console.log(ok ? "yes" : "no");
' "$state_dir/calls.jsonl")"

# 2. source via --stdin with --json
src_json=$(printf 'Exact stdin message\n' | run_w source 42 --speaker mixed --summary "Stdin capture" --stdin --json)
check "source --stdin --json returns structured comment url" "yes" "$(printf '%s' "$src_json" | grep -q '"html_url":"https://github.com/o/r/issues/42#issuecomment-9002"' && echo yes || echo no)"

# 3. decide creates ## Current decisions table before ## Tasks while preserving Goal and Tasks
dec_url=$(run_w decide 42 --title "Writer CLI" --decision "Use JSON temp file | no shell quoting" --source-url "$src_url" --status locked)
check "decide returns updated issue html_url" "https://github.com/o/r/issues/42" "$dec_url"
check "decide inserts Decisions table before Tasks, escapes pipe, preserves Goal & Tasks" "yes" "$(node -e '
  const fs = require("fs");
  const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).body;
  const ok = body.includes("## Goal\nShip atomic writer.")
    && body.includes("## Current decisions")
    && body.includes("| Writer CLI | Use JSON temp file \\| no shell quoting | locked | [source](https://github.com/o/r/issues/42#issuecomment-9001) |")
    && body.indexOf("## Current decisions") < body.indexOf("## Tasks")
    && body.includes("- [ ] T1: Implement writer");
  console.log(ok ? "yes" : "no");
' "$state_dir/issue-42.json")"

# 4. decide appends a second row and deduplicates identical row
run_w decide 42 --title "Second rule" --decision "Keep LF endings" --source-url "docs/decisions/001.md" --status accepted >/dev/null
dup_json=$(run_w decide 42 --title "Second rule" --decision "Keep LF endings" --source-url "docs/decisions/001.md" --status accepted --json)
check "decide deduplicates identical decision row" "yes" "$(printf '%s' "$dup_json" | grep -q '"added":false' && echo yes || echo no)"

# 5. capture atomic combo posts source AND appends decision with returned comment URL
cap_json=$(printf 'Pivot to zero-dep hooks.\n' | run_w capture 42 --speaker user --summary "Pivot to zero-dep hooks" --stdin --title "Hooks runtime" --decision "Use zero-dep Node hook runner" --status locked --json)
check "capture posts source comment and links its URL into issue state body" "yes" "$(node -e '
  const fs = require("fs");
  const out = JSON.parse(process.argv[1]);
  const body = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).body;
  const ok = out.decision_recorded === true
    && out.source_url === "https://github.com/o/r/issues/42#issuecomment-9003"
    && body.includes("| Hooks runtime | Use zero-dep Node hook runner | locked | [source](https://github.com/o/r/issues/42#issuecomment-9003) |");
  console.log(ok ? "yes" : "no");
' "$cap_json" "$state_dir/issue-42.json")"

# 6. state normalizes missing envelope and updates existing single-line envelope
printf '## Goal\nUpdated goal without envelope.\n' | run_w state 42 --summary "Fresh normalized state" --stdin >/dev/null
check "state prepends normalized kind: state envelope" "yes" "$(node -e '
  const fs = require("fs");
  const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).body;
  const ok = body.startsWith("<!-- shiplog:\nkind: state\nsummary: Fresh normalized state\n-->\n\n## Goal\nUpdated goal without envelope.");
  console.log(ok ? "yes" : "no");
' "$state_dir/issue-42.json")"

printf '<!-- shiplog: kind: state -->\n\n## Current decisions\n- Legacy bullet decision\n' | run_w state 42 --summary "Expanded single-line envelope" --stdin >/dev/null
check "state expands existing single-line envelope cleanly" "yes" "$(node -e '
  const fs = require("fs");
  const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).body;
  const ok = body.startsWith("<!-- shiplog:\nkind: state\nsummary: Expanded single-line envelope\n-->\n\n## Current decisions");
  console.log(ok ? "yes" : "no");
' "$state_dir/issue-42.json")"

run_w decide 42 --title "Keep bullets" --decision "Append table below legacy bullets" --source-url "#issuecomment-9001" >/dev/null
check "decide preserves legacy bullets and appends table" "yes" "$(node -e '
  const fs = require("fs");
  const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).body;
  const ok = body.includes("- Legacy bullet decision") && body.includes("| Keep bullets | Append table below legacy bullets | accepted | [source](#issuecomment-9001) |");
  console.log(ok ? "yes" : "no");
' "$state_dir/issue-42.json")"

# 7. Validation & security rejections
if run_w -R ../evil source 42 --speaker user --summary "x" --stdin </dev/null >/dev/null 2>&1; then
  check "rejects traversal -R ../evil" "non-zero" "0"
else
  check "rejects traversal -R ../evil" ok ok
fi
if printf 'hi\n' | run_w source 42 --speaker bot --summary "x" --stdin >/dev/null 2>&1; then
  check "rejects invalid --speaker" "non-zero" "0"
else
  check "rejects invalid --speaker" ok ok
fi
if run_w decide 42 --title "T" --decision "D" --source-url "javascript:alert(1)" >/dev/null 2>&1; then
  check "rejects invalid --source-url" "non-zero" "0"
else
  check "rejects invalid --source-url" ok ok
fi
if printf 'hi\n' | run_w capture 42 --speaker user --summary "x" --stdin --title "Only title" >/dev/null 2>&1; then
  check "rejects capture with --title but no --decision" "non-zero" "0"
else
  check "rejects capture with --title but no --decision" ok ok
fi
if run_w source 42 --bogus-flag >/dev/null 2>&1; then
  check "rejects unknown flag" "non-zero" "0"
else
  check "rejects unknown flag" ok ok
fi

# 8. Regression: capture validates decision flags BEFORE posting kind: source (zero side effects on error)
calls_before=$(wc -l <"$work/state/calls.jsonl" | tr -d ' ')
if printf 'Should never post.\n' | run_w capture 42 --speaker user --summary "Invalid status" --stdin --title "Bad" --decision "Rule" --status bogus >/dev/null 2>&1; then
  check "capture rejects invalid --status before posting" "non-zero" "0"
else
  calls_after=$(wc -l <"$work/state/calls.jsonl" | tr -d ' ')
  check "capture rejects invalid --status with zero gh calls" "$calls_before" "$calls_after"
fi

# 9. Regression: gh api failure cleans up OS temp JSON payload (zero leaks)
tmp_probe="$work/tmpprobe"
mkdir -p "$tmp_probe"
tmp_probe_native=$(native_path "$tmp_probe")
if printf 'Temp cleanup check.\n' | TMPDIR="$tmp_probe_native" TEMP="$tmp_probe_native" TMP="$tmp_probe_native" WRITER_STUB_FAIL=1 SHIPLOG_GH_STUB="$stub_path" WRITER_STATE_DIR="$state_dir" GH_TOKEN=stub GH_REPO=o/r node "$writer_path" source 42 --speaker user --summary "Failing call" --stdin >/dev/null 2>&1; then
  check "source fails when gh api fails" "non-zero" "0"
else
  leaked=$(find "$tmp_probe" -name 'shiplog-write-*.json' | wc -l | tr -d ' ')
  check "gh api failure leaves zero leaked temp files" "0" "$leaked"
fi

# 10. Regression: prose mentioning 'kind: source' after a non-source envelope is still wrapped
printf '<!-- shiplog:\nkind: state\n-->\nDiscussing kind: source formatting.\n' | run_w source 42 --speaker user --summary "Wrapped state quote" --stdin >/dev/null
check "non-source envelope followed by 'kind: source' prose gets wrapped" "yes" "$(node -e '
  const fs = require("fs");
  const lines = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
  const last = lines[lines.length - 1].payload.body;
  console.log(last.startsWith("<!-- shiplog:\nkind: source\nsummary: Wrapped state quote\n-->") && last.includes("```text\n") ? "yes" : "no");
' "$state_dir/calls.jsonl")"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
