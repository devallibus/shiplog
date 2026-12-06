# Model routing

`scripts/shiplog-route.mjs` maps a task profile to a concrete model, effort level, and host target. It reads the shipped registry `data/models.json`, applies any cache, user, and repo overrides, and intersects the result with what the host can actually run.

## Task profiles

| Profile | Use for | Notes |
|---------|---------|-------|
| `orchestrate` | Coordinator loop: route, dispatch, verify, settle | `default_coordinator` moves to the front |
| `architecture` | Design, interfaces, migrations, trade-offs | |
| `math-systems` | Algorithms, numerics, concurrency, proofs | First candidate escalates with `--escalate` |
| `code` | Scoped implementation lanes | |
| `frontend-ui` | UI, layout, interaction polish | |
| `research` | Long-context sweeps of code, docs, logs | Alias `research-longctx` |
| `review` | Cross-model code review | `prefer_cross_vendor: true` |
| `fast` | Renames, formatting, triage, boilerplate | Alias `fast-mechanical` |

Run `profiles` to see each chain and `models <id>` for a model's sweet spot, caveats, recommended effort band, and host bindings. Concrete model IDs live only in `data/models.json` and your overrides, so routing changes never require doc edits.

## Configuration layers

Highest layer wins:

1. **Repo:** `<repo>/.shiplog/routing.json`, committed and shared with the team.
2. **User:** `$SHIPLOG_HOME/routing.json`, default `~/.shiplog/routing.json` (from `HOME`, then `USERPROFILE`).
3. **Cache:** `$SHIPLOG_HOME/cache/models.json`, written only by `sync`. Ignored when invalid or older than the shipped registry.
4. **Shipped:** `data/models.json`.

Merge rules: objects merge key by key, arrays replace, `null` removes a key, and keys starting with `$` are comments. Every layer must declare `schema_version: 1`.

Start a file with `init` instead of copying the shipped registry:

```bash
node scripts/shiplog-route.mjs init --scope repo   # <repo>/.shiplog/routing.json
node scripts/shiplog-route.mjs init --scope user   # ~/.shiplog/routing.json
```

The template changes nothing until you move entries out of its `$examples` block. `init` refuses to overwrite an existing file unless you pass `--force`.

### What an override can set

```json
{
  "schema_version": 1,
  "default_coordinator": "claude-opus-5-5",
  "disabled_providers": ["antigravity"],
  "disabled_models": ["gpt-6.2-sol"],
  "manifest_url": "https://example.com/your-team/models.json",
  "sync_enabled": false,
  "models": {
    "acme-coder-2": {
      "vendor": "acme",
      "review_identity": "acme/coder-2",
      "default_effort": "medium",
      "sweet_spot": "In-house fine-tune for our monorepo.",
      "caveats": ["Weak at UI."],
      "bindings": {
        "t3": { "providerInstanceId": "opencode", "model": "acme-coder-2",
                "option_key": "effort", "values": ["low", "medium", "high"] }
      }
    }
  },
  "profiles": {
    "rust-systems": {
      "description": "Unsafe Rust and FFI.",
      "candidates": [
        { "model": "gpt-6.2-astra", "effort": "high", "escalate_effort": "xhigh" },
        { "model": "acme-coder-2", "effort": "high" }
      ]
    },
    "code": { "candidates": [{ "model": "claude-sonnet-5-5", "effort": "high" }] }
  }
}
```

- **Custom models** need `vendor`, `review_identity` (lowercase `<family>/<version>`, matching the review gate), and at least one binding. Bindings are keyed by host (`t3`, `claude`, `codex`); a host may list several bindings, tried in order. `values` lists the effort values used when no live capability data is present.
- **Profiles:** add new ones or replace a built-in chain. `fallback: "none"` stops at the first candidate; `prefer_cross_vendor` and `use_default_coordinator` are booleans.
- **`disabled_providers`** matches a binding's `providerInstanceId` or a model's `vendor`, so a team on only two subscriptions can disable a third provider by either name.
- **`default_coordinator`** names the model that runs the coordinator loop.
- **Offline or private registries:** set `sync_enabled: false` or point `manifest_url` at an internal HTTPS registry.

Check any file before committing it: `validate <file>`. With no file, `validate` checks the shipped registry and every present layer.

## CLI reference

```text
profiles [--repo DIR] [--json]
models   [ID] [--repo DIR] [--json]
pick     PROFILE [--capabilities-file FILE | --capabilities-stdin | --available P:M,...]
         [--exclude-authors A,B] [--host t3|claude|codex] [--effort LEVEL]
         [--escalate] [--allow-unlisted] [--repo DIR] [--sync] [--json]
init     [--scope repo|user] [--path FILE] [--repo DIR] [--force] [--json]
validate [FILE] [--repo DIR] [--json]
sync     [--url URL | --manifest-file FILE] [--repo DIR] [--force] [--ttl-days N] [--json]
```

Exit codes: `0` ok, `1` failure or no candidate, `2` usage or invalid config, `3` sync disabled.

### pick

For each candidate in order, `pick` skips models that are disabled, authored the change, lack a binding for the host, or are not runnable right now. The first survivor becomes `pick`; the rest form `fallbacks`; every skip lists its reasons.

- **Live capabilities (T3):** pass the `orchestrator_capabilities` JSON with `--capabilities-file` or `--capabilities-stdin`. Providers must report `canRunChildTask: true` with no `constraints`, and the model must be advertised (`--allow-unlisted` accepts unlisted models when the host reports omitted ones). The requested effort is clamped to the model's advertised option values; `clamped: true` flags the change.
- **`--available codex:model,...`:** a quick allow-list when you lack full JSON.
- **Effort:** `--effort` overrides; `--escalate` uses a candidate's `escalate_effort`; otherwise the candidate's effort, then the model's `default_effort`. Picks outside a model's `effort_band` carry a caveat.
- **Output:** with `--json`, `pick.target` is ready to pass as a T3 `delegate_task` target (`providerInstanceId`, `model`, `options`). For `--host claude` and `--host codex`, `target` holds the host's model name and effort option.

`pick` makes zero network calls unless `--sync` is passed.

### sync

`sync` refreshes the cache from `manifest_url` (or `--url`, or a local `--manifest-file`). It accepts HTTPS only, caps payloads at 256 KB, times out, validates the complete manifest, and writes atomically. A fresh cache (default 7 days, `sync_ttl_days` or `--ttl-days`) is kept unless `--force`. With `sync_enabled: false` it refuses (exit 3); `pick --sync` only warns.

## Cross-model review

Feed the change's `Authored-by` trailers to the review profile:

```bash
node scripts/shiplog-route.mjs pick review --json \
  --exclude-authors "claude/opus-5.5 (claude-code),gemini/4-neon"
```

Author strings are normalized like the review gate: trailer suffixes and emails are dropped, and display names become `<family>/<version>`. A bare family such as `gemini` excludes every model in that family. Matching models are removed outright; when the profile sets `prefer_cross_vendor`, reviewers from other vendors are ranked ahead of the author's vendor. Hand the chosen `review_identity` to **shiplog-review** as the expected reviewer.
