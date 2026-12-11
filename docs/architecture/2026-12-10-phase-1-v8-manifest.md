# Phase 1 P1-v8 - Frozen Manifest and Change Record

Date: 2026-12-10

Status: **FROZEN. REVIEW NOT SUBMITTED.**

P1-v8 supersedes P1-v7 (both reviewers REJECT). P1-v3..v7 remain preserved with manifests and review
records; P1-v7's capability-parity, normalization and error-code documents are carried forward with the
corrections recorded in `2026-12-10-phase-1-v8-carried-corrections.md`.

## 1. Inventory (12 v8 documents + 3 carried v7 + 3 ops = 18)

| # | Deliverable | Document | SHA-256 |
|---|---|---|---|
| 1 | Proposal | `-v8-proposal.md` | `d5fa91bac97ca536d88b7e03603c2993ec4df7c1718840ceddba43f96c3dcfb7` |
| 2 | Data model | `-v8-data-model.md` | `87b94e8ada9d657c988c21238b8cb3cec6c9a4dfc63f789fe3f0c8266a71d697` |
| 3 | API | `-v8-api.md` | `0b0cc9056733241c3614434fb4096dd30ddcb1bd4da5cb680c86cc4a37f45f02` |
| 4 | Lifecycle | `-v8-lifecycle.md` | `bbded9b3855116bc5a277c3906760e8d2168cb6b354e61020db3851c844ee3bc` |
| 5 | Requirements | `-v8-requirements.md` | `d0ddd9621d780f59da7c9fb36a6fb9e151376881e55d411aa7f20bea3c7aca0c` |
| 6 | Risks | `-v8-risks.md` | `a5bf8e4a28c13c937de1317011dd85bec69b3058f6297fd95fcf695bc578e519` |
| 7 | Handoff | `-v8-handoff.md` | `b92f75a5a7633987373ed8ca9693a05226791f55f8013f53f21ca721c6f986b8` |
| 8-11 | D2 integrity (relationship, state, transactions, constraints, failure matrix, direct-store) | `-v8-d2-integrity.md` | `77e7c0ef4a5b89303089ed2308256dc21201c267e3f1732b9cbaf71fda184191` |
| 12 | SQLite executable verification | `-v8-d2-verification.md` | `ad71d0f57e32735cc20cdd17dc8e5b3397c02d0eab523aa590881022887220fe` |
| 13-15 | Carried v7 corrections (parity, normalization, errors) | `-v8-carried-corrections.md` | computed below |
| 16 | Finding register | `-v8-register.md` | `47cab8ccbb31de7e29a7a94ab2c8557a2d981faca9d7598f027616dc7bb6cc86` |
| 17 | Source evidence | `-v8-source-evidence.md` | `8c831f98337944354853c3e0977d4d8b96f7ceb04d14475f373587e84bab4a09` |
| 18 | Change record + manifest | this document | published with the submission |

Carried unchanged: v7 capability-parity `f4ac44e4...`, v7 normalization `804fbda1...`, v7 error codes
`4ecc3940...` (read with the v8 corrections), plus closure `0464252f...`, supervisor `aee5d763...`,
checkout `c465a297...`.

## 2. Change record (P1-v7 -> P1-v8)

| Area | Change |
|---|---|
| T14 | Restored as T17 (liveness + identities); FK (1) extended with authorizer/boss names |
| Terminal checks | Null-safe `IS`, K22; T7(c) requires `OLD.expires_at <= NEW.terminal_at`; strict consume `<` |
| Settlement | `latest_for_pair` for gate/eligibility; `latest_overall` only for classification |
| Ref equality | CHECK-derived norm on both tables; exact-string semantics; empty ref rejected |
| Delete protection | Added t12 for approvals |
| Verification | 38 probes executed; 2 real DDL gaps found and fixed; failures preserved |
| Requirements | 80 (R-75..R-80 new) |

## 3. Verification performed

- 4 v7 blockers + 3 Nia blockers resolved (register §1-2); 33 findings dispositioned.
- 38 probes pass (verification report); two initial failures corrected and re-run.
- Requirements 80, continuous; every blocker maps to probes.
- Owner decisions unchanged; twelve v4 clusters preserved.
- Hashes computed; re-verified below.

## 4. Not executed / not claimed

Two-connection concurrency; migration rehearsal; drizzle-DDL reproduction; service layer; UI. The
probes are single-connection and in-memory.

## 5. State confirmation

P1-v3..v7 untouched. No implementation, migration, commit, push, merge, deployment or canonical change;
canonical `406e6f39`, 12 migrations, `main` `dc0a240e`. No reviewer contacted.
