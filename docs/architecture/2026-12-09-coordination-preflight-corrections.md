# Coordination Preflight Corrections

Date: 2026-12-09

Status: **Read-only verification complete, awaiting human authorization.**

This record captures the preflight evidence and the corrections applied to the validation plan and the
protocol's exercise section. It authorizes nothing. No task was created, no message was sent, and no
exercise artifact exists.

## 1. Source note

The human's reference `docs/architecture/2026-12-09-coordination-preflight.md` does **not** exist. The
preflight was delivered in-session on 2026-12-09. This record holds its findings; the validation plan
now points here.

## 2. Verified board and task facts

- `tasks.id` is `integer PRIMARY KEY AUTOINCREMENT` (`0009_task_project_id.sql:16`); `sqlite_sequence`
  has `tasks: 0`; `tasks` has 0 rows. The next generated id is 1.
- `GET /api/tasks/101` and `/102` return **404**; `GET /api/tasks?project=Agents-Lobby` returns 0.
- `GET /api/tasks/meta` (boss token) returns all six capabilities; projects are `Agents-Lobby`,
  `TaskFlow`, `second-project`.
- `external_ref` is unique per project (`idx_tasks_project_external_ref`); a duplicate create answers
  `409 duplicate_ref` with the existing `taskId` (`task-service.ts:618-620`).
- The exercise paths `docs/architecture/coordination-exercise.md` and `...-boss.md` do not exist; no
  similar files are present.
- No hardcoded id is safe. The corrected plan uses generated ids and `external_ref` markers.

## 3. Participant eligibility (actual)

### 3.1 Board capabilities and membership

| Agent | Live board caps | Membership | Session/agent |
|---|---|---|---|
| Sumit | create, assign, move, update, read, comment | Agents-Lobby | scrum-master |
| Nia | read, update, move, comment | Agents-Lobby | qa-reviewer |
| Muskan | read, move, comment | Agents-Lobby | devops-maintainer |
| Mani | read, update, move, comment | Agents-Lobby | developer |
| Boss | all six | global (kind boss) | boss |
| Jap | read, create, update, comment | Agents-Lobby | product-architect |

All three office agents have `project: Agents-Lobby`, `projects: null`; `Agents-Lobby` is a registered
project. No membership mismatch.

### 3.2 Tool permissions (the blocking part)

- **Jap:** `.opencode/agents/product-architect.md:5-13` denies `edit` on `*`, allows edit only under
  `docs/superpowers/**`, and denies `shell` on `*`. Jap cannot write `docs/architecture/` and cannot
  compute a SHA-256. The agent's own instruction also forbids editing outside `docs/superpowers/`.
  Jap is **not eligible** as writer or reviewer. No permission change is made.
- **Mani:** `.opencode/agents/developer.md:5-10` allows edit and shell; he can hash. The allowlist for
  `developer` is `human, coordinator, boss`; he **cannot send to Sumit**, the review channel. He is
  **not eligible as a reviewer** under the current channel. No allowlist change is made. (He could
  comment on the task, but that would bypass the protocol's single channel; not adopted.)
- **Muskan:** `.opencode/agents/devops-maintainer.md:5-10` allows edit and shell; the allowlist is
  `human, scrum-master, boss`; she **can send to Sumit**. Board caps read, move, comment are enough
  for a reviewer. Shell calls completed: 12. She is **eligible**, but D8 approval is pending.
- **Nia:** `.opencode/agents/qa-reviewer.md:5-10` denies edit but allows shell; she can read and hash;
  allowlist to Sumit is present; shell calls completed: 13. Eligible.
- **Boss:** `.opencode/agents/boss.md:5-20` allows all actions; can write and hash; allowlist to Sumit
  is present. Eligible as writer; its outbound messages need explicit approval.
- **Sumit:** `.opencode/agents/scrum-master.md:5-21` has no edit/shell rule, but the positive evidence
  is direct: **32 completed `shell` tool calls** in his session, including PowerShell commands. He can
  run `Get-FileHash`, read the artifact and comment on the task. Eligible as closer.

### 3.3 Consequence

The main run can proceed only with:

- owner Sumit, writer Boss, reviewers Nia and Muskan, closer Sumit;
- Muskan explicitly approved (D8);
- all Boss messages M1-M9 explicitly approved (D1);
- a successful pre-execution hash check by Sumit (or the human as closer fallback).

If Muskan is not approved, only Nia remains as an eligible reviewer; D2 forbids closing with one
reviewer, so the exercise must not run. No weaker panel is substituted.

## 4. Closer verification

- Read: Sumit's session has a `read` tool (6 completed calls) and shell access; the artifact can be
  read and hashed.
- Hash: `Get-FileHash` is a PowerShell command; Sumit's completed shell calls are PowerShell.
- Record: Sumit has the `comment` board capability and membership in `Agents-Lobby`.
- Pre-execution check: the human asks Sumit in-session to hash a harmless file; this is not a `/send`
  and is not part of the exercise. If it fails, the human closes (eligible: neither writer nor
  reviewer) and the closer role is recorded as not validated. No permission change.

## 5. Boss outbound messages

D1 is unchanged. The Boss's messages are agent messages under behavior gate 6; each needs explicit
approval. The final execution request must name them.

| ID | Recipient | Purpose | Carries human authority? | Approval |
|---|---|---|---|---|
| M1 | Sumit | Start the exercise; create tasks; follow the plan | **Yes** (conveys the human's authorization) | Required |
| M2 | Sumit | Round 1 freeze | No | Required |
| M3 | Sumit | Round 1 invalidated | No | Required |
| M4 | Sumit | Round 2 freeze | No | Required |
| M5 | Sumit | Round 2 invalidated | No | Required |
| M6 | Sumit | Round 3 freeze | No | Required |
| M7 | Sumit | `DONE ... impl` for task A | No | Required |
| M8 | Sumit | Second-run freeze (if scheduled) | No | Required |
| M9 | Sumit | Second-run `DONE` (if scheduled) | No | Required |

The Boss receives one writer instruction from Sumit and reports to the human in its own session;
neither is an outbound `/send`. No Boss message goes to Nia or Muskan; Sumit forwards the freezes.

## 6. Collateral protection

Baseline hashes at preparation (2026-12-09):

| Document | SHA-256 |
|---|---|
| `docs/architecture/2026-12-09-phase-1-implementation-plan.md` | `5adcd81d8e40161fa892adc4dbe3ab5f54a72fcfa3a1094989ee53799c4d34bc` |
| `docs/architecture/2026-12-09-agent-coordination-protocol.md` | `bdbfe43db7f5ab505b7ec5f73163fbb321e0478f05f064b9446cc6b10bdccd6b` |
| `docs/architecture/2026-12-09-phase-1-coordination-incident-audit.md` | `be9e8124195b5f6f541210833095867f2a24374c9db7806ee37a01a76d5907d3` |

Before execution, re-record them if any changed; after execution, recompute all three. Any unexpected
change stops the exercise and is investigated. The exercise writes only its two disposable files.

## 7. Task-id strategy

- Create tasks through the board; capture the returned `id`; record it in the task comment and the
  evidence table.
- Titles: `[VALIDATION] Coordination exercise - main` and `... - second`.
- `external_ref`: `coordination-exercise-2026-12-09-main` and `...-second`.
- Phase 0; tag `docs`; assignee Sumit.
- A duplicate `external_ref` answers `409 duplicate_ref` with the existing `taskId`; reuse it, do not
  create a duplicate.
- No 101/102 references remain in the corrected plan.

## 8. Isolation and cleanup

- The exercise writes only `docs/architecture/coordination-exercise.md` and, if scheduled,
  `docs/architecture/coordination-exercise-boss.md`.
- Before deletion: verify the exact path, the hash, and that it is not a real document. No wildcards.
- Leave tasks A and B as the record; deletion requires explicit human approval.
- If aborted, leave the task open with a `BLOCKED` comment; no automatic deletion.
- The busy test targets only the exercise artifact; if no natural queue delay occurs, record
  **NOT EXERCISED**. The Done-before-acceptance test is **NOT EXERCISED** to avoid misleading task
  events.

## 9. Evidence: automatic vs manual

| Evidence | Source | Automatic? |
|---|---|---|
| Task id, status, events, comments | `tasks`, `task_events`, `GET /api/tasks/:id` | Yes |
| Message ids and timestamps | `messages` | Yes |
| Delivery acceptance | `delivery_state` and `/send` response | Yes, acceptance only |
| Explicit acknowledgement | `ACK` message text | Manual |
| Frozen hashes | `FREEZE` comment text | Manual |
| Reviewer verdicts | `REVIEW` comment text | Manual |
| Closure hash | `CLOSE` comment text | Manual |
| Queue delay | `messages.ts` vs session row | Manual join |
| Final task state | `tasks.status` | Yes |

Delivery acceptance does not prove reading or acknowledgement; the ACK is the only acknowledgement
evidence, and it is a message.

## 10. Changes applied

- Protocol `.opencode`-level rules unchanged. Section 3.2 gained a note that role eligibility also
  requires the live tool permissions (Jap excluded from writing outside `docs/superpowers/` and from
  shell; Mani excluded from the Sumit channel as a reviewer).
- Protocol section 12.1/12.2 corrected: main run writer Boss, reviewers Nia and Muskan (pending D8),
  closer Sumit; the optional second run uses the same panel or is not scheduled; Jap and Mani are not
  participants.
- Protocol change history gained the "2 (exercise corrected)" row. No protocol rule changed.
- Validation plan rewritten with the corrected participants, generated ids, Boss message list,
  closer verification, collateral baseline, isolation, evidence split, and NOT EXERCISED decisions.

## 11. Remaining approvals and gaps

1. **Muskan D8 approval** (blocking for the two-reviewer panel).
2. **Boss messages M1-M9** approved explicitly.
3. **Sumit pre-execution hash check** (in-session; not a `/send`).
4. **Second run**: no distinct eligible reviewer beyond Muskan (Mani is channel-blocked, Jap is
   permission-blocked); the second run is either a reuse of Muskan or not scheduled.
5. **Preflight report file**: the referenced path does not exist; this record is the durable evidence.
6. The exercise cannot validate the closer role if the human has to close; record that outcome.
7. The protocol remains not validated until the exercise passes and the human accepts it.

## 12. Status

Read-only verification complete, awaiting human authorization. No task, message, artifact, code,
schema, migration, agent instruction or runtime change; no commit or push. The exercise is a
**conditional GO** after approvals 1-3; otherwise **NO-GO** without a second eligible reviewer.
