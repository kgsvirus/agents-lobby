# P0 Implementation Authorization Checklist

Date: 2026-12-10

Status: **PREPARATION ONLY - NOT IMPLEMENTATION AUTHORIZATION**

Audience: the human who will decide whether to authorize P0 implementation.

This document is authoritative for implementation approval. Completing the readiness package is not approval.
A separate, explicit human authorization is required before any code, schema, migration, runtime, task or live
probe. The implementation plan is the primary execution document; the migration plan is authoritative for
database operations; the test and QA matrix is authoritative for evidence; the risk register is authoritative
for risk tracking; the findings closure document is authoritative for R1-R10.

Companion documents:

- `2026-12-10-p0-implementation-plan.md`
- `2026-12-10-p0-migration-and-rollback-plan.md`
- `2026-12-10-p0-test-qa-matrix.md`
- `2026-12-10-p0-risk-register.md`
- `2026-12-10-p0-review-findings-closure.md`
- `2026-12-10-p0-readiness-report.md`

## 1. Baseline verification

| Document | SHA-256 | Verified |
|---|---|---|
| Architecture | `932e73ce020b98d2ba630e7c4f057593120687e9c992bc615321cbad39122c8f` | [ ] |
| Universal rules | `50a688a349abfc396761a3bc1b9c4e52ec1380035f719a6f6e88cbe90241610b` | [ ] |
| Roadmap | `b00f5e77603bafba9a3afcaa9641237e1a7686dd37345a9563beee3c8d1c914d` | [ ] |
| Final decisions | `b9fafeaa7fc7436e442fd74df5367f4aafb2526b9d794853aa78c5cb5249974f` | [ ] |
| P0 preflight | `4801ce2121825e12eb456c60cf18ccb3e5369949271b9a666441bd8f911d3743` | [ ] |
| P0 implementation preflight | `f003d771eae73a08eeca66d8d995b65e7f2dbd4dd2fa4b81bcc6075b8f9d97ba` | [ ] |

Reference documents:

- Coordination protocol: `78efff4eb5e4a7d9fec72f46fd337e9816677e30fca9ee847017061c37e5a543`.
- Validation plan: `5d931c0634d1c538fcee6a224f39aeb72e83990a85245b3fca5dfa72189e31c5`.

If any baseline hash differs, stop and report the discrepancy; do not authorize against different bytes.

## 2. Package completeness

| Item | Required | Verified |
|---|---|---|
| Implementation plan | Exists, scope, steps, files, transitions, ownership, acceptance | [ ] |
| Migration and rollback plan | `0010`, backup, execution, verification, restore | [ ] |
| Test and QA matrix | 60 approved tests plus 7 finding tests, traceability, gates | [ ] |
| Risk register | 16 risks, severity/likelihood/mitigation/verification | [ ] |
| Findings closure | R1-R10 with resolution and tests | [ ] |
| Readiness report | Inventory, baseline, verdict, hashes | [ ] |
| Cross-references | All six companion paths resolve | [ ] |
| ASCII/LF | Documents are ASCII and LF | [ ] |

## 3. Decisions the human must make

| # | Decision | Status |
|---|---|---|
| 1 | Accept the readiness package as the implementation basis | Pending |
| 2 | Accept R1-R10 as implementation guidance without reopening D5-D7 | Pending |
| 3 | Approve migration `0010` and the sequence `0010` -> `0011`/`0012` -> `0013` | Pending |
| 4 | Approve the 67-test gate and the green gates | Pending |
| 5 | Confirm the implementation owner (a developer agent not involved in the design review) | Pending |
| 6 | Confirm Nia as independent QA reviewer and Jap as domain reviewer | Pending |
| 7 | Confirm the human as migration and live-smoke execution operator | Pending |
| 8 | Authorize P0 implementation (separate signature below) | Pending |
| 9 | Authorize a live smoke or event-body capture only after deployment (separate) | Pending |

## 4. Preconditions before implementation starts

1. Baseline hashes verified and unchanged.
2. This package reviewed; decisions 1-7 recorded.
3. Migration `0010` reviewed against the migration plan and test matrix.
4. Backup and restore drill completed on a copy; backup passes `PRAGMA integrity_check`.
5. The 67-test gate is defined in the branch; no test is marked passed before it runs.
6. The implementation owner, QA reviewer, domain reviewer and execution operator are confirmed and independent.
7. The dark rollout is agreed: recording only; no notices, no assignment, no automatic retry of uncertain.
8. The P0.0 event-body gate is recorded as closed unless the live payload is captured.
9. No other migration, schema or runtime change is bundled with P0.

## 5. Authorization record template

```
P0 IMPLEMENTATION AUTHORIZATION
Decision: AUTHORIZED | NOT AUTHORIZED | DEFERRED
Date:
Approver (human):
Scope authorized:
- Migration 0010: yes/no
- Code P0.1-P0.6: yes/no
- Live smoke: yes/no (separate)
Conditions:
- Baseline hashes verified: yes/no
- 67-test gate required: yes
- Backup verified before migration: yes
- Dark rollout only: yes
- P0.0 event-body gate closed unless captured: yes
Exceptions or additional conditions:
Signature or recorded approval:
```

A completed checklist without this record is not authorization. An authorization for implementation is not an
authorization for a live probe, a commit, a push or Phase 1.

## 6. Boundaries

This checklist does not authorize:

- Code, schema or migration changes.
- Running the migration.
- Runtime, configuration or permission changes.
- Agent instruction changes.
- Board task creation or modification.
- Coordination exercises, live probes or delivery tests.
- Commits or pushes.
- P0 implementation.

## 7. Change history

- 2026-12-10: Initial authorization checklist. Records baseline hashes, package completeness, decisions,
  preconditions and the authorization template. No authorization granted.
