# Phase 2-5 release closure record

Date: 2026-12-12 (cutovers at 23:29 and 23:40 +08)

## Final state

| Item | Value |
|---|---|
| Canonical commit | `673bfe1a8b59bd3b698a4e064f32e1fc085b8e40` (detached; branch tip `fe1d540` is docs-only) |
| Tree | `6e39ca2977195902d83e9bca5483b4ffebe9699e` |
| Database | 17 migrations, `integrity_check = ok`, `foreign_key_check` empty |
| Runtime | one server, one listener on 127.0.0.1:3005, `/api/ready` and `/api/health` 200 |
| Supervisor task | Running with the accepted durability settings |
| `origin/main` | `cc73c43` (not merged) |

## OPS-05 deployment (first)

- Deployed commit `974aeb37336058f7eeb6cf0450126503018ca3d6` (tree `6db73bf4901187688390ec796c4ec1aab2f11a5c`).
- Cutover backup: `.archives/ops05-deploy/dev-pre-ops05-20261212T232934.db`,
  7,999,488 bytes, sha256 `92d83f7376cbd974a9ad8f85ee2b1362b3040bc2c05cbff3f42d5b9b9cfc1626`;
  verified 17 migrations, integrity ok, FK empty.
- Database unchanged: 17 migrations before and after.
- Supervisor evidence: one clean restart at 15:32:15Z under sustained build load -
  two readiness failures 10 s apart, SIGTERM, **no SIGKILL**, replacement pid 24284
  stable. That is the intended behaviour: O1 gone, genuine failure detection intact.
- Rollback target: `cc73c43` - which deliberately restores the stale-timer and
  startup-probe defects. No database restore needed (identical schema).

## Reporting deployment (second)

Integration ancestry: `cc73c43` -> `0321b11` (OPS-05 code) -> `974aeb3` (OPS-05 docs)
-> `d238ea9` (reporting code) -> `673bfe1` (reporting docs). Cherry-picked from the
published branches; the originals are unchanged (`fix/ops-05-supervisor` = `974aeb3`,
`feat/phases-2-5` = `152cce2`).

- Independent QA on the integrated commit: **ACCEPT** (both releases coexist; 8
  reporting files bit-identical to the accepted candidate; OPS-05 files identical
  to its release; 922/922 tests; no schema change).
- Cutover backup: `.archives/reporting-deploy/dev-pre-reporting-20261212T233956.db`,
  8,003,584 bytes, sha256 `88dfc4a40524d2eadc4fb2086bb52ca84999e98a8f82bcd2a96f87bee896f1f8`;
  verified 17 migrations, integrity ok, FK empty.
- `web/out` rebuilt at the release; the served bundle contains Operations, Portfolio,
  the no-tasks empty state and `reporting/portfolio`.
- Live verification: operations fields present (`tasks.total/by_status/unassigned`,
  `blocked`, `review_queue`, `stale`, `stale_after_days = 7`); portfolio shows all
  three projects to human/boss and only Agents-Lobby to the Mani agent; planning,
  backlog, sprint and task endpoints 200; `/ui` 200; no task/backlog/sprint data
  changed by the reads.
- Rollback target: `974aeb3`. Rebuild `web/out` after checkout; no database restore
  (identical schema).

## Post-deployment closure (2026-12-13)

- Deployment status in the OPS-05 record and the issue register corrected: the
  fix is deployed, first as `974aeb3` and then carried unchanged in `673bfe1`.
- Canonical checkout stays at `673bfe1` deliberately. The branch tip `fe1d540`
  is documentation-only, and moving the checkout would trigger a background
  rebuild for no operational value; the difference is recorded here instead.
- Operational observation baseline: `2026-12-13-operational-observation.md`.

## Notes and limitations

- The deployed supervisor restarted once during the first cutover window because a
  readiness read exceeded 5 s twice under heavy local build load. Expected by the
  documented boundary (probe timeout equals the SQLite busy timeout); the O1
  SIGKILL is fixed and detection works.
- The ghost-agent empty-portfolio case is covered by the automated test only (the
  live registry has no such agent).
- The OPS-05 register row said "not deployed" while that was accurate; it was
  corrected on 2026-12-13 to record the deployment.

## Governance

OD-1..OD-4 remain unresolved owner decisions; Universal Coordination Rules remain
draft; Phase 5 remains PARTIAL; human browser acceptance of Phase 1 remains pending
and is not claimed.
