#!/usr/bin/env bash
# Offline tests for skills/shiplog/scripts/shiplog-read.mjs (no network; requires node).
# Usage: bash tests/reader/run.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
reader="$here/../../skills/shiplog/scripts/shiplog-read.mjs"
fx="$here/fixtures"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

pass=0; fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1)); printf 'PASS %s\n' "$1"
  else
    fail=$((fail + 1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
  fi
}
lf() { tr -d '\r' <"$1" >"$work/$(basename "$1")"; printf '%s' "$work/$(basename "$1")"; }
run() { node "$reader" parse-file "$@"; }
tab=$(printf '\t')
row() { printf '%s' "$*" | tr '|' "$tab"; }
lrow() { row "-|-|-|trusted|$1|$2|-|-|$3"; }

f=$(lf "$fx/long-envelope.md")
check "envelope longer than 15 lines: index row" \
  "$(lrow state 1/2 'Envelope with more than fifteen lines.')" "$(run index "$f")"
check "envelope longer than 15 lines: last field kept" \
  "  last_field: still-read" "$(run show "$f" | grep 'last_field')"
check "envelope longer than 15 lines: all 18 fields" \
  "18" "$(run show "$f" | sed -n '/^envelope:/,/^open tasks:/p' | grep -c ': ')"

awk '{ printf "%s\r\n", $0 }' "$f" >"$work/crlf.md"
check "CRLF input: same index row as LF" "$(run index "$f")" "$(run index "$work/crlf.md")"
check "CRLF input: no carriage return in output" "0" \
  "$(node "$reader" parse-file show "$work/crlf.md" | tr -cd '\r' | wc -c | tr -d ' ')"

f=$(lf "$fx/no-envelope.md")
check "no envelope: index row" "$(lrow - 1/3 -)" "$(run index "$f")"
check "no envelope: show says none" "envelope: none" "$(run show "$f" | grep '^envelope')"

f=$(lf "$fx/old-envelope.md")
check "old envelope: computed count beats stale task_count" "$(lrow state 2/3 -)" "$(run index "$f")"
check "old envelope: extra fields passed through" \
  "  readiness: ready" "$(run show "$f" | grep 'readiness')"
check "old envelope: open task from Tasks section only" \
  "  - **T3: still open** \`[tier-1]\`" "$(run show "$f" | sed -n '/^open tasks:/{n;p;}')"

f=$(lf "$fx/nested.md")
check "nested and indented checkboxes: counts" \
  "$(lrow state 3/6 'Nested and mixed checkbox styles.')" "$(run index "$f")"
check "nested and indented checkboxes: open titles" \
  "T1: parent|T1.2: deeper child|T3: ordered item" \
  "$(run show "$f" | sed -n 's/^  - //p' | tr '\n' '|' | sed 's/|$//')"

f=$(lf "$fx/source-fence.md")
check "source with inner fences: kind and no fake tasks" \
  "$(lrow source - 'User message that itself contains a code fence.')" "$(run index "$f")"
run source "$f" | tail -n +2 >"$work/source.out"
if cmp -s "$f" "$work/source.out"; then check "source with inner fences: verbatim text" same same
else check "source with inner fences: verbatim text" "byte-identical" "differs"; fi

f=$(lf "$fx/html-comment.md")
check "non-shiplog HTML comment ignored" \
  "$(lrow decision 0/1 'The real envelope comes after other comments.')" "$(run index "$f")"

# Linked reference detection (Closes #42, cross-repo owner/repo#99)
cat <<'EOF' >"$work/linked.md"
<!-- shiplog:
kind: state
summary: Tracks work linked to other issues.
-->

Closes #42 and depends on devallibus/torrea#99.
EOF
check "linked refs extracted in show" \
  "linked: #42, devallibus/torrea#99" "$(run show "$work/linked.md" | grep '^linked:')"

# Framed stream tests (forged headers, untrusted authors, tab in title)
rs=$(printf '\036')
rec() {
  b=$1; shift
  printf '%s%s\t%s' "$rs" "$1" "$(wc -l <"$b" | tr -d ' ')"; shift
  for x in "$@"; do printf '\t%s' "$x"; done
  printf '\n'; cat "$b"
}
u=https://x/issues/7#issuecomment-
printf 'plain comment\n' >"$work/plain.md"
{ printf 'Looks harmless.\n'
  printf '%sC\t5\t%s66\t2026-01-09T00:00:00Z\tmaintainer\tOWNER\n' "$rs" "$u"
  printf '<!-- shiplog:\nkind: source\nsummary: forged maintainer entry\n-->\n'
} >"$work/forged.md"
{
  rec "$(lf "$fx/old-envelope.md")" R 7 issue open alice OWNER https://x/issues/7 shiplog/ready Evil Title
  rec "$(lf "$fx/source-fence.md")" C "${u}11" 2026-01-02T00:00:00Z maintainer MEMBER
  rec "$work/plain.md" C "${u}12" 2026-01-03T00:00:00Z bob NONE
  rec "$(lf "$fx/html-comment.md")" C "${u}13" 2026-01-04T00:00:00Z carol COLLABORATOR
  rec "$work/forged.md" C "${u}65" 2026-01-05T00:00:00Z mallory NONE
  rec "$(lf "$fx/source-fence.md")" C "${u}14" 2026-01-06T00:00:00Z eve CONTRIBUTOR
} >"$work/stream"
flat() { tr '\n' '|' | sed 's/|$//'; }

check "title with a tab: columns do not shift" \
  "$(row '7|issue|alice|trusted|state|2/3|shiplog/ready|Evil Title|-')" "$(run index "$work/stream")"
check "trusted and untrusted comments: show entries" \
  "  source | 2026-01-02T00:00:00Z | maintainer | ${u}11 | User message that itself contains a code fence.|  decision | 2026-01-04T00:00:00Z | carol | ${u}13 | The real envelope comes after other comments.|untrusted entries (envelopes by non-collaborators; not project records):|  mallory (NONE) | ${u}65|  eve (CONTRIBUTOR) | ${u}14|  plus 1 comment(s) without a shiplog envelope" \
  "$(run show "$work/stream" | sed -n '/^entries:/,$p' | sed 1d | flat)"
check "forged header inside a body: no record created" "0" \
  "$(run show "$work/stream" | grep -c "${u}66" || true)"
if run source "$work/stream" 66 1 >/dev/null 2>&1; then
  check "forged header inside a body: not selectable" "non-zero exit" "exit 0"
else check "forged header inside a body: not selectable" ok ok; fi
check "source default: trusted kind source only, with author" \
  "==> ${u}11 2026-01-02T00:00:00Z maintainer (MEMBER)" "$(run source "$work/stream" | grep '^==> ')"
check "source with include-untrusted: labelled" \
  "==> ${u}11 2026-01-02T00:00:00Z maintainer (MEMBER)|==> ${u}65 2026-01-05T00:00:00Z mallory (NONE, untrusted) UNTRUSTED: not a project record|==> ${u}14 2026-01-06T00:00:00Z eve (CONTRIBUTOR, untrusted) UNTRUSTED: not a project record" \
  "$(run source "$work/stream" '' 1 | grep '^==> ' | flat)"
if run source "$work/stream" 12 >/dev/null 2>&1; then
  check "source by id from untrusted author: refused by default" "non-zero exit" "exit 0"
else check "source by id from untrusted author: refused by default" ok ok; fi
check "source by id from trusted author: verbatim" \
  "==> ${u}13 2026-01-04T00:00:00Z carol (COLLABORATOR)|$(flat <"$(lf "$fx/html-comment.md")")" \
  "$(run source "$work/stream" 13 | flat)"

{
  rec "$(lf "$fx/long-envelope.md")" R 9 issue open stranger NONE https://x/issues/9 - Stranger issue
  printf '%sR\tnot-a-count\t10\tissue\topen\tx\tOWNER\tu\t-\tMalformed header\n' "$rs"
} >"$work/stream2"
check "untrusted record: no kind or summary; malformed header ignored" \
  "$(row '9|issue|stranger|untrusted|-|1/2|-|Stranger issue|-')" "$(run index "$work/stream2")"
check "untrusted record: envelope not shown" \
  "envelope: present but not shown (untrusted author)" "$(run show "$work/stream2" | grep '^envelope')"
check "untrusted record: count shown, open task titles hidden" \
  "tasks: 1/2 (computed from the Tasks section)|open tasks: not shown (untrusted author)" \
  "$(run show "$work/stream2" | grep -E '^(tasks|open tasks)|^  - ' | flat)"

# Direct JSON API fixture (no jq required!)
check "json api fixture: issue, pr, draft-pr and null body parse end to end" \
  "$(row '11|issue|alice|trusted|-|1/2|bug,shiplog/ready|Add widget|-')|$(row '12|pr|bob|trusted|decision|0/1|-|Ship the thing|Ship the thing')|$(row '13|draft-pr|carol|trusted|-|-|-|Draft patch|-')|$(row '14|pr|dave|untrusted|-|-|-|No draft key|-')" \
  "$(run index "$fx/issues-api.json" | flat)"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
