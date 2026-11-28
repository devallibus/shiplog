# Records, envelopes, and shell-safe writes

This file defines every written format in **shiplog** and how to post multiline text safely on Windows, macOS, and Linux.

## Envelopes

Put one HTML comment at the top of every new issue body, PR body, or tracked comment:

```html
<!-- shiplog:
kind: source
summary: One sentence naming what this record contains.
-->
```

Write only `kind` and `summary`. The platform owns numbers, URLs, authors, dates, state, and labels. Task counts are computed from checkboxes (`- [ ]`, `- [x]`, `*`, `+`, `1.`), scoped to the `## Tasks` section when present, ignoring code fences and HTML comments. Never write `task_count`, `tasks_complete`, `readiness`, `updated_at`, `branch`, or review snapshots into new envelopes.

| Kind | Where | Purpose |
|---|---|---|
| `state` | Issue body | Editable current summary |
| `source` | Issue comment | Append-only verbatim discussion batch |
| `decision` | Issue comment | Agent decision, discovery, or key failed approach |
| `handoff` | Issue comment | Context transfer to another session or agent |
| `history` | PR body | Final account of the shipped change and proof |

Legacy records and older envelope kinds (`commit-note`, `verification`, `amendment`, `blocker`) stay readable as they are. Do not bulk-rewrite old records.

## Source entry (`kind: source`)

Collect uncaptured human messages in order with enough assistant replies to keep references clear. Put each message in a fenced block longer than any run of that fence character inside the text. Do not reflow or paraphrase human wording.

````markdown
<!-- shiplog:
kind: source
summary: User keeps rejected ideas in the log and omits one private reference.
-->

Source: session or thread link and message range.
Recorded by: assistant in current session.
Coverage: available messages only; name any gap.

### Message 1
Speaker: user
Original ID/time: include when available

```text
Verbatim user message here. [omitted at user's request]
```

### Message 2
Speaker: assistant

```text
Relevant assistant reply here.
```
````

- **Off-the-record and privacy:** Replace user-requested omissions with `[omitted at user's request]`. Before posting to a public repository, check for private repo names, secrets, or local paths and omit or redact them with a note.
- **Corrections:** Append a new `kind: source` entry with `Corrects: <comment URL>` outside the quote. Keep both entries intact and update the current summary link.
- **Deduplication:** Compare against the latest source entry before retrying an uncertain post; never post the same message range twice.

## Current summary (`kind: state`)

Keep this in the tracking issue body. Omit empty sections. Read the live body immediately before editing and preserve human-written notes or existing source sections.

```markdown
<!-- shiplog:
kind: state
summary: One sentence describing the current work.
-->

## Goal
Intended outcome and hard constraints.

## Current decisions
- Decision (accepted or proposed) — [source](#issuecomment-...) or `docs/decisions/...`.

## Tasks
- [ ] T1: Concrete action and completion check.

## Checks and limits
What ran, the result, and remaining gaps.

## Next action
Next concrete step, or the blocker and what clears it.

## Source
Links to source comments, cross-repo issues (`owner/repo#N`), and settled `docs/` files.
```

## Handoff (`kind: handoff`)

Post a handoff only when work actually transfers to another session, agent, or tool. Write it so the receiver can act without reading this chat.

```markdown
<!-- shiplog:
kind: handoff
summary: One sentence naming the transferred work.
-->

## Handoff
- **Goal:** outcome and how to verify it is done.
- **Limits:** owned files, forbidden changes, and when to stop and ask.
- **Done so far:** completed commits, PRs, and decisions with links.
- **Next action:** first concrete step.
- **Checks:** commands to run and evidence to return.
```

## PR body (`kind: history`)

Write for a reader who did not see the chat. Link the discussion instead of copying its timeline or commit log. Use `Closes #N` only for full delivery; use `Addresses #N (completes T1, T2)` for partial delivery.

```markdown
<!-- shiplog:
kind: history
summary: One sentence describing the resulting change.
-->

## Change
Problem, resulting behavior, and link to the tracking issue or `docs/decisions/` file.

## Visual or outcome proof
Screenshots, MP4 attachment URLs, rendered tables, or before/after output when user-facing (omit if purely internal). Never commit PR media to git.

## Verification
Checks run, results, and unverified gaps.

Closes #N
```

## Shell-safe writing (Windows, macOS, Linux)

- **Never put temp files in the repository root** and never commit them. Use the OS temp directory and delete each file immediately after posting.
- Always pass multiline issue, comment, PR, and commit text via `--body-file FILE` or `git commit -F FILE` — never inline quotes or shell heredocs.
- In PowerShell, use a single-quoted `@'...'@` here-string (keeps backticks and `$vars` literal) and `[IO.File]::WriteAllText` (UTF-8 without BOM):

```powershell
$tmp = Join-Path ([IO.Path]::GetTempPath()) "shiplog-$([guid]::NewGuid().ToString('N')).md"
$body = @'
<!-- shiplog:
kind: source
summary: Example literal body.
-->
Body with `code` and $variables kept literal.
'@
[IO.File]::WriteAllText($tmp, $body)
gh issue comment N --body-file $tmp
Remove-Item $tmp
```

Prefer native MCP issue/PR tools when available in the host runtime — they bypass shell quoting completely.
