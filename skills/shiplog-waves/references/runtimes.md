# Runtime playbooks

How to run the coordinator loop on each host. Routing is the same everywhere (see [routing.md](routing.md)); only discovery, dispatch, and cleanup differ.

## T3 Code

T3 runs child threads on any enabled provider (Claude, Codex, Antigravity, OpenCode, and others) and reports what is runnable right now.

1. **Discover:** call `orchestrator_capabilities` once per coordinator thread, before the first dispatch. Save its JSON to a file in your scratch directory.
2. **Route each lane:**

   ```bash
   node scripts/shiplog-route.mjs pick code --capabilities-file caps.json --json
   ```

   Only providers with `canRunChildTask: true` and empty `constraints` survive, and effort is clamped to the advertised `thought_level`, `reasoningEffort`, or `effort` values.
3. **Dispatch:** call `delegate_task` with the brief as `task`, the `pick.target` object as `target`, and:
   - `isolation: "worktree"` for Mode A writers and Mode B owners (one checkout, branch, or PR per child);
   - `isolation: "shared"` only for read-only research or review lanes;
   - `role` set to `implementation`, `research`, `review`, or `test`.

   ```json
   {
     "title": "Wave 1 / Lane C: router CLI",
     "role": "implementation",
     "isolation": "worktree",
     "target": { "providerInstanceId": "claudeAgent", "model": "claude-sonnet-5-5",
                 "options": { "effort": "medium" } },
     "task": "<self-contained wave brief>"
   }
   ```
4. **Retry on failure:** if the child cannot start or the provider errors, dispatch the next entry from `fallbacks`. Do not switch providers the user did not enable.
5. **Wait without polling:** follow each delegate's notification; do not loop on status calls or sleep.
6. **Link work:** Mode B owners call `link_issue` for the issue they own and `link_pull_request` for each PR they open. In Mode A the coordinator links the integrated PR.
7. **Review:** route review with `pick review --exclude-authors <Authored-by values>` and dispatch it with `isolation: "shared"` against the lane's branch.
8. **Settle:** after verifying and integrating a lane, call `t3_thread_organize` with `action: "settle"` for its thread (and for the coordinator thread once the wave closes). Cancel delegates you no longer need instead of interrupting them.
9. **Worktrees:** T3 prepares and removes its own worktrees. If the project defines worktree setup or teardown scripts (dependency install, env files), keep them idempotent so every child checkout builds; never create child checkouts by hand in the shell.

## Claude App and Claude Code

Claude hosts run parent and child threads within one vendor, so route with `--host claude`. Profiles fall through to Claude models automatically:

```bash
node scripts/shiplog-route.mjs pick frontend-ui --host claude --json
# target: { "model": "opus", "options": { "effort": "high" } }
```

- **Claude App projects:** keep the coordinator as the project's parent conversation and open one child conversation per lane, pasting the full brief. Children cannot see the parent; the brief is their only context.
- **Claude Code:** dispatch lanes as subagents, passing the target's `model` and, when the user or repo instructions allow it, the effort. Use worktree isolation for writers (`isolation: "worktree"` on the subagent call, or the host's worktree command); run read-only research inline or in a shared checkout.
- **Cross-vendor review:** when other vendors are unavailable, `pick review --host claude --exclude-authors ...` still excludes the authoring model. If every remaining candidate shares the author's family, report that review is same-family instead of claiming cross-model sign-off.
- **Cleanup:** remove worktrees you created (`git worktree remove PATH`, then `git branch -d BRANCH` after merge) together with their build output.

## Codex

Use `--host codex` to get the Codex model name and its reasoning effort setting:

```bash
node scripts/shiplog-route.mjs pick math-systems --host codex --escalate --json
# target: { "model": "gpt-6.2-astra", "options": { "model_reasoning_effort": "xhigh" } }
```

Run each lane as its own Codex session or subagent in a separate worktree, with the brief as the first message. Profiles with no Codex binding (for example the default orchestrate chain) return exit 1 with skip reasons; coordinate from another host or add a binding in your override.

## Antigravity

Antigravity is a T3 provider (`providerInstanceId: "antigravity"`, effort key `thought_level`) and can also host Claude models. When coordinating directly inside Antigravity, route with the default `t3` host and use `pick.target.model` and `pick.target.options.thought_level` for each agent you start. Note that some models offer only `low|medium|high`; `pick` clamps higher requests and flags them.

## Structured worker reports

Every lane, on every host, ends with the same report so the coordinator can verify it:

```text
Mode: A (scoped lane) | B (issue owner)
Branch / commit: <branch> <sha>
Changed files: <git diff --stat>
Checks: <exact commands> -> <pass/fail with key output>
Proof: <screenshots, clips, tables> (user-visible changes)
Gaps: <what was not verified>
Follow-ups: <candidate issues, not filed by the worker in Mode A>
Authored-by: <family>/<version> (<tool>)
```

Mode B adds the PR URL and its check and review state. The coordinator compares every claim against the real diff and check output before integrating.
