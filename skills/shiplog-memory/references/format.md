# Shiplog memory format, federation, and validation

This file defines the exact Markdown schemas, provenance grammar, cross-repo federation rules, and lint checks enforced by `scripts/shiplog-memory.mjs`.

## `docs/memory/INDEX.md` (max 120 lines)

Start `INDEX.md` with a `shiplog` envelope (`kind: memory`, `version: 1`, `synced_at`), followed by three structured sections:

```markdown
<!-- shiplog:
kind: memory
summary: Project canon, path fences, and topic routing index.
version: 1
synced_at: 2026-12-01T22:00:00Z
linked_repos: org/engine
-->

# Project Memory

## Path Fences

| Path | Status | Provenance | Note |
|---|---|---|---|
| `tools/legacy_baker/old_uv.py` | RETIRED | #6 | Corrupts AO; replaced by flat-plane projection. |
| `assets/staging/checkpoints/**` | UNAPPROVED | #102 | Autonomous runs without human sign-off. |

## Canon

- [LOCKED] Paint fine surface detail onto flat planes rather than modeling micro-bevels (#6, docs/decisions/002-flat-plane.md).
- [SUPERSEDED] Legacy UV atlas baker -> GPU projection shaders (#6 -> org/engine#14).

## Topics

| Topic | File | Touches | Summary |
|---|---|---|---|
| art-pipeline | topics/art-pipeline.md | `tools/legacy_baker/**`, `assets/staging/**` | Projection rules, checkpoint sign-off, and engine boundary. |
```

- **`synced_at`:** Either `none` (freshly initialized) or a valid ISO-8601 timestamp stamped by `delta --stamp` from GitHub's max `updated_at`. Do not store a commit SHA; local doc drift is computed dynamically from unindexed `docs/{decisions,design,research}/*.md` and git history since the last commit touching `docs/memory/`.
- **`linked_repos` (optional):** Comma-separated list of `OWNER/REPO` slugs for 1-hop federation.
- **`## Path Fences`:** Valid statuses are `RETIRED`, `UNAPPROVED`, and `LOCKED`. Paths use POSIX slashes (Windows `\` in `--paths` queries is normalized automatically). Globs (`*`, `**`, `?`) match bidirectionally against `--paths` queries and are scanned against the workspace to flag `[RETIRED | STILL ON DISK — DO NOT USE]` and `[UNAPPROVED | ON DISK — UNVETTED]`.
- **`## Topics`:** `Topic` must be lowercase kebab-case (`^[a-z0-9][a-z0-9-]*$`). `File` must resolve to a `.md` file inside `docs/memory/topics/`. `Touches` lists comma-separated path globs so `brief --paths ...` auto-loads matching topics without needing `--topic`.

## `docs/memory/topics/<slug>.md` (max 150 lines)

```markdown
# Topic: Art Pipeline

## Canon

- [LOCKED] Keep local benchmark baseline before switching inference providers (#6#issuecomment-1001).
- [PROPOSED] Evaluate batched baking for background props (#110).

## Context

- Engine shader hooks (`MeshStyle`, `SceneStylize`) live in `org/engine#14`.
```

- Every `## Canon` bullet must begin with `- [STATUS] ` using `LOCKED`, `RETIRED`, `UNAPPROVED`, `SUPERSEDED`, or `PROPOSED`, and end with a trailing `(<provenance>)` citation (optional trailing period).
- `SUPERSEDED` bullets must include `->` naming the replacement.
- `--compact` omits `PROPOSED` bullets, `## Context` prose, and the `## Topics` directory, and defaults `--budget` to 80 lines (vs 200 normal). `## FENCES` is always printed first and is never truncated by `--budget`.

## Provenance grammar

Separate multiple provenance items with `,`, `·`, `;`, or `->`. Valid tokens:

- `#N` or `#N#issuecomment-ID`
- `OWNER/REPO#N` or `OWNER/REPO#N#issuecomment-ID`
- `https://github.com/OWNER/REPO/issues/N` or `.../pull/N` (optional `#issuecomment-ID`)
- `docs/<relative-path>` (must exist on disk; no `..`)
- `commit:<7-40 hex chars>`
- `local` — allowed **only** inside gitignored `.shiplog/local.md`, never in `docs/memory/`

## Machine-local overlay (`.shiplog/local.md`)

`.shiplog/local.md` is gitignored and holds private machine-local state without leaking local paths into git:

- **`## Sibling Repos` (`Repo | Path`):** Maps a declared `linked_repos` slug to a local sibling checkout so `brief --include-linked` reads `<sibling>/docs/memory/INDEX.md` offline with zero API calls.
- **`## Path Fences` & `## Local Notes`:** Merged into `brief` and tagged `[LOCAL]`. On exact fence-path ties, the more restrictive status wins (`RETIRED > UNAPPROVED > LOCKED`).
- **Security rule:** If `.shiplog/local.md` is ever tracked in git, `check` fails immediately and `brief` refuses its `Sibling Repos` table.

## Cross-repo federation (1-hop)

- `brief -R OWNER/REPO` fetches that repository's `docs/memory/INDEX.md` via `gh api repos/OWNER/REPO/contents/docs/memory/INDEX.md`.
- `brief --include-linked` resolves each slug in `linked_repos` from untracked `.shiplog/local.md` first, then GitHub Contents API (unless `--offline`). Missing remote files degrade to `(unavailable)` without crashing. Federation never recurses past 1 hop.

## `check` validation rules

- **Fatal errors (exit 1):** Missing `INDEX.md`; line budget exceeded (`>120` index, `>150` topic); missing/invalid envelope (`kind`, `version`, `synced_at`, `linked_repos`); invalid status; missing/invalid provenance or `local` provenance in `docs/memory/`; `SUPERSEDED` without `->`; broken `docs/` link; invalid topic slug, missing topic file, or orphan file in `docs/memory/topics/`; duplicate/conflicting fence path in the same file; git-tracked `.shiplog/local.md`.
- **Warnings (exit 0 by default, exit 1 under `--strict`):** `RETIRED` fence path still present on disk; `docs/decisions/*.md` file not cited anywhere in `docs/memory/`.
