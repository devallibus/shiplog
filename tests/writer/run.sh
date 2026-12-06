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

  if (method === "GET" && ep.startsWith("repos/o/r/issues?")) {
    const f = path.join(stateDir, "open-issues.json");
    console.log(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "[]");
    process.exit(0);
  }
  if (method === "POST" && ep === "repos/o/r/issues") {
    const nf = path.join(stateDir, "issue-seq.txt");
    const n = fs.existsSync(nf) ? Number(fs.readFileSync(nf, "utf8")) + 1 : 100;
    fs.writeFileSync(nf, String(n), "utf8");
    const rec = { number: n, html_url: `https://github.com/o/r/issues/${n}`, title: payload.title, body: payload.body, labels: payload.labels || [] };
    fs.writeFileSync(path.join(stateDir, `issue-${n}.json`), JSON.stringify(rec), "utf8");
    console.log(JSON.stringify(rec));
    process.exit(0);
  }
  const m = ep.match(/^repos\/o\/r\/issues\/([0-9]+)(\/comments)?$/);
  if (m) {
    const num = m[1];
    const file = path.join(stateDir, `issue-${num}.json`);
    if (method === "POST" && m[2]) {
      const countFile = path.join(stateDir, "comment-seq.txt");
      const seq = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 9001;
      fs.writeFileSync(countFile, String(seq), "utf8");
      console.log(JSON.stringify({
        id: seq,
        html_url: `https://github.com/o/r/issues/${num}#issuecomment-${seq}`,
        body: payload.body
      }));
      process.exit(0);
    }
    if (method === "GET" && !m[2]) {
      console.log(fs.readFileSync(file, "utf8"));
      process.exit(0);
    }
    if (method === "PATCH" && !m[2]) {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      cur.body = payload.body;
      fs.writeFileSync(file, JSON.stringify(cur), "utf8");
      console.log(JSON.stringify(cur));
      process.exit(0);
    }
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

# 11. open: atomic issue filing with kind: state envelope, repeatable --task, comma/repeatable --label
posts_to_issues() { # counts POST repos/o/r/issues (issue creations) in the call log
  node -e '
    const fs = require("fs");
    const n = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse)
      .filter((c) => c.method === "POST" && c.ep === "repos/o/r/issues").length;
    console.log(n);
  ' "$state_dir/calls.jsonl"
}

open_url=$(run_w open --title "Atomic issue filing" --summary "File issues atomically" --goal "Ship open command" \
  --task "Write the CLI" --task "T2: Add tests" --next-action "Run the writer tests" --label "bug,shiplog" --label extra)
check "open returns the new issue html_url" "https://github.com/o/r/issues/100" "$open_url"
check "open builds kind: state body with Goal, auto-numbered Tasks, Next action and labels" "yes" "$(node -e '
  const fs = require("fs");
  const rec = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const b = rec.body;
  const ok = b.startsWith("<!-- shiplog:\nkind: state\nsummary: File issues atomically\n-->\n\n## Goal\nShip open command\n")
    && b.includes("## Tasks\n- [ ] T1: Write the CLI\n- [ ] T2: Add tests\n")
    && b.includes("## Next action\nRun the writer tests\n")
    && !b.includes("## Source") && !b.includes("## Current decisions")
    && rec.title === "Atomic issue filing"
    && JSON.stringify(rec.labels) === JSON.stringify(["bug", "shiplog", "extra"]);
  console.log(ok ? "yes" : "no");
' "$state_dir/issue-100.json")"

# 12. open + initial kind: source (stdin) + decision links source in Source and Decisions table
open_json=$(printf 'Please file this exactly as I said.\n' | run_w open --title "Sourced issue" --summary "Issue with initial source" \
  --task "Do it" --speaker user --stdin --source-ref "chat 1-2" --decision-title "Open command" --decision "Use one atomic call" --status locked --json)
check "open with source returns issue, source_url, commentId and decision_recorded" "yes" "$(node -e '
  const out = JSON.parse(process.argv[1]);
  const ok = out.repo === "o/r" && out.issue === 101 && out.html_url === "https://github.com/o/r/issues/101"
    && out.source_url === "https://github.com/o/r/issues/101#issuecomment-" + out.commentId && out.commentId >= 9004
    && out.decision_recorded === true;
  console.log(ok ? "yes" : "no");
' "$open_json")"
check "open links the posted source and decision into the state body" "yes" "$(node -e '
  const fs = require("fs");
  const out = JSON.parse(process.argv[1]);
  const b = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).body;
  const src = out.source_url;
  const ok = b.includes("## Source\n- [source](" + src + ")")
    && b.includes("| Open command | Use one atomic call | locked | [source](" + src + ") |")
    && b.indexOf("## Current decisions") < b.indexOf("## Tasks")
    && b.startsWith("<!-- shiplog:\nkind: state\n");
  console.log(ok ? "yes" : "no");
' "$open_json" "$state_dir/issue-101.json")"
check "open posts the initial kind: source comment on the new issue" "yes" "$(node -e '
  const fs = require("fs");
  const calls = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
  const c = calls.filter((x) => x.method === "POST" && x.ep === "repos/o/r/issues/101/comments");
  const ok = c.length === 1 && c[0].payload.body.includes("kind: source") && c[0].payload.body.includes("Speaker: user")
    && c[0].payload.body.includes("Source: chat 1-2") && c[0].payload.body.includes("Please file this exactly as I said.");
  console.log(ok ? "yes" : "no");
' "$state_dir/calls.jsonl")"
open_nosrc=$(run_w open --title "No source json" --summary "No source" --json)
check "open without source nulls optional JSON fields" "yes" "$(node -e '
  const out = JSON.parse(process.argv[1]);
  console.log(out.source_url === null && out.commentId === null && out.decision_recorded === false && out.issue === 102 ? "yes" : "no");
' "$open_nosrc")"

# 13. open dedupe: trusted open duplicate -> exit 4 + matched_existing, no new issue
cat <<'EOF' >"$work/state/open-issues.json"
[
  {"number": 7, "state": "open", "title": "Fix flaky login test", "author_association": "OWNER", "html_url": "https://github.com/o/r/issues/7"},
  {"number": 8, "state": "open", "title": "Reviewer suggestion", "author_association": "COLLABORATOR", "html_url": "https://github.com/o/r/issues/8"}
]
EOF
before=$(posts_to_issues)
rc=0
dup_out=$(run_w open --title "Fix FLAKY login test!" --summary "Dup" --json) || rc=$?
check "open exits 4 on trusted duplicate" "4" "$rc"
check "open duplicate reports matched_existing and files nothing" "yes" "$(node -e '
  const out = JSON.parse(process.argv[1]);
  const ok = out.matched_existing === true && out.repo === "o/r" && out.issue === 7
    && out.html_url === "https://github.com/o/r/issues/7" && out.title === "Fix flaky login test"
    && process.argv[2] === process.argv[3];
  console.log(ok ? "yes" : "no");
' "$dup_out" "$before" "$(posts_to_issues)")"
rc=0
run_w open --title "Fix flaky login test" --summary "Dup" >"$work/dup.txt" || rc=$?
check "open duplicate without --json prints a human message and exits 4" "yes" "$([ "$rc" = 4 ] && grep -q 'matched existing open issue #7' "$work/dup.txt" && grep -q 'issues/7' "$work/dup.txt" && echo yes || echo no)"
rc=0
run_w open --title "Unrelated title" --summary "Dup" --dedupe-query "flaky login" --json >/dev/null || rc=$?
check "open --dedupe-query matches a trusted open issue by keywords" "4" "$rc"
rc=0
run_w open --title "Reviewer suggestion" --summary "Dup" --json >/dev/null || rc=$?
check "open treats COLLABORATOR-authored duplicates as trusted" "4" "$rc"

# 14. open ignores untrusted outsiders, pull requests and closed items; --no-dedupe always files
cat <<'EOF' >"$work/state/open-issues.json"
[
  {"number": 20, "state": "open", "title": "Squatted title", "author_association": "NONE", "html_url": "https://github.com/o/r/issues/20"},
  {"number": 21, "state": "open", "title": "Squatted title", "author_association": "FIRST_TIME_CONTRIBUTOR", "html_url": "https://github.com/o/r/issues/21"},
  {"number": 22, "state": "open", "title": "Squatted title", "author_association": "OWNER", "pull_request": {"url": "x"}, "html_url": "https://github.com/o/r/pull/22"},
  {"number": 23, "state": "closed", "title": "Squatted title", "author_association": "OWNER", "html_url": "https://github.com/o/r/issues/23"}
]
EOF
rc=0
squat_out=$(run_w open --title "Squatted title" --summary "Outsiders cannot block filing" --json) || rc=$?
check "open ignores untrusted, PR and closed look-alikes and files the issue" "yes" "$([ "$rc" = 0 ] && printf '%s' "$squat_out" | grep -q '"issue":103' && echo yes || echo no)"
cat <<'EOF' >"$work/state/open-issues.json"
[{"number": 7, "state": "open", "title": "Fix flaky login test", "author_association": "OWNER", "html_url": "https://github.com/o/r/issues/7"}]
EOF
rc=0
nodedupe_out=$(run_w open --title "Fix flaky login test" --summary "Forced" --no-dedupe --json) || rc=$?
check "open --no-dedupe files despite a trusted duplicate" "yes" "$([ "$rc" = 0 ] && printf '%s' "$nodedupe_out" | grep -q '"issue":104' && echo yes || echo no)"
rc=0
wordbound_out=$(run_w open --title "Fix flaky login testing" --summary "Distinct word boundary" --json) || rc=$?
check "open 3-word dedupe respects word boundaries" "yes" "$([ "$rc" = 0 ] && printf '%s' "$wordbound_out" | grep -q '"issue":105' && echo yes || echo no)"
: >"$work/state/open-issues.json"
printf '[]' >"$work/state/open-issues.json"

# 15. note decision / handoff: normalized envelope, duplicate leading envelope replaced
note_json=$(printf '<!-- shiplog:\nkind: state\nsummary: stale envelope\n-->\n\n## Decision\nUse atomic open.\n' | run_w note 42 --kind decision --summary "Atomic open accepted --> ok" --stdin --json)
check "note decision posts one normalized envelope and returns JSON" "yes" "$(node -e '
  const fs = require("fs");
  const out = JSON.parse(process.argv[1]);
  const calls = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map(JSON.parse);
  const last = calls[calls.length - 1];
  const b = last.payload.body;
  const ok = out.repo === "o/r" && out.issue === 42 && out.kind === "decision" && out.commentId >= 9004
    && out.html_url === "https://github.com/o/r/issues/42#issuecomment-" + out.commentId
    && last.ep === "repos/o/r/issues/42/comments"
    && b.startsWith("<!-- shiplog:\nkind: decision\nsummary: Atomic open accepted -- > ok\n-->\n\n## Decision\nUse atomic open.\n")
    && b.split("shiplog:").length === 2 && !b.includes("stale envelope");
  console.log(ok ? "yes" : "no");
' "$note_json" "$state_dir/calls.jsonl")"
printf '## Handoff\n- **Goal:** keep `$env:X` literal\n' >"$work/handoff.md"
ho_url=$(run_w note 042 --kind handoff --summary "Hand to reviewer" --body-file "$(native_path "$work/handoff.md")")
check "note handoff via --body-file returns the comment url" "yes" "$(printf '%s' "$ho_url" | grep -q '^https://github.com/o/r/issues/42#issuecomment-' && echo yes || echo no)"
check "note handoff prepends kind: handoff envelope and keeps text literal" "yes" "$(node -e '
  const fs = require("fs");
  const calls = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
  const b = calls[calls.length - 1].payload.body;
  console.log(b.startsWith("<!-- shiplog:\nkind: handoff\nsummary: Hand to reviewer\n-->\n\n## Handoff") && b.includes("`$env:X`") ? "yes" : "no");
' "$state_dir/calls.jsonl")"

# 16. Strict flag errors: every rejection happens before any gh call
calls_before=$(wc -l <"$work/state/calls.jsonl" | tr -d ' ')
reject() { # name command... (stdin closed)
  local name=$1
  shift
  if "$@" </dev/null >/dev/null 2>&1; then
    check "$name" "non-zero" "0"
  else
    check "$name" ok ok
  fi
}
reject "open rejects missing --title" run_w open --summary "S"
reject "open rejects missing --summary" run_w open --title "T"
reject "open rejects a positional argument" run_w open 42 --title "T" --summary "S"
reject "open rejects unknown flag" run_w open --title "T" --summary "S" --bogus x
reject "open rejects --speaker without input" run_w open --title "T" --summary "S" --speaker user
reject "open rejects input without --speaker" run_w open --title "T" --summary "S" --stdin
reject "open rejects invalid --speaker" run_w open --title "T" --summary "S" --speaker bot --stdin
reject "open rejects --decision-title without --decision" run_w open --title "T" --summary "S" --decision-title "X"
reject "open rejects a decision without a source" run_w open --title "T" --summary "S" --decision-title "X" --decision "Y"
reject "open rejects --dedupe-query with --no-dedupe" run_w open --title "T" --summary "S" --dedupe-query q --no-dedupe
reject "open rejects --source-ref without a source" run_w open --title "T" --summary "S" --source-ref x
reject "note rejects invalid --kind" run_w note 42 --kind state --summary "S" --stdin
reject "note rejects missing --kind" run_w note 42 --summary "S" --stdin
reject "note rejects missing --summary" run_w note 42 --kind decision --stdin
reject "note rejects missing issue number" run_w note --kind decision --summary "S" --stdin
reject "note rejects missing input" run_w note 42 --kind decision --summary "S"
calls_after=$(wc -l <"$work/state/calls.jsonl" | tr -d ' ')
check "strict flag errors make zero gh calls" "$calls_before" "$calls_after"

# 17. open failure leaves no OS temp payload behind
printf '[]' >"$work/state/open-issues.json"
if TMPDIR="$tmp_probe_native" TEMP="$tmp_probe_native" TMP="$tmp_probe_native" WRITER_STUB_FAIL=1 SHIPLOG_GH_STUB="$stub_path" WRITER_STATE_DIR="$state_dir" GH_TOKEN=stub GH_REPO=o/r node "$writer_path" open --title "Fails" --summary "Fails" --no-dedupe >/dev/null 2>&1; then
  check "open fails when gh api fails" "non-zero" "0"
else
  leaked=$(find "$tmp_probe" -name 'shiplog-write-*.json' | wc -l | tr -d ' ')
  check "open failure leaves zero leaked temp files" "0" "$leaked"
fi

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
