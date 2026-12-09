# P0.2 Completion Report - Delivery Recording and Dispatch

Date: 2026-12-10

Status: **P0.2 ACCEPTED BY INDEPENDENT QA. PASS RECOMMENDATION. NOT P0.3 AUTHORIZATION.**

Audience: the human authorizing the next stage.

P0.2 is complete for its authorized scope: delivery recording and dispatch. Both independent reviewers ACCEPT
version 2. This report does not authorize P0.3, deployment, a live probe, a commit or a push.

Companion documents:

- `2026-12-10-p0-2-implementation-record.md`
- `2026-12-10-p0-2-test-evidence.md`
- `2026-12-10-p0-2-delivery-evidence.md`
- `2026-12-10-p0-2-qa-handoff.md`

## 1. Summary

| Item | Result |
|---|---|
| Scope | P0.2 delivery recording and dispatch |
| Migration | `0010` unchanged from accepted P0.1 |
| Message order | Message row before delivery rows before prompt |
| Delivery identity | `messages.id:<prompted session>`; archive `messages.id:archive` |
| Claims | Conditional claim, lease, one winner, generation, attempt row |
| Outcomes | accepted, failed (definitive refusal), outcome_unknown (uncertain) |
| Projection | 0/1/2/3; per-recipient rows authoritative |
| Events | `message.delivery`, `coordination.delivery_changed` |
| Tests | 83 files / 655 tests green; three version-2 runs |
| Migration parity | 2/2 on the populated 0009 copy |
| Canonical database | not migrated; no live dispatch |
| Independent QA | Nia ACCEPT; Jap ACCEPT |
| Recommendation | PASS for P0.2 |

## 2. Changed-file inventory (P0.2)

Branch `feat/p0-1-coordination-foundation-v2`, base commit
`dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`. No implementation commit; uncommitted isolated worktree frozen by
hashes. P0.1 baseline files remain at their accepted hashes.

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

Evidence documents:

| Document | Lines | SHA-256 |
|---|---|---|
| `docs/architecture/2026-12-10-p0-2-implementation-record.md` | 116 | `bfae0390b8cd784559b7c820038382718da3cd271cd6f3445b64ffda36f09021` |
| `docs/architecture/2026-12-10-p0-2-test-evidence.md` | 102 | `140af2d7fb80d5556eb446bb8c2e8abaf5184ac1235aa3b1762a2422536d098e` |
| `docs/architecture/2026-12-10-p0-2-delivery-evidence.md` | 95 | `b5ea6c0503c46e75306cc0420bb4bd143259994045faa32b0be53335977a0a87` |
| `docs/architecture/2026-12-10-p0-2-qa-handoff.md` | 100 | `e2d543e1aa15fa34b18f691d731b69a1f722cfbe7993cfecc1791eee83ac5a94` |

The completion report's own hash is reported in the delivery message; embedding it would change the file.

## 3. Delivery behavior

- The authority path saves the message row with all intended agent labels before creating deliveries and
  dispatching. A fully failed authority send remains visible with projection 2.
- The peer path preserves archive-first, one role/recipient send, the `msg_...` key and the existing response
  shape; the retry summary reads per-recipient rows and adds `pending` when applicable.
- One delivery per prompted session; duplicate registry entries sharing a session produce one delivery and one
  prompt. Peer `to: human` creates one archive row (`accepted`, no prompt).
- The dispatcher claims with a lease/generation, writes an attempt row, prompts outside SQLite, and records
  accepted/failed/outcome_unknown before publishing. A claimed row cannot be claimed again; the second
  dispatch returns `claim_active` and publishes no misleading transition.
- The projection is derived after dispatch: all accepted 1, all terminal non-success 2, mixed 3,
  pending/unknown 0, archive 1.

## 4. Tests and builds

| Gate | Result |
|---|---|
| Server TypeScript | exit 0 |
| Web TypeScript | exit 0 |
| Web build | exit 0; Exporting 2/2 |
| Full suite | 83 files / 655 tests passed |
| Stability | three version-2 green runs |
| Migration parity | 2/2 on a populated 0009 copy |
| P0.2 tests | 16 in `coordination-delivery-p02.test.ts` |
| F4 regression | requeue clears `accepted_at`/`inbox_at` |

P0.1 follow-ups F1-F5 are addressed: `noIntended` is false in the P0.2 paths, `expireLeases` requires the
generation, accepted/failed prompt outcomes carry no human-resolution reason, the requeue timestamp test is
present, and the archive initial-state exemption is preserved.

## 5. Independent QA

| Reviewer | Version 1 | Version 2 | Notes |
|---|---|---|---|
| Nia (QA) | REJECT at 18:21:48Z | ACCEPT at 18:29:32Z | Verified hashes; re-ran 655/655 twice and migration 2/2 |
| Jap (domain) | ACCEPT at 18:19:44Z | ACCEPT at 18:35:21Z | No hash tool; reviewed the frozen files/logs |

Version-1 blockers fixed in version 2:

- **Nia B1:** the retry summary and response now carry `pending` (created/sending/outcome_unknown/expired);
  accepted/inbox are sent, terminal non-success are skipped. A mapping test covers all eight states.
- **Nia B2:** the concurrent duplicate path waits for the winner's delivery rows and returns per-recipient
  states; the test asserts both callers' sent/skipped and duplicate flags.

Review originals preserved:

- `E:\AppData\Local\Temp\opencode\p0-2-qa-jap-1030.txt`
- `E:\AppData\Local\Temp\opencode\p0-2-qa-nia-1031.txt`
- `E:\AppData\Local\Temp\opencode\p0-2-qa-v2-nia-1034.txt`
- `E:\AppData\Local\Temp\opencode\p0-2-qa-v2-jap-1035.txt`

## 6. Non-blocking follow-ups

These were accepted and do not change the PASS verdict:

| Source | Finding | Follow-up |
|---|---|---|
| Jap v1 N1 | Authority human+agents labels/archive mismatch | Document the authority `to: human` 404/ignore behavior or add authority archive at the next contract update |
| Jap v1 N2 | Partial recorder insert failure omits a recipient from the response | P0.3 reconciliation owns the missing row; add an operator warning/test |
| Jap v1 N3 | `upstream-error` may include transient 5xx | Revisit the definitive-refusal mapping in P0.3/P0.4 |
| Jap v1 N4 | Duplicate conflict compares re-resolved recipients | Treat recipient-set changes as content changes; document or store the original set |
| Jap v1 N5 | Legacy message-level reconcile remains | P0.3/P0.4 must fold it into the single retry owner |
| Jap v1 N6 | `claim_active` skip emits no `message.delivery` | Document that a skipped claim is not a prompt attempt |
| Nia v1 N1 | Full-suite flake (1 of 3 runs) | Track; v2 runs were 655/655 green |
| Nia v1 N2 | Partial recorder insert failure | P0.3 ownership; add a partial-failure test |
| Nia v1 N3 | Authority `to: human` 404 vs peer archive | Document in the contract/BOARD text |
| Nia v1 N4 | Result-not-persisted row stays `sending` | P0.3/P0.4 lease expiry; add a test |
| Jap v2 N1 | Pending mapping test omits dead/cancelled/superseded | Add those assertions; the summary code maps them to skipped |
| Jap v2 N2 | Test evidence cites the v1 `full-suite.log` for the 655 run | Point the table at `v2-stability-1/2.log`; documentation-only |
| Jap v2 N3 | Duplicate wait is for rows, not terminal states | Pending is the honest in-flight signal; document |
| Jap v2 N4 | Legacy idempotent retry polls 1 s with no rows | Return immediately when `deliveryState` is not 0 |
| Nia v2 N1-N4 | Flake, partial recorder, authority-human deviation, result-not-persisted | Same follow-ups as above |

No blocking finding remains. No frozen file was modified after review.

## 7. Git and freeze

| Field | Value |
|---|---|
| Worktree | `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2` |
| Branch | `feat/p0-1-coordination-foundation-v2` |
| Base commit | `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d` |
| Implementation commit | none |
| Migration | `0010_large_maelstrom` (unchanged) |
| Full suite | 83 files / 655 tests |
| Working tree | P0.1 + P0.2 modified/untracked; no commit, push or merge |

## 8. Known limitations

- No P0.3 correlation/reconciliation, no automatic retry, no resolve/requeue endpoint, no notices.
- No background worker or lease sweeper; dispatch is synchronous per send.
- A recorder insert failure leaves the message and prompts directly; the missing row is P0.3 work.
- A crash after the prompt and before the result leaves `sending`; P0.3/P0.4 owns expiry.
- The canonical database was not migrated; no live dispatch.
- The full suite had one flaky run in version 1 (653/654); version 2 was green in all recorded runs. The flake
  is a tracked follow-up, not claimed as fixed.

## 9. Recommendation

**PASS for P0.2.** Delivery recording, per-recipient identity, authority/peer compatibility, atomic claims,
honest outcomes, projection and events are implemented for the authorized scope; migration 0010 is unchanged;
the canonical database was not touched; both independent reviewers ACCEPT version 2.

Do not start P0.3. P0.3 requires a separate explicit human authorization. Do not deploy P0.2 to the canonical
runtime, push or merge without that authorization.

## 10. Change history

- 2026-12-10: Initial P0.2 completion report. Both independent reviewers ACCEPT version 2; PASS recommendation.
