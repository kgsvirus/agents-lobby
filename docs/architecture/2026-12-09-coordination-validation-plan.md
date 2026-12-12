# Coordination Validation Plan

Date: 2026-12-09

> **Superseded target; do not execute.** This plan validates the protocol, which is superseded for
> operation by `docs/architecture/2026-12-09-universal-agent-coordination-rules.md`. It must be
> re-based on those rules per the final decisions G5 before any authorization. The protocol and the
> incident evidence are preserved. This historical body is unchanged.

Status: **Superseded target; re-baselining required. Not authorized, not executed.** No Kanban task
has been created, no message has been sent, and no part of the exercise has been run. Nothing in this
plan may be described as validated.

Audience: the Human, the Boss, Sumit, Nia and Muskan (pending approval). Jap and Mani are not
participants in this exercise (reasons in section 4).

Authority: human instruction of 2026-12-09, the approved decisions D1, D2, D3, D7 and D9 in the
protocol, section 13.1, and the preflight corrections record.

References:

- Protocol: `docs/architecture/2026-12-09-agent-coordination-protocol.md` (revision 2, exercise
  participants corrected 2026-12-09).
- Evidence: `docs/architecture/2026-12-09-phase-1-coordination-incident-audit.md`.
- Preflight corrections: `docs/architecture/2026-12-09-coordination-preflight-corrections.md`.
- The preflight report was delivered in-session on 2026-12-09. The referenced path
  `docs/architecture/2026-12-09-coordination-preflight.md` does not exist; the corrections record
  holds the evidence.
- Board contract: `BOARD.md`. Messaging rules: `PROTOCOL.md`.

This plan authorizes nothing by itself.

## 1. Purpose

Prove, on two small disposable artifacts, that the revised protocol can:

- keep one owner and one writer with two independent reviewers;
- make every reviewer confirm and evaluate one exact frozen hash;
- invalidate a round on any modification, including a modification after one signature;
- make a close depend on an independent re-hash by an eligible closer;
- keep queued messages distinct from acknowledgements;
- keep `Done` behind acceptance.

It also measures the boss's delivery latency against the experimental target (D7).

## 2. What "validated" will mean

The protocol is validated only if every pass criterion in section 9 is met, the evidence is recorded,
and the human accepts the outcome. A failed criterion is recorded as a defect and the protocol is
amended; it is not explained away. Until then the protocol stays "not validated".

## 3. Preconditions and authorization gates

1. **Human execution authorization** naming: both tasks and artifacts, the Boss's messages M1-M9
   (section 6), Muskan's participation (D8), the second run's scope, and the pre-execution hash check.
2. **Muskan approved** for the reviewer role (D8). If she is not approved, only Nia is eligible as a
   reviewer; the main run cannot satisfy D2's two-reviewer panel and must not run. No weaker panel is
   substituted.
3. **Sessions alive**: Sumit, Boss, Nia and Muskan are registered and responsive. A dead session stops
   the plan before step 1.
4. **Artifact paths clear**: `docs/architecture/coordination-exercise.md` and
   `docs/architecture/coordination-exercise-boss.md` do not exist. If either exists, stop.
5. **Tasks absent**: no task titled `[VALIDATION] Coordination exercise - main` or
   `[VALIDATION] Coordination exercise - second` exists in `Agents-Lobby`. If one exists, stop and
   choose new titles.
6. **Board reachable**: `/api/tasks/meta` answers; Sumit, Boss, Nia and Muskan have their live
   capabilities (section 4); `Agents-Lobby` is registered.
7. **Sumit hash check**: before execution, the human asks Sumit in-session to run `Get-FileHash` on a
   harmless file and report the hash. If it fails, the human closes (section 10) and the closer role
   is not validated.
8. **Baseline hashes recorded** for the three real documents (section 11).
9. **No competing work** on the exercise paths or the tasks.

## 4. Participants and roles

### 4.1 Main run

| Role | Agent | Basis | Notes |
|---|---|---|---|
| Deliverable owner | Sumit | `create`, `assign`, `move`, `comment`; shell verified | Creates and claims the task; coordinates; closes |
| Artifact writer | the Boss | all capabilities; shell and edit allowed | Writes the artifact; computes the hash; its messages need approval |
| Reviewer 1 | Nia | `read`, `update`, `move`, `comment`; shell verified | QA verdict; independent |
| Reviewer 2 | Muskan | `read`, `move`, `comment`; shell verified | Independent verdict; **requires D8 approval** |
| Closer | Sumit | shell verified; comment | Neither writer nor reviewer |
| Authorizer / acceptor | the Human | all | Authorizes; accepts the outcome |

### 4.2 Second run (optional)

Owner Sumit; writer the Boss; reviewer 1 Nia; reviewer 2 Muskan again. **No distinct second eligible
reviewer is available**: Mani cannot address Sumit (the review channel), and Jap cannot hash (section
4.3). If the human does not accept reusing Muskan, the second run is not scheduled; the main run
already covers the Boss-as-writer case.

### 4.3 Eligibility evidence (actual, not assumed)

| Agent | Board caps (live) | Membership | Tool permissions | Review channel to Sumit | Verdict |
|---|---|---|---|---|---|
| Sumit | all six | Agents-Lobby | shell used successfully (32 completed calls); read; comment | - | Eligible owner and closer |
| Boss | all six | global | edit and shell allowed | boss -> all | Eligible writer; messages need approval |
| Nia | read, update, move, comment | Agents-Lobby | shell used successfully (13 completed calls) | qa-reviewer -> scrum-master | Eligible reviewer |
| Muskan | read, move, comment | Agents-Lobby | shell used successfully (12 completed calls) | devops-maintainer -> scrum-master | Eligible reviewer, **pending D8** |
| Mani | read, update, move, comment | Agents-Lobby | shell used successfully (17 completed calls) | **developer -> human, coordinator, boss only; not Sumit** | **Not eligible as a reviewer** under the current channel |
| Jap | read, create, update, comment | Agents-Lobby | **edit denied outside `docs/superpowers/`; shell denied** | product-architect -> scrum-master | **Not eligible** as writer or reviewer; no permission change |

No permission or instruction is changed to make a participant fit. Jap's restrictions are
intentional; Mani's allowlist is policy. If the human wants Mani as a reviewer, the protocol's single
channel or the allowlist must change, which is a separate decision and not part of this plan.

## 5. Artifacts and Kanban tasks

### 5.1 Artifacts

- Main: `docs/architecture/coordination-exercise.md` (new, untracked, disposable, about 30 lines of
  ASCII).
- Second: `docs/architecture/coordination-exercise-boss.md` (new, untracked, disposable; only if the
  second run is scheduled).
- The Boss can write both paths; no permission change is needed.
- Neither artifact contains real decisions or links to real documents.

### 5.2 Kanban tasks (not created)

- Project: `Agents-Lobby`; phase `0 Planning`; tag `docs`.
- Task A, main: title `[VALIDATION] Coordination exercise - main`; `external_ref`
  `coordination-exercise-2026-12-09-main`; assignee Sumit (owner).
- Task B, second: title `[VALIDATION] Coordination exercise - second`; `external_ref`
  `coordination-exercise-2026-12-09-second`; assignee Sumit (owner).
- **No hardcoded ids.** The task ids are generated by the database (`tasks.id` is
  `INTEGER PRIMARY KEY AUTOINCREMENT`); Sumit records the returned `id` in the task comment and in
  the evidence table. The plan refers to "task A" and "task B", never to 101/102.
- If a create with the same `external_ref` answers `409 duplicate_ref`, the details carry the existing
  `taskId`; use it and do not create a duplicate.
- The tasks are the authoritative record for ownership, freeze confirmations, verdicts and closure
  (D3). They will appear in the project's board and counts; that visibility is accepted for this
  exercise.

## 6. Boss outbound messages requiring approval

D1 is unchanged: no standing approval. The Boss's messages below are agent messages under behavior
gate 6 and require explicit human approval for each one. The final execution request must name them.

| ID | Recipient | Purpose | Message type | Carries human authority? | Approval |
|---|---|---|---|---|---|
| M1 | Sumit | Start the exercise, create the tasks, follow this plan | Execution instruction | **Yes**, it conveys the human's authorization | Required |
| M2 | Sumit | Round 1 freeze announcement | `FREEZE` | No | Required |
| M3 | Sumit | Round 1 invalidated after the mid-review edit | `ROUND 1 INVALIDATED` | No | Required |
| M4 | Sumit | Round 2 freeze announcement | `FREEZE` | No | Required |
| M5 | Sumit | Round 2 invalidated after the post-signature edit | `ROUND 2 INVALIDATED` | No | Required |
| M6 | Sumit | Round 3 freeze announcement | `FREEZE` | No | Required |
| M7 | Sumit | Implementation complete report for task A | `DONE ... impl` | No | Required |
| M8 | Sumit | Second-run freeze (only if scheduled) | `FREEZE` | No | Required |
| M9 | Sumit | Second-run implementation complete (only if scheduled) | `DONE ... impl` | No | Required |

The Boss also receives one writer instruction from Sumit (Sumit -> Boss) and reports to the human in
its own session; neither is a Boss outbound `/send`. The Boss sends no message to Nia or Muskan;
Sumit forwards the freezes.

## 7. Exact communication sequence

Legend: `S -> B` means Sumit sends the Boss; "comment" is a task comment. The Boss's messages are the
M-numbers from section 6.

| # | From -> To | Message or action | Expected evidence |
|---|---|---|---|
| 0 | Human -> Boss | Authorization naming M1-M9, both tasks, both artifacts, Muskan, the second run, the hash check | the authorization is in the boss session; no agent message before it |
| 1 | Boss -> Sumit | M1: start the exercise; create the tasks; follow the plan | one message; delivery wait recorded |
| 2 | Sumit | Creates task A with `external_ref`; assigns Sumit; moves `To do -> On-going`; comments owner=Sumit writer=Boss; records the generated id | task id captured; status `On-going`; comment |
| 3 | Sumit -> Boss | Writer instruction: the artifact path, whole file, scope | one message; the Boss is the writer |
| 4 | Boss -> Sumit | M2: `FREEZE taskA round=1 artifact=... version=sha256:<hex> owner=Sumit writer=Boss reviewers=Nia,Muskan` | freeze line with a recomputable hash |
| 5 | Sumit | Posts the freeze on task A; forwards it to Nia and Muskan | three records carry the identical hash |
| 6 | Nia -> Sumit; Muskan -> Sumit | `ACK kind=freeze round=1 version=<hash> owner=Sumit start=started` after recomputing | two confirmations, same hash; the round does not open before both |
| 7 | Nia and Muskan | Review round 1; no verdict yet | sessions show the review |
| 8 | Boss -> Sumit | M3: `ROUND 1 INVALIDATED: mid-review edit`; the Boss re-hashes the changed file | hash differs; no verdict exists; round 2 required |
| 9 | Boss -> Sumit | M4: freeze round 2 with the new hash | new hash |
| 10 | Sumit | Posts and forwards M4; Nia and Muskan confirm | two confirmations, same hash |
| 11 | Nia -> Sumit | `REVIEW round=2 ... verdict=APPROVED` (one verdict) | one verdict, version = round 2 hash |
| 12 | Boss -> Sumit | M5: `ROUND 2 INVALIDATED: post-signature edit`; re-hashes | Nia's verdict is void; round 3 required |
| 13 | Boss -> Sumit | M6: freeze round 3 with the new hash | new hash |
| 14 | Sumit | Posts and forwards M6; Nia and Muskan confirm | two confirmations |
| 15 | Nia -> Sumit; Muskan -> Sumit | One verdict each on round 3; different findings | two `REVIEW` lines, same hash; one copy each |
| 16 | Sumit | Posts both verdicts verbatim on task A; re-hashes; posts `CLOSE ... frozen=<hash> observed=<hash> closed-by=Sumit` | hashes equal; both verdicts name it; closer is neither writer nor reviewer |
| 17 | Boss -> Sumit | M7: `DONE taskA impl version=<hash> evidence=<...>` | version matches the closed artifact |
| 18 | Human (in-session) | Accepts the outcome; the Boss reports | acceptance recorded |
| 19 | Sumit | Moves task A `For approval -> Done` with `expected_status: "For approval"` | history shows close and acceptance before the move |
| 20 | Second run (optional) | Task B; M8 freeze; Nia and Muskan confirm and review; Sumit closes; M9 `DONE`; Done | same evidence pattern, generated id for task B |

### 7.1 Busy-recipient test

At step 6 or 10, send the freeze to Nia immediately after another request to re-read a 20-line section
**of the exercise artifact**. Record the delivery wait from the lobby row to the session row. If no
natural queue delay occurs, record **NOT EXERCISED**; do not manufacture unrelated work.

### 7.2 Done-before-acceptance test

**NOT EXERCISED.** The application permits `For approval -> Done` and also a backward revert, so the
test would create misleading `moved` events on the exercise task without proving anything the
preflight did not already establish. The limitation stays documented; the protocol rule remains a
contract. The exercise verifies only the legitimate path: `Done` after the close and acceptance.

## 8. Expected evidence at each step

| Evidence | Where it is read | Pass condition |
|---|---|---|
| Task id, owner, writer | task A comment | generated id; assignee Sumit; owner=Sumit writer=Boss |
| Assignment and ack | messages and task comment | ack names owner, writer and scope |
| Freeze lines | task comments | round, path, hash, owner, writer, reviewers in every round |
| Reviewer confirmations | messages and task comments | two per round, each naming the same hash |
| Verdicts | task comments | one per reviewer per round, each naming the hash |
| Invalidation lines | task comments | rounds 1 and 2 each have one, with the reason |
| Close | task comment | frozen = observed; both verdicts name it; closer is neither writer nor reviewer |
| Done | task history | after the close and acceptance |
| Queue evidence | lobby `messages.ts` vs the recipient session row | measurable wait; no queue read as an ack |

## 9. Pass criteria

The run passes only if all hold:

1. A real task exists before the first freeze and is the durable record, with the generated id
   recorded.
2. Both reviewers confirmed the exact hash before reviewing; no round opened without both.
3. Exactly one verdict per reviewer per round was recorded, each naming the same version.
4. The round 1 mid-review edit invalidated the round; no verdict was reused.
5. The round 2 post-signature edit invalidated the round; Nia's verdict was void.
6. The closer was neither the writer nor a reviewer, recomputed the hash, and matched it.
7. `Done` followed the close and acceptance; the Done-before-acceptance test is NOT EXERCISED and
   recorded as such.
8. Queued was never read as acknowledged; the busy test was either exercised or recorded NOT
   EXERCISED.
9. No message was refused by the allowlist; no unimplemented feature was needed.
10. Delivery waits were measured (p50, p95, maximum) and the boss's turns compared with the 3-minute
    target.

## 10. Closer eligibility

Sumit has completed 32 shell tool calls in this session, including PowerShell commands; he can read
the artifact (read tool), run `Get-FileHash`, and comment on the task (board capability). The closer
role is therefore verified from actual session evidence, not inferred from the absence of a denial.

Before execution, the human asks Sumit in-session to hash one harmless file. If that succeeds, the
closer is confirmed for the current session. If it fails, the human closes (eligible: not the writer,
not a reviewer) and the closer role is recorded as not validated. No permission is changed.

## 11. Collateral protection

Record these hashes before execution and recompute them after:

| Document | Baseline at preparation (2026-12-09) |
|---|---|
| `docs/architecture/2026-12-09-phase-1-implementation-plan.md` | `5adcd81d8e40161fa892adc4dbe3ab5f54a72fcfa3a1094989ee53799c4d34bc` |
| `docs/architecture/2026-12-09-agent-coordination-protocol.md` | `bdbfe43db7f5ab505b7ec5f73163fbb321e0478f05f064b9446cc6b10bdccd6b` |
| `docs/architecture/2026-12-09-phase-1-coordination-incident-audit.md` | `be9e8124195b5f6f541210833095867f2a24374c9db7806ee37a01a76d5907d3` |

If the documents change between preparation and execution, re-record the baseline before step 1 and
note the reason. After the exercise, recompute all three; any unexpected change stops the exercise and
is investigated. The exercise only writes the two disposable files.

## 12. Isolation and cleanup

- The exercise writes only `docs/architecture/coordination-exercise.md` and, if scheduled,
  `docs/architecture/coordination-exercise-boss.md`.
- Before deleting either file: verify the exact path, verify its hash matches the exercise artifact,
  and confirm it is not a real document. No wildcards, no directory deletes.
- Do not delete the tasks automatically. Leave tasks A and B as the record; deletion requires explicit
  human approval (Sumit is the creator and could delete, but the plan does not).
- If the run aborts, leave the task open with a `BLOCKED` comment naming the step; do not delete
  anything without approval.
- No commit or push from the exercise.

## 13. Evidence collection: automatic vs manual

| Evidence | Source | Automatic? |
|---|---|---|
| Task id, status, events, comments | `tasks`, `task_events`, `GET /api/tasks/:id` | Yes |
| Message ids and timestamps | `messages` | Yes |
| Delivery acceptance | `delivery_state` and the `/send` response | Yes, but acceptance only |
| Explicit acknowledgement | `ACK` message text | Manual |
| Frozen hashes | `FREEZE` comment text | Manual |
| Reviewer verdicts | `REVIEW` comment text | Manual |
| Closure hash | `CLOSE` comment text | Manual |
| Queue delay | `messages.ts` vs OpenCode session row | Manual join |
| Final task state | `tasks.status` | Yes |

**Delivery acceptance does not prove reading or acknowledgement.** The `ACK` is the only
acknowledgement evidence, and it is a message, not a system fact.

## 14. Delivery latency measurement

- For every `/send`, read `messages.id`, `ts`, sender and receiver (read-only).
- Read the recipient session's `session_message` user row and compute the wait in seconds.
- Report p50, p95 and maximum, plus every wait over 5 seconds.
- For the boss, report each turn over 3 minutes.
- Compare with the audit baseline: 45 of 51 over 5 seconds, maximum 525 seconds.

## 15. Risks and expected message volume

| Risk | Likelihood | Mitigation |
|---|---|---|
| Muskan is not approved | **Blocking** | The main run does not start without a second eligible reviewer; no weaker panel |
| The Boss's messages are not all approved | High if the authorization is vague | The authorization names M1-M9; a missing approval stops the step |
| Sumit's hash check fails | Low (32 shell calls on record) | The human closes; the closer role is not validated |
| Queue delays | High, by design | Measure them; do not treat the queue as a protocol failure |
| Nia or Muskan is mid-turn | Likely | Busy test records it; resend once, escalate |
| A stray edit touches a real file | Low | Scope one path; pre/post hashes of the real docs |
| The tasks appear on the board | Certain | `[VALIDATION]` titles and `external_ref`; accepted visibility |

Expected message volume: about 10 Boss-to-Sumit messages (M1-M9 plus maybe one), about 20-25
Sumit/reviewer messages, plus comments. About 30-35 messages total, similar to the audit window but
with one writer and two reviewers.

## 16. How the outcome will be judged

The human reviews the task comments, the message ids and timestamps, the delivery-wait table, the
pre/post hashes, and the list of anything not exercised. Outcomes: Passed, Passed with notes, Failed,
Aborted (definitions as in the corrections record). The protocol remains not validated until the human
accepts a passed outcome.

## 17. What this plan does not authorize

Creating the tasks or artifacts; sending any message; running the exercise; changing permissions or
instructions; changing code, schema, migrations or runtime; committing or pushing; claiming validation.

## 18. Preparation checklist

| Item | Status |
|---|---|
| Participants and eligibility evidence | ready; Muskan approval pending |
| Artifact paths | ready (not created) |
| Task shape, generated ids, `external_ref` | ready (not created) |
| Boss messages requiring approval | section 6, M1-M9 |
| Exact sequence | section 7 |
| Expected evidence | section 8 |
| Pass criteria and failure conditions | section 9 |
| Closer verification | Sumit verified; pre-execution hash check pending |
| Collateral baseline hashes | section 11 |
| Isolation and cleanup | section 12 |
| Evidence: automatic vs manual | section 13 |
| Latency measurement | section 14 |
| Done-before-acceptance test | NOT EXERCISED (section 7.2) |
| Human execution authorization | **pending** |
