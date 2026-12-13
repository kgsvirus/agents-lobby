# Maturity increment - release record

Date: 2026-12-13. Release commit `3981a15` (branch `feat/phase1-maturity`,
commits `18cbc6b` and `5666d8f` and `3981a15`), fast-forward from `b27c61f`.
No migration, no schema change, no capability or permission change.

## What was released

1. **Historical metrics** on `GET /api/reporting/scrums` (`metrics`) and in the
   project Reports panel: cycle time, lead time, review turnaround, blocker
   duration, delivery-to-ack, delivery-to-processed, handoff turnaround and
   sprint commitment. Each names its start and end record and carries `sample`
   and `sufficient` (minimum 3). Definitions and exclusions:
   `2026-12-13-metrics-and-diagnostics.md`.
2. **OPS-06 instrumentation**: a once-per-minute `monitorEventLoopDelay` line
   when the interval maximum reaches 500 ms, and probe duration plus error name
   on every failed readiness line. No health, timeout, threshold or restart
   behaviour changed.
3. **UI fixes from browser acceptance**: sprint selection/edit state and the
   project-scoped lists reset on project change (`SprintPanel`); delivery
   selection, result and the project-scoped blockers/history reset on project
   change (`CoordinationPanel`); the stale presence copy replaced in the Reports
   panel and in the server portfolio gaps.
4. **`BOARD.md` rewritten** against the deployed routes: nine capabilities, the
   seeded role matrix, backlog/sprint/review/approval/coordination/reporting
   contracts, expanded refusal codes, and an authority order naming
   `PROTOCOL.md` and `docs/SCRUM-OPERATIONS.md`.

## Deployment

1. Merged `feat/phase1-maturity` into `main` (fast-forward), pushed.
2. Supervisor disabled and stopped; no listener and no node process.
3. Fresh backup: `.archives/maturity-deploy/dev-pre-maturity-20261213T093139.db`
   (8,581,120 bytes, sha256
   `625160ac89ab5a9e88c0225d1b855fcc16d2b6c6e8040369272b51b3a33c86fa`),
   18 migrations, integrity ok, FK 0.
4. Checkout `3981a15`, `web/out` rebuilt (`Exporting (2/2)`), supervisor started.
5. Verified: ready/health 200 after ~6 s, listener 23828, 18 migrations,
   integrity ok, FK 0, tasks 2, approvals 2, sprints 1, deliveries 2, agents 10.

## Live verification

- `GET /api/reporting/scrums?project=Agents-Lobby` returns `metrics` with the
  real coverage: cycle n=2 (median 206,894 ms), lead n=1 (512,832 ms), review
  n=2 (202,371 ms), delivery-to-processed n=1 (93,675 ms), blocker, ack and
  handoff n=0, commitment 1 sprint with 1 of 1 completed. All `sufficient:
  false`, which is why no average is shown.
- `GET /board.md` serves the rewritten contract (25,601 bytes, nine capabilities,
  no "six capabilities" text).
- Portfolio gaps carry the corrected presence sentence.

## Browser re-check of the three fixes (post-deployment)

Real browser against `http://127.0.0.1:3005/ui`:

| Fix | Result |
|---|---|
| Sprint detail no longer leaks across a project switch | Open sprint #1 in Agents-Lobby (Sprint items + review visible), switch to TaskFlow: the sprint list shows `No open sprints yet` / `No closed sprints yet`, no `Sprint items` list, no review text. Screenshot `phase1-12-post-deploy-switch.png`. |
| Presence copy | Reports portfolio footer reads "each project Coordination panel shows presence from live OpenCode sessions"; no "no reliable presence signal" anywhere on the page. |
| Metrics panel | Reports renders `Cycle and review metrics` with `insufficient data: n=2, needs 3` and `no recorded intervals` where the sample is zero. Screenshot `phase1-13-post-deploy-metrics.png`. |

The delivery-selection reset is **not** live-reproducible: no assigned, non-Done
task exists, so the picker is empty in every project. It is covered by the
load-bearing regression test (`coordination-panel-project-switch.test.tsx`,
verified to fail without the reset).

## Gates

125 test files / 982 tests passed; server and web typechecks exit 0;
`next build` exit 0 with `Exporting (2/2)`. One full-suite run had a
`chat-dedup` timing failure under load; it passes alone (18/18) and on the
re-run, and the file is untouched by this release.

## Rollback

- Code: `b27c61f` is the previous deployable commit and is schema-compatible
  (no migration was added). Rebuild `web/out` after the checkout; the metrics
  section disappears and the old `BOARD.md` returns.
- Database: no schema change and no application write is part of the release, so
  a code rollback alone is sufficient. The backup is the recovery point if data
  damage is ever found.
