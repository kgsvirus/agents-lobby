# P0.3 Implementation Record - Correlation and Reconciliation

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.3 ONLY. NOT P0.4 AUTHORIZATION.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document records the P0.3 correlation and reconciliation implementation. Test evidence is in
`2026-12-10-p0-3-test-evidence.md`; correlation evidence is in
`2026-12-10-p0-3-correlation-evidence.md`; reconciliation evidence is in
`2026-12-10-p0-3-reconciliation-evidence.md`; the QA handoff is
`2026-12-10-p0-3-qa-handoff.md`.

Companion documents:

- `2026-12-10-p0-3-test-evidence.md`
- `2026-12-10-p0-3-correlation-evidence.md`
- `2026-12-10-p0-3-reconciliation-evidence.md`
- `2026-12-10-p0-3-qa-handoff.md`
- `2026-12-10-p0-3-completion-report.md` (after independent QA)
- P0.1/P0.2 accepted artifacts.

## 1. Scope implemented

| Area | Implemented |
|---|---|
| Correlation key | `sha256(session + "\n" + prompt text)`; stored on session deliveries at record time |
| Inbox correlation | Live `session.inbox.enqueued` body, exact key, one candidate -> inbox observed; many -> ambiguous; none -> unmatched |
| Session-row correlation | Read-only OpenCode `session_message` user rows, exact text, one candidate -> accepted with estimated correlation confidence; many -> ambiguous |
| Missing row reconstruction | Message labels resolved through the registry; missing deliveries recreated from the legacy projection (1 accepted, 2 dead, 3/0 unknown, archive accepted) |
| Reconciliation | Startup and 60 s periodic pass; reconstruct then correlate; no prompts, no retry, no outcome_unknown resolution |
| Duplicate/ambiguity | Duplicate inbox observations idempotent; duplicate bodies/sessions fail closed |
| Generation fencing | Inbox/correlation updates require the current `attempt_generation`; stale updates return null |
| Projection | Derived from per-recipient rows after reconstruction; no `noIntended` guessing |
| Pending visibility | `pendingForSession(session)` returns created/sending/accepted/outcome_unknown/expired without `inbox_at`, FIFO by id |
| P0.2 finding F5 | Legacy chat startup reconcile is no longer started; coordination correlation is the single reconciliation owner |
| Config | `LOBBY_OPENCODE_DB_PATH`, default `~/.local/share/opencode/opencode.db`, read-only |

## 2. Existing behavior versus new behavior

| Area | Before P0.3 | P0.3 |
|---|---|---|
| Inbox evidence | Chat only consumed inbox for history/echo | Coordination also correlates exact inbox events |
| Session rows | P0.0 read-only desk check only | Read-only reader wired into reconciliation |
| Missing delivery rows | P0.2 best-effort insert; no reconstruction | Reconciliation recreates missing rows conservatively |
| Correlation state | Always `unmatched` except schema default | `matched` observed (inbox) or estimated (session row), `ambiguous`, `unmatched` |
| Reconciliation owner | Legacy chat startup prompt retry | Coordination correlation; legacy startup call stopped |
| Retry | Legacy startup could prompt unconfirmed peer rows | No retry; P0.4 owns it |
| Projection | P0.2 dispatch projection | Reconstructed rows also project through the P0.1 0/1/2/3 rules |

## 3. Changed-file inventory (P0.3)

P0.1/P0.2 accepted files remain at their accepted hashes except where listed.

| File | Lines | SHA-256 |
|---|---|---|
| `server/src/infrastructure/config/index.ts` | 239 | `075878c952c56ac035259d4d0f824e867f0cfa7f901dcff126164d895258cdaf` |
| `server/src/app.ts` | 338 | `9ae3c29ae750e849166d72b321691e1813afdfb4b55bab30c30733fa5f773524` |
| `server/src/modules/chat/application/chat-service.ts` | 1053 | `654f85ed80b04ff41961305a4345b1f71e3f5936051cbc3796b3a6f66c336198` |
| `server/src/modules/chat/application/ports.ts` | 152 | `632619350ced37cb464525c275105b5dfb071cd1886a71bdd250a8553b81c6cc` |
| `server/src/modules/chat/infrastructure/message-repository.ts` | 255 | `05914f51306fdb1a0614a481043583602926a599a6d192cb32c43140115092fd` |
| `server/src/modules/coordination/application/delivery-service.ts` | 183 | `ccf0e80f39180effd6405927cbf2b74fbd3df4731a04db7bb70375e0d44d7e03` |
| `server/src/modules/coordination/application/ports.ts` | 221 | `2d3d0c223a71939c7c3f372ebe2e1df5e28e8b7aefea643e325cff6877334d7b` |
| `server/src/modules/coordination/application/correlation-service.ts` | 230 | `4709f726d35abe0dbd1695e15296560571bd92fc3de44d8bab56da5b5f3c75df` |
| `server/src/modules/coordination/domain/correlation.ts` | 27 | `a665a2cd3d992c53608d0187ac2a033da062ac0ff510194a4f5544f8a2cf07ec` |
| `server/src/modules/coordination/infrastructure/delivery-repository.ts` | 499 | `9d0ca5358cbdb4fdf38b010891856befece1accd8f1633c9cd6a047616c3a3cd` |
| `server/src/modules/coordination/infrastructure/opencode-session-rows.ts` | 67 | `4803bbc5ab00cafe31912c7469e22d5e4014b85767f2dc062639a144f492af93` |
| `server/test/helpers.ts` | 49 | `f2fbb3685a5d512cff66a96d6aa23af52e758f691712a4bb48445867e9a56a73` |
| `server/test/config.test.ts` | 121 | `f283ad173582c97034135a2ec39e64ee754f7249f19082d02331834731a3b029` |
| `server/test/coordination-delivery-p02.test.ts` | 288 | `37860e882a3e05daf44f3f13b5719635a390cfd3f46ae5b170cae72e6c445e42` |
| `server/test/coordination-correlation-domain.test.ts` | 47 | `14aba194986064a3f4938c90f8e0f4f9094112fbd4be8f1e9ba0c507a8b109f9` |
| `server/test/coordination-correlation.test.ts` | 270 | `2c219c10beb0c3b0a0fb72fb31b3688e1dc005e4e2b3e72c260210c55320079f` |

No schema migration is added. `0010` remains unchanged.

## 4. Correlation model

- Exact key: `sha256(session + "\n" + prompt text)`.
- P0.2 `record` now stores the key at delivery creation from the composed prompt.
- A delivery with a missing key is backfilled from the message row before session-row matching.
- Inbox event: one candidate -> `inbox`, observed; more than one -> `ambiguous`, nothing advanced; none
  -> unmatched log.
- Session row: exact text in `session_message` type `user`; one candidate -> correlation `matched`,
  estimated, transport remains `accepted`; more than one -> `ambiguous`; none -> no change.
- Expired deliveries: exact inbox event can move to `inbox`; a session row does not promote them.
- `outcome_unknown` is never auto-resolved; P0.4/human resolution owns it.
- No normalized fallback is implemented. The live event-body gate remains closed (P0.0 qualification).

## 5. Reconciliation model

- Startup and every 60 seconds; no prompts, no retries.
- Reconstruct missing rows from the durable message labels and registry:
  - message 1 -> accepted; 2 -> dead (`attempt_cap`); 3/0 -> outcome_unknown; archive -> accepted.
  - Duplicate registry sessions are deduplicated.
  - Unresolvable labels create no row and do not mark the message zero-intended.
- Correlate accepted/expired candidates by exact key; session-row exact text only; ambiguity fails closed.
- Generation is included in every correlation update; stale updates return null.
- Projection refreshes after reconstruction; per-recipient rows remain authoritative.
- Terminal states and `outcome_unknown` are untouched.

## 6. P0.2 findings disposition

| ID | Finding | P0.3 disposition |
|---|---|---|
| F1 | Partial recorder insert | Reconciliation recreates missing rows from the message labels; no prompt; test covers partial fan-out and concurrent passes |
| F2 | Authority human vs peer archive | Preserved: authority `to: human` remains 404/ignored; peer `to: human` is archive-only. Documented, not normalized |
| F3 | Transient 5xx | P0.2 mapping unchanged: `upstream-error` -> failed; unavailable/timeout/invalid-response -> outcome_unknown. P0.4 may revisit transient classification |
| F4 | Duplicate recipient-set comparison | P0.2 compares the stored label set; a changed recipient set is treated as conflicting content. Documented |
| F5 | Legacy reconciliation ownership | Legacy chat startup reconcile no longer starts; coordination is the single reconciliation owner. P0.4 owns retry |
| F6 | Skipped-claim event | A claim-active skip is not a prompt attempt and emits no `message.delivery`; P0.2 test asserts no transition |
| F7 | Version-1 flake | Preserved stable baseline; three P0.3 runs green. No recurrence observed |
| F8 | Result-not-persisted row | Row stays `sending`; correlation does not resolve it; P0.4 lease expiry owns it. Documented |
| F9 | Pending mapping coverage | P0.2 summary test now includes dead, cancelled and superseded -> skipped |
| F10 | Log citation | P0.3 evidence points at the version-specific logs; P0.2 completion report remains the P0.2 record |

## 7. Deviations and deferred behavior

- Exact evidence only. The normalized fallback (`matched_normalized`) is not implemented; the P0.0 live
  event-body gate remains closed and the session-row path is estimated.
- Session-row recovery uses the read-only OpenCode database, not an HTTP endpoint. Missing DB/table means
  no evidence, never a failure.
- Session rows do not promote `expired` deliveries; only an exact live inbox event does.
- No automatic retry, requeue, human resolution, notices, activity, UI or Phase 1.
- The legacy `ChatService.reconcileDeliveries` method remains for its tests but is not started by the app.

## 8. Known limitations

- The live `session.inbox.enqueued` body is still unverified; exact matching is proven on synthetic events
  and the P0.0 session row.
- The OpenCode DB schema is read as `session_message` with `session_id`, `type`, `data.text`,
  `time_created`; a future schema change needs a reader update.
- A session row proves the prompt is in the session history, not that the agent processed it.
- Reconciliation cannot resolve `outcome_unknown`; it stays unknown.
- Database-busy reconciliation is not exercised by a dedicated busy test; writes are short and use the
  existing busy handling.
- No schema migration, canonical migration, live probe, commit or push.

## 9. Freeze

- Branch: `feat/p0-1-coordination-foundation-v2` (continuing P0.1/P0.2 worktree).
- Base commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`.
- Implementation commit: none.
- Migration: `0010` unchanged.
- Test suite: 85 files / 676 tests, three green runs.
- Review status: pending independent QA by Nia and Jap.

## 10. Change history

- 2026-12-10: Initial P0.3 implementation record. Exact correlation, missing-row reconstruction, ambiguity
  fail-closed, generation fencing, single reconciliation owner; no retry.
