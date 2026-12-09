# P0.2 Implementation Record - Delivery Recording and Dispatch

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.2 ONLY. VERSION 2 AFTER INDEPENDENT REVIEW. NOT P0.3 AUTHORIZATION.**

Audience: the human authorizing P0.2, Nia (independent QA), Jap (domain reviewer).

This document records the P0.2 delivery recording and dispatch implementation. The test evidence is
`2026-12-10-p0-2-test-evidence.md`; the delivery evidence is `2026-12-10-p0-2-delivery-evidence.md`; the QA
handoff is `2026-12-10-p0-2-qa-handoff.md`.

Companion documents:

- `2026-12-10-p0-2-test-evidence.md`
- `2026-12-10-p0-2-delivery-evidence.md`
- `2026-12-10-p0-2-qa-handoff.md`
- `2026-12-10-p0-2-completion-report.md` (created after independent QA)
- P0.1 accepted artifacts: `2026-12-10-p0-1-*`

## 1. Scope implemented

| Area | Implemented |
|---|---|
| Delivery recording | One durable row per prompted session, created before dispatch; archive row for peer -> human |
| Authority path | Save message before prompt; create delivery rows; dispatch; D3 client-id duplicate/conflict; response `messageId`/`duplicate` |
| Peer path | Preserve archive-first and idempotency; create delivery rows; retry summary from per-recipient rows; archive human |
| Claims | `CoordinationDeliveryRepository.claim` used by the dispatcher; one winner, lease, generation, attempt row |
| Dispatch | OpenCode prompt outside SQLite; accepted/failed/outcome_unknown per recipient; no retry |
| Projection | `messages.delivery_state` 0/1/2/3 refreshed after dispatch and archive |
| Events | `message.delivery` per prompt attempt; `coordination.delivery_changed` per delivery state change; `message.created` unchanged |
| Composition | `app.ts` builds the coordination module and delivery service; `app.decorate('coordination', ...)` |
| Tests | P0.2 delivery tests, F4 requeue timestamp test, existing suite |

## 2. Existing behavior versus new behavior

| Area | Existing behavior | P0.2 change |
|---|---|---|
| Authority send | Prompt first; archive only if at least one prompt succeeded; row `to` = successful targets | Save message first with all intended labels; create deliveries; dispatch; row remains even if every prompt fails; projection derives 0/1/2/3 |
| Peer send | Archive first; prompt; `delivery_state` 0/1/2; retry uses aggregate `deliveryState` | Archive first; create deliveries; dispatch; retry summary uses per-recipient rows; archive human row |
| Delivery identity | No delivery records | `messages.id:<session>` and `messages.id:archive` |
| Claims | None | Conditional claim with lease and attempt row |
| Events | `message.created` only | `message.delivery` and `coordination.delivery_changed` added |
| Dispatch | Direct prompt call in chat service | Optional delivery service; legacy fallback when absent or recorder insert fails |
| Projection | `delivery_state` managed by chat | Derived from per-recipient rows; `1` sticky, `3` partial, `2` all non-success, `0` pending/unknown |

## 3. Changed-file inventory (P0.2)

The P0.1 baseline remains at its accepted hashes. These are the P0.2 changes:

| File | Lines | SHA-256 |
|---|---|---|
| `server/src/modules/coordination/application/delivery-service.ts` | 180 | `1a428b435396ecf462e9a01e8b20b6b4cea3ee4433f2b535e66792358a5ed87c` |
| `server/src/modules/coordination/application/ports.ts` | 210 | `a22dfb5b2901e794f8706c0e685510b698eb893c4420d0c16e591f8ed1f629a3` |
| `server/src/modules/coordination/infrastructure/delivery-repository.ts` | 425 | `882c5929ca6012c42a23a31e91ceeaed45a2ff5fe9f73dd6e1706a5b023065a8` |
| `server/src/modules/chat/application/chat-service.ts` | 1051 | `35acdf520ae6fe7436caa6016ab72df78f19692a2ab8c0ee6d56f186efa24d64` |
| `server/src/modules/chat/application/ports.ts` | 150 | `cc36fcd1543449eec1a200d5904d6da1fcc9d1b81fbd035e9d2c3d934859d9fc` |
| `server/src/shared/schemas/events.ts` | 86 | `cd687c015fcabfa7574c2c546ae2db947db98c1c28216247ed9369529fcde169` |
| `server/src/app.ts` | 313 | `987210798659808165cd81662adcfa6fc2dfad726f7e89488e3525aeefdafd45` |
| `server/test/chat-fakes.ts` | 159 | `2ead493c67b512394a56b20e88389a76cb118ca1a2a4254234c94d22cfd8a66a` |
| `server/test/coordination-delivery-p02.test.ts` | 287 | `106c8c92fa64d182f2b32e21a366faf6e8349697eedb015fb07bf88e4763eb36` |
| `server/test/coordination-repository.test.ts` | 426 | `9635b44513fed1a4674508c1bad0cb21dfb2746739c8106516f998c1ccef1096` |

P0.1 baseline unchanged (accepted hashes are in the P0.1 completion report): schema, migration `0010`,
journal/snapshot, task/seed/system-actor files, P0.1 domain/repository/module and tests.

## 4. Integration points

- `ChatService` gets an optional `delivery` port. When present, the authority path saves before dispatch and
  the peer path records deliveries; when absent, the legacy behavior is preserved. `app.ts` always wires the
  delivery service, so production uses the new path.
- `CoordinationDeliveryService` composes the P0.1 repository with the OpenCode prompt port and the event bus.
  It creates rows, claims, prompts, records outcomes, refreshes the projection and publishes events.
- `createCoordinationModule` is created once in `app.ts`; the delivery service uses its `deliveries`
  repository and the module is decorated on the app for later stages.
- No Fastify routes, worker loop, startup reconciliation, correlation or resolution endpoint is added.

## 5. Delivery lifecycle produced in P0.2

- `created` at recording.
- `sending` at claim.
- `accepted` on prompt HTTP success.
- `failed` on `upstream-error` (definitive refusal).
- `outcome_unknown` on `unavailable`, `timeout`, `invalid-response` or a result not persisted.
- `accepted` archive row for peer -> human, no prompt.
- `dead`, `cancelled`, `superseded`, `expired` are not produced by P0.2; they belong to later stages.

## 6. P0.1 follow-up requirements

| ID | Status |
|---|---|
| F1 `noIntended` only for genuinely zero recipients | `refreshProjection` is called with `labels.length === 0`; in P0.2 the resolver never returns zero (it throws 404 or creates an archive row), so `noIntended` is false. The P0.1 repository supports the explicit flag. |
| F2 worker passes generation to `expireLeases` | `expireLeases(now, generation)` is the only signature. P0.2 has no sweeper; P0.3/P0.4 must pass the current generation. |
| F3 reason contract | P0.2 does not call `resolve`; accepted/failed prompt outcomes carry no human-resolution reason. The P0.1 contract is unchanged. |
| F4 requeue clears timestamps | Test added: an inbox row is moved to expired and requeued; `accepted_at` and `inbox_at` become null. |
| F5 archive initial-state exemption | Preserved: archive rows are inserted as `accepted`; `created -> accepted` remains rejected as a general transition. |

## 7. Deviations and deferred behavior

- Authority `to: human` keeps the existing 404 when no agents match; P0.2 does not create an authority
  archive-only human row. Peer `to: human` creates the archive row.
- The dispatch is synchronous within a send; there is no background worker loop, retry, startup reconcile or
  lease sweeper. Those are P0.3/P0.4.
- `coordination.delivery_resolved` and `coordination.delivery_requeued` are not added (no resolve/requeue
  endpoint in P0.2).
- Event publication failures are logged and do not fail the send; the delivery state is durable.
- No Board notice, activity, dashboard or Phase 1 code.

## 8. Known limitations

- If the delivery insert fails, the message remains and the prompt is attempted directly; the missing
  delivery row is left for P0.3 reconciliation. This is the approved best-effort recorder behavior.
- A crash after the prompt but before the result leaves a `sending` row; P0.2 does not sweep it. P0.3/P0.4
  owns lease expiry.
- The legacy chat tests use the no-delivery fallback; the P0.2 tests use the real delivery service.
- The canonical database was not migrated; no live dispatch was performed.

## 9. Freeze

- Branch: `feat/p0-1-coordination-foundation-v2` (continuing P0.1 worktree).
- Base commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`.
- Implementation commit: none.
- Migration: `0010` (unchanged).
- Test suite: 83 files / 655 tests, three green runs.
- Review status: pending independent QA by Nia and Jap.

## 10. Version 2 review corrections

Nia rejected version 1 on two blocking findings; Jap accepted.

- **B1 pending bucket.** `ChatDeliverySummary` now carries `pending`; `summary` maps accepted/inbox to
  `sent`, failed/dead/cancelled/superseded to `skipped`, and created/sending/outcome_unknown/expired to
  `pending`. New-send and duplicate responses include `pending` only when non-empty. This restores the
  approved retry consumer contract.
- **B2 concurrent duplicate consistency.** The duplicate path waits briefly for the winner's delivery rows
  (`#awaitSummary`, 1 s bounded) and returns the per-recipient summary; if the message is still `0` with no
  rows it returns `pending`, not `skipped`. The concurrent-duplicate test now asserts both callers' sent,
  skipped and duplicate flags.
- The P0.2 test suite is now 16 tests (pending mapping added); the full suite is 655 tests.

Non-blocking findings (Jap N1-N6, Nia N1-N4) are recorded in the completion report as follow-ups; they did not
change the frozen behavior except the two blocking corrections above.

## 11. Change history

- 2026-12-10: Initial P0.2 implementation record.
- 2026-12-10: Version 2 after Nia's rejection. Added the pending retry bucket and concurrent-duplicate
  consistency; 83 files / 655 tests green. Jap's non-blocking findings are tracked for the completion report.
