# P0.3 Test Evidence

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.3 ONLY. NOT P0.4 AUTHORIZATION.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document records the P0.3 commands, timestamps and actual results. It does not claim a test that did not
run. The implementation record is `2026-12-10-p0-3-implementation-record.md`; correlation/reconciliation
evidence is in the companion documents.

## 1. Environment

- Worktree: `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2`
- Branch: `feat/p0-1-coordination-foundation-v2`
- Base commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`
- Node: v24.19.0
- Databases: temporary lobby DB and temporary OpenCode `session_message` DB per test; the populated-copy
  migration test uses `LOBBY_CANONICAL_DB` read-only and copies first.

## 2. Final gate commands

| Gate | Command | Result | Timestamp |
|---|---|---|---|
| Server TypeScript | `npm run build -w server` | exit 0 | 2026-12-09T18:50Z (log `server-build.log`) |
| Web TypeScript | `npx tsc --noEmit -p web/tsconfig.json` | exit 0 | 2026-12-09T18:50Z (log `web-tsc.log`) |
| Web build | `npm run build -w web` | exit 0; Exporting 2/2 | 2026-12-09T18:50Z (log `web-build.log`) |
| Full suite | `npm test` | 85 files / 676 tests passed | 2026-12-09T18:50:07Z (log `full-suite.log`) |
| Stability | `npm test` twice more | 85 files / 676 tests each | 2026-12-09T18:51Z (logs `stability-1/2.log`) |
| Migration parity | `LOBBY_CANONICAL_DB=<live> npx vitest run server/test/migration-0010.test.ts` | 2/2 passed | 2026-12-09T18:51Z (log `migration-0010.log`) |

Baseline before P0.3: 85 files / 655 tests at P0.2 acceptance. P0.3 adds 21 tests: 5 correlation-domain and
16 correlation/reconciliation. 655 + 21 = 676.

## 3. P0.3 test files

| Test file | Tests | Result | Coverage |
|---|---|---|---|
| `server/test/coordination-correlation-domain.test.ts` | 5 | PASS | key, decision, confidence, correlatable states, reconstruction |
| `server/test/coordination-correlation.test.ts` | 16 | PASS | exact inbox, ambiguous, unmatched, duplicate observation, expired, session row, multiple rows, reconstruction, partial/concurrent/repeated, duplicate registry, backlog, pending FIFO, stale generation, terminal states, unresolvable labels |
| P0.1/P0.2 suite | 655 | PASS | regression |

## 4. Mapping to the approved 67-test gate (P0.3 subset)

| Approved test | P0.3 status | Evidence |
|---|---|---|
| T06 crash after message before delivery | PASS (P0.3 layer) | Missing-row reconstruction |
| T09 crash during correlation | PASS (P0.3 layer) | Exact correlation, no false failure; synthetic event |
| T10 crash during reconciliation | PASS (P0.3 layer) | Repeated/concurrent reconciliation idempotent |
| T16 live event-body capture | BLOCKED | P0.0 gate still closed; no live body captured |
| T25 exact inbox resolution | PASS (P0.3 layer) | Exact event -> inbox observed |
| T28 ambiguous correlation | PASS | Multiple candidates -> ambiguous, nothing advanced |
| T31 stale generation | PASS | Stale markInbox returns null |
| T34 automatic late exact inbox | PASS (P0.3 layer) | Exact event correlation; no HTTP/worker |
| T37 ambiguity remains | PASS | Ambiguous rows stay unresolved |
| T27 outcome_unknown no evidence | NOT RUN | P0.3 must not resolve unknown; P0.1/P0.4 |
| T56 aging | P0.1 layer | Not changed |
| T57 stale attempt | P0.1 layer | Not changed |
| T60 wire contract | P0.1 layer | Not changed |
| Other T IDs | NOT RUN | P0.2/P0.4-P0.6 or not applicable |

No live probe, no prompt, no retry and no HTTP resolve/requeue is claimed.

## 5. Failures and fixes

- `config.test.ts` initially failed because the new `opencodeDbPath` field was not in its exact expected
  object. The expected value was added; no production defect.
- No P0.3 test failed after implementation. The P0.1 seed/CHECK fixes and P0.2 pending/duplicate fixes remain
  green.

## 6. Evidence logs

Under `E:\AppData\Local\Temp\opencode\p0-3-evidence\`:

- `server-build.log`
- `web-tsc.log`
- `web-build.log`
- `full-suite.log`
- `stability-1.log`
- `stability-2.log`
- `migration-0010.log`

## 7. Limitations

- The live `session.inbox.enqueued` body is unverified; the exact inbox matcher is proven on synthetic events.
- The session-row reader is read-only and schema-specific to `session_message`.
- Reconciliation does not resolve `outcome_unknown`, retry, requeue or prompt.
- No canonical migration, live probe, commit or push.

## 8. Change history

- 2026-12-10: Initial P0.3 test evidence. 85 files / 676 tests green; P0.3 subset mapped.
