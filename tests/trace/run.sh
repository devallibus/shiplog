#!/usr/bin/env bash
# Offline tests for skills/shiplog-trace/scripts/shiplog-trace.mjs (requires node).
# Usage: bash tests/trace/run.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
cli="$here/../../skills/shiplog-trace/scripts/shiplog-trace.mjs"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

pass=0; fail=0
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1)); printf 'PASS %s\n' "$1"
  else
    fail=$((fail + 1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
  fi
}

# 1. init creates valid starter registry
(cd "$work" && node "$cli" init >/dev/null)
check "init creates actions.json" "yes" "$([ -f "$work/actions.json" ] && echo yes || echo no)"

# 2. gen produces TS constants, Markdown catalogue, and valid JS overlay
(cd "$work" && node "$cli" gen >/dev/null)
check "gen creates actions.generated.ts" "yes" "$([ -f "$work/src/actions.generated.ts" ] && echo yes || echo no)"
check "gen creates CATALOGUE.md" "yes" "$([ -f "$work/docs/actions/CATALOGUE.md" ] && echo yes || echo no)"
check "gen creates trace-overlay.js" "yes" "$([ -f "$work/public/trace-overlay.js" ] && echo yes || echo no)"
if node --check "$work/public/trace-overlay.js" >/dev/null 2>&1; then
  check "generated trace-overlay.js parses cleanly" ok ok
else
  check "generated trace-overlay.js parses cleanly" ok fail
fi

# 3. Validation catches duplicate IDs and unknown screens
cat <<'EOF' >"$work/bad.json"
{
  "version": "1",
  "project": "bad",
  "screens": [
    { "id": "CALC-S01", "description": "Screen 1", "status": "active" },
    { "id": "CALC-S01", "description": "Duplicate", "status": "active" }
  ],
  "actions": [
    { "id": "CALC-A01", "screen": "CALC-S99", "outcome": "Missing screen ref", "status": "active" }
  ]
}
EOF
if node "$cli" gen --file "$work/bad.json" >/dev/null 2>&1; then
  check "gen rejects duplicate IDs and unknown screen refs" "non-zero" "0"
else
  check "gen rejects duplicate IDs and unknown screen refs" ok ok
fi

# 4. Build realistic mini-project to test VERIFIED, UNVERIFIED, POTEMKIN_STUB, WIREFRAME_ONLY, NOT_STARTED, RETIRED
proj="$work/app"
mkdir -p "$proj/docs/wireframes" "$proj/src/ui" "$proj/src/api" "$proj/tests"
cat <<'EOF' >"$proj/actions.json"
{
  "version": "1",
  "project": "DemoApp",
  "stages": ["step-1", "step-2"],
  "config": {
    "scanDirs": ["src", "docs/wireframes", "tests"],
    "outputs": {
      "ts": "src/actions.generated.ts",
      "overlay": "src/trace-overlay.js"
    }
  },
  "screens": [
    { "id": "CALC-S01", "stage": "step-1", "title": "Calculator", "description": "Input screen", "status": "active" },
    { "id": "SUB-S01", "stage": "step-2", "title": "Subscription", "description": "Deferred screen", "status": "deferred" }
  ],
  "actions": [
    { "id": "CALC-A01", "screen": "CALC-S01", "stage": "step-1", "outcome": "Compute usury gap", "layers": ["ui", "code", "test"], "status": "active" },
    { "id": "CALC-A02", "screen": "CALC-S01", "stage": "step-1", "outcome": "Export PDF receipt", "layers": ["ui", "code", "test"], "status": "active" },
    { "id": "CALC-A03", "screen": "CALC-S01", "stage": "step-1", "outcome": "Fake button stub", "layers": ["ui", "code", "test"], "status": "active" },
    { "id": "CALC-A04", "screen": "CALC-S01", "stage": "step-1", "outcome": "Wireframe only action", "layers": ["ui", "code", "test"], "status": "active" },
    { "id": "CALC-A05", "screen": "CALC-S01", "stage": "step-1", "outcome": "Not started yet", "layers": ["ui", "code", "test"], "status": "active" },
    { "id": "CALC-A06", "screen": "CALC-S01", "stage": "step-1", "outcome": "Old retired action", "layers": ["ui", "code", "test"], "status": "retired" }
  ],
  "rules": [
    { "id": "NET-R01", "stage": "step-1", "rule": "Zero Cloudflare on browser path", "layers": ["code", "test"], "status": "active" }
  ]
}
EOF
node "$cli" gen --file "$proj/actions.json" >/dev/null

cat <<'EOF' >"$proj/docs/wireframes/proto.html"
<div data-screen="CALC-S01">
  <button data-action="CALC-A01">Calc</button>
  <button data-action="CALC-A04">WF only</button>
</div>
EOF
cat <<'EOF' >"$proj/src/ui/calc.tsx"
export const Calc = () => (
  <main data-screen="CALC-S01">
    <button data-action="CALC-A01">Run</button>
    <button data-action="CALC-A02">Export</button>
    <button data-action="CALC-A03">Potemkin</button>
  </main>
);
EOF
cat <<'EOF' >"$proj/src/api/calc.ts"
import { ACTIONS, RULES } from "../actions.generated";
export function runCalc() { return ACTIONS.CALC_A01; }
export function exportPdf() { return ACTIONS.CALC_A02; }
export function checkNet() { return RULES.NET_R01; }
EOF
cat <<'EOF' >"$proj/tests/calc.test.ts"
import { ACTIONS, RULES } from "../src/actions.generated";
test("CALC-A01 works", () => ACTIONS.CALC_A01);
test("NET-R01 holds", () => RULES.NET_R01);
EOF

json_out=$(node "$cli" check --file "$proj/actions.json" --root "$proj" --format json)
state_of() {
  node -e 'const r = JSON.parse(process.argv[1]); const row = r.rows.find(x => x.id === process.argv[2]); console.log(row ? row.state : "MISSING");' "$json_out" "$1"
}
check "CALC-S01 is VERIFIED" "VERIFIED" "$(state_of CALC-S01)"
check "CALC-A01 is VERIFIED" "VERIFIED" "$(state_of CALC-A01)"
check "CALC-A02 is UNVERIFIED (no test)" "UNVERIFIED" "$(state_of CALC-A02)"
check "CALC-A03 is POTEMKIN_STUB (UI without code)" "POTEMKIN_STUB" "$(state_of CALC-A03)"
check "CALC-A04 is WIREFRAME_ONLY" "WIREFRAME_ONLY" "$(state_of CALC-A04)"
check "CALC-A05 is NOT_STARTED (generated files ignored)" "NOT_STARTED" "$(state_of CALC-A05)"
check "CALC-A06 is RETIRED" "RETIRED" "$(state_of CALC-A06)"
check "SUB-S01 is DEFERRED" "DEFERRED" "$(state_of SUB-S01)"
check "NET-R01 invariant is VERIFIED" "VERIFIED" "$(state_of NET-R01)"

# 5. HTML & Markdown outputs work
node "$cli" check --file "$proj/actions.json" --root "$proj" --format html --out "$work/matrix.html" >/dev/null
check "html matrix contains Potemkin alert" "yes" "$(grep -q 'POTEMKIN_STUB' "$work/matrix.html" && echo yes || echo no)"
md_out=$(node "$cli" check --file "$proj/actions.json" --root "$proj" --format md)
check "md matrix contains table header" "yes" "$(printf '%s' "$md_out" | grep -q '| Code | Kind |' && echo yes || echo no)"

# 6. Strict mode fails when active items are not VERIFIED
if node "$cli" check --file "$proj/actions.json" --root "$proj" --strict >/dev/null 2>&1; then
  check "check --strict fails on unverified/potemkin items" "non-zero" "0"
else
  check "check --strict fails on unverified/potemkin items" ok ok
fi

# 7. Orphan (unregistered) code causes non-zero exit
printf '<button data-action="CALC-A99">Ghost</button>\n' >>"$proj/src/ui/calc.tsx"
if node "$cli" check --file "$proj/actions.json" --root "$proj" >/dev/null 2>&1; then
  check "check fails on unregistered orphan ID" "non-zero" "0"
else
  check "check fails on unregistered orphan ID" ok ok
fi

# 8. Retired code leak causes non-zero exit
sed -i.bak '/CALC-A99/d' "$proj/src/ui/calc.tsx"
printf 'export const leak = "CALC-A06";\n' >>"$proj/src/api/calc.ts"
if node "$cli" check --file "$proj/actions.json" --root "$proj" >/dev/null 2>&1; then
  check "check fails on retired code leak in live code" "non-zero" "0"
else
  check "check fails on retired code leak in live code" ok ok
fi

# 9. diff enforces immutability
cp "$proj/actions.json" "$work/base.json"
# Adding or retiring is allowed
node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
r.actions.find(a => a.id === "CALC-A05").status = "retired";
r.actions.push({ id: "CALC-A07", screen: "CALC-S01", stage: "step-1", outcome: "New action", status: "active" });
fs.writeFileSync(process.argv[2], JSON.stringify(r, null, 2));
' "$work/base.json" "$work/good-next.json"
if node "$cli" diff --file "$work/good-next.json" --base-file "$work/base.json" >/dev/null 2>&1; then
  check "diff allows adding and retiring IDs" ok ok
else
  check "diff allows adding and retiring IDs" ok fail
fi

# Deleting a published ID must fail
node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
r.actions = r.actions.filter(a => a.id !== "CALC-A02");
fs.writeFileSync(process.argv[2], JSON.stringify(r, null, 2));
' "$work/base.json" "$work/deleted.json"
if node "$cli" diff --file "$work/deleted.json" --base-file "$work/base.json" >/dev/null 2>&1; then
  check "diff blocks deleting a published ID" "non-zero" "0"
else
  check "diff blocks deleting a published ID" ok ok
fi

# Resurrecting a retired ID (to active or deferred) must fail
node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
r.actions.find(a => a.id === "CALC-A06").status = "active";
fs.writeFileSync(process.argv[2], JSON.stringify(r, null, 2));
' "$work/base.json" "$work/resurrected.json"
if node "$cli" diff --file "$work/resurrected.json" --base-file "$work/base.json" >/dev/null 2>&1; then
  check "diff blocks resurrecting a retired ID to active" "non-zero" "0"
else
  check "diff blocks resurrecting a retired ID to active" ok ok
fi

node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
r.actions.find(a => a.id === "CALC-A06").status = "deferred";
fs.writeFileSync(process.argv[2], JSON.stringify(r, null, 2));
' "$work/base.json" "$work/resurrected-def.json"
if node "$cli" diff --file "$work/resurrected-def.json" --base-file "$work/base.json" >/dev/null 2>&1; then
  check "diff blocks changing a retired ID to deferred" "non-zero" "0"
else
  check "diff blocks changing a retired ID to deferred" ok ok
fi

# Outcome text changes are surfaced in diff Updated output
node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
r.actions.find(a => a.id === "CALC-A01").outcome = "Updated outcome text";
fs.writeFileSync(process.argv[2], JSON.stringify(r, null, 2));
' "$work/base.json" "$work/outcome-changed.json"
diff_out=$(node "$cli" diff --file "$work/outcome-changed.json" --base-file "$work/base.json")
check "diff reports outcome text changes" "yes" "$(printf '%s' "$diff_out" | grep -q 'Updated:.*CALC-A01' && echo yes || echo no)"

# 10. Regression tests for PR #172 review findings:
# 10a. Overlay must never use innerHTML (XSS-safe DOM rendering)
check "trace-overlay.js never uses innerHTML" "0" "$(grep -c 'innerHTML' "$work/public/trace-overlay.js" || true)"

# 10b. Custom-named generated TS output (--out-ts src/trace.ts) must NOT hide Potemkin stubs
node "$cli" gen --file "$proj/actions.json" --out-ts "$proj/src/trace.ts" >/dev/null
sed -i.bak '/CALC-A06/d' "$proj/src/api/calc.ts"
json_custom=$(node "$cli" check --file "$proj/actions.json" --root "$proj" --format json)
custom_a03=$(node -e 'const r = JSON.parse(process.argv[1]); console.log(r.rows.find(x => x.id === "CALC-A03").state);' "$json_custom")
check "custom --out-ts src/trace.ts does not hide POTEMKIN_STUB" "POTEMKIN_STUB" "$custom_a03"

# 10c. Git diff fails closed on missing --base ref, works on master repo, and works from a subdirectory
gitrepo="$work/git-diff-test"
mkdir -p "$gitrepo/docs/actions" "$gitrepo/sub/dir"
cp "$work/base.json" "$gitrepo/docs/actions/actions.json"
(
  cd "$gitrepo"
  git init -b master >/dev/null 2>&1
  git config user.email test@example.com
  git config user.name Tester
  git add docs/actions/actions.json
  git commit -m "init registry" >/dev/null 2>&1
)
# Delete CALC-A02 in working tree
cp "$work/deleted.json" "$gitrepo/docs/actions/actions.json"
if (cd "$gitrepo" && node "$cli" diff --file docs/actions/actions.json --base nonexistent-ref >/dev/null 2>&1); then
  check "diff fails closed on unknown --base ref" "non-zero" "0"
else
  check "diff fails closed on unknown --base ref" ok ok
fi
if (cd "$gitrepo" && node "$cli" diff --file docs/actions/actions.json >/dev/null 2>&1); then
  check "diff auto-detects master branch and blocks deleted ID" "non-zero" "0"
else
  check "diff auto-detects master branch and blocks deleted ID" ok ok
fi
if (cd "$gitrepo/sub/dir" && node "$cli" diff --file ../../docs/actions/actions.json --base master >/dev/null 2>&1); then
  check "diff works from a subdirectory and blocks deleted ID" "non-zero" "0"
else
  check "diff works from a subdirectory and blocks deleted ID" ok ok
fi

# 11. Regression tests for #173 hardening:
# 11a. Stray quoted log string in backend code must NOT hide POTEMKIN_STUB
printf 'console.log("TODO wire CALC-A03 later");\n' >>"$proj/src/api/calc.ts"
json_stray=$(node "$cli" check --file "$proj/actions.json" --root "$proj" --format json)
stray_a03=$(node -e 'const r = JSON.parse(process.argv[1]); console.log(r.rows.find(x => x.id === "CALC-A03").state);' "$json_stray")
check "stray quoted log string in code does not hide POTEMKIN_STUB" "POTEMKIN_STUB" "$stray_a03"

# 11b. Generated HTML report places marker within first 256 bytes so it is skipped if saved inside scanDirs
check "html report has GENERATED marker near top of file" "yes" "$(head -n 3 "$work/matrix.html" | grep -q 'GENERATED BY shiplog-trace.mjs' && echo yes || echo no)"

# 11c. Overlay uses hasOwnProperty so prototype keys (e.g. constructor) are treated as unknown
check "overlay checks hasOwnProperty on CATALOG" "yes" "$(grep -q 'hasOwnProperty.call(CATALOG' "$work/public/trace-overlay.js" && echo yes || echo no)"

# 11d. Registry rejects non-array sections and mismatched area prefix
cat <<'EOF' >"$work/bad-area.json"
{
  "version": "1",
  "project": "bad",
  "screens": [{ "id": "CALC-S01", "area": "WRONG", "description": "Mismatch", "status": "active" }]
}
EOF
if node "$cli" gen --file "$work/bad-area.json" >/dev/null 2>&1; then
  check "gen rejects mismatched area prefix" "non-zero" "0"
else
  check "gen rejects mismatched area prefix" ok ok
fi

cat <<'EOF' >"$work/bad-shape.json"
{ "version": "1", "project": "bad", "screens": {} }
EOF
if node "$cli" gen --file "$work/bad-shape.json" >/dev/null 2>&1; then
  check "gen rejects non-array screens field" "non-zero" "0"
else
  check "gen rejects non-array screens field" ok ok
fi

# 11e. CLI rejects unknown flags and missing flag values starting with --
if node "$cli" check --file "$proj/actions.json" --bogus-flag foo >/dev/null 2>&1; then
  check "cli rejects unknown flag" "non-zero" "0"
else
  check "cli rejects unknown flag" ok ok
fi
if node "$cli" check --file "$proj/actions.json" --stage --strict >/dev/null 2>&1; then
  check "cli rejects flag value starting with --" "non-zero" "0"
else
  check "cli rejects flag value starting with --" ok ok
fi

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
