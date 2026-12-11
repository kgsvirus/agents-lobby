# P1-v8-r1 - Frozen Manifest (corrected revision)

Date: 2026-12-10

Status: **FROZEN. Review not resubmitted under this authorisation.**

This is the corrected revision of the submitted P1-v8 package. The submitted package (manifest
`7eb221560d37131c4e843ec0c3df3fd4b29902e78059f3601756d46c91e0710e`) is preserved byte-for-byte; this
revision records the corrections for Nia F1 (P0), F2 and F3 (P1) and the re-run evidence.

## 1. Unchanged v8 documents (hashes as submitted)

| Document | SHA-256 |
|---|---|
| proposal | `d5fa91bac97ca536d88b7e03603c2993ec4df7c1718840ceddba43f96c3dcfb7` |
| api | `0b0cc9056733241c3614434fb4096dd30ddcb1bd4da5cb680c86cc4a37f45f02` |
| lifecycle | `bbded9b3855116bc5a277c3906760e8d2168cb6b354e61020db3851c844ee3bc` |
| risks | `a5bf8e4a28c13c937de1317011dd85bec69b3058f6297fd95fcf695bc578e519` |
| handoff | `b92f75a5a7633987373ed8ca9693a05226791f55f8013f53f21ca721c6f986b8` |
| register | `47cab8ccbb31de7e29a7a94ab2c8557a2d981faca9d7598f027616dc7bb6cc86` |
| source evidence | `8c831f98337944354853c3e0977d4d8b96f7ceb04d14475f373587e84bab4a09` |
| verification (v8) | `ad71d0f57e32735cc20cdd17dc8e5b3397c02d0eab523aa590881022887220fe` |

`data-model`, `d2-integrity` and `requirements` are superseded on the points listed in the corrections
document; their submitted hashes remain the historical values:
`87b94e8ada9d657c...`, `77e7c0ef4a5b8930...`, `d0ddd9621d780f59...`.

## 2. Corrected revision artifacts

| Artifact | SHA-256 | Role |
|---|---|---|
| `2026-12-10-phase-1-v8-r1-corrections.md` | `8bf1e3bc3c18ec4058156977fdbf86891e255c86abd8df34b0ffd45e13c2a6eb` | F1/F2/F3 corrections, C1/C5, concurrency, probe results |
| `docs/architecture/evidence/p1v8-r1-d2-verification.cjs` | `fa18679e29f56bc49f3caf92577c01c6d3fe91d28009d32c774742926d7ce524` | executed DDL + 41 probes |

Carried unchanged: the three v7 corrections documents (`1b6a2b5f...`, `f4ac44e4...`, `804fbda1...`,
`4ecc3940...`) and the three operational documents (`0464252f...`, `aee5d763...`, `c465a297...`).

## 3. Changes

| Finding | Correction | Probes |
|---|---|---|
| F1 (P0) | `t4_approvals` added; Â§5 wording fixed; R-79/R-80 amended | F1-01, F1-02 |
| F2 (P1) | T7 clock-bound; unexpired supersession impossible; pending/consume stamps bounded by now | T7-03b, T7-09 |
| F3 (P1) | C1 creation and C5 revocation restored against `terminal_kind`; concurrency matrix added | specified, not executed |

Evidence: **41 probes, 41 PASS, 0 FAIL**, SQLite 3.53.2, in-memory, one database per probe, clock-
anchored timestamps.

## 4. Not executed

Two-connection concurrency; migration reproduction; service layer; planning DDL/triggers; UI and the
settings round-trip. Unchanged from the v8 report.

## 5. State

No implementation, migration, commit, push, merge, deployment or canonical change. Reviewers not
contacted after their verdicts. Canonical `406e6f39`, 12 migrations, `main` `dc0a240e`.
