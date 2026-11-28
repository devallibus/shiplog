---
name: shiplog-trace
description: Aerospace-style immutable Screen, Action, and Rule codes (AREA-Sxx, AREA-Axx, AREA-Rxx) wired into wireframes, live UI overlays, code, and tests so founders can steer and verify LLMs visually without reading raw code.
---

# Shiplog trace

Opt-in companion skill to **shiplog** for visual, code-free steering of LLM development. Inspired by aerospace functional addressing (ATA Spec 100) and machine-checked traceability (DO-178C), stripped of manual paperwork.

## Domain fit (when to use vs skip)

- **Use for:** Web apps, funnels, SaaS products, dashboards, APIs with user flows, and regulated workflows where missing wiring or silent drift is costly.
- **Skip for:** Pure 3D engines, shaders, physics sims, or research repos with no screen/action surface (use before/after visual media or citation IDs instead).

## Three immutable code types

Keep one machine-readable registry (`actions.json` at the repo root or `docs/actions/actions.json`):

| Prefix | Meaning | Granularity rule |
|---|---|---|
| `AREA-Sxx` | **Screen** (a place or route, e.g., `CALC-S01`) | One per distinct user screen, panel, or widget view. |
| `AREA-Axx` | **Action** (one observable outcome, e.g., `SUB-A09`) | One per user or background outcome — **never** per CSS state, label, or helper. Target 15–60 actions per MVP. |
| `AREA-Rxx` | **Rule** (a hard invariant, e.g., `NET-R01`) | Only non-negotiable legal, financial, or infra invariants. |

**Immutability rule:** Once published, never renumber or delete an ID. Mark obsolete codes `"status": "retired"` (tombstone) so old shiplog issues, commits, and screenshots never point to the wrong behavior.

## Trace-by-wiring (never comments alone)

Static comments (`// CALC-A05`) rot. Make every code **runtime-active and compiler-checked**:

1. **Generate typed constants & overlay** from `actions.json`:
   ```bash
   node scripts/shiplog-trace.mjs gen --file actions.json
   ```
   This validates the registry and writes typed `SCREENS` / `ACTIONS` / `RULES` constants, a human-readable Markdown catalogue, and `trace-overlay.js`.
2. **Wire UI & wireframes:** Put `data-screen="CALC-S01"` and `data-action="CALC-A05"` on interactive controls. Include `trace-overlay.js` in wireframes (pre-build) and dev/staging builds (post-build). Toggling `?codes=1` or `Alt+Shift+C` overlays every badge on screen and lets the owner click any badge to copy a surgical LLM prompt (`On [SUB-S04], change [SUB-A09]: ...`).
3. **Wire backend & tests:** Reference `ACTIONS.CALC_A05` (or `@action CALC-A05` in non-JS languages) in route handlers, audit logs, and E2E/Playwright selectors (`[data-action="CALC-A05"]`). Removing a code breaks compilation instead of rotting silently.
4. **Retire static wireframes once live UI runs:** Do not maintain static HTML wireframes after the real screen ships; inspect the live dev app with `?codes=1` instead.

## Automated verification & CI gates

Resolve `scripts/shiplog-trace.mjs` relative to this skill directory:

```bash
node scripts/shiplog-trace.mjs init                           # create starter actions.json
node scripts/shiplog-trace.mjs gen [--file actions.json]      # validate + emit TS, MD, overlay
node scripts/shiplog-trace.mjs check [--stage step-1] [--format table|md|json|html] [--out FILE] [--strict]
node scripts/shiplog-trace.mjs diff [--base REF]              # block deleted/renumbered IDs in CI (auto-detects default branch)
```

`check` scans wireframes, UI, code, and tests (excluding generated files) and automatically flags:
- **`WIREFRAME_ONLY`:** Wireframe renders the control, live UI and backend code are not built yet.
- **`POTEMKIN_STUB`:** Live UI renders the control, but backend/code wiring is missing.
- **`UNVERIFIED`:** UI and code exist, but no test references the code.
- **Orphan / retired leaks:** Code references an unregistered or retired ID (exits non-zero).

In **shiplog** issues and PRs, tag tasks with codes (`- [ ] T1 [CALC-A05]: ...`), paste `shiplog-trace.mjs check --format md` into `## Verification`, and attach `?codes=1` screenshots for visual sign-off.
