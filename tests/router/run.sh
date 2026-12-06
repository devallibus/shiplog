#!/usr/bin/env bash
# Offline tests for skills/shiplog-waves/scripts/shiplog-route.mjs (no network; requires node).
# Compatible with stock macOS bash 3.2, Linux bash, and Windows Git Bash.
# Usage: bash tests/router/run.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
route="$here/../../skills/shiplog-waves/scripts/shiplog-route.mjs"
shipped="$here/../../skills/shiplog-waves/data/models.json"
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
yes_no() { if "$@"; then echo yes; else echo no; fi; }
contains() { printf '%s' "$1" | grep -qF -- "$2"; }

native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

# jget PATH: read JSON on stdin, print the value at a dotted path (arrays by index).
jget() {
  node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  let v = JSON.parse(s);
  for (const k of process.argv[1].split(".").filter(Boolean)) v = v == null ? undefined : v[/^\d+$/.test(k) ? Number(k) : k];
  process.stdout.write(v === undefined ? "undefined" : typeof v === "object" ? JSON.stringify(v) : String(v));
});' "$1"
}

# mutate IN OUT JS: load JSON IN as d, run JS, write OUT.
mutate() {
  node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
new Function("d", process.argv[3])(d);
fs.writeFileSync(process.argv[2], JSON.stringify(d, null, 2));' "$(native_path "$1")" "$(native_path "$2")" "$3"
}

# Network tripwire: any fetch or outbound socket is logged. FETCH_FIXTURE serves a local file.
mkdir -p "$work/bin"
cat <<'EOF' >"$work/bin/net-guard.cjs"
const fs = require("fs");
const log = process.env.NET_LOG;
const note = (what) => { if (log) fs.appendFileSync(log, what + "\n"); };
globalThis.fetch = async (url) => {
  note("fetch " + url);
  const redir = process.env.FETCH_REDIRECT;
  if (redir && url !== redir) {
    return new Response(null, { status: 302, headers: { location: redir } });
  }
  const fixture = process.env.FETCH_FIXTURE;
  if (!fixture) throw new Error("network disabled in tests");
  return new Response(fs.readFileSync(fixture));
};
const net = require("net");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const a = args[0];
  if (typeof a === "number" || (a && typeof a === "object" && (a.port || a.host))) note("socket " + JSON.stringify(a));
  return connect.apply(this, args);
};
const dns = require("dns");
const lookup = dns.lookup;
dns.lookup = function (host, ...rest) { note("dns " + host); return lookup.call(this, host, ...rest); };
EOF

route_n=$(native_path "$route")
guard_n=$(native_path "$work/bin/net-guard.cjs")
net_log="$work/net.log"
: >"$net_log"
net_log_n=$(native_path "$net_log")

# run HOME_DIR REPO_DIR args... (SHIPLOG_HOME redirected; network tripwire loaded)
run() {
  local home=$1 repo=$2
  shift 2
  (cd "$repo" && SHIPLOG_HOME="$(native_path "$home")" NET_LOG="$net_log_n" node --require "$guard_n" "$route_n" "$@")
}

new_repo() { mkdir -p "$1/.git" "$1/.shiplog"; }

# ---------------------------------------------------------------- 1. shipped registry
h0="$work/home0"; r0="$work/repo0"; mkdir -p "$h0"; new_repo "$r0"

out=$(run "$h0" "$r0" validate) && rc=0 || rc=$?
check "validate: shipped registry passes" 0 "$rc"
check "validate: reports OK shipped" yes "$(yes_no contains "$out" "OK shipped")"

out=$(node "$route_n" --help) && rc=0 || rc=$?
check "--help exits 0" 0 "$rc"
check "--help lists pick" yes "$(yes_no contains "$out" "pick PROFILE")"

prof=$(run "$h0" "$r0" profiles --json)
check "profiles: 8 canonical profiles" 8 "$(printf '%s' "$prof" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Object.keys(JSON.parse(s).profiles).length))' | tr -d '\r')"
check "profiles: coordinator default" gemini-4-neon "$(printf '%s' "$prof" | jget coordinator)"
check "profiles: alias research-longctx" research "$(printf '%s' "$prof" | jget aliases.research-longctx)"
check "profiles: alias fast-mechanical" fast "$(printf '%s' "$prof" | jget aliases.fast-mechanical)"
check "profiles: review prefers cross-vendor" true "$(printf '%s' "$prof" | jget profiles.review.prefer_cross_vendor)"
check "profiles: math-systems escalates to xhigh" xhigh "$(printf '%s' "$prof" | jget profiles.math-systems.candidates.0.escalate_effort)"
txt=$(run "$h0" "$r0" profiles)
check "profiles: text chain for code" yes "$(yes_no contains "$txt" "claude-sonnet-5-5(medium) -> gemini-4-neon(medium) -> gpt-6.2-sol(medium) -> claude-opus-5-5(medium)")"

mods=$(run "$h0" "$r0" models --json)
check "models: 8 shipped cards" 8 "$(printf '%s' "$mods" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Object.keys(JSON.parse(s).models).length))' | tr -d '\r')"
card=$(run "$h0" "$r0" models claude-opus-5-5 --json)
check "models: opus review identity" claude/opus-5.5 "$(printf '%s' "$card" | jget review_identity)"
check "models: opus effort band caveat" yes "$(yes_no contains "$card" "medium or high")"
check "models: carbon thought_level values" '["low","medium","high"]' "$(run "$h0" "$r0" models gemini-4-carbon --json | jget bindings.t3.values)"
run "$h0" "$r0" models no-such-model >/dev/null 2>&1 && rc=0 || rc=$?
check "models: unknown id exits 1" 1 "$rc"

p=$(run "$h0" "$r0" pick code --json)
check "pick code: offline default" claude-sonnet-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "pick code: t3 target provider" claudeAgent "$(printf '%s' "$p" | jget pick.target.providerInstanceId)"
check "pick code: t3 effort option" medium "$(printf '%s' "$p" | jget pick.target.options.effort)"
check "pick code: fallback chain" gemini-4-neon "$(printf '%s' "$p" | jget fallbacks.0.model)"
check "pick research-longctx resolves alias" research "$(run "$h0" "$r0" pick research-longctx --json | jget profile)"
check "pick fast-mechanical resolves alias" claude-haiku-5-5 "$(run "$h0" "$r0" pick fast-mechanical --json | jget pick.model)"
check "pick --host claude maps to Claude Code model" opus "$(run "$h0" "$r0" pick frontend-ui --host claude --json | jget pick.target.model)"
check "pick --host codex binds codex model" gpt-6.2-astra "$(run "$h0" "$r0" pick math-systems --host codex --json | jget pick.target.model)"
run "$h0" "$r0" pick orchestrate --host codex >/dev/null 2>&1 && rc=0 || rc=$?
check "pick exits 1 when no candidate fits the host" 1 "$rc"
run "$h0" "$r0" pick nope >/dev/null 2>&1 && rc=0 || rc=$?
check "pick unknown profile exits 2" 2 "$rc"
run "$h0" "$r0" pick code --bogus >/dev/null 2>&1 && rc=0 || rc=$?
check "unknown flag exits 2" 2 "$rc"
run "$h0" "$r0" frobnicate >/dev/null 2>&1 && rc=0 || rc=$?
check "unknown command exits 2" 2 "$rc"
check "opus outside effort band warns" yes "$(yes_no contains "$(run "$h0" "$r0" pick frontend-ui --effort xhigh)" "outside the recommended band")"

# ---------------------------------------------------------------- 2. four-layer precedence
h1="$work/home1"; r1="$work/repo1"; mkdir -p "$h1/cache"; new_repo "$r1"

mutate "$shipped" "$h1/cache/models.json" 'd.updated_at = "2099-01-01"; d.profiles.code.candidates = [{ model: "gpt-6.2-sol", effort: "high" }];'
p=$(run "$h1" "$r1" pick code --json)
check "layer cache > shipped" gpt-6.2-sol "$(printf '%s' "$p" | jget pick.model)"
check "layer cache listed" '["shipped","cache"]' "$(printf '%s' "$p" | jget layers)"

cat <<'EOF' >"$h1/routing.json"
{
  "$comment": "user layer",
  "schema_version": 1,
  "default_coordinator": "claude-opus-5-5",
  "models": {
    "acme-coder-2": {
      "vendor": "acme",
      "label": "Acme Coder 2",
      "review_identity": "acme/coder-2",
      "default_effort": "medium",
      "sweet_spot": "In-house fine-tune for our monorepo.",
      "caveats": ["Weak at UI."],
      "bindings": { "t3": { "providerInstanceId": "opencode", "model": "acme-coder-2", "option_key": "effort", "values": ["low", "medium", "high"] } }
    }
  },
  "profiles": {
    "code": { "candidates": [{ "model": "gemini-4-hydrogen", "effort": "medium" }, { "model": "claude-sonnet-5-5" }] },
    "rust-systems": {
      "description": "Unsafe Rust and FFI.",
      "candidates": [{ "model": "acme-coder-2", "effort": "xhigh" }, { "model": "gpt-6.2-astra", "effort": "high" }]
    }
  }
}
EOF
p=$(run "$h1" "$r1" pick code --json)
check "layer user > cache" gemini-4-hydrogen "$(printf '%s' "$p" | jget pick.model)"
check "layer user listed" '["shipped","cache","user"]' "$(printf '%s' "$p" | jget layers)"
p=$(run "$h1" "$r1" pick rust-systems --json)
check "user custom profile + custom model" acme-coder-2 "$(printf '%s' "$p" | jget pick.model)"
check "custom model target provider" opencode "$(printf '%s' "$p" | jget pick.target.providerInstanceId)"
check "custom model effort clamped to its values" high "$(printf '%s' "$p" | jget pick.effort)"
check "custom model appears in models" acme/coder-2 "$(run "$h1" "$r1" models acme-coder-2 --json | jget review_identity)"
p=$(run "$h1" "$r1" pick orchestrate --json)
check "default_coordinator moves to the front" claude-opus-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "default_coordinator keeps its listed effort" medium "$(printf '%s' "$p" | jget pick.effort)"
check "default_coordinator reported" claude-opus-5-5 "$(printf '%s' "$p" | jget coordinator)"

cat <<'EOF' >"$r1/.shiplog/routing.json"
{
  "schema_version": 1,
  "disabled_providers": ["antigravity"],
  "disabled_models": ["gpt-6.2-sol"],
  "profiles": { "code": { "candidates": [{ "model": "gemini-4-hydrogen" }, { "model": "gpt-6.2-sol" }, { "model": "claude-opus-5-5", "effort": "high" }] } },
  "aliases": { "fast-mechanical": null },
  "$note": "ignored"
}
EOF
p=$(run "$h1" "$r1" pick code --json)
check "layer repo > user" claude-opus-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "layer repo listed" '["shipped","cache","user","repo"]' "$(printf '%s' "$p" | jget layers)"
check "disabled_providers skips antigravity-only model" yes "$(yes_no contains "$(printf '%s' "$p" | jget skipped.0.reasons)" "antigravity listed in disabled_providers")"
check "disabled_models skips model" yes "$(yes_no contains "$(printf '%s' "$p" | jget skipped.1.reasons)" "disabled_models")"
p=$(run "$h1" "$r1" pick review --json)
check "disabled provider removes antigravity binding from opus" claudeAgent "$(printf '%s' "$p" | jget fallbacks.0.target.providerInstanceId)"
check "null removes an alias" undefined "$(run "$h1" "$r1" profiles --json | jget aliases.fast-mechanical)"
check "--repo selects the repo layer from elsewhere" claude-opus-5-5 "$(run "$h1" "$work" pick code --repo "$(native_path "$r1")" --json | jget pick.model)"
check "models marks disabled vendor-wide provider" yes "$(yes_no contains "$(run "$h1" "$r1" models)" "gpt-6.2-sol")"
check "models marks antigravity-only model disabled" disabled "$(run "$h1" "$r1" models gemini-4-neon --json | jget status)"
check "models keeps multi-binding opus enabled when only antigravity disabled" enabled "$(run "$h1" "$r1" models claude-opus-5-5 --json | jget status)"

# vendor names also work in disabled_providers
h2="$work/home2"; r2="$work/repo2"; mkdir -p "$h2"; new_repo "$r2"
printf '{ "schema_version": 1, "disabled_providers": ["google", "openai"] }\n' >"$h2/routing.json"
p=$(run "$h2" "$r2" pick review --json)
check "disabled vendor list leaves only anthropic" claude-opus-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "disabled vendors leave no fallbacks" '[]' "$(printf '%s' "$p" | jget fallbacks)"

# stale cache is ignored, invalid cache is ignored, invalid user config is fatal
h3="$work/home3"; r3="$work/repo3"; mkdir -p "$h3/cache"; new_repo "$r3"
mutate "$shipped" "$h3/cache/models.json" 'd.updated_at = "2000-01-01"; d.profiles.code.candidates = [{ model: "gpt-6.2-sol" }];'
p=$(run "$h3" "$r3" pick code --json)
check "cache older than shipped is ignored" claude-sonnet-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "stale cache warning" yes "$(yes_no contains "$p" "older")"
printf '{ "schema_version": 2 }' >"$h3/cache/models.json"
check "invalid cache is ignored with a warning" yes "$(yes_no contains "$(run "$h3" "$r3" pick code --json)" "ignoring invalid cache")"
printf '{ "schema_version": 1, "profiles": { "code": { "candidates": [{ "model": "ghost-model" }] } } }' >"$r3/.shiplog/routing.json"
run "$h3" "$r3" pick code >/dev/null 2>&1 && rc=0 || rc=$?
check "override referencing unknown model is fatal (exit 2)" 2 "$rc"
rm -f "$r3/.shiplog/routing.json"

# ---------------------------------------------------------------- 3. init
h4="$work/home4"; r4="$work/repo4"; mkdir -p "$h4"; mkdir -p "$r4/.git"
out=$(run "$h4" "$r4" init --scope repo --json) && rc=0 || rc=$?
check "init repo exits 0" 0 "$rc"
check "init repo creates .shiplog/routing.json" yes "$([ -f "$r4/.shiplog/routing.json" ] && echo yes || echo no)"
check "init repo template validates" 0 "$(run "$h4" "$r4" validate "$(native_path "$r4/.shiplog/routing.json")" >/dev/null 2>&1 && echo 0 || echo 1)"
check "init template carries examples" yes "$(yes_no grep -q 'rust-systems' "$r4/.shiplog/routing.json")"
check "init template has no machine paths" no "$(yes_no grep -qiE 'users[/\\]|/home/' "$r4/.shiplog/routing.json")"
check "init template does not change routing" claude-sonnet-5-5 "$(run "$h4" "$r4" pick code --json | jget pick.model)"
run "$h4" "$r4" init --scope repo >/dev/null 2>&1 && rc=0 || rc=$?
check "init refuses to overwrite without --force" 1 "$rc"
printf '{ "schema_version": 1, "disabled_models": ["claude-sonnet-5-5"] }\n' >"$r4/.shiplog/routing.json"
run "$h4" "$r4" init --scope repo >/dev/null 2>&1 || true
check "refused init leaves the file intact" yes "$(yes_no grep -q 'disabled_models' "$r4/.shiplog/routing.json")"
run "$h4" "$r4" init --scope repo --force >/dev/null
check "init --force overwrites" no "$(yes_no grep -qF '["claude-sonnet-5-5"]' "$r4/.shiplog/routing.json")"
run "$h4" "$r4" init --scope user >/dev/null
check "init user writes SHIPLOG_HOME/routing.json" yes "$([ -f "$h4/routing.json" ] && echo yes || echo no)"
run "$h4" "$r4" init --scope user >/dev/null 2>&1 && rc=0 || rc=$?
check "init user refuses overwrite" 1 "$rc"
run "$h4" "$r4" init --path "$(native_path "$work/custom/routing.json")" >/dev/null
check "init --path writes the given file" yes "$([ -f "$work/custom/routing.json" ] && echo yes || echo no)"
fakehome="$work/fakehome"; mkdir -p "$fakehome"
(cd "$r4" && unset SHIPLOG_HOME && HOME="$(native_path "$fakehome")" USERPROFILE="$(native_path "$fakehome")" node "$route_n" init --scope user >/dev/null)
check "init user falls back to HOME/.shiplog" yes "$([ -f "$fakehome/.shiplog/routing.json" ] && echo yes || echo no)"
run "$h4" "$r4" init --scope team >/dev/null 2>&1 && rc=0 || rc=$?
check "init rejects unknown scope" 2 "$rc"

# ---------------------------------------------------------------- 4. live T3 capability intersection
h5="$work/home5"; r5="$work/repo5"; mkdir -p "$h5"; new_repo "$r5"
caps="$work/caps.json"
cat <<'EOF' >"$caps"
{
  "inheritedProviderInstanceId": "claudeAgent",
  "providers": [
    { "providerInstanceId": "codex", "canRunChildTask": true, "constraints": [], "omittedModels": 2,
      "models": [
        { "id": "gpt-6.2-sol", "options": [{ "id": "reasoningEffort", "values": ["low", "medium", "high", "xhigh", "max", "ultra"], "default": "low" }] },
        { "id": "gpt-6.2-astra", "options": [{ "id": "reasoningEffort", "values": ["low", "medium", "high", "xhigh", "max", "ultra"], "default": "low" }] }
      ] },
    { "providerInstanceId": "claudeAgent", "canRunChildTask": true, "constraints": [],
      "models": [
        { "id": "claude-opus-5-5", "options": [{ "id": "effort", "values": ["low", "medium", "high", "xhigh", "max", "ultrathink"], "default": "medium" }] },
        { "id": "claude-sonnet-5-5", "options": [{ "id": "effort", "values": ["low", "medium", "high", "xhigh", "max", "ultrathink"], "default": "high" }] },
        { "id": "claude-haiku-5-5", "options": [{ "id": "effort", "values": ["low", "medium", "high", "xhigh", "max", "ultrathink"], "default": "medium" }] }
      ] },
    { "providerInstanceId": "cursor", "canRunChildTask": false, "constraints": ["Provider instance is disabled."], "models": [] },
    { "providerInstanceId": "antigravity", "canRunChildTask": true, "constraints": [],
      "models": [
        { "id": "gemini-4-neon", "options": [{ "id": "thought_level", "values": ["low", "medium", "high", "xhigh"], "default": "high" }] },
        { "id": "gemini-4-carbon", "options": [{ "id": "thought_level", "values": ["low", "medium", "high"], "default": "high" }] },
        { "id": "gemini-4-hydrogen", "options": [{ "id": "thought_level", "values": ["low", "medium", "high", "xhigh"], "default": "high" }] },
        { "id": "claude-opus-5-5", "options": [{ "id": "thought_level", "values": ["low", "medium", "high"], "default": "medium" }] },
        { "id": "claude-sonnet-5-5", "options": [{ "id": "thought_level", "values": ["low", "medium", "high"], "default": "medium" }] }
      ] }
  ]
}
EOF
caps_n=$(native_path "$caps")

p=$(run "$h5" "$r5" pick code --capabilities-file "$caps_n" --json)
check "caps file: code picks sonnet" claude-sonnet-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "caps file: ready target" '{"providerInstanceId":"claudeAgent","model":"claude-sonnet-5-5","options":{"effort":"medium"}}' "$(printf '%s' "$p" | jget pick.target)"
check "caps file: marked live" live "$(printf '%s' "$p" | jget capabilities)"
p=$(run "$h5" "$r5" pick code --capabilities-stdin --json <"$caps")
check "caps stdin: same pick" claude-sonnet-5-5 "$(printf '%s' "$p" | jget pick.model)"

mutate "$caps" "$work/caps-noclaude.json" 'd.providers.find((p) => p.providerInstanceId === "claudeAgent").canRunChildTask = false;'
p=$(run "$h5" "$r5" pick code --capabilities-file "$(native_path "$work/caps-noclaude.json")" --json)
check "claudeAgent down: sonnet falls to antigravity binding" antigravity "$(printf '%s' "$p" | jget pick.target.providerInstanceId)"
check "claudeAgent down: option key switches to thought_level" medium "$(printf '%s' "$p" | jget pick.target.options.thought_level)"
p=$(run "$h5" "$r5" pick fast --capabilities-file "$(native_path "$work/caps-noclaude.json")" --json)
check "claudeAgent down: haiku skipped" claude-haiku-5-5 "$(printf '%s' "$p" | jget skipped.0.model)"
check "claudeAgent down: skip reason names canRunChildTask" yes "$(yes_no contains "$(printf '%s' "$p" | jget skipped.0.reasons)" "canRunChildTask")"
check "claudeAgent down: fast falls back to hydrogen" gemini-4-hydrogen "$(printf '%s' "$p" | jget pick.model)"

mutate "$caps" "$work/caps-noag.json" 'const a = d.providers.find((p) => p.providerInstanceId === "antigravity"); a.constraints = ["Provider instance is disabled."];'
p=$(run "$h5" "$r5" pick research --capabilities-file "$(native_path "$work/caps-noag.json")" --json)
check "constrained provider: research falls to sonnet" claude-sonnet-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "constrained provider: reason quotes constraint" yes "$(yes_no contains "$(printf '%s' "$p" | jget skipped.0.reasons)" "Provider instance is disabled.")"

p=$(run "$h5" "$r5" pick architecture --effort xhigh --capabilities-file "$caps_n" --json)
check "clamp: carbon xhigh -> high" high "$(printf '%s' "$p" | jget pick.target.options.thought_level)"
check "clamp: flagged" true "$(printf '%s' "$p" | jget pick.clamped)"
p=$(run "$h5" "$r5" pick frontend-ui --effort ultrathink --capabilities-file "$(native_path "$work/caps-noclaude.json")" --json)
check "clamp: opus ultrathink on antigravity -> high" high "$(printf '%s' "$p" | jget pick.target.options.thought_level)"
mutate "$caps" "$work/caps-narrow.json" 'd.providers.find((p) => p.providerInstanceId === "codex").models[1].options[0].values = ["medium", "high"];'
p=$(run "$h5" "$r5" pick math-systems --effort low --capabilities-file "$(native_path "$work/caps-narrow.json")" --json)
check "clamp: below the advertised range picks the lowest offered" medium "$(printf '%s' "$p" | jget pick.target.options.reasoningEffort)"
p=$(run "$h5" "$r5" pick math-systems --escalate --capabilities-file "$caps_n" --json)
check "escalate: astra uses escalate_effort" xhigh "$(printf '%s' "$p" | jget pick.target.options.reasoningEffort)"

mutate "$caps" "$work/caps-noopt.json" 'd.providers.find((p) => p.providerInstanceId === "antigravity").models[0].options = undefined;'
p=$(run "$h5" "$r5" pick research --capabilities-file "$(native_path "$work/caps-noopt.json")" --json)
check "model without advertised option: options omitted" '{}' "$(printf '%s' "$p" | jget pick.target.options)"

mutate "$caps" "$work/caps-nosol.json" 'd.providers.find((p) => p.providerInstanceId === "codex").models.shift(); d.providers.find((p) => p.providerInstanceId === "claudeAgent").canRunChildTask = false; d.providers.find((p) => p.providerInstanceId === "antigravity").canRunChildTask = false;'
run "$h5" "$r5" pick fast --capabilities-file "$(native_path "$work/caps-nosol.json")" >/dev/null 2>&1 && rc=0 || rc=$?
check "unadvertised model is skipped (no pick, exit 1)" 1 "$rc"
p=$(run "$h5" "$r5" pick fast --allow-unlisted --capabilities-file "$(native_path "$work/caps-nosol.json")" --json)
check "--allow-unlisted accepts it when models were omitted" gpt-6.2-sol "$(printf '%s' "$p" | jget pick.model)"

p=$(run "$h5" "$r5" pick code --available codex:gpt-6.2-sol,codex:gpt-6.2-astra --json)
check "--available: shorthand intersection" gpt-6.2-sol "$(printf '%s' "$p" | jget pick.model)"
check "--available: registry effort values used" medium "$(printf '%s' "$p" | jget pick.target.options.reasoningEffort)"
run "$h5" "$r5" pick code --available "codex" >/dev/null 2>&1 && rc=0 || rc=$?
check "--available rejects malformed pairs" 2 "$rc"
run "$h5" "$r5" pick code --available codex:gpt-6.2-sol --capabilities-file "$caps_n" >/dev/null 2>&1 && rc=0 || rc=$?
check "capability sources are mutually exclusive" 2 "$rc"
printf 'not json' >"$work/caps-bad.json"
run "$h5" "$r5" pick code --capabilities-file "$(native_path "$work/caps-bad.json")" >/dev/null 2>&1 && rc=0 || rc=$?
check "invalid capabilities JSON exits 2" 2 "$rc"

# ---------------------------------------------------------------- 5. cross-model review
p=$(run "$h5" "$r5" pick review --exclude-authors "gemini/4-carbon (antigravity)" --json)
check "review: author carbon excluded" gpt-6.2-astra "$(printf '%s' "$p" | jget pick.model)"
check "review: carbon in skipped" gemini-4-carbon "$(printf '%s' "$p" | jget skipped.0.model)"
check "review: same-vendor neon ranked last" gemini-4-neon "$(printf '%s' "$p" | jget fallbacks.1.model)"
p=$(run "$h5" "$r5" pick review --exclude-authors "Claude Opus 5.5 <noreply@anthropic.com>" --json)
check "review: trailer-style author normalized" claude-opus-5-5 "$(printf '%s' "$p" | jget skipped.0.model)"
check "review: never returns the author" no "$(yes_no contains "$(printf '%s' "$p" | jget pick.model)$(printf '%s' "$p" | jget fallbacks)" "claude-opus-5-5")"
p=$(run "$h5" "$r5" pick review --exclude-authors "gemini/4-neon" --json)
check "review: cross-vendor astra ahead of same-vendor carbon" gpt-6.2-astra "$(printf '%s' "$p" | jget pick.model)"
check "review: carbon demoted behind opus" '["claude-opus-5-5","gemini-4-carbon"]' "$(printf '%s' "$p" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s).fallbacks.map(f=>f.model))))')"
p=$(run "$h5" "$r5" pick review --exclude-authors "claude/sonnet-5.5 (claude-code),openai/gpt-6.2-astra" --json)
check "review: multiple authors, both vendors demoted" gemini-4-carbon "$(printf '%s' "$p" | jget pick.model)"
check "review: astra excluded" gpt-6.2-astra "$(printf '%s' "$p" | jget skipped.0.model)"
p=$(run "$h5" "$r5" pick review --exclude-authors gemini --exclude-authors openai/gpt-6.2-astra --json)
check "review: family-only author excludes the family" claude-opus-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "review: family exclusion leaves no gemini fallback" '[]' "$(printf '%s' "$p" | jget fallbacks)"
check "review: exclusion composes with live caps" gpt-6.2-astra "$(run "$h5" "$r5" pick review --exclude-authors gemini/4-carbon --capabilities-file "$caps_n" --json | jget pick.target.model)"

# ---------------------------------------------------------------- 6. sync
h6="$work/home6"; r6="$work/repo6"; mkdir -p "$h6"; new_repo "$r6"
mutate "$shipped" "$work/manifest.json" 'd.updated_at = "2099-02-02"; d.profiles.fast.candidates = [{ model: "gemini-4-hydrogen", effort: "low" }];'
man_n=$(native_path "$work/manifest.json")
out=$(run "$h6" "$r6" sync --manifest-file "$man_n" --json)
check "sync: manifest-file updates cache" updated "$(printf '%s' "$out" | jget status)"
check "sync: cache file written" yes "$([ -f "$h6/cache/models.json" ] && echo yes || echo no)"
check "sync: no temp files left beside cache" models.json "$(ls "$h6/cache" | tr -d '\r' | tr '\n' ' ' | sed 's/ $//')"
check "sync: cache layer applies" gemini-4-hydrogen "$(run "$h6" "$r6" pick fast --json | jget pick.model)"
out=$(run "$h6" "$r6" sync --manifest-file "$man_n" --json)
check "sync: TTL skip while fresh" fresh "$(printf '%s' "$out" | jget status)"
out=$(run "$h6" "$r6" sync --manifest-file "$man_n" --force --json)
check "sync: --force refreshes" updated "$(printf '%s' "$out" | jget status)"
out=$(run "$h6" "$r6" sync --manifest-file "$man_n" --ttl-days 0 --json)
check "sync: --ttl-days 0 always refreshes" updated "$(printf '%s' "$out" | jget status)"
touch -t 202001010000 "$h6/cache/models.json"
out=$(run "$h6" "$r6" sync --manifest-file "$man_n" --json)
check "sync: stale cache refreshes" updated "$(printf '%s' "$out" | jget status)"
before=$(cksum <"$h6/cache/models.json")
printf '{ "schema_version": 1, "sync_enabled": false }\n' >"$h6/routing.json"
out=$(run "$h6" "$r6" sync --manifest-file "$man_n" --force --json) && rc=0 || rc=$?
check "sync: sync_enabled false exits 3" 3 "$rc"
check "sync: sync_enabled false reported" disabled "$(printf '%s' "$out" | jget status)"
check "sync: disabled sync leaves cache untouched" "$before" "$(cksum <"$h6/cache/models.json")"
check "pick --sync with sync disabled only warns" yes "$(yes_no contains "$(run "$h6" "$r6" pick fast --sync --json)" "sync: disabled")"
rm -f "$h6/routing.json"

# ---------------------------------------------------------------- 7. security rejection
h7="$work/home7"; r7="$work/repo7"; mkdir -p "$h7"; new_repo "$r7"
bad() { # name json-file expected-substring
  local out rc
  out=$(run "$h7" "$r7" validate "$(native_path "$2")" 2>&1) && rc=0 || rc=$?
  check "validate rejects $1 (exit 1)" 1 "$rc"
  check "validate explains $1" yes "$(yes_no contains "$out" "$3")"
}
printf '{ "schema_version": 2 }' >"$work/bad-schema.json"
bad "wrong schema_version" "$work/bad-schema.json" "schema_version"
printf '{ "schema_version": 1, "manifest_url": "http://example.com/models.json" }' >"$work/bad-url.json"
bad "non-HTTPS manifest_url" "$work/bad-url.json" "https://"
printf '{ "schema_version": 1, "manifest_url": "https://user:pw@example.com/m.json" }' >"$work/bad-cred.json"
bad "credentials in manifest_url" "$work/bad-cred.json" "credentials"
printf '{ "schema_version": 1, "models": { "x": { "label": "bell\\u0007" } } }' >"$work/bad-ctl.json"
bad "control characters" "$work/bad-ctl.json" "control"
printf '{ "schema_version": 1, "models": { "x": { "label": "evil\\u202egnp" } } }' >"$work/bad-bidi.json"
bad "bidi override characters" "$work/bad-bidi.json" "bidi"
printf '{ "schema_version": 1, "models": { "Bad Model;rm -rf": { "vendor": "x" } } }' >"$work/bad-id.json"
bad "bad model id" "$work/bad-id.json" "invalid model id"
printf '{ "schema_version": 1, "disabled_providers": ["$(curl evil)"] }' >"$work/bad-inject.json"
bad "shell metacharacters in ids" "$work/bad-inject.json" "invalid id"
printf '{ "schema_version": 1, "models": { "claude-opus-5-5": { "bindings": { "t3": { "providerInstanceId": "claudeAgent", "model": "x", "option_key": "effort; rm" } } } } }' >"$work/bad-opt.json"
bad "bad option_key" "$work/bad-opt.json" "option_key"
printf '{ "schema_version": 1, "__proto__": { "polluted": true } }' >"$work/bad-proto.json"
bad "__proto__ key" "$work/bad-proto.json" "forbidden key"
printf '{ "schema_version": 1, "profiles": { "code": { "candidates": [{ "model": "ghost" }] } } }' >"$work/bad-ref.json"
bad "unknown model reference" "$work/bad-ref.json" "unknown model ghost"
printf '{ "schema_version": 1, "default_coordinator": "ghost" }' >"$work/bad-coord.json"
bad "unknown default_coordinator" "$work/bad-coord.json" "default_coordinator"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1], JSON.stringify({schema_version:1,$pad:"x".repeat(300*1024)}))' "$(native_path "$work/bad-big.json")"
bad ">256 KB payload" "$work/bad-big.json" "larger than"
printf '{ "schema_version": 1, "models": { "acme-1": { "vendor": "acme", "review_identity": "acme/one", "bindings": { "t3": { "providerInstanceId": "opencode", "model": "acme-1" } } } }, "profiles": { "solo": { "candidates": [{ "model": "acme-1" }] } } }' >"$work/good-override.json"
check "validate accepts a well-formed custom override" 0 "$(run "$h7" "$r7" validate "$(native_path "$work/good-override.json")" >/dev/null 2>&1 && echo 0 || echo 1)"
out=$(run "$h7" "$r7" validate --json "$(native_path "$work/bad-schema.json")") || true
check "validate --json reports ok false" false "$(printf '%s' "$out" | jget ok)"

mkdir -p "$h7/cache"
cp "$shipped" "$h7/cache/models.json"
before=$(cksum <"$h7/cache/models.json")
sync_bad() { # name file
  local rc
  run "$h7" "$r7" sync --force --manifest-file "$(native_path "$2")" >/dev/null 2>&1 && rc=0 || rc=$?
  check "sync rejects $1" 1 "$rc"
  check "sync rejection of $1 keeps the old cache" "$before" "$(cksum <"$h7/cache/models.json")"
}
sync_bad "wrong schema_version" "$work/bad-schema.json"
sync_bad ">256 KB payload" "$work/bad-big.json"
sync_bad "control characters" "$work/bad-ctl.json"
sync_bad "a partial override as a manifest" "$work/good-override.json"
mutate "$shipped" "$work/bad-manifest-url.json" 'd.updated_at = "2099-01-01"; d.manifest_url = "http://insecure.example.com/m.json";'
sync_bad "a manifest with an http manifest_url" "$work/bad-manifest-url.json"

# ---------------------------------------------------------------- 8. network isolation
h8="$work/home8"; r8="$work/repo8"; mkdir -p "$h8"; new_repo "$r8"
: >"$net_log"
run "$h8" "$r8" pick code --json >/dev/null
run "$h8" "$r8" pick review --exclude-authors gemini/4-carbon --capabilities-file "$caps_n" >/dev/null
run "$h8" "$r8" profiles >/dev/null
run "$h8" "$r8" models >/dev/null
run "$h8" "$r8" validate >/dev/null
check "pick/profiles/models/validate make zero network calls" "" "$(tr -d '\r' <"$net_log")"
run "$h8" "$r8" sync --url http://example.com/models.json >/dev/null 2>&1 && rc=0 || rc=$?
check "sync --url rejects http before any request" 1 "$rc"
check "rejected http URL never fetched" "" "$(tr -d '\r' <"$net_log")"
out=$(FETCH_FIXTURE="$man_n" run "$h8" "$r8" sync --url https://example.invalid/models.json --json)
check "sync --url fetches over HTTPS (stubbed)" updated "$(printf '%s' "$out" | jget status)"
check "tripwire saw the sync fetch" yes "$(yes_no grep -q 'fetch https://example.invalid/models.json' "$net_log")"
: >"$net_log"
run "$h8" "$r8" pick fast --json >/dev/null
check "pick after sync still makes zero network calls" "" "$(tr -d '\r' <"$net_log")"
rm -rf "$h8/cache"
p=$(FETCH_FIXTURE="$man_n" run "$h8" "$r8" pick fast --sync --json)
check "pick --sync fetches the manifest" yes "$(yes_no grep -q 'fetch https://raw.githubusercontent.com/devallibus/shiplog/' "$net_log")"
check "pick --sync uses the fresh cache" gemini-4-hydrogen "$(printf '%s' "$p" | jget pick.model)"
rm -rf "$h8/cache"
p=$(run "$h8" "$r8" pick code --sync --json)
check "pick --sync failure falls back to local layers" claude-sonnet-5-5 "$(printf '%s' "$p" | jget pick.model)"
check "pick --sync failure is a warning" yes "$(yes_no contains "$p" "sync failed")"

# Custom repo manifest_url cache is isolated from other repos, and https->http redirects fail before fetching http
h9="$work/home9"; r9a="$work/repo9a"; r9b="$work/repo9b"
mkdir -p "$h9"; new_repo "$r9a"; new_repo "$r9b"
printf '{ "schema_version": 1, "manifest_url": "https://team-a.example/models.json" }\n' >"$r9a/.shiplog/routing.json"
out=$(FETCH_FIXTURE="$man_n" run "$h9" "$r9a" sync --json)
check "custom repo manifest_url syncs into keyed cache" updated "$(printf '%s' "$out" | jget status)"
check "custom repo manifest_url applies to repo A" gemini-4-hydrogen "$(run "$h9" "$r9a" pick fast --json | jget pick.model)"
check "custom repo manifest_url does not poison repo B" claude-haiku-5-5 "$(run "$h9" "$r9b" pick fast --json | jget pick.model)"
: >"$net_log"
FETCH_REDIRECT="http://insecure.example/models.json" FETCH_FIXTURE="$man_n" run "$h9" "$r9b" sync --url https://example.invalid/start.json >/dev/null 2>&1 && rc=0 || rc=$?
check "https->http redirect rejected" 1 "$rc"
check "https->http redirect never fetches http target" no "$(yes_no grep -q 'http://insecure.example' "$net_log")"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
