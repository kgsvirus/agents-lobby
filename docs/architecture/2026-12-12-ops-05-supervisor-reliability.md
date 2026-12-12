# OPS-05 - supervisor readiness and force-kill reliability

Date: 2026-12-12

Status: **deployed 2026-12-12 at `974aeb3`, then superseded by the integrated `673bfe1` (same supervisor code); independently accepted (ACCEPT WITH NON-BLOCKING FINDINGS).**

## Incident evidence (canonical `.data/supervisor.log`, read-only)

Seventeen occurrences in the retained log of a child being SIGKILLed 2.9-4.1 s
after a SIGTERM, landing on a replacement started 1-2 s after the exit: two on
2026-12-09 (22:42:46, 23:02:17), eleven on 12-10, one on 12-11 (15:03:55), and
three on 12-12 (13:27:06, 14:08:58, 14:33:29). A legitimate force-kill cannot
be younger than the 5 s grace, so every one of these is the stale timer. The
five most recent:

| SIGTERM | replacement started | SIGKILL | killee age |
|---|---|---|---|
| 12-10 21:29:18.146 | 21:29:19.166 (24176) | 21:29:23.263 | 4.1 s |
| 12-11 15:03:50.368 | 15:03:51.519 (20588) | 15:03:55.335 | 3.8 s |
| 12-12 13:27:01.227 | 13:27:02.346 (23584) | 13:27:06.480 | 4.1 s |
| 12-12 14:08:53.461 | 14:08:54.593 (32680) | 14:08:58.185 | 3.6 s |
| 12-12 14:33:24.699 | 14:33:25.812 (7876) | 14:33:29.530 | 3.7 s |

The earlier 12-10 entries predate the Phase 1 work; the supervisor was unfixed
the whole time, so they are the same defect, not a different one.

Startup failures logged 0.8 s / 3.5 s / 7.5 s after a child start, before it could
bind. Boot times from 30 pairs: median 3.2 s, p90 11.9 s, max 12.8 s.

## Root causes

1. **Stale force-kill timer (O1).** `stopChild()` armed a SIGKILL timer whose
   callback dereferenced the module-level mutable `child`. After a stop, the
   child exits, the restart spawns a replacement inside the 5 s grace, and the
   old timer then killed the replacement. The stale timer fired independently of
   the failure counter, which is why the log shows SIGKILLs with only `1/2`
   probes failed.
2. **Probes from birth.** `tick()` probed a child immediately; two probes 10 s
   apart could both land inside a slow `tsx` boot under load, so the 2/2 rule
   killed a healthy child.
3. **Failure counter leaked across children.** `failures` was not reset in
   `start()`, so a fresh child could be killed on its own first failure (the
   13:27:16 `2/2` for pid 23152 had exactly one own failed probe).

## Fix (4 files, plus README and a test fixture)

- `policy.ts`: `STARTUP_GRACE_MS = 20_000`, `inStartupGrace(uptimeMs)`,
  `isSameChild(live, armed)`.
- `main.ts`:
  - `failures = 0` on every child start;
  - the force timer is stored, cleared on child exit and before re-arming;
  - the callback kills only `isSameChild(child, current)` and only while that
    child has no exit/signal code;
  - `tick()` returns early during the startup grace.
- Unchanged: `PROBE_TIMEOUT_MS` 5000, `READINESS_FAILURE_LIMIT` 2, backoff,
  give-up, `KILL_GRACE_MS` 5 s, single-instance lock.
- `README.md` supervision paragraph now states the grace, the timeout, the
  35-45 s worst-case detection and the identity rule.
- Two latent couplings documented as `shortcut:` comments: `PROBE_MS` must
  exceed `PROBE_TIMEOUT_MS`; `KILL_GRACE_MS` must stay below `PROBE_MS`.

## Regression tests

- Policy: grace boundaries (0, 19_999, 20_000, 50_000) and identity
  (`isSameChild` same/different/null/undefined).
- End-to-end (`server/test/fixtures/slow-readiness.cjs` delays the supervisor's
  probe after 15 s): the supervisor reaches a natural `2/2`, the replacement
  spawns inside the grace, and the test asserts only two children ever start and
  the replacement is alive after 7 s.
- **Discrimination proven**: with BOTH protections reverted to the original
  shape the test fails (`expected [31028, 9792, 31948] to deeply equal [31028,
  9792]`); with the fix it passes. Restored hash verified. Scope: this is a
  behavioural test of the outcome (two children, replacement alive), not of the
  guard expression itself; the identity decision is pinned by its unit test.
  Removing only one of the two protections still passes, by design of the two
  layers.

## Runtime experiments (isolated ports, temp databases)

| Scenario | Result |
|---|---|
| Normal startup, 20 s | 1 child, 0 failures, 18 ready hits |
| 3 s readiness delay (< 5 s timeout), 40 s | 1 child, **0 failures** |
| 6 s delay (> timeout), 55 s | `2/2` at 36.1 s -> SIGTERM -> replacement 37.2 s -> **no SIGKILL**; independent QA re-ran the same shape on port 3233 and confirmed the old timer's fire time (41.1 s) passed with the replacement alive |
| Deterministic old-vs-new shape simulation | old: `new:SIGKILL`; new: nothing |

## Limitations and remaining risks

1. Detection for a child that hangs right after spawn moved from 15-25 s to
   35-45 s. Deliberate: it is the cost of not killing healthy children.
2. A host slow enough to boot >30 s could still be killed mid-boot; current max
   observed is 12.8 s. The grace is fixed, not derived from boot history.
3. The force-kill branch (same child still alive after 5 s -> SIGKILL) has no
   dedicated test; the guard's identity decision is unit-tested and the e2e
   covers the stale-timer path.
4. Latent couplings noted above are comments, not enforced invariants.

## Disposition

Fixed in an isolated worktree, committed as `0321b11` (code) and `974aeb3`
(docs) on `fix/ops-05-supervisor`, independently accepted, deployed 2026-12-12,
and carried unchanged into the integrated reporting release `673bfe1`, which is
what canonical now runs. Rollback to `cc73c43` restores the defects above.
