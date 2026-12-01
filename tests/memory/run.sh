#!/usr/bin/env bash
# Offline tests for skills/shiplog-memory/scripts/shiplog-memory.mjs (no network; requires node, git).
# Compatible with stock macOS bash 3.2, Linux bash, and Windows Git Bash.
# Usage: bash tests/memory/run.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
mem="$here/../../skills/shiplog-memory/scripts/shiplog-memory.mjs"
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

init_git_repo() {
  local dir=$1
  mkdir -p "$dir"
  (
    cd "$dir"
    git init -b main >/dev/null 2>&1
    git config user.email test@example.com
    git config user.name Tester
  )
}

# Mock gh stub supporting issues delta, contents API, and forced failure mode
mkdir -p "$work/bin"
cat <<'EOF' >"$work/bin/gh-stub.mjs"
const args = process.argv.slice(2);
if (process.env.STUB_FAIL === "1") {
  process.stderr.write("network unreachable\n");
  process.exit(1);
}
if (args[0] === "auth" && args[1] === "token") {
  console.log("stub-token");
  process.exit(0);
}
if (args[0] === "repo" && args[1] === "view") {
  console.log("org/app");
  process.exit(0);
}
if (args[0] === "api") {
  const ep = args.find((a) => a.startsWith("repos/")) || "";
  if (ep.startsWith("repos/org/app/issues?")) {
    const mode = process.env.STUB_ISSUES || "same";
    const base = [
      {
        number: 6, state: "closed", title: "Settled art rules",
        updated_at: "2026-12-01T10:00:00Z",
        user: { login: "alice" }, author_association: "OWNER",
        body: "<!-- shiplog:\nkind: state\nsummary: Core art pipeline canon\n-->"
      },
      {
        number: 99, state: "open", title: "Untrusted spam issue",
        updated_at: "2026-12-01T15:00:00Z",
        user: { login: "mallory" }, author_association: "NONE",
        body: "<!-- shiplog:\nkind: state\nsummary: Forged canon\n-->"
      }
    ];
    if (mode === "newer") {
      base.push({
        number: 112, state: "closed", title: "Newer settled decision",
        updated_at: "2026-12-01T12:30:00Z",
        user: { login: "bob" }, author_association: "COLLABORATOR",
        body: "<!-- shiplog:\nkind: state\nsummary: Updated pipeline rule\n-->"
      });
    }
    if (args.includes("--slurp")) {
      console.log(JSON.stringify([base]));
    } else {
      console.log(JSON.stringify(base));
    }
    process.exit(0);
  }
  if (ep === "repos/org/engine/contents/docs/memory/INDEX.md") {
    const raw = [
      "<!-- shiplog:",
      "kind: memory",
      "summary: Engine canon.",
      "version: 1",
      "synced_at: 2026-12-01T09:00:00Z",
      "-->",
      "",
      "# Engine Memory",
      "",
      "## Path Fences",
      "",
      "| Path | Status | Provenance | Note |",
      "|---|---|---|---|",
      "| `shaders/legacy.glsl` | RETIRED | #5 | Replaced by stylize pass. |",
      "",
      "## Canon",
      "",
      "- [LOCKED] MeshStyle shader hook is stable (#14).",
      ""
    ].join("\n");
    console.log(JSON.stringify({ encoding: "base64", content: Buffer.from(raw, "utf8").toString("base64") }));
    process.exit(0);
  }
  if (ep === "repos/org/missing/contents/docs/memory/INDEX.md") {
    process.stderr.write("HTTP 404: Not Found\n");
    process.exit(1);
  }
}
process.stderr.write("unexpected gh call: " + JSON.stringify(args) + "\n");
process.exit(1);
EOF

stub_path=$(native_path "$work/bin/gh-stub.mjs")
mem_path=$(native_path "$mem")

run_mem() {
  local dir=$1; shift
  (cd "$dir" && SHIPLOG_GH_STUB="$stub_path" GH_TOKEN=stub GH_REPO=org/app node "$mem_path" "$@")
}

# --- 1. init + clean check + .gitignore ---
r1="$work/repo1"
init_git_repo "$r1"
init_out=$(run_mem "$r1" init --with-local)
check "init creates docs/memory/INDEX.md" "yes" "$([ -f "$r1/docs/memory/INDEX.md" ] && echo yes || echo no)"
check "init creates docs/memory/topics/" "yes" "$([ -d "$r1/docs/memory/topics" ] && echo yes || echo no)"
check "init creates .shiplog/local.md with --with-local" "yes" "$([ -f "$r1/.shiplog/local.md" ] && echo yes || echo no)"
check "init adds .shiplog/local.md to .gitignore" "yes" "$(grep -qx '\.shiplog/local\.md' "$r1/.gitignore" && echo yes || echo no)"
check "init output names INDEX.md" "yes" "$(printf '%s' "$init_out" | grep -q 'INDEX.md' && echo yes || echo no)"

if run_mem "$r1" init >/dev/null 2>&1; then
  check "init refuses overwrite without --force" "non-zero" "0"
else
  check "init refuses overwrite without --force" ok ok
fi

chk1=$(run_mem "$r1" check)
check "check passes cleanly on freshly initialized repo" "yes" "$(printf '%s' "$chk1" | grep -q '0 errors, 0 warnings' && echo yes || echo no)"

# --- 2. brief: FENCES first, STILL ON DISK (literal + glob), bidirectional --paths + Windows backslashes ---
r2="$work/repo2"
init_git_repo "$r2"
mkdir -p "$r2/docs/decisions" "$r2/docs/memory/topics" "$r2/tools/legacy_baker" "$r2/assets/staging/checkpoints" "$r2/.shiplog"
printf '.shiplog/local.md\n' >"$r2/.gitignore"
printf '# ADR 002\n\nFlat-plane painted detail.\n' >"$r2/docs/decisions/002-flat-plane.md"
printf 'print("old")\n' >"$r2/tools/legacy_baker/old_uv.py"
printf 'weights\n' >"$r2/assets/staging/checkpoints/run1.bin"

cat <<'EOF' >"$r2/docs/memory/INDEX.md"
<!-- shiplog:
kind: memory
summary: Project canon, path fences, and topic routing index.
version: 1
synced_at: 2026-12-01T10:00:00Z
linked_repos: org/engine, org/missing
-->

# Project Memory

## Path Fences

| Path | Status | Provenance | Note |
|---|---|---|---|
| `tools/legacy_baker/old_uv.py` | RETIRED | #6 | Corrupts AO; replaced by flat-plane projection. |
| `assets/staging/checkpoints/**` | UNAPPROVED | #102 | Autonomous runs without sign-off. |

## Canon

- [LOCKED] Flat-plane painted detail rule (#6, docs/decisions/002-flat-plane.md).
- [SUPERSEDED] Legacy UV baker -> GPU projection (#6 -> org/engine#14).
- [PROPOSED] Evaluate background prop batching (#110).

## Topics

| Topic | File | Touches | Summary |
|---|---|---|---|
| art-pipeline | topics/art-pipeline.md | `tools/legacy_baker/**`, `assets/staging/**` | Projection rules and checkpoint sign-off. |
EOF

cat <<'EOF' >"$r2/docs/memory/topics/art-pipeline.md"
# Topic: Art Pipeline

## Canon

- [LOCKED] Keep local benchmark baseline (#6#issuecomment-501).
- [PROPOSED] Try faster sampler (#111).

## Context

- Engine shaders live in org/engine#14.
EOF

(
  cd "$r2"
  git add .gitignore docs/decisions/002-flat-plane.md docs/memory/INDEX.md docs/memory/topics/art-pipeline.md tools/legacy_baker/old_uv.py
  git commit -m "chore: initial memory and ADR in same squash commit" >/dev/null 2>&1
)

# Inclusive since check: issue #6 has updated_at == synced_at (10:00:00Z); untrusted #99 has 15:00:00Z -> must stay FRESH!
brief_fresh=$(STUB_ISSUES=same run_mem "$r2" brief)
first_line=$(printf '%s\n' "$brief_fresh" | head -n 1)
check "brief: same-commit ADR + inclusive since + untrusted issue stays FRESH" "yes" "$(printf '%s' "$first_line" | grep -q '^MEMORY: FRESH' && echo yes || echo no)"
check "brief: excludes untrusted #99 from banner" "0" "$(printf '%s' "$brief_fresh" | grep -c '#99' || true)"

# Ordering: ## FENCES appears before ## CANON
fences_ln=$(printf '%s\n' "$brief_fresh" | grep -n '^## FENCES$' | cut -d: -f1)
canon_ln=$(printf '%s\n' "$brief_fresh" | grep -n '^## CANON$' | cut -d: -f1)
check "brief: FENCES printed before CANON" "yes" "$([ "$fences_ln" -lt "$canon_ln" ] && echo yes || echo no)"
check "brief: literal RETIRED path tagged STILL ON DISK — DO NOT USE" "yes" "$(printf '%s' "$brief_fresh" | grep -q 'RETIRED | STILL ON DISK — DO NOT USE.*tools/legacy_baker/old_uv.py' && echo yes || echo no)"
check "brief: glob UNAPPROVED path tagged ON DISK — UNVETTED" "yes" "$(printf '%s' "$brief_fresh" | grep -q 'UNAPPROVED | ON DISK — UNVETTED.*assets/staging/checkpoints/\*\*' && echo yes || echo no)"

# Bidirectional --paths with Windows backslashes matches child fence AND loads topic via Touches
brief_win=$(STUB_ISSUES=same run_mem "$r2" brief --paths 'tools\legacy_baker' --compact)
check "brief --paths Windows backslash matches child fence" "yes" "$(printf '%s' "$brief_win" | grep -q 'tools/legacy_baker/old_uv.py' && echo yes || echo no)"
check "brief --paths auto-loads topic via Touches" "yes" "$(printf '%s' "$brief_win" | grep -q 'Keep local benchmark baseline' && echo yes || echo no)"
check "brief --compact omits PROPOSED bullets" "0" "$(printf '%s' "$brief_win" | grep -c '\[PROPOSED\]' || true)"
check "brief --compact omits ## TOPICS directory" "0" "$(printf '%s' "$brief_win" | grep -c '^## TOPICS$' || true)"
check "brief --compact omits ## Context prose" "0" "$(printf '%s' "$brief_win" | grep -c 'Engine shaders live' || true)"

# Tiny --budget never truncates ## FENCES
brief_tiny=$(STUB_ISSUES=same run_mem "$r2" brief --budget 4 --offline)
check "brief --budget 4 still preserves all FENCES" "yes" "$(printf '%s' "$brief_tiny" | grep -q 'assets/staging/checkpoints/\*\*' && echo yes || echo no)"

# Newer trusted issue reports STALE
brief_stale_gh=$(STUB_ISSUES=newer run_mem "$r2" brief)
check "brief: newer trusted issue #112 triggers STALE banner" "yes" "$(printf '%s\n' "$brief_stale_gh" | head -n 1 | grep -q '^MEMORY: STALE.*#112' && echo yes || echo no)"

# Offline graceful degradation when gh fails
brief_off=$(STUB_FAIL=1 run_mem "$r2" brief)
check "brief: degrades gracefully to OFFLINE when gh fails" "yes" "$(printf '%s\n' "$brief_off" | head -n 1 | grep -q '^MEMORY: OFFLINE' && echo yes || echo no)"

# New unindexed docs/decisions/003.md reports STALE
printf '# ADR 003\n\nNew unindexed decision.\n' >"$r2/docs/decisions/003-new.md"
brief_unidx=$(STUB_ISSUES=same run_mem "$r2" brief)
check "brief: unindexed docs/decisions/003-new.md triggers STALE" "yes" "$(printf '%s\n' "$brief_unidx" | head -n 1 | grep -q 'MEMORY: STALE.*003-new.md' && echo yes || echo no)"

# --- 3. check vs check --strict on WARN (STILL ON DISK + unindexed decision doc) ---
chk_warn=$(run_mem "$r2" check)
check "check default exits 0 with WARN on STILL ON DISK" "yes" "$(printf '%s' "$chk_warn" | grep -q 'WARN:.*RETIRED path still on disk: tools/legacy_baker/old_uv.py' && echo yes || echo no)"
check "check default warns on unindexed decision doc" "yes" "$(printf '%s' "$chk_warn" | grep -q 'WARN:.*unindexed decision doc: docs/decisions/003-new.md' && echo yes || echo no)"

if run_mem "$r2" check --strict >/dev/null 2>&1; then
  check "check --strict fails on warnings" "non-zero" "0"
else
  check "check --strict fails on warnings" ok ok
fi
rm -f "$r2/docs/decisions/003-new.md"

# --- 4. delta, bootstrap alias, and delta --stamp ---
delta_out=$(STUB_ISSUES=newer run_mem "$r2" delta)
check "delta includes trusted #112" "yes" "$(printf '%s' "$delta_out" | grep -q '^#112' && echo yes || echo no)"
check "delta excludes untrusted #99" "0" "$(printf '%s' "$delta_out" | grep -c '^#99' || true)"

boot_out=$(STUB_ISSUES=newer run_mem "$r2" bootstrap)
check "bootstrap alias runs delta --all (includes #6 and #112)" "yes" "$(printf '%s' "$boot_out" | grep -q '^#6' && printf '%s' "$boot_out" | grep -q '^#112' && echo yes || echo no)"

stamp_out=$(STUB_ISSUES=newer run_mem "$r2" delta --stamp)
check "delta --stamp updates synced_at from max GitHub updated_at" "yes" "$(printf '%s' "$stamp_out" | grep -q 'STAMPED synced_at: 2026-12-01T12:30:00Z' && grep -q '^synced_at: 2026-12-01T12:30:00Z$' "$r2/docs/memory/INDEX.md" && echo yes || echo no)"

# --- 5. Federation (--include-linked, sibling checkout, remote 404, tracked local.md refusal, -R remote) ---
sib="$work/sibling-engine"
mkdir -p "$sib/docs/memory"
cat <<'EOF' >"$sib/docs/memory/INDEX.md"
<!-- shiplog:
kind: memory
summary: Sibling local engine canon.
version: 1
synced_at: 2026-12-01T08:00:00Z
-->

# Sibling Engine

## Canon

- [LOCKED] Sibling local shader contract (#22).
EOF

sib_native=$(native_path "$sib")
cat <<EOF >"$r2/.shiplog/local.md"
# Local Overlay

## Sibling Repos

| Repo | Path |
|---|---|
| org/engine | $sib_native |

## Path Fences

| Path | Status | Provenance | Note |
|---|---|---|---|
| \`assets/local_exp/**\` | UNAPPROVED | local | Local unvetted run. |
EOF

linked_out=$(STUB_ISSUES=same run_mem "$r2" brief --include-linked)
check "brief --include-linked reads untracked sibling checkout first" "yes" "$(printf '%s' "$linked_out" | grep -q 'Sibling local shader contract' && echo yes || echo no)"
check "brief --include-linked handles remote 404 gracefully" "yes" "$(printf '%s' "$linked_out" | grep -q 'org/missing: (unavailable)' && echo yes || echo no)"
check "brief merges .shiplog/local.md fences tagged [LOCAL]" "yes" "$(printf '%s' "$linked_out" | grep -q '\[LOCAL\].*assets/local_exp/\*\*' && echo yes || echo no)"

# Remote brief -R org/engine
remote_out=$(run_mem "$r2" brief -R org/engine)
check "brief -R fetches remote docs/memory/INDEX.md" "yes" "$(printf '%s' "$remote_out" | grep -q 'MeshStyle shader hook is stable' && echo yes || echo no)"

if run_mem "$r2" brief -R ../evil >/dev/null 2>&1; then
  check "brief -R ../evil rejected" "non-zero" "0"
else
  check "brief -R ../evil rejected" ok ok
fi

# Tracked .shiplog/local.md: check hard-fails AND brief refuses Sibling Repos (falls back to remote)
(
  cd "$r2"
  git add -f .shiplog/local.md
)
if run_mem "$r2" check >/dev/null 2>&1; then
  check "check hard-fails when .shiplog/local.md is tracked in git" "non-zero" "0"
else
  check "check hard-fails when .shiplog/local.md is tracked in git" ok ok
fi
tracked_brief=$(STUB_ISSUES=same run_mem "$r2" brief --include-linked)
check "brief refuses Sibling Repos when .shiplog/local.md is git-tracked" "yes" "$(printf '%s' "$tracked_brief" | grep -q 'ignoring Sibling Repos' && printf '%s' "$tracked_brief" | grep -q 'MeshStyle shader hook is stable' && echo yes || echo no)"
check "brief does not read sibling path when .shiplog/local.md is git-tracked" "0" "$(printf '%s' "$tracked_brief" | grep -c 'Sibling local shader contract' || true)"

# --- 6. check hard-failure validation matrix ---
r3="$work/repo3"
init_git_repo "$r3"
mkdir -p "$r3/docs/memory/topics"

# 6a. Missing provenance, local provenance in tracked file, SUPERSEDED without ->, broken docs/ link, conflicting fence, orphan topic
cat <<'EOF' >"$r3/docs/memory/INDEX.md"
<!-- shiplog:
kind: memory
summary: Broken test index.
version: 1
synced_at: 2026-12-01T10:00:00Z
-->

# Broken Memory

## Path Fences

| Path | Status | Provenance | Note |
|---|---|---|---|
| `a/b.py` | RETIRED | #1 | First fence. |
| `a/b.py` | LOCKED | #2 | Conflicting duplicate fence. |
| `c/d.py` | RETIRED | local | Local provenance disallowed here. |

## Canon

- [LOCKED] Missing provenance rule.
- [SUPERSEDED] Missing arrow replacement (#3).
- [LOCKED] Broken doc ref (docs/decisions/does-not-exist.md).

## Topics

| Topic | File | Touches | Summary |
|---|---|---|---|
| big-topic | topics/big-topic.md | - | Exceeds topic line cap. |
EOF

# Orphan topic + >150-line topic
printf '# Orphan\n' >"$r3/docs/memory/topics/orphan.md"
{
  printf '# Topic: Big\n\n## Canon\n\n'
  i=1
  while [ "$i" -le 155 ]; do
    printf -- '- [LOCKED] Rule %s (#%s).\n' "$i" "$i"
    i=$((i + 1))
  done
} >"$r3/docs/memory/topics/big-topic.md"

chk_bad=$(run_mem "$r3" check || true)
check "check flags duplicate/conflicting fence" "yes" "$(printf '%s' "$chk_bad" | grep -q 'duplicate/conflicting fence' && echo yes || echo no)"
check "check flags local provenance in docs/memory/" "yes" "$(printf '%s' "$chk_bad" | grep -q "'local' provenance" && echo yes || echo no)"
check "check flags missing provenance" "yes" "$(printf '%s' "$chk_bad" | grep -q 'missing provenance' && echo yes || echo no)"
check "check flags SUPERSEDED without ->" "yes" "$(printf '%s' "$chk_bad" | grep -q "SUPERSEDED bullet must include '->'" && echo yes || echo no)"
check "check flags broken docs/ link" "yes" "$(printf '%s' "$chk_bad" | grep -q 'broken local doc' && echo yes || echo no)"
check "check flags orphan topic file" "yes" "$(printf '%s' "$chk_bad" | grep -q 'orphan topic file' && echo yes || echo no)"
check "check flags >150 line topic file" "yes" "$(printf '%s' "$chk_bad" | grep -q 'exceeds line budget.*150' && echo yes || echo no)"

# 6b. >120 line INDEX.md
r4="$work/repo4"
init_git_repo "$r4"
mkdir -p "$r4/docs/memory/topics"
{
  printf '<!-- shiplog:\nkind: memory\nsummary: Too long.\nversion: 1\nsynced_at: none\n-->\n\n# Big Index\n\n## Canon\n\n'
  i=1
  while [ "$i" -le 120 ]; do
    printf -- '- [LOCKED] Entry %s (#%s).\n' "$i" "$i"
    i=$((i + 1))
  done
} >"$r4/docs/memory/INDEX.md"
chk_big=$(run_mem "$r4" check || true)
check "check flags >120 line INDEX.md" "yes" "$(printf '%s' "$chk_big" | grep -q 'exceeds line budget.*120' && echo yes || echo no)"

# 6c. Strict flag rejection
if run_mem "$r1" brief --bogus-flag >/dev/null 2>&1; then
  check "unknown flag rejected with exit 2" "non-zero" "0"
else
  check "unknown flag rejected with exit 2" ok ok
fi
if run_mem "$r1" brief --budget 0 >/dev/null 2>&1; then
  check "invalid --budget 0 rejected" "non-zero" "0"
else
  check "invalid --budget 0 rejected" ok ok
fi

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
